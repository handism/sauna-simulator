import * as THREE from 'three';
// Patches lights_fragment_begin first (suiWorldPosition, suiInterior, suiUnderwater).
import './interiorLights';
import { createAirUniforms } from './aerialPerspective';
import { createSeasonLightUniforms } from './seasonalLight';

// Diffuse light that the browser does not draw itself, baked from the source Cycles scenes by
// scripts/bake_irradiance_probes.py: the sky, the area lights without a browser counterpart
// (Sky softbox, Sunlit courtyard, lanterns, ...) and every bounce of every light, with their
// occlusion. It replaces the unshadowed hemisphere light that stood in for all of it.
//
// Four L2 spherical-harmonic probe grids: the sauna room (0.5 m, used for fragments inside the
// room box only, so neither side leaks through the walls or the glass), the courtyard (1 m) and
// the surroundings (3 m), blended over the last 1.5 m of the courtyard grid, and the plunge water
// (about 0.5 m, for fragments below the surface only). The courtyard probes in the water are
// filled from the dry deck around it; the water grid sees the courtyard through the surface as
// Cycles does, only with the lights that transmission rays see (2.3x less light on the tiles by
// day, 14x at blue hour). The coefficients of the Daylight, Blue hour and Night bakes are mixed
// by the time of day (lighting.ts sceneWeights). three's own LightProbeGrid picks one grid per
// object, but the model's meshes are merged by material and span the room and the courtyard.

export const GRID_NAMES = ['room', 'courtyard', 'outer', 'water'] as const;
export const SCENES = ['day', 'evening', 'night'] as const;
/** 9 RGB coefficients packed into 7 RGBA texels (the last channel unused). */
const TEXELS = 7;
const COEFFICIENTS = 27;
/** Distance over which the courtyard grid fades into the outer one (m). */
export const COURTYARD_BLEND = 1.5;

export interface IrradianceGrid {
  name: (typeof GRID_NAMES)[number];
  min: [number, number, number];
  max: [number, number, number];
  resolution: [number, number, number];
  offset: Record<(typeof SCENES)[number], number>;
}

export interface IrradianceHeader {
  scenes: string[];
  grids: IrradianceGrid[];
}

export function createIrradianceUniforms() {
  return {
    ...createSeasonLightUniforms(),
    ...createAirUniforms(),
    // Irradiance and reflection (reflection.ts) of one grid share a texture: a fragment shader
    // has 16 texture units, and the seven shadow maps and material maps need most of them.
    suiProbeRoom: { value: null as THREE.Data3DTexture | null },
    suiProbeCourtyard: { value: null as THREE.Data3DTexture | null },
    suiProbeOuter: { value: null as THREE.Data3DTexture | null },
    suiProbeWater: { value: null as THREE.Data3DTexture | null },
    suiIrradianceMin: { value: GRID_NAMES.map(() => new THREE.Vector3()) },
    suiIrradianceMax: { value: GRID_NAMES.map(() => new THREE.Vector3()) },
    suiIrradianceRes: { value: GRID_NAMES.map(() => new THREE.Vector3()) },
    /** Weight of the Blue hour and Night scenes together (1 − the Daylight weight): they share
     * the powers of the browser's accent lights (waterBottom.ts). */
    suiIrradianceEvening: { value: 0 },
    /** Weight of the Night scene (at most suiIrradianceEvening). */
    suiIrradianceNight: { value: 0 },
    /**
     * The rain's overcast, which no bake holds (lighting.ts): x scales the probes outdoors, y
     * indoors, z takes that share of their color to grey, w is what remains of the sunlight (the
     * V9 patch seen off the water's bottom, waterBottom.ts). (1, 1, 0, 1) leaves them as baked.
     */
    suiOvercast: { value: new THREE.Vector4(1, 1, 0, 1) },
    /**
     * The overcast day's own light outdoors (lighting.ts): x is its share, y the irradiance the
     * open overcast sky gives an upward face, z the ground's bounce (GROUND_BOUNCE).
     */
    suiOvercastSky: { value: new THREE.Vector3(0, 0, GROUND_BOUNCE.grass) },
  };
}
export type IrradianceUniforms = ReturnType<typeof createIrradianceUniforms>;

/** A baked probe file (irradiance.json/.bin or reflection.json/.bin). */
export interface ProbeFile {
  header: IrradianceHeader;
  buffer: ArrayBuffer;
}
/** The sub-volume sets of each grid texture, in order. */
export const KINDS = ['irradiance', 'reflection'] as const;
/** Texels of one scene's coefficients, and the sub-volumes of a grid's texture, for other readers (rain.ts). */
export const PROBE_TEXELS = TEXELS;
export const PROBE_SUBVOLUMES = TEXELS * SCENES.length * KINDS.length;

const isTriple = (value: unknown, integer = false): value is [number, number, number] =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((v) => typeof v === 'number' && Number.isFinite(v) && (!integer || (Number.isInteger(v) && v >= 2)));

function checkLayout({ header, buffer }: ProbeFile, name: string) {
  const values = buffer.byteLength / 2;
  if (
    header.scenes?.join() !== SCENES.join() ||
    header.grids?.map((grid) => grid.name).join() !== GRID_NAMES.join() ||
    !header.grids.every(
      (grid) =>
        isTriple(grid.min) &&
        isTriple(grid.max) &&
        isTriple(grid.resolution, true) &&
        grid.min.every((v, i) => v < grid.max[i]) &&
        SCENES.every(
          (scene) =>
            Number.isInteger(grid.offset?.[scene]) &&
            grid.offset[scene] + grid.resolution.reduce((a, b) => a * b) * COEFFICIENTS <= values,
        ),
    ) ||
    values !==
      header.grids.reduce(
        (sum, grid) => sum + SCENES.length * grid.resolution.reduce((a, b) => a * b) * COEFFICIENTS,
        0,
      )
  )
    throw Error(name);
}

const gridLayout = (header: IrradianceHeader) =>
  JSON.stringify(header.grids.map(({ name, min, max, resolution }) => [name, min, max, resolution]));

/**
 * Luminance of the irradiance the open sky alone gives an upward face in the Daylight bake: every
 * outdoor probe far from the buildings, and the whole upper layer, holds 0.31 to 0.36. The terrace
 * holds up to 30 times that, nearly all of it from the source's invisible fill lights (the Sky
 * softbox, the Sunlit courtyard), which a clear day hides under the sun.
 */
export const SKY_IRRADIANCE = 0.34;
/** Share of the open sky's light that a face looking down at grass or at snow receives. */
export const GROUND_BOUNCE = { grass: 0.25, snow: 0.8 };
/** The overcast sky's color; slightly blue grey. */
export const OVERCAST_TINT = [0.92, 0.97, 1.06];
/** How far the fills still lift a surface under an overcast: the slope over the log of their excess. */
export const FILL_UNDER_OVERCAST = 0.2;
/** Share of the bake's own color kept under an overcast: the bounce off the deck and the walls. */
export const BOUNCE_COLOR = 0.3;

/** The outdoor grids each season rebakes (scripts/bake_irradiance_probes.py --season). */
export const SEASONAL_GRIDS = ['courtyard', 'outer'] as const;

/** A season's rebake of the outdoor grids (public/models/seasons/), irradiance and reflection. */
export interface SeasonProbeFiles {
  irradiance: ProbeFile;
  reflection: ProbeFile;
}

/** A season file holds only SEASONAL_GRIDS, on the same layout as the shipped grids. */
function checkSeasonLayout({ header, buffer }: ProbeFile, summer: IrradianceHeader, name: string) {
  const grids = header.grids?.map((grid) => [grid.name, grid.min, grid.max, grid.resolution]);
  const expected = SEASONAL_GRIDS.map((grid) => {
    const { name, min, max, resolution } = summer.grids.find((entry) => entry.name === grid)!;
    return [name, min, max, resolution];
  });
  const values = buffer.byteLength / 2;
  if (
    header.scenes?.join() !== SCENES.join() ||
    JSON.stringify(grids) !== JSON.stringify(expected) ||
    !header.grids.every((grid) =>
      SCENES.every(
        (scene) =>
          Number.isInteger(grid.offset?.[scene]) &&
          grid.offset[scene] + grid.resolution.reduce((a, b) => a * b) * COEFFICIENTS <= values,
      ),
    ) ||
    values !==
      header.grids.reduce(
        (sum, grid) => sum + SCENES.length * grid.resolution.reduce((a, b) => a * b) * COEFFICIENTS,
        0,
      )
  )
    throw Error(name);
}

/**
 * One grid's RGBA half-float 3D texture. Along Z it stacks 42 sub-volumes (7 texels of the
 * irradiance of each scene, then of the reflection of each scene), each padded by a copy of its
 * first and last slice so that the linear filter never blends two sub-volumes (the atlas layout of
 * three's LightProbeGrid).
 */
function gridTexture(files: SeasonProbeFiles, name: string) {
  const sources = [files.irradiance, files.reflection].map(({ header, buffer }) => ({
    grid: header.grids.find((grid) => grid.name === name)!,
    data: new Uint16Array(buffer),
  }));
  const [nx, ny, nz] = sources[0].grid.resolution;
  const slices = nz + 2;
  const texels = new Uint16Array(nx * ny * slices * TEXELS * SCENES.length * KINDS.length * 4);
  sources.forEach(({ grid, data }, kind) =>
    SCENES.forEach((scene, s) => {
      for (let iz = 0; iz < nz; iz++)
        for (let iy = 0; iy < ny; iy++)
          for (let ix = 0; ix < nx; ix++) {
            const source = grid.offset[scene] + ((iz * ny + iy) * nx + ix) * COEFFICIENTS;
            for (let t = 0; t < TEXELS; t++) {
              const base = ((kind * SCENES.length + s) * TEXELS + t) * slices;
              // The padding slices repeat the first and last data slice.
              for (const slice of [
                base + 1 + iz,
                ...(iz === 0 ? [base] : []),
                ...(iz === nz - 1 ? [base + nz + 1] : []),
              ]) {
                const target = ((slice * ny + iy) * nx + ix) * 4;
                for (let c = 0; c < 4; c++) {
                  const k = t * 4 + c;
                  texels[target + c] = k < COEFFICIENTS ? data[source + k] : 0;
                }
              }
            }
          }
    }),
  );
  const texture = new THREE.Data3DTexture(texels, nx, ny, slices * TEXELS * SCENES.length * KINDS.length);
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.HalfFloatType;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.ClampToEdgeWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/**
 * One texture per grid (gridTexture). Both files must have the same grids. setSeason swaps the
 * outdoor grids for a season's rebake (or back to the shipped summer ones) without recompiling:
 * the uniforms keep their objects and only their texture changes.
 */
export function createProbeTextures(irradiance: ProbeFile, reflection: ProbeFile) {
  checkLayout(irradiance, 'irradiance');
  checkLayout(reflection, 'reflection');
  if (gridLayout(reflection.header) !== gridLayout(irradiance.header)) throw Error('reflection');
  let summer = irradiance.header.grids.map((grid) => gridTexture({ irradiance, reflection }, grid.name));
  let seasonal: THREE.Data3DTexture[] = [];
  let bound: IrradianceUniforms | null = null;
  const bind = (uniforms: IrradianceUniforms) => {
    const textures = summer.slice();
    SEASONAL_GRIDS.forEach((name, i) => {
      if (seasonal[i]) textures[GRID_NAMES.indexOf(name)] = seasonal[i];
    });
    [
      uniforms.suiProbeRoom.value,
      uniforms.suiProbeCourtyard.value,
      uniforms.suiProbeOuter.value,
      uniforms.suiProbeWater.value,
    ] = textures;
  };
  return {
    probes: irradiance.header.grids.reduce((sum, grid) => sum + grid.resolution.reduce((a, b) => a * b), 0),
    apply(uniforms: IrradianceUniforms) {
      bound = uniforms;
      bind(uniforms);
      irradiance.header.grids.forEach((grid, i) => {
        uniforms.suiIrradianceMin.value[i].fromArray(grid.min);
        uniforms.suiIrradianceMax.value[i].fromArray(grid.max);
        uniforms.suiIrradianceRes.value[i].fromArray(grid.resolution);
      });
    },
    /** The season's outdoor grids, or the summer ones (null). Throws on a layout mismatch. */
    setSeason(files: SeasonProbeFiles | null) {
      if (files) {
        checkSeasonLayout(files.irradiance, irradiance.header, 'season irradiance');
        checkSeasonLayout(files.reflection, irradiance.header, 'season reflection');
      }
      const next = files ? SEASONAL_GRIDS.map((name) => gridTexture(files, name)) : [];
      for (const texture of seasonal) texture.dispose();
      seasonal = next;
      if (bound) bind(bound);
    },
    /**
     * Rebuilds the shipped grids from the files' buffers, after more of their scenes arrived
     * (sceneAssets.ts createProbeFiles). Like setSeason, it swaps the textures only.
     */
    refresh() {
      const next = irradiance.header.grids.map((grid) => gridTexture({ irradiance, reflection }, grid.name));
      for (const texture of summer) texture.dispose();
      summer = next;
      if (bound) bind(bound);
    },
    dispose() {
      for (const texture of [...summer, ...seasonal]) texture.dispose();
    },
  };
}

/** Lights every standard material of the model with the probes (composes with earlier hooks). */
export function applyIrradiance(root: THREE.Object3D, uniforms: IrradianceUniforms): number {
  const materials = new Set<THREE.MeshStandardMaterial>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material])
      if (material instanceof THREE.MeshStandardMaterial) materials.add(material);
  });
  for (const material of materials) {
    const previous = material.onBeforeCompile;
    material.defines = { ...material.defines, SUI_IRRADIANCE: '' };
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
    };
    material.needsUpdate = true;
  }
  return materials.size;
}

// three's L2 evaluation (lightprobes_pars_fragment) over a padded sub-volume set, with a weight
// per band: (π, 2π/3, π/4) gives the irradiance of the stored radiance, (1, 1, 1) the radiance
// itself (reflection.ts scales bands 1 and 2 by its lobe). KIND is the first sub-volume of the
// irradiance (0) or the reflection (SUI_REFLECTION_KIND).
export const IRRADIANCE_PARS = /* glsl */ `
#ifdef SUI_IRRADIANCE
#define SUI_REFLECTION_KIND ${(TEXELS * SCENES.length).toFixed(1)}
uniform vec3 suiSeasonIrradiance[12];
uniform vec3 suiSeasonReflection[12];
vec3 suiSeasonGain(int grid, int scene, float kind) {
  int i = grid * 3 + scene;
  return kind < 0.5 ? suiSeasonIrradiance[i] : suiSeasonReflection[i];
}
uniform highp sampler3D suiProbeRoom;
uniform highp sampler3D suiProbeCourtyard;
uniform highp sampler3D suiProbeOuter;
uniform highp sampler3D suiProbeWater;
uniform vec3 suiIrradianceMin[ ${GRID_NAMES.length} ];
uniform vec3 suiIrradianceMax[ ${GRID_NAMES.length} ];
uniform vec3 suiIrradianceRes[ ${GRID_NAMES.length} ];
uniform float suiIrradianceEvening;
uniform float suiIrradianceNight;
uniform vec4 suiOvercast;
uniform vec3 suiOvercastSky;

vec3 suiEvaluateSH( const in highp sampler3D atlas, const in vec2 uv, const in float z, const in float first, const in float slices, const in vec3 n, const in vec3 band ) {
	float depth = ${(TEXELS * SCENES.length * KINDS.length).toFixed(1)} * slices;
	vec4 s0 = textureLod( atlas, vec3( uv, ( z + first * slices ) / depth ), 0.0 );
	vec4 s1 = textureLod( atlas, vec3( uv, ( z + ( first + 1.0 ) * slices ) / depth ), 0.0 );
	vec4 s2 = textureLod( atlas, vec3( uv, ( z + ( first + 2.0 ) * slices ) / depth ), 0.0 );
	vec4 s3 = textureLod( atlas, vec3( uv, ( z + ( first + 3.0 ) * slices ) / depth ), 0.0 );
	vec4 s4 = textureLod( atlas, vec3( uv, ( z + ( first + 4.0 ) * slices ) / depth ), 0.0 );
	vec4 s5 = textureLod( atlas, vec3( uv, ( z + ( first + 5.0 ) * slices ) / depth ), 0.0 );
	vec4 s6 = textureLod( atlas, vec3( uv, ( z + ( first + 6.0 ) * slices ) / depth ), 0.0 );
	vec3 result = s0.xyz * ( 0.282095 * band.x );
	result += ( vec3( s0.w, s1.xy ) * n.y + vec3( s1.zw, s2.x ) * n.z + s2.yzw * n.x ) * ( 0.488603 * band.y );
	result += ( s3.xyz * ( 1.092548 * n.x * n.y ) + vec3( s3.w, s4.xy ) * ( 1.092548 * n.y * n.z ) + vec3( s4.zw, s5.x ) * ( 0.315392 * ( 3.0 * n.z * n.z - 1.0 ) ) + s5.yzw * ( 1.092548 * n.x * n.z ) + s6.xyz * ( 0.546274 * ( n.x * n.x - n.y * n.y ) ) ) * band.z;
	return max( result, vec3( 0.0 ) );
}

// Sampled OFFSET probe spacings off the surface along N (half, as three's probe grid does, except
// in the water, whose probes are all valid and whose lower layer is the floor's own irradiance);
// D is the direction the coefficients are evaluated in.
vec3 suiGridSH( const in highp sampler3D atlas, const in vec3 lo, const in vec3 hi, const in vec3 res, const in vec3 P, const in vec3 N, const in float offset, const in vec3 D, const in vec3 band, const in float kind, const in int grid ) {
	vec3 uvw = clamp( ( P + N * offset * ( hi - lo ) / ( res - 1.0 ) - lo ) / ( hi - lo ), 0.0, 1.0 );
	uvw = ( uvw * ( res - 1.0 ) + 0.5 ) / res;
	float slices = res.z + 2.0;
	float z = uvw.z * res.z + 1.0;
	vec3 result = vec3( 0.0 );
	// At most two scenes have a weight (lighting.ts sceneWeights).
	float evening = suiIrradianceEvening - suiIrradianceNight;
	if ( suiIrradianceEvening < 1.0 ) result += ( 1.0 - suiIrradianceEvening ) * suiEvaluateSH( atlas, uvw.xy, z, kind, slices, D, band ) * suiSeasonGain(grid, 0, kind);
	if ( evening > 0.0 ) result += evening * suiEvaluateSH( atlas, uvw.xy, z, kind + ${TEXELS.toFixed(1)}, slices, D, band ) * suiSeasonGain(grid, 1, kind);
	if ( suiIrradianceNight > 0.0 ) result += suiIrradianceNight * suiEvaluateSH( atlas, uvw.xy, z, kind + ${(2 * TEXELS).toFixed(1)}, slices, D, band ) * suiSeasonGain(grid, 2, kind);
	return result;
}

vec3 suiOvercastLight( const in vec3 light, const in float scale ) {
	return mix( light, vec3( dot( light, vec3( 0.2126, 0.7152, 0.0722 ) ) ), suiOvercast.z ) * scale;
}

// The overcast day outdoors. Dimming the clear bake alone kept its fill lights: the terrace and the
// maple's top glowed while the meadow, lit by the sky only, went black. The light is the overcast
// sky's instead, the same everywhere, times what the bake tells of the sky's visibility: below the
// open sky's level (under the trees) that ratio, above it (the fills) hardly more than the sky.
vec3 suiOvercastDay( const in vec3 baked, const in vec3 dimmed, const in vec3 N ) {
	float open = mix( suiOvercastSky.z, 1.0, 0.5 + 0.5 * N.y );
	float seen = dot( baked, vec3( 0.2126, 0.7152, 0.0722 ) ) / ( ${SKY_IRRADIANCE.toFixed(3)} * open );
	float visible = seen < 1.0 ? seen : 1.0 + ${FILL_UNDER_OVERCAST.toFixed(3)} * log( seen );
	vec3 bounce = baked / max( dot( baked, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-4 );
	return mix( dimmed, mix( vec3( ${OVERCAST_TINT.map((v) => v.toFixed(3)).join(', ')} ), bounce, ${BOUNCE_COLOR.toFixed(3)} ) * ( suiOvercastSky.y * open * visible ), suiOvercastSky.x );
}

vec3 suiProbes( const in vec3 P, const in vec3 N, const in vec3 D, const in vec3 band, const in bool interior, const in bool underwater, const in float kind ) {
	if ( interior ) return suiOvercastLight( suiGridSH( suiProbeRoom, suiIrradianceMin[ 0 ], suiIrradianceMax[ 0 ], suiIrradianceRes[ 0 ], P, N, 0.5, D, band, kind, 0 ), suiOvercast.y );
	if ( underwater ) return suiOvercastLight( suiGridSH( suiProbeWater, suiIrradianceMin[ 3 ], suiIrradianceMax[ 3 ], suiIrradianceRes[ 3 ], P, N, 0.0, D, band, kind, 3 ), suiOvercast.x );
	vec3 lo = suiIrradianceMin[ 1 ];
	vec3 hi = suiIrradianceMax[ 1 ];
	vec2 inside = min( P.xz - lo.xz, hi.xz - P.xz );
	float weight = smoothstep( 0.0, ${COURTYARD_BLEND.toFixed(1)}, min( inside.x, inside.y ) ) * ( 1.0 - smoothstep( hi.y, hi.y + ${COURTYARD_BLEND.toFixed(1)}, P.y ) );
	vec3 result = vec3( 0.0 );
	if ( weight > 0.0 ) result += weight * suiGridSH( suiProbeCourtyard, lo, hi, suiIrradianceRes[ 1 ], P, N, 0.5, D, band, kind, 1 );
	if ( weight < 1.0 ) result += ( 1.0 - weight ) * suiGridSH( suiProbeOuter, suiIrradianceMin[ 2 ], suiIrradianceMax[ 2 ], suiIrradianceRes[ 2 ], P, N, 0.5, D, band, kind, 2 );
	vec3 dimmed = suiOvercastLight( result, suiOvercast.x );
	// The reflection bake holds none of those fills: it is only dimmed.
	return kind < 0.5 && suiOvercastSky.x > 0.0 ? suiOvercastDay( result, dimmed, N ) : dimmed;
}

// The water probes' irradiance onto an upward face, from the constant and linear terms only (two of
// the seven reads): the water's own glow seen through it (refraction.ts VIEW_DEPTH) is soft.
vec3 suiWaterUpSH( const in vec2 uv, const in float z, const in float first, const in float slices ) {
	float depth = ${(TEXELS * SCENES.length * KINDS.length).toFixed(1)} * slices;
	vec4 s0 = textureLod( suiProbeWater, vec3( uv, ( z + first * slices ) / depth ), 0.0 );
	vec4 s1 = textureLod( suiProbeWater, vec3( uv, ( z + ( first + 1.0 ) * slices ) / depth ), 0.0 );
	return max( s0.xyz * ( 0.282095 * PI ) + vec3( s0.w, s1.xy ) * ( 0.488603 * 2.0 * PI / 3.0 ), vec3( 0.0 ) );
}
vec3 suiWaterGlowIrradiance( const in vec3 P ) {
	vec3 lo = suiIrradianceMin[ 3 ], hi = suiIrradianceMax[ 3 ], res = suiIrradianceRes[ 3 ];
	vec3 uvw = clamp( ( P - lo ) / ( hi - lo ), 0.0, 1.0 );
	uvw = ( uvw * ( res - 1.0 ) + 0.5 ) / res;
	float slices = res.z + 2.0;
	float z = uvw.z * res.z + 1.0;
	float evening = suiIrradianceEvening - suiIrradianceNight;
	vec3 result = vec3( 0.0 );
	if ( suiIrradianceEvening < 1.0 ) result += ( 1.0 - suiIrradianceEvening ) * suiWaterUpSH( uvw.xy, z, 0.0, slices ) * suiSeasonGain( 3, 0, 0.0 );
	if ( evening > 0.0 ) result += evening * suiWaterUpSH( uvw.xy, z, ${TEXELS.toFixed(1)}, slices ) * suiSeasonGain( 3, 1, 0.0 );
	if ( suiIrradianceNight > 0.0 ) result += suiIrradianceNight * suiWaterUpSH( uvw.xy, z, ${(2 * TEXELS).toFixed(1)}, slices ) * suiSeasonGain( 3, 2, 0.0 );
	return suiOvercastLight( result, suiOvercast.x );
}

vec3 suiIrradiance( const in vec3 P, const in vec3 N, const in bool interior, const in bool underwater ) {
	return suiProbes( P, N, N, vec3( PI, 2.0 * PI / 3.0, PI / 4.0 ), interior, underwater, 0.0 );
}
#endif
`;

/** The probe line of lights_fragment_begin. */
export const IRRADIANCE_LINE =
  'irradiance += suiIrradiance( suiWorldPosition, suiWorldNormal, suiInterior, suiUnderwater );';
const HEMI_START = '#if ( NUM_HEMI_LIGHTS > 0 )';

// three 0.186 is pinned; interiorLights.ts has already defined suiWorldPosition, suiInterior and
// suiUnderwater.
const begin = THREE.ShaderChunk.lights_fragment_begin;
if (!begin.includes(IRRADIANCE_LINE)) {
  const hemi = begin.indexOf(HEMI_START);
  if (
    !begin.includes('bool suiUnderwater') ||
    hemi < 0 ||
    !THREE.ShaderChunk.common.includes('transformNormalByInverseViewMatrix')
  )
    throw new Error('three lighting chunks changed; update irradiance.ts');
  THREE.ShaderChunk.lights_pars_begin += IRRADIANCE_PARS;
  THREE.ShaderChunk.lights_fragment_begin =
    begin.slice(0, hemi) +
    `#ifdef SUI_IRRADIANCE
	vec3 suiWorldNormal = transformNormalByInverseViewMatrix( geometryNormal, viewMatrix );
	${IRRADIANCE_LINE}
#endif
	` +
    begin.slice(hemi);
}
