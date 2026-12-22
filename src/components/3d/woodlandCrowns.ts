import * as THREE from 'three';

/** Extra cards added beside each woodland card: the crowns read as bare branches with tufts. */
export const CROWN_FILL_COPIES = 2;
/** Each card and its copies are this much of the broadened card's size, so the three keep about the
 * leaf area of the earlier card and copy (3 × 0.82² ≈ 2): a tuft is three smaller leaf masses, not one
 * large saw-edged one, which read as a paper cutout against the sky. Copies still reach from the
 * broadened size. */
export const CROWN_PIECE_SCALE = 0.82;

/**
 * A copy with fewer than `cards` exported cards within `reach` times its card's size goes toward its
 * card's `nearest` closest cards instead of along the crown normal. A card by a taller neighbor can
 * belong to that tree, whose crown's middle lies up in the open air between them: its copies hung
 * alone in the sky.
 */
export const COPY_COMPANY = { reach: 0.6, cards: 1, nearest: 6 };

/** Finds the exported woodland cards around a point (world space, every card mesh together). */
export type CardFinder = (point: THREE.Vector3, reach: number) => THREE.Vector3[];
export function cardFinder(centers: readonly THREE.Vector3[]): CardFinder {
  const cells = new Map<number, THREE.Vector3[]>();
  // Meters within ±512 of the origin; numbers, as text keys took most of the time.
  const keyOf = (x: number, y: number, z: number) => ((x + 512) * 1024 + y + 512) * 1024 + z + 512;
  for (const center of centers) {
    const key = keyOf(Math.floor(center.x), Math.floor(center.y), Math.floor(center.z));
    const cell = cells.get(key);
    if (cell) cell.push(center);
    else cells.set(key, [center]);
  }
  return (point, reach) => {
    const found: THREE.Vector3[] = [];
    for (let x = Math.floor(point.x - reach); x <= Math.floor(point.x + reach); x++)
      for (let y = Math.floor(point.y - reach); y <= Math.floor(point.y + reach); y++)
        for (let z = Math.floor(point.z - reach); z <= Math.floor(point.z + reach); z++)
          for (const center of cells.get(keyOf(x, y, z)) ?? [])
            if (center.distanceToSquared(point) < reach * reach) found.push(center);
    return found;
  };
}

/** Broaden disconnected woodland cards around their branch positions and add spun, tilted copies
 * beside them (same UVs and normals, so each copy is lit like its card), without new draws.
 * Only four-vertex islands are eligible; shared/continuous meshes are left untouched.
 */
/** The shortest axis-aligned shift that takes `bounds` clear of every `excluded` box (zero when apart). */
function clearance(bounds: THREE.Box3, excluded: readonly THREE.Box3[], out: THREE.Vector3) {
  out.set(0, 0, 0);
  if (!excluded.some((box) => box.intersectsBox(bounds))) return out;
  const moved = new THREE.Box3();
  const step = new THREE.Vector3();
  let best = Infinity;
  // Past one of the boxes' faces: the farthest along an axis is clear of them all.
  for (const box of excluded)
    for (const axis of ['x', 'y', 'z'] as const)
      for (const reach of [box.max[axis] - bounds.min[axis], box.min[axis] - bounds.max[axis]]) {
        const shift = reach + Math.sign(reach) * 1e-3;
        if (Math.abs(shift) >= best) continue;
        step.set(0, 0, 0)[axis] = shift;
        moved.copy(bounds).translate(step);
        if (excluded.some((other) => other.intersectsBox(moved))) continue;
        best = Math.abs(shift);
        out.copy(step);
      }
  return out;
}

export function broadenWoodlandCards(
  geometry: THREE.BufferGeometry,
  excluded: readonly THREE.Box3[] = [],
  company?: { find: CardFinder; toWorld: THREE.Matrix4 },
) {
  if (geometry.userData.suiBroadenedCrowns) return;
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!position || !index) return;
  const parents = Int32Array.from({ length: position.count }, (_, i) => i);
  const find = (vertex: number): number => {
    while (parents[vertex] !== vertex) {
      parents[vertex] = parents[parents[vertex]];
      vertex = parents[vertex];
    }
    return vertex;
  };
  for (let i = 0; i < index.count; i += 3) {
    const a = find(index.getX(i));
    parents[find(index.getX(i + 1))] = a;
    parents[find(index.getX(i + 2))] = a;
  }
  const islands = new Map<number, number[]>();
  for (let i = 0; i < position.count; i++) {
    const root = find(i);
    const vertices = islands.get(root) ?? [];
    vertices.push(i);
    islands.set(root, vertices);
  }
  const triangles = new Map<number, number[]>();
  for (let i = 0; i < index.count; i += 3) {
    const root = find(index.getX(i));
    const list = triangles.get(root) ?? [];
    list.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
    triangles.set(root, list);
  }
  const center = new THREE.Vector3();
  const point = new THREE.Vector3();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const normal = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const inward = new THREE.Vector3();
  const scatter = new THREE.Vector3();
  const anchor = new THREE.Vector3();
  const toLocal = company?.toWorld.clone().invert();
  const copyBounds = new THREE.Box3();
  const shift = new THREE.Vector3();
  const shadingNormal = geometry.getAttribute('normal');
  const shortAxis = new THREE.Vector3();
  const longAxis = new THREE.Vector3();
  const spin = new THREE.Quaternion();
  const tilt = new THREE.Quaternion();
  const filled: { root: number; vertices: number[] }[] = [];
  const copies: number[] = [];
  for (const [root, vertices] of islands) {
    if (vertices.length !== 4) continue;
    center.set(0, 0, 0);
    for (const i of vertices) center.add(point.fromBufferAttribute(position, i));
    center.multiplyScalar(0.25);
    // Position-derived variation survives material batching and index reordering.
    const random = (salt: number) => {
      const noise = Math.sin(center.x * 12.9898 + center.y * 78.233 + center.z * 37.719 + salt * 4.1414) * 43758.5453;
      return noise - Math.floor(noise);
    };
    // Exported cards inherit a single leaf's narrow rectangle. Round that footprint into
    // a branch-tip tuft while keeping its area and anchor, instead of adding more cards.
    a.fromBufferAttribute(position, vertices[0]);
    let shortest = Infinity;
    for (const i of vertices.slice(1)) {
      point.fromBufferAttribute(position, i).sub(a);
      if (point.lengthSq() < shortest) {
        shortest = point.lengthSq();
        shortAxis.copy(point);
      }
    }
    b.fromBufferAttribute(position, vertices[1]);
    c.fromBufferAttribute(position, vertices[2]);
    normal.crossVectors(axis.subVectors(b, a), point.subVectors(c, a));
    if (normal.lengthSq() < 1e-12 || shortest < 1e-12) continue;
    normal.normalize();
    shortAxis.normalize();
    longAxis.crossVectors(normal, shortAxis).normalize();
    let longExtent = 0;
    for (const i of vertices) {
      point.fromBufferAttribute(position, i).sub(center);
      longExtent = Math.max(longExtent, Math.abs(point.dot(longAxis)));
    }
    const aspect = (2 * longExtent) / Math.sqrt(shortest);
    const round = Math.min(1.45, Math.max(1, Math.sqrt(aspect / 1.35)));
    const scale = (1.15 + random(0) * 0.2) * CROWN_PIECE_SCALE;
    for (const i of vertices) {
      point.fromBufferAttribute(position, i).sub(center);
      const across = point.dot(shortAxis);
      const along = point.dot(longAxis);
      point.addScaledVector(shortAxis, across * (round - 1));
      point.addScaledVector(longAxis, along * (1 / round - 1));
      point.multiplyScalar(scale).add(center);
      position.setXYZ(i, point.x, point.y, point.z);
    }
    // A few exported cards at the eaves already dip through the roof into the room: move
    // those (and the copies anchored on them) out by the shallowest side.
    if (excluded.length) {
      copyBounds.makeEmpty();
      for (const i of vertices) copyBounds.expandByPoint(point.fromBufferAttribute(position, i));
      if (clearance(copyBounds, excluded, shift).lengthSq()) {
        for (const i of vertices) {
          point.fromBufferAttribute(position, i).add(shift);
          position.setXYZ(i, point.x, point.y, point.z);
        }
        center.add(shift);
      }
    }
    a.fromBufferAttribute(position, vertices[0]);
    b.fromBufferAttribute(position, vertices[1]);
    c.fromBufferAttribute(position, vertices[2]);
    normal.crossVectors(axis.subVectors(b, a), point.subVectors(c, a));
    if (normal.lengthSq() < 1e-12) continue;
    normal.normalize();
    const size = Math.max(a.distanceTo(b), b.distanceTo(c), a.distanceTo(c));
    // The crown normals already point out of the tree's rounded envelope. Guide the copies
    // toward its interior, connecting branch tufts rather than scattering more isolated tufts
    // outward: a copy sent outward stood off the crown as a loose leaf mass against the sky
    // (docs/3d-qa/graphic-review-20261222/). Keep a little tangential variation and the same reach.
    inward.set(0, 0, 0);
    if (shadingNormal) for (const i of vertices) inward.sub(point.fromBufferAttribute(shadingNormal, i));
    inward.normalize();
    filled.push({ root, vertices });
    for (let copy = 0; copy < CROWN_FILL_COPIES; copy++) {
      const salt = 1 + copy * 7;
      // Near-parallel copies overlap the same thin branch tufts. Lean the existing copy
      // out of that plane and spread it farther, filling gaps without more cards or leaf area.
      // Keep the crown shading normals: rotating those would make a copy a separate dark patch.
      spin.setFromAxisAngle(normal, ((50 + random(salt) * 80) * Math.PI) / 180);
      axis.subVectors(b, a).applyQuaternion(spin).normalize();
      const lean = random(salt + 1);
      tilt.setFromAxisAngle(axis, ((lean < 0.5 ? -1 : 1) * (35 + Math.abs(lean - 0.5) * 50) * Math.PI) / 180);
      spin.premultiply(tilt);
      offset.copy(axis).applyAxisAngle(normal, random(salt + 2) * Math.PI * 2);
      const reach = (size / CROWN_PIECE_SCALE) * (0.5 + random(salt + 3) * 0.2);
      scatter.copy(offset).multiplyScalar(reach);
      if (inward.lengthSq() > 0) offset.multiplyScalar(0.3).addScaledVector(inward, 0.7).normalize();
      offset.multiplyScalar(reach);
      if (company && toLocal) {
        anchor.copy(center).applyMatrix4(company.toWorld);
        point.copy(center).add(offset).applyMatrix4(company.toWorld);
        const others = (cards: THREE.Vector3[]) => cards.filter((card) => card.distanceToSquared(anchor) > 1e-4);
        if (others(company.find(point, size * COPY_COMPANY.reach)).length < COPY_COMPANY.cards) {
          const closest = others(company.find(anchor, size * 2))
            .sort((p, q) => p.distanceToSquared(anchor) - q.distanceToSquared(anchor))
            .slice(0, COPY_COMPANY.nearest);
          if (closest.length) {
            // With the same tangential share, so the two copies do not lie on each other.
            point.set(0, 0, 0);
            for (const card of closest) point.add(card);
            point
              .multiplyScalar(1 / closest.length)
              .applyMatrix4(toLocal)
              .sub(center);
            if (point.lengthSq() > 1e-8) offset.setLength(0.3).addScaledVector(point.normalize(), 0.7).setLength(reach);
          }
        }
      }
      const shrink = 0.85 + random(salt + 4) * 0.25;
      // Only nearby cards need the conservative building check. A rotated copy reaches
      // at most (0.7 / CROWN_PIECE_SCALE + 1.10 / 2) ≈ 1.4 diagonals from its anchor; 2 leaves margin.
      const nearby = excluded.some((box) => box.distanceToPoint(center) < size * 2);
      if (nearby) copyBounds.makeEmpty();
      const start = copies.length;
      for (const i of vertices) {
        point.fromBufferAttribute(position, i).sub(center).applyQuaternion(spin).multiplyScalar(shrink);
        point.add(center).add(offset);
        copies.push(point.x, point.y, point.z);
        if (nearby) copyBounds.expandByPoint(point);
      }
      // Preserve the old scatter beside buildings rather than moving a tuft through a wall.
      if (nearby && excluded.some((box) => box.intersectsBox(copyBounds))) {
        copies.length = start;
        for (const i of vertices) {
          point.fromBufferAttribute(position, i).sub(center).applyQuaternion(spin).multiplyScalar(shrink);
          point.add(center).add(scatter);
          copies.push(point.x, point.y, point.z);
        }
        // The old scatter can still reach in from a card at the eaves.
        copyBounds.makeEmpty();
        for (let k = start; k < copies.length; k += 3) copyBounds.expandByPoint(point.fromArray(copies, k));
        clearance(copyBounds, excluded, shift);
        for (let k = start; k < copies.length; k += 3) point.fromArray(copies, k).add(shift).toArray(copies, k);
      }
    }
  }
  if (copies.length) {
    const count = position.count;
    const added = copies.length / 3;
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      const source = attribute as THREE.BufferAttribute;
      const Typed = source.array.constructor as new (length: number) => THREE.TypedArray;
      const array = new Typed((count + added) * source.itemSize);
      array.set(source.array.subarray(0, count * source.itemSize));
      let at = count * source.itemSize;
      if (name === 'position') array.set(copies, at);
      else
        for (const { vertices } of filled)
          for (let copy = 0; copy < CROWN_FILL_COPIES; copy++)
            for (const i of vertices)
              for (let k = 0; k < source.itemSize; k++) array[at++] = source.array[i * source.itemSize + k];
      geometry.setAttribute(name, new THREE.BufferAttribute(array, source.itemSize, source.normalized));
    }
    const indices = Array.from(index.array);
    let next = count;
    for (const { root, vertices } of filled)
      for (let copy = 0; copy < CROWN_FILL_COPIES; copy++) {
        for (const i of triangles.get(root)!) indices.push(next + vertices.indexOf(i));
        next += 4;
      }
    geometry.setIndex(indices);
  } else position.needsUpdate = true;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.suiBroadenedCrowns = true;
}
