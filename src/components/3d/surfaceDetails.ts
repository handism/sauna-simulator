import * as THREE from 'three';
import { INTERIOR_BOX, WATER_BOX } from './interiorLights';
import { PILLOW_STRIPES_GLSL, TOWEL_STRIPES_GLSL } from './towelStripes';

export type SurfaceDetail = 'deck' | 'stone' | 'ground' | 'plaster' | 'linen' | 'towel' | 'heater' | 'bark' | 'gravel';

// Keep indoor timber, pool tiles, glass and the submerged stone/light materials out.
export function surfaceDetailOf(name: string): SurfaceDetail | null {
  if (/^V2 \| outdoor ash \/ grain & wear$|^V7 \| locally damp ash(?:\.\d+)?$/.test(name)) return 'deck';
  if (['V2 | mineral charcoal stone', 'V2 | pale mineral paving', 'Garden mineral charcoal stone'].includes(name))
    return 'stone';
  // The rolling moss terrain, the forest floor around it and the moss garden behind the courtyard
  // wall's window (in its flat color it was a bare green sheet, summer green in autumn too).
  if (['V9 | layered living moss', 'V3 | moss and woodland earth', 'V7 | shaded moss garden'].includes(name))
    return 'ground';
  // Materials whose source FBM noise ramps were flattened to their mean color at export (`procedural_flat_color`).
  if (name === 'Warm limestone plaster') return 'plaster';
  if (name === 'Unbleached linen') return 'linen';
  // The loungers' towels and pillows (image ramps, not flattened noise).
  if (name === 'V7 | oatmeal woven towel' || name === 'V6 | fine soft linen') return 'towel';
  if (name === 'Loyly | split olivine') return 'heater';
  if (name === 'Tree bark') return 'bark';
  if (name === 'Fine garden gravel') return 'gravel';
  return null;
}

const COMMON = '#include <common>';
const PROJECT = '#include <project_vertex>';
const ROUGHNESS = '#include <roughnessmap_fragment>';
const NORMAL = '#include <normal_fragment_maps>';
const PARS = /* glsl */ `
varying vec3 vSuiSurfacePosition;
varying float vSuiSurfaceUp;
#if defined(SUI_TOWEL_STRIPES) || defined(SUI_PILLOW_STRIPES)
varying float vSuiTowelEnd;
#endif
float suiSurfaceHash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float suiSurfaceNoise(vec3 p) {
  vec3 cell = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(suiSurfaceHash(cell), suiSurfaceHash(cell + vec3(1,0,0)), f.x),
        mix(suiSurfaceHash(cell + vec3(0,1,0)), suiSurfaceHash(cell + vec3(1,1,0)), f.x), f.y),
    mix(mix(suiSurfaceHash(cell + vec3(0,0,1)), suiSurfaceHash(cell + vec3(1,0,1)), f.x),
        mix(suiSurfaceHash(cell + vec3(0,1,1)), suiSurfaceHash(cell + vec3(1,1,1)), f.x), f.y), f.z);
}
// Average subpixel texture towards its mean, including in low-resolution reflections.
float suiSurfaceFilteredNoise(vec3 p) {
  float footprint = max(length(dFdx(p)), length(dFdy(p)));
  return mix(suiSurfaceNoise(p), 0.5, smoothstep(0.35, 1.2, footprint));
}
// Spots where the noise passes a threshold, fading to their mean coverage once subpixel.
float suiSurfaceMask(vec3 p, float from, float to, float coverage) {
  float footprint = max(length(dFdx(p)), length(dFdy(p)));
  return mix(smoothstep(from, to, suiSurfaceNoise(p)), coverage, smoothstep(0.35, 1.2, footprint));
}
`;
// The sauna room's floor (SUI_ROOM_FLOOR, roomIrradiance.ts) is one exported slab with constant
// texture coordinates, so neither boards nor seams showed. Lay boards along world Z like the deck
// outside, with staggered end joints and dark box-filtered seams that fade to their mean coverage
// once narrower than a pixel. Contact shadows darken the floor at the stove's and the pail's feet
// (refine_loyly_props.py keeps their centers): no baked occlusion reaches there, as the room's fine
// irradiance covers only the floor under the benches, and they stood on the floor without one.
export const ROOM_FLOOR = {
  minX: -6.17,
  board: 0.145,
  length: 2.4,
  seam: 0.005,
  stove: { center: [-1.25, -1.28], radius: 0.39, reach: 0.42, depth: 0.7 },
  pail: { center: [-2.1, -1.74], radius: 0.2, reach: 0.15, depth: 0.55 },
} as const;
const g = (value: number) => value.toFixed(4);
const vec3 = (v: THREE.Vector3) => `vec3(${g(v.x)}, ${g(v.y)}, ${g(v.z)})`;
/**
 * Where the charcoal stone grows no moss: the sauna room, the deck (its stone side table), the
 * plunge and its rim, and up high.
 */
export const MOSS_FREE = {
  indoor: INTERIOR_BOX.clone().expandByScalar(0.05),
  deck: new THREE.Box3(new THREE.Vector3(-7, -1, -6), new THREE.Vector3(8, 1.5, 2.5)),
  plunge: WATER_BOX.clone().expandByVector(new THREE.Vector3(0.6, 0.5, 0.6)),
  above: 1.2,
} as const;
interface Contact {
  center: readonly [number, number];
  radius: number;
  reach: number;
  depth: number;
}
const contact = ({ center, radius, reach, depth }: Contact) =>
  `${g(depth)} * pow2(1.0 - smoothstep(-0.04, ${g(reach)}, length(suiSurfaceP.xz - vec2(${g(center[0])}, ${g(center[1])})) - ${g(radius)}))`;
const ROOM_BOARDS = /* glsl */ `
  float suiSeam = 0.0;
  float suiContact = 0.0;
  #ifdef SUI_ROOM_FLOOR
  if (abs(suiSurfaceP.y - 0.1) < 0.004 && vSuiSurfaceUp > 0.9) {
    float suiAcross = (suiSurfaceP.x - ${g(ROOM_FLOOR.minX)}) / ${g(ROOM_FLOOR.board)};
    float suiBoard = floor(suiAcross);
    float suiAlong = suiSurfaceP.z / ${g(ROOM_FLOOR.length)} + suiSurfaceHash(vec3(suiBoard, 3.1, 7.7));
    suiBoardSeed = suiSurfaceHash(vec3(suiBoard, floor(suiAlong), 1.3));
    vec2 suiSeamDistance = (0.5 - abs(fract(vec2(suiAcross, suiAlong)) - 0.5)) * vec2(${g(ROOM_FLOOR.board)}, ${g(ROOM_FLOOR.length)});
    vec2 suiPixel = max(fwidth(suiSurfaceP.xz), vec2(1e-5));
    vec2 suiSeams = clamp((${g(ROOM_FLOOR.seam / 2)} + suiPixel * 0.5 - suiSeamDistance) / suiPixel, 0.0, 1.0)
      * min(vec2(1.0), ${g(ROOM_FLOOR.seam)} / suiPixel);
    suiSeam = max(suiSeams.x, suiSeams.y);
    suiContact = max(${contact(ROOM_FLOOR.stove)}, ${contact(ROOM_FLOOR.pail)});
  }
  #endif
`;
/** The open deck's weathering: the silvered share at most, the extra board contrast and darkening. */
export const DECK_WEATHER = { silver: 0.45, boards: 0.14, darker: 0.1 };
/**
 * The open deck's boards as laid in the model (world m): one 0.19m board every 0.2m across from x
 * `phase`, 1.488m long every 1.5m along from z `start`, top at y `top`. Not in the source: grime in
 * the board edges (`grime` wide, darkening by `edge`), darker end grain (`end`), a figure along each
 * board, and a pair of screw heads at each of the joists (`joists` along the board, `rows` across).
 */
export const DECK_BOARDS = {
  phase: 0.055,
  pitch: 0.2,
  width: 0.19,
  start: -1.644,
  span: 1.5,
  length: 1.488,
  top: 0.075,
  grime: 0.014,
  edge: 0.4,
  end: { reach: 0.05, shade: 0.25 },
  figure: 0.2,
  joists: { first: 0.06, every: 0.456, count: 4 },
  rows: [0.035, 0.155],
  screw: { radius: 0.0035, stain: 0.012 },
} as const;
const DB = DECK_BOARDS;
const DECK_PLANKS = /* glsl */ `
  // Not in the source: the open deck read as clean, new boards. Each board gathers grime along its
  // edges and darker, greyer end grain, shows a long figure, and is screwed down at each joist. All
  // in the board's own coordinates, so they follow the modelled boards and gaps; widths are filtered
  // over the pixel's footprint and the marks fade to their mean (or away) once subpixel.
  float suiPlankTop = suiDeckTop * step(0.9, vSuiSurfaceUp) * (1.0 - smoothstep(0.006, 0.012, abs(suiSurfaceP.y - ${g(DB.top)})));
  if (suiPlankTop > 0.0) {
    vec2 suiPlank = vec2(mod(suiSurfaceP.x - ${g(DB.phase)}, ${g(DB.pitch)}), mod(suiSurfaceP.z - ${g(DB.start)}, ${g(DB.span)}));
    vec2 suiFoot = max(fwidth(suiSurfaceP.xz), vec2(1e-5));
    float suiEdgeDistance = min(suiPlank.x, ${g(DB.width)} - suiPlank.x);
    float suiEndDistance = min(suiPlank.y, ${g(DB.length)} - suiPlank.y);
    float suiGrimeNoise = suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 30.0, suiSurfaceP.z * 4.0, suiBoardSeed * 9.0));
    float suiGrime = 1.0 - smoothstep(0.0, ${g(DB.grime)} * (0.6 + 0.8 * suiGrimeNoise) + suiFoot.x, suiEdgeDistance);
    suiGrime = mix(suiGrime, ${g((DB.grime / DB.width) * 0.6)}, smoothstep(${g(DB.grime * 0.5)}, ${g(DB.grime * 2)}, suiFoot.x));
    float suiEndGrain = 1.0 - smoothstep(0.0, ${g(DB.end.reach)} + suiFoot.y, suiEndDistance);
    suiEndGrain = mix(suiEndGrain, ${g((DB.end.reach / DB.span) * 1.0)}, smoothstep(${g(DB.end.reach * 0.5)}, ${g(DB.end.reach * 2)}, suiFoot.y));
    float suiFigure = suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 42.0 + suiBend * 2.5, suiSurfaceP.z * 0.4, suiBoardSeed * 31.0));
    float suiJoist = (suiPlank.y - ${g(DB.joists.first)}) / ${g(DB.joists.every)};
    float suiAlongScrew = abs(suiJoist - clamp(floor(suiJoist + 0.5), 0.0, ${(DB.joists.count - 1).toFixed(1)})) * ${g(DB.joists.every)};
    float suiAcrossScrew = min(abs(suiPlank.x - ${g(DB.rows[0])}), abs(suiPlank.x - ${g(DB.rows[1])}));
    float suiScrewDistance = length(vec2(suiAcrossScrew, suiAlongScrew));
    float suiScrewFoot = max(suiFoot.x, suiFoot.y);
    float suiScrewFade = 1.0 - smoothstep(${g(DB.screw.radius)}, ${g(DB.screw.radius * 4)}, suiScrewFoot);
    float suiScrew = (1.0 - smoothstep(${g(DB.screw.radius)} - suiScrewFoot, ${g(DB.screw.radius)} + suiScrewFoot, suiScrewDistance)) * suiScrewFade;
    float suiStain = (1.0 - smoothstep(${g(DB.screw.radius)}, ${g(DB.screw.stain)} * (0.7 + 0.6 * suiGrimeNoise), suiScrewDistance))
      * (1.0 - smoothstep(${g(DB.screw.stain)}, ${g(DB.screw.stain * 4)}, suiScrewFoot));
    diffuseColor.rgb *= 1.0 + suiPlankTop * (suiFigure - 0.5) * ${g(DB.figure)};
    vec3 suiEndTone = vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))) * vec3(0.93, 0.92, 0.9);
    diffuseColor.rgb = mix(diffuseColor.rgb, suiEndTone, suiPlankTop * suiEndGrain * 0.5);
    diffuseColor.rgb *= 1.0 - suiPlankTop * (${g(DB.edge)} * suiGrime + ${g(DB.end.shade)} * suiEndGrain + 0.35 * suiStain);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.034, 0.032), suiPlankTop * suiScrew);
    suiPlankRoughness = suiPlankTop * (0.08 * suiGrime + 0.06 * suiEndGrain - 0.25 * suiScrew);
    suiPlankHeight = suiPlankTop * (-0.0006 * suiGrime - 0.0004 * suiScrew);
  }
`;
const DECK = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiBoardSeed = 0.5;
  #ifdef USE_COLOR
    suiBoardSeed = vColor.r;
  #endif
  ${ROOM_BOARDS}
  float suiPlankRoughness = 0.0;
  float suiPlankHeight = 0.0;
  // Deck planks run along world Z. Limit to their top near ground level;
  // the same exported ash material also appears on posts and overhead timber.
  float suiDeckTop = 1.0 - smoothstep(0.25, 0.45, abs(suiSurfaceP.y));
  float suiBend = suiSurfaceNoise(vec3(suiSurfaceP.x * 3.0, suiSurfaceP.z * 0.7, suiBoardSeed * 11.0));
  float suiGrain = suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 145.0 + suiBend * 3.0, suiSurfaceP.z * 1.8, suiBoardSeed * 17.0));
  float suiFiber = suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 390.0 + suiBend * 5.0, suiSurfaceP.z * 4.5, suiBoardSeed * 23.0));
  float suiDetail = (suiGrain - 0.5) * 0.30 + (suiFiber - 0.5) * 0.10;
  diffuseColor.rgb *= 1.0 + suiDeckTop * (suiDetail + (suiBoardSeed - 0.5) * 0.14);
  #ifndef SUI_ROOM_FLOOR
  // Not in the source: the open deck read as one pale, freshly sanded floor in the sun. Weathered
  // ash greys toward silver in patches of some decimeters and board by board, the boards differ
  // more, and the whole is a little darker.
  float suiWeather = suiSurfaceFilteredNoise(suiSurfaceP * vec3(0.9, 1.0, 0.35) + suiBoardSeed * 5.0);
  float suiSilver = suiDeckTop * clamp((suiWeather - 0.35) * 1.6 + (suiBoardSeed - 0.5) * 0.8, 0.0, 1.0) * ${DECK_WEATHER.silver.toFixed(2)};
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))) * vec3(0.95, 0.96, 0.98), suiSilver);
  diffuseColor.rgb *= 1.0 + suiDeckTop * ((suiBoardSeed - 0.5) * ${DECK_WEATHER.boards.toFixed(2)} - ${DECK_WEATHER.darker.toFixed(2)});
  ${DECK_PLANKS}
  #endif
  diffuseColor.rgb *= (1.0 - 0.65 * suiSeam) * (1.0 - suiContact);
  float suiSurfaceRoughness = suiDeckTop * ((0.5 - suiGrain) * 0.12) + suiSeam * 0.15 + suiPlankRoughness;
  float suiSurfaceHeight = suiDeckTop * (suiGrain * 0.00022 + suiFiber * 0.00006) - suiSeam * 0.002 + suiPlankHeight;
`;
const f = (v: number) => v.toFixed(3);
/**
 * The plunge's outer faces (SUI_PLUNGE_BLOCKS, modelMaterials.ts exposePlungeSides) as laid blocks:
 * course and length (m), the joint's half width (m), the joint's darkening and each block's tone.
 */
export const PLUNGE_BLOCKS = { course: 0.32, length: 0.68, joint: 0.004, shade: 0.55, tone: 0.22 };
// Every stone read as the same flat light gray: smooth, CG-clean boulders and pavers. Each stone
// takes its own warmer or cooler tone (a field broader than most stones), mottling at a few
// centimeters to decimeters, dark mineral grains of some millimeters that fade to their mean coverage
// once subpixel (at 3 cm with a hard edge they read as camouflage on the plunge's sides and the paving),
// and a darker underside (the smooth irradiance probes light it as if the ground were not there).
// The outdoor charcoal stones (SUI_STONE_MOSS: boulders, stepping stones, the stream's rocks) grow
// moss on their shoulders, less on walked flat tops and none indoors or in the plunge, and pale
// lichen spots.
const STONE = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiTone = suiSurfaceNoise(suiSurfaceP * 0.9 + 4.7);
  float suiMottle = suiSurfaceFilteredNoise(suiSurfaceP * 3.5 + 1.3) * 0.6 + suiSurfaceFilteredNoise(suiSurfaceP * 9.0) * 0.4;
  float suiPores = suiSurfaceFilteredNoise(suiSurfaceP * 110.0);
  float suiSpeck = suiSurfaceMask(suiSurfaceP * 150.0, 0.62, 0.86, 0.12);
  vec3 suiStoneTint = mix(vec3(1.07, 1.0, 0.9), vec3(0.92, 0.98, 1.07), suiTone);
  float suiDetail = (suiMottle - 0.5) * 0.4 + (suiPores - 0.5) * 0.18;
  float suiUnder = 1.0 - smoothstep(-0.6, 0.15, vSuiSurfaceUp);
  diffuseColor.rgb *= suiStoneTint * (1.0 + suiDetail) * (1.0 - 0.4 * suiSpeck) * (1.0 - 0.35 * suiUnder);
  float suiSurfaceRoughness = (suiPores - 0.5) * 0.14;
  float suiSurfaceHeight = suiMottle * 0.0012 + suiPores * 0.00045 - suiSpeck * 0.0002;
  #ifdef SUI_PLUNGE_BLOCKS
  // Not in the source: the plunge's outer faces as laid blocks (PLUNGE_BLOCKS). One mottled face
  // filled a third of the sauna's view as a single dark slab.
  if (abs(vSuiSurfaceUp) < 0.3) {
    // The faces are axis-aligned, so x + z runs along each of them.
    float suiCourse = suiSurfaceP.y / ${f(PLUNGE_BLOCKS.course)};
    float suiRow = floor(suiCourse);
    float suiAlong = (suiSurfaceP.x + suiSurfaceP.z) / ${f(PLUNGE_BLOCKS.length)} + 0.5 * mod(suiRow, 2.0);
    float suiBlock = suiSurfaceHash(vec3(floor(suiAlong), suiRow, 7.3));
    vec2 suiJointUv = vec2(fract(suiAlong) * ${f(PLUNGE_BLOCKS.length)}, fract(suiCourse) * ${f(PLUNGE_BLOCKS.course)});
    vec2 suiJointDistance = min(suiJointUv, vec2(${f(PLUNGE_BLOCKS.length)}, ${f(PLUNGE_BLOCKS.course)}) - suiJointUv);
    // Box-filtered over the pixel's footprint, so the joints fade to their share when subpixel.
    vec2 suiJointWidth = max(vec2(fwidth(suiAlong) * ${f(PLUNGE_BLOCKS.length)}, fwidth(suiCourse) * ${f(PLUNGE_BLOCKS.course)}), 1e-5);
    vec2 suiJointCover = 1.0 - smoothstep(vec2(${f(PLUNGE_BLOCKS.joint)}) - suiJointWidth, vec2(${f(PLUNGE_BLOCKS.joint)}) + suiJointWidth, suiJointDistance);
    float suiJoint = max(suiJointCover.x, suiJointCover.y);
    diffuseColor.rgb *= (1.0 + (suiBlock - 0.5) * ${f(PLUNGE_BLOCKS.tone)}) * (1.0 - ${f(PLUNGE_BLOCKS.shade)} * suiJoint);
    suiSurfaceRoughness += suiJoint * 0.1;
    suiSurfaceHeight -= suiJoint * 0.0015;
  }
  #endif
  #ifdef SUI_STONE_MOSS
  bool suiIndoor = all(greaterThan(suiSurfaceP, ${vec3(MOSS_FREE.indoor.min)}))
    && all(lessThan(suiSurfaceP, ${vec3(MOSS_FREE.indoor.max)}));
  bool suiPlunge = all(greaterThan(suiSurfaceP, ${vec3(MOSS_FREE.plunge.min)}))
    && all(lessThan(suiSurfaceP, ${vec3(MOSS_FREE.plunge.max)}));
  bool suiOnDeck = all(greaterThan(suiSurfaceP, ${vec3(MOSS_FREE.deck.min)}))
    && all(lessThan(suiSurfaceP, ${vec3(MOSS_FREE.deck.max)}));
  if (!suiIndoor && !suiPlunge && !suiOnDeck && suiSurfaceP.y < ${g(MOSS_FREE.above)}) {
    // Shoulders and sides more than crowns, walked flat tops least.
    float suiShoulder = smoothstep(0.05, 0.45, vSuiSurfaceUp) * (1.0 - 0.85 * smoothstep(0.88, 0.99, vSuiSurfaceUp));
    float suiMossField = suiSurfaceNoise(suiSurfaceP * 1.7 + 7.1) * 0.6 + suiSurfaceFilteredNoise(suiSurfaceP * 6.0) * 0.25
      + suiSurfaceFilteredNoise(suiSurfaceP * 19.0 + 3.3) * 0.15;
    float suiMoss = smoothstep(0.56, 0.72, suiMossField * 0.85 + suiShoulder * 0.2) * suiShoulder;
    float suiMossFine = suiSurfaceFilteredNoise(suiSurfaceP * 70.0);
    vec3 suiMossColor = vec3(0.048, 0.075, 0.028) * (0.75 + 0.5 * suiMossFine) * (0.85 + 0.3 * suiTone);
    float suiLichen = suiSurfaceMask(suiSurfaceP * 26.0 + 2.9, 0.64, 0.9, 0.06) * (0.35 + 1.3 * suiPores)
      * smoothstep(-0.3, 0.2, vSuiSurfaceUp);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.42, 0.33), suiLichen * 0.4 * (1.0 - suiMoss));
    diffuseColor.rgb = mix(diffuseColor.rgb, suiMossColor, suiMoss);
    suiSurfaceRoughness += suiMoss * 0.25;
    suiSurfaceHeight += suiMoss * suiMossFine * 0.001;
  }
  #endif
`;
// The source moss noise repeats every meter or so and averages to one flat green beyond a few
// meters. Broad patches keep the meadow readable at mid distance: drier yellow-green and lusher
// dark green (balanced around the source color), drier crests, earthier steep slopes, and tufts
// and blades near the camera that fade to their mean.
/** The meadow's patches: cycles per meter, and the tint per unit of noise either side of its mean. */
export const GROUND_PATCH = { frequency: 0.32, tone: [0.5, 0.42, 0.18] };
/** The meadow's clump stipple (not in the source): cycles per meter, and the tone per unit of noise. */
export const GROUND_STIPPLE = { frequency: 7, tone: 0.6 };
const GROUND = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiBroad = suiSurfaceNoise(vec3(suiSurfaceP.xz * 0.07, 0.0)) * 0.65
    + suiSurfaceNoise(vec3(suiSurfaceP.xz * 0.19 + 3.1, 1.7)) * 0.35;
  float suiCrest = smoothstep(0.2, 2.2, suiSurfaceP.y);
  float suiDry = smoothstep(0.45, 0.72, suiBroad + suiCrest * 0.12);
  float suiLush = 1.0 - smoothstep(0.24, 0.5, suiBroad + suiCrest * 0.12);
  float suiSlope = 1.0 - smoothstep(0.82, 0.96, abs(vSuiSurfaceUp));
  float suiTuft = suiSurfaceFilteredNoise(suiSurfaceP * 1.7);
  float suiBlade = suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 42.0, suiSurfaceP.y * 9.0, suiSurfaceP.z * 42.0));
  vec3 suiGroundTint = mix(vec3(1.0), vec3(1.7, 1.42, 0.72), suiDry * 0.85);
  suiGroundTint = mix(suiGroundTint, vec3(0.6, 0.76, 0.72), suiLush * 0.85);
  suiGroundTint = mix(suiGroundTint, vec3(1.15, 0.85, 0.62), suiSlope * 0.7);
  // Past the blades the meadow was a smooth lawn: clumps of grass with darker gaps between them
  // (decimeters to a meter, so they survive at mid distance), and, seen at a grazing angle, the
  // lighter sides and tips of the blades instead of the shaded ground between them.
  float suiClump = suiSurfaceFilteredNoise(vec3(suiSurfaceP.xz * 2.6, 5.3)) * 0.55
    + suiSurfaceFilteredNoise(vec3(suiSurfaceP.xz * 0.95, 8.9)) * 0.45;
  // Not in the source: a stipple of grass clumps about ten centimeters across and the dark gaps between them,
  // deepest at a grazing view where the gaps hide behind the blades. Without it the meadow past
  // the blades was a smooth painted slope; it fades to its mean as the clumps fall below a pixel.
  float suiStipple = suiSurfaceFilteredNoise(vec3(suiSurfaceP.xz * ${GROUND_STIPPLE.frequency.toFixed(1)}, 2.7)) * 0.6
    + suiSurfaceFilteredNoise(vec3(suiSurfaceP.xz * ${(GROUND_STIPPLE.frequency * 2.3).toFixed(1)}, 6.1)) * 0.4;
  float suiGrazing = 1.0 - smoothstep(0.05, 0.4, normalize(cameraPosition - suiSurfaceP).y);
  suiGroundTint *= mix(vec3(1.0), vec3(1.2, 1.18, 0.86), suiGrazing * (0.3 + 0.25 * suiDry));
  // Not in the source: patches a few meters across (GROUND_PATCH), lighter and yellower or darker
  // and bluer. The dry and lush tones change over tens of meters, so from the deck the meadow was
  // one flat green between them.
  float suiPatch = suiSurfaceFilteredNoise(vec3(suiSurfaceP.xz * ${GROUND_PATCH.frequency.toFixed(2)}, 11.3)) - 0.5;
  suiGroundTint *= 1.0 + suiPatch * vec3(${GROUND_PATCH.tone.map((v) => v.toFixed(2)).join(', ')});
  diffuseColor.rgb *= suiGroundTint * (1.0 + (suiTuft - 0.5) * 0.45 + (suiBlade - 0.5) * 0.3 + (suiClump - 0.5) * 0.55
    + (suiStipple - 0.5) * ${GROUND_STIPPLE.tone.toFixed(2)} * (0.6 + 0.4 * suiGrazing));
  float suiSurfaceRoughness = (suiDry - suiLush) * 0.05;
  float suiSurfaceHeight = suiTuft * 0.004 + suiBlade * 0.0006;
`;
/**
 * The plaster wall behind the plunge (glTF axes): beyond z, between x, with a damp band above the
 * coping (1.035 m) up to about dampTop and the spillway's streaks around x = spout below streakTop.
 */
export const PLUNGE_WALL = {
  z: -4.1,
  x: [-0.25, 2.6],
  dampTop: 1.32,
  spout: 1.18,
  streakHalfWidth: 0.34,
  streakTop: 1.65,
};
/**
 * The plaster walls' weathering (not in the source): the share of the metre-scale tone, the rain
 * streaks' color and spacing (per metre across), and the splashed foot's color below about footTop
 * (m, glTF y; the deck is at 0.075, the tea cups stand higher).
 */
export const PLASTER_WEATHER = {
  weather: 0.28,
  streak: [0.78, 0.77, 0.75],
  streakFrequency: 7,
  foot: [0.7, 0.68, 0.62],
  footTop: 0.32,
};
// Warm limestone plaster (courtyard walls and tea cups): broad trowel clouds + fine mineral grain
// matching the source 2-layer FBM (scale 8 color/bump and scale 75 fine bump), balanced around the mean.
const PLASTER = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiTrowel = suiSurfaceFilteredNoise(suiSurfaceP * 1.6) * 0.65
    + suiSurfaceFilteredNoise(suiSurfaceP * 4.8 + 2.3) * 0.35;
  float suiLimeGrain = suiSurfaceFilteredNoise(suiSurfaceP * 58.0);
  float suiPlasterVar = (suiTrowel - 0.5) * 0.36 + (suiLimeGrain - 0.5) * 0.14;
  diffuseColor.rgb *= 1.0 + vec3(suiPlasterVar * 1.02, suiPlasterVar * 1.0, suiPlasterVar * 0.96);
  // Not in the source: on the walls' upright faces, weathering over metres, rain streaks run down from
  // above and a ragged band of splashed grime at the foot (PLASTER_WEATHER). The courtyard wall
  // beside the loungers filled half the view as one blank, evenly lit sheet.
  float suiUpright = 1.0 - smoothstep(0.25, 0.5, abs(vSuiSurfaceUp));
  if (suiUpright > 0.0) {
    float suiWeather = suiSurfaceFilteredNoise(suiSurfaceP * 0.45 + 7.1) * 0.6 + suiSurfaceFilteredNoise(suiSurfaceP * 1.3 + 3.7) * 0.4;
    float suiRain = smoothstep(0.52, 0.8, suiSurfaceFilteredNoise(vec3((suiSurfaceP.x + suiSurfaceP.z) * ${f(PLASTER_WEATHER.streakFrequency)}, suiSurfaceP.y * 0.35, 1.9)))
      * smoothstep(0.3, 0.7, suiSurfaceFilteredNoise(vec3((suiSurfaceP.x - suiSurfaceP.z) * 1.1, suiSurfaceP.y * 0.6, 4.2)));
    float suiFootEdge = ${f(PLASTER_WEATHER.footTop)} + (suiSurfaceFilteredNoise(vec3((suiSurfaceP.x + suiSurfaceP.z) * 3.1, 0.0, 6.3)) - 0.5) * 0.16
      + (suiSurfaceFilteredNoise(vec3((suiSurfaceP.x + suiSurfaceP.z) * 13.0, 1.7, 0.0)) - 0.5) * 0.05;
    float suiFoot = 1.0 - smoothstep(suiFootEdge - 0.12, suiFootEdge, suiSurfaceP.y);
    diffuseColor.rgb *= mix(vec3(1.0),
      (1.0 + (suiWeather - 0.5) * ${f(PLASTER_WEATHER.weather)})
        * mix(vec3(1.0), vec3(${PLASTER_WEATHER.streak.map(f).join(', ')}), suiRain)
        * mix(vec3(1.0), vec3(${PLASTER_WEATHER.foot.map(f).join(', ')}), suiFoot),
      suiUpright);
  }
  // Not in the source: the wall behind the plunge, evenly lit, read as a blank sheet. Above the
  // coping it is damp in a ragged band, and under the spillway the overflow left grey streaks.
  float suiDamp = 0.0;
  if (suiSurfaceP.z < ${f(PLUNGE_WALL.z)} && suiSurfaceP.x > ${f(PLUNGE_WALL.x[0])} && suiSurfaceP.x < ${f(PLUNGE_WALL.x[1])}) {
    float suiDampEdge = ${f(PLUNGE_WALL.dampTop)} + (suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 2.4, 0.0, suiSurfaceP.x * 0.7)) - 0.5) * 0.22
      + (suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 9.0, 3.1, 0.0)) - 0.5) * 0.06;
    suiDamp = 1.0 - smoothstep(suiDampEdge - 0.14, suiDampEdge, suiSurfaceP.y);
    float suiStreak = (1.0 - smoothstep(0.08, ${f(PLUNGE_WALL.streakHalfWidth)}, abs(suiSurfaceP.x - ${f(PLUNGE_WALL.spout)})))
      * smoothstep(0.35, 0.65, suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 34.0, suiSurfaceP.y * 1.5, 0.0)))
      * (1.0 - smoothstep(${f(PLUNGE_WALL.streakTop - 0.25)}, ${f(PLUNGE_WALL.streakTop)}, suiSurfaceP.y));
    diffuseColor.rgb *= (1.0 - 0.32 * suiDamp) * mix(vec3(1.0), vec3(0.8, 0.83, 0.86), suiStreak);
  }
  float suiSurfaceRoughness = (0.5 - suiTrowel) * 0.08 + (suiLimeGrain - 0.5) * 0.06 - 0.12 * suiDamp;
  float suiSurfaceHeight = suiTrowel * 0.0022 + suiLimeGrain * 0.00045;
`;
// Unbleached linen (sauna plaque and thermometer numerals): fine woven cross-threads and slub
// variation around the exported ramp midpoint.
const LINEN = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiWeft = suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 160.0, suiSurfaceP.y * 42.0, suiSurfaceP.z * 160.0));
  float suiWarp = suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 42.0, suiSurfaceP.y * 160.0, suiSurfaceP.z * 42.0 + 5.7));
  float suiSlub = suiSurfaceFilteredNoise(suiSurfaceP * 28.0);
  float suiLinenVar = (suiWeft + suiWarp - 1.0) * 0.18 + (suiSlub - 0.5) * 0.22;
  diffuseColor.rgb *= 1.0 + suiLinenVar;
  float suiSurfaceRoughness = (0.5 - suiSlub) * 0.05;
  float suiSurfaceHeight = (suiWeft + suiWarp) * 0.00028 + suiSlub * 0.00035;
`;
// The loungers' oatmeal towels and linen pillows read as flat white sheets in the sun: their ramp
// tops out near 0.8 and the fold normals are faint. Pull the color down to an oatmeal beige, add a
// terry pile (a few millimeters, fading to its mean once subpixel) and a coarser weave of rows, and
// shade the draped sides and the undersides of the folds.
export const TOWEL_TINT = [0.74, 0.69, 0.59] as const;
/** The creases: radians per meter across them, the valleys' darkening and the bump's height (m). */
export const TOWEL_CREASE = { frequency: 38, shade: 0.14, height: 0.0035 };
const TOWEL = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiPile = suiSurfaceFilteredNoise(suiSurfaceP * 260.0);
  float suiRows = suiSurfaceFilteredNoise(vec3(suiSurfaceP.x * 70.0, suiSurfaceP.y * 70.0, suiSurfaceP.z * 9.0));
  float suiTowelPatch = suiSurfaceFilteredNoise(suiSurfaceP * 6.0);
  float suiTowelVar = (suiPile - 0.5) * 0.22 + (suiRows - 0.5) * 0.12 + (suiTowelPatch - 0.5) * 0.08;
  float suiDrape = mix(0.72, 1.0, smoothstep(-0.1, 0.75, vSuiSurfaceUp));
  // Not in the source: soft creases where the towel lies on the slats (TOWEL_CREASE), bent by a
  // broad noise, fading once a crease spans a few pixels or less. Flat, the towels read as cream boards.
  float suiCreaseWarp = suiSurfaceNoise(suiSurfaceP * 3.1 + 2.7) * 0.7 + suiSurfaceNoise(suiSurfaceP * 7.3) * 0.3;
  float suiCreasePhase = dot(suiSurfaceP.xz, vec2(0.62, 0.78)) * ${TOWEL_CREASE.frequency.toFixed(1)} + suiCreaseWarp * 7.0;
  float suiCreaseFade = 1.0 - smoothstep(0.35, 1.0, fwidth(suiCreasePhase));
  float suiCrease = (sin(suiCreasePhase) * 0.65 + sin(suiCreasePhase * 2.3 + 1.7) * 0.35) * suiCreaseFade
    * smoothstep(0.25, 0.65, suiSurfaceNoise(suiSurfaceP * 4.2 + 9.1));
  diffuseColor.rgb *= vec3(${TOWEL_TINT.map((v) => v.toFixed(2)).join(', ')}) * (1.0 + suiTowelVar) * suiDrape
    * (1.0 - ${TOWEL_CREASE.shade.toFixed(2)} * max(-suiCrease, 0.0));
  float suiSurfaceRoughness = 0.04;
  float suiSurfaceHeight = suiPile * 0.0007 + suiRows * 0.0004 + suiCrease * ${TOWEL_CREASE.height.toFixed(4)};
${TOWEL_STRIPES_GLSL}
${PILLOW_STRIPES_GLSL}`;
// The heater's split olivine stones were a uniform charcoal pile. Ladled water leaves pale mineral
// scale on the upper faces of the top layer (the Cycles reference's stones read light grey from the
// sauna's bench) and each stone keeps its own tone. Under the 2700K room lights a neutral grey
// already reads warm: a warmer scale turned the pile tan. The pile tops out at 1.08m (refine_loyly_props.py).
// Not in the source, as drawn only: at dusk and night the scale keeps `dusk` of its share. Lit by the
// blue-hour probes through the glass, the pale tops read lavender-white above a dark room.
export const HEATER_SCALE = { from: 0.88, to: 1.0, color: [0.26, 0.27, 0.29], most: 0.55, dusk: 0.35 } as const;
/**
 * Not in the source: the stones' own variety. Scale patch frequencies (1/m), each stone's greenish
 * and rust tints, the face mottling, and the darkening of faces turned down (by the normal's up
 * component, from fully at `under[0]` to none at `under[1]`).
 */
export const HEATER_STONES = {
  scale: [26, 71],
  film: [0.3, 0.8],
  green: [0.9, 1.03, 0.96],
  rust: [1.1, 0.97, 0.88],
  mottle: 0.28,
  under: [-0.55, 0.35],
  shade: 0.45,
} as const;
/** The pile's ember glow: linear radiance at most, fading above `deep` and outside the `core` radius (m). */
export const HEATER_EMBER = { color: [0.26, 0.056, 0.011], deep: [0.5, 0.9], core: [0.12, 0.34] } as const;
const HEATER = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiScalePatch = suiSurfaceFilteredNoise(suiSurfaceP * ${g(HEATER_STONES.scale[0])}) * 0.65
    + suiSurfaceFilteredNoise(suiSurfaceP * ${g(HEATER_STONES.scale[1])} + 2.3) * 0.35;
  float suiScale = smoothstep(${HEATER_SCALE.from.toFixed(2)}, ${HEATER_SCALE.to.toFixed(2)}, suiSurfaceP.y)
    * smoothstep(0.15, 0.75, vSuiSurfaceUp) * smoothstep(${g(HEATER_STONES.film[0])}, ${g(HEATER_STONES.film[1])}, suiScalePatch);
  #ifdef SUI_IRRADIANCE
  suiScale *= mix(1.0, ${HEATER_SCALE.dusk.toFixed(2)}, suiIrradianceEvening);
  #endif
  float suiStoneTone = suiSurfaceFilteredNoise(suiSurfaceP * 9.0);
  diffuseColor.rgb *= mix(vec3(0.9, 0.93, 0.97), vec3(1.12, 1.1, 1.06), suiStoneTone);
  // Not in the source: every stone was the same flat charcoal, each face one even tone. Each stone
  // (its object random) leans greenish-black, neutral or rust-brown; its faces mottle, carry pale
  // crystals and dark pits that fade to their mean once subpixel, and faces turned down into the
  // pile darken, as the probes light the gaps between stones as if they were open.
  float suiStone = 0.5;
  #ifdef USE_COLOR
    suiStone = vColor.r;
  #endif
  float suiStoneKind = fract(suiStone * 7.31 + 0.17);
  vec3 suiStoneHue = mix(vec3(${HEATER_STONES.green.map(g).join(', ')}), vec3(1.0), smoothstep(0.25, 0.55, suiStoneKind));
  suiStoneHue = mix(suiStoneHue, vec3(${HEATER_STONES.rust.map(g).join(', ')}), smoothstep(0.75, 0.95, suiStoneKind));
  float suiFaceMottle = suiSurfaceFilteredNoise(suiSurfaceP * 30.0 + suiStone * 13.0);
  float suiCrystal = suiSurfaceMask(suiSurfaceP * 140.0 + suiStone * 7.0, 0.72, 0.8, 0.08);
  float suiPit = suiSurfaceMask(suiSurfaceP * 95.0 + 5.3, 0.74, 0.82, 0.07);
  float suiTurnedDown = 1.0 - smoothstep(${g(HEATER_STONES.under[0])}, ${g(HEATER_STONES.under[1])}, vSuiSurfaceUp);
  diffuseColor.rgb *= suiStoneHue * (1.0 + (suiFaceMottle - 0.5) * ${g(HEATER_STONES.mottle)})
    * (1.0 + 0.35 * suiCrystal) * (1.0 - 0.3 * suiPit) * (1.0 - ${g(HEATER_STONES.shade)} * suiTurnedDown);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${HEATER_SCALE.color.map((v) => v.toFixed(2)).join(', ')}) * (0.85 + 0.3 * suiScalePatch),
    suiScale * ${HEATER_SCALE.most.toFixed(2)});
  float suiSurfaceRoughness = suiScale * 0.12;
  float suiSurfaceHeight = suiScalePatch * 0.0012 * suiScale;
  // Not in the source: heat. The pile read as cold stones in a basket. The stones below the top
  // layer and toward the core glow a faint ember red in uneven hot patches, most on the faces turned
  // down to the elements, seen between the top stones and through the cage.
  float suiCore = 1.0 - smoothstep(${g(HEATER_EMBER.core[0])}, ${g(HEATER_EMBER.core[1])},
    length(suiSurfaceP.xz - vec2(${g(ROOM_FLOOR.stove.center[0])}, ${g(ROOM_FLOOR.stove.center[1])})));
  float suiDeep = 1.0 - smoothstep(${g(HEATER_EMBER.deep[0])}, ${g(HEATER_EMBER.deep[1])}, suiSurfaceP.y);
  float suiHot = smoothstep(0.45, 0.8, suiSurfaceFilteredNoise(suiSurfaceP * 13.0 + 5.1));
  totalEmissiveRadiance += vec3(${HEATER_EMBER.color.map(g).join(', ')}) * suiDeep * mix(0.3, 1.0, suiCore)
    * mix(0.3, 1.0, clamp(0.5 - 0.5 * vSuiSurfaceUp, 0.0, 1.0)) * mix(0.1, 1.0, suiHot);
`;
// Tree bark (overhead boughs and woodland trunks): elongated vertical ridges and coarse fissures
// that fade cleanly to the mean on distant branches so crown shimmer does not increase.
const BARK = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiBarkWarp = suiSurfaceFilteredNoise(suiSurfaceP * 2.4);
  vec3 suiBarkCoord = vec3(
    suiSurfaceP.x * 14.0 + (suiBarkWarp - 0.5) * 1.8,
    suiSurfaceP.y * 3.8,
    suiSurfaceP.z * 14.0 - (suiBarkWarp - 0.5) * 1.8
  );
  float suiFurrow = suiSurfaceFilteredNoise(suiBarkCoord);
  float suiFlake = suiSurfaceFilteredNoise(suiBarkCoord * 3.2 + 4.1);
  float suiBarkVar = (suiFurrow - 0.5) * 0.52 + (suiFlake - 0.5) * 0.22;
  diffuseColor.rgb *= 1.0 + vec3(suiBarkVar * 1.06, suiBarkVar * 0.98, suiBarkVar * 0.88);
  float suiSurfaceRoughness = (0.5 - suiFurrow) * 0.08;
  float suiSurfaceHeight = suiFurrow * 0.0032 + suiFlake * 0.0009;
`;
// Fine garden gravel: multi-scale mineral pebbles and fine grit around the ramp mean.
const GRAVEL = /* glsl */ `
  vec3 suiSurfaceP = vSuiSurfacePosition;
  float suiPatch = suiSurfaceFilteredNoise(suiSurfaceP * 2.8);
  float suiPebble = suiSurfaceFilteredNoise(suiSurfaceP * 32.0) * 0.65
    + suiSurfaceFilteredNoise(suiSurfaceP * 78.0 + 3.7) * 0.35;
  float suiGravelVar = (suiPatch - 0.5) * 0.24 + (suiPebble - 0.5) * 0.46;
  diffuseColor.rgb *= 1.0 + vec3(suiGravelVar * 1.04, suiGravelVar * 1.0, suiGravelVar * 0.94);
  float suiSurfaceRoughness = (suiPebble - 0.5) * 0.12;
  float suiSurfaceHeight = suiPebble * 0.0018 + suiPatch * 0.0008;
`;
const BUMP = /* glsl */ `
  // Surface-gradient bump in view space, layered over the existing normal map.
  vec3 suiDx = dFdx(-vViewPosition), suiDy = dFdy(-vViewPosition);
  vec3 suiRx = cross(suiDy, normal), suiRy = cross(normal, suiDx);
  float suiDet = dot(suiDx, suiRx) * faceDirection;
  vec3 suiGradient = sign(suiDet) * (dFdx(suiSurfaceHeight) * suiRx + dFdy(suiSurfaceHeight) * suiRy);
  normal = normalize(max(abs(suiDet), 1e-10) * normal - suiGradient);
`;

const DETAILS: Record<SurfaceDetail, string> = {
  deck: DECK,
  stone: STONE,
  ground: GROUND,
  plaster: PLASTER,
  linen: LINEN,
  towel: TOWEL,
  heater: HEATER,
  bark: BARK,
  gravel: GRAVEL,
};

export function patchSurfaceDetailShader(
  shader: { vertexShader: string; fragmentShader: string },
  kind: SurfaceDetail,
) {
  if (
    !shader.vertexShader.includes(COMMON) ||
    !shader.vertexShader.includes(PROJECT) ||
    !shader.fragmentShader.includes(COMMON) ||
    !shader.fragmentShader.includes(ROUGHNESS) ||
    !shader.fragmentShader.includes(NORMAL)
  )
    throw Error('Unsupported three.js shader chunks for surface details');
  shader.vertexShader = shader.vertexShader
    .replace(
      COMMON,
      `${COMMON}\nvarying vec3 vSuiSurfacePosition;\nvarying float vSuiSurfaceUp;\n#if defined(SUI_TOWEL_STRIPES) || defined(SUI_PILLOW_STRIPES)\nattribute float suiTowelEnd;\nvarying float vSuiTowelEnd;\n#endif`,
    )
    .replace(
      PROJECT,
      `${PROJECT}\nvSuiSurfacePosition = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvSuiSurfaceUp = normalize(mat3(modelMatrix) * objectNormal).y;\n#if defined(SUI_TOWEL_STRIPES) || defined(SUI_PILLOW_STRIPES)\nvSuiTowelEnd = suiTowelEnd;\n#endif`,
    );
  shader.fragmentShader = shader.fragmentShader
    .replace(COMMON, `${COMMON}\n${PARS}`)
    // Runs after the image ramp, before winter snow overwrites color/roughness.
    .replace(
      ROUGHNESS,
      `${DETAILS[kind]}\n${ROUGHNESS}\nroughnessFactor = clamp(roughnessFactor + suiSurfaceRoughness, 0.32, 1.0);`,
    )
    .replace(NORMAL, `${NORMAL}\n${BUMP}`);
}

/**
 * The stone materials that grow moss outdoors (not the pale pavers or the plunge's rim), and the
 * stepping stones split from the rim's stone (`suiSteppingStone`, modelMaterials.ts).
 */
export const MOSSY_STONE = /charcoal stone$/;

export function applySurfaceDetails(material: THREE.MeshStandardMaterial, kind: SurfaceDetail) {
  if (kind === 'stone' && (MOSSY_STONE.test(material.name) || material.userData.suiSteppingStone))
    material.defines = { ...material.defines, SUI_STONE_MOSS: '' };
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    patchSurfaceDetailShader(shader, kind);
  };
  material.customProgramCacheKey = () => `${previousKey.call(material)}|surface-details-${kind}-v2`;
  material.needsUpdate = true;
}
