import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  INTERIOR_BOX,
  INTERIOR_SOURCES,
  LIGHT_EDGE,
  createInteriorLights,
  diskBandArea,
  interiorPointSources,
  sourceRect,
} from './interiorLights';

describe('sauna interior lights', () => {
  it('places the source area lights inside the room with their power and orientation', () => {
    const lights = createInteriorLights();
    expect(lights.map((light) => light.name)).toEqual(INTERIOR_SOURCES.map(([name]) => name));
    for (const light of lights) expect(INTERIOR_BOX.containsPoint(light.position)).toBe(true);
    // 'Warm under-bench wash': Blender (-3.6, 3.72, 0.85), 4.35 × 0.1 m, shining down.
    const [strip] = lights;
    expect(strip.position.toArray()).toEqual([-3.6, 0.85, -3.72]);
    expect([strip.width, strip.height]).toEqual([4.35, 0.1]);
    const down = new THREE.Vector3(0, 0, -1).applyQuaternion(strip.quaternion);
    expect(down.y).toBeCloseTo(-1);
    // Radiance P / (π·A) times the unoccluded share.
    expect(strip.intensity).toBeCloseTo((0.64 * 95) / (Math.PI * 4.35 * 0.1));
    // The ceiling disk becomes the square of equal area and keeps its power.
    const ceiling = lights[2];
    expect(ceiling.width * ceiling.height).toBeCloseTo(Math.PI * 1.5 ** 2);
    expect((ceiling.intensity / 0.82) * Math.PI * ceiling.width * ceiling.height).toBeCloseTo(85);
  });

  it('keeps only the in-room band of the wall wash disk', () => {
    const r = 1.5;
    expect(diskBandArea(r, -r, r)).toBeCloseTo(Math.PI * r * r);
    const wash = INTERIOR_SOURCES.find(([name]) => name === 'Sauna wall wash')!;
    const { width, height, offset, radiance } = sourceRect(wash);
    expect(height).toBeCloseTo(0.992);
    expect((width * height) / (Math.PI * r * r)).toBeCloseTo(0.409, 3);
    expect(offset).toBeCloseTo(0.209);
    // Same radiance as the whole disk: the hidden part emits into the walls.
    expect(radiance).toBeCloseTo(48 / (Math.PI * Math.PI * r * r));
  });

  it('confines the area lights to the room', () => {
    const begin = THREE.ShaderChunk.lights_fragment_begin;
    expect(begin).toContain('bool suiInterior');
    expect(begin).toContain('suiRectFormFactor( geometryNormal, geometryPosition, rectCoords )');
    expect(begin).not.toContain('RE_Direct_RectArea( rectAreaLight');
    expect(THREE.ShaderChunk.lights_physical_pars_fragment).toContain('float suiRectFormFactor(');
    // A light's plane fades in rather than cutting the wall behind it in a hard line.
    expect(THREE.ShaderChunk.lights_physical_pars_fragment).toContain(
      `smoothstep( 0.0, ${LIGHT_EDGE.toFixed(3)}, ahead )`,
    );
  });

  it('splits each light into points no farther apart than a meter, keeping its power', () => {
    const lights = createInteriorLights();
    const points = interiorPointSources();
    // The under-bench and backrest strips (4.35 m) as five points each, the ceiling disk as nine.
    expect(points.length).toBeGreaterThan(20);
    let next = 0;
    for (const light of lights) {
      const count = Math.ceil(light.width - 1e-6) * Math.ceil(light.height - 1e-6);
      const own = points.slice(next, (next += count));
      const power = own.reduce((sum, point) => sum + point.intensity.r, 0);
      expect(power).toBeCloseTo(light.color.r * light.intensity * light.width * light.height, 6);
      const center = own.reduce((sum, point) => sum.add(point.position), new THREE.Vector3()).divideScalar(count);
      expect(center.distanceTo(light.position)).toBeLessThan(1e-9);
    }
    expect(next).toBe(points.length);
  });
});
