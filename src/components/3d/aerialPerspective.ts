import * as THREE from 'three';
import { SKY } from './sky';

// The air between the viewer and the garden. The distant ridges and the far forest were hazed with
// their own fixed shares, while every lit surface kept its full contrast however far it stood: the
// woodland's crowns, 10–44 m out, read as dark speckle against the sky, darker than the forest
// behind them. One share by the distance from the camera now hazes the lit surfaces and the far
// forest alike, toward the same air color as the ridges (gardenDetails.ts). Not a volume: no
// extinction of the light toward the surface.
//
// The air scatters sunlight forward (not in the source, which has no mist): looking toward the sun
// the air glows warmer and brighter, the more of it the farther. The deck and the plunge face the
// late-afternoon sun, and with one air color for every direction the woodland, the far forest and
// the ridges stood as flat layers of the same contrast. The glow (gardenDetails.ts, by day under a
// clear sky) is added in front of everything by a Henyey–Greenstein lobe (AIR_GLOW_G) toward the
// sun. In-scattering only: the light it takes from what is behind is left out.

/**
 * Within this distance (m) nothing is hazed: the sauna room, the plunge, the deck and the meadow
 * around it. From 8 m the meadow's hill turned into a pale band at blue hour and at night, and the
 * woodland's green went grey.
 */
export const AIR_START = 20;
/** Distance (m) over which the clear part falls to 1/e: the woodland's far edge (44 m) about 0.09, the far forest (54 m) 0.13. */
export const AIR_DEPTH = 250;

/** The share of the air color at a distance (m) from the camera (mirrors AIR_GLSL). */
export function airAmount(distance: number) {
  return 1 - Math.exp(-Math.max(0, distance - AIR_START) / AIR_DEPTH);
}

/** Asymmetry of the forward-scattering lobe of the air's glow. */
export const AIR_GLOW_G = 0.5;
/**
 * The glow gathers over its own, shorter path, from GLOW_START (m) with GLOW_DEPTH to 1/e: the woodland
 * (20–44 m) takes 0.11–0.27 of it, the far forest 0.33, the ridges 0.42 and more. The air color's
 * share stays as it was (a grey veil at dusk and night); the glow is only by day.
 */
export const GLOW_START = 6;
export const GLOW_DEPTH = 120;
// The sun's direction (glTF axes) of every source scene (sky.json is in Blender axes).
const [sunX, sunY, sunZ] = SKY.day.sun_direction;
export const AIR_SUN = new THREE.Vector3(sunX, sunZ, -sunY).normalize();

/** The share of the glow at `cosine` between the view ray and the sun: 1 toward it (mirrors AIR_GLSL). */
export function airGlowShare(cosine: number) {
  const g = AIR_GLOW_G;
  return ((1 - g) ** 2 / (1 + g * g - 2 * g * cosine)) ** 1.5;
}

/** The share of the glow gathered at a distance (m) from the camera (mirrors AIR_GLSL). */
export function airGlowAmount(distance: number) {
  return 1 - Math.exp(-Math.max(0, distance - GLOW_START) / GLOW_DEPTH);
}

export const AIR_GLSL = /* glsl */ `
#ifndef SUI_AIR
#define SUI_AIR
float suiAirAmount( const in float distance ) {
	return 1.0 - exp( -max( 0.0, distance - ${AIR_START.toFixed(1)} ) / ${AIR_DEPTH.toFixed(1)} );
}
// The sun's glow added along a view-space ray (its length the distance) by the air in front.
vec3 suiAirGlowLight( const in vec3 glow, const in vec3 viewRay ) {
	float cosine = dot( normalize( inverseTransformDirection( viewRay, viewMatrix ) ), vec3( ${AIR_SUN.toArray()
    .map((v) => v.toFixed(6))
    .join(', ')} ) );
	float amount = 1.0 - exp( -max( 0.0, length( viewRay ) - ${GLOW_START.toFixed(1)} ) / ${GLOW_DEPTH.toFixed(1)} );
	return glow * amount * pow( ${((1 - AIR_GLOW_G) ** 2).toFixed(4)} / ( ${(1 + AIR_GLOW_G ** 2).toFixed(4)} - ${(2 * AIR_GLOW_G).toFixed(4)} * cosine ), 1.5 );
}
#endif
`;

export function createAirUniforms() {
  /** The air's radiance (scene-linear, before exposure); gardenDetails.ts sets it by time and weather. */
  return { suiAirColor: { value: new THREE.Color() }, suiAirGlow: { value: new THREE.Color() } };
}

// After the lighting and before tone mapping (which the HDR path leaves to its own pass), so the
// mix is of linear radiance on either path. Standard materials with the probes only: glass and the
// other shader materials that share the probe uniforms do not define STANDARD.
const AIR_MIX = /* glsl */ `#if defined( SUI_IRRADIANCE ) && defined( STANDARD )
	float suiAir = suiAirAmount( length( vViewPosition ) );
	// SUI_AIR_CONTROL
	gl_FragColor.rgb = mix( gl_FragColor.rgb, suiAirColor, suiAir ) + suiAirGlowLight( suiAirGlow, - vViewPosition );
#endif
`;

// three 0.186 is pinned: the standard fragment shader includes lights_pars_begin and then
// tonemapping_fragment after opaque_fragment.
if (!THREE.ShaderChunk.tonemapping_fragment.includes('SUI_AIR_CONTROL')) {
  if (!THREE.ShaderChunk.meshphysical_frag.includes('#include <opaque_fragment>\n\t#include <tonemapping_fragment>'))
    throw new Error('three standard fragment changed; update aerialPerspective.ts');
  THREE.ShaderChunk.lights_pars_begin += `\n#ifdef SUI_IRRADIANCE\nuniform vec3 suiAirColor;\nuniform vec3 suiAirGlow;\n${AIR_GLSL}#endif\n`;
  THREE.ShaderChunk.tonemapping_fragment = AIR_MIX + THREE.ShaderChunk.tonemapping_fragment;
}
