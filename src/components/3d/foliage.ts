import * as THREE from 'three';

// Thin leaves, fern fronds and conifer sprays. Fallen leaves and moss lie on the ground.
const FOLIAGE = /\b(leaf|foliage|fern)\b|maple fresh olive/i;

export function isFoliageMaterial(material: THREE.Material): material is THREE.MeshStandardMaterial {
  return material instanceof THREE.MeshStandardMaterial && FOLIAGE.test(material.name);
}

// Cycles shades both faces of the single leaf planes, and passes no light to the far face: the
// source leaves have no translucency and at most 0.08 Subsurface Weight, and lit from behind in
// Cycles they return under 0.1% of their front-lit radiance. The probes light the viewer side.
//
// Not in the source: real leaves pass about as much sunlight as they reflect, yellower. The deck
// and the plunge look toward the late-afternoon sun, so by day every crown showed its shaded side,
// a flat dark green against the sky with no light in it. The sun's light that falls on the far face
// of a leaf (shadow included, so only the leaves the sun reaches glow: crown edges and gaps) comes
// through it toward the viewer, as a Lambertian transmission of the leaf color times LEAF_TRANSMIT.
// Only the sun (and the faint moon): the spot lights are left as in the source.
/** The leaf's transmittance relative to its diffuse color (linear), yellower than the reflection. */
export const LEAF_TRANSMIT = [0.42, 0.48, 0.22] as const;
export const LEAF_TRANSMIT_DEFINE = 'SUI_LEAF_TRANSMIT';
/**
 * Added after the sun's RE_Direct (lighting.ts). geometryNormal faces the viewer on a double-sided
 * leaf, or points out of the crown (crownNormals.ts): either way the sun behind it is −N·L > 0.
 */
export const LEAF_TRANSMIT_GLSL = `#ifdef ${LEAF_TRANSMIT_DEFINE}
		reflectedLight.directDiffuse += saturate( - dot( geometryNormal, directLight.direction ) ) * directLight.color * BRDF_Lambert( material.diffuseColor * vec3( ${LEAF_TRANSMIT.map((v) => v.toFixed(3)).join(', ')} ) );
#endif`;

export function applyFoliage(material: THREE.MeshStandardMaterial) {
  material.side = THREE.DoubleSide;
  material.defines = { ...material.defines, [LEAF_TRANSMIT_DEFINE]: '' };
  material.needsUpdate = true;
}
