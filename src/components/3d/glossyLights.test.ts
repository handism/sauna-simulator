import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  GLOSSY_SOURCES,
  MIRROR_VIEW,
  SOFT_GLOSSY,
  areaRadiance,
  createGlossyLights,
  softDistance,
  softInner,
  softProfile,
  softScale,
  softUnit,
  sourceArea,
} from './glossyLights';
import { MIRROR_LAYER } from './planarReflection';

describe('glossy-only area lights', () => {
  it('gives each source its Lambertian radiance P·color / (π·A)', () => {
    // V9: 950 W over a 1.25 m disk.
    const v9 = areaRadiance(950, [1, 0.84, 0.62], sourceArea([1.25]));
    expect(v9[0]).toBeCloseTo(950 / (Math.PI * Math.PI * 0.625 ** 2), 6);
    expect(v9[1] / v9[0]).toBeCloseTo(0.84, 6);
    // The water strip: 65 W over 2.2 × 1.6 m.
    expect(areaRadiance(65, [1, 1, 1], sourceArea([2.2, 1.6]))[0]).toBeCloseTo(65 / (Math.PI * 3.52), 6);
  });

  it('draws the shapes only for the mirror, with the source area, facing where they shine', () => {
    const { mesh, update } = createGlossyLights();
    expect(mesh.layers.mask).toBe(1 << MIRROR_LAYER);
    expect(mesh.castShadow).toBe(false);
    const position = mesh.geometry.attributes.position;
    const day = mesh.geometry.attributes.dayRadiance;
    const evening = mesh.geometry.attributes.eveningRadiance;
    const a = new THREE.Vector3(),
      b = new THREE.Vector3(),
      c = new THREE.Vector3(),
      normal = new THREE.Vector3();
    let triangle = 0;
    for (const [name, size, color, dayWatts, eveningWatts, center, , direction] of GLOSSY_SOURCES) {
      const area = sourceArea(size);
      let summed = 0;
      const centroid = new THREE.Vector3();
      const count = size.length === 2 ? 2 : 32;
      for (let i = 0; i < count; i++, triangle++) {
        a.fromBufferAttribute(position, 3 * triangle);
        b.fromBufferAttribute(position, 3 * triangle + 1);
        c.fromBufferAttribute(position, 3 * triangle + 2);
        normal.subVectors(b, a).cross(c.clone().sub(a));
        summed += normal.length() / 2;
        centroid.add(a).add(b).add(c);
        // Counterclockwise toward the lit side, so the front face is the emitting one.
        expect(normal.normalize().dot(new THREE.Vector3().fromArray(direction).normalize())).toBeCloseTo(1, 3);
        expect(day.getX(3 * triangle)).toBeCloseTo(areaRadiance(dayWatts, color, area)[0], 4);
        expect(evening.getZ(3 * triangle + 2)).toBeCloseTo(areaRadiance(eveningWatts, color, area)[2], 4);
      }
      // A blurred light is drawn out to its reach: a disk scaled, a rectangle grown on each side.
      const reach = SOFT_GLOSSY[name]?.reach ?? 1;
      const grow = 2 * softUnit(size) * (reach - 1);
      expect(summed).toBeCloseTo(size.length === 2 ? (size[0] + grow) * (size[1] + grow) : area * reach ** 2, 5);
      expect(centroid.divideScalar(3 * count).distanceTo(new THREE.Vector3().fromArray(center))).toBeLessThan(1e-4);
    }
    expect(triangle * 3).toBe(position.count);
    update(0.25);
    expect(mesh.material.uniforms.evening.value).toBe(0.25);
  });

  it('blurs the lounge dusk fill keeping its power', () => {
    const soft = SOFT_GLOSSY['V10 lounge dusk fill'];
    expect(softProfile(soft, soft.core * 0.9)).toBe(1);
    expect(softProfile(soft, soft.core + soft.falloff)).toBeCloseTo(Math.exp(-1), 6);
    expect(softProfile(soft, soft.reach * 0.999)).toBeLessThan(0.01);
    expect(softProfile(soft, soft.reach)).toBe(0);
    // The profile times the scale integrates to the unit disk's area.
    const steps = 4000;
    let power = 0;
    for (let i = 0; i < steps; i++) {
      const r = ((i + 0.5) / steps) * soft.reach;
      power += 2 * Math.PI * r * softProfile(soft, r) * softScale(soft) * (soft.reach / steps);
    }
    expect(power).toBeCloseTo(Math.PI, 3);
    // Brighter than the sharp disk at its center, to keep the power.
    expect(softScale(soft)).toBeGreaterThan(1);
    const { mesh } = createGlossyLights();
    const softness = mesh.geometry.attributes.softness;
    const local = mesh.geometry.attributes.local;
    const boxes = mesh.geometry.attributes.inner;
    let blurred = 0;
    for (let i = 0; i < softness.count; i++) {
      if (softness.getY(i) === 0) {
        expect(softness.getZ(i)).toBe(1);
        continue;
      }
      // The water strip, a rectangle, is checked below.
      if (boxes.getX(i) !== 0) continue;
      blurred++;
      // Scaled down as drawn (MIRROR_VIEW), not as the source's power. The sunlight patch comes first.
      const name = mesh.geometry.attributes.sunlit.getX(i) ? 'V9 lounge patch of sunlight' : 'V10 lounge dusk fill';
      expect(softness.getZ(i)).toBeCloseTo(softScale(SOFT_GLOSSY[name]) * MIRROR_VIEW[name], 6);
      expect(Math.hypot(local.getX(i), local.getY(i))).toBeLessThan(soft.reach * 1.01);
    }
    expect(blurred).toBe(2 * 3 * 32);
  });

  it('blurs the water strip from a rounded rectangle keeping its power', () => {
    const size = [2.2, 1.6];
    const soft = SOFT_GLOSSY['V7 water reflection soft strip'];
    const inner = softInner(size);
    expect(softUnit(size)).toBeCloseTo(0.8, 6);
    expect(inner[0]).toBeCloseTo(0.375, 6);
    expect(inner[1]).toBe(0);
    // Full inside the inset rectangle, falling beyond it along both axes alike.
    expect(softProfile(soft, softDistance(inner, inner[0] + soft.core * 0.9, 0))).toBe(1);
    expect(softProfile(soft, softDistance(inner, 0, soft.core + soft.falloff))).toBeCloseTo(Math.exp(-1), 6);
    // The profile times the scale integrates to the sharp rectangle's area (in units), on a grid.
    const steps = 800;
    const half = inner.map((h) => h + soft.reach);
    let power = 0;
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < steps; j++) {
        const x = ((i + 0.5) / steps) * half[0];
        const y = ((j + 0.5) / steps) * half[1];
        power += softProfile(soft, softDistance(inner, x, y));
      }
    }
    power *= ((4 * half[0] * half[1]) / steps ** 2) * softScale(soft, size);
    expect(power).toBeCloseTo((2.2 * 1.6) / 0.8 ** 2, 2);
    const { mesh } = createGlossyLights();
    const softness = mesh.geometry.attributes.softness;
    const boxes = mesh.geometry.attributes.inner;
    let strip = 0;
    for (let i = 0; i < softness.count; i++) {
      if (softness.getY(i) === 0 || boxes.getX(i) === 0) continue;
      strip++;
      expect(boxes.getX(i)).toBeCloseTo(0.375, 6);
      expect(softness.getZ(i)).toBeCloseTo(softScale(soft, size), 6);
      expect(softness.getW(i)).toBeCloseTo(soft.reach, 6);
    }
    expect(strip).toBe(6);
  });

  it('lies on a layer the mirror camera renders and the main camera does not', () => {
    const { mesh } = createGlossyLights();
    const main = new THREE.PerspectiveCamera();
    const mirror = new THREE.PerspectiveCamera();
    mirror.layers.enable(MIRROR_LAYER);
    expect(mesh.layers.test(main.layers)).toBe(false);
    expect(mesh.layers.test(mirror.layers)).toBe(true);
  });
});
