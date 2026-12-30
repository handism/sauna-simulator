import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BREEZE_DEFINE, createBreeze, GRASS_SWAY, LOW_SWAY, plantOf, TREE_SWAY, treeSway } from './breeze';
import { createDepthPrepass } from './depthPrepass';
import { createShadowMask } from './shadowMask';
import { meadowBlades } from './meadowGrass';

const mesh = (name: string, points: number[], parameters: THREE.MeshStandardMaterialParameters = {}) => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ name, ...parameters }));
};
const swayOf = (object: THREE.Mesh) => object.geometry.getAttribute('suiSway');
type Shader = Parameters<THREE.Material['onBeforeCompile']>[0];
const compiled = (material: THREE.Material) => {
  const shader = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.basic.vertexShader,
    fragmentShader: THREE.ShaderLib.basic.fragmentShader,
  } as unknown as Shader;
  material.onBeforeCompile(shader, null as unknown as THREE.WebGLRenderer);
  return shader.uniforms;
};

describe('garden breeze', () => {
  it('moves the plants by name and leaves the rest', () => {
    expect(plantOf('V11 | maple leaf 2')).toBe('leaves');
    expect(plantOf('V6 woodland leaf 3 card')).toBe('leaves');
    expect(plantOf('V6 woodland leaf 3 card evergreen')).toBe('evergreen');
    expect(plantOf('Tree bark')).toBe('wood');
    expect(plantOf('V3 | fern 1')).toBe('low');
    for (const still of ['V3 | moss and woodland earth', 'Garden mineral charcoal stone', 'Garden distant ridge 0'])
      expect(plantOf(still)).toBeUndefined();
  });

  it('holds a tree at its foot, and moves wood and leaves alike above', () => {
    expect(treeSway(0.3, 'leaves')).toEqual([0, 0]);
    expect(treeSway(9, 'leaves')[0]).toBe(TREE_SWAY.reach);
    expect(treeSway(4, 'wood')[0]).toBe(treeSway(4, 'leaves')[0]);
    expect(treeSway(4, 'wood')[1]).toBe(0);
    expect(treeSway(4, 'evergreen')[1]).toBeLessThan(treeSway(4, 'leaves')[1]);
  });

  it('measures the low plants from their own foot, on a slope and with their flowers', () => {
    const root = new THREE.Group();
    root.position.y = 2;
    const shrub = mesh('Garden evergreen foliage', [0, 0, 0, 0.1, 0.7, 0, 9, 1, 0]);
    const flower = mesh('Garden seasonal flowers', [0.1, 0.7, 0]);
    root.add(shrub, flower);
    expect(createBreeze().add(root)).toBe(2);
    expect(swayOf(shrub).getX(0)).toBe(0);
    expect(swayOf(shrub).getX(1)).toBeCloseTo(LOW_SWAY.reach);
    expect(swayOf(shrub).getX(2)).toBe(0);
    expect(swayOf(flower).getX(0)).toBeCloseTo(swayOf(shrub).getX(1));
  });

  it('shares its uniform with the lit, depth and shadow mask materials, and no others', () => {
    const breeze = createBreeze();
    const root = new THREE.Group();
    const leaves = mesh('V7 | maple fresh olive', [0, 3, 0]);
    const card = mesh('V6 woodland leaf 0 card', [0, 3, 0], { alphaTest: 0.5, alphaMap: new THREE.Texture() });
    const stone = mesh('Garden mineral charcoal stone', [0, 3, 0]);
    root.add(leaves, card, stone);
    for (const each of [leaves, card, stone]) each.receiveShadow = true;
    expect(breeze.add(root)).toBe(2);
    createDepthPrepass(undefined, breeze.uniform).add(root);
    createShadowMask(null as unknown as THREE.WebGLRenderer, undefined, breeze.uniform).add(root);
    for (const each of [leaves, card]) {
      const [depth, mask] = each.children as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[];
      for (const material of [each.material, depth.material, mask.material])
        expect(material.defines?.[BREEZE_DEFINE]).toBe('');
      expect(compiled(each.material).suiBreeze).toBe(breeze.uniform);
      expect(compiled(depth.material).suiBreeze).toBe(breeze.uniform);
      expect(mask.material.uniforms.suiBreeze).toBe(breeze.uniform);
    }
    for (const { material } of [stone, ...(stone.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[])])
      expect(material.defines?.[BREEZE_DEFINE]).toBeUndefined();
    expect(swayOf(stone)).toBeUndefined();
  });

  it('rises from the still garden and stops at once for reduced motion', () => {
    const { uniform, update } = createBreeze();
    update(10, 0.1, false);
    expect(uniform.value.toArray()).toEqual([10, 0.05]);
    for (let i = 0; i < 40; i++) update(11, 0.1, false);
    expect(uniform.value.y).toBe(1);
    update(12, 0.1, true);
    expect(uniform.value.toArray()).toEqual([0, 0]);
  });

  it('keeps the meadow rooted', () => {
    const grid = { size: 2, extent: 0.5, cellSize: 0.5, height: new Float32Array(4), open: new Uint8Array(4).fill(1) };
    let seed = 0;
    const { geometry } = meadowBlades(grid, () => (seed = (seed + 0.37) % 1));
    const position = geometry.getAttribute('position');
    const sway = geometry.getAttribute('suiSway');
    expect(sway.count).toBe(position.count);
    let most = 0;
    for (let i = 0; i < position.count; i++) {
      if (position.getY(i) < -0.0199) expect(sway.getX(i)).toBe(0);
      most = Math.max(most, sway.getX(i));
    }
    expect(most).toBeGreaterThan(0.01);
    expect(most).toBeLessThan(GRASS_SWAY.reach * 0.3);
  });
});
