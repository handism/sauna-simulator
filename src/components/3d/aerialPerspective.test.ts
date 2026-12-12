import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AIR_START, AIR_SUN, airAmount, airGlowAmount, airGlowShare } from './aerialPerspective';
import { createIrradianceUniforms } from './irradiance';

describe('aerial perspective', () => {
  it('leaves the near scene clear and hazes the garden more with distance', () => {
    expect(airAmount(0)).toBe(0);
    expect(airAmount(AIR_START)).toBe(0);
    // The woodland's far edge stays mostly clear; the far forest behind it takes more of the air.
    expect(airAmount(44)).toBeGreaterThan(0.05);
    expect(airAmount(44)).toBeLessThan(0.12);
    expect(airAmount(54)).toBeGreaterThan(airAmount(44));
    expect(airAmount(54)).toBeLessThan(0.2);
    expect(airAmount(1e4)).toBeCloseTo(1, 5);
  });

  it('mixes standard materials with the probes before tone mapping', () => {
    const chunk = THREE.ShaderChunk.tonemapping_fragment;
    expect(chunk.indexOf('suiAirAmount')).toBeGreaterThanOrEqual(0);
    expect(chunk.indexOf('suiAirAmount')).toBeLessThan(chunk.indexOf('toneMapping('));
    expect(chunk).toContain('defined( SUI_IRRADIANCE ) && defined( STANDARD )');
    expect(THREE.ShaderChunk.lights_pars_begin).toContain('uniform vec3 suiAirColor;');
    expect(createIrradianceUniforms().suiAirColor.value).toBeInstanceOf(THREE.Color);
  });

  it('glows toward the late-afternoon sun, gathering over the garden but not the deck', () => {
    // glTF axes: the sun stands up and toward −x, +z, as the shadow light is placed (lighting.ts).
    expect(AIR_SUN.length()).toBeCloseTo(1, 6);
    expect(AIR_SUN.y).toBeGreaterThan(0.5);
    expect(AIR_SUN.x).toBeLessThan(0);
    expect(AIR_SUN.z).toBeGreaterThan(0);
    expect(airGlowShare(1)).toBeCloseTo(1, 6);
    expect(airGlowShare(0.8)).toBeGreaterThan(0.3);
    expect(airGlowShare(0)).toBeLessThan(0.1);
    expect(airGlowShare(-1)).toBeLessThan(0.05);
    for (let c = -1; c < 1; c += 0.25) expect(airGlowShare(c + 0.25)).toBeGreaterThan(airGlowShare(c));
    // The deck and the plunge stay clear; the woodland takes some of it, the ridges more.
    expect(airGlowAmount(5)).toBe(0);
    expect(airGlowAmount(20)).toBeLessThan(0.15);
    expect(airGlowAmount(44)).toBeGreaterThan(0.2);
    expect(airGlowAmount(44)).toBeLessThan(0.35);
    expect(airGlowAmount(100)).toBeGreaterThan(airGlowAmount(44));
  });

  it('adds the glow to standard materials after the air color', () => {
    const chunk = THREE.ShaderChunk.tonemapping_fragment;
    expect(chunk.indexOf('suiAirGlowLight( suiAirGlow, - vViewPosition )')).toBeGreaterThan(
      chunk.indexOf('suiAirColor'),
    );
    expect(THREE.ShaderChunk.lights_pars_begin).toContain('uniform vec3 suiAirGlow;');
    expect(createIrradianceUniforms().suiAirGlow.value).toBeInstanceOf(THREE.Color);
  });
});
