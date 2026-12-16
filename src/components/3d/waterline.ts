import * as THREE from 'three';
import { isCausticMaterial } from './caustics';
import { WATER_BOX } from './interiorLights';
import { TILE_MATERIAL } from './poolTiles';

// Not in the source: the plunge's waterline. The inner basalt walls ran dry right down to the
// water, so the water met them along one hard line and read as a flat sheet laid into the stone. A
// real plunge's walls are wet a few centimeters above the water (the ripples and the swimmers splash
// them), darker and glossier, with a ragged top edge. (A meniscus line of glossier stone was not
// visible in the stills, and is left out.)

/**
 * The wet band above the water (m): its mean height, how far its top edge wanders (broad and fine
 * noise along the wall), and how soft that edge is; and the wet stone's color and roughness factors.
 */
export const WATERLINE = {
  band: 0.045,
  wander: 0.018,
  fray: 0.006,
  soft: 0.02,
  shade: 0.62,
  gloss: 0.45,
} as const;

const f = (value: number) => value.toFixed(4);
const COMMON = '#include <common>';
const PROJECT = '#include <project_vertex>';
// Before the emission and the lights: after every earlier change to the color and the roughness
// (the image ramp sets the stone's color after the base color).
const EMISSIVE = '#include <emissivemap_fragment>';

// The plunge's water box in plan (a little wider: the walls stand at its edges).
const MIN = [WATER_BOX.min.x - 0.03, WATER_BOX.min.z - 0.03];
const MAX = [WATER_BOX.max.x + 0.03, WATER_BOX.max.z + 0.03];

const PARS = /* glsl */ `
varying vec3 vSuiWaterlinePosition;
float suiWaterlineHash( float p ) {
	return fract( sin( p * 127.1 ) * 43758.5453 );
}
float suiWaterlineNoise( float p ) {
	float cell = floor( p ), t = fract( p );
	return mix( suiWaterlineHash( cell ), suiWaterlineHash( cell + 1.0 ), t * t * ( 3.0 - 2.0 * t ) );
}
`;

function fragment(level: number) {
  return /* glsl */ `
	vec3 suiWl = vSuiWaterlinePosition;
	float suiWlHeight = suiWl.y - ${f(level)};
	float suiWet = 0.0;
	// Along the wall: x on the long walls, z on the ends; the sum runs on round the corners. The
	// footprints outside the branch, where the derivatives are defined.
	float suiWlAlong = suiWl.x + suiWl.z;
	float suiWlFoot = max( fwidth( suiWlHeight ), 1e-4 );
	float suiWlFineFoot = fwidth( suiWlAlong ) * 60.0;
	if ( suiWlHeight > - 0.002 && suiWlHeight < ${f(WATERLINE.band + WATERLINE.wander + WATERLINE.fray + 0.01)}
		&& suiWl.x > ${f(MIN[0])} && suiWl.x < ${f(MAX[0])} && suiWl.z > ${f(MIN[1])} && suiWl.z < ${f(MAX[1])} ) {
		float suiWlFine = mix( suiWaterlineNoise( suiWlAlong * 60.0 ), 0.5, smoothstep( 0.4, 1.2, suiWlFineFoot ) );
		float suiWlEdge = ${f(WATERLINE.band)} + ( suiWaterlineNoise( suiWlAlong * 3.1 ) - 0.5 ) * ${f(2 * WATERLINE.wander)}
			+ ( suiWaterlineNoise( suiWlAlong * 11.0 + 7.0 ) - 0.5 ) * ${f(WATERLINE.wander)}
			+ ( suiWlFine - 0.5 ) * ${f(2 * WATERLINE.fray)};
		suiWet = 1.0 - smoothstep( suiWlEdge - ${f(WATERLINE.soft)} - suiWlFoot, suiWlEdge + suiWlFoot, suiWlHeight );
		diffuseColor.rgb *= mix( 1.0, ${f(WATERLINE.shade)}, suiWet );
	}
	roughnessFactor = mix( roughnessFactor, roughnessFactor * ${f(WATERLINE.gloss)}, suiWet );
`;
}

/** Wets the plunge's inner walls just above the water at `level` (m, glTF y). */
export function patchWaterlineShader(shader: { vertexShader: string; fragmentShader: string }, level: number) {
  if (
    !shader.vertexShader.includes(COMMON) ||
    !shader.vertexShader.includes(PROJECT) ||
    !shader.fragmentShader.includes(COMMON) ||
    !shader.fragmentShader.includes(EMISSIVE)
  )
    throw Error('Unsupported three.js shader chunks for the waterline');
  shader.vertexShader = shader.vertexShader
    .replace(COMMON, `${COMMON}\nvarying vec3 vSuiWaterlinePosition;`)
    .replace(PROJECT, `${PROJECT}\nvSuiWaterlinePosition = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`);
  shader.fragmentShader = shader.fragmentShader
    .replace(COMMON, `${COMMON}\n${PARS}`)
    .replace(EMISSIVE, `${fragment(level)}\n${EMISSIVE}`);
}

/**
 * The plunge's inner walls: the submerged materials other than the floor tiles, without the outer
 * sides' copy (exposePlungeSides). Returns the number of materials patched.
 */
export function applyWaterline(root: THREE.Object3D, level: number): number {
  const materials = new Set<THREE.MeshStandardMaterial>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material])
      if (
        isCausticMaterial(material) &&
        material.name !== TILE_MATERIAL &&
        !material.userData.suiPlungeOuter &&
        !material.userData.suiWaterline
      )
        materials.add(material);
  });
  for (const material of materials) {
    material.userData.suiWaterline = true;
    const previous = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey;
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      patchWaterlineShader(shader, level);
    };
    material.customProgramCacheKey = () => `${previousKey.call(material)}|waterline`;
    material.needsUpdate = true;
  }
  return materials.size;
}
