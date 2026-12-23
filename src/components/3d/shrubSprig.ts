import * as THREE from 'three';

/**
 * Not in the source: a sprig of the garden's shrubs, `leaves` small pointed leaves up a short stem, in the
 * twenty triangles that one solid leaf 24 cm long took: that size read as strips of paper laid flat.
 * A leaf is folded along its midrib and bent down toward its tip. `length` and `half` (width) in meters
 * at scale 1; `reach` is the stem's half length along x, as the old leaf's.
 */
export const SHRUB_SPRIG = { leaves: 5, length: 0.105, half: 0.027, reach: 0.12, fold: 0.35, droop: 0.22 };
/** The leaf's outline on each side of the midrib: along it, and out as a share of `half`. */
const OUTLINE = [
  [0.3, 0.95],
  [0.65, 0.72],
] as const;

/** `seed` turns and sizes the leaves, the same every load, without drawing on the garden's generator. */
export function shrubSprigGeometry(scale: number, seed: number): THREE.BufferGeometry {
  const { leaves, length, half, reach, fold, droop } = SHRUB_SPRIG;
  const vary = (salt: number) => {
    const value = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
    return 2 * (value - Math.floor(value)) - 1;
  };
  const positions: number[] = [];
  const index: number[] = [];
  const point = new THREE.Vector3();
  for (let i = 0; i < leaves; i++) {
    const last = i === leaves - 1;
    const share = i / (leaves - 1);
    // Alternating off the stem, less toward its tip, where the last leaf carries it on.
    const turn = last ? 0.2 * vary(i) : (i % 2 ? 1 : -1) * (1.05 - 0.35 * share + 0.25 * vary(i));
    const lift = 0.25 + 0.2 * vary(i + 7);
    const size = scale * (1 - 0.2 * share) * (1 + 0.18 * vary(i + 13));
    const root = scale * reach * (1.3 * share - 0.9);
    const first = positions.length / 3;
    const place = (along: number, out: number) => {
      point.set(along * length, Math.abs(out) * half * fold + length * (lift * along - droop * along ** 2), out * half);
      point.multiplyScalar(size).applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
      positions.push(point.x + root, point.y, point.z);
    };
    // Midrib ends, then each side's outline.
    place(0, 0);
    place(1, 0);
    for (const side of [1, -1]) for (const [along, out] of OUTLINE) place(along, side * out);
    index.push(first, first + 2, first + 3, first, first + 3, first + 1);
    index.push(first, first + 5, first + 4, first, first + 1, first + 5);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}
