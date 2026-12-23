import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createDownwardRay } from './downwardRay';

// Setting the source's pieces down on the ground: the contact shades under its stones and terrace
// props, the sandals' straps and the grass moved off the boulders (gardenDetails.ts builds the rest).

/**
 * A contact shade: [x, z, half width, half depth, margin, depth, the height its stone rests below,
 * the turn of its half width/depth axes about y, the terrace surface it lies on (`settleTerraceProps`)].
 */
export type Contact = [number, number, number, number, number, number, number?, number?, TerraceSupport?];
type TerraceSupport = (x: number, z: number) => number;

/**
 * A merged mesh's connected pieces: world positions of its vertices, and each piece's vertices and
 * world bounds. Pieces share no vertices but may be split at seams, so coincident points (1mm) are joined.
 */
function connectedPieces(mesh: THREE.Mesh) {
  const p = new THREE.Vector3();
  const position = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  const parent = Int32Array.from({ length: position.count }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const join = (a: number, b: number) => {
    parent[find(b)] = find(a);
  };
  const world = new Float32Array(position.count * 3);
  const seen = new Map<string, number>();
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i)
      .applyMatrix4(mesh.matrixWorld)
      .toArray(world, i * 3);
    const key = `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)},${Math.round(p.z * 1000)}`;
    const first = seen.get(key);
    if (first === undefined) seen.set(key, i);
    else join(first, i);
  }
  const corners = index ? index.count : position.count;
  for (let t = 0; t < corners; t += 3) {
    const at = (k: number) => (index ? index.getX(t + k) : t + k);
    join(at(0), at(1));
    join(at(0), at(2));
  }
  const pieces = new Map<number, { vertices: number[]; box: THREE.Box3 }>();
  for (let i = 0; i < position.count; i++) {
    const root = find(i);
    const piece = pieces.get(root) ?? { vertices: [], box: new THREE.Box3() };
    piece.vertices.push(i);
    piece.box.expandByPoint(p.fromArray(world, i * 3));
    pieces.set(root, piece);
  }
  return { world, pieces: [...pieces.values()] };
}

/** The stepping-stone path split from the plunge rim's stone (modelMaterials.ts exposeSteppingStones). */
export const STEPPING_STONE_MESH = 'Garden stepping stones';

/**
 * Not in the source: the stepping stones' tops stood 5–13cm over the moss at their middles, lit
 * sides and all, and read as boards laid on the grass. Each slab is lowered to `rise` over the
 * terrain at its middle, by at most `most`; one standing higher than `skip` (the first step down
 * from the plinth) stays. Their contact shade is `shade` (margin m, depth): the other slabs' 0.3m
 * at 0.6 was a dark trench round a flush stone.
 */
export const STEPPING_SINK = { rise: 0.025, most: 0.11, skip: 0.15, shade: [0.12, 0.3] as const };

/**
 * Lowers the stepping stones (STEPPING_STONE_MESH, whose positions are its own) into the terrain
 * by STEPPING_SINK. Run before the contact shades and the grass. Returns the slabs lowered.
 */
export function sinkSteppingStones(root: THREE.Object3D, ground: (x: number, z: number) => number | undefined) {
  let sunk = 0;
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.name !== STEPPING_STONE_MESH) return;
    const { world, pieces } = connectedPieces(object);
    const position = object.geometry.attributes.position;
    const toLocal = object.matrixWorld.clone().invert();
    const p = new THREE.Vector3();
    for (const { vertices, box } of pieces) {
      const y = ground((box.min.x + box.max.x) / 2, (box.min.z + box.max.z) / 2);
      if (y === undefined) continue;
      const above = box.max.y - y;
      if (above > STEPPING_SINK.skip) continue;
      const drop = Math.min(STEPPING_SINK.most, above - STEPPING_SINK.rise);
      if (drop <= 0) continue;
      for (const i of vertices) {
        p.fromArray(world, i * 3);
        p.y -= drop;
        position.setXYZ(i, ...p.applyMatrix4(toLocal).toArray());
      }
      sunk++;
    }
    if (!sunk) return;
    position.needsUpdate = true;
    object.geometry.computeBoundingBox();
    object.geometry.computeBoundingSphere();
  });
  return sunk;
}

/**
 * The source model's stones on the ground (the terrace plinth, the stepping-stone row and boulders),
 * as contact shades in world space: one per connected piece of the merged stone mesh whose base meets
 * its support or overhangs it. The stepping stones sit on the plinth's edge and overhang a gravel
 * trench 0.4m below; without the source's occlusion they looked laid on the lit plinth. Interior
 * and raised stones and pebbles in the gravel are left out. `support` gives the surface under a point
 * below a height: the terrain or the top of a flat piece (an axis-aligned slab, so its box is exact).
 */
export function restingStones(root: THREE.Object3D, ground: (x: number, z: number) => number | undefined) {
  const pieces: THREE.Box3[] = [];
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    if (
      object instanceof THREE.Mesh &&
      !Array.isArray(object.material) &&
      (/mineral charcoal stone/i.test(object.material.name) || object.name === STEPPING_STONE_MESH)
    )
      meshes.push(object);
  });
  // The stepping stones lie flush with the moss (sinkSteppingStones): a narrower, lighter shade.
  const flush = new Set<THREE.Box3>();
  for (const mesh of meshes)
    for (const { box } of connectedPieces(mesh).pieces) {
      pieces.push(box);
      if (mesh.name === STEPPING_STONE_MESH) flush.add(box);
    }
  const size = new THREE.Vector3();
  const flat = (box: THREE.Box3) => (box.getSize(size), size.y < 0.35 * Math.min(size.x, size.z));
  const tops = pieces.filter(flat);
  const support = (x: number, z: number, below: number) => {
    let y = ground(x, z);
    for (const top of tops)
      if (
        top.max.y <= below &&
        top.max.y > (y ?? -Infinity) &&
        x >= top.min.x &&
        x <= top.max.x &&
        z >= top.min.z &&
        z <= top.max.z
      )
        y = top.max.y;
    return y;
  };
  const shades: Contact[] = [];
  for (const box of pieces) {
    box.getSize(size);
    const width = Math.max(size.x, size.z);
    if (width > 16 || width < 0.25) continue;
    const x = (box.min.x + box.max.x) / 2;
    const z = (box.min.z + box.max.z) / 2;
    const below = box.min.y + 0.05;
    const y = support(x, z, below);
    // Its base under its support or overhanging it by up to 0.5m, and its top above it.
    if (y === undefined || box.min.y > y + 0.5 || box.min.y < y - 0.5 || box.max.y < y) continue;
    const hx = size.x / 2;
    const hz = size.z / 2;
    // Slabs keep their rectangle up to the edge, with a softer, wider shade the higher they float;
    // rounded rocks get a smaller core and a wider fall-off.
    const gap = Math.max(0, box.min.y - y);
    if (flush.has(box)) shades.push([x, z, hx, hz, STEPPING_SINK.shade[0], STEPPING_SINK.shade[1], below]);
    else if (flat(box)) shades.push([x, z, hx, hz, 0.3 + gap * 0.6, 0.6, below]);
    else shades.push([x, z, hx * 0.55, hz * 0.55, Math.max(hx, hz) * 0.7, 0.55, below]);
  }
  return { shades, support, boulders: pieces.filter((box) => !flat(box)) };
}

/** Pieces on the terrace closer than this to its surface are set down onto it (m). */
const SETTLE_GAP = 0.06;

/**
 * Not in the source: the sandals were bare cork soles, read from the loungers as oval boards or
 * pebbles on the deck. A slide's band arches over each sole's front half: `along` of the sole's
 * length from its middle toward the wider (toe) end, `width` of its length wide, `rise` high (m)
 * and `thickness` thick (m), its feet just inside the sole's rim.
 */
export const SANDAL_STRAP = { along: 0.14, width: 0.3, rise: 0.042, thickness: 0.006, inset: 0.9 };
const STRAP_SEGMENTS = 14;

/** A sole's footprint: its middle, long axis and extents, from its vertices (world xyz). */
export function soleFrame(world: ArrayLike<number>, vertices: number[]) {
  let cx = 0;
  let cz = 0;
  for (const i of vertices) {
    cx += world[i * 3];
    cz += world[i * 3 + 2];
  }
  cx /= vertices.length;
  cz /= vertices.length;
  let xx = 0;
  let xz = 0;
  let zz = 0;
  let top = -Infinity;
  for (const i of vertices) {
    const dx = world[i * 3] - cx;
    const dz = world[i * 3 + 2] - cz;
    xx += dx * dx;
    xz += dx * dz;
    zz += dz * dz;
    top = Math.max(top, world[i * 3 + 1]);
  }
  const angle = 0.5 * Math.atan2(2 * xz, xx - zz);
  let ax = Math.cos(angle);
  let az = Math.sin(angle);
  const along = (i: number) => (world[i * 3] - cx) * ax + (world[i * 3 + 2] - cz) * az;
  const across = (i: number) => -(world[i * 3] - cx) * az + (world[i * 3 + 2] - cz) * ax;
  const length = Math.max(...vertices.map(along)) - Math.min(...vertices.map(along));
  const width = Math.max(...vertices.map(across)) - Math.min(...vertices.map(across));
  // The toe end is the wider: the spread across of the outer quarters at each end.
  const spread = (sign: number) => {
    const ends = vertices.filter((i) => along(i) * sign > length / 4).map(across);
    return ends.length ? Math.max(...ends) - Math.min(...ends) : 0;
  };
  if (spread(-1) > spread(1)) {
    ax = -ax;
    az = -az;
  }
  return { x: cx, z: cz, ax, az, length, width, top };
}

/** The band over a sole (soleFrame): an elliptic arch from rim to rim, `SANDAL_STRAP` sized. */
export function sandalStrap(sole: ReturnType<typeof soleFrame>) {
  const { along, width, rise, thickness, inset } = SANDAL_STRAP;
  const half = (sole.width / 2) * inset;
  const geometry = new THREE.BoxGeometry(1, thickness, sole.length * width, STRAP_SEGMENTS, 1, 1);
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i++) {
    // Box x (−0.5…0.5) runs over the arch; its y is the thickness, outward from the arch.
    const t = position.getX(i) * Math.PI;
    const nx = Math.sin(t) / half;
    const ny = Math.cos(t) / rise;
    const n = Math.hypot(nx, ny);
    const off = position.getY(i) + thickness / 2;
    position.setXY(i, half * Math.sin(t) + (off * nx) / n, rise * Math.cos(t) + (off * ny) / n);
  }
  const cx = sole.x + sole.ax * sole.length * along;
  const cz = sole.z + sole.az * sole.length * along;
  // Box x across the sole, z along it.
  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(-sole.az, 0, sole.ax),
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(sole.ax, 0, sole.az),
  );
  geometry.applyMatrix4(basis.setPosition(cx, sole.top - 0.002, cz));
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * The source's furniture on the terrace stood in the air: the cork sandal soles 3cm over the deck
 * and the loungers' bronze legs 2cm over the paving and the deck. Each sole moves down onto the
 * surface under it, and each leg's foot (its lowest 4mm) stretches down to it. Then the contact
 * shades: the soles, the feet, the side table's foot with a wider one under its top, and a turned
 * rectangle under each lounger's body (the rails that carry its four legs), which hides the sky
 * from the surface below. The surface is the deck boards and the paving, found by rays from 0.3m,
 * below every piece above it: the highest under a piece's center and corners (a leg stands over
 * the seam between two boards), and a ray through a seam under a shade takes the piece's level.
 */
export function settleTerraceProps(root: THREE.Object3D) {
  const surfaces: THREE.Mesh[] = [];
  const props: THREE.Mesh[] = [];
  const stones: THREE.Mesh[] = [];
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
    if (/outdoor ash|locally damp ash|pale mineral paving/i.test(object.material.name)) surfaces.push(object);
    else if (/mineral charcoal stone/i.test(object.material.name)) stones.push(object);
    else if (/cork sandal sole|blackened bronze/i.test(object.material.name)) props.push(object);
  });
  const surface = createDownwardRay(surfaces, 0.3);
  const tabletop = createDownwardRay(stones, 0.62);
  // Under a piece's footprint: its center and corners, the highest (a leg may stand over a seam).
  const footing = (box: THREE.Box3) => {
    const heights = [
      [box.min.x + box.max.x, box.min.z + box.max.z].map((sum) => sum / 2),
      [box.min.x, box.min.z],
      [box.max.x, box.min.z],
      [box.min.x, box.max.z],
      [box.max.x, box.max.z],
    ].flatMap(([x, z]) => surface(x, z) ?? []);
    return heights.length ? Math.max(...heights) : undefined;
  };
  const near =
    (level: number): TerraceSupport =>
    (x, z) => {
      const y = surface(x, z);
      return y === undefined || Math.abs(y - level) > 0.02 ? level : y;
    };
  const contacts: Contact[] = [];
  const legs: { x: number; z: number; top: number }[] = [];
  const rails: THREE.Box3[] = [];
  const size = new THREE.Vector3();
  const p = new THREE.Vector3();
  let settled = 0;
  const straps: THREE.BufferGeometry[] = [];
  for (const mesh of props) {
    const { world, pieces } = connectedPieces(mesh);
    const position = mesh.geometry.attributes.position;
    const toLocal = mesh.matrixWorld.clone().invert();
    const sole = /cork sandal sole/i.test((mesh.material as THREE.Material).name);
    let moved = false;
    for (const { vertices, box } of pieces) {
      box.getSize(size);
      const x = (box.min.x + box.max.x) / 2;
      const z = (box.min.z + box.max.z) / 2;
      // The tea in a cup, a thin disc over the side table: the cup's own shade on the stone.
      if (!sole && size.y < 0.015 && Math.max(size.x, size.z) > 0.05 && Math.max(size.x, size.z) < 0.12) {
        const table = box.min.y > 0.3 ? tabletop(x, z) : undefined;
        if (table !== undefined && box.min.y - table < 0.15)
          contacts.push([x, z, 0, 0, 0.13, 0.75, undefined, 0, () => table]);
        continue;
      }
      const top = footing(box);
      if (top === undefined) continue;
      const gap = box.min.y - top;
      const reach = Math.max(size.x, size.z);
      if (!sole && size.y >= 0.6 && reach >= 0.5 && gap > 0.1 && gap < 0.4) rails.push(box);
      // The pergola's posts, let into the deck.
      if (!sole && size.y > 2 && reach < 0.12 && gap < 0 && gap > -0.12) {
        contacts.push([x, z, 0, 0, 0.2, 0.75, undefined, 0, near(top)]);
        continue;
      }
      // Soles and legs: a flat piece, or a post no wider than 12cm and lower than 0.6m.
      const leg = !sole && size.y < 0.6 && reach < 0.12;
      if (sole ? size.y > 0.08 : !leg && !(size.y < 0.6 && reach < 0.25)) continue;
      if (gap > SETTLE_GAP || gap < -0.05) continue;
      if (gap > 0.003 && (sole || leg)) {
        for (const i of vertices) {
          p.fromArray(world, i * 3);
          if (sole) p.y -= gap;
          else if (p.y < box.min.y + 0.004) p.y = top;
          else continue;
          position.setXYZ(i, ...p.applyMatrix4(toLocal).toArray());
        }
        moved = true;
        settled++;
      }
      // Inside the oval sole's outline, so the rectangle's corners do not show past its rim.
      if (sole) {
        contacts.push([x, z, size.x * 0.35, size.z * 0.4, 0.12, 0.9, undefined, 0, near(top)]);
        const settledWorld = Float32Array.from(world);
        if (gap > 0.003) for (const i of vertices) settledWorld[i * 3 + 1] -= gap;
        straps.push(sandalStrap(soleFrame(settledWorld, vertices)));
      } else if (leg) {
        contacts.push([x, z, 0, 0, 0.08, 0.5, undefined, 0, near(top)]);
        legs.push({ x, z, top });
      } else {
        // The side table's foot, and the sky its top (a 0.3m disc at the feet's height) hides.
        contacts.push([x, z, 0, 0, 0.18, 0.5, undefined, 0, near(top)]);
        contacts.push([x, z, 0, 0, 0.5, 0.25, undefined, 0, near(top)]);
      }
    }
    if (!moved) continue;
    position.needsUpdate = true;
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  }
  // A lounger: two rails, each carrying a pair of legs, side by side (parallel, 0.3–1.2m apart, not
  // shifted along). The rails' own footprints need not overlap.
  const within = (box: THREE.Box3, x: number, z: number) =>
    x >= box.min.x - 0.02 && x <= box.max.x + 0.02 && z >= box.min.z - 0.02 && z <= box.max.z + 0.02;
  const pairs = rails
    .map((rail) => legs.filter((leg) => within(rail, leg.x, leg.z)))
    .filter((pair) => pair.length === 2)
    .map(([a, b]) => {
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      return {
        feet: [a, b],
        ax: (b.x - a.x) / length,
        az: (b.z - a.z) / length,
        x: (a.x + b.x) / 2,
        z: (a.z + b.z) / 2,
      };
    });
  const used = new Set<number>();
  pairs.forEach((pair, i) => {
    if (used.has(i)) return;
    const j = pairs.findIndex((other, k) => {
      if (k === i || used.has(k) || Math.abs(pair.ax * other.ax + pair.az * other.az) < 0.98) return false;
      const dx = other.x - pair.x;
      const dz = other.z - pair.z;
      const across = Math.abs(dx * pair.az - dz * pair.ax);
      return across > 0.3 && across < 1.2 && Math.abs(dx * pair.ax + dz * pair.az) < 0.3;
    });
    if (j < 0) return;
    used.add(i).add(j);
    const feet = [...pair.feet, ...pairs[j].feet];
    const { ax, az } = pair;
    const cx = feet.reduce((sum, leg) => sum + leg.x, 0) / feet.length;
    const cz = feet.reduce((sum, leg) => sum + leg.z, 0) / feet.length;
    const along = Math.max(...feet.map((leg) => Math.abs((leg.x - cx) * ax + (leg.z - cz) * az)));
    const across = Math.max(...feet.map((leg) => Math.abs((leg.x - cx) * az - (leg.z - cz) * ax)));
    const level = Math.max(...feet.map((leg) => leg.top));
    contacts.push([cx, cz, across, along, 0.3, 0.35, undefined, Math.atan2(ax, az), near(level)]);
  });
  if (straps.length) {
    const strap = new THREE.Mesh(
      mergeGeometries(straps),
      new THREE.MeshStandardMaterial({ name: 'V4 | sandal strap', color: 0x2e2925, roughness: 0.75 }),
    );
    strap.name = 'Sandal straps';
    strap.castShadow = true;
    strap.receiveShadow = true;
    root.add(strap);
    for (const geometry of straps) geometry.dispose();
  }
  return { contacts, settled, loungers: used.size / 2, straps: straps.length };
}

/**
 * The source's ornamental grass clumps (`Ornamental_grass_blade`) are rooted at the centers of the
 * boulders on the plinth's edge (also so in the source), so their blades stuck out of the rock tops
 * like hair. Each clump moves to its boulder's rim on the far side from the courtyard (the origin
 * lies between the sauna, the plunge and the terrace, so every stage looks at the near side), and
 * down onto the support there: the terrain or the plinth. Where a wall stands close behind, the
 * clump turns up to 90° aside to a side with room for its blades (`clear`: nothing but the boulder
 * itself in the way from a point along a direction within a distance), or stays. A clump is the grass within half a meter of
 * a boulder's outline that reaches inside it. Returns the number of clumps moved.
 */
export function tuckGrassBehindBoulders(
  root: THREE.Object3D,
  boulders: THREE.Box3[],
  support: (x: number, z: number, below: number) => number | undefined,
  clearAround: (
    boulders: THREE.Box3[],
  ) => (from: THREE.Vector3, direction: THREE.Vector3, far: number, boulder: THREE.Box3) => boolean,
) {
  const p = new THREE.Vector3();
  const size = new THREE.Vector3();
  const clumps: {
    position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    world: Float32Array;
    toLocal: THREE.Matrix4;
    boulder: THREE.Box3;
    vertices: number[];
    base: number;
  }[] = [];
  const grass: THREE.Mesh[] = [];
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && object.name.startsWith('Ornamental_grass_blade')) grass.push(object);
  });
  for (const mesh of grass) {
    const position = mesh.geometry.attributes.position;
    const world = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++)
      p.fromBufferAttribute(position, i)
        .applyMatrix4(mesh.matrixWorld)
        .toArray(world, i * 3);
    const toLocal = mesh.matrixWorld.clone().invert();
    for (const boulder of boulders) {
      boulder.getSize(size);
      const reach = Math.max(size.x, size.z) / 2;
      const cx = (boulder.min.x + boulder.max.x) / 2;
      const cz = (boulder.min.z + boulder.max.z) / 2;
      if (reach < 0.12 || reach > 0.75 || Math.hypot(cx, cz) < 1) continue;
      const vertices: number[] = [];
      let inside = false;
      let base = Infinity;
      for (let i = 0; i < position.count; i++) {
        p.fromArray(world, i * 3);
        if (Math.hypot(p.x - cx, p.z - cz) > reach + 0.5) continue;
        vertices.push(i);
        inside ||= boulder.containsPoint(p);
        base = Math.min(base, p.y);
      }
      if (inside) clumps.push({ position, world, toLocal, boulder, vertices, base });
    }
  }
  if (!clumps.length) return 0;
  const clear = clearAround(clumps.map(({ boulder }) => boulder));
  const from = new THREE.Vector3();
  const direction = new THREE.Vector3();
  let moved = 0;
  for (const { position, world, toLocal, boulder, vertices, base } of clumps) {
    boulder.getSize(size);
    const reach = Math.max(size.x, size.z) / 2;
    const cx = (boulder.min.x + boulder.max.x) / 2;
    const cz = (boulder.min.z + boulder.max.z) / 2;
    let spread = 0;
    for (const i of vertices) spread = Math.max(spread, Math.hypot(world[i * 3] - cx, world[i * 3 + 2] - cz));
    const shift = reach * 0.9;
    const outward = Math.atan2(cz, cx);
    const turn = [0, 1, -1, 2, -2].find((k) => {
      const angle = outward + (k * Math.PI) / 4;
      direction.set(Math.cos(angle), 0, Math.sin(angle));
      return [0.3, 0.6].every((h) => clear(from.set(cx, base + h, cz), direction, shift + spread + 0.05, boulder));
    });
    if (turn === undefined) continue;
    const dx = Math.cos(outward + (turn * Math.PI) / 4) * shift;
    const dz = Math.sin(outward + (turn * Math.PI) / 4) * shift;
    const ground = support(cx + dx, cz + dz, base + 0.05);
    // Down onto a lower terrace edge or into the gravel trench, never up into the air.
    const dy = ground === undefined ? 0 : Math.min(0, Math.max(-0.5, ground - base));
    for (const i of vertices) {
      p.fromArray(world, i * 3);
      p.set(p.x + dx, p.y + dy, p.z + dz).toArray(world, i * 3);
      position.setXYZ(i, ...p.applyMatrix4(toLocal).toArray());
    }
    position.needsUpdate = true;
    moved++;
  }
  for (const mesh of grass) {
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  }
  return moved;
}
