import * as THREE from 'three';
import { MEADOW_MATERIAL } from './meadowGrass';

// The source's moss terrain is laid in patches whose borders do not meet: past the deck (z ≈ 4.55)
// the far patch stands up to about 10 cm off the near one, and the gravel slab under both showed
// through the step as a thin dark blue line across the meadow, in winter across the snow.

/** Border edges this long (m) and straight along x or z (m) belong to a patch, not to a moss pad on a stone. */
const SEAM_EDGE = 0.5;
const SEAM_STRAIGHT = 0.02;
/** How far the borders are carried down (m): past the gravel slab's top, 0.39 m below the origin. */
export const SEAM_DROP = 0.3;
/** Only the garden in sight of the stages (m from the origin). */
const SEAM_EXTENT = 30;

/**
 * Carries the terrain patches' borders straight down, lit as the ground above them, so a step
 * between two patches shows moss. Returns the triangles added.
 */
export function closeTerrainSeams(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  let added = 0;
  root.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh) || Array.isArray(mesh.material) || mesh.material.name !== MEADOW_MATERIAL) return;
    const geometry: THREE.BufferGeometry = mesh.geometry;
    const index = geometry.index;
    if (!index) return;
    const position = geometry.attributes.position;
    const world = Array.from({ length: position.count }, (_, i) =>
      new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld),
    );
    // Vertices split at normals are one point (1 mm).
    const key = world.map((p) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)},${Math.round(p.z * 1000)}`);
    const edges = new Map<string, [number, number] | null>();
    for (let t = 0; t < index.count; t += 3)
      for (let k = 0; k < 3; k++) {
        const a = index.getX(t + k);
        const b = index.getX(t + ((k + 1) % 3));
        const id = key[a] < key[b] ? `${key[a]}|${key[b]}` : `${key[b]}|${key[a]}`;
        edges.set(id, edges.has(id) ? null : [a, b]);
      }
    const border = [...edges.values()].filter((edge): edge is [number, number] => {
      if (!edge) return false;
      const [a, b] = edge.map((i) => world[i]);
      const dx = Math.abs(a.x - b.x);
      const dz = Math.abs(a.z - b.z);
      return (
        Math.max(dx, dz) > SEAM_EDGE &&
        Math.min(dx, dz) < SEAM_STRAIGHT &&
        [a, b].every((p) => Math.max(Math.abs(p.x), Math.abs(p.z)) < SEAM_EXTENT)
      );
    });
    if (!border.length) return;
    // Two lowered copies an edge, sharing the border's own vertices above.
    const lowered = border.flat();
    const count = position.count;
    for (const [name, old] of Object.entries(geometry.attributes)) {
      const Typed = old.array.constructor as Float32ArrayConstructor;
      const next = new THREE.BufferAttribute(
        new Typed((count + lowered.length) * old.itemSize),
        old.itemSize,
        old.normalized,
      );
      for (let i = 0; i < count + lowered.length; i++)
        for (let c = 0; c < old.itemSize; c++)
          next.setComponent(i, c, old.getComponent(i < count ? i : lowered[i - count], c));
      geometry.setAttribute(name, next);
    }
    const toLocal = mesh.matrixWorld.clone().invert();
    const p = new THREE.Vector3();
    lowered.forEach((i, n) => {
      p.copy(world[i]).setY(world[i].y - SEAM_DROP);
      geometry.attributes.position.setXYZ(count + n, ...p.applyMatrix4(toLocal).toArray());
    });
    const indices = Array.from(index.array);
    border.forEach(([a, b], n) => {
      const [c, d] = [count + n * 2, count + n * 2 + 1];
      indices.push(b, a, c, b, c, d);
    });
    geometry.setIndex(indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    added += border.length * 2;
  });
  return added;
}
