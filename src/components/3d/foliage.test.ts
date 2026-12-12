import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { LEAF_TRANSMIT, LEAF_TRANSMIT_DEFINE, LEAF_TRANSMIT_GLSL, applyFoliage, isFoliageMaterial } from './foliage';
import { DIRECTIONAL_START, SUN_DIFFUSE_ONLY } from './lighting';

const named = (name: string) => Object.assign(new THREE.MeshStandardMaterial(), { name });

describe('foliage', () => {
  it('selects standing leaves but not ground cover, bark or other surfaces', () => {
    for (const name of [
      'V5 forest leaf 2',
      'V6 woodland leaf 4',
      'V11 | maple leaf 0',
      'Forest leaf tone 1',
      'Evergreen foliage',
      'V3 | fern 0',
      'V7 | maple fresh olive',
    ])
      expect(isFoliageMaterial(named(name))).toBe(true);
    for (const name of [
      'V10 | fallen ochre leaves',
      'V9 | layered living moss',
      'Tree bark',
      'V7 | shaded moss garden',
      'Low iron architectural glass',
    ])
      expect(isFoliageMaterial(named(name))).toBe(false);
    expect(isFoliageMaterial(Object.assign(new THREE.MeshBasicMaterial(), { name: 'V5 forest leaf 0' }))).toBe(false);
  });

  it('shades both faces and passes the sun through to the far face', () => {
    const material = named('V5 forest leaf 0');
    const version = material.version;
    applyFoliage(material);
    expect(material.side).toBe(THREE.DoubleSide);
    expect(material.version).toBeGreaterThan(version);
    expect(material.defines).toHaveProperty(LEAF_TRANSMIT_DEFINE);
    // The standard program is kept: no separate shader.
    expect(material.customProgramCacheKey()).toBe(named('Tree bark').customProgramCacheKey());
  });

  it('adds the transmitted sun after the sun only, yellower and weaker than the reflection', () => {
    const chunk = THREE.ShaderChunk.lights_fragment_begin;
    const start = chunk.indexOf(DIRECTIONAL_START);
    const at = chunk.indexOf(LEAF_TRANSMIT_GLSL);
    expect(chunk.split(LEAF_TRANSMIT_GLSL)).toHaveLength(2);
    expect(at).toBeGreaterThan(chunk.indexOf(SUN_DIFFUSE_ONLY, start));
    expect(at).toBeLessThan(chunk.indexOf('#pragma unroll_loop_end', start));
    expect(LEAF_TRANSMIT_GLSL).toContain('- dot( geometryNormal, directLight.direction )');
    for (const t of LEAF_TRANSMIT) expect(t).toBeLessThan(1);
    expect(LEAF_TRANSMIT[2]).toBeLessThan(LEAF_TRANSMIT[0]);
    expect(LEAF_TRANSMIT[0]).toBeLessThan(LEAF_TRANSMIT[1]);
  });
});
