import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { describe, expect, it } from 'vitest';
import { patchSurfaceDetailShader } from './surfaceDetails';
import {
  markTowelEnds,
  PILLOW_STRIPES,
  PILLOW_STRIPES_GLSL,
  repairTowels,
  TOWEL_REPAIR,
  TOWEL_STRIPES,
  TOWEL_STRIPES_GLSL,
} from './towelStripes';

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

  it('keeps the underside below the top and the hem out of the top normals', () => {
    // A thin closed shell sharing its vertices between top, hem and underside, as in sauna.glb.
    const geometry = mergeVertices(
      new THREE.BoxGeometry(1.8, 0.001, 0.7, 6, 1, 3).deleteAttribute('normal').deleteAttribute('uv'),
    );
    const triangles = geometry.index!.count;
    markTowelEnds(geometry);
    // Only the underside's 5×2 inner vertices: the hem's are the top's neighbors.
    expect(repairTowels(geometry)).toBe(10);
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    expect(geometry.index!.count).toBe(triangles);
    expect(geometry.getAttribute('suiTowelEnd').count).toBe(position.count);
    let top = 0;
    for (let i = 0; i < position.count; i++) {
      if (normal.getY(i) > 0.5) {
        expect(normal.getY(i)).toBeCloseTo(1, 5);
        expect(position.getY(i)).toBeCloseTo(0.0005, 6);
        top++;
      }
    }
    expect(top).toBe(28);
    expect(geometry.boundingBox!.min.y).toBeCloseTo(-0.0005 - TOWEL_REPAIR.lower, 6);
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

  it('gives the pillows a thin piped border at each end, not the towels stripes', () => {
    const shader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    patchSurfaceDetailShader(shader, 'towel');
    expect(shader.fragmentShader).toContain(PILLOW_STRIPES_GLSL);
    expect(PILLOW_STRIPES_GLSL).toContain('#ifdef SUI_PILLOW_STRIPES');
    expect(PILLOW_STRIPES_GLSL).toContain('fwidth(suiEnd)');
    // One band, well inside a pillow's half length (about 0.55 m long).
    expect(PILLOW_STRIPES.bands).toHaveLength(1);
    expect(PILLOW_STRIPES.bands[0][1]).toBeLessThan(0.1);
  });
});
