import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SHRUB_SPRIG, shrubSprigGeometry } from './shrubSprig';

describe('shrub sprigs', () => {
  it('draws small folded leaves in the twenty triangles of the old solid leaf', () => {
    const geometry = shrubSprigGeometry(1, 3);
    expect(geometry.index!.count / 3).toBe(20);
    expect(geometry.attributes.position.count).toBe(SHRUB_SPRIG.leaves * 6);
    const [root, tip] = [new THREE.Vector3(), new THREE.Vector3()];
    for (let leaf = 0; leaf < SHRUB_SPRIG.leaves; leaf++) {
      root.fromBufferAttribute(geometry.attributes.position, leaf * 6);
      tip.fromBufferAttribute(geometry.attributes.position, leaf * 6 + 1);
      expect(root.distanceTo(tip)).toBeLessThan(0.14);
      // Rooted on the stem.
      expect(Math.hypot(root.y, root.z)).toBeLessThan(1e-6);
    }
    // Within about the old leaf's reach, so a shrub keeps its outline.
    geometry.computeBoundingBox();
    expect(geometry.boundingBox!.max.x - geometry.boundingBox!.min.x).toBeLessThan(0.33);
  });

  it('faces every leaf up, and varies them by seed, the same every load', () => {
    const geometry = shrubSprigGeometry(1, 3);
    const normal = geometry.attributes.normal;
    for (let i = 0; i < normal.count; i++) expect(normal.getY(i)).toBeGreaterThan(0);
    const positions = (seed: number) => Array.from(shrubSprigGeometry(1, seed).attributes.position.array);
    expect(positions(3)).toEqual(positions(3));
    expect(positions(4)).not.toEqual(positions(3));
  });
});
