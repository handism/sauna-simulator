import * as THREE from 'three';
import { GRASS_SWAY } from './breeze';

// The meadow around the deck was the moss terrain's smooth surface alone: color patches but no
// height, so a few meters out it read as a painted slope. Short bent blades in small tufts stand
// on it near the deck, thinning with distance, in one static mesh (no draw per tuft, no per-frame
// work, no shadow cast). Placing tens of thousands of tufts by raycasting the terrain took too long,
// so the terrain's triangles are drawn once into a height grid, and every other solid surface near
// the ground (deck, stones, pavers, the stream, the garden accents) into a mask of cells to keep clear.

/** Grid spacing (m) and half side of the gridded square around the origin (m). */
export const MEADOW_CELL = 0.25;
export const MEADOW_EXTENT = 16;
/** The terrain material that takes blades: the rolling moss meadow, not the forest floor or gravel. */
export const MEADOW_MATERIAL = 'V9 | layered living moss';
/** The moss garden behind the courtyard wall's window, which takes them too. */
export const WINDOW_MOSS = 'V7 | shaded moss garden';
/** Tufts per square meter near the deck, and the distances (m) over which they thin out to none. */
const DENSITY = 36;
/** Tufts per square meter added on the lawn beside the loungers (`loungeLawn`). */
const LAWN_DENSITY = 55;
const THIN_FROM = 7;
const THIN_TO = 16;
/** Surfaces this far above the ground (m) keep the blades out; higher ones (roofs, crowns) do not. */
const CLEARANCE = 0.45;

interface GridShape {
  size: number;
  /** Half side of the gridded square around the origin (m). */
  extent: number;
  /** Grid spacing (m). */
  cellSize: number;
}

export interface MeadowGrid extends GridShape {
  /** Ground height per cell (NaN where no terrain), rows along +z. */
  height: Float32Array;
  /** 1 where the top terrain is the meadow and nothing stands on it. */
  open: Uint8Array;
}

type Triangle = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => void;

function eachTriangle(mesh: THREE.Mesh, visit: Triangle) {
  const position = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  const count = index ? index.count : position.count;
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  for (let i = 0; i + 2 < count; i += 3) {
    const at = (k: number) => (index ? index.getX(k) : k);
    a.fromBufferAttribute(position, at(i)).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(position, at(i + 1)).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(position, at(i + 2)).applyMatrix4(mesh.matrixWorld);
    visit(a, b, c);
  }
}

/** Calls `cell(i, j, y)` for each cell center inside the triangle's ground footprint, with its height there. */
function rasterize(
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  { size, extent, cellSize }: GridShape,
  cell: (i: number, j: number, y: number) => void,
) {
  const area = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
  if (Math.abs(area) < 1e-9) return;
  const toCell = (v: number) => (v + extent) / cellSize - 0.5;
  const i0 = Math.max(0, Math.ceil(toCell(Math.min(a.x, b.x, c.x))));
  const i1 = Math.min(size - 1, Math.floor(toCell(Math.max(a.x, b.x, c.x))));
  const j0 = Math.max(0, Math.ceil(toCell(Math.min(a.z, b.z, c.z))));
  const j1 = Math.min(size - 1, Math.floor(toCell(Math.max(a.z, b.z, c.z))));
  for (let j = j0; j <= j1; j++) {
    const z = (j + 0.5) * cellSize - extent;
    for (let i = i0; i <= i1; i++) {
      const x = (i + 0.5) * cellSize - extent;
      const u = ((b.x - x) * (c.z - z) - (c.x - x) * (b.z - z)) / area;
      const v = ((c.x - x) * (a.z - z) - (a.x - x) * (c.z - z)) / area;
      const w = 1 - u - v;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
      cell(i, j, u * a.y + v * b.y + w * c.y);
    }
  }
}

/**
 * The ground's height and the open meadow cells around the origin. `terrain` are the ground meshes;
 * `solids` everything else that may stand on the ground (filtered here to visible meshes).
 */
export function meadowGrid(
  terrain: THREE.Mesh[],
  solids: THREE.Mesh[],
  extent = MEADOW_EXTENT,
  cellSize = MEADOW_CELL,
): MeadowGrid {
  const size = Math.round((2 * extent) / cellSize);
  const shape = { size, extent, cellSize };
  const height = new Float32Array(size * size).fill(NaN);
  const meadow = new Uint8Array(size * size);
  for (const mesh of terrain) {
    const isMeadow = !Array.isArray(mesh.material) && [MEADOW_MATERIAL, WINDOW_MOSS].includes(mesh.material.name);
    eachTriangle(mesh, (a, b, c) =>
      rasterize(a, b, c, shape, (i, j, y) => {
        const k = j * size + i;
        if (!(y <= height[k])) {
          height[k] = y;
          meadow[k] = isMeadow ? 1 : 0;
        }
      }),
    );
  }
  const blocked = new Uint8Array(size * size);
  for (const mesh of solids) {
    if (!mesh.visible) continue;
    eachTriangle(mesh, (a, b, c) =>
      rasterize(a, b, c, shape, (i, j, y) => {
        const k = j * size + i;
        const above = y - height[k];
        if (above > -0.1 && above < CLEARANCE) blocked[k] = 1;
      }),
    );
  }
  // One cell of margin, so tufts do not lean into a stone's side or poke out under a plank's edge.
  const open = new Uint8Array(size * size);
  for (let j = 1; j < size - 1; j++)
    for (let i = 1; i < size - 1; i++) {
      const k = j * size + i;
      if (!meadow[k] || Number.isNaN(height[k])) continue;
      let clear = true;
      for (let dj = -1; dj <= 1 && clear; dj++)
        for (let di = -1; di <= 1; di++) if (blocked[k + dj * size + di]) clear = false;
      if (clear) open[k] = 1;
    }
  return { size, extent, cellSize, height, open };
}

/**
 * The ground's height at (x, z), between the four nearest cell centers; `fallback` where one of them
 * has no terrain. With the cell's own height for the whole tuft, a slope buried its uphill blades
 * and left the downhill ones hanging.
 */
export function groundHeight({ size, extent, cellSize, height }: MeadowGrid, x: number, z: number, fallback: number) {
  const u = (x + extent) / cellSize - 0.5;
  const v = (z + extent) / cellSize - 0.5;
  const i = Math.floor(u);
  const j = Math.floor(v);
  if (i < 0 || j < 0 || i + 1 >= size || j + 1 >= size) return fallback;
  const [s, t] = [u - i, v - j];
  const k = j * size + i;
  const y =
    (height[k] * (1 - s) + height[k + 1] * s) * (1 - t) + (height[k + size] * (1 - s) + height[k + size + 1] * s) * t;
  return Number.isNaN(y) ? fallback : y;
}

/** Upper bound of tufts per square meter at distance `d` (m), before local patch thinning. */
export function meadowDensity(d: number) {
  const t = Math.min(1, Math.max(0, (d - THIN_FROM) / (THIN_TO - THIN_FROM)));
  return DENSITY * (1 - t) * (1 - t);
}

/**
 * The lawn beside the loungers, seen from the rest area at 3–8 m: its middle [x, z], and the
 * distances (m) from it over which the denser blades give way to the rest. Counted from the origin
 * alone, the lawn nearest to the seat was already thinning out.
 */
const LOUNGE_LAWN = [8.5, 1.5] as const;
const LOUNGE_FADE: [number, number] = [4, 8];

/** 1 on the lawn beside the loungers, 0 away from it. */
export function loungeLawn(x: number, z: number) {
  return 1 - smooth(...LOUNGE_FADE, Math.hypot(x - LOUNGE_LAWN[0], z - LOUNGE_LAWN[1]));
}

interface Blade {
  x: number;
  z: number;
  /** Ground height at the root (m). */
  y: number;
  height: number;
  lean: number;
  bend: number;
  width: number;
  tint: number;
  dry: boolean;
  /**
   * One triangle from the root to the tip, for blades whose curve does not show, shaded from a
   * darker root to a lighter tip, to stand out from the ground.
   */
  single: boolean;
}

/**
 * Collects blades into one non-indexed geometry with position, normal, color and reach in the breeze
 * (breeze.ts `suiSway`: none at the root, by the square of the way up). Three triangles
 * each: two tapered sections and a tip; or one (`Blade.single`). Normals lean mostly up (with `SUI_CROWN_NORMAL`, not turned
 * to the viewer), so a blade seen from behind is lit as the ground it grows from instead of going dark.
 */
function bladeWriter() {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const sway: number[] = [];
  const face = new THREE.Vector3();
  const across = new THREE.Vector3();
  const along = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const levels = [0, 0, 0.55, 0.55, 1];
  let blades = 0;
  return {
    add({ x, z, y, height, lean, bend, width, tint, dry, single }: Blade) {
      const order = single ? [0, 1, 4] : [0, 1, 3, 0, 3, 2, 2, 3, 4];
      along.set(Math.cos(lean), 0, Math.sin(lean));
      across.set(-along.z, 0, along.x);
      const point = (s: number, side: number) => {
        const half = width * (1 - s * 0.85);
        return [
          x + along.x * bend * s * s + across.x * half * side,
          y - 0.02 + height * (s - 0.25 * s * s * s),
          z + along.z * bend * s * s + across.z * half * side,
        ];
      };
      const corners = [point(0, -1), point(0, 1), point(0.55, -1), point(0.55, 1), point(1, 0)];
      // The blade's own facing (toward its lean), mostly overruled by up.
      face.copy(along).multiplyScalar(-0.3).add(up).normalize();
      const shade = (s: number) => {
        // Darker at the root, where the neighboring blades shade it; dry blades are straw, green
        // ones a little bluer than the material so the tufts do not read olive against the meadow.
        // The far tufts' (and the lawn's) roots are darker and their tips lighter: near the ground's own brightness
        // all along, a slope three quarters covered with them still read as bare.
        const light = tint * (single ? 0.4 + 0.78 * s : 0.48 + 0.38 * s);
        return dry ? [light * 1.12, light * 1.05, light * 0.78] : [light * 0.92, light, light * 0.82];
      };
      for (const v of order) {
        positions.push(...corners[v]);
        normals.push(face.x, face.y, face.z);
        colors.push(...shade(levels[v]));
        const reach = height * levels[v] ** 2;
        sway.push(GRASS_SWAY.reach * reach, GRASS_SWAY.flutter * reach);
      }
      blades++;
    },
    vertices: () => positions.length / 3,
    finish() {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geometry.setAttribute('suiSway', new THREE.Float32BufferAttribute(sway, 2));
      geometry.computeBoundingSphere();
      return { geometry, blades };
    },
  };
}

/**
 * Short blades in small tufts near the deck, thinning out by `THIN_TO`, and after them (from vertex
 * `lawnFrom`) those that thicken the lawn beside the loungers: wider tufts of single
 * triangles (three each cost the rest area's view 7% of its frame).
 */
export function meadowBlades(grid: MeadowGrid, random: () => number) {
  const writer = bladeWriter();
  const cellArea = grid.cellSize * grid.cellSize;
  const sow = (lawn: boolean) => {
    for (let j = 0; j < grid.size; j++)
      for (let i = 0; i < grid.size; i++) {
        const k = j * grid.size + i;
        if (!grid.open[k]) continue;
        const cx = (i + 0.5) * grid.cellSize - grid.extent;
        const cz = (j + 0.5) * grid.cellSize - grid.extent;
        const distance = Math.hypot(cx, cz);
        const patch = 0.72 + 0.28 * Math.sin(cx * 1.7 + Math.sin(cz * 0.9)) * Math.sin(cz * 1.3);
        const density = lawn ? LAWN_DENSITY * loungeLawn(cx, cz) : meadowDensity(distance);
        if (lawn && !density) continue;
        const expected = density * cellArea * patch;
        let tufts = Math.floor(expected);
        if (random() < expected - tufts) tufts++;
        const lod = lawn ? 0 : Math.min(1, Math.max(0, (distance - THIN_FROM) / (THIN_TO - THIN_FROM)));
        const minBlades = Math.round(4 - 2 * lod);
        const bladeSpan = Math.round(5 - 2 * lod);
        const widthScale = 1 + 0.35 * lod;
        for (let t = 0; t < tufts; t++) {
          const tx = cx + (random() - 0.5) * grid.cellSize;
          const tz = cz + (random() - 0.5) * grid.cellSize;
          const tuftHeight = 0.08 + random() * 0.13;
          const tuftTint = 0.7 + random() * 0.22;
          const dry = random() < 0.07;
          const count = minBlades + Math.floor(random() * bladeSpan);
          for (let n = 0; n < count; n++) {
            const a = random() * Math.PI * 2;
            const r = Math.sqrt(random()) * (lawn ? 0.11 : 0.06);
            const height = tuftHeight * (0.6 + random() * 0.55);
            const lean = random() * Math.PI * 2;
            const bend = height * (0.15 + random() * 0.45);
            const width = (0.005 + random() * 0.006) * widthScale;
            const tint = tuftTint * (lawn ? 0.78 + random() * 0.4 : 0.9 + random() * 0.18);
            const x = tx + Math.cos(a) * r;
            const z = tz + Math.sin(a) * r;
            const y = groundHeight(grid, x, z, grid.height[k]);
            writer.add({ x, z, y, height, lean, bend, width, tint, dry, single: lawn });
          }
        }
      }
  };
  sow(false);
  const lawnFrom = writer.vertices();
  sow(true);
  return { ...writer.finish(), lawnFrom };
}

/** Half side (m) and spacing (m) of the coarser grid for the wild tufts out in the meadow. */
export const TUFT_EXTENT = 40;
export const TUFT_CELL = 0.5;
/** Wild tufts per square meter inside a patch, and where (m) they fade in past the short blades and out. */
const TUFT_DENSITY = 8.5;
const TUFT_IN: [number, number] = [7, 11];
const TUFT_OUT: [number, number] = [33, 40];
/** Screen-space floor on blade width: radians per blade, so far blades stay about a pixel or more wide. */
const TUFT_ANGULAR_WIDTH = 0.0016;

const smooth = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/**
 * Share of the wild tufts' density at (x, z): patches several meters across where taller grass
 * stands together, with over half of that between them. A sparser scatter (4%, then 30% of a lower
 * density) left the slopes between the patches a smooth mown lawn.
 */
export function tuftPatch(x: number, z: number) {
  const wave =
    0.5 + 0.5 * Math.sin(x * 0.33 + 1.9 * Math.sin(z * 0.21)) * Math.sin(z * 0.29 + 1.3 * Math.sin(x * 0.17));
  return 0.6 + 0.4 * smooth(0.5, 0.78, wave);
}

/** Wild tufts per square meter at (x, z), `d` (m) from the origin. */
export function tuftDensity(x: number, z: number, d = Math.hypot(x, z)) {
  return TUFT_DENSITY * tuftPatch(x, z) * smooth(...TUFT_IN, d) * (1 - smooth(...TUFT_OUT, d));
}

/**
 * Taller, looser tufts of wild grass beyond the short blades. The source meadow was one smooth
 * green from the blades' end to the woodland, a mown lawn at mid distance; patches of taller
 * grass break it up with standing height. Low (about 10-30 cm), wide (20 cm) and mostly green
 * clumps, fading in where the short blades thin out: taller, narrower ones with a fifth of them
 * straw stood apart as pale sticks on the smooth slope. Blades widen with distance so they stay
 * about a pixel wide instead of shimmering as subpixel slivers. One triangle a blade: with three,
 * the same count allowed a third of the blades, which stood as lone tufts on a painted slope.
 */
export function meadowTufts(grid: MeadowGrid, random: () => number) {
  const writer = bladeWriter();
  const cellArea = grid.cellSize * grid.cellSize;
  for (let j = 0; j < grid.size; j++)
    for (let i = 0; i < grid.size; i++) {
      const k = j * grid.size + i;
      if (!grid.open[k]) continue;
      const cx = (i + 0.5) * grid.cellSize - grid.extent;
      const cz = (j + 0.5) * grid.cellSize - grid.extent;
      const distance = Math.hypot(cx, cz);
      const expected = tuftDensity(cx, cz, distance) * cellArea;
      if (expected <= 0) continue;
      let tufts = Math.floor(expected);
      if (random() < expected - tufts) tufts++;
      for (let t = 0; t < tufts; t++) {
        const tx = cx + (random() - 0.5) * grid.cellSize;
        const tz = cz + (random() - 0.5) * grid.cellSize;
        const tuftHeight = 0.14 + random() * 0.22;
        const tuftTint = 0.56 + random() * 0.24;
        const dryTuft = random() < 0.07;
        const minWidth = distance * TUFT_ANGULAR_WIDTH;
        const count = 6 + Math.floor(random() * 4);
        for (let n = 0; n < count; n++) {
          const a = random() * Math.PI * 2;
          const r = Math.sqrt(random()) * 0.2;
          const height = tuftHeight * (0.55 + random() * 0.6);
          const lean = random() * Math.PI * 2;
          const bend = height * (0.25 + random() * 0.5);
          const width = Math.max(0.006 + random() * 0.006, minWidth * (0.8 + random() * 0.45));
          const tint = tuftTint * (0.72 + random() * 0.5);
          const dry = dryTuft || random() < 0.04;
          const x = tx + Math.cos(a) * r;
          const z = tz + Math.sin(a) * r;
          const y = groundHeight(grid, x, z, grid.height[k]);
          writer.add({ x, z, y, height, lean, bend, width, tint, dry, single: true });
        }
      }
    }
  return writer.finish();
}
