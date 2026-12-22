import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  coverTrunkTips,
  EVERGREEN_CONE,
  isEvergreenTree,
  shapeEvergreenCones,
  splitEvergreenWoodland,
  TREE_GROUP,
  TRUNK_TIP,
} from './evergreenWoodland';
import { createSeasonColors } from './season';

/** Leaf cards (two triangles over four vertices each) around a trunk, in the crown. */
function cards(x: number, z: number, count: number) {
  const positions: number[] = [];
  const index: number[] = [];
  for (let n = 0; n < count; n++) {
    const a = (n / count) * Math.PI * 2;
    const [cx, cz] = [x + Math.cos(a) * 1.5, z + Math.sin(a) * 1.5];
    const base = positions.length / 3;
    positions.push(cx, 3, cz, cx + 0.2, 3, cz, cx + 0.2, 3.2, cz, cx, 3.2, cz);
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  return geometry;
}

function woodland() {
  // One evergreen and one deciduous trunk position, as the product chooses them.
  const spots = Array.from({ length: 200 }, (_, i) => i * 7.3 + 0.03);
  const evergreen = spots.find((x) => isEvergreenTree(x, 0))!;
  const deciduous = spots.find((x) => !isEvergreenTree(x, 0))!;
  const root = new THREE.Group();
  const bark = new THREE.MeshStandardMaterial({ name: 'Tree bark' });
  const trunks = mergeGeometries([
    new THREE.CylinderGeometry(0.1, 0.15, 4).translate(evergreen, 2, 0),
    new THREE.CylinderGeometry(0.1, 0.15, 4).translate(deciduous, 2, 0),
  ]);
  const leaf = new THREE.MeshStandardMaterial({ name: 'V6 woodland leaf 2 card', color: 0x6f8f45 });
  leaf.userData.suiLeafCluster = { leaves: 20 };
  const leaves = new THREE.Mesh(mergeGeometries([cards(evergreen, 0, 12), cards(deciduous, 0, 8)]), leaf);
  leaves.name = 'V6 clustered tree leaves';
  root.add(new THREE.Mesh(trunks, bark), leaves);
  return { root, leaves, evergreen, deciduous };
}

describe('evergreen woodland', () => {
  it('moves whole trees into darker evergreen crowns and keeps every card', () => {
    const { root, leaves, evergreen } = woodland();
    expect(splitEvergreenWoodland(root)).toBe(1);
    const crowns = root.getObjectByName('V6 clustered tree leaves evergreen') as THREE.Mesh;
    const material = crowns.material as THREE.MeshStandardMaterial;
    expect(material.name).toBe('V6 woodland leaf 2 card evergreen');
    expect(material.userData.suiLeafCluster).toEqual({ leaves: 20 });
    expect(material.color.g).toBeLessThan((leaves.material as THREE.MeshStandardMaterial).color.g);
    expect(crowns.geometry.index!.count).toBe(12 * 6);
    expect(leaves.geometry.index!.count).toBe(8 * 6);
    // Each card keeps its four vertices, all around the evergreen trunk.
    const position = crowns.geometry.attributes.position;
    expect(position.count).toBe(12 * 4);
    for (let i = 0; i < position.count; i++) expect(Math.abs(position.getX(i) - evergreen)).toBeLessThan(2);
  });

  it('keeps the evergreen crowns through autumn colors and the winter leaf fall', () => {
    const { root, leaves } = woodland();
    splitEvergreenWoodland(root);
    const crowns = root.getObjectByName('V6 clustered tree leaves evergreen') as THREE.Mesh;
    const summer = (crowns.material as THREE.MeshStandardMaterial).color.clone();
    const seasons = createSeasonColors();
    seasons.add(root, 'autumn');
    expect((crowns.material as THREE.MeshStandardMaterial).color.equals(summer)).toBe(true);
    seasons.update('winter');
    expect(leaves.visible).toBe(false);
    expect(crowns.visible).toBe(true);
  });

  it('gathers the evergreen cards into a slender cone and leaves the deciduous cards in place', () => {
    const { root, leaves, evergreen, deciduous } = woodland();
    const before = Float32Array.from(leaves.geometry.attributes.position.array);
    expect(shapeEvergreenCones(root)).toEqual({ cards: 12, branches: 0 });
    const position = leaves.geometry.attributes.position;
    const centers = Array.from({ length: 20 }, (_, card) => {
      const center = new THREE.Vector3();
      for (let k = 0; k < 4; k++) center.add(new THREE.Vector3().fromBufferAttribute(position, card * 4 + k));
      return center.multiplyScalar(1 / 4);
    });
    // Over the 4m trunk's tip, higher than the highest card's 3.1m + TIP.
    const top = 4 + EVERGREEN_CONE.TRUNK_COVER;
    const bottom = Math.max(EVERGREEN_CONE.LOW, top * EVERGREEN_CONE.BASE);
    const radius = THREE.MathUtils.clamp((top - bottom) * EVERGREEN_CONE.SLENDER, ...EVERGREEN_CONE.RADIUS);
    const cone = centers.slice(0, 12);
    // Up the cone from near its base to its tip, narrower toward the top.
    expect(Math.min(...cone.map((c) => c.y))).toBeLessThan(bottom + 0.5);
    expect(Math.max(...cone.map((c) => c.y))).toBeGreaterThan(top - 1.2);
    for (const c of cone) {
      const t = (c.y - bottom) / (top - bottom);
      const reach = Math.hypot(c.x - evergreen, c.z);
      expect(reach).toBeLessThanOrEqual((radius * (1 - t) + 0.15) * (1 + EVERGREEN_CONE.JITTER) + 1e-4);
    }
    // The cards turn to face out of the cone (either side), raised toward the sky.
    for (let card = 0; card < 12; card++) {
      const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(position, card * 4 + k));
      const facing = b.sub(a).cross(c.sub(a)).normalize();
      const out = new THREE.Vector3(centers[card].x - evergreen, 0, centers[card].z).normalize();
      if (facing.dot(out) < 0) facing.negate();
      expect(facing.dot(out)).toBeGreaterThan(0.5);
      expect(facing.y).toBeGreaterThan(0.1);
    }
    // The cards shrink about their centers.
    const side = new THREE.Vector3()
      .fromBufferAttribute(position, 1)
      .distanceTo(new THREE.Vector3().fromBufferAttribute(position, 0));
    // The lowest of 12 cards stands at the middle of its share of the cone, just over the base.
    const lowest = 1 - Math.sqrt(1 - 0.5 / 12);
    expect(side).toBeCloseTo(0.2 * (EVERGREEN_CONE.CARD + (EVERGREEN_CONE.CARD_TIP - EVERGREEN_CONE.CARD) * lowest), 5);
    // The deciduous tree's cards did not move.
    expect(Array.from(position.array.slice(12 * 12))).toEqual(Array.from(before.slice(12 * 12)));
    for (const c of centers.slice(12)) expect(Math.hypot(c.x - deciduous, c.z)).toBeLessThan(1.7);
  });

  it('keeps large cards near the cone tip inside its surface instead of floating beside it', () => {
    const spots = Array.from({ length: 200 }, (_, i) => i * 7.3 + 0.03);
    const evergreen = spots.find((x) => isEvergreenTree(x, 0))!;
    const root = new THREE.Group();
    const bark = new THREE.MeshStandardMaterial({ name: 'Tree bark' });
    root.add(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.15, 4).translate(evergreen, 2, 0), bark));
    const leaf = new THREE.MeshStandardMaterial({ name: 'V6 woodland leaf 2 card', color: 0x6f8f45 });
    leaf.userData.suiLeafCluster = { leaves: 20 };
    // Large 2×2m cards, as the exported crowns carry, enough of them that the highest reach the tip.
    const count = 24;
    const positions: number[] = [];
    const index: number[] = [];
    for (let card = 0; card < count; card++) {
      const y = 2.5 + (1.4 * card) / (count - 1);
      const base = positions.length / 3;
      positions.push(evergreen, y, 0, evergreen + 2, y, 0, evergreen + 2, y + 2, 0, evergreen, y + 2, 0);
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(index);
    const leaves = new THREE.Mesh(geometry, leaf);
    leaves.name = 'V6 clustered tree leaves';
    root.add(leaves);
    expect(shapeEvergreenCones(root)).toEqual({ cards: count, branches: 0 });
    const position = leaves.geometry.attributes.position;
    const centers = Array.from({ length: count }, (_, card) => {
      const center = new THREE.Vector3();
      for (let k = 0; k < 4; k++) center.add(new THREE.Vector3().fromBufferAttribute(position, card * 4 + k));
      return center.multiplyScalar(1 / 4);
    });
    // The highest card's center is 1m over its lower edge.
    const top = Math.max(3.9 + 1 + EVERGREEN_CONE.TIP, 4 + EVERGREEN_CONE.TRUNK_COVER);
    const bottom = Math.max(EVERGREEN_CONE.LOW, top * EVERGREEN_CONE.BASE);
    const radius = THREE.MathUtils.clamp((top - bottom) * EVERGREEN_CONE.SLENDER, ...EVERGREEN_CONE.RADIUS);
    // The highest card is capped well below its uncapped CARD_TIP size (side 1.2m).
    const highest = centers.reduce((a, b) => (b.y > a.y ? b : a));
    const highestCard = centers.indexOf(highest);
    const side = new THREE.Vector3()
      .fromBufferAttribute(position, highestCard * 4 + 1)
      .distanceTo(new THREE.Vector3().fromBufferAttribute(position, highestCard * 4));
    expect(side).toBeLessThan(0.75);
    // Upper-cone vertices stay within the cone surface at their card's height plus the tip margin (plus the floor's slack).
    let upper = 0;
    for (let card = 0; card < count; card++) {
      const t = (centers[card].y - bottom) / (top - bottom);
      if (t < EVERGREEN_CONE.CARD_TIP_FROM) continue;
      upper++;
      for (let k = 0; k < 4; k++) {
        const v = new THREE.Vector3().fromBufferAttribute(position, card * 4 + k);
        expect(Math.hypot(v.x - evergreen, v.z)).toBeLessThanOrEqual(
          radius * (1 - t) + 0.15 + EVERGREEN_CONE.CARD_TIP_MARGIN + EVERGREEN_CONE.CARD_TIP_FLOOR * Math.SQRT2 + 1e-4,
        );
      }
    }
    expect(upper).toBeGreaterThan(0);
  });

  it('chooses a tree whole, with the lower trunk pieces beside its tallest', () => {
    // A tall trunk chosen evergreen and a lower piece beside it that would be chosen deciduous alone.
    const spots = Array.from({ length: 400 }, (_, i) => i * 7.3 + 0.03);
    const tall = spots.find((x) => isEvergreenTree(x, 0) && !isEvergreenTree(x + 0.5, 0))!;
    expect(0.5).toBeLessThan(TREE_GROUP);
    const root = new THREE.Group();
    const trunks = mergeGeometries([
      new THREE.CylinderGeometry(0.1, 0.15, 8).translate(tall, 4, 0),
      new THREE.CylinderGeometry(0.05, 0.08, 2.5).translate(tall + 0.5, 1.25, 0),
    ]);
    root.add(new THREE.Mesh(trunks, new THREE.MeshStandardMaterial({ name: 'Tree bark' })));
    const leaf = new THREE.MeshStandardMaterial({ name: 'V6 woodland leaf 2 card' });
    // Cards around the lower piece, nearer it than the tall trunk across the ground.
    const leaves = new THREE.Mesh(cards(tall + 1.2, 0, 10), leaf);
    leaves.name = 'V6 clustered tree leaves';
    root.add(leaves);
    expect(splitEvergreenWoodland(root)).toBe(1);
    expect((root.getObjectByName('V6 clustered tree leaves evergreen') as THREE.Mesh).geometry.index!.count).toBe(60);
  });

  it("gives a tall tree's high cards to it, not to a low trunk nearer across the ground", () => {
    const spots = Array.from({ length: 400 }, (_, i) => i * 7.3 + 0.03);
    // A deciduous tall trunk and an evergreen 2.5m trunk 4m beside it.
    const tall = spots.find((x) => !isEvergreenTree(x, 0) && isEvergreenTree(x + 4, 0))!;
    const root = new THREE.Group();
    const trunks = mergeGeometries([
      new THREE.CylinderGeometry(0.1, 0.15, 9).translate(tall, 4.5, 0),
      new THREE.CylinderGeometry(0.05, 0.08, 2.5).translate(tall + 4, 1.25, 0),
    ]);
    root.add(new THREE.Mesh(trunks, new THREE.MeshStandardMaterial({ name: 'Tree bark' })));
    const leaf = new THREE.MeshStandardMaterial({ name: 'V6 woodland leaf 2 card' });
    // A card 7.1m up, 1.4m from the low trunk across the ground and 2.6m from the tall one, and the
    // low trunk's own cards at 1.6m.
    const high = cards(tall + 2.6 - 1.5, 0, 1).translate(0, 4, 0);
    const low = cards(tall + 4, 0, 6).translate(0, -1.5, 0);
    const leaves = new THREE.Mesh(mergeGeometries([high, low]), leaf);
    leaves.name = 'V6 clustered tree leaves';
    root.add(leaves);
    expect(shapeEvergreenCones(root).cards).toBe(6);
    expect(splitEvergreenWoodland(root)).toBe(1);
    expect((root.getObjectByName('V6 clustered tree leaves evergreen') as THREE.Mesh).geometry.index!.count).toBe(36);
    expect(leaves.geometry.index!.count).toBe(6);
  });

  it('raises the cone along a leaning trunk and shortens its branches into the cone', () => {
    const spots = Array.from({ length: 400 }, (_, i) => i * 7.3 + 0.03);
    const x = spots.find((s) => isEvergreenTree(s, 0))!;
    const root = new THREE.Group();
    // A trunk leaning 1m toward +z over 8m, and a 3m branch from it at 5m toward +x.
    const trunk = new THREE.CylinderGeometry(0.1, 0.15, 8, 8, 16).translate(0, 4, 0);
    trunk.applyMatrix4(new THREE.Matrix4().makeShear(0, 0, 0, 1 / 8, 0, 0)).translate(x, 0, 0);
    const branch = new THREE.CylinderGeometry(0.03, 0.05, 3, 8, 1, true)
      .rotateZ(-Math.PI / 2)
      .translate(x + 1.5, 5, 5 / 8);
    const bark = new THREE.Mesh(
      mergeGeometries([trunk, branch]),
      new THREE.MeshStandardMaterial({ name: 'Tree bark' }),
    );
    root.add(bark);
    const leaf = new THREE.MeshStandardMaterial({ name: 'V6 woodland leaf 2 card' });
    const leaves = new THREE.Mesh(cards(x, 0, 24).translate(0, 4, 0.9), leaf);
    root.add(leaves);
    expect(shapeEvergreenCones(root)).toEqual({ cards: 24, branches: 1 });
    // Each card stays around the trunk at its own height.
    const position = leaves.geometry.attributes.position;
    for (let card = 0; card < 24; card++) {
      const c = new THREE.Vector3();
      for (let k = 0; k < 4; k++) c.add(new THREE.Vector3().fromBufferAttribute(position, card * 4 + k));
      c.multiplyScalar(1 / 4);
      expect(Math.hypot(c.x - x, c.z - c.y / 8)).toBeLessThan(EVERGREEN_CONE.RADIUS[1] * (1 + EVERGREEN_CONE.JITTER));
    }
    // The branch reaches no farther than the cone at its height, from where it leaves the trunk.
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    const positions = bark.geometry.attributes.position;
    for (let i = trunk.attributes.position.count; i < positions.count; i++)
      box.expandByPoint(p.fromBufferAttribute(positions, i));
    expect(box.max.x - x).toBeLessThan(EVERGREEN_CONE.RADIUS[1] * EVERGREEN_CONE.BRANCH_FIT + 0.2);
    expect(box.max.x - x).toBeGreaterThan(0.3);
  });

  it('leaves a woodland without trunks unchanged', () => {
    const { leaves } = woodland();
    const root = new THREE.Group();
    root.add(leaves);
    const geometry = leaves.geometry;
    expect(splitEvergreenWoodland(root)).toBe(0);
    expect(leaves.geometry).toBe(geometry);
  });

  it('covers a deciduous trunk standing bare over its crown with cards of its own, and only that', () => {
    const { root, leaves, evergreen, deciduous } = woodland();
    // Enough cards that the tree can spare some; the trunks (4m) stand 0.8m over them.
    leaves.geometry = mergeGeometries([cards(evergreen, 0, 30), cards(deciduous, 0, 30)]);
    const centers = () => {
      const { index, attributes } = leaves.geometry;
      return Array.from({ length: index!.count / 6 }, (_, card) => {
        const center = new THREE.Vector3();
        const p = new THREE.Vector3();
        for (let k = 0; k < 6; k++) center.add(p.fromBufferAttribute(attributes.position, index!.getX(card * 6 + k)));
        return center.multiplyScalar(1 / 6);
      });
    };
    const before = centers();
    const moved = coverTrunkTips(root);
    const after = centers();
    expect(moved).toBeGreaterThan(1);
    expect(moved).toBeLessThanOrEqual(30 * (1 - TRUNK_TIP.keep) + 1e-9);
    const changed = after.filter((center, i) => center.distanceTo(before[i]) > 1e-6);
    expect(changed).toHaveLength(moved);
    for (const center of changed) {
      expect(Math.hypot(center.x - deciduous, center.z)).toBeLessThan(0.3);
      // Down to the crown's cards (3.1m), within the gap that counts as covered.
      expect(center.y).toBeGreaterThan(3.1 - TRUNK_TIP.gap);
    }
    expect(Math.max(...changed.map((center) => center.y))).toBeCloseTo(4 + TRUNK_TIP.over, 1);
    // Covered now: nothing more to do.
    expect(coverTrunkTips(root)).toBe(0);
  });
});
