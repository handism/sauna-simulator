import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { MEADOW_MATERIAL } from './meadowGrass';
import { closeTerrainSeams, SEAM_DROP } from './terrainSeam';

// Two patches side by side along z = 4.5, the far one 10 cm higher, and a small pad on a stone.
const terrain = () => {
  const positions: number[] = [];
  const indices: number[] = [];
  const patch = (x: number, z: number, size: number, y: number) => {
    const at = positions.length / 3;
    positions.push(x, y, z, x, y, z + size, x + size, y, z, x + size, y, z + size);
    indices.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
  };
  patch(0, 0.5, 4, 0);
  patch(0, 4.5, 4, 0.1);
  patch(1, 1, 0.2, 0.3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const normals = Int8Array.from({ length: positions.length }, (_, i) => (i % 3 === 1 ? 127 : 0));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true));
  geometry.setIndex(indices);
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ name: MEADOW_MATERIAL, side: THREE.DoubleSide }),
  );
  mesh.position.x = 5;
  return new THREE.Group().add(mesh);
};

describe('terrain seams', () => {
  it('fills the step between two patches, and leaves the small pads alone', () => {
    const root = terrain();
    const mesh = root.children[0] as THREE.Mesh;
    // Through the step: over the near patch's edge and under the far one's.
    root.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(7, 0.05, 2), new THREE.Vector3(0, 0, 1), 0, 4);
    expect(ray.intersectObject(root)).toHaveLength(0);
    // Four straight borders each for the two patches.
    expect(closeTerrainSeams(root)).toBe(16);
    const [hit] = ray.intersectObject(root);
    expect(hit.point.z).toBeCloseTo(4.5);
    mesh.geometry.computeBoundingBox();
    expect(mesh.geometry.boundingBox!.min.y).toBeCloseTo(-SEAM_DROP);
    expect(mesh.geometry.boundingBox!.max.y).toBeCloseTo(0.3);
    // Lit as the ground above.
    const normal = mesh.geometry.attributes.normal;
    for (let i = 0; i < normal.count; i++) expect(normal.getY(i)).toBeCloseTo(1);
  });

  it('leaves other ground alone', () => {
    const root = terrain();
    ((root.children[0] as THREE.Mesh).material as THREE.Material).name = 'Fine garden gravel';
    expect(closeTerrainSeams(root)).toBe(0);
  });
});
