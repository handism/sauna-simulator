import * as THREE from 'three';
import { cardFinder } from './woodlandCrowns';

/**
 * Share of the woodland trees that keep their leaves through autumn and winter. Chosen tree by tree
 * (`woodlandTrees`), they keep 36% of the cards, near the 35% the seasonal probes were baked with.
 */
export const EVERGREEN_SHARE = 0.35;
/** Evergreen crowns are a deeper, cooler green than the deciduous summer tones. */
const EVERGREEN_TINT = new THREE.Color(0.58, 0.7, 0.6);
export const WOODLAND_CARD = /^V6 woodland leaf \d+ card$/;

/**
 * A choice by the trunk's position (to 10cm, so rounding in the base does not flip it) that survives
 * material batching and index reordering.
 */
export function isEvergreenTree(x: number, z: number) {
  let h = Math.imul(Math.round(x * 10), 0x9e3779b1) ^ Math.imul(Math.round(z * 10), 0x85ebca77);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296 < EVERGREEN_SHARE;
}

/** A connected piece of the bark: one exported branch curve, with its vertices in world space. */
export type BarkPiece = { mesh: THREE.Mesh; world: Float32Array; vertices: number[]; low: number; high: number };

/** Every connected piece of the `Tree bark` meshes (each exported branch curve is one piece). */
export function barkPieces(root: THREE.Object3D) {
  const found: BarkPiece[] = [];
  const p = new THREE.Vector3();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || Array.isArray(object.material) || !/tree bark/i.test(object.material.name))
      return;
    const position = object.geometry.attributes.position;
    const index = object.geometry.index;
    const parent = Int32Array.from({ length: position.count }, (_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    // Each exported branch curve is one connected piece, so the index alone finds the trunks.
    const world = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++)
      p.fromBufferAttribute(position, i)
        .applyMatrix4(object.matrixWorld)
        .toArray(world, i * 3);
    const corners = index ? index.count : position.count;
    for (let t = 0; t < corners; t += 3) {
      const at = (k: number) => (index ? index.getX(t + k) : t + k);
      parent[find(at(1))] = find(at(0));
      parent[find(at(2))] = find(at(0));
    }
    const pieces = new Map<number, number[]>();
    for (let i = 0; i < position.count; i++) {
      const list = pieces.get(find(i)) ?? [];
      list.push(i);
      pieces.set(find(i), list);
    }
    for (const vertices of pieces.values()) {
      let low = Infinity;
      let high = -Infinity;
      for (const i of vertices) {
        low = Math.min(low, world[i * 3 + 1]);
        high = Math.max(high, world[i * 3 + 1]);
      }
      found.push({ mesh: object, world, vertices, low, high });
    }
  });
  return found;
}

export const isTrunk = (piece: BarkPiece) => piece.low <= 0.6 && piece.high - piece.low >= 2;

/** The mean position across the ground of a piece's vertices from `low` up to below `high`. */
function meanAcross(piece: BarkPiece, low: number, high: number) {
  const mean = new THREE.Vector2();
  let n = 0;
  for (const i of piece.vertices) {
    const y = piece.world[i * 3 + 1];
    if (y < low || y >= high) continue;
    mean.x += piece.world[i * 3];
    mean.y += piece.world[i * 3 + 2];
    n++;
  }
  return n ? mean.divideScalar(n) : null;
}

/** The base (mean of the lowest 0.3m) of every bark piece rising more than 2m from near the ground. */
export function trunkBases(root: THREE.Object3D) {
  return barkPieces(root)
    .filter(isTrunk)
    .map((piece) => meanAcross(piece, -Infinity, piece.low + 0.3)!);
}

/** Trunk pieces whose bases are nearer than this (m) are one tree. */
export const TREE_GROUP = 1.3;

/**
 * The woodland's trees: its trunk pieces, their bases, the piece each belongs to as a tree (`owner`,
 * the tallest piece within `TREE_GROUP` of it, chained) and whether that tree is evergreen. Many
 * trees were exported as a tall trunk with lower pieces beside it (a 9.7m trunk had three of 2–2.6m
 * within 0.6m); chosen piece by piece, a tree kept a green fragment of its crown in winter.
 */
export function woodlandTrees(root: THREE.Object3D) {
  const bark = barkPieces(root);
  const pieces = bark.filter(isTrunk);
  const bases = pieces.map((piece) => meanAcross(piece, -Infinity, piece.low + 0.3)!);
  const parent = pieces.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let i = 0; i < pieces.length; i++)
    for (let j = i + 1; j < pieces.length; j++)
      if (bases[i].distanceTo(bases[j]) < TREE_GROUP) parent[find(j)] = find(i);
  const tallest = new Map<number, number>();
  pieces.forEach((piece, i) => {
    const group = find(i);
    const best = tallest.get(group);
    if (best === undefined || piece.high > pieces[best].high) tallest.set(group, i);
  });
  const owner = pieces.map((_, i) => tallest.get(find(i))!);
  const chosen = owner.map((tree) => isEvergreenTree(bases[tree].x, bases[tree].y));
  const axes = pieces.map(trunkAxis);
  const cells = new Map<string, number[]>();
  const cellOf = (x: number, z: number) => `${Math.floor(x / 5)},${Math.floor(z / 5)}`;
  bases.forEach((base, i) => {
    const key = cellOf(base.x, base.y);
    cells.set(key, [...(cells.get(key) ?? []), i]);
  });
  const at = new THREE.Vector2();
  const ground = new THREE.Vector2();
  /**
   * The tree (its `owner` piece) of a point in a crown, or -1: the trunk piece nearest across the
   * ground at the point's height, counting the height above the piece's top too, within 5m across.
   * By the ground alone, the high cards of a tall tree went to a 3m piece 2m beside it, and stood
   * as a green column beside the bare trunk in winter.
   */
  const treeOf = (point: THREE.Vector3) => {
    let nearest = -1;
    let best = Infinity;
    const [cx, cz] = [Math.floor(point.x / 5), Math.floor(point.z / 5)];
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const i of cells.get(`${cx + dx},${cz + dz}`) ?? []) {
          const across = axes[i](point.y, at).distanceToSquared(ground.set(point.x, point.z));
          if (across >= 25) continue;
          const d = across + Math.max(0, point.y - pieces[i].high) ** 2;
          if (d < best) [best, nearest] = [d, i];
        }
    return nearest < 0 ? -1 : owner[nearest];
  };
  return { bark, pieces, owner, chosen, axes, treeOf };
}

/**
 * A trunk's axis across the ground by height: the mean of its vertices in 0.5m steps, between the
 * steps' middles linearly and held past the lowest and highest.
 */
function trunkAxis(piece: BarkPiece) {
  const heights: number[] = [];
  const centers: THREE.Vector2[] = [];
  for (let low = piece.low; low < piece.high; low += 0.5) {
    const mean = meanAcross(piece, low, low + 0.5);
    if (!mean) continue;
    heights.push(Math.min(low + 0.25, (low + piece.high) / 2));
    centers.push(mean);
  }
  return (y: number, out: THREE.Vector2) => {
    if (y <= heights[0]) return out.copy(centers[0]);
    for (let k = 1; k < heights.length; k++)
      if (y <= heights[k])
        return out.lerpVectors(centers[k - 1], centers[k], (y - heights[k - 1]) / (heights[k] - heights[k - 1]));
    return out.copy(centers[centers.length - 1]);
  };
}

/**
 * The nearest of the trunk bases to a point on the ground and its squared distance, or -1 past 5m.
 * Trunks go in 5m cells: a card's nearest trunk within 5m is in its cell or the eight around it.
 */
export function trunkFinder(trunks: THREE.Vector2[]) {
  const cells = new Map<string, number[]>();
  const cellOf = (x: number, z: number) => `${Math.floor(x / 5)},${Math.floor(z / 5)}`;
  trunks.forEach((base, i) => {
    const key = cellOf(base.x, base.y);
    cells.set(key, [...(cells.get(key) ?? []), i]);
  });
  return (x: number, z: number) => {
    let nearest = -1;
    let best = Infinity;
    const [cx, cz] = [Math.floor(x / 5), Math.floor(z / 5)];
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const i of cells.get(`${cx + dx},${cz + dz}`) ?? []) {
          const d = (trunks[i].x - x) ** 2 + (trunks[i].y - z) ** 2;
          if (d < best) [best, nearest] = [d, i];
        }
    return [nearest, best] as const;
  };
}

/**
 * Not in the source: the evergreen crowns' cone. The woodland's trees all carry their cards as a
 * broadleaf crown high on a bare stem, so the evergreen share read as summer broadleaf trees in the
 * snow even with the needle mask. The cone starts `BASE` of the way up (at least `LOW` above the
 * ground), reaches `TIP` past the highest card or `TRUNK_COVER` past the trunk's top (a trunk taller
 * than its cards stood bare above the crown), and is `SLENDER` times its height across at the
 * base (clamped to `RADIUS`); `JITTER` frays its outline card by card. The cards shrink to `CARD`
 * of their size at the base and `CARD_TIP` at the tip: at full size the near trees' needle sprays
 * still blurred into broad leaves, and even cards up the cone left a blunt tuft at its top. In
 * the upper cone (`CARD_TIP_FROM` and up) a card is also capped so its edge stands at most
 * `CARD_TIP_MARGIN` past the cone's surface (never below `CARD_TIP_FLOOR`): a large card near
 * the tip otherwise floated beside the narrowing cone as a loose leaf spray.
 * every `TIER` meters reach out fully and their branches shorten by `TIER_DEPTH` up to the next. Each
 * card turns `FACE` of the way to face out of the cone, raised `RAISE` (± `RAISE_JITTER`) rad toward
 * the sky: with their tilts kept the cards met the eye edge-on as often as not, and a near
 * tree read as a column of loose leaves with the sky between them. The cone follows the trunk's
 * axis up (trunks lean up to 1.2m), and `BRANCH_*` fit the branches into it (fitEvergreenBranches).
 */
export const EVERGREEN_CONE = {
  BASE: 0.3,
  LOW: 0.9,
  TIP: 0.5,
  SLENDER: 0.26,
  RADIUS: [1.1, 2.1] as [number, number],
  JITTER: 0.18,
  CARD: 1.05,
  CARD_TIP: 0.6,
  CARD_TIP_FROM: 0.7,
  CARD_TIP_MARGIN: 0.3,
  CARD_TIP_FLOOR: 0.25,
  TIER: 1.1,
  TIER_DEPTH: 0.3,
  FACE: 0.8,
  RAISE: 0.45,
  RAISE_JITTER: 0.25,
  TRUNK_COVER: 0.3,
  BRANCH_TOUCH: 0.4,
  BRANCH_FIT: 0.8,
  BRANCH_STUB: 0.35,
  BRANCH_MIN: 0.08,
};

const cardHash = (x: number, z: number) => {
  let h = Math.imul(Math.round(x * 100), 0x27d4eb2d) ^ Math.imul(Math.round(z * 100), 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
};

/** An evergreen tree's cone: its trunk's axis by height, its base and tip heights and base radius. */
type Cone = {
  axis: (y: number, out: THREE.Vector2) => THREE.Vector2;
  top: number;
  bottom: number;
  radius: number;
};

/**
 * Not in the source: shortens the evergreen trees' branches into their cones. The woodland's bare
 * branches reach up to 3.9m from the trunk (half past 1.15m) and stood out of the cone of needles as
 * a deciduous tree's in winter. A branch piece belongs to the nearest trunk's tree when it touches
 * that trunk's axis (within `BRANCH_TOUCH`); it scales about the point nearest the axis until every
 * vertex is within `BRANCH_FIT` of the cone's radius at its height, or `BRANCH_STUB` below the cone.
 * Returns the number of branches shortened.
 */
function fitEvergreenBranches(bark: BarkPiece[], treeOf: (point: THREE.Vector3) => number, cones: Map<number, Cone>) {
  const at = new THREE.Vector2();
  const point = new THREE.Vector3();
  const anchor = new THREE.Vector3();
  const toLocal = new THREE.Matrix4();
  const changed = new Set<THREE.Mesh>();
  let shortened = 0;
  for (const piece of bark) {
    if (isTrunk(piece)) continue;
    const { world, vertices } = piece;
    point.set(0, 0, 0);
    for (const i of vertices) point.add(anchor.fromArray(world, i * 3));
    const cone = cones.get(treeOf(point.divideScalar(vertices.length)));
    if (!cone) continue;
    const allowed = (y: number) => {
      const t = (y - cone.bottom) / (cone.top - cone.bottom);
      if (t < 0) return EVERGREEN_CONE.BRANCH_STUB;
      return (cone.radius * (1 - Math.min(t, 1)) + 0.15) * EVERGREEN_CONE.BRANCH_FIT;
    };
    let nearest = Infinity;
    let root = -1;
    let scale = 1;
    for (const i of vertices) {
      const y = world[i * 3 + 1];
      cone.axis(y, at);
      const d = Math.hypot(world[i * 3] - at.x, world[i * 3 + 2] - at.y);
      if (d < nearest) [nearest, root] = [d, i];
    }
    if (nearest > EVERGREEN_CONE.BRANCH_TOUCH) continue;
    anchor.fromArray(world, root * 3);
    for (const i of vertices) {
      const y = world[i * 3 + 1];
      cone.axis(y, at);
      const reach = Math.hypot(world[i * 3] - at.x, world[i * 3 + 2] - at.y);
      const out = reach - nearest;
      if (out > 1e-3) scale = Math.min(scale, Math.max(allowed(y) - nearest, 0) / out);
    }
    scale = Math.max(scale, EVERGREEN_CONE.BRANCH_MIN);
    if (scale >= 1) continue;
    shortened++;
    const { mesh } = piece;
    const position = mesh.geometry.attributes.position as THREE.BufferAttribute;
    toLocal.copy(mesh.matrixWorld).invert();
    for (const i of vertices) {
      point
        .fromArray(world, i * 3)
        .sub(anchor)
        .multiplyScalar(scale)
        .add(anchor);
      point.toArray(world, i * 3);
      point.applyMatrix4(toLocal);
      position.setXYZ(i, point.x, point.y, point.z);
    }
    changed.add(mesh);
  }
  for (const mesh of changed) {
    mesh.geometry.attributes.position.needsUpdate = true;
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  }
  return shortened;
}

/**
 * Moves the cards of the evergreen trees (`isEvergreenTree`) into a slender tiered cone around
 * their trunk, keeping each card's bearing from the trunk and turning it mostly to face out. Cards
 * go up the cone by their height's rank in the tree, denser low where the cone is wider, and out by
 * their distance's rank, mostly toward the surface where they make the outline. Call before
 * roundWoodlandCrowns, so the crown normals and the forest floor's footprints follow the cone.
 * Returns the numbers of cards moved and of branches shortened (fitEvergreenBranches).
 */
export function shapeEvergreenCones(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const { bark, pieces: trunkPieces, chosen, axes, treeOf } = woodlandTrees(root);
  if (!chosen.some(Boolean)) return { cards: 0, branches: 0 };
  const cards: { mesh: THREE.Mesh; first: number; center: THREE.Vector3; tree: number }[] = [];
  const local = new THREE.Vector3();
  root.traverse((object) => {
    if (
      !(object instanceof THREE.Mesh) ||
      Array.isArray(object.material) ||
      !WOODLAND_CARD.test(object.material.name) ||
      !object.geometry.index
    )
      return;
    const { index } = object.geometry;
    const position = object.geometry.attributes.position;
    for (let t = 0; t < index.count; t += 6) {
      const center = new THREE.Vector3();
      for (let k = t; k < t + 6; k++) center.add(local.fromBufferAttribute(position, index.getX(k)));
      center.multiplyScalar(1 / 6).applyMatrix4(object.matrixWorld);
      const tree = treeOf(center);
      if (tree < 0 || !chosen[tree]) continue;
      cards.push({ mesh: object, first: t, center, tree });
      // splitEvergreenWoodland moves these cards whatever trunk they end up nearest.
      ((object.userData.suiEvergreenCards ??= new Set<number>()) as Set<number>).add(t);
    }
  });
  const byTree = new Map<number, typeof cards>();
  for (const card of cards) byTree.set(card.tree, [...(byTree.get(card.tree) ?? []), card]);
  const moved = new Map<THREE.Mesh, Set<number>>();
  const target = new THREE.Vector3();
  const toLocal = new THREE.Matrix4();
  const corner = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const facing = new THREE.Vector3();
  const out = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const none = new THREE.Quaternion();
  const full = new THREE.Quaternion();
  const toWorld = new THREE.Matrix3();
  const toNormal = new THREE.Matrix3();
  const axisPoint = new THREE.Vector2();
  const cones = new Map<number, Cone>();
  for (const [tree, list] of byTree) {
    const axis = axes[tree];
    const across = (c: (typeof list)[number]) => axis(c.center.y, new THREE.Vector2());
    const distance = (c: (typeof list)[number]) => across(c).distanceTo(axisPoint.set(c.center.x, c.center.z));
    // Over the trunk's tip too, which otherwise stood bare above the crown.
    const top = Math.max(
      Math.max(...list.map((c) => c.center.y)) + EVERGREEN_CONE.TIP,
      trunkPieces[tree].high + EVERGREEN_CONE.TRUNK_COVER,
    );
    const bottom = Math.max(EVERGREEN_CONE.LOW, top * EVERGREEN_CONE.BASE);
    const [low, high] = EVERGREEN_CONE.RADIUS;
    const radius = THREE.MathUtils.clamp((top - bottom) * EVERGREEN_CONE.SLENDER, low, high);
    const heightRank = new Map([...list].sort((a, b) => a.center.y - b.center.y).map((c, i) => [c, i]));
    const outRank = new Map([...list].sort((a, b) => distance(a) - distance(b)).map((c, i) => [c, i]));
    const last = Math.max(1, list.length - 1);
    cones.set(tree, { axis, top, bottom, radius });
    for (const card of list) {
      // Cone surface area by height falls as (1 − t): the inverse of its share up to t.
      // At the middle of each card's share, so the highest card stays by the next ones: at the
      // very tip it floated about half a meter over the crown.
      const t = 1 - Math.sqrt(1 - (heightRank.get(card)! + 0.5) / list.length);
      const depth = 0.4 + 0.6 * Math.sqrt(outRank.get(card)! / last);
      const hash = cardHash(card.center.x, card.center.z);
      const fray = 1 + EVERGREEN_CONE.JITTER * (2 * hash - 1);
      const height = t * (top - bottom);
      const whorl = 1 - EVERGREEN_CONE.TIER_DEPTH * ((height / EVERGREEN_CONE.TIER) % 1);
      const reach = (radius * (1 - t) + 0.15) * depth * fray * whorl;
      const from = across(card);
      const bearing = Math.atan2(card.center.z - from.y, card.center.x - from.x);
      // Around the trunk's axis at the card's new height, so a leaning trunk keeps its crown.
      const { x, y: z } = axis(bottom + height, axisPoint);
      target.set(x + Math.cos(bearing) * reach, bottom + height, z + Math.sin(bearing) * reach);
      const { index } = card.mesh.geometry;
      const position = card.mesh.geometry.attributes.position as THREE.BufferAttribute;
      const normal = card.mesh.geometry.attributes.normal as THREE.BufferAttribute | undefined;
      toWorld.getNormalMatrix(card.mesh.matrixWorld);
      // The turn toward facing out, in world space: the card's normal (either side) to the slope.
      for (let k = 0; k < 4; k++)
        corner[k].fromBufferAttribute(position, index!.getX(card.first + k)).applyMatrix4(card.mesh.matrixWorld);
      facing.subVectors(corner[1], corner[0]).cross(out.subVectors(corner[2], corner[0])).normalize();
      const raise =
        EVERGREEN_CONE.RAISE + EVERGREEN_CONE.RAISE_JITTER * (2 * cardHash(card.center.z, card.center.x) - 1);
      out.set(Math.cos(bearing) * Math.cos(raise), Math.sin(raise), Math.sin(bearing) * Math.cos(raise));
      if (facing.dot(out) < 0) facing.negate();
      full.setFromUnitVectors(facing, out);
      turn.slerpQuaternions(none, full, EVERGREEN_CONE.FACE);
      let size = EVERGREEN_CONE.CARD + (EVERGREEN_CONE.CARD_TIP - EVERGREEN_CONE.CARD) * t;
      if (t >= EVERGREEN_CONE.CARD_TIP_FROM) {
        // Keep the card's edge within CARD_TIP_MARGIN of the cone's surface at its height.
        let halfExtent = 0;
        for (const c of corner) halfExtent = Math.max(halfExtent, c.sub(card.center).applyQuaternion(turn).length());
        const room = radius * (1 - t) + 0.15 + EVERGREEN_CONE.CARD_TIP_MARGIN - reach;
        size = Math.max(EVERGREEN_CONE.CARD_TIP_FLOOR, Math.min(size, room / halfExtent));
      }
      // The move in the mesh's own space (the garden's meshes are not scaled or rotated per tree).
      toLocal.copy(card.mesh.matrixWorld).invert();
      const done = moved.get(card.mesh) ?? new Set<number>();
      moved.set(card.mesh, done);
      for (let k = card.first; k < card.first + 6; k++) {
        const vertex = index!.getX(k);
        if (done.has(vertex)) continue;
        done.add(vertex);
        local
          .fromBufferAttribute(position, vertex)
          .applyMatrix4(card.mesh.matrixWorld)
          .sub(card.center)
          .applyQuaternion(turn)
          .multiplyScalar(size)
          .add(target)
          .applyMatrix4(toLocal);
        position.setXYZ(vertex, local.x, local.y, local.z);
        if (!normal) continue;
        local.fromBufferAttribute(normal, vertex).applyMatrix3(toWorld).applyQuaternion(turn);
        local.applyMatrix3(toNormal.copy(toWorld).invert()).normalize();
        normal.setXYZ(vertex, local.x, local.y, local.z);
      }
    }
  }
  for (const mesh of moved.keys()) {
    mesh.geometry.attributes.position.needsUpdate = true;
    if (mesh.geometry.attributes.normal) mesh.geometry.attributes.normal.needsUpdate = true;
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  }
  return { cards: cards.length, branches: fitEvergreenBranches(bark, treeOf, cones) };
}

/** The center of every woodland card under `root`, evergreen ones too, in world space. */
export function woodlandCardCenters(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const centers: THREE.Vector3[] = [];
  const corner = new THREE.Vector3();
  root.traverse((object) => {
    if (
      !(object instanceof THREE.Mesh) ||
      Array.isArray(object.material) ||
      !WOODLAND_CARD.test(object.material.name.replace(/ evergreen$/, '')) ||
      !object.geometry.index
    )
      return;
    const { index } = object.geometry;
    const position = object.geometry.attributes.position;
    for (let t = 0; t + 6 <= index.count; t += 6) {
      const center = new THREE.Vector3();
      for (let k = t; k < t + 6; k++) center.add(corner.fromBufferAttribute(position, index.getX(k)));
      centers.push(center.multiplyScalar(1 / 6).applyMatrix4(object.matrixWorld));
    }
  });
  return centers;
}

/**
 * Not in the source: leaves for the deciduous trunks' bare tips. Some trunks rise up to 0.8m past
 * their highest leaves and stood over the crowns as needles. Where no card is within `gap` (m) of a
 * tip, cards from inside the tree's crown move onto the trunk, every `step` down from `over` above
 * the tip until the crown, `out` from the axis; a tree keeps at least `keep` of its cards. In winter
 * they fall with the others and the bare trunk stays as it was.
 */
export const TRUNK_TIP = { gap: 0.4, step: 0.28, over: 0.08, out: 0.14, keep: 0.8, inner: 0.5 };

/**
 * Covers the bare trunk tips (`TRUNK_TIP`). Call after shapeEvergreenCones and gatherStrayCards
 * (which would pull the cards back) and before roundWoodlandCrowns. Returns the number of cards moved.
 */
export function coverTrunkTips(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const { pieces, owner, chosen, axes, treeOf } = woodlandTrees(root);
  type Card = { mesh: THREE.Mesh; first: number; center: THREE.Vector3; size: number };
  const byTree = new Map<number, Card[]>();
  const all: THREE.Vector3[] = [];
  const corner = new THREE.Vector3();
  root.traverse((object) => {
    if (
      !(object instanceof THREE.Mesh) ||
      Array.isArray(object.material) ||
      !WOODLAND_CARD.test(object.material.name) ||
      !object.geometry.index
    )
      return;
    const { index } = object.geometry;
    const position = object.geometry.attributes.position;
    const evergreen = object.userData.suiEvergreenCards as Set<number> | undefined;
    for (let t = 0; t + 6 <= index.count; t += 6) {
      const at = (k: number) =>
        new THREE.Vector3().fromBufferAttribute(position, index.getX(t + k)).applyMatrix4(object.matrixWorld);
      const corners = [0, 1, 2, 3, 4, 5].map(at);
      const center = corner.set(0, 0, 0).clone();
      for (const c of corners) center.add(c);
      center.multiplyScalar(1 / 6);
      all.push(center);
      if (evergreen?.has(t)) continue;
      const tree = treeOf(center);
      if (tree < 0 || chosen[tree]) continue;
      const size = Math.max(...corners.map((c) => c.distanceTo(center)));
      const list = byTree.get(tree);
      const card = { mesh: object, first: t, center, size };
      if (list) list.push(card);
      else byTree.set(tree, [card]);
    }
  });
  const find = cardFinder(all);
  const tip = new THREE.Vector3();
  const across = new THREE.Vector2();
  const shift = new THREE.Vector3();
  const toLocal = new THREE.Matrix4();
  const changed = new Set<THREE.Mesh>();
  let covered = 0;
  pieces.forEach((piece, i) => {
    const cards = byTree.get(owner[i]);
    if (!cards) return;
    const bare = (y: number) => {
      axes[i](y, across);
      tip.set(across.x, y, across.y);
      return !find(tip, TRUNK_TIP.gap).length;
    };
    if (!bare(piece.high)) return;
    const heights: number[] = [];
    for (let y = piece.high; y > piece.low + 1 && bare(y); y -= TRUNK_TIP.step) heights.push(y);
    // The largest cards of the crown's inner half, which the others hide.
    const middle = new THREE.Vector3();
    for (const card of cards) middle.add(card.center);
    middle.multiplyScalar(1 / cards.length);
    const spare = [...cards]
      .sort((a, b) => a.center.distanceToSquared(middle) - b.center.distanceToSquared(middle))
      .slice(0, Math.floor(cards.length * TRUNK_TIP.inner))
      .sort((a, b) => b.size - a.size)
      .slice(0, Math.floor(cards.length * (1 - TRUNK_TIP.keep)));
    heights.slice(0, spare.length).forEach((height, n) => {
      const { mesh, first, center } = spare[n];
      const y = height + TRUNK_TIP.over;
      axes[i](y, across);
      const turn = n * 2.4;
      const out = n ? TRUNK_TIP.out : 0;
      shift.set(across.x + Math.cos(turn) * out, y, across.y + Math.sin(turn) * out).sub(center);
      cards.splice(cards.indexOf(spare[n]), 1);
      const { index } = mesh.geometry;
      const position = mesh.geometry.attributes.position as THREE.BufferAttribute;
      toLocal.copy(mesh.matrixWorld).invert();
      for (const vertex of new Set([0, 1, 2, 3, 4, 5].map((k) => index!.getX(first + k)))) {
        corner.fromBufferAttribute(position, vertex).applyMatrix4(mesh.matrixWorld).add(shift).applyMatrix4(toLocal);
        position.setXYZ(vertex, corner.x, corner.y, corner.z);
      }
      changed.add(mesh);
      covered++;
    });
  });
  for (const mesh of changed) {
    mesh.geometry.attributes.position.needsUpdate = true;
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  }
  return covered;
}

/** The listed vertices and the triangles among them, as a compact indexed geometry. */
function subset(geometry: THREE.BufferGeometry, vertices: number[], triangles: number[]) {
  const remap = new Map<number, number>();
  vertices.forEach((vertex, i) => remap.set(vertex, i));
  const part = new THREE.BufferGeometry();
  for (const [name, source] of Object.entries(geometry.attributes)) {
    const attribute = source as THREE.BufferAttribute;
    const Array = attribute.array.constructor as new (length: number) => THREE.TypedArray;
    const array = new Array(vertices.length * attribute.itemSize);
    vertices.forEach((vertex, i) => {
      for (let c = 0; c < attribute.itemSize; c++)
        array[i * attribute.itemSize + c] = attribute.array[vertex * attribute.itemSize + c];
    });
    part.setAttribute(name, new THREE.BufferAttribute(array, attribute.itemSize, attribute.normalized));
  }
  const order = vertices.length > 65535 ? new Uint32Array(triangles.length) : new Uint16Array(triangles.length);
  triangles.forEach((vertex, i) => (order[i] = remap.get(vertex)!));
  part.setIndex(new THREE.BufferAttribute(order, 1));
  return part;
}

/**
 * Splits the woodland's leaf cards by tree (each card goes to the nearest trunk across the ground)
 * and moves about a third of the trees into evergreen meshes with their own darker material. The
 * deciduous meshes keep their names for the seasonal colors and the winter leaf fall; in winter the
 * woodland stood as bare poles only. Call before the model preparation, which broadens the cards.
 * Returns the number of evergreen trees.
 */
export function splitEvergreenWoodland(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const { owner, chosen, treeOf } = woodlandTrees(root);
  if (!chosen.some(Boolean)) return 0;
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    if (
      object instanceof THREE.Mesh &&
      !Array.isArray(object.material) &&
      WOODLAND_CARD.test(object.material.name) &&
      object.geometry.index
    )
      meshes.push(object);
  });
  const p = new THREE.Vector3();
  const local = new THREE.Vector3();
  for (const mesh of meshes) {
    const { geometry } = mesh;
    const index = geometry.index!;
    const position = geometry.attributes.position;
    const corners = index.array;
    const keep = { vertices: [] as number[], triangles: [] as number[] };
    const move = { vertices: [] as number[], triangles: [] as number[] };
    // Cards are four-vertex islands written two triangles at a time. 1 keeps a vertex, 2 moves it.
    const side = new Uint8Array(position.count);
    let shared = false;
    const marked = mesh.userData.suiEvergreenCards as Set<number> | undefined;
    for (let t = 0; t < index.count; t += 6) {
      // The mean of the six corners is near enough the card's center to pick its tree.
      p.set(0, 0, 0);
      for (let k = t; k < t + 6; k++) p.add(local.fromBufferAttribute(position, corners[k]));
      p.multiplyScalar(1 / 6).applyMatrix4(mesh.matrixWorld);
      // Crowns reach a few meters around their trunk; farther cards stay with the deciduous trees.
      const tree = marked ? -1 : treeOf(p);
      const moved = marked ? marked.has(t) : tree >= 0 && chosen[tree];
      const target = moved ? move : keep;
      for (let k = t; k < t + 6; k++) {
        const vertex = corners[k];
        if (!side[vertex]) {
          side[vertex] = moved ? 2 : 1;
          target.vertices.push(vertex);
        } else shared ||= side[vertex] !== (moved ? 2 : 1);
        target.triangles.push(vertex);
      }
    }
    delete mesh.userData.suiEvergreenCards;
    // A vertex shared by cards on both sides would make broken islands; keep such meshes whole.
    if (!move.triangles.length || shared) continue;
    const material = mesh.material as THREE.MeshStandardMaterial;
    const evergreenMaterial = material.clone();
    evergreenMaterial.name = `${material.name} evergreen`;
    // Material.copy leaves the defines behind (crownNormals.ts marks the cards before the split).
    if (material.defines) evergreenMaterial.defines = { ...material.defines };
    evergreenMaterial.color.multiply(EVERGREEN_TINT);
    const crowns = new THREE.Mesh(subset(geometry, move.vertices, move.triangles), evergreenMaterial);
    crowns.name = `${mesh.name} evergreen`;
    crowns.position.copy(mesh.position);
    crowns.quaternion.copy(mesh.quaternion);
    crowns.scale.copy(mesh.scale);
    mesh.parent!.add(crowns);
    mesh.geometry = subset(geometry, keep.vertices, keep.triangles);
    geometry.dispose();
  }
  root.updateMatrixWorld(true);
  return new Set(owner.filter((_, i) => chosen[i])).size;
}
