import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { WATER_BOX } from './interiorLights';
import { TILE_MATERIAL } from './poolTiles';
import { WATER_WALL_GAP } from './waterEffects';
import { applyWaterline, patchWaterlineShader, WATERLINE } from './waterline';

const WALL = 'V10 | submerged light / V9 | quiet honed stone / V2 | mineral c';
const mesh = (material: THREE.Material) => new THREE.Mesh(new THREE.BufferGeometry(), material);
const standard = () => ({
  vertexShader: THREE.ShaderLib.standard.vertexShader,
  fragmentShader: THREE.ShaderLib.standard.fragmentShader,
});

describe('plunge waterline', () => {
  it('wets only the inner walls, once, composing earlier hooks', () => {
    const wall = new THREE.MeshPhysicalMaterial({ name: WALL });
    const outer = wall.clone();
    outer.userData.suiPlungeOuter = true;
    const tiles = new THREE.MeshStandardMaterial({ name: TILE_MATERIAL });
    const calls: string[] = [];
    wall.onBeforeCompile = () => calls.push('earlier');
    wall.customProgramCacheKey = () => 'earlier';
    const root = new THREE.Group();
    root.add(mesh(wall), mesh(outer), mesh(tiles), mesh(new THREE.MeshStandardMaterial({ name: 'Other' })));
    expect(applyWaterline(root, 0.765)).toBe(1);
    expect(applyWaterline(root, 0.765)).toBe(0);
    expect(wall.customProgramCacheKey()).toBe('earlier|waterline');
    const shader = standard() as unknown as THREE.WebGLProgramParametersWithUniforms;
    wall.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    expect(calls).toEqual(['earlier']);
    expect(shader.fragmentShader).toContain('suiWlHeight = suiWl.y - 0.7650');
    expect(outer.customProgramCacheKey()).not.toContain('waterline');
    expect(tiles.customProgramCacheKey()).not.toContain('waterline');
  });

  it('darkens after every earlier color change and before the lights, with derivatives outside the branch', () => {
    const shader = standard();
    patchWaterlineShader(shader, 0.765);
    const at = (text: string) => shader.fragmentShader.indexOf(text);
    expect(at('suiWet = 1.0 - smoothstep')).toBeGreaterThan(at('#include <roughnessmap_fragment>'));
    expect(at('suiWet = 1.0 - smoothstep')).toBeLessThan(at('#include <emissivemap_fragment>'));
    expect(at('#include <emissivemap_fragment>')).toBeLessThan(at('#include <lights_fragment_begin>'));
    expect(at('fwidth( suiWlHeight )')).toBeLessThan(at('if ( suiWlHeight > - 0.002'));
    expect(shader.fragmentShader.slice(at('if ( suiWlHeight > - 0.002'))).not.toMatch(/fwidth|dFd/);
    expect(shader.vertexShader.indexOf('vSuiWaterlinePosition = ( modelMatrix')).toBeGreaterThan(
      shader.vertexShader.indexOf('#include <project_vertex>'),
    );
    expect(() => patchWaterlineShader({ vertexShader: '', fragmentShader: '' }, 0.765)).toThrow('shader chunks');
  });

  it('keeps a narrow band of darker, glossier stone', () => {
    expect(WATERLINE.band + WATERLINE.wander + WATERLINE.fray).toBeLessThan(0.1);
    expect(WATERLINE.shade).toBeGreaterThan(0.5);
    expect(WATERLINE.gloss).toBeLessThan(1);
  });

  it('treats only what lies below the drawn surface as under water', () => {
    // At 0.771 (the source volume's wave crests) the walls' 6 mm above the flat surface took no sun
    // and the underwater probes: a hard black line along the water.
    expect(WATER_BOX.max.y).toBe(0.765);
  });

  it('draws the surface out to the walls below the coping, 1.5 cm past its edge', () => {
    // The walls' inner faces stand at x −0.16 and 2.52, z −4.10 and −0.90; the surface's edge at the
    // coping's inner faces is 1.5 cm short of them (sauna.scene.json water.size 2.65 × 3.17).
    expect(2.65 / 2 + WATER_WALL_GAP).toBeGreaterThan(1.18 + 0.16);
    expect(3.17 / 2 + WATER_WALL_GAP).toBeGreaterThan(4.1 - 2.5);
    expect(WATER_WALL_GAP).toBeLessThan(0.02);
  });
});
