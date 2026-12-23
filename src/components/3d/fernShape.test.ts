import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createFernTexture, FERN_PINNA, fernPinna, FROND_RAISE, raiseFernFronds, shapeFernLeaflets } from './fernShape';

const leaflet = () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0, 0.08, 0.02, -0.04, 0.2, 0, 0, 0.08, 0, 0.04], 3),
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  return geometry;
};

describe('fern leaflet shaping', () => {
  it('keeps the attachment, tip and topology and creates finite curved normals only once', () => {
    const geometry = leaflet();
    const indices = geometry.index;
    shapeFernLeaflets(geometry);
    const position = geometry.attributes.position;
    expect(position.count).toBe(4);
    expect(geometry.index).toBe(indices);
    for (const v of [0, 2]) {
      expect(position.getY(v)).toBe(0);
      expect(position.getZ(v)).toBe(0);
    }
    expect(position.getX(0)).toBe(0);
    expect(position.getX(2)).toBeCloseTo(0.2);
    const normal = geometry.attributes.normal;
    for (let v = 0; v < normal.count; v++) {
      expect(new THREE.Vector3().fromBufferAttribute(normal, v).length()).toBeCloseTo(1);
    }
    expect(normal.getZ(1) * normal.getZ(3)).toBeLessThan(0);
    const values = Array.from(position.array);
    shapeFernLeaflets(geometry);
    expect(Array.from(geometry.attributes.position.array)).toEqual(values);
    expect(geometry.attributes.position).toBe(position);
  });

  it('leaves shared or unsupported topology entirely unchanged', () => {
    const geometry = leaflet();
    const original = geometry.attributes.position;
    // A second leaf sharing the vein: changing it independently would tear its neighbor.
    geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 1, 2, 0, 2, 3]);
    shapeFernLeaflets(geometry);
    expect(geometry.attributes.position).toBe(original);
    expect(geometry.userData.suiFernShaped).toBeUndefined();
  });
});

describe('fern fronds', () => {
  /** A frond of level leaflet pairs climbing along +x at `slope`, dealt over two meshes. */
  const frond = (slope: number, z = 0) => {
    const parts: number[][] = [[], []];
    for (let pair = 0; pair < 6; pair++)
      for (const side of [-1, 1]) {
        const [x, y] = [pair * 0.05 * Math.cos(slope), pair * 0.05 * Math.sin(slope)];
        const leaf = [
          [0, 0],
          [0.05, 0.03 * side],
          [0.08, 0.1 * side],
          [0.02, 0.06 * side],
        ];
        for (const [dx, dz] of leaf) parts[(pair + (side > 0 ? 1 : 0)) % 2].push(x + dx, y, z + dz);
      }
    return parts.map((positions) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      const index: number[] = [];
      for (let v = 0; v < positions.length / 3; v += 4) index.push(v, v + 1, v + 2, v, v + 2, v + 3);
      geometry.setIndex(index);
      shapeFernLeaflets(geometry);
      return new THREE.Mesh(geometry);
    });
  };

  it.each([
    [0, FROND_RAISE.garden],
    [-8, FROND_RAISE.behind],
  ])('turns the level leaflets at z %d toward their frond’s plane about their attachments, once', (z, share) => {
    const slope = 1;
    const meshes = frond(slope, z);
    const before = meshes.map(({ geometry }) => Array.from(geometry.attributes.position.array));
    expect(raiseFernFronds(meshes)).toBe(12);
    const turned = share * slope;
    const up = new THREE.Vector3(-Math.sin(turned), Math.cos(turned), 0);
    const point = new THREE.Vector3();
    const at = new THREE.Vector3();
    meshes.forEach(({ geometry }, m) => {
      const { position, normal } = geometry.attributes;
      for (let v = 0; v < position.count; v++) {
        point.fromBufferAttribute(position, v);
        if (v % 4 === 0) {
          at.copy(point);
          expect(point.x).toBeCloseTo(before[m][v * 3], 6);
        }
        // The vein lies in the turned plane through its attachment.
        if (v % 4 === 2) expect(point.sub(at).dot(up)).toBeCloseTo(0, 5);
        expect(point.fromBufferAttribute(normal, v).length()).toBeCloseTo(1, 5);
      }
    });
    expect(raiseFernFronds(meshes)).toBe(0);
  });

  it('leaves a level frond level', () => {
    const meshes = frond(0);
    const before = Array.from(meshes[0].geometry.attributes.position.array);
    raiseFernFronds(meshes);
    Array.from(meshes[0].geometry.attributes.position.array).forEach((v, i) => expect(v).toBeCloseTo(before[i], 6));
  });
});

describe('the fern pinna mask', () => {
  it('cuts lobes into the leaflet, within the diamond', () => {
    const size = 128;
    const { coverage } = fernPinna(size);
    const at = (x: number, y: number) => coverage[Math.floor(y * size) * size + Math.floor(x * size)];
    // The midrib runs from the attachment to near the tip.
    for (const y of [0.05, 0.3, 0.6, 0.9]) expect(at(0.5, y)).toBeGreaterThanOrEqual(0.5);
    // Halfway out along one side, lobes and gaps alternate.
    let turns = 0;
    for (let y = 1; y < size; y++) if (coverage[y * size + 80] >= 0.5 !== coverage[(y - 1) * size + 80] >= 0.5) turns++;
    expect(turns).toBeGreaterThanOrEqual(6);
    // Nothing beyond the diamond's widest points.
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        if (Math.abs((x + 0.5) / size - 0.5) > FERN_PINNA.half + 0.03) expect(coverage[y * size + x]).toBe(0);
  });

  it('keeps far leaflets above the cutoff, so they and their shadows do not vanish', () => {
    const texture = createFernTexture();
    expect(texture.mipmaps).toHaveLength(8);
    // About eight texels a leaflet: its middle.
    const { data, width } = texture.mipmaps[4] as { data: Uint8Array; width: number };
    expect(width).toBe(8);
    expect(data[(3 * 8 + 4) * 4 + 1] / 255).toBeGreaterThan(0.5);
  });
});
