import * as THREE from 'three';
import { GLOSSY_SOURCES, SOFT_GLOSSY, areaRadiance, softInner, softScale, softUnit, sourceArea } from './glossyLights';
import {
  SIDE_MIRROR,
  SIDE_WALL_LAYER,
  VIEW_TINT,
  WATER_ABSORPTION,
  WATER_IOR,
  WATER_TINT,
  WATER_VOLUME,
  waterAirReflectance,
} from './refraction';
// Patches lights_pars_begin first (suiReflection, suiIrradianceEvening).
import './reflection';
// Patches the spot lights' loop first (DRY_ONLY).
import { DIRECT_CALL, DIRECTIONAL_START, DRY_ONLY, SPOT_START } from './lighting';
import { FBM_GLSL } from './noiseColor';
import { RIM_HEIGHT, WATER_BUMP_GLSL } from './waterEffects';
import { canopyBlocks, CANOPY_GLSL } from './waterLightOcclusion';

// The bottom of the source water. Its flat bottom face lies 1.3 cm above the tiles with air
// between, so in Cycles the view that reaches the pool floor crosses one more water–air boundary
// there: it passes (1 − R), tinted by the water's transmission color like any refraction, and the
// rest is reflected up. The refracted view goes down at least as steeply as the critical angle
// (|d.y| ≥ 0.66), so R runs from 2% looking straight down to 25–100% across the far tiles. The
// reflected view rises as steeply as it came down, may reflect off the sides as the view does
// (refraction.ts), and leaves through the surface along the camera ray mirrored upward: a second,
// fainter and displaced image of what the surface reflects. The large bright disks in the plunge
// at dusk are the lounge dusk fill seen this way (a render with the bottom face moved below the
// tiles loses them), and so is the day's faint V9 patch.
//
// The reflected view sees the reflection probes (reflection.ts, the source water's roughness
// 0.018, as on the surface without its mirror) and, exactly and sharp, the glossy-only area lights
// above the water that face it (glossyLights.ts): V9 and the lounge dusk fill. It leaves the water
// as a transmission ray, so the V7 strip over the pool, which only glossy rays see, is not among
// them, and its blurred share of the probes (baked for glossy rays) is taken out again by its L2
// coefficients seen from above the middle of the pool. Views leaving lower than the tub's rim at a
// side meet the tub and see no light. Light the surface reflects back down returns to the floor:
// the floor's own color stands in for it.
//
// The source's fine bump (waterEffects.ts WATER_BUMP) is on every face of the water: this path
// takes it where the view enters the surface, reflects off the bottom (twice its slope, the most)
// and leaves the surface, on top of the waves. It frays the lights' edges as in Cycles. The floor
// seen through the water keeps the smooth view (the bump moves it by under a millimeter there).

/** The bottom face of the source water, glTF y (the tiles are 1.3 cm below). */
export const WATER_BOTTOM = WATER_VOLUME.min.y;
export { RIM_HEIGHT };
/** Side reflections followed on the way up. */
const MAX_SIDES = 3;
/** Half width of the soft edge of a light, relative to its size. */
export const LIGHT_EDGE = 0.03;
/** Tilt of the bottom's normal that stands for the bump when testing whether it can matter: the
 * bump's slopes are 95% under 0.0022 (the bottom's reflection turns the view by twice that, the
 * surface's crossings by about as much again). */
export const BUMP_REACH = 0.006;

export type Source = (typeof GLOSSY_SOURCES)[number];

/** Whether a light can be seen from the water surface at `level`: part of it above and facing it. */
function facesSurface([, size, , , , position, axis, direction]: Source, level: number) {
  const n = new THREE.Vector3().fromArray(direction).normalize();
  const x = new THREE.Vector3().fromArray(axis).normalize();
  const y = new THREE.Vector3().crossVectors(n, x);
  const [w, h] = size.length === 2 ? size : [size[0], size[0]];
  const center = new THREE.Vector3().fromArray(position);
  const top = center.y + (Math.abs(x.y) * w + Math.abs(y.y) * h) / 2;
  const { min, max } = WATER_VOLUME;
  const corners = [
    [min.x, min.z],
    [min.x, max.z],
    [max.x, min.z],
    [max.x, max.z],
  ];
  return top > level && corners.some(([cx, cz]) => new THREE.Vector3(cx, level, cz).sub(center).dot(n) > 0);
}

// Glossy-only lights that transmission rays do not see either.
const TRANSMISSION_INVISIBLE = ['V7 water reflection soft strip'];
/** The Cycles sunlight patch over the lounge and plunge, which the rain's overcast puts out. */
export const SUNLIGHT = 'V9 lounge patch of sunlight';

/** The glossy-only lights the reflected view can reach from the surface at `level`. */
export const bottomLights = (level = WATER_VOLUME.max.y) =>
  GLOSSY_SOURCES.filter((source) => !TRANSMISSION_INVISIBLE.includes(source[0]) && facesSurface(source, level));

export interface Exit {
  /** Where the ray leaves the surface, and its direction in the air. */
  point: THREE.Vector3;
  direction: THREE.Vector3;
  /** The part that leaves: the sides' reflectances times the surface's transmittance. */
  transmittance: number;
  /** The part the surface reflects back down. */
  reflectance: number;
  /** Meters travelled in the water. */
  path: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const sideDistance = (p: number, d: number, low: number, high: number) =>
  Math.abs(d) < 1e-6 ? Infinity : Math.max(0, ((d > 0 ? high : low) - p) / d);

/**
 * A ray in the water rising from `start` along `direction`, reflected off the sides of
 * WATER_VOLUME (fully past the critical angle, otherwise by the Fresnel reflectance: the rest
 * leaves into the tub wall) until it meets the surface at `level`, where it leaves refracted about
 * `normal`. Null when it does not rise, is totally reflected at the surface or meets too many sides.
 */
export function upwardExit(
  start: THREE.Vector3,
  direction: THREE.Vector3,
  level: number,
  normal: (x: number, z: number) => THREE.Vector3 = () => UP,
): Exit | null {
  const p = start.clone();
  const d = direction.clone().normalize();
  if (d.y <= 0) return null;
  const { min, max } = WATER_VOLUME;
  let weight = 1;
  let path = 0;
  for (let i = 0; i <= MAX_SIDES; i++) {
    const tx = sideDistance(p.x, d.x, min.x, max.x);
    const tz = sideDistance(p.z, d.z, min.z, max.z);
    const top = Math.max(0, (level - p.y) / d.y);
    if (top <= Math.min(tx, tz)) {
      p.addScaledVector(d, top);
      path += top;
      const n = normal(p.x, p.z);
      const cos = d.dot(n);
      const k = 1 - WATER_IOR ** 2 * (1 - cos * cos);
      if (cos <= 0 || k <= 0) return null;
      const reflectance = waterAirReflectance(cos);
      const out = d
        .multiplyScalar(WATER_IOR)
        .addScaledVector(n, Math.sqrt(k) - WATER_IOR * cos)
        .normalize();
      return {
        point: p,
        direction: out,
        transmittance: weight * (1 - reflectance),
        reflectance: weight * reflectance,
        path,
      };
    }
    if (i === MAX_SIDES) break;
    const alongX = tx < tz;
    p.addScaledVector(d, Math.min(tx, tz));
    path += Math.min(tx, tz);
    // SIDE_MIRROR: the water touches the wall, which takes the rest.
    weight *= SIDE_MIRROR * waterAirReflectance(Math.abs(alongX ? d.x : d.z));
    if (alongX) d.x = -d.x;
    else d.z = -d.z;
  }
  return null;
}

/** Whether a ray leaving the surface at `point` clears the tub's rim where it passes the sides. */
export function clearsRim(point: THREE.Vector3, direction: THREE.Vector3) {
  const { min, max } = WATER_VOLUME;
  const t = Math.min(
    sideDistance(point.x, direction.x, min.x, max.x),
    sideDistance(point.z, direction.z, min.z, max.z),
  );
  return !Number.isFinite(t) || point.y + direction.y * t >= RIM_HEIGHT;
}

/** How much of a ray from `origin` along `direction` meets the front of `source` (soft edged). */
export function lightCoverage(
  [, size, , , , position, axis, facing]: Source,
  origin: THREE.Vector3,
  direction: THREE.Vector3,
) {
  const n = new THREE.Vector3().fromArray(facing).normalize();
  const along = direction.dot(n);
  if (along > -1e-4) return 0;
  const center = new THREE.Vector3().fromArray(position);
  const t = center.clone().sub(origin).dot(n) / along;
  if (t <= 0 || canopyBlocks(origin, direction, t)) return 0;
  const q = origin.clone().addScaledVector(direction, t).sub(center);
  const x = new THREE.Vector3().fromArray(axis).normalize();
  const y = new THREE.Vector3().crossVectors(n, x);
  const distance =
    size.length === 2
      ? Math.max(Math.abs(q.dot(x)) / (size[0] / 2), Math.abs(q.dot(y)) / (size[1] / 2))
      : Math.hypot(q.dot(x), q.dot(y)) / (size[0] / 2);
  return 1 - THREE.MathUtils.smoothstep(distance, 1 - LIGHT_EDGE, 1 + LIGHT_EDGE);
}

/** Radiance of the bottom lights along a ray leaving the surface, `evening` 0 (Daylight) to 1 (Blue hour or
 * Night, which keeps the Blue hour powers of these lights). */
export function bottomLightRadiance(level: number, origin: THREE.Vector3, direction: THREE.Vector3, evening: number) {
  const sum = [0, 0, 0];
  if (!clearsRim(origin, direction)) return sum;
  for (const source of bottomLights(level)) {
    const coverage = lightCoverage(source, origin, direction);
    const [, size, color, dayWatts, eveningWatts] = source;
    const area = sourceArea(size);
    const day = areaRadiance(dayWatts, color, area);
    const dusk = areaRadiance(eveningWatts, color, area);
    for (let c = 0; c < 3; c++) sum[c] += coverage * (day[c] + (dusk[c] - day[c]) * evening);
  }
  return sum;
}

/** The view `view` (refracted, going down) meeting the water's bottom: its reflectance there. */
export const bottomReflectance = (view: THREE.Vector3) => waterAirReflectance(Math.abs(view.y) / view.length());

/** The view `view` reaching the floor at `floor`, reflected up at the bottom face. */
export function bottomExit(
  floor: THREE.Vector3,
  view: THREE.Vector3,
  level: number,
  normal?: (x: number, z: number) => THREE.Vector3,
) {
  const d = view.clone().normalize();
  const start = floor.clone().addScaledVector(d, (WATER_BOTTOM - floor.y) / d.y);
  return upwardExit(start, new THREE.Vector3(d.x, -d.y, d.z), level, normal);
}

/** three's L2 basis (lightprobes_pars_fragment, reflection probes' order) at unit direction `d`. */
export const shBasis = ({ x, y, z }: THREE.Vector3) => [
  0.282095,
  0.488603 * y,
  0.488603 * z,
  0.488603 * x,
  1.092548 * x * y,
  1.092548 * y * z,
  0.315392 * (3 * z * z - 1),
  1.092548 * x * z,
  0.546274 * (x * x - y * y),
];

/** Where the reflected view looks the probes up: just above the middle of the pool. */
export const PROBE_POINT = new THREE.Vector3(
  (WATER_VOLUME.min.x + WATER_VOLUME.max.x) / 2,
  WATER_VOLUME.max.y + 0.5,
  (WATER_VOLUME.min.z + WATER_VOLUME.max.z) / 2,
);

/**
 * L2 radiance coefficients (9 × rgb) of a Lambertian area light as the probes hold it, seen from
 * `point`: its front integrated over `steps`² cells. [Daylight, Blue hour].
 */
export function sourceSH(
  [, size, color, dayWatts, eveningWatts, position, axis, facing]: Source,
  point: THREE.Vector3,
  steps = 32,
) {
  const n = new THREE.Vector3().fromArray(facing).normalize();
  const x = new THREE.Vector3().fromArray(axis).normalize();
  const y = new THREE.Vector3().crossVectors(n, x);
  const [w, h] = size.length === 2 ? size : [size[0], size[0]];
  const area = sourceArea(size);
  const sums = [dayWatts, eveningWatts].map(() => Array.from({ length: 9 }, () => [0, 0, 0]));
  const radiance = [areaRadiance(dayWatts, color, area), areaRadiance(eveningWatts, color, area)];
  const cell = (w * h) / steps ** 2;
  const at = new THREE.Vector3();
  for (let i = 0; i < steps; i++)
    for (let j = 0; j < steps; j++) {
      const u = ((i + 0.5) / steps - 0.5) * w;
      const v = ((j + 0.5) / steps - 0.5) * h;
      if (size.length === 1 && Math.hypot(u, v) > w / 2) continue;
      at.fromArray(position).addScaledVector(x, u).addScaledVector(y, v).sub(point);
      const r2 = at.lengthSq();
      at.normalize();
      const cos = -at.dot(n);
      if (cos <= 0) continue;
      const solid = (cell * cos) / r2;
      const basis = shBasis(at);
      for (let s = 0; s < 2; s++)
        for (let k = 0; k < 9; k++) for (let c = 0; c < 3; c++) sums[s][k][c] += radiance[s][c] * basis[k] * solid;
    }
  return sums;
}

const f = (v: number) => v.toFixed(6);
const vec3 = (v: readonly number[]) => `vec3( ${v.map(f).join(', ')} )`;

/**
 * GLSL statements adding to `sum` the radiance of `sources` along the ray from `origin` along
 * `direction` (world, unit): each shape's front, soft edged by LIGHT_EDGE, unless the canopy is in
 * the way (suiCanopyBlocks). With `soft`, the lights in SOFT_GLOSSY are drawn with the mirror's
 * blurred profile instead (glossyLights.ts, the same power), except the sunlight patch, which stays
 * sharp. Declare `float along, t;` first;
 * needs the irradiance uniforms.
 */
export function sourcesGlsl(sources: Source[], soft = false) {
  return sources
    .map(([name, size, color, dayWatts, eveningWatts, position, axis, facing]) => {
      const n = new THREE.Vector3().fromArray(facing).normalize();
      const x = new THREE.Vector3().fromArray(axis).normalize();
      const y = new THREE.Vector3().crossVectors(n, x);
      const area = sourceArea(size);
      const half = size.length === 2 ? [size[0] / 2, size[1] / 2] : [size[0] / 2, size[0] / 2];
      const distance = size.length === 2 ? 'max( abs( q.x ), abs( q.y ) )' : 'length( q )';
      const radiance = `mix( ${vec3(areaRadiance(dayWatts, color, area))}${name === SUNLIGHT ? ' * suiOvercast.w' : ''}, ${vec3(areaRadiance(eveningWatts, color, area))}, suiIrradianceEvening )`;
      const blur = soft && name !== SUNLIGHT ? SOFT_GLOSSY[name] : undefined;
      if (blur) {
        // Measured in softUnits from the shape's inner box, as the mirror's glossyLights.ts does.
        const unit = softUnit(size);
        const inner = softInner(size);
        return `	// ${name} (blurred)
	along = dot( direction, ${vec3(n.toArray())} );
	t = dot( ${vec3(position)} - origin, ${vec3(n.toArray())} ) / min( along, -1e-4 );
	if ( along < -1e-4 && t > 0.0 ) {
		vec3 hit = origin + direction * t - ${vec3(position)};
		vec2 q = vec2( dot( hit, ${vec3(x.toArray())} ), dot( hit, ${vec3(y.toArray())} ) ) / ${f(unit)};
		float r = length( max( abs( q ) - vec2( ${f(inner[0])}, ${f(inner[1])} ), 0.0 ) );
		if ( r < ${f(blur.reach)} && ! suiCanopyBlocks( origin, direction, t ) ) sum += ${f(softScale(blur, size))} * exp( - max( 0.0, r - ${f(blur.core)} ) / ${f(blur.falloff)} ) * ${radiance};
	}
`;
      }
      return `	// ${name}
	along = dot( direction, ${vec3(n.toArray())} );
	t = dot( ${vec3(position)} - origin, ${vec3(n.toArray())} ) / min( along, -1e-4 );
	if ( along < -1e-4 && t > 0.0 ) {
		vec3 hit = origin + direction * t - ${vec3(position)};
		vec2 q = vec2( dot( hit, ${vec3(x.toArray())} ), dot( hit, ${vec3(y.toArray())} ) ) / vec2( ${f(half[0])}, ${f(half[1])} );
		if ( ${distance} < ${f(1 + LIGHT_EDGE)} && ! suiCanopyBlocks( origin, direction, t ) ) sum += ( 1.0 - smoothstep( ${f(1 - LIGHT_EDGE)}, ${f(1 + LIGHT_EDGE)}, ${distance} ) ) *
			${radiance};
	}
`;
    })
    .join('');
}

const lightsGlsl = () => sourcesGlsl(bottomLights().filter(([name]) => !BOTTOM_UNSEEN.includes(name)));

// The part of the reflection probes that only glossy rays see (the V7 strip), taken out of the
// reflected view: suiGlossyOnly( direction ) evaluates its L2 coefficients seen from PROBE_POINT.
function glossyOnlyGlsl() {
  const sums = GLOSSY_SOURCES.filter(([name]) => TRANSMISSION_INVISIBLE.includes(name))
    .map((source) => sourceSH(source, PROBE_POINT))
    .reduce((a, b) => a.map((scene, s) => scene.map((k, i) => k.map((c, j) => c + b[s][i][j]))));
  const coefficient = (i: number) =>
    `( (1.0 - suiIrradianceEvening) * ${vec3(sums[0][i])} * suiSeasonReflection[3]
      + (suiIrradianceEvening - suiIrradianceNight) * ${vec3(sums[1][i])} * suiSeasonReflection[4]
      + suiIrradianceNight * ${vec3(sums[1][i])} * suiSeasonReflection[5] )`;
  // Taken out of probes the rain dims (irradiance.ts), so it dims alike.
  return `vec3 suiGlossyOnly( vec3 n ) {
	return suiOvercast.x * ( ${coefficient(0)} * 0.282095 +
		( ${coefficient(1)} * n.y + ${coefficient(2)} * n.z + ${coefficient(3)} * n.x ) * 0.488603 +
		${coefficient(4)} * ( 1.092548 * n.x * n.y ) + ${coefficient(5)} * ( 1.092548 * n.y * n.z ) +
		${coefficient(6)} * ( 0.315392 * ( 3.0 * n.z * n.z - 1.0 ) ) + ${coefficient(7)} * ( 1.092548 * n.x * n.z ) +
		${coefficient(8)} * ( 0.546274 * ( n.x * n.x - n.y * n.y ) ) );
}`;
}

/**
 * GLSL (after lights_pars_begin, for materials with SUI_WATER_BOTTOM): the radiance the floor's
 * view reflects up at the water's bottom, given the view `d` (refracted, going down) at the floor
 * point and the floor's color; w is the reflectance there. Mirrors bottomExit, upwardExit,
 * clearsRim and bottomLightRadiance. The surface is at SUI_REFRACTION.
 */
export function bottomGlsl() {
  const { min, max } = WATER_VOLUME;
  const box = (v: THREE.Vector3) => `vec2( ${f(v.x)}, ${f(v.z)} )`;
  return /* glsl */ `
#if defined( SUI_WATER_BOTTOM ) && defined( SUI_REFRACTION ) && defined( SUI_REFLECTION )
${FBM_GLSL}
${WATER_BUMP_GLSL}
${CANOPY_GLSL}
float suiSideDistance( vec2 p, vec2 d ) {
	vec2 wall = mix( ${box(min)}, ${box(max)}, step( 0.0, d ) );
	vec2 t = max( ( wall - p ) / ( sign( d ) * max( abs( d ), vec2( 1e-6 ) ) ), 0.0 );
	t = mix( vec2( 1e6 ), t, step( 1e-6, abs( d ) ) );
	return min( t.x, t.y );
}
vec3 suiBottomLights( vec3 origin, vec3 direction ) {
	vec3 sum = vec3( 0.0 );
	float clear = smoothstep( ${f(RIM_HEIGHT - BOTTOM_RIM_FADE[0])}, ${f(RIM_HEIGHT + BOTTOM_RIM_FADE[1])}, origin.y + direction.y * suiSideDistance( origin.xz, direction.xz ) );
	if ( clear <= 0.0 ) return sum;
	float along;
	float t;
${lightsGlsl()}	return ${f(BOTTOM_LIGHT_VIEW)} * clear * sum;
}
${glossyOnlyGlsl()}
// The view going down at point, reflected up at the bottom about the normal bottom (or its bumped
// self when bumped) and followed off the sides to where it leaves the surface (about the wave
// normal, bumped when bumped): there p, the direction it leaves along, n, the side reflectances'
// product, the path in the water and the surface's reflectance. False when it does not leave.
bool suiBottomTrace( vec3 point, vec3 d, vec3 bottom, bool bumped, float footprint, out vec3 p, out vec3 leaving, out vec3 n, out float weight, out float path, out float surface ) {
	p = point + d * ( ( ${f(WATER_BOTTOM)} - point.y ) / d.y );
	leaving = n = vec3( 0.0, 1.0, 0.0 );
	weight = 1.0;
	path = 0.0;
	surface = 1.0;
	// The bottom face has the same bumped material.
	d = reflect( d, bumped ? suiWaterBump( p, bottom, footprint ) : normalize( bottom ) );
	if ( d.y <= 0.0 ) return false;
	for ( int i = 0; i <= ${MAX_SIDES}; i ++ ) {
		vec2 wall = mix( ${box(min)}, ${box(max)}, step( 0.0, d.xz ) );
		vec2 t = mix( vec2( 1e6 ), max( ( wall - p.xz ) / ( sign( d.xz ) * max( abs( d.xz ), vec2( 1e-6 ) ) ), 0.0 ), step( 1e-6, abs( d.xz ) ) );
		float top = max( 0.0, ( float( SUI_REFRACTION ) - p.y ) / d.y );
		if ( top <= min( t.x, t.y ) ) {
			p += d * top;
			path += top;
			n = suiWaveNormal( p.xz, suiWaterTime );
			if ( bumped ) n = suiWaterBump( p, n, footprint );
			float cosine = dot( d, n );
			leaving = refract( d, - n, ${f(WATER_IOR)} );
			if ( cosine <= 0.0 || dot( leaving, leaving ) == 0.0 ) return false;
			surface = suiWaterAirReflectance( cosine );
			leaving = normalize( leaving );
			return true;
		}
		if ( i == ${MAX_SIDES} ) return false;
		bool alongX = t.x < t.y;
		p += d * min( t.x, t.y );
		path += min( t.x, t.y );
		weight *= ${f(SIDE_MIRROR)} * suiWaterAirReflectance( abs( alongX ? d.x : d.z ) );
		if ( alongX ) d.x = - d.x;
		else d.z = - d.z;
	}
	return false;
}
// view is the camera's view toward the fragment's image and entryBump whether it enters the water
// there (not for mirrored images); d is the smooth refracted view.
vec4 suiBottomReflection( vec3 point, vec3 d, vec3 view, bool entryBump, vec3 floorColor, float footprint, mat3 dx, mat3 dy ) {
	d = normalize( d );
	float reflectance = suiWaterAirReflectance( - d.y );
	vec3 p, leaving, n;
	float weight, path, surface;
	if ( ! suiBottomTrace( point, d, vec3( 0.0, - 1.0, 0.0 ), false, footprint, p, leaving, n, weight, path, surface ) ) return vec4( vec3( 0.0 ), reflectance );
	vec3 through = ${vec3(WATER_TINT)} * exp( - ${vec3(WATER_ABSORPTION)} * path );
	vec3 probes = max( suiReflection( p + n * 0.02, n, leaving, 0.018, false, false ) - suiGlossyOnly( leaving ), 0.0 );
	vec3 up = weight * ( ( 1.0 - surface ) * through * probes + surface * floorColor * exp( - ${vec3(WATER_ABSORPTION)} * path ) );
#ifdef SUI_SIDE_IMAGE
	// Not in the source: the sides' images leave the lights out (see BOTTOM_LIGHT_VIEW).
	return vec4( up, reflectance );
#endif
	vec3 lights = weight * ( 1.0 - surface ) * through * suiBottomLights( p, leaving );
	// The bump turns the view by about a hundredth of a radian at most, so it is followed only where
	// that can change which light the view meets: where the smooth view, reflected about the bottom
	// tilted by BUMP_REACH four ways, sees the lights differently (near a light's edge, the rim
	// or canopy that hides it or where the path turns off another side). The probes are too smooth to change
	// with it.
	bool near = false;
	vec3 q, l, m;
	float w, s, r;
	for ( int k = 0; k < 4; k ++ ) {
		vec2 tilt = ${f(BUMP_REACH)} * vec2( k == 0 ? 1.0 : k == 1 ? - 1.0 : 0.0, k == 2 ? 1.0 : k == 3 ? - 1.0 : 0.0 );
		vec3 seen = suiBottomTrace( point, d, vec3( tilt.x, - 1.0, tilt.y ), false, footprint, q, l, m, w, s, r ) ? suiBottomLights( q, l ) : vec3( 0.0 );
		vec3 base = suiBottomLights( p, leaving );
		near = near || any( greaterThan( abs( seen - base ), ${f(BUMP_NEAR_CHANGE)} * max( seen, base ) + 1e-5 ) );
	}
	if ( near ) {
		// Integrate the light boundary over this pixel, including the canopy and fine bump.
		// The inputs' derivatives are taken before this divergent branch. Four fixed quarter-pixel
		// samples keep the filter tied to resolution rather than blurring by a world-space radius.
		lights = vec3( 0.0 );
		for ( int sampleIndex = 0; sampleIndex < 4; sampleIndex ++ ) {
			vec2 offset = vec2( sampleIndex < 2 ? - 0.25 : 0.25, sampleIndex == 0 || sampleIndex == 2 ? - 0.25 : 0.25 );
			vec3 samplePoint = point + dx[ 0 ] * offset.x + dy[ 0 ] * offset.y;
			vec3 bent = normalize( d + dx[ 1 ] * offset.x + dy[ 1 ] * offset.y );
			if ( entryBump ) {
				vec3 sampleView = normalize( view + dx[ 2 ] * offset.x + dy[ 2 ] * offset.y );
				vec3 entry = cameraPosition + sampleView * ( ( cameraPosition.y - float( SUI_REFRACTION ) ) / max( - sampleView.y, 1e-4 ) );
				vec3 r = refract( sampleView, suiWaterBump( entry, suiWaveNormal( entry.xz, suiWaterTime ), footprint ), ${f(1 / WATER_IOR)} );
				if ( r.y < 0.0 ) bent = normalize( r );
			}
			if ( suiBottomTrace( samplePoint, bent, vec3( 0.0, - 1.0, 0.0 ), true, footprint, p, leaving, n, weight, path, surface ) )
				lights += 0.25 * weight * ( 1.0 - surface ) * ${vec3(WATER_TINT)} * exp( - ${vec3(WATER_ABSORPTION)} * path ) * suiBottomLights( p, leaving );
		}
	}
	return vec4( up + lights, reflectance );
}
#endif
`;
}

// Opaque_fragment, before the view tint of refraction.ts: the floor under the water's bottom is
// seen through it and the reflection is added. suiWetView is the refracted view there
// (refraction.ts), zero for fragments not seen through the water. The foot of the tub walls just
// behind the sides counts as floor: their mirrored images meet the floor's along the corners.
// Mirrored images (their view already turned at a side) enter through the smooth surface.
const BLEND = /* glsl */ `
#if defined( SUI_WATER_BOTTOM ) && defined( SUI_REFRACTION ) && defined( SUI_REFLECTION )
float suiFootprint = length( fwidth( suiWorldPosition.xz ) );
vec3 suiBottomView = normalize( vSuiImage - cameraPosition );
mat3 suiBottomDx = mat3( dFdx( suiWorldPosition ), dFdx( suiWetView ), dFdx( suiBottomView ) );
mat3 suiBottomDy = mat3( dFdy( suiWorldPosition ), dFdy( suiWetView ), dFdy( suiBottomView ) );
#ifdef SUI_SIDE_IMAGE
bool suiEntryBump = false;
#else
bool suiEntryBump = true;
#endif
if ( suiWetView.y < 0.0 && suiWorldPosition.y < ${f(WATER_BOTTOM)} && all( greaterThan( suiWorldPosition.xz, vec2( ${f(WATER_VOLUME.min.x - SIDE_WALL_LAYER)}, ${f(WATER_VOLUME.min.z - SIDE_WALL_LAYER)} ) ) ) && all( lessThan( suiWorldPosition.xz, vec2( ${f(WATER_VOLUME.max.x + SIDE_WALL_LAYER)}, ${f(WATER_VOLUME.max.z + SIDE_WALL_LAYER)} ) ) ) ) {
	vec4 suiBottom = suiBottomReflection( suiWorldPosition, suiWetView, suiBottomView, suiEntryBump, gl_FragColor.rgb, suiFootprint, suiBottomDx, suiBottomDy );
	gl_FragColor.rgb = ( 1.0 - suiBottom.a ) * ${vec3(WATER_TINT)} * gl_FragColor.rgb + suiBottom.a * suiBottom.rgb;
}
#endif
`;

/**
 * Marks the materials of `root` drawn through the water (SUI_REFRACTION) that have triangles
 * under the water's bottom (the pool floor). Returns their number.
 */
export function applyWaterBottom(root: THREE.Object3D) {
  const materials = new Set<THREE.Material>();
  const a = new THREE.Vector3();
  const { min, max } = WATER_VOLUME;
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !object.visible) return;
    const list: THREE.Material[] = Array.isArray(object.material) ? object.material : [object.material];
    const position = object.geometry.getAttribute('position');
    if (!position) return;
    const groups = object.geometry.groups.length
      ? object.geometry.groups
      : [{ start: 0, count: Infinity, materialIndex: 0 }];
    const index = object.geometry.index;
    for (const group of groups) {
      const material = list[group.materialIndex ?? 0];
      if (!(material instanceof THREE.MeshStandardMaterial) || material.defines?.SUI_REFRACTION === undefined) continue;
      if (materials.has(material)) continue;
      const end = Math.min(group.start + group.count, index ? index.count : position.count);
      for (let i = group.start; i < end; i++) {
        a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(object.matrixWorld);
        const m = SIDE_WALL_LAYER;
        if (a.y < min.y && a.x > min.x - m && a.x < max.x + m && a.z > min.z - m && a.z < max.z + m) {
          materials.add(material);
          break;
        }
      }
    }
  });
  for (const material of materials) {
    material.defines = { ...material.defines, SUI_WATER_BOTTOM: '' };
    material.needsUpdate = true;
  }
  return materials.size;
}

// The highlights of V9 and the lounge dusk fill on the pool floor. No browser light reaches the
// floor under the water (lighting.ts DRY_ONLY): their diffuse light comes refracted and is in the
// water probes, whose reflection leaves both lights out (they draw their own highlights). The
// floor lies in the air below the water's flat bottom, so with a flat surface the light reaches it
// along its direction in the air and the view leaves the bottom along the camera ray (parallel
// faces): the spot light's own specular, with the view refracted out of the bottom and the light
// passing both faces ((1 − R)², the transmission color twice) and the water between.
//
// In Cycles these paths are clamped. The floor is the third bounce from the camera, Russian
// roulette amplifies the few paths that survive the dim tile gloss, and nearly every sample that
// reaches V9 exceeds the source's indirect clamp of 10 (RGB sum): the V9 highlight seen through
// the water is 0.138 of the one on the dry floor at clamp 10, 0.40 at 30 and 1.09 at 100
// (docs/3d-qa/water-floor-highlight). Samples are scaled down by 10 / (WET_SAMPLE_WEIGHT × RGB
// sum of the light's radiance); for V9 that leaves 0.17, the dusk fill's samples stay below it.
// The disk's size widens the highlight: GGX α'² = α² + DISK_WIDENING (r/d)² matches three's
// BRDF integrated over the V9 disk within 5% (a point light peaks 14% too high).

/** The source scenes' indirect sample clamp (Cycles, RGB sum). */
const SOURCE_CLAMP = 10;
/** Fitted: the RGB sum of a clamped floor sample per unit RGB sum of the light's radiance. */
export const WET_SAMPLE_WEIGHT = 0.0967;
/** Widening of the GGX α² by the light disk's angular radius r/d. */
export const DISK_WIDENING = 0.25;
/**
 * Not in the source, as drawn only (the reference functions keep the source's): the floor highlights'
 * share, and the width (m) inside the water's outline over which a path's exit fades instead of
 * being cut. At dusk the lounge fill's highlight lay on the floor as a flat cream slab, brighter than
 * anything around it, its edge along the coping's cut-off stepping with the waves. By day the
 * sunlight patch's lay around its image in the mirror as a pale ring a meter across.
 */
export const WET_HIGHLIGHT_VIEW: Record<string, number> = { [SUNLIGHT]: 0.15, 'V10 lounge dusk fill': 0.6 };
/**
 * Not in the source, as drawn only (bottomLightRadiance keeps the source's): the share of the lights
 * the bottom's reflected view sees, the heights (m) below and above the rim over which a view
 * leaving past a side fades instead of being cut, and the relative change of the light seen by a
 * tilted trace that sends a pixel to the bumped quarter-pixel trace. At dusk the lounge fill lay on
 * the floor as a cream triangle cut sharp by the rim, the brightest thing in the scene (most of it
 * the water's mirror, glossyLights.ts MIRROR_VIEW). The lights stay sharp here: blurred, they reach
 * 2.7 radii, the canopy is tested over that many more pixels and the plunge drew about 8% slower.
 * The sides' images (refraction.ts SUI_SIDE_IMAGE) leave these lights out altogether: they enter
 * through the smooth surface, so the bump that frays the lights' edges elsewhere is missing there,
 * and at dusk the lounge lights lay in the far wall's image as green quads with sharp edges
 * (docs/3d-qa/plunge-side-lights/). The floor highlights (WET_HIGHLIGHT_VIEW) stay.
 */
export const BOTTOM_LIGHT_VIEW = 0.45;
/**
 * Not in the source, as drawn only: lights left out of this view. By day the sunlight patch (V9) lay
 * in it as a second pale disk with a torn edge beside its image in the mirror; at 0.05 the outline
 * still showed. Its highlight on the floor stays.
 */
export const BOTTOM_UNSEEN = [SUNLIGHT];
export const BOTTOM_RIM_FADE = [0.03, 0.18];
export const BUMP_NEAR_CHANGE = 0.2;
export const WET_EXIT_FADE = 0.05;
const WET_GLOSS_LIGHTS = [SUNLIGHT, 'V10 lounge dusk fill'];

/** The lights that highlight the pool floor: position, disk radius and the clamp's scale. */
export const wetGlossLights = () =>
  GLOSSY_SOURCES.filter(([name]) => WET_GLOSS_LIGHTS.includes(name)).map(
    ([name, size, color, dayWatts, eveningWatts, position]) => {
      const radiance = areaRadiance(Math.max(dayWatts, eveningWatts), color, sourceArea(size));
      const sum = radiance[0] + radiance[1] + radiance[2];
      return { name, position, radius: size[0] / 2, scale: Math.min(1, SOURCE_CLAMP / (WET_SAMPLE_WEIGHT * sum)) };
    },
  );

/** The part of a light arriving from `toLight` (unit, rising) that crosses the water to the floor. */
export function lightThroughWater(toLight: THREE.Vector3, level = WATER_VOLUME.max.y) {
  const cos = Math.sqrt(1 - (1 - toLight.y ** 2) / WATER_IOR ** 2);
  const pass = (1 - waterAirReflectance(cos)) ** 2;
  return WATER_TINT.map(
    (tint, i) => pass * tint * tint * Math.exp((-WATER_ABSORPTION[i] * (level - WATER_BOTTOM)) / cos),
  );
}

// The highlights' shadows. The light reaches the floor refracted: from the tile it rises along its
// direction in the air through the 1.3 cm gap, much steeper through the water, and on along the
// same direction again above the surface. The straight line from the floor to the lounge dusk fill
// runs under the far coping, so its shadow at the floor removed 85% of that highlight inside the
// dusk disks, where in Cycles it makes a fifth of their light and shows the tiles' joints and a
// brighter middle (docs/3d-qa/water-bottom-gloss). Under the water the spot lights' shadows (used
// by nothing but these highlights there) are looked up where the refracted path to the light
// leaves the surface; a path that meets a side of the water first does not reach the light.
// The floor is told by its own height: the shadows' normal offset (1.5 cm for the dusk fill) lifts
// the tiles' tops over the water's bottom.

/** Horizontal run from a floor point to where the refracted path to the light leaves the surface. */
export function wetExitRun(floorY: number, toLight: THREE.Vector3, level = WATER_VOLUME.max.y) {
  const d = toLight.clone().normalize();
  const sine = Math.hypot(d.x, d.z);
  const water = sine / WATER_IOR;
  return ((WATER_BOTTOM - floorY) * sine) / d.y + ((level - WATER_BOTTOM) * water) / Math.sqrt(1 - water * water);
}

// The highlights' images in the water's sides. From much of the floor the lights' own highlight
// points away from the viewer, but their paths reflecting off a side (in Cycles the flat side of
// the water, air behind, fully reflecting past the critical angle) reach it from the other side:
// in the evening views the near half of the dusk disks, seen straight down, gets its tile gloss
// only this way (docs/3d-qa/water-gloss-capture). Unfolded, such a path is the refracted one from
// the floor's image in the side; per light the side across each axis from it.

/**
 * The light at `source` reaching the floor point `point` off the side across axis `axis` (0 x,
 * 1 z; the side away from the light): the light's direction at the floor (air, unit, rising) and
 * the side's reflectance, or null when the path leaves the surface before the side, outside the
 * water or then under the coping. The air direction solves the refracted path (the straight line
 * from the image rises well above it); mirrored by suiWetImage.
 */
export function wetImage(source: THREE.Vector3, point: THREE.Vector3, axis: 0 | 1, level = WATER_VOLUME.max.y) {
  const { min, max } = WATER_VOLUME;
  const k = axis === 0 ? 'x' : 'z';
  const plane = source[k] > point[k] ? min[k] : max[k];
  const image = point.clone();
  image[k] = 2 * plane - point[k];
  const across = new THREE.Vector2(source.x - image.x, source.z - image.z);
  const distance = across.length();
  const gap = WATER_BOTTOM - point.y,
    depth = level - WATER_BOTTOM,
    above = source.y - level;
  if (above <= 0 || distance < 1e-6) return null;
  let s = distance / Math.hypot(distance, source.y - point.y);
  for (let n = 0; n < 4; n++) {
    const c2 = 1 - s * s,
      w = s / WATER_IOR,
      w2 = 1 - w * w;
    const value = ((gap + above) * s) / Math.sqrt(c2) + (depth * w) / Math.sqrt(w2) - distance;
    const slope = (gap + above) / (c2 * Math.sqrt(c2)) + depth / (WATER_IOR * w2 * Math.sqrt(w2));
    s = Math.min(Math.max(s - value / slope, 0), 0.9999);
  }
  const unit = across.divideScalar(distance);
  const toLight = new THREE.Vector3(unit.x * s, Math.sqrt(1 - s * s), unit.y * s);
  const run = wetExitRun(point.y, toLight, level);
  const exit = new THREE.Vector2(image.x + unit.x * run, image.z + unit.y * run);
  const e = axis === 0 ? exit.x : exit.y;
  if ((e - plane) * (source[k] - plane) <= 0 || exit.x < min.x || exit.x > max.x || exit.y < min.z || exit.y > max.z)
    return null;
  if (!clearsRim(new THREE.Vector3(exit.x, level, exit.y), toLight)) return null;
  const reflectance = SIDE_MIRROR * waterAirReflectance(Math.abs(toLight[k]) / WATER_IOR);
  toLight[k] = -toLight[k];
  return { toLight, reflectance };
}

/** The position of a spot light from its shadow matrix: the point its x, y and w rows map to 0. */
export function shadowSource(matrix: THREE.Matrix4) {
  const e = matrix.elements;
  const row = (r: number) => [new THREE.Vector3(e[r], e[4 + r], e[8 + r]), e[12 + r]] as const;
  const [[a, aw], [b, bw], [c, cw]] = [row(0), row(1), row(3)];
  const bc = new THREE.Vector3().crossVectors(b, c);
  const ca = new THREE.Vector3().crossVectors(c, a);
  const ab = new THREE.Vector3().crossVectors(a, b);
  const determinant = a.dot(bc);
  return bc
    .multiplyScalar(aw)
    .addScaledVector(ca, bw)
    .addScaledVector(ab, cw)
    .multiplyScalar(-1 / determinant);
}

function wetExitGlsl() {
  return /* glsl */ `
float suiWetExitRun( const in float floorY, const in vec3 toLight ) {
	float sine = length( toLight.xz );
	float water = sine / ${f(WATER_IOR)};
	return ( ${f(WATER_BOTTOM)} - floorY ) * sine / toLight.y + ( float( SUI_REFRACTION ) - ${f(WATER_BOTTOM)} ) * water / sqrt( 1.0 - water * water );
}
`;
}

/** GLSL (shadowmap_pars_vertex): suiWetShadowPoint moves a floor point to its path's exit. */
export function wetShadowGlsl() {
  const { min, max } = WATER_VOLUME;
  const m = SIDE_WALL_LAYER;
  return /* glsl */ `
#if defined( SUI_WATER_BOTTOM ) && defined( SUI_REFRACTION ) && NUM_SPOT_LIGHT_COORDS > 0
${wetExitGlsl()}
vec4 suiWetShadowPoint( const in vec4 point, const in vec4 biased, const in mat4 matrix ) {
	if ( point.y >= ${f(WATER_BOTTOM)} || any( lessThan( point.xz, vec2( ${f(min.x - m)}, ${f(min.z - m)} ) ) ) || any( greaterThan( point.xz, vec2( ${f(max.x + m)}, ${f(max.z + m)} ) ) ) ) return biased;
	vec4 a = vec4( matrix[ 0 ][ 0 ], matrix[ 1 ][ 0 ], matrix[ 2 ][ 0 ], matrix[ 3 ][ 0 ] );
	vec4 b = vec4( matrix[ 0 ][ 1 ], matrix[ 1 ][ 1 ], matrix[ 2 ][ 1 ], matrix[ 3 ][ 1 ] );
	vec4 c = vec4( matrix[ 0 ][ 3 ], matrix[ 1 ][ 3 ], matrix[ 2 ][ 3 ], matrix[ 3 ][ 3 ] );
	vec3 bc = cross( b.xyz, c.xyz );
	float determinant = dot( a.xyz, bc );
	if ( abs( determinant ) < 1e-12 ) return biased;
	vec3 source = - ( a.w * bc + b.w * cross( c.xyz, a.xyz ) + c.w * cross( a.xyz, b.xyz ) ) / determinant;
	vec3 toLight = normalize( source - point.xyz );
	float sine = length( toLight.xz );
	if ( toLight.y <= 0.0 || sine < 1e-6 ) return biased;
	vec2 exit = point.xz + toLight.xz / sine * suiWetExitRun( point.y, toLight );
	return vec4( exit.x, float( SUI_REFRACTION ), exit.y, 1.0 );
}
#endif
`;
}

/**
 * GLSL (lights_physical_pars_fragment): suiWetLight tells which of wetGlossLights() a spot light
 * at a view-space position is (−1 for none); suiWetSpecular adds light `index`'s highlight
 * (its color and view-space direction from the spot lights' loop) to the floor below the water.
 */
export function wetSpecularGlsl() {
  const lights = wetGlossLights();
  const pick = (values: string[]) => values.reduceRight((rest, value, i) => `index == ${i} ? ${value} : ${rest}`);
  const { min, max } = WATER_VOLUME;
  const m = SIDE_WALL_LAYER;
  return /* glsl */ `
#if defined( SUI_WATER_BOTTOM ) && defined( SUI_REFRACTION )
${wetExitGlsl()}
int suiWetLight( const in vec3 lightPosition ) {
	vec3 source = ( ( vec4( lightPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
${lights
  .map(
    ({ name, position }, i) => `	if ( distance( source, ${vec3(position)} ) < 0.05 ) return ${i}; // ${name}
`,
  )
  .join('')}	return - 1;
}
// The light's image in the side of the water across \`axis\` (0 x, 1 z) from it: the path from the
// floor rises to that side under the water, reflects there (fully past the critical angle) and
// goes on to the light. Unfolded, it is the straight path from the floor's image in the side.
// Returns false when it leaves the surface before the side, outside the water or then under the
// coping (the images have no shadow lookup). \`image\` is the floor's image in the side, \`toLight\`
// the light's direction at the floor (turned back from the image's) and \`reflectance\` the side's
// Fresnel reflectance.
bool suiWetImage( const in int axis, const in vec3 source, const in vec3 point, out vec3 image, out vec3 toLight, out float reflectance ) {
	if ( point.y >= ${f(WATER_BOTTOM)} || any( lessThan( point.xz, vec2( ${f(min.x - m)}, ${f(min.z - m)} ) ) ) || any( greaterThan( point.xz, vec2( ${f(max.x + m)}, ${f(max.z + m)} ) ) ) ) return false;
	vec2 low = vec2( ${f(min.x)}, ${f(min.z)} ), high = vec2( ${f(max.x)}, ${f(max.z)} );
	float light = axis == 0 ? source.x : source.z;
	float plane = light > ( axis == 0 ? point.x : point.z ) ? ( axis == 0 ? low.x : low.y ) : ( axis == 0 ? high.x : high.y );
	image = point;
	if ( axis == 0 ) image.x = 2.0 * plane - point.x;
	else image.z = 2.0 * plane - point.z;
	// The image lies far across the water from the light, where the straight line rises well above
	// the refracted path: solve for the path's air direction (sine s) instead, its horizontal runs
	// through the gap, the water and above the surface adding up to the distance (Newton from the
	// straight line's sine).
	vec2 across = source.xz - image.xz;
	float distance = length( across );
	float gap = ${f(WATER_BOTTOM)} - point.y, depth = float( SUI_REFRACTION ) - ${f(WATER_BOTTOM)}, above = source.y - float( SUI_REFRACTION );
	if ( above <= 0.0 || distance < 1e-6 ) return false;
	float s = distance / length( vec2( distance, source.y - point.y ) );
	for ( int k = 0; k < 4; k ++ ) {
		float c2 = 1.0 - s * s, w = s / ${f(WATER_IOR)}, w2 = 1.0 - w * w;
		float value = ( gap + above ) * s / sqrt( c2 ) + depth * w / sqrt( w2 ) - distance;
		float slope = ( gap + above ) / ( c2 * sqrt( c2 ) ) + depth / ( ${f(WATER_IOR)} * w2 * sqrt( w2 ) );
		s = clamp( s - value / slope, 0.0, 0.9999 );
	}
	vec2 unit = across / distance;
	toLight = vec3( unit.x * s, sqrt( 1.0 - s * s ), unit.y * s );
	vec2 run = image.xz + unit * suiWetExitRun( point.y, toLight );
	float beyond = ( ( axis == 0 ? run.x : run.y ) - plane ) * ( light - plane );
	if ( beyond <= 0.0 || any( lessThan( run, low ) ) || any( greaterThan( run, high ) ) ) return false;
	// On from the exit toward the light, the path must pass over the coping (no shadow lookup).
	vec2 wall = mix( low, high, step( 0.0, unit ) );
	vec2 reach = mix( vec2( 1e6 ), max( ( wall - run ) / ( sign( unit ) * max( abs( unit ), vec2( 1e-6 ) ) ), 0.0 ), step( 1e-6, abs( unit ) ) );
	if ( float( SUI_REFRACTION ) + min( reach.x, reach.y ) * toLight.y / s < ${f(RIM_HEIGHT)} ) return false;
	reflectance = ${f(SIDE_MIRROR)} * suiWaterAirReflectance( abs( axis == 0 ? toLight.x : toLight.z ) / ${f(WATER_IOR)} );
	if ( axis == 0 ) toLight.x = - toLight.x;
	else toLight.z = - toLight.z;
	return true;
}
// \`image\`: the light's direction is from its image in a side (suiWetImage), which has checked the exit.
void suiWetSpecular( const in int index, const in vec3 color, const in vec3 lightDirection, const in vec3 point, const in vec3 wetView, const in vec3 normal, const in PhysicalMaterial material, const in bool image, inout ReflectedLight reflectedLight ) {
	if ( color == vec3( 0.0 ) || wetView.y >= 0.0 || point.y >= ${f(WATER_BOTTOM)} || any( lessThan( point.xz, vec2( ${f(min.x - m)}, ${f(min.z - m)} ) ) ) || any( greaterThan( point.xz, vec2( ${f(max.x + m)}, ${f(max.z + m)} ) ) ) ) return;
	vec3 toLight = inverseTransformDirection( lightDirection, viewMatrix );
	if ( toLight.y <= 0.0 ) return;
	float sine = length( toLight.xz );
	vec2 exit = point.xz + toLight.xz / max( sine, 1e-6 ) * suiWetExitRun( point.y, toLight );
	vec2 inside = min( exit - vec2( ${f(min.x)}, ${f(min.z)} ), vec2( ${f(max.x)}, ${f(max.z)} ) - exit );
	float fade = image ? 1.0 : smoothstep( 0.0, ${f(WET_EXIT_FADE)}, min( inside.x, inside.y ) );
	if ( fade <= 0.0 ) return;
	float cosine = sqrt( 1.0 - ( 1.0 - toLight.y * toLight.y ) / ${f(WATER_IOR ** 2)} );
	float pass = 1.0 - suiWaterAirReflectance( cosine );
	vec3 through = pass * pass * ${vec3(WATER_TINT.map((t) => t * t))} * exp( - ${vec3(WATER_ABSORPTION)} * ( float( SUI_REFRACTION ) - ${f(WATER_BOTTOM)} ) / cosine );
	vec3 below = refract( normalize( wetView ), vec3( 0.0, 1.0, 0.0 ), ${f(WATER_IOR)} );
	if ( dot( below, below ) == 0.0 ) return;
	vec3 viewDir = normalize( ( viewMatrix * vec4( - below, 0.0 ) ).xyz );
	vec3 source = ${pick(lights.map(({ position }) => vec3(position)))};
	float spread = ( ${pick(lights.map(({ radius }) => f(radius)))} ) / distance( source, point );
	float alpha = pow2( material.roughness );
	PhysicalMaterial disk = material;
	disk.roughness = sqrt( sqrt( alpha * alpha + ${f(DISK_WIDENING)} * spread * spread ) );
	reflectedLight.directSpecular += fade * saturate( dot( normal, lightDirection ) ) * color * through * ( ${pick(lights.map(({ name, scale }) => f(scale * WET_HIGHLIGHT_VIEW[name])))} ) *
		BRDF_GGX( lightDirection, viewDir, normal, disk ) * material.multiScatteringCompensation;
}
#endif
`;
}

// The spot lights' loop of lights_fragment_begin after lighting.ts: under the water it only keeps
// the color and direction of the lights in wetGlossLights(), whose highlights on the floor are
// added after the loop (one BRDF each, not one per unrolled spot light).
const WET = 'defined( SUI_WATER_BOTTOM ) && defined( SUI_REFRACTION )';
const SPOT_DRY = DRY_ONLY + DIRECT_CALL;
const SPOT_WET = `${SPOT_DRY}
		#if ${WET}
		else {
			int suiWet = suiWetLight( spotLight.position );
			if ( suiWet == 0 ) { suiWetColor0 = directLight.color; suiWetDirection0 = directLight.direction; suiWetSpot0 = UNROLLED_LOOP_INDEX; }
			else if ( suiWet == 1 ) { suiWetColor1 = directLight.color; suiWetDirection1 = directLight.direction; suiWetSpot1 = UNROLLED_LOOP_INDEX; }
		}
		#endif`;
const WET_BEFORE = `#if ${WET}
vec3 suiWetColor0 = vec3( 0.0 ), suiWetDirection0 = vec3( 0.0 ), suiWetColor1 = vec3( 0.0 ), suiWetDirection1 = vec3( 0.0 );
// The spot lights' indices, for their images in the sides after the loop (suiWetImage).
int suiWetSpot0 = - 1, suiWetSpot1 = - 1;
#endif
`;
const WET_AFTER = `#if ${WET} && ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )
if ( suiUnderwater ) {
	suiWetSpecular( 0, suiWetColor0, suiWetDirection0, suiWorldPosition, suiWetView, geometryNormal, material, false, reflectedLight );
	suiWetSpecular( 1, suiWetColor1, suiWetDirection1, suiWorldPosition, suiWetView, geometryNormal, material, false, reflectedLight );
	// Their images in the x and z sides, once for all spot lights (not in the unrolled loop).
	for ( int suiLight = 0; suiLight < 2; suiLight ++ ) {
		int suiSpot = suiLight == 0 ? suiWetSpot0 : suiWetSpot1;
		if ( suiSpot < 0 ) continue;
		SpotLight suiSpotLight = spotLights[ suiSpot ];
		// V9 is off at dusk and night, the dusk fill by day.
		if ( suiSpotLight.color == vec3( 0.0 ) ) continue;
		vec3 suiSource = ( ( vec4( suiSpotLight.position, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
		for ( int suiAxis = 0; suiAxis < 2; suiAxis ++ ) {
			vec3 suiImage, suiToLight;
			float suiReflectance;
			if ( ! suiWetImage( suiAxis, suiSource, suiWorldPosition, suiImage, suiToLight, suiReflectance ) ) continue;
			IncidentLight suiImageLight;
			getSpotLightInfo( suiSpotLight, ( viewMatrix * vec4( suiImage, 1.0 ) ).xyz, suiImageLight );
			if ( suiImageLight.visible )
				suiWetSpecular( suiLight, suiImageLight.color * suiReflectance, normalize( ( viewMatrix * vec4( suiToLight, 0.0 ) ).xyz ), suiWorldPosition, suiWetView, geometryNormal, material, true, reflectedLight );
		}
	}
}
#endif
`;

// The spot lights' shadow coordinates of shadowmap_vertex, at the path's exit under the water.
const SPOT_COORD = 'vSpotLightCoord[ i ] = spotLightMatrix[ i ] * shadowWorldPosition;';
const WET_COORD = `#if ${WET}
		vSpotLightCoord[ i ] = spotLightMatrix[ i ] * suiWetShadowPoint( worldPosition, shadowWorldPosition, spotLightMatrix[ i ] );
		#else
		${SPOT_COORD}
		#endif`;

// three 0.186 is pinned; refraction.ts has added the view tint and lighting.ts DRY_ONLY.
if (!THREE.ShaderChunk.lights_pars_begin.includes('suiBottomReflection')) {
  const opaque = THREE.ShaderChunk.opaque_fragment;
  const at = opaque.indexOf(VIEW_TINT);
  const begin = THREE.ShaderChunk.lights_fragment_begin;
  const start = begin.indexOf(SPOT_START);
  const spot = begin.indexOf(SPOT_DRY, start);
  const after = begin.indexOf(DIRECTIONAL_START);
  if (
    at < 0 ||
    start < 0 ||
    spot < 0 ||
    after < spot ||
    THREE.ShaderChunk.shadowmap_vertex.split(SPOT_COORD).length !== 2 ||
    !begin.includes('suiWorldPosition') ||
    wetGlossLights().length !== 2
  )
    throw new Error('three shader chunks changed; update waterBottom.ts');
  THREE.ShaderChunk.lights_pars_begin += bottomGlsl();
  THREE.ShaderChunk.lights_physical_pars_fragment += wetSpecularGlsl();
  THREE.ShaderChunk.shadowmap_pars_vertex += wetShadowGlsl();
  THREE.ShaderChunk.shadowmap_vertex = THREE.ShaderChunk.shadowmap_vertex.replace(SPOT_COORD, WET_COORD);
  THREE.ShaderChunk.lights_fragment_begin =
    begin.slice(0, start) +
    WET_BEFORE +
    begin.slice(start, spot) +
    SPOT_WET +
    begin.slice(spot + SPOT_DRY.length, after) +
    WET_AFTER +
    begin.slice(after);
  THREE.ShaderChunk.opaque_fragment = opaque.slice(0, at) + BLEND + opaque.slice(at);
}
