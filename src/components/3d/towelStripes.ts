import * as THREE from 'three';

/**
 * Not in the source: woven bands across both ends of the loungers' towels. Even toned down to
 * oatmeal with a pile and creases (surfaceDetails.ts's TOWEL), each towel read as a plain cream
 * sheet, the largest featureless thing in the foreground of the totonou view. Each band is
 * `[from, to]` in meters from the towel's nearer end; `color` multiplies the towel's color.
 */
export const TOWEL_STRIPES = {
  material: 'V7 | oatmeal woven towel',
  bands: [
    [0.07, 0.082],
    [0.096, 0.146],
    [0.16, 0.172],
  ],
  color: [0.22, 0.29, 0.44],
} as const;

/**
 * Not in the source: a fine piped border on the loungers' linen pillows. The pillows take the
 * towels' tint and creases but stayed plain, so the head end of each lounger read as a bare
 * cushion. One thin band at each end (distance from the nearer end, as for the towels) in a
 * slightly darker oatmeal, not the towels' blue-grey: a border, not stripes. The pillows are
 * about 0.55 m long, so the band stays well inside their half length.
 */
export const PILLOW_STRIPES = {
  material: 'V6 | fine soft linen',
  bands: [[0.015, 0.045]],
  color: [0.82, 0.78, 0.7],
} as const;

/** Vertices closer than this (m) are one point when finding the separate towels. */
const WELD = 0.001;

/**
 * Writes `suiTowelEnd`, each vertex's distance (m) along its towel's long axis from the nearer end,
 * into the merged towel geometry: the towels lie at their own angles in it, so a fixed axis does not
 * fit. A towel is a connected piece (welded by position); its long axis is the long side of the
 * smallest rectangle around it on the ground plane. Over the draped ends the distance runs a little
 * short of the cloth's.
 * Returns the towels found, or 0 when the geometry has no index or already has the attribute.
 */
export function markTowelEnds(geometry: THREE.BufferGeometry): number {
  const index = geometry.index;
  const position = geometry.getAttribute('position');
  if (!index || !position || geometry.getAttribute('suiTowelEnd')) return 0;
  const count = position.count;
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const join = (a: number, b: number) => {
    const ra = find(a),
      rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const welded = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].map((v) => Math.round(v / WELD)).join();
    const other = welded.get(key);
    if (other === undefined) welded.set(key, i);
    else join(i, other);
  }
  for (let i = 0; i < index.count; i += 3) {
    join(index.getX(i), index.getX(i + 1));
    join(index.getX(i), index.getX(i + 2));
  }
  const pieces = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const root = find(i);
    if (!pieces.has(root)) pieces.set(root, []);
    pieces.get(root)!.push(i);
  }
  const ends = new Float32Array(count);
  for (const vertices of pieces.values()) {
    // The long side of the smallest rectangle around the towel seen from above (half-degree steps):
    // the principal axis of the vertices followed the dense folds across one towel.
    let best = Infinity,
      ax = 1,
      az = 0;
    for (let step = 0; step < 180; step++) {
      const c = Math.cos((step * Math.PI) / 360),
        s = Math.sin((step * Math.PI) / 360);
      let u0 = Infinity,
        u1 = -Infinity,
        w0 = Infinity,
        w1 = -Infinity;
      for (const v of vertices) {
        const x = position.getX(v),
          z = position.getZ(v);
        const u = x * c + z * s,
          w = z * c - x * s;
        u0 = Math.min(u0, u);
        u1 = Math.max(u1, u);
        w0 = Math.min(w0, w);
        w1 = Math.max(w1, w);
      }
      const area = (u1 - u0) * (w1 - w0);
      if (area < best) {
        best = area;
        [ax, az] = u1 - u0 >= w1 - w0 ? [c, s] : [-s, c];
      }
    }
    const along = vertices.map((v) => position.getX(v) * ax + position.getZ(v) * az);
    const low = Math.min(...along),
      high = Math.max(...along);
    vertices.forEach((v, i) => (ends[v] = Math.min(along[i] - low, high - along[i])));
  }
  geometry.setAttribute('suiTowelEnd', new THREE.BufferAttribute(ends, 1));
  return pieces.size;
}

/** How far (m) `repairTowels` lowers the underside, and the angle (rad) past which faces keep apart normals. */
export const TOWEL_REPAIR = { lower: 0.001, crease: 0.9 } as const;

/**
 * The source's towels are closed shells at most a few millimeters thick, decimated with one vertex,
 * and so one smooth normal, shared by the top, the hem and the underside. The underside came up to
 * 0.5mm through the top, and the normals by the hem leaned over to the side: black specks and dark
 * smudges along the edges. Lowers the vertices only undersides use (the slats are 3mm or more below
 * the top), then splits the normals where the faces turn by more than the crease angle.
 * Expects the towels upright (their meshes only turn about y). Returns the vertices lowered.
 */
export function repairTowels(geometry: THREE.BufferGeometry): number {
  const index = geometry.index;
  const position = geometry.getAttribute('position');
  if (!index || !position) return 0;
  const corner = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const faceNormals = () =>
    Array.from({ length: index.count / 3 }, (_, face) => {
      corner.forEach((point, k) => point.fromBufferAttribute(position, index.getX(face * 3 + k)));
      // Not normalized: its length weighs the face by its area.
      return corner[1].clone().sub(corner[0]).cross(corner[2].clone().sub(corner[0]));
    });
  const faces: number[][] = Array.from({ length: position.count }, () => []);
  for (let i = 0; i < index.count; i++) faces[index.getX(i)].push(Math.floor(i / 3));
  const before = faceNormals();
  let lowered = 0;
  faces.forEach((around, v) => {
    if (!around.length || around.some((face) => before[face].y >= 0)) return;
    position.setY(v, position.getY(v) - TOWEL_REPAIR.lower);
    lowered++;
  });

  const areas = faceNormals();
  const units = areas.map((normal) => normal.clone().normalize());
  const limit = Math.cos(TOWEL_REPAIR.crease);
  const source: number[] = [],
    normals: number[] = [],
    corners: number[] = [];
  const split = new Map<string, number>();
  for (let i = 0; i < index.count; i++) {
    const v = index.getX(i),
      own = units[Math.floor(i / 3)];
    const normal = new THREE.Vector3();
    for (const face of faces[v]) if (units[face].dot(own) >= limit) normal.add(areas[face]);
    normal.normalize();
    const key = [v, ...normal.toArray().map((value) => Math.round(value * 1e4))].join();
    let vertex = split.get(key);
    if (vertex === undefined) {
      split.set(key, (vertex = source.length));
      source.push(v);
      normals.push(...normal.toArray());
    }
    corners.push(vertex);
  }
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (name === 'normal') continue;
    const copy = new THREE.Float32BufferAttribute(source.length * attribute.itemSize, attribute.itemSize);
    source.forEach((v, i) => {
      for (let c = 0; c < attribute.itemSize; c++) copy.setComponent(i, c, attribute.getComponent(v, c));
    });
    geometry.setAttribute(name, copy);
  }
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(corners);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return lowered;
}

/** The bands' coverage of the pixel's footprint along the cloth (box-filtered: no shimmer). */
function stripesGLSL(
  define: string,
  stripes: { bands: readonly (readonly [number, number])[]; color: readonly [number, number, number] },
) {
  return /* glsl */ `
#ifdef ${define}
  {
    float suiEnd = vSuiTowelEnd;
    float suiEndWidth = max(fwidth(suiEnd), 1e-4);
    float suiBands = 0.0;
${stripes.bands
  .map(
    ([from, to]) =>
      `    suiBands += clamp((min(${to.toFixed(3)}, suiEnd + 0.5 * suiEndWidth) - max(${from.toFixed(3)}, suiEnd - 0.5 * suiEndWidth)) / suiEndWidth, 0.0, 1.0);`,
  )
  .join('\n')}
    diffuseColor.rgb *= mix(vec3(1.0), vec3(${stripes.color.map((v) => v.toFixed(2)).join(', ')}), min(suiBands, 1.0));
  }
#endif
`;
}

export const TOWEL_STRIPES_GLSL = stripesGLSL('SUI_TOWEL_STRIPES', TOWEL_STRIPES);
export const PILLOW_STRIPES_GLSL = stripesGLSL('SUI_PILLOW_STRIPES', PILLOW_STRIPES);
