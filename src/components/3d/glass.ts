import * as THREE from 'three';
import { IRRADIANCE_PARS, type IrradianceUniforms } from './irradiance';
import { INTERIOR_BOX, interiorPointSources } from './interiorLights';
import { MIRROR_LAYER } from './planarReflection';
import { REFLECTION_PARS } from './reflection';
import { GLOSSY_SOURCES } from './glossyLights';
import { sourcesGlsl } from './waterBottom';
import { CANOPY_GLSL } from './waterLightOcclusion';

// The source glass is a Principled BSDF with full transmission: 18 mm panes (closed boxes) of
// IOR 1.45 whose base color tints each refraction, and a hourglass of IOR 1.46. The exporter
// wrote it as a 12% opaque diffuse surface, lit by the sun and the probes, which made everything
// seen through the glass brighter (by 2.4x from the courtyard instead of Cycles' 1.35–1.48x).
//
// Each glass mesh is drawn twice, back to back: the view behind is multiplied by the slab's
// transmittance, then the reflection probes are added, weighted by its reflectance. With F the
// exact unpolarized dielectric Fresnel and t the base color, T = (1 − F)² t / (1 − F² t) and
// R = F + F (1 − F)² t / (1 − F² t): the source material in Cycles (18 mm slab, white emitter
// behind / white world) gave T = 0.812 / 0.896 / 0.887 and R = 0.062 at normal incidence and
// T = 0.525 / 0.579 / 0.573, R = 0.373 at 75°, all within 0.01 of these (tinting at both
// refractions, t², would pass only 0.71 of the red). The probes are sampled on the camera side of the
// pane, so the room grid serves views from inside the sauna. Refraction offsets (at most a few
// millimeters) and the 0.055 roughness are left out; L2 probes give a soft reflection.
//
// Not in the source's shortcut: the probes hold no direct light of the browser's lights, so from
// inside the sauna by night the glass showed the dark garden with none of the lit room in it
// (Cycles shows the warm room on the panes). The reflected view is followed to the room box's
// cedar wall, floor or ceiling and lit there by the six room lights as points (their spread and
// the benches in the way are left out); a view to the other glass sees none of it.
/** The room's cedar and ash as seen in the glass (linear albedo). */
export const ROOM_ALBEDO = [0.26, 0.17, 0.085];

// Nor do the probes hold V9 and the five blue-hour accents, whose highlights the browser draws
// (scripts/bake_irradiance_probes.py), but not on the glass: by night Cycles shows the 2 m lounge
// dusk fill as a bright disk in the sauna's window seen from the plunge, which the panes lacked.
// From outside the room the reflected view is tested against their shapes as the water's bottom
// does (waterBottom.ts sourcesGlsl, the canopy in the way); other occluders are left out. From
// inside, the reflected view stays in the room. Not in the water's mirror: seen off the water and
// then the glass, the lights are a second glossy bounce, which Cycles' indirect clamp leaves faint
// (by day V9 is a white disk in the pane looking up, as in Cycles, but only a pale ring in the
// water below it).
/** The glossy-only lights left out of the reflection probes (seen by the glass from outside). */
export const GLASS_LIGHTS = [
  'V9 lounge patch of sunlight',
  'V10 lounge dusk fill',
  'V10 path grazing light 1',
  'V10 path grazing light 4',
  'V10 path grazing light 7',
  'V10 specimen uplight',
];
/**
 * Not in the source, as drawn only: the share of those lights seen in the panes from outside. Drawn
 * sharp, the lounge fill lay on the sauna's window at dusk as a cream wedge with a hard edge; blurred
 * as in the water's mirror (SOFT_GLOSSY), at full strength it still stood as a white bar down the pane.
 */
export const GLASS_LIGHT_VIEW = 0.6;
// The reflection's material only (the transmittance's has no irradiance uniforms).
const GLASS_LIGHTS_GLSL = /* glsl */ `
#ifdef SUI_REFLECTION
${CANOPY_GLSL}
vec3 suiGlassLights( const in vec3 origin, const in vec3 direction ) {
	vec3 sum = vec3( 0.0 );
	float along;
	float t;
${sourcesGlsl(
  GLOSSY_SOURCES.filter(([name]) => GLASS_LIGHTS.includes(name)),
  true,
)}	return sum;
}
#endif`;

// The condensation beads on the sauna's window are fully transmissive water (IOR 1.333) too, but
// the exporter wrote them as an opaque off-white surface: dimly lit, they showed as dark specks
// against the bright sky. Drawn as this glass, each bead's front face is one slab; the blur of
// its refraction (Cycles' frosted view through them) is left out.

// The ladle pail's water (refine_loyly_props.py) was exported as a 38% opaque dark film: from the
// bench it read as a grey haze over an empty pail, with no waterline and nothing reflected in it.
// Drawn the same way it is one surface, not a slab: T = (1 − F) t and R = F, with its depth and its
// reflection as PAIL_WATER. One tint at 0.48 of the cedar read as a flat brown disc, a neutral 0.3
// as coffee, and 0.17–0.27 as black: no single tint reads as water.

/**
 * Not in the source: the sauna's panes mist. By day the room's glass was all but invisible, the deck
 * and garden seen as through an open side, and the room read as a glazed terrace. On the panes of
 * the room box (within GLASS_MIST.margin of it) a share of the light scatters in a film of
 * condensation: `haze` everywhere, rising by `low` toward the floor, with a ragged edge at about
 * `height` (m above the room floor at `floor`) that wanders by `ragged` over `scale` (m). The film
 * takes the transmitted view's share away and glows with the light reaching the pane from both
 * sides (`albedo`). Beads and clear vertical runs break the film up as condensation does: `beads`
 * sums noise layers of [cells per m, turn (rad), weight], whose thickness varies by `beadContrast`.
 * One layer of 1.4 cm cells, square to the pane and at ±35%, read as a mosaic once the room's lights lit it. The pane is cut into lanes (`runs` per m across); a `runShare` of them carry a
 * run `runWidth` (m) wide that sets off up to `runStart` (m) below the film's edge and runs to the
 * floor, clearing `runClear` of the film. Thresholded noise stretched upward made the runs wedges
 * that tapered from the film's edge: before a dark view they hung as black icicles. Clearing 0.6 of the
 * film, hard-edged, the trails still drew black bars on it at dusk.
 */
export const GLASS_MIST = {
  margin: 0.1,
  floor: 0.07,
  haze: 0.08,
  low: 0.62,
  height: 0.7,
  ragged: 0.22,
  scale: 0.35,
  albedo: 0.8,
  beads: [
    [22, 0.5, 0.3],
    [75, 1.2, 0.35],
    [190, 2.1, 0.35],
  ],
  beadContrast: 0.17,
  runs: 9,
  runWidth: 0.007,
  runShare: 0.55,
  runStart: 0.35,
  runClear: 0.3,
  roomLight: 0.3,
  lampSpacing: 1.5,
};

/**
 * Source IOR and base color by material name; `surface` for one interface (water) instead of a slab;
 * `mist` for the panes that take GLASS_MIST on the room box.
 */
export const GLASS: Record<
  string,
  { ior: number; tint: [number, number, number]; surface?: boolean; roughness?: number; mist?: boolean }
> = {
  'Low iron architectural glass': { ior: 1.45, tint: [0.87, 0.96, 0.95], mist: true },
  'V11 | timer clear glass': { ior: 1.46, tint: [0.9, 0.97, 1] },
  'V2 | condensed clear droplets': { ior: 1.333, tint: [0.94, 0.98, 1] },
  'Loyly | recessed pail water': { ior: 1.333, tint: [0.78, 0.8, 0.8], surface: true, roughness: 0.06 },
};

/**
 * Not in the source: the pail's water shows its depth and what it mirrors. One dark tint for the
 * whole surface (0.17, 0.22, 0.27 until 2026-12-15) left a flat black disc in the sauna's view: the
 * browser lights the pail's inside as brightly at the bottom as at the rim (no occlusion in the
 * probes or the room's lights), so only a tint could darken it, and evenly. Now the view refracted at
 * the flat surface runs to the inner wall (a cone through the staves' inner edge, `wall`,
 * refine_loyly_props.py) or the bottom, and the water takes `absorb` (per m) along that run: the far
 * wall shows through shallow, the bottom deep. The reflection (R = F, about 2.5% from the bench)
 * meets the pail's own inner wall below the `rim` (staves of `wood` albedo lit by the room's probe),
 * or leaves the room by its panes (the courtyard's probe through `pane` of the light), or else the
 * room as before: a wood band by the far wall, a sharp line of the rim, the window's grey sheen.
 * glTF axes; the source's centre and heights.
 */
export const PAIL_WATER = {
  center: [-2.1, -1.74] as const,
  surface: 0.355,
  bottom: 0.14,
  wall: { radius: 0.164, at: 0.139, slope: (0.199 - 0.164) / (0.443 - 0.139) },
  absorb: [3.8, 3.6, 3.4] as const,
  pane: 0.85,
  rim: 0.443,
  wood: [0.32, 0.17, 0.08] as const,
};

/** The run (m) of the refracted view from a point of the pail's surface to its wall or bottom. */
export function pailRun(point: readonly [number, number], direction: readonly [number, number, number]): number {
  const [dx, dy, dz] = direction;
  if (dy >= 0) return 0;
  const bottom = (PAIL_WATER.surface - PAIL_WATER.bottom) / -dy;
  const qx = point[0] - PAIL_WATER.center[0];
  const qz = point[1] - PAIL_WATER.center[1];
  const a = PAIL_WATER.wall.radius + PAIL_WATER.wall.slope * (PAIL_WATER.surface - PAIL_WATER.wall.at);
  const b = PAIL_WATER.wall.slope * dy;
  const A = dx * dx + dz * dz - b * b;
  const B = qx * dx + qz * dz - a * b;
  const C = qx * qx + qz * qz - a * a;
  if (A <= 1e-6 || C >= 0) return C >= 0 ? 0 : bottom;
  const wall = (-B + Math.sqrt(Math.max(B * B - A * C, 0))) / A;
  return Math.min(bottom, wall);
}

/** Unpolarized Fresnel reflectance of a dielectric interface (suiFresnel in the shader). */
export function fresnel(cosine: number, eta: number): number {
  const g = Math.sqrt(Math.max(eta * eta - 1 + cosine * cosine, 0));
  const a = (g - cosine) / (g + cosine);
  const b = (cosine * (g + cosine) - 1) / (cosine * (g - cosine) + 1);
  return 0.5 * a * a * (1 + b * b);
}

/** The slab's per-channel transmittance and reflectance at a view angle, as the shader forms them. */
export function slab(cosine: number, optics: (typeof GLASS)[string]) {
  const f = fresnel(Math.max(cosine, 1e-4), optics.ior);
  if (optics.surface)
    return { transmittance: optics.tint.map((t) => (1 - f) * t), reflectance: optics.tint.map(() => f) };
  const through = optics.tint.map((t) => ((1 - f) * (1 - f) * t) / (1 - f * f * t));
  return { transmittance: through, reflectance: through.map((t) => f + f * t) };
}

const vec3 = (v: THREE.Vector3) => `vec3( ${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)} )`;

const PAIL_GLSL = /* glsl */ `
// The pail's refracted view run to its wall or bottom (pailRun).
float suiPailRun( const in vec3 P, const in vec3 D ) {
	if ( D.y >= 0.0 ) return 0.0;
	float bottom = ${(PAIL_WATER.surface - PAIL_WATER.bottom).toFixed(4)} / - D.y;
	vec2 q = P.xz - vec2( ${PAIL_WATER.center[0].toFixed(4)}, ${PAIL_WATER.center[1].toFixed(4)} );
	float a = ${(PAIL_WATER.wall.radius + PAIL_WATER.wall.slope * (PAIL_WATER.surface - PAIL_WATER.wall.at)).toFixed(5)};
	float b = ${PAIL_WATER.wall.slope.toFixed(5)} * D.y;
	float A = dot( D.xz, D.xz ) - b * b;
	float B = dot( q, D.xz ) - a * b;
	float C = dot( q, q ) - a * a;
	if ( C >= 0.0 ) return 0.0;
	if ( A <= 1e-6 ) return bottom;
	return min( bottom, ( - B + sqrt( max( B * B - A * C, 0.0 ) ) ) / A );
}
// The garden through the room's panes, where the pail's reflected view leaves the room by them
// (−1 where it meets the room's own boards): the courtyard's probe beyond the pane, through the
// pane's share (PAIL_WATER.pane). The room's probe holds the window only as a broad glow.
#ifdef SUI_REFLECTION
vec3 suiPailWindow( const in vec3 P, const in vec3 R ) {
	vec3 bound = mix( ${vec3(INTERIOR_BOX.min)}, ${vec3(INTERIOR_BOX.max)}, step( 0.0, R ) );
	vec3 t = ( bound - P ) / mix( vec3( 1e-6 ), R, step( 1e-6, abs( R ) ) );
	float hit = min( t.x, min( t.y, t.z ) );
	if ( hit == t.y || ( hit == t.x ? R.x < 0.0 : R.z < 0.0 ) ) return vec3( - 1.0 );
	vec3 H = P + R * ( hit + 0.05 );
	return ${PAIL_WATER.pane.toFixed(3)} * suiReflection( H, R, R, suiRoughness, false, false );
}
// The pail's own inner wall above the water, where the reflected view meets it below the rim
// (alpha 0 where it clears the rim): the staves lit by the room's probe, of the albedo PAIL_WATER.wood.
vec4 suiPailWall( const in vec3 P, const in vec3 R ) {
	vec2 q = P.xz - vec2( ${PAIL_WATER.center[0].toFixed(4)}, ${PAIL_WATER.center[1].toFixed(4)} );
	float a = ${(PAIL_WATER.wall.radius + PAIL_WATER.wall.slope * (PAIL_WATER.surface - PAIL_WATER.wall.at)).toFixed(5)};
	float b = ${PAIL_WATER.wall.slope.toFixed(5)} * R.y;
	float A = dot( R.xz, R.xz ) - b * b;
	float B = dot( q, R.xz ) - a * b;
	float C = dot( q, q ) - a * a;
	if ( A <= 1e-6 || C >= 0.0 ) return vec4( 0.0 );
	float t = ( - B + sqrt( max( B * B - A * C, 0.0 ) ) ) / A;
	vec3 H = P + R * t;
	if ( H.y > ${PAIL_WATER.rim.toFixed(4)} ) return vec4( 0.0 );
	vec2 side = normalize( H.xz - vec2( ${PAIL_WATER.center[0].toFixed(4)}, ${PAIL_WATER.center[1].toFixed(4)} ) );
	vec3 inward = vec3( - side.x, 0.0, - side.y );
	return vec4( vec3( ${PAIL_WATER.wood.map((v) => v.toFixed(3)).join(', ')} ) * RECIPROCAL_PI * suiIrradiance( H + inward * 0.02, inward, true, false ), 1.0 );
}
#endif
`;

/**
 * Not in the source's shortcut, as drawn only: the boards of the room as seen in the glass, their
 * widths (m; upright on the walls, along z on the floor as surfaceDetails.ts ROOM_FLOOR) and each
 * board's shade either way and its groove's darkening. In one flat albedo the night panes held a
 * smooth brown sheet over the view, which hid the plunge's stone side behind it.
 */
export const ROOM_BOARDS = { wall: 0.095, floor: 0.145, shade: 0.16, groove: 0.55 };

// The room lights' direct light reflected toward the camera from where the view R from P (inside
// the room box) meets the box: no light on the glass sides (+x and +z).
const ROOM_GLOW = (() => {
  const lamps = (spacing?: number) =>
    interiorPointSources(spacing)
      .map(
        ({ position, emit, intensity }) => `
	d = H - ${vec3(position)};
	r2 = dot( d, d ) + 0.15;
	d = normalize( d );
	E += ${vec3(new THREE.Vector3(intensity.r, intensity.g, intensity.b))} * max( dot( d, ${vec3(emit)} ), 0.0 ) * max( - dot( d, Nh ), 0.0 ) / r2;`,
      )
      .join('');
  return /* glsl */ `
// Irradiance from the room's six lights (as point sources) at H, on a face of normal Nh.
vec3 suiRoomLamps( const in vec3 H, const in vec3 Nh ) {
	vec3 E = vec3( 0.0 );
	vec3 d;
	float r2;${lamps()}
	return E;
}
// The same with fewer, coarser points (GLASS_MIST.lampSpacing), for the panes' soft mist.
vec3 suiMistLamps( const in vec3 H, const in vec3 Nh ) {
	vec3 E = vec3( 0.0 );
	vec3 d;
	float r2;${lamps(GLASS_MIST.lampSpacing)}
	return E;
}
vec3 suiRoomGlow( const in vec3 P, const in vec3 R ) {
	vec3 bound = mix( ${vec3(INTERIOR_BOX.min)}, ${vec3(INTERIOR_BOX.max)}, step( 0.0, R ) );
	vec3 t = ( bound - P ) / mix( vec3( 1e-6 ), R, step( 1e-6, abs( R ) ) );
	float hit = min( t.x, min( t.y, t.z ) );
	vec3 Nh = t.x == hit ? vec3( - sign( R.x ), 0.0, 0.0 ) : t.y == hit ? vec3( 0.0, - sign( R.y ), 0.0 ) : vec3( 0.0, 0.0, - sign( R.z ) );
	if ( Nh.x < 0.0 || Nh.z < 0.0 ) return vec3( 0.0 );
	vec3 H = P + R * hit;
	vec3 E = suiRoomLamps( H, Nh );
	// The boards across the face hit: each its own shade, a dark groove between them that fades to
	// its mean once finer than a pixel.
	float width = Nh.y != 0.0 ? ${ROOM_BOARDS.floor.toFixed(3)} : ${ROOM_BOARDS.wall.toFixed(3)};
	float across = ( Nh.x != 0.0 ? H.z : H.x ) / width;
	float board = floor( across ) + dot( Nh, vec3( 17.0, 31.0, 47.0 ) );
	float edge = min( fract( across ), 1.0 - fract( across ) );
	float footprint = fwidth( across );
	float groove = mix( 1.0 - smoothstep( 0.0, max( 0.04, footprint ), edge ), 0.08, smoothstep( 0.25, 0.6, footprint ) );
	float shade = 1.0 + ${ROOM_BOARDS.shade.toFixed(3)} * ( 2.0 * fract( sin( board * 12.9898 ) * 43758.5453 ) - 1.0 );
	return ${vec3(new THREE.Vector3(...ROOM_ALBEDO))} * RECIPROCAL_PI * E * shade * ( 1.0 - ${ROOM_BOARDS.groove.toFixed(3)} * groove );
}`;
})();

const vertexShader = /* glsl */ `#include <common>
#ifdef SUI_REFLECTION
${IRRADIANCE_PARS}
uniform float suiMistOn;
// The light reaching a room pane's mist from both faces (GLASS_MIST), per vertex: the film's glow is
// soft, and the probes read per pixel cost the sauna's view 2–3.5%.
varying vec3 vSuiMistLight;
bool suiInRoom( const in vec3 Q ) {
	return all( greaterThanEqual( Q, ${vec3(INTERIOR_BOX.min)} ) ) && all( lessThanEqual( Q, ${vec3(INTERIOR_BOX.max)} ) );
}
#endif
varying vec3 vWorldPosition;
varying vec3 vWorldNormal;
void main() {
	vec4 world = modelMatrix * vec4( position, 1.0 );
	vWorldPosition = world.xyz;
	vWorldNormal = normalize( mat3( modelMatrix ) * normal );
	#ifdef SUI_REFLECTION
		vSuiMistLight = vec3( 0.0 );
		if ( suiMistOn > 0.5 ) {
			vec3 front = world.xyz + vWorldNormal * 0.02, back = world.xyz - vWorldNormal * 0.02;
			vSuiMistLight = suiIrradiance( front, vWorldNormal, suiInRoom( front ), false ) + suiIrradiance( back, - vWorldNormal, suiInRoom( back ), false );
		}
	#endif
	gl_Position = projectionMatrix * viewMatrix * world;
}`;

const fragmentShader = /* glsl */ `#include <common>
${IRRADIANCE_PARS}
${REFLECTION_PARS}
uniform float ior;
uniform vec3 tint;
uniform float suiSurface;
uniform float suiRoughness;
uniform float suiGlassLightsOn;
uniform float suiMistOn;
${ROOM_GLOW}
${GLASS_LIGHTS_GLSL}
${PAIL_GLSL}
varying vec3 vWorldPosition;
varying vec3 vWorldNormal;
#ifdef SUI_REFLECTION
varying vec3 vSuiMistLight;
#endif

// Unpolarized Fresnel reflectance of a dielectric interface (from the outer medium).
float suiFresnel( const in float cosine, const in float eta ) {
	float g2 = eta * eta - 1.0 + cosine * cosine;
	float g = sqrt( max( g2, 0.0 ) );
	float a = ( g - cosine ) / ( g + cosine );
	float b = ( cosine * ( g + cosine ) - 1.0 ) / ( cosine * ( g - cosine ) + 1.0 );
	return 0.5 * a * a * ( 1.0 + b * b );
}

float suiMistHash( vec2 p ) {
	vec3 q = fract( vec3( p.xyx ) * 0.1031 );
	q += dot( q, q.yzx + 33.33 );
	return fract( ( q.x + q.y ) * q.z );
}
float suiMistNoise( vec2 p ) {
	vec2 cell = floor( p ), t = fract( p );
	t = t * t * ( 3.0 - 2.0 * t );
	return mix( mix( suiMistHash( cell ), suiMistHash( cell + vec2( 1.0, 0.0 ) ), t.x ),
		mix( suiMistHash( cell + vec2( 0.0, 1.0 ) ), suiMistHash( cell + vec2( 1.0, 1.0 ) ), t.x ), t.y );
}
// The share of light the condensation film on a room pane scatters (GLASS_MIST).
float suiMist( const in vec3 Q ) {
	if ( suiMistOn < 0.5 || any( lessThan( Q, ${vec3(INTERIOR_BOX.min.clone().subScalar(GLASS_MIST.margin))} ) ) || any( greaterThan( Q, ${vec3(INTERIOR_BOX.max.clone().addScalar(GLASS_MIST.margin))} ) ) )
		return 0.0;
	// Along the pane (the room's panes are upright and axis aligned) and up it.
	vec2 along = vec2( Q.x + Q.z, Q.y ) / ${GLASS_MIST.scale.toFixed(3)};
	float ragged = suiMistNoise( along ) * 0.65 + suiMistNoise( along * 2.7 + 5.3 ) * 0.35;
	float edge = ${GLASS_MIST.height.toFixed(3)} + ${GLASS_MIST.ragged.toFixed(3)} * ( ragged - 0.5 ) * 2.0;
	float h = Q.y - ${GLASS_MIST.floor.toFixed(3)};
	// Beads (a few mm to a few cm) and the clear runs drops left down the film, all fading to their
	// mean below a pixel.
	vec2 d = vec2( Q.x + Q.z, Q.y );
	float footprint = fwidth( d.x ) + fwidth( d.y );
	float bead = 0.0;
${GLASS_MIST.beads
  .map(([cells, turn, weight], i) => {
    const [c, s] = [Math.cos(turn) * cells, Math.sin(turn) * cells].map((v) => v.toFixed(3));
    return `	bead += ${weight.toFixed(3)} * mix( suiMistNoise( mat2( ${c}, ${s}, - ( ${s} ), ${c} ) * d + ${(i * 17.3).toFixed(1)} ) * 2.0 - 1.0, 0.0, smoothstep( 0.4, 1.2, footprint * ${cells.toFixed(1)} ) );`;
  })
  .join('\n')}
	// A run is a narrow trail of constant width (runWidth) down from where its drop set off, below the
	// film's edge, to the floor, wandering a little; some lanes (runs per m across) have none. Its
	// coverage is the trail's share of the pixel, so far away it thins to its mean and goes.
	float lane = d.x * ${GLASS_MIST.runs.toFixed(1)};
	float laneId = floor( lane );
	float seed = suiMistHash( vec2( laneId, 7.1 ) );
	float x = fract( lane ) - ( 0.25 + 0.5 * suiMistHash( vec2( laneId, 3.7 ) ) ) - 0.06 * ( suiMistNoise( vec2( laneId * 3.1, d.y * 9.0 ) ) - 0.5 );
	float halfWidth = ${(GLASS_MIST.runWidth * GLASS_MIST.runs * 0.5).toFixed(4)} * ( 0.7 + 0.6 * suiMistHash( vec2( laneId, 1.3 ) ) );
	float px = max( fwidth( lane ), 1e-4 );
	// Soft across: a triangle of twice the half width, at least two pixels wide, of the trail's area.
	float spread = max( 2.0 * halfWidth, px );
	float across = max( 0.0, 1.0 - abs( x ) / spread ) * min( 1.0, 2.0 * halfWidth / spread );
	float start = edge - 0.06 - ${GLASS_MIST.runStart.toFixed(3)} * suiMistHash( vec2( laneId, 5.9 ) );
	float run = step( seed, ${GLASS_MIST.runShare.toFixed(3)} ) * across * ( 1.0 - smoothstep( start - 0.12, start, h ) ) * ( 1.0 - smoothstep( 0.25, 0.6, px ) );
	float film = ( 1.0 - smoothstep( edge - 0.25, edge + 0.08, h ) ) * ( 1.0 + ${GLASS_MIST.beadContrast.toFixed(3)} * 2.0 * bead ) * ( 1.0 - ${GLASS_MIST.runClear.toFixed(3)} * run );
	return ${GLASS_MIST.haze.toFixed(3)} + ${GLASS_MIST.low.toFixed(3)} * min( film, ${((1 - GLASS_MIST.haze) / GLASS_MIST.low).toFixed(3)} );
}

void main() {
	vec3 V = normalize( cameraPosition - vWorldPosition );
	vec3 N = normalize( vWorldNormal );
	N = dot( N, V ) < 0.0 ? - N : N;
	float F = suiFresnel( max( dot( N, V ), 1e-4 ), ior );
	vec3 through = suiSurface > 0.5 ? ( 1.0 - F ) * tint : ( 1.0 - F ) * ( 1.0 - F ) * tint / ( 1.0 - F * F * tint );
	if ( suiSurface > 0.5 )
		through *= exp( - vec3( ${PAIL_WATER.absorb.map((v) => v.toFixed(3)).join(', ')} ) * suiPailRun( vWorldPosition, refract( - V, N, 1.0 / ior ) ) );
	vec3 reflectance = suiSurface > 0.5 ? vec3( F ) : F + F * through;
	float mist = suiMist( vWorldPosition );
	#ifdef SUI_GLASS_TRANSMISSION
		gl_FragColor = vec4( through * ( 1.0 - mist ), 1.0 );
	#else
		// Camera side of the pane, which lies on the room box.
		vec3 P = vWorldPosition + N * 0.02;
		bool interior = all( greaterThanEqual( P, ${vec3(INTERIOR_BOX.min)} ) ) && all( lessThanEqual( P, ${vec3(INTERIOR_BOX.max)} ) );
		vec3 radiance = suiReflection( P, N, reflect( - V, N ), suiRoughness, interior, false );
		vec4 wall = suiSurface > 0.5 ? suiPailWall( vWorldPosition, reflect( - V, N ) ) : vec4( 0.0 );
		vec3 window = suiSurface > 0.5 && interior ? suiPailWindow( P, reflect( - V, N ) ) : vec3( - 1.0 );
		if ( wall.a > 0.5 ) radiance = wall.rgb;
		else if ( window.x >= 0.0 ) radiance = window;
		else if ( interior ) radiance += suiRoomGlow( P, reflect( - V, N ) );
		else radiance += ${GLASS_LIGHT_VIEW.toFixed(3)} * suiGlassLightsOn * suiGlassLights( P, reflect( - V, N ) );
		vec3 color = radiance * reflectance;
		if ( mist > 0.0 ) {
			// The film glows with the light on both faces of the pane.
			// The room's lights, which the probes leave out, on the face toward the room (per pixel: the
			// panes' few vertices would smear the lights' falloff).
			vec3 inward = dot( N, ${vec3(INTERIOR_BOX.getCenter(new THREE.Vector3()))} - vWorldPosition ) > 0.0 ? N : - N;
			vec3 room = ${GLASS_MIST.roomLight.toFixed(3)} * suiMistLamps( vWorldPosition + inward * 0.02, inward );
			color = color * ( 1.0 - mist ) + mist * ${GLASS_MIST.albedo.toFixed(3)} * 0.5 * RECIPROCAL_PI * ( vSuiMistLight + room );
		}
		gl_FragColor = vec4( color, 1.0 );
		#include <tonemapping_fragment>
		#include <colorspace_fragment>
	#endif
}`;

function glassMaterial(
  source: THREE.Material,
  optics: (typeof GLASS)[string],
  transmission: boolean,
  uniforms: IrradianceUniforms,
) {
  const material = new THREE.ShaderMaterial({
    name: source.name,
    defines: transmission ? { SUI_GLASS_TRANSMISSION: '' } : { SUI_IRRADIANCE: '', SUI_REFLECTION: '' },
    uniforms: {
      ...uniforms,
      ior: { value: optics.ior },
      tint: { value: new THREE.Vector3(...optics.tint) },
      suiSurface: { value: optics.surface ? 1 : 0 },
      suiRoughness: { value: optics.roughness ?? 0.055 },
      suiGlassLightsOn: { value: 1 },
      suiMistOn: { value: optics.mist ? 1 : 0 },
    },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    // dst × transmittance, then + reflection.
    blendSrc: transmission ? THREE.ZeroFactor : THREE.OneFactor,
    blendDst: transmission ? THREE.SrcColorFactor : THREE.OneFactor,
    // A factor, not a color: never tone mapped.
    toneMapped: !transmission,
  });
  return material;
}

/**
 * Replaces the exported glass of the model. The original mesh keeps its shadow and draws the
 * transmittance; a copy sharing its geometry draws the reflection right after it (equal render
 * order and depth, so the later id sorts last). Returns the number of glass meshes.
 */
export function applyGlass(root: THREE.Object3D, uniforms: IrradianceUniforms): number {
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && !Array.isArray(object.material) && GLASS[object.material.name])
      meshes.push(object);
  });
  for (const mesh of meshes) {
    const source = mesh.material as THREE.Material;
    const optics = GLASS[source.name];
    mesh.material = glassMaterial(source, optics, true, uniforms);
    const reflection = new THREE.Mesh(mesh.geometry, glassMaterial(source, optics, false, uniforms));
    reflection.name = `${mesh.name} reflection`;
    reflection.castShadow = reflection.receiveShadow = false;
    const uniform = (reflection.material as THREE.ShaderMaterial).uniforms.suiGlassLightsOn;
    reflection.onBeforeRender = (_renderer, _scene, camera) => {
      uniform.value = camera.layers.isEnabled(MIRROR_LAYER) ? 0 : 1;
    };
    mesh.add(reflection);
    source.dispose();
  }
  return meshes.length;
}
