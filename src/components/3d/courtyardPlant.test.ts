import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { STEPPING_STONE_MESH } from './gardenGrounding';
import { addCourtyardPlant, COURTYARD_PLANT, bowlGeometry, plantGeometry } from './courtyardPlant';

const mesh = (name: string, geometry: THREE.BufferGeometry) => {
  const material = new THREE.MeshStandardMaterial();
  material.name = name;
  return new THREE.Mesh(geometry, material);
};

describe('courtyard plant', () => {
  it('replaces only the corner boulder and its grass', () => {
    const root = new THREE.Group();
    const boulder = new THREE.SphereGeometry(0.3, 8, 6).translate(6.65, 0.2, -3.8);
    const slab = new THREE.BoxGeometry(0.6, 0.1, 0.4).translate(1, 0, 5);
    const color = new Float32Array(slab.getAttribute('position').count * 4).fill(0.25);
    slab.setAttribute('color', new THREE.BufferAttribute(color, 4));
    const path = mesh('Rim stone', slab);
    path.name = STEPPING_STONE_MESH;
    const stone = mesh('V2 | mineral charcoal stone', boulder);
    const grass = mesh('Evergreen foliage', new THREE.BoxGeometry(0.02, 0.6, 0.02).translate(6.65, 0.4, -3.8));
    const far = mesh('Evergreen foliage', new THREE.BoxGeometry(0.02, 0.6, 0.02).translate(0, 0.4, 5));
    root.add(stone, path, grass, far);
    const added = addCourtyardPlant(root);
    expect(stone.geometry.index!.count).toBe(0);
    expect(grass.geometry.index!.count).toBe(0);
    expect(path.geometry.index!.count).toBe(36);
    expect(far.geometry.index!.count).toBe(36);
    const bowl = root.getObjectByName('Courtyard plant bowl') as THREE.Mesh<
      THREE.BufferGeometry,
      THREE.MeshStandardMaterial
    >;
    const leaves = root.getObjectByName('Courtyard plant leaves') as typeof bowl;
    expect(added).toBe((bowl.geometry.index!.count + leaves.geometry.index!.count) / 3);
    // Own materials under the same names: the later steps extend them like their sources.
    expect(bowl.material.name).toBe('Rim stone');
    expect(bowl.material).not.toBe(path.material);
    expect(leaves.material.name).toBe('Evergreen foliage');
    expect(bowl.geometry.getAttribute('color').getX(5)).toBeCloseTo(0.25, 6);
    // Nothing left to replace.
    expect(addCourtyardPlant(root)).toBe(0);
  });

  it('keeps the bowl and every leaf off the walls and above the paving', () => {
    const bowl = bowlGeometry();
    bowl.computeBoundingBox();
    expect(bowl.boundingBox!.max.x).toBeLessThan(6.9);
    const plant = plantGeometry();
    plant.computeBoundingBox();
    const { min, max } = plant.boundingBox!;
    expect(max.x).toBeLessThan(6.9);
    expect(min.z).toBeGreaterThan(-4.68);
    expect(min.y).toBeGreaterThan(0.1);
    expect(max.y).toBeGreaterThan(COURTYARD_PLANT.soil + 0.4);
    expect(Array.from(plant.getAttribute('normal').array).every(Number.isFinite)).toBe(true);
    expect(plant.index!.count / 3).toBeLessThan(6000);
  });
});
