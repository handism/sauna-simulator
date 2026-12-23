import * as THREE from 'three';
import { alphaForCoverage, LEAF_FOOTPRINT_TEXELS, LEAF_PLAIN_V } from './leafCluster';

/**
 * Not in the source: each leaflet is cut out as a pinna, `lobes` pairs of rounded pinnules leaning
 * `lean` rad off its midrib. As the source's plain diamonds the fronds read as overlapping scales.
 * `width` widens the diamond for the area the cuts take, `half` and `at` are its half width over its
 * length and where along the midrib it is widest (the exported leaflets' medians, widened).
 * `body` times the mean coverage goes into the smaller mips: at it, far fronds turned pale and see-through.
 */
export const FERN_PINNA = { lobes: 5, lean: 0.95, width: 1.3, half: 0.27, at: 0.37, body: 1.7 };
export const FERN_MASK_SIZE = 128;

/** The pinna's coverage and shade per texel, its midrib from the middle of the bottom edge up. */
export function fernPinna(size = FERN_MASK_SIZE) {
  const { lobes, lean, half, at } = FERN_PINNA;
  const samples = 4;
  const coverage = new Float32Array(size * size);
  const shade = new Float32Array(size * size);
  const edge = (t: number) => half * Math.max(0, t < at ? t / at : (1 - t) / (1 - at));
  // Each pinnule: an ellipse from the midrib out to just inside the diamond's edge.
  const pinnules = Array.from({ length: lobes }, (_, i) => {
    const root = 0.03 + (0.86 * i) / lobes;
    let reach = 0;
    while (reach < 0.6 && reach * Math.sin(lean) < edge(root + reach * Math.cos(lean))) reach += 0.002;
    return { root, reach, wide: 0.058 * (1 - 0.3 * (i / lobes)) };
  });
  for (let y = 0; y < size * samples; y++)
    for (let x = 0; x < size * samples; x++) {
      const t = (y + 0.5) / (size * samples);
      const across = Math.abs((x + 0.5) / (size * samples) - 0.5);
      let value = across < 0.014 * (1.2 - t) ? 0.8 : 0;
      for (const { root, reach, wide } of pinnules) {
        const along = across * Math.sin(lean) + (t - root) * Math.cos(lean);
        const off = across * Math.cos(lean) - (t - root) * Math.sin(lean);
        const s = along / Math.max(reach, 1e-3);
        // Blunt at the tip, and full where it meets its neighbors at the midrib.
        if (s >= -0.1 && s <= 1 && Math.abs(off) < wide * Math.sqrt(1 - Math.max(0, s) ** 3)) {
          value = Math.max(value, 0.78 + 0.34 * s);
        }
      }
      if (!value) continue;
      const texel = Math.floor(y / samples) * size + Math.floor(x / samples);
      coverage[texel] += 1 / samples ** 2;
      shade[texel] += value / samples ** 2;
    }
  return { coverage, shade };
}

/** The pinna's mask in the layout applyLeafCluster reads, each mip with the alpha of its mean coverage. */
export function createFernTexture() {
  const size = FERN_MASK_SIZE;
  let { coverage, shade } = fernPinna(size);
  const halve = (from: Float32Array, width: number) =>
    new Float32Array(width * width).map((_, texel) => {
      const at = 2 * Math.floor(texel / width) * 2 * width + 2 * (texel % width);
      return (from[at] + from[at + 1] + from[at + 2 * width] + from[at + 2 * width + 1]) / 4;
    });
  const mipmaps: { data: Uint8Array<ArrayBuffer>; width: number; height: number }[] = [];
  for (let width = size; width >= 1; width /= 2) {
    if (width < size) [coverage, shade] = [halve(coverage, width), halve(shade, width)];
    const data = new Uint8Array(width * width * 4);
    coverage.forEach((covered, texel) => {
      // Up to three texels to a pixel, where the crowns' fill (not taken here) starts.
      const alpha =
        width === size
          ? covered
          : alphaForCoverage(FERN_PINNA.body * covered, Math.min(3, LEAF_FOOTPRINT_TEXELS / width));
      const red = covered > 0 ? shade[texel] / covered / 1.5 : 1 / 1.5;
      data.set(
        [red, alpha, 0.5, 0.5].map((value) => Math.round(Math.min(1, value) * 255)),
        texel * 4,
      );
    });
    mipmaps.push({ data, width, height: width });
  }
  const texture = new THREE.DataTexture(mipmaps[0].data, size, size);
  texture.mipmaps = mipmaps;
  texture.generateMipmaps = false;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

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
  const uv = new Float32Array(source.count * 2);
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
    // The midrib's ends and the diamond's widest points in the mask (createFernTexture).
    uv.set([0.5, LEAF_PLAIN_V], vein[0] * 2);
    uv.set([0.5, LEAF_PLAIN_V + 1], vein[1] * 2);
    for (const v of sides) {
      point.fromBufferAttribute(source, v).sub(a);
      const length = point.dot(axis);
      const width = point.dot(across) * FERN_PINNA.width;
      uv.set([0.5 + Math.sign(width) * FERN_PINNA.half, LEAF_PLAIN_V + FERN_PINNA.at], v * 2);
      point
        .copy(a)
        .addScaledVector(axis, length)
        .addScaledVector(across, width)
        .addScaledVector(up, -Math.abs(width) * fold);
      position.setXYZ(v, point.x, point.y, point.z);
    }
  }
  geometry.setAttribute('position', position);
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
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
