import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { isEvergreenTree } from './evergreenWoodland';
import { alphaForCoverage, LEAF_FAR_FILL, LEAF_FAR_RAMP } from './leafCluster';
import { createSeasonColors } from './season';
import { addWinterTwigs, branchAxis, TWIG, twigCoverage, twigMips } from './winterTwigs';

const RING = 9;
/** An exported branch: rings of nine vertices about each point, thinning toward the last. */
function branch(points: THREE.Vector3[]) {
  const geometry = new THREE.BufferGeometry();
  const positions: number[] = [];
  const index: number[] = [];
  points.forEach((point, r) => {
    const radius = 0.05 * (1 - r / points.length);
    for (let k = 0; k < RING; k++) {
      const a = (2 * Math.PI * k) / RING;
      positions.push(point.x + radius * Math.cos(a), point.y, point.z + radius * Math.sin(a));
      if (!r) continue;
      const [i, j] = [r * RING + k, r * RING + ((k + 1) % RING)];
      index.push(i - RING, j - RING, i, j - RING, j, i);
    }
  });
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ name: 'Tree bark' }));
}
const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
/** A tree of a trunk and one branch at `x`; `leafy` gives it a woodland card. */
function tree(x: number, leafy: boolean) {
  const group = new THREE.Group();
  group.add(
    branch([at(x, 0, 0), at(x, 2, 0), at(x, 4, 0)]),
    branch([at(x, 3, 0), at(x + 0.8, 3.4, 0), at(x + 1.6, 4, 0)]),
  );
  if (leafy) {
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(0.4, 0.4),
      new THREE.MeshStandardMaterial({ name: 'V6 woodland leaf 0 card' }),
    );
    card.position.set(x, 3.5, 0);
    group.add(card);
  }
  return group;
}
const pick = (evergreen: boolean) => {
  let x = 20;
  while (isEvergreenTree(x, 0) !== evergreen) x += 0.5;
  return x;
};
const PER_TREE = TWIG.trunk.length + TWIG.along.length;
const twigsOf = (root: THREE.Object3D) => root.getObjectByName('Winter twigs') as THREE.Mesh | undefined;

describe('winter twigs', () => {
  it('roots every card on its branch and shares the leaves’ program', () => {
    const x = pick(false);
    const root = tree(x, true);
    expect(addWinterTwigs(root)).toBe(PER_TREE);
    const mesh = twigsOf(root)!;
    const position = mesh.geometry.attributes.position;
    expect(position.count).toBe(PER_TREE * 4);
    const trunk = new THREE.Line3(at(x, 0, 0), at(x, 4, 0));
    const limb = new THREE.CatmullRomCurve3([at(x, 3, 0), at(x + 0.8, 3.4, 0), at(x + 1.6, 4, 0)]).getPoints(200);
    const [a, b, near] = [at(0, 0, 0), at(0, 0, 0), at(0, 0, 0)];
    for (let card = 0; card < PER_TREE; card++) {
      // The middle of the bottom edge, where the mask's stem starts.
      a.fromBufferAttribute(position, card * 4)
        .add(b.fromBufferAttribute(position, card * 4 + 1))
        .multiplyScalar(0.5);
      trunk.closestPointToPoint(a, true, near);
      expect(Math.min(near.distanceTo(a), ...limb.map((point) => point.distanceTo(a)))).toBeLessThan(0.02);
    }
    const material = mesh.material as THREE.MeshStandardMaterial;
    expect(material.alphaMap).not.toBeNull();
    expect(material.defines).toMatchObject({ SUI_CROWN_NORMAL: '', SUI_CROWN_TINT: '' });
    expect(mesh.geometry.attributes.suiCrownTint.count).toBe(position.count);
  });

  it('skips the evergreens, but not a tree without woodland cards', () => {
    const x = pick(true);
    expect(addWinterTwigs(tree(x, true))).toBe(0);
    // A garden maple's trunk may fall in the evergreen share: it has no cards to keep.
    expect(addWinterTwigs(tree(x, false))).toBe(PER_TREE);
  });

  it('keeps the twigs out of the excluded boxes', () => {
    const everywhere = new THREE.Box3(at(-100, -100, -100), at(100, 100, 100));
    const root = tree(pick(false), true);
    expect(addWinterTwigs(root, [everywhere])).toBe(0);
    expect(twigsOf(root)).toBeUndefined();
  });

  it('takes a branch’s axis from its thick end, and only from whole rings', () => {
    const points = [at(0, 0, 0), at(1, 1, 0), at(2, 3, 0)];
    const world = new Float32Array(branch([...points]).geometry.attributes.position.array);
    const vertices = Array.from({ length: 27 }, (_, i) => i);
    const axis = branchAxis({ world, vertices })!;
    axis.forEach((point, i) => expect(point.distanceTo(points[i])).toBeLessThan(1e-5));
    const reversed = [18, 9, 0].flatMap((from) => vertices.slice(from, from + 9));
    expect(branchAxis({ world, vertices: reversed })![0].distanceTo(points[0])).toBeLessThan(1e-5);
    expect(branchAxis({ world, vertices: vertices.slice(0, 24) })).toBeNull();
  });

  it('shows the twigs in winter only', () => {
    const root = tree(pick(false), true);
    addWinterTwigs(root);
    const seasons = createSeasonColors();
    seasons.add(root, 'summer');
    expect(twigsOf(root)!.visible).toBe(false);
    expect(seasons.twigCount).toBe(0);
    expect(seasons.update('winter')).toBe(true);
    expect(twigsOf(root)!.visible).toBe(true);
    expect(seasons.twigCount).toBe(PER_TREE);
    seasons.update('spring');
    expect(twigsOf(root)!.visible).toBe(false);
  });
});

describe('the twig mask', () => {
  it('is a thin forked shoot rooted at the bottom middle, the same every load', () => {
    const base = twigCoverage(128);
    expect(twigCoverage(128)).toEqual(base);
    const mean = base.reduce((sum, value) => sum + value, 0) / base.length;
    expect(mean).toBeGreaterThan(0.03);
    expect(mean).toBeLessThan(0.2);
    expect(base[64]).toBeGreaterThan(0.5);
    expect(base[4]).toBe(0);
  });

  it('inverts the shader’s coverage, so far twigs thin out instead of filling in', () => {
    // suiLeafCoverage at a footprint of seven texels.
    const cutoff = 0.5 - LEAF_FAR_FILL;
    const covered = (alpha: number) =>
      THREE.MathUtils.smoothstep(alpha, cutoff - LEAF_FAR_RAMP, cutoff + LEAF_FAR_RAMP);
    for (const coverage of [0.1, 0.3, 0.7]) expect(covered(alphaForCoverage(coverage, 7))).toBeCloseTo(coverage, 5);
    expect(alphaForCoverage(0, 7)).toBe(0);
    const levels = twigMips(twigCoverage(128), 128);
    expect(levels.map((level) => level.length)).toEqual([128, 64, 32, 16, 8, 4, 2, 1].map((width) => width * width));
    expect(covered(levels[7][0])).toBeLessThan(0.5);
  });
});
