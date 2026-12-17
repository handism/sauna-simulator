import * as THREE from 'three';
import { STEPPING_STONE_MESH } from './gardenGrounding';

/**
 * The potted plant in the terrace's corner, behind the loungers. The source has a closed boulder
 * there with thin grass tubes stuck in it (so also in Cycles): seen from the lounger it read as a
 * stone with loose sticks. Not in the source: a hewn stone bowl of the boulder's size in its place,
 * with moss and a cast-iron plant (aspidistra), whose broad arching leaves need no cards.
 */
export const COURTYARD_PLANT = {
  /** The bowl's middle on the paving (m): clear of the side wall's face at x 6.9. */
  center: [6.55, -3.84],
  radius: 0.31,
  height: 0.38,
  /** The moss's level at the rim. */
  soil: 0.345,
  leaves: 38,
  /** Linear: the source's evergreen green is bluer, and read as an agave against the warm plaster. */
  color: [0.052, 0.105, 0.03],
  /** No leaf reaches past these faces of the walls. */
  walls: { x: 6.87, z: -4.65 },
} as const;

/** Where the source's boulder and its grass stand (the grass may have been tucked behind it). */
const SOURCE = new THREE.Box3(new THREE.Vector3(6, -0.2, -4.6), new THREE.Vector3(7.1, 1.1, -3));
const STONE = 'V2 | mineral charcoal stone';
const GRASS = 'Evergreen foliage';

function random(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Takes the triangles wholly inside `box` (world space) out of the mesh's index; returns a vertex of theirs, or -1. */
function cutOut(mesh: THREE.Mesh, box: THREE.Box3): number {
  const index = mesh.geometry.index;
  const position = mesh.geometry.getAttribute('position');
  if (!index || !position) return -1;
  const point = new THREE.Vector3();
  const inside = Array.from({ length: position.count }, (_, i) =>
    box.containsPoint(point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)),
  );
  const kept: number[] = [];
  let vertex = -1;
  for (let i = 0; i < index.count; i += 3) {
    const corners = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    if (corners.every((corner) => inside[corner])) vertex = corners[0];
    else kept.push(...corners);
  }
  if (vertex >= 0) mesh.geometry.setIndex(kept);
  return vertex;
}

/** The bowl: a turned profile (outside, rim, down inside), roughly hewn. */
export function bowlGeometry() {
  const { radius, height, center } = COURTYARD_PLANT;
  // [share of the radius, height in m] from the foot to below the moss.
  const profile = [
    [0.62, -0.02],
    [0.7, 0.02],
    [0.88, 0.1],
    [0.98, 0.2],
    [1, 0.29],
    [0.97, height - 0.015],
    [0.93, height],
    [0.84, height],
    [0.8, height - 0.015],
    [0.77, height - 0.08],
  ].map(([r, y]) => new THREE.Vector2(r * radius, y));
  const geometry = new THREE.LatheGeometry(profile, 40);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i),
      y = position.getY(i),
      z = position.getZ(i);
    const angle = Math.atan2(z, x);
    const hewn =
      1 +
      0.018 * Math.sin(angle * 3 + 0.7 + y * 4) +
      0.012 * Math.sin(angle * 7 + y * 17) +
      0.008 * Math.sin(angle * 12);
    position.setXYZ(i, x * hewn, y + 0.004 * Math.sin(angle * 4 + 1.1), z * hewn);
  }
  geometry.computeVertexNormals();
  // The lathe's first and last columns are the same points: one normal, no seam.
  const normal = geometry.getAttribute('normal');
  const rows = profile.length;
  const a = new THREE.Vector3(),
    b = new THREE.Vector3();
  for (let i = 0; i < rows; i++) {
    const last = position.count - rows + i;
    a.fromBufferAttribute(normal, i).add(b.fromBufferAttribute(normal, last)).normalize();
    normal.setXYZ(i, a.x, a.y, a.z);
    normal.setXYZ(last, a.x, a.y, a.z);
  }
  return geometry.translate(center[0], 0, center[1]);
}

/** A leaf's half width (m) along it (0 at the soil, 1 at the tip): a stalk, then a lance-shaped blade. */
function halfWidth(t: number, width: number) {
  const stalk = 0.0055;
  const blade = (t - 0.34) / 0.66;
  if (blade <= 0) return stalk;
  return Math.max(stalk * (1 - blade), width * Math.pow(Math.sin(Math.PI * Math.pow(blade, 0.8)), 0.8));
}

/** The moss mound and the leaves, in world space. */
export function plantGeometry() {
  const { center, radius, soil, leaves, walls } = COURTYARD_PLANT;
  const next = random(29);
  const positions: number[] = [];
  const indices: number[] = [];

  const RINGS = 4,
    SECTORS = 20;
  const moss = (r: number, angle: number) => [
    center[0] + Math.cos(angle) * r * radius * 0.83,
    soil + 0.03 * (1 - r * r) + 0.006 * Math.sin(angle * 3 + r * 9) * r,
    center[1] + Math.sin(angle) * r * radius * 0.83,
  ];
  positions.push(...moss(0, 0));
  for (let ring = 1; ring <= RINGS; ring++)
    for (let s = 0; s < SECTORS; s++) positions.push(...moss(ring / RINGS, (s / SECTORS) * Math.PI * 2));
  for (let s = 0; s < SECTORS; s++) {
    const t = (s + 1) % SECTORS;
    indices.push(0, 1 + t, 1 + s);
    for (let ring = 0; ring < RINGS - 1; ring++) {
      const a = 1 + ring * SECTORS;
      indices.push(a + s, a + t, a + SECTORS + s, a + t, a + SECTORS + t, a + SECTORS + s);
    }
  }

  const STEPS = 14;
  const side = new THREE.Vector3(),
    up = new THREE.Vector3(),
    along = new THREE.Vector3(),
    point = new THREE.Vector3();
  for (let leaf = 0; leaf < leaves; leaf++) {
    const share = (leaf + 0.5) / leaves;
    // Golden-angle spread; the outer leaves are older: longer, and arch farther over.
    const azimuth = leaf * 2.39996 + (next() - 0.5) * 0.5;
    const root = Math.sqrt(share) * 0.12;
    const length = 0.64 + 0.26 * next() + 0.1 * share;
    const width = 0.037 + 0.013 * next();
    const twist = (next() - 0.5) * 1.4;
    const rise = 1.5 - 0.35 * share - 0.12 * next();
    let bend = 0.75 + 1.2 * share + 0.7 * next();
    let turn = 0;
    const spine: THREE.Vector3[] = [];
    const pitches: number[] = [];
    // Toward a wall, the leaf turns along it and stands straighter until it clears it.
    for (let attempt = 0; attempt < 24; attempt++) {
      spine.length = pitches.length = 0;
      const heading = azimuth + turn;
      point.set(center[0] + Math.cos(azimuth) * root, soil, center[1] + Math.sin(azimuth) * root);
      for (let step = 0; step <= STEPS; step++) {
        const t = step / STEPS;
        // Stiff in the stalk, arching over through the blade.
        const pitch = rise - bend * Math.pow(t, 1.8);
        spine.push(point.clone());
        pitches.push(pitch);
        const advance = length / STEPS;
        point.x += Math.cos(heading) * Math.cos(pitch) * advance;
        point.z += Math.sin(heading) * Math.cos(pitch) * advance;
        point.y += Math.sin(pitch) * advance;
      }
      if (spine.every((p) => p.x < walls.x - width && p.z > walls.z + width)) break;
      bend *= 0.93;
      turn += Math.sin(azimuth) >= 0 ? 0.09 : -0.09;
    }
    const heading = azimuth + turn;
    const first = positions.length / 3;
    spine.forEach((p, step) => {
      const t = step / STEPS;
      const pitch = pitches[step];
      along.set(Math.cos(heading) * Math.cos(pitch), Math.sin(pitch), Math.sin(heading) * Math.cos(pitch));
      side.set(-Math.sin(heading), 0, Math.cos(heading)).applyAxisAngle(along, twist * t);
      up.crossVectors(side, along).normalize();
      if (up.y < 0) up.negate();
      const half = halfWidth(t, width);
      // Across: a shallow trough with the midrib at its bottom and slightly wavy margins.
      for (const across of [-1, -0.55, 0, 0.55, 1]) {
        const lift =
          half * (0.34 * Math.pow(Math.abs(across), 1.3) + 0.1 * across * Math.sin(t * 17 + leaf * 2.1 + across));
        positions.push(
          p.x + side.x * across * half + up.x * lift,
          p.y + side.y * across * half + up.y * lift,
          p.z + side.z * across * half + up.z * lift,
        );
      }
      if (step === 0) return;
      for (let k = 0; k < 4; k++) {
        const a = first + (step - 1) * 5 + k;
        // Counterclockwise from above.
        indices.push(a, a + 1, a + 5, a + 1, a + 6, a + 5);
      }
    });
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((positions.length / 3) * 2), 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Replaces the corner's boulder and grass (COURTYARD_PLANT). Call after addGardenDetails, which lays
 * the boulder's contact shade, and before prepareModel, which extends the cloned materials like
 * their sources. Returns the triangles added (0 when the model has no such boulder).
 */
export function addCourtyardPlant(root: THREE.Object3D): number {
  if (root.getObjectByName('Courtyard plant bowl')) return 0;
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && object.material instanceof THREE.MeshStandardMaterial) meshes.push(object);
  });
  const toRoot = root.matrixWorld.clone().invert();
  const add = (name: string, geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial) => {
    const mesh = new THREE.Mesh(geometry.applyMatrix4(toRoot), material);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    root.add(mesh);
    return geometry.index!.count / 3;
  };
  // The stepping stones' material, not the boulder's: part of that one is under the water, so a copy
  // above it would have a program of its own, which no stage's first view draws (the split warmup
  // would leave it to the first look behind the loungers). The stepping stones are in those views.
  const stones = meshes.find((mesh) => mesh.name === STEPPING_STONE_MESH);
  const grass = meshes.filter((mesh) => mesh.material.name === GRASS);
  if (!stones || !grass.length) return 0;
  let found = false;
  for (const mesh of meshes) if (mesh.material.name === STONE && cutOut(mesh, SOURCE) >= 0) found = true;
  if (!found) return 0;
  for (const mesh of grass) cutOut(mesh, SOURCE);

  const stone = bowlGeometry();
  // Whatever else the stone's material reads (its per-object random) is one stepping stone's.
  const sample = stones.geometry.index!.getX(0);
  for (const [name, attribute] of Object.entries(stones.geometry.attributes)) {
    if (stone.getAttribute(name)) continue;
    const { count } = stone.getAttribute('position');
    const copy = new THREE.Float32BufferAttribute(count * attribute.itemSize, attribute.itemSize);
    for (let i = 0; i < count; i++)
      for (let c = 0; c < attribute.itemSize; c++) copy.setComponent(i, c, attribute.getComponent(sample, c));
    stone.setAttribute(name, copy);
  }
  const leaf = grass[0].material.clone();
  leaf.color.setRGB(...COURTYARD_PLANT.color);
  return (
    add('Courtyard plant bowl', stone, stones.material.clone()) + add('Courtyard plant leaves', plantGeometry(), leaf)
  );
}
