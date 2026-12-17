import * as THREE from 'three';

/** Fold the two sides of each exported fern leaflet around its existing diagonal vein.
 * The source is disconnected pairs of triangles. Keep the vein's endpoints, topology and
 * material batches; unsupported/shared topology is left alone. Run once before shadow setup.
 */
export function shapeFernLeaflets(geometry: THREE.BufferGeometry) {
  if (geometry.userData.suiFernShaped) return;
  const source = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!source || !index || index.count % 6 !== 0) return;
  const uses = new Uint8Array(source.count);
  const leaves: { vein: number[]; sides: number[] }[] = [];
  for (let i = 0; i < index.count; i += 6) {
    const first = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    const second = [index.getX(i + 3), index.getX(i + 4), index.getX(i + 5)];
    const vertices = [...new Set([...first, ...second])];
    const vein = first.filter((v) => second.includes(v));
    if (vertices.length !== 4 || vein.length !== 2 || vertices.some((v) => uses[v])) return;
    vertices.forEach((v) => (uses[v] = 1));
    leaves.push({ vein, sides: vertices.filter((v) => !vein.includes(v)) });
  }
  const position = new THREE.Float32BufferAttribute(
    Float32Array.from({ length: source.count * 3 }, (_, i) => source.getComponent(Math.floor(i / 3), i % 3)),
    3,
  );
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    axis = new THREE.Vector3();
  const point = new THREE.Vector3(),
    across = new THREE.Vector3(),
    up = new THREE.Vector3();
  for (const { vein, sides } of leaves) {
    a.fromBufferAttribute(source, vein[0]);
    b.fromBufferAttribute(source, vein[1]);
    axis.subVectors(b, a).normalize();
    // Up projected perpendicular to the vein; the attachment and tip never move.
    up.set(0, 1, 0).addScaledVector(axis, -axis.y).normalize();
    across.crossVectors(axis, up).normalize();
    const seed = Math.sin(a.x * 12.9898 + a.y * 78.233 + a.z * 37.719) * 43758.5453;
    const fold = 0.45 + (seed - Math.floor(seed)) * 0.3;
    for (const v of sides) {
      point.fromBufferAttribute(source, v).sub(a);
      const length = point.dot(axis);
      const width = point.dot(across) * 0.95;
      point
        .copy(a)
        .addScaledVector(axis, length)
        .addScaledVector(across, width)
        .addScaledVector(up, -Math.abs(width) * fold);
      position.setXYZ(v, point.x, point.y, point.z);
    }
  }
  geometry.setAttribute('position', position);
  // Fresh float normals avoid quantizing the shallow fold back into a single plane.
  geometry.deleteAttribute('normal');
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.suiFernShaped = true;
}

/** Farthest attachment (m) taken for a pair's neighbor on its frond, and how far off its line (share of the distance). */
const FROND_STEP = 0.15;
const FROND_STRAY = 0.15;
/**
 * The share of the frond's slope its leaflets take. Wholly in its plane they closed into a dark basket,
 * a pine cone in winter: the undersides of the fronds toward the viewer, with no gaps. Behind the rear
 * wall (z below `wall`), seen only through the terrace's window against the mound, 0.6 still left level
 * steps.
 */
export const FROND_RAISE = { garden: 0.6, behind: 0.9, wall: -4.9 };

/**
 * Not in the source's shape: every leaflet lies level, though its frond climbs at up to 60° and arches
 * over, so from the side a fern read as a stack of level dashes (most through the terrace's window,
 * over the mound behind it). Turns each leaflet about the level axis across its frond, at its
 * attachment, by FROND_RAISE of the frond's slope there, toward the frond's plane.
 * The leaflets come in pairs with one attachment, scattered over the three fern materials' meshes: the
 * pair's directions add up to the frond's heading, and the nearest pairs of the same heading before and
 * behind give its slope. A pair with no neighbor stays. Run once, after shapeFernLeaflets, over all
 * the fern meshes of the model. Returns the leaflets turned.
 */
export function raiseFernFronds(meshes: readonly THREE.Mesh[]): number {
  interface Pair {
    at: THREE.Vector3;
    heading: THREE.Vector3;
    leaflets: { mesh: number; vertices: number[] }[];
  }
  const shaped = meshes.filter(({ geometry }) => geometry.userData.suiFernShaped && !geometry.userData.suiFernRaised);
  const pairs = new Map<string, Pair>();
  const tip = new THREE.Vector3();
  shaped.forEach((mesh, m) => {
    mesh.updateWorldMatrix(true, false);
    mesh.geometry.userData.suiFernRaised = true;
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex()!;
    for (let i = 0; i < index.count; i += 6) {
      const first = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      const second = [index.getX(i + 3), index.getX(i + 4), index.getX(i + 5)];
      // The vein runs from the attachment to the tip (shapeFernLeaflets).
      const vein = first.filter((v) => second.includes(v));
      const at = new THREE.Vector3().fromBufferAttribute(position, vein[0]).applyMatrix4(mesh.matrixWorld);
      tip.fromBufferAttribute(position, vein[1]).applyMatrix4(mesh.matrixWorld).sub(at).normalize();
      const key = [at.x, at.y, at.z].map((v) => Math.round(v * 1000)).join();
      let pair = pairs.get(key);
      if (!pair) pairs.set(key, (pair = { at, heading: new THREE.Vector3(), leaflets: [] }));
      pair.heading.add(tip);
      pair.leaflets.push({ mesh: m, vertices: [...new Set([...first, ...second])] });
    }
  });
  const cell = (value: number) => Math.floor(value / FROND_STEP);
  const grid = new Map<string, Pair[]>();
  for (const pair of pairs.values()) {
    pair.heading.setY(0);
    if (pair.leaflets.length !== 2 || pair.heading.lengthSq() < 1e-4) continue;
    pair.heading.normalize();
    const key = [pair.at.x, pair.at.y, pair.at.z].map(cell).join();
    const list = grid.get(key);
    if (list) list.push(pair);
    else grid.set(key, [pair]);
  }
  const step = new THREE.Vector3(),
    axis = new THREE.Vector3(),
    point = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const toLocal = shaped.map((mesh) => mesh.matrixWorld.clone().invert());
  let raised = 0;
  for (const list of grid.values())
    for (const pair of list) {
      const { at, heading } = pair;
      const near: [Pair | null, Pair | null] = [null, null];
      const distance = [FROND_STEP, FROND_STEP];
      const [x, y, z] = [cell(at.x), cell(at.y), cell(at.z)];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++)
            for (const other of grid.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
              if (other === pair || other.heading.dot(heading) < 0.95) continue;
              step.subVectors(other.at, at);
              const length = step.length();
              const side = step.x * heading.x + step.z * heading.z > 0 ? 1 : 0;
              if (length >= distance[side]) continue;
              if (Math.abs(step.x * heading.z - step.z * heading.x) > FROND_STRAY * length) continue;
              distance[side] = length;
              near[side] = other;
            }
      if (!near[0] && !near[1]) continue;
      step.subVectors((near[1] ?? pair).at, (near[0] ?? pair).at);
      const share = at.z < FROND_RAISE.wall ? FROND_RAISE.behind : FROND_RAISE.garden;
      const slope = share * Math.atan2(step.y, Math.hypot(step.x, step.z));
      // About the level axis across the frond: its heading turns up by that much.
      turn.setFromAxisAngle(axis.set(-heading.z, 0, heading.x), slope);
      for (const { mesh: m, vertices } of pair.leaflets) {
        const { geometry, matrixWorld } = shaped[m];
        const position = geometry.getAttribute('position');
        const normal = geometry.getAttribute('normal');
        for (const v of vertices) {
          point.fromBufferAttribute(position, v).applyMatrix4(matrixWorld).sub(at).applyQuaternion(turn).add(at);
          point.applyMatrix4(toLocal[m]);
          position.setXYZ(v, point.x, point.y, point.z);
          point.fromBufferAttribute(normal, v).transformDirection(matrixWorld).applyQuaternion(turn);
          point.transformDirection(toLocal[m]);
          normal.setXYZ(v, point.x, point.y, point.z);
        }
        raised++;
      }
    }
  for (const { geometry } of shaped) {
    geometry.getAttribute('position').needsUpdate = true;
    geometry.getAttribute('normal').needsUpdate = true;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  return raised;
}
