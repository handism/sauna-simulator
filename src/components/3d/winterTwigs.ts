import * as THREE from 'three';
import { barkPieces, isTrunk, woodlandTrees, WOODLAND_CARD, type BarkPiece } from './evergreenWoodland';
import { alphaForCoverage, applyLeafCluster, LEAF_FOOTPRINT_TEXELS } from './leafCluster';

/**
 * Not in the source: twigs on the deciduous trees, shown in winter only. The source's trees end in
 * branches of 1–3 m with nothing finer on them, hidden under the leaves; bare in winter they read as
 * dead poles with a few spikes. Each branch carries cards with a mask of fine bare twigs (`TWIG`),
 * rooted on the branch's own axis and leaning along it, so none floats beside the tree.
 *
 * `along`: where on a branch its cards stand (0 its root, 1 its tip); `trunk`: the same up a trunk,
 * bare lower down. `length`: a card's length over its branch's, clamped to `size` (m), shorter toward
 * the tip by `taper`; a branch shorter than `short.below` (the undergrowth's) has fewer; `width` over its length. `spread` (rad) off the branch, `lift` toward the sky.
 */
export const TWIG = {
  along: [0.3, 0.48, 0.64, 0.8, 0.98],
  trunk: [0.62, 0.7, 0.78, 0.85, 0.92, 0.99],
  length: 0.6,
  size: [0.4, 1.15],
  taper: 0.35,
  width: 0.95,
  spread: 0.75,
  lift: 0.3,
  short: { below: 0.9, along: [0.45, 0.72, 0.98] },
} as const;
/** Bark color of the twigs (linear), a little greyer and darker than the branches they thin out from. */
const TWIG_COLOR = [0.085, 0.066, 0.05] as const;
export const TWIG_MASK_SIZE = 256;
/** The least half width of a shoot in the mask: finer, it broke into dots a few meters away. */
const TWIG_FINEST = 0.0045;
/** The mask leaf shade's 1 in its red channel (LEAF_SHADE_MAX of leafCluster.ts), and a flat dome. */
const SHADE_ONE = Math.round(255 / 1.5);
const FLAT_DOME = 128;
const RING = 9;

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Coverage (0–1) of a bare forked twig, rooted at the middle of the mask's bottom edge. Deterministic. */
export function twigCoverage(size = TWIG_MASK_SIZE): Float32Array {
  const next = random(7);
  const coverage = new Float32Array(size * size);
  // A tapered stroke, antialiased over a texel by the distance to its axis.
  const stroke = (x0: number, y0: number, x1: number, y1: number, w0: number, w1: number) => {
    const [dx, dy] = [x1 - x0, y1 - y0];
    const pad = Math.max(w0, w1) + 1 / size;
    const from = (a: number, b: number) => Math.max(0, Math.floor((Math.min(a, b) - pad) * size));
    const to = (a: number, b: number) => Math.min(size - 1, Math.ceil((Math.max(a, b) + pad) * size));
    for (let py = from(y0, y1); py <= to(y0, y1); py++)
      for (let px = from(x0, x1); px <= to(x0, x1); px++) {
        const [x, y] = [(px + 0.5) / size - x0, (py + 0.5) / size - y0];
        const t = THREE.MathUtils.clamp((x * dx + y * dy) / (dx * dx + dy * dy), 0, 1);
        const gap = Math.hypot(x - t * dx, y - t * dy) - (w0 + (w1 - w0) * t);
        const at = py * size + px;
        coverage[at] = Math.max(coverage[at], THREE.MathUtils.clamp(0.5 - gap * size, 0, 1));
      }
  };
  const grow = (x: number, y: number, angle: number, length: number, width: number, level: number) => {
    const steps = level === 0 ? 6 : 3;
    let heading = angle;
    for (let step = 0; step < steps; step++) {
      // Each step bends a little, and the shoots turn up toward the light.
      heading += 0.3 * (next() - 0.5) + 0.06 * (Math.PI / 2 - heading);
      const [w0, w1] = [step, step + 1].map((s) => Math.max(TWIG_FINEST, width * (1 - (0.7 * s) / steps)));
      const nx = THREE.MathUtils.clamp(x + (Math.cos(heading) * length) / steps, 0.02, 0.98);
      const ny = THREE.MathUtils.clamp(y + (Math.sin(heading) * length) / steps, 0, 0.98);
      stroke(x, y, nx, ny, w0, w1);
      [x, y] = [nx, ny];
      if (level < 2 && step < steps - 1) {
        const side = step % 2 ? 1 : -1;
        const share = level === 0 ? 0.52 * (1 - 0.55 * (step / steps)) : 0.5;
        grow(x, y, heading + side * (0.6 + 0.3 * next()), length * share * (0.8 + 0.4 * next()), w1 * 0.7, level + 1);
      }
    }
  };
  grow(0.5, 0, Math.PI / 2, 0.95, 0.013, 0);
  return coverage;
}

/**
 * The mask's mips. The leaves' (leafClusterMips) keep the share of texels above the cutoff and their
 * shader fills far cards in: far twigs closed into brown blobs, as dead leaves. Here each level holds
 * the alpha the shader turns into the twigs' mean coverage, `TWIG_BODY` times it at most.
 */
const TWIG_BODY = 2.6;
export function twigMips(base = twigCoverage(), size = TWIG_MASK_SIZE): Float32Array[] {
  const levels = [base];
  let mean = base;
  for (let width = size / 2; width >= 1; width /= 2) {
    const from = mean;
    mean = new Float32Array(width * width).map((_, texel) => {
      const [x, y] = [2 * (texel % width), 2 * Math.floor(texel / width)];
      const row = 2 * width;
      return (from[y * row + x] + from[y * row + x + 1] + from[(y + 1) * row + x] + from[(y + 1) * row + x + 1]) / 4;
    });
    levels.push(mean.map((value) => alphaForCoverage(TWIG_BODY * value, LEAF_FOOTPRINT_TEXELS / width)));
  }
  return levels;
}

function createTwigTexture() {
  const levels = twigMips().map((alpha, level) => {
    const width = TWIG_MASK_SIZE >> level;
    const data = new Uint8Array(width * width * 4);
    alpha.forEach((value, texel) => data.set([SHADE_ONE, Math.round(value * 255), FLAT_DOME, FLAT_DOME], texel * 4));
    return { data, width, height: width };
  });
  const texture = new THREE.DataTexture(levels[0].data, TWIG_MASK_SIZE, TWIG_MASK_SIZE);
  texture.mipmaps = levels;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** The middles of a branch's rings of nine vertices, from its thick end; null for any other piece. */
export function branchAxis(piece: Pick<BarkPiece, 'world' | 'vertices'>): THREE.Vector3[] | null {
  const { world, vertices } = piece;
  if (vertices.length < 2 * RING || vertices.length % RING) return null;
  const rings: { middle: THREE.Vector3; radius: number }[] = [];
  const point = new THREE.Vector3();
  for (let from = 0; from < vertices.length; from += RING) {
    const ring = vertices.slice(from, from + RING);
    const middle = new THREE.Vector3();
    for (const i of ring) middle.add(point.fromArray(world, i * 3));
    middle.multiplyScalar(1 / RING);
    rings.push({ middle, radius: point.fromArray(world, ring[0] * 3).distanceTo(middle) });
  }
  if (rings[0].radius < rings[rings.length - 1].radius) rings.reverse();
  return rings.map(({ middle }) => middle);
}

/** The trees that keep leaf cards of their own: a near maple has none, whatever its trunk's hash says. */
function treesWithCards(root: THREE.Object3D, treeOf: (point: THREE.Vector3) => number) {
  const trees = new Set<number>();
  const point = new THREE.Vector3();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
    if (!WOODLAND_CARD.test(object.material.name.replace(/ evergreen$/, ''))) return;
    const position = object.geometry.attributes.position;
    for (let i = 0; i < position.count; i += 4)
      trees.add(treeOf(point.fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld)));
  });
  return trees;
}

/**
 * Adds the twigs of the deciduous trees under `root` as one mesh (`userData.suiWinterTwigs`, which
 * season.ts shows in winter), none reaching into `excluded` (world space). Call after the evergreen
 * cones and before the model preparation. The material keeps the woodland leaves' defines, so it
 * draws with their program. Returns the number of cards.
 */
export function addWinterTwigs(root: THREE.Object3D, excluded: readonly THREE.Box3[] = []) {
  root.updateMatrixWorld(true);
  const { chosen, treeOf } = woodlandTrees(root);
  const leafy = treesWithCards(root, treeOf);
  const next = random(41);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const [at, along, side, up, tip, normal, corner] = Array.from({ length: 7 }, () => new THREE.Vector3());
  const turn = new THREE.Quaternion();
  const reach = new THREE.Box3();
  let cards = 0;
  for (const piece of barkPieces(root)) {
    const axis = branchAxis(piece);
    if (!axis) continue;
    const trunk = isTrunk(piece);
    const tree = treeOf(axis[0]);
    if (tree >= 0 && chosen[tree] && leafy.has(tree)) continue;
    const curve = new THREE.CatmullRomCurve3(axis);
    const total = curve.getLength();
    if (total < 0.3) continue;
    let roll = next() * 2 * Math.PI;
    const places = trunk ? TWIG.trunk : total < TWIG.short.below ? TWIG.short.along : TWIG.along;
    for (const t of places) {
      const last = t === places[places.length - 1];
      curve.getPoint(t, at);
      curve.getTangent(t, along);
      // Around the branch by the golden angle, off it by the spread; the last card carries it on.
      roll += 2.4 + 0.5 * (next() - 0.5);
      side.set(0, 1, 0);
      if (Math.abs(along.y) > 0.9) side.set(1, 0, 0);
      side.cross(along).normalize().applyQuaternion(turn.setFromAxisAngle(along, roll));
      const spread = last ? 0.1 : TWIG.spread * (0.75 + 0.5 * next());
      up.copy(along).multiplyScalar(Math.cos(spread)).addScaledVector(side, Math.sin(spread));
      up.y += TWIG.lift;
      up.normalize();
      // The card's plane turns any way about its stem.
      side.cross(up);
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0).cross(up);
      side.normalize().applyQuaternion(turn.setFromAxisAngle(up, next() * Math.PI));
      const span = trunk ? total * 0.35 : total;
      const length =
        THREE.MathUtils.clamp(span * TWIG.length, TWIG.size[0], TWIG.size[1]) *
        (1 - TWIG.taper * t) *
        (0.8 + 0.4 * next());
      const half = (length * TWIG.width) / 2;
      tip.copy(at).addScaledVector(up, length);
      reach.setFromPoints([at, tip]).expandByScalar(half);
      if (excluded.some((box) => box.intersectsBox(reach))) continue;
      // Lit as a rounded spray under the open sky, the same from both sides.
      normal
        .copy(up)
        .setY(up.y + 0.6)
        .normalize();
      const first = positions.length / 3;
      for (const [u, v] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ]) {
        corner
          .copy(at)
          .addScaledVector(up, v * length)
          .addScaledVector(side, (2 * u - 1) * half);
        positions.push(corner.x, corner.y, corner.z);
        normals.push(normal.x, normal.y, normal.z);
        uvs.push(u, v);
      }
      index.push(first, first + 1, first + 2, first, first + 2, first + 3);
      cards++;
    }
  }
  if (!cards) return 0;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute(
    'suiCrownTint',
    new THREE.Float32BufferAttribute(new Float32Array(positions.length).fill(1), 3),
  );
  geometry.setIndex(index);
  geometry.applyMatrix4(root.matrixWorld.clone().invert());
  // "foliage" gives it the leaves' two sides and their program (foliage.ts).
  const material = new THREE.MeshStandardMaterial({
    name: 'Winter twig foliage',
    color: new THREE.Color(...TWIG_COLOR),
    roughness: 0.95,
    metalness: 0,
  });
  material.defines = { ...material.defines, SUI_CROWN_NORMAL: '', SUI_CROWN_TINT: '' };
  applyLeafCluster(material, createTwigTexture());
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Winter twigs';
  mesh.userData.suiWinterTwigs = cards;
  root.add(mesh);
  return cards;
}
