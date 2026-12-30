import * as THREE from 'three';

// Not in the source: a light breeze through the garden. Its trees, meadow, ferns and shrubs stood
// still while the water, the stream and the clouds' weather moved, so the rest area read as a photograph.
//
// Only the projected position moves (as the refracted image under the water does): mvPosition, and
// with it the probes, the shadows read and the view depth, keeps the rest position. So the shadow
// maps stay static, a leaf keeps its light as it moves, and the shadows on the ground hold still:
// a few centimeters, under the sun's penumbra. The depth prepass and the shadow mask draw the
// same vertices with the same define, or a moved leaf would miss its own depth and shadow.
//
// The motion is one continuous field over the garden, so a crown, its branches and its flowers move
// together without knowing which plant a vertex belongs to. The attribute `suiSway` gives each
// vertex its reach in meters: x with the wind (leaves and wood alike), y the leaves' own flutter.

export const BREEZE_DEFINE = 'SUI_BREEZE';

const PARS = /* glsl */ `
#ifdef ${BREEZE_DEFINE}
attribute vec2 suiSway;
// Seconds, and the strength (0 with reduced motion: the rest position exactly).
uniform vec2 suiBreeze;
vec3 suiBreezeOffset( vec3 p ) {
	float t = suiBreeze.x;
	float along = dot( p.xz, vec2( 0.8, 0.6 ) );
	float across = dot( p.xz, vec2( - 0.6, 0.8 ) );
	// Gusts some 20 m long travel with the wind over the meadow and through the woodland.
	float gust = 0.6 + 0.4 * sin( 0.28 * along - 0.55 * t + 1.2 * sin( 0.17 * across + 0.11 * t ) );
	// Leaning with the wind and back, a little past upright.
	float lean = 0.45 + 0.55 * sin( 0.5 * along + 0.4 * across - 1.25 * t );
	float side = 0.35 * sin( 0.45 * across - 0.3 * along - 0.9 * t );
	vec2 sway = suiSway.x * ( lean * vec2( 0.8, 0.6 ) + side * vec2( - 0.6, 0.8 ) );
	// Under a meter long, so neighboring leaves differ and one leaf keeps its shape.
	float flutter = suiSway.y * sin( dot( p, vec3( 6.1, 4.3, 5.3 ) ) - 3.7 * t );
	float lift = suiSway.y * sin( dot( p, vec3( - 4.7, 5.9, 3.9 ) ) - 2.9 * t );
	return suiBreeze.y * gust * vec3( sway.x + 0.5 * flutter, lift, sway.y - 0.5 * flutter );
}
#endif
`;
const PROJECT = /* glsl */ `
#ifdef ${BREEZE_DEFINE}
// Still, three's own arithmetic stands: the same sum with a zero offset rounds a few edges otherwise.
if ( suiBreeze.y > 0.0 ) gl_Position = projectionMatrix * vec4( mvPosition.xyz + mat3( viewMatrix ) * suiBreezeOffset( ( modelMatrix * vec4( transformed, 1.0 ) ).xyz ), 1.0 );
#endif
`;
// Vertex-only chunks of three's lit and basic shaders; shadowMask.ts includes them too. The second
// follows project_vertex, which refraction.ts extends: these modules import each other, so neither may
// rely on the other's order.
if (!THREE.ShaderChunk.logdepthbuf_vertex.includes(BREEZE_DEFINE)) {
  for (const { vertexShader } of [THREE.ShaderLib.standard, THREE.ShaderLib.basic])
    if (
      !vertexShader.includes('#include <clipping_planes_pars_vertex>') ||
      !/#include <project_vertex>\s*#include <logdepthbuf_vertex>/.test(vertexShader)
    )
      throw new Error('three shader chunks changed; update breeze.ts');
  THREE.ShaderChunk.clipping_planes_pars_vertex += PARS;
  THREE.ShaderChunk.logdepthbuf_vertex += PROJECT;
}

const smooth = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/** A treetop's reach (m) and the heights (m, glTF y) between which it grows from none. */
export const TREE_SWAY = { reach: 0.07, from: 0.5, to: 7 };
/** The flutter (m) of a tree's leaves, full from `full` m up; an evergreen's stiff sprays take a share. */
export const LEAF_FLUTTER = { reach: 0.012, full: 2, evergreen: 0.4 };
/** Ferns, shrubs, their flowers and the clumps beside the boulders: the reach (m) at `full` m above the plant's foot, and the flutter there. */
export const LOW_SWAY = { reach: 0.022, full: 0.7, flutter: 0.004 };
/** A grass blade's tip: its reach and flutter as shares of the blade's height. */
export const GRASS_SWAY = { reach: 0.17, flutter: 0.03 };

type Plant = 'leaves' | 'evergreen' | 'wood' | 'low';
/**
 * How a material's plants move, by name; undefined for all else. The plants in the walled
 * courtyard (courtyardPlant.ts) stand out of the wind, and the meadow's blades bring their own reach
 * (meadowGrass.ts). The clumps beside the boulders share a program with the flowers: left still, they
 * split it, and the split warmup left one to the first frame that shows it.
 */
export function plantOf(name: string): Plant | undefined {
  if (name === 'Tree bark' || name === 'Winter twig foliage') return 'wood';
  if (/^V6 woodland leaf \d+ card evergreen$/.test(name) || name === 'Evergreen foliage') return 'evergreen';
  if (
    /^(V[56] (forest|woodland) leaf \d+( card)?|V7 \| maple fresh olive|V11 \| maple leaf \d+|Forest leaf tone \d+)$/.test(
      name,
    )
  )
    return 'leaves';
  if (
    /^(V3 \| fern \d|Garden evergreen foliage|Garden meadow foliage|Garden seasonal flowers|Spring wildflowers)$/.test(
      name,
    )
  )
    return 'low';
}

/** [reach, flutter] (m) of a tree's vertex at height `y`. */
export function treeSway(y: number, plant: Exclude<Plant, 'low'>): [number, number] {
  const flutter = LEAF_FLUTTER.reach * smooth(TREE_SWAY.from, LEAF_FLUTTER.full, y);
  return [
    TREE_SWAY.reach * smooth(TREE_SWAY.from, TREE_SWAY.to, y),
    plant === 'wood' ? 0 : plant === 'evergreen' ? flutter * LEAF_FLUTTER.evergreen : flutter,
  ];
}

/** Cells (m) in which the low plants' lowest vertex stands for the ground, with those around. */
const FOOT_CELL = 0.4;

/** The lowest y of `points` (x, y, z triples) in and around the cell of (x, z). */
function footFinder(points: Iterable<THREE.Vector3>) {
  const lowest = new Map<string, number>();
  const cell = (v: number) => Math.floor(v / FOOT_CELL);
  for (const { x, y, z } of points) {
    const key = `${cell(x)},${cell(z)}`;
    if (y < (lowest.get(key) ?? Infinity)) lowest.set(key, y);
  }
  // Each cell's own answer once: the plants have some 100,000 vertices.
  const feet = new Map<string, number>();
  return (x: number, z: number) => {
    const key = `${cell(x)},${cell(z)}`;
    let foot = feet.get(key);
    if (foot === undefined) {
      foot = Infinity;
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++) foot = Math.min(foot, lowest.get(`${cell(x) + i},${cell(z) + j}`) ?? Infinity);
      feet.set(key, foot);
    }
    return foot;
  };
}

export function createBreeze() {
  const uniform = { value: new THREE.Vector2() };
  const marked = new WeakSet<THREE.Material>();
  const mark = (material: THREE.Material) => {
    if (marked.has(material)) return;
    marked.add(material);
    material.defines = { ...material.defines, [BREEZE_DEFINE]: '' };
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      shader.uniforms.suiBreeze = uniform;
    };
    material.needsUpdate = true;
  };
  return {
    uniform,
    /**
     * Gives `root`'s plants their reach and marks their materials; returns how many meshes move.
     * After every change of their shapes and materials, before the depth and mask copies.
     */
    add(root: THREE.Object3D) {
      root.updateMatrixWorld(true);
      const low: THREE.Mesh[] = [];
      const trees: [THREE.Mesh, Exclude<Plant, 'low'>][] = [];
      let moving = 0;
      root.traverse((object) => {
        if (!(object instanceof THREE.Mesh) || !(object.material instanceof THREE.MeshStandardMaterial)) return;
        if (object.material.defines?.SUI_REFRACTION !== undefined) return;
        const plant = plantOf(object.material.name);
        if (plant === 'low') low.push(object);
        else if (plant) trees.push([object, plant]);
        else if (!object.geometry.getAttribute('suiSway')) return;
        mark(object.material);
        moving++;
      });
      const point = new THREE.Vector3();
      const sway = (mesh: THREE.Mesh, at: (p: THREE.Vector3) => [number, number]) => {
        const position = mesh.geometry.getAttribute('position');
        const values = new Float32Array(position.count * 2);
        for (let i = 0; i < position.count; i++)
          values.set(at(point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)), i * 2);
        mesh.geometry.setAttribute('suiSway', new THREE.BufferAttribute(values, 2));
      };
      for (const [mesh, plant] of trees) sway(mesh, ({ y }) => treeSway(y, plant));
      const foot = footFinder(
        (function* () {
          for (const mesh of low) {
            const position = mesh.geometry.getAttribute('position');
            for (let i = 0; i < position.count; i++)
              yield point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
          }
        })(),
      );
      for (const mesh of low)
        sway(mesh, ({ x, y, z }) => {
          const share = Math.min(1.5, (y - foot(x, z)) / LOW_SWAY.full) ** 2;
          return [LOW_SWAY.reach * share, LOW_SWAY.flutter * share];
        });
      return moving;
    },
    /** `delta` seconds since the last frame: the breeze rises over two seconds from the still garden. */
    update(seconds: number, delta: number, reducedMotion: boolean) {
      const { value } = uniform;
      value.set(reducedMotion ? 0 : seconds, reducedMotion ? 0 : Math.min(1, value.y + delta / 2));
    },
  };
}
export type Breeze = ReturnType<typeof createBreeze>;
