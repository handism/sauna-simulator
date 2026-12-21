// The ridges around the garden (gardenDetails.ts): the treeline along their crest and the relief
// of their slopes.

/**
 * Segments around the nearest ridge (72 m), about 0.3 m apart; the farther ridges get more in
 * proportion to their radius. At 1440 on every ridge the farthest crowns had two to four vertices
 * each and drew as polygonal humps.
 */
export const RIDGE_SEGMENTS = 1440;
/**
 * Not in the source: the share of the sun's forward glow (aerialPerspective.ts) added over the
 * ridges, with the far forest's (farForest.ts FAR_FOREST_GLOW) cut further in front of them: at the
 * full glow the ridges toward the sun were a pale sheet barely darker than the sky.
 */
export const RIDGE_GLOW = 0.6;
/**
 * The treeline along a ridge's crest: its crowns' spacing (m) and greatest height (m), the share of
 * crown cells with a spire standing out, and the spires' height over the canopy's.
 */
export const RIDGE_CROWN = { spacing: 2.6, height: 1.5, spires: 0.12, spire: 1.15 };

/**
 * Not in the source: woods along the ridges' crest. The smooth sine crest read as bare grey hills
 * cut from card; wooded hills show a fine bumpy skyline of crowns against the sky. At `along` meters
 * around the ridge, the canopy's height above the crest (0 in the gaps), by layer.
 */
export function ridgeTreeline(along: number, layer: number) {
  const hash = (i: number, salt: number) => {
    const v = Math.sin(i * 127.1 + layer * 311.7 + salt * 74.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const smooth = (u: number, salt: number) => {
    const i = Math.floor(u);
    const f = u - i;
    return hash(i, salt) + (hash(i + 1, salt) - hash(i, salt)) * f * f * (3 - 2 * f);
  };
  // The canopy as noise over three scales (stands, crowns, half crowns), not a row of crowns: at
  // dusk the ridges are silhouettes against a bright sky, and rounded crowns one per cell (domes or
  // spires, of any size) still read as a scalloped trim. Low stretches are gaps in the woods.
  const u = along / RIDGE_CROWN.spacing;
  const canopy =
    0.46 * smooth(u * 0.4, 1) +
    0.3 * smooth(u * 1.1 + 0.3, 2) +
    0.16 * smooth(u * 2.6 + 0.7, 3) +
    0.08 * smooth(u * 4.5 + 1.3, 4);
  const height = Math.max(0, (canopy - 0.18) / 0.82);
  // Now and then a conifer's spire over the canopy.
  const i = Math.floor(u * 1.6);
  const t = u * 1.6 - i;
  const spire =
    hash(i, 4) < RIDGE_CROWN.spires ? RIDGE_CROWN.spire * Math.pow(Math.max(0, 1 - Math.abs(2 * t - 1) * 1.6), 1.2) : 0;
  // Farther ridges get a taller treeline so the crest keeps the same angular size instead of
  // shrinking to a smooth line against the sky.
  return RIDGE_CROWN.height * (1 + 0.3 * layer) * Math.max(height, spire * (0.6 + 0.4 * height));
}

/**
 * Not in the source: relief on the distant ridges, which were flat grey silhouettes (only a vertex
 * shade along the crest and the haze). A noise height (meters) stretched downhill gives gullies and
 * spurs, bumped onto the band's surface (screen derivatives, as three's bump map) tilted back as a
 * slope; by a clear day its sun side is lit and its far side shaded by the scene's fixed sun
 * (lighting.ts), and at any time the gullies stay darker and a few-meter mottle of woods covers the
 * slopes. Detail finer than a few pixels fades to its mean. Before the haze, so the farther ridges keep less of it.
 */
export const RIDGE_RELIEF_GLSL = /* glsl */ `
float gardenRidgeHash( vec3 p ) {
	p = fract( p * 0.3183099 + 0.1 ) * 17.0;
	return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}
float gardenRidgeNoise( vec3 x ) {
	vec3 i = floor( x ), f = fract( x );
	f = f * f * ( 3.0 - 2.0 * f );
	vec2 e = vec2( 1.0, 0.0 );
	return mix(
		mix( mix( gardenRidgeHash( i ), gardenRidgeHash( i + e.xyy ), f.x ),
			mix( gardenRidgeHash( i + e.yxy ), gardenRidgeHash( i + e.xxy ), f.x ), f.y ),
		mix( mix( gardenRidgeHash( i + e.yyx ), gardenRidgeHash( i + e.xyx ), f.x ),
			mix( gardenRidgeHash( i + e.yxx ), gardenRidgeHash( i + e.xxx ), f.x ), f.y ), f.z );
}
vec3 gardenRidgeShade( vec3 p, float sunShare ) {
	// Meters per pixel: octaves finer than about four pixels fade to their mean.
	float footprint = length( fwidth( p ) );
	// Gullies run downhill: finer across the slope than along it.
	vec3 q = p * vec3( 1.0 / 40.0, 1.0 / 90.0, 1.0 / 40.0 );
	float relief = 0.0, amplitude = 12.0, size = 40.0;
	for ( int octave = 0; octave < 4; octave ++ ) {
		float keep = 1.0 - smoothstep( 0.12, 0.3, footprint / size );
		relief += amplitude * mix( 0.5, gardenRidgeNoise( q ), keep );
		q = q * 2.03 + 7.1;
		amplitude *= 0.42;
		size *= 0.5;
	}
	vec3 dpdx = dFdx( p ), dpdy = dFdy( p );
	vec3 wall = normalize( cross( dpdx, dpdy ) );
	vec3 toEye = cameraPosition - p;
	if ( dot( wall, toEye ) < 0.0 ) wall = - wall;
	vec3 r1 = cross( dpdy, wall ), r2 = cross( wall, dpdx );
	float det = dot( dpdx, r1 );
	vec3 grad = sign( det ) * ( dFdx( relief ) * r1 + dFdy( relief ) * r2 );
	vec3 bumped = normalize( abs( det ) * wall - grad );
	// The band stands upright; the slopes it stands for lean back toward the sky.
	vec3 up = vec3( 0.0, 0.9, 0.0 );
	vec3 slope = normalize( bumped + up ), plain = normalize( wall + up );
	vec3 sun = normalize( vec3( -0.556, 0.6178, 0.556 ) );
	float lit = max( dot( slope, sun ), 0.0 ) / max( dot( plain, sun ), 0.15 );
	float sunSide = mix( 1.0, clamp( 0.55 + 0.45 * lit, 0.5, 1.4 ), sunShare );
	// Gullies hold less sky at any time; the relief's mean is about 10 m.
	float gully = clamp( 0.9 + 0.045 * ( relief - 10.0 ), 0.62, 1.15 );
	// Woods on the slopes: a mottle of stands a few meters across.
	vec3 w = p * vec3( 0.3, 0.5, 0.3 );
	float woods = mix( 0.5, gardenRidgeNoise( w ) * 0.6 + gardenRidgeNoise( w * 2.3 + 3.7 ) * 0.4, 1.0 - smoothstep( 0.4, 1.0, footprint / 2.5 ) );
	return vec3( sunSide * gully * ( 0.76 + 0.48 * woods ) );
}
`;
