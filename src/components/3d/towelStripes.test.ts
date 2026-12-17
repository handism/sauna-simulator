import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { patchSurfaceDetailShader } from './surfaceDetails';
import { markTowelEnds, TOWEL_STRIPES, TOWEL_STRIPES_GLSL } from './towelStripes';

/** A towel of `length`×`width` m on the ground, turned by `angle` about y around (cx, cz). */
function towel(length: number, width: number, angle: number, cx: number, cz: number) {
  const geometry = new THREE.PlaneGeometry(length, width, 12, 4).rotateX(-Math.PI / 2).rotateY(angle);
  return geometry.translate(cx, 0.5, cz);
}

describe('towel stripes', () => {
  it('measures each towel from its nearer end along its own long axis', () => {
    // The merged geometry carries both towels at their own angles, as in sauna.glb.
    const a = towel(1.8, 0.7, 0.4, 4, -0.4);
    const b = towel(1.6, 0.6, -0.9, 6, -0.7);
    const offset = a.getAttribute('position').count;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([...a.getAttribute('position').array, ...b.getAttribute('position').array], 3),
    );
    geometry.setIndex([...a.index!.array, ...Array.from(b.index!.array, (i) => i + offset)]);
    expect(markTowelEnds(geometry)).toBe(2);
    const ends = geometry.getAttribute('suiTowelEnd');
    const first = Array.from({ length: offset }, (_, i) => ends.getX(i));
    const second = Array.from({ length: ends.count - offset }, (_, i) => ends.getX(offset + i));
    // Zero at both ends, half the length in the middle: the long axis, not the width.
    expect(Math.min(...first)).toBeCloseTo(0, 5);
    expect(Math.max(...first)).toBeCloseTo(0.9, 3);
    expect(Math.min(...second)).toBeCloseTo(0, 5);
    expect(Math.max(...second)).toBeCloseTo(0.8, 3);
    // Once only.
    expect(markTowelEnds(geometry)).toBe(0);
  });

  it('box-filters the bands near the ends inside the towel surface detail', () => {
    const shader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    patchSurfaceDetailShader(shader, 'towel');
    expect(shader.fragmentShader).toContain(TOWEL_STRIPES_GLSL);
    expect(shader.fragmentShader).toContain('varying float vSuiTowelEnd;');
    expect(shader.vertexShader).toContain('attribute float suiTowelEnd;');
    expect(shader.vertexShader).toContain('vSuiTowelEnd = suiTowelEnd;');
    expect(TOWEL_STRIPES_GLSL).toContain('fwidth(suiEnd)');
    // Ordered, apart, and well inside a towel's half length.
    const edges = TOWEL_STRIPES.bands.flat();
    for (let i = 1; i < edges.length; i++) expect(edges[i]).toBeGreaterThan(edges[i - 1]);
    expect(edges[edges.length - 1]).toBeLessThan(0.3);
  });
});
