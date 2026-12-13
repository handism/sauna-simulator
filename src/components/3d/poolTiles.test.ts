import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  applyPoolTiles,
  JOINT_MATERIAL,
  patchPoolTileShader,
  patchTileJointShader,
  TILE_BOUNDS,
  TILE_GRID,
  TILE_JOINT_COLOR,
  TILE_JOINT_FLOOR,
  TILE_JOINT_ROUGHNESS,
  TILE_MATERIAL,
  TILE_ODD_SHARE,
  TILE_TONE,
  TILE_TOP,
} from './poolTiles';

const mesh = (name: string) => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ name }));

describe('pool tiles', () => {
  it('varies only the plunge floor tiles, once, composing earlier hooks', () => {
    const root = new THREE.Group();
    const tiles = mesh(TILE_MATERIAL);
    const stone = mesh('V10 | submerged light / V9 | quiet honed stone / V2 | mineral c');
    root.add(tiles, stone);
    const material = tiles.material as THREE.MeshStandardMaterial;
    material.customProgramCacheKey = () => 'earlier';
    expect(applyPoolTiles(root)).toBe(1);
    expect(applyPoolTiles(root)).toBe(0);
    expect(material.customProgramCacheKey()).toBe('earlier|pool-tiles');
    expect((stone.material as THREE.Material).customProgramCacheKey()).not.toContain('pool-tiles');
  });

  it('shades after the base color and before the roughness, from the true position', () => {
    const shader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    patchPoolTileShader(shader);
    const at = (text: string) => shader.fragmentShader.indexOf(text);
    expect(at('suiTileTone = suiTileHash')).toBeGreaterThan(at('#include <color_fragment>'));
    expect(at('( suiTileTone - 0.5 ) * 0.12')).toBeGreaterThan(at('#include <roughnessmap_fragment>'));
    expect(shader.vertexShader.indexOf('vSuiTilePosition = ( modelMatrix')).toBeGreaterThan(
      shader.vertexShader.indexOf('#include <project_vertex>'),
    );
    expect(shader.fragmentShader.match(/sampler/g)?.length).toBe(
      THREE.ShaderLib.standard.fragmentShader.match(/sampler/g)?.length,
    );
    expect(() => patchPoolTileShader({ vertexShader: '', fragmentShader: '' })).toThrow('shader chunks');
  });

  it('spans the exported 13 × 16 tiles', () => {
    expect(TILE_BOUNDS[0]).toBeCloseTo(2.4895, 3);
    expect(TILE_BOUNDS[1]).toBeCloseTo(-0.8702, 3);
    expect(TILE_GRID.origin).toEqual([-0.169, -4.067]);
  });

  it('lets the bronze in the joints read as grout, only within the tiled floor', () => {
    const root = new THREE.Group();
    const tiles = mesh(TILE_MATERIAL);
    const bronze = mesh(JOINT_MATERIAL);
    root.add(tiles, bronze);
    expect(applyPoolTiles(root)).toBe(2);
    expect((bronze.material as THREE.Material).customProgramCacheKey()).toContain('|tile-joints');
    expect((tiles.material as THREE.Material).customProgramCacheKey()).not.toContain('tile-joints');
    const shader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    patchTileJointShader(shader);
    const at = (text: string) => shader.fragmentShader.indexOf(text);
    expect(at('bool suiTileJoint')).toBeGreaterThan(at('#include <color_fragment>'));
    expect(at('if ( suiTileJoint ) metalnessFactor = 0.0;')).toBeGreaterThan(at('#include <metalnessmap_fragment>'));
    expect(at(`if ( suiTileJoint ) roughnessFactor = ${TILE_JOINT_ROUGHNESS.toFixed(4)};`)).toBeGreaterThan(
      at('#include <roughnessmap_fragment>'),
    );
    expect(shader.fragmentShader).toContain(`vSuiTilePosition.y > ${TILE_JOINT_FLOOR.toFixed(4)}`);
    expect(shader.fragmentShader).toContain(`vSuiTilePosition.y < ${TILE_TOP.toFixed(4)}`);
    expect(shader.fragmentShader).toContain(TILE_JOINT_COLOR.map((c) => c.toFixed(4)).join(', '));
    expect(shader.vertexShader.indexOf('vSuiTilePosition = ( modelMatrix')).toBeGreaterThan(
      shader.vertexShader.indexOf('#include <project_vertex>'),
    );
    expect(() => patchTileJointShader({ vertexShader: '', fragmentShader: '' })).toThrow('shader chunks');
  });

  it('spreads the tiles tones with a few odd tiles', () => {
    const shader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    patchPoolTileShader(shader);
    expect(shader.fragmentShader).toContain(`( ${TILE_TONE[0].toFixed(4)} + `);
    expect(shader.fragmentShader).toContain(`suiTileOdd < ${(TILE_ODD_SHARE / 2).toFixed(4)}`);
    // The exported bronze in the joints lies at 0.2 m, between the tiles' foot and top.
    expect(TILE_JOINT_FLOOR).toBeLessThan(0.2);
    expect(TILE_TOP).toBeGreaterThan(0.2);
  });
});
