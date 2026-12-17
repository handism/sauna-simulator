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

/** The bands' coverage of the pixel's footprint along the towel (box-filtered: no shimmer). */
export const TOWEL_STRIPES_GLSL = /* glsl */ `
#ifdef SUI_TOWEL_STRIPES
  {
    float suiEnd = vSuiTowelEnd;
    float suiEndWidth = max(fwidth(suiEnd), 1e-4);
    float suiBands = 0.0;
${TOWEL_STRIPES.bands
  .map(
    ([from, to]) =>
      `    suiBands += clamp((min(${to.toFixed(3)}, suiEnd + 0.5 * suiEndWidth) - max(${from.toFixed(3)}, suiEnd - 0.5 * suiEndWidth)) / suiEndWidth, 0.0, 1.0);`,
  )
  .join('\n')}
    diffuseColor.rgb *= mix(vec3(1.0), vec3(${TOWEL_STRIPES.color.map((v) => v.toFixed(2)).join(', ')}), min(suiBands, 1.0));
  }
#endif
`;
