import { invalidField } from './field-error.js';
import { decimateMesh, MIN_DECIMATED_TRIANGLES } from './mesh-decimate.js';
import { meshFromGeometry } from './mesh-convert.js';
import {
  MESH_MAP_LIMITS,
  bakeHighToLowNormalMap,
  bakeMeshMap,
  createSurfaceIndex,
  integerInRange,
  meshExtent,
  numberInRange,
  prepareSurface,
  triangleCorners,
  triangleNormals,
} from './mesh-map-bake.js';
import { extractRender } from './mesh-render.js';
import { unwrapUv } from './mesh-uv.js';

// One call from a sculpted (high) mesh to a game-ready low mesh with a tangent-space normal map, an ambient occlusion map
// and a curvature map. It only composes the decimator, the UV unwrap and the map bakes that already exist.

export const SCULPT_BAKE_LIMITS = Object.freeze({
  highTriangles: Object.freeze([4, 200_000]),
  lowTriangles: Object.freeze([MIN_DECIMATED_TRIANGLES, 20_000]),
  resolution: Object.freeze([8, 2048]),
  defaultResolution: 512,
});
const DEFAULT_TARGET_SHARE = 0.25;
const OPTION_NAMES = Object.freeze(['low', 'targetFaces', 'resolution', 'cage', 'rayDistance', 'bleed', 'rays', 'seed']);

function checkedGeometry(geometry, label, { allowMissingUvs }) {
  const { positions, indices, uvs } = geometry ?? {};
  if (!(positions instanceof Float32Array) || positions.length === 0 || positions.length % 3 !== 0) {
    throw invalidField(`${label}.positions`, positions, 'a Float32Array of x, y, z triples');
  }
  if (!(indices instanceof Uint32Array) || indices.length === 0 || indices.length % 3 !== 0) {
    throw invalidField(`${label}.indices`, indices, 'a Uint32Array of triangle corners');
  }
  const vertexCount = positions.length / 3;
  for (const corner of indices) {
    if (corner >= vertexCount) throw invalidField(`${label}.indices`, corner, `vertex indices below ${vertexCount}`);
  }
  if (uvs !== undefined && (!(uvs instanceof Float32Array) || uvs.length < vertexCount * 2)) {
    throw invalidField(`${label}.uvs`, uvs, `a Float32Array with two numbers for each of the ${vertexCount} vertices`);
  }
  if (!allowMissingUvs && uvs === undefined) throw invalidField(`${label}.uvs`, uvs, 'UVs, or leave out options.low UVs so they are unwrapped');
  return geometry;
}

function checkedOptions(highGeometry, options) {
  if (options === null || typeof options !== 'object') throw invalidField('options', options, 'an object, or leave it out');
  for (const name of Object.keys(options)) {
    if (!OPTION_NAMES.includes(name)) throw invalidField('option', name, `one of ${OPTION_NAMES.join(', ')}`);
  }
  const highTriangles = highGeometry.indices.length / 3;
  if (highTriangles < SCULPT_BAKE_LIMITS.highTriangles[0] || highTriangles > SCULPT_BAKE_LIMITS.highTriangles[1]) {
    throw invalidField('high mesh triangles', highTriangles, `a mesh of ${SCULPT_BAKE_LIMITS.highTriangles[0]} to ${SCULPT_BAKE_LIMITS.highTriangles[1]} triangles; decimate or split a larger sculpt first`);
  }
  const resolution = integerInRange(options.resolution ?? SCULPT_BAKE_LIMITS.defaultResolution, SCULPT_BAKE_LIMITS.resolution, 'resolution');
  if (options.low !== undefined && options.targetFaces !== undefined) {
    throw invalidField('targetFaces', options.targetFaces, 'nothing when options.low is given; pass one of them');
  }
  const targetFaces = options.targetFaces === undefined
    ? Math.min(SCULPT_BAKE_LIMITS.lowTriangles[1], Math.max(SCULPT_BAKE_LIMITS.lowTriangles[0], Math.ceil(highTriangles * DEFAULT_TARGET_SHARE)))
    : integerInRange(options.targetFaces, SCULPT_BAKE_LIMITS.lowTriangles, 'targetFaces');
  if (options.low === undefined && targetFaces >= highTriangles) {
    throw invalidField('targetFaces', targetFaces, `a number below the ${highTriangles} triangles of the high mesh`);
  }
  if (options.cage !== undefined) numberInRange(options.cage, [1e-9, 1e9], 'cage');
  if (options.rayDistance !== undefined) numberInRange(options.rayDistance, [1e-9, 1e9], 'rayDistance');
  const bleed = integerInRange(options.bleed ?? 0, MESH_MAP_LIMITS.bleed, 'bleed');
  const rays = integerInRange(options.rays ?? 16, MESH_MAP_LIMITS.rays, 'rays');
  const seed = integerInRange(options.seed ?? 0, [0, 0xffffffff], 'seed');
  return { resolution, targetFaces, cage: options.cage, rayDistance: options.rayDistance, bleed, rays, seed };
}

function decimatedLowGeometry(highGeometry, targetFaces) {
  const highMesh = meshFromGeometry(highGeometry, { quads: false });
  const ratio = Math.min(1, targetFaces / highMesh.faceCount);
  const { mesh } = decimateMesh(highMesh, { ratio });
  return extractRender(mesh).geometry;
}

function unwrappedGeometry(lowGeometry) {
  const { mesh } = unwrapUv(meshFromGeometry(lowGeometry, { quads: false }));
  return extractRender(mesh).geometry;
}

function lowMeshOf(options, highGeometry, settings) {
  if (options.low === undefined) {
    const decimated = decimatedLowGeometry(highGeometry, settings.targetFaces);
    return unwrappedGeometry(decimated);
  }
  const given = checkedGeometry(options.low, 'options.low', { allowMissingUvs: true });
  return given.uvs === undefined ? unwrappedGeometry(given) : given;
}

// Casts the same ray as the normal bake from every covered texel and measures where the high surface lies along the low normal.
function measureAgainstHigh(lowGeometry, highGeometry, { resolution, cage, rayDistance }) {
  const surface = prepareSurface(lowGeometry, 'normal', { resolution });
  const normals = triangleNormals(lowGeometry.positions, surface.corners);
  const { index } = createSurfaceIndex(highGeometry, triangleCorners(highGeometry));
  const cageMeters = cage ?? meshExtent(lowGeometry.positions) * 0.1;
  const reach = rayDistance === undefined ? cageMeters * 2 : cageMeters + rayDistance;
  let covered = 0;
  let missed = 0;
  let farthest = 0;
  try {
    for (let texel = 0; texel < surface.triangleOf.length; texel++) {
      const triangle = surface.triangleOf[texel];
      if (triangle < 0) continue;
      covered++;
      const normal = [normals[triangle * 3], normals[triangle * 3 + 1], normals[triangle * 3 + 2]];
      const origin = [0, 1, 2].map(axis => surface.points[texel * 3 + axis] + normal[axis] * cageMeters);
      const found = index.firstHit(origin, normal.map(value => -value), reach);
      if (!found) {
        missed++;
        continue;
      }
      farthest = Math.max(farthest, Math.abs(found.distance - cageMeters));
    }
  } finally {
    index.dispose();
  }
  return { covered, missShare: covered === 0 ? 1 : missed / covered, maxDistance: farthest };
}

function trianglesOf(geometry) {
  return geometry.indices.length / 3;
}

/**
 * Bake a sculpt onto a low mesh in one call. `highMesh` is renderer geometry `{ positions: Float32Array, indices:
 * Uint32Array }` of 4 to 200000 triangles. The low mesh is `options.low` (the same geometry shape, with `uvs`, or
 * without them to have them unwrapped), or the high mesh decimated to `options.targetFaces` triangles (4 to 20000,
 * default a quarter of the high mesh) and unwrapped. Returns `{ mesh, maps: { normal, ao, curvature }, report }`: `mesh`
 * is `{ positions, normals?, indices, uvs }`, each map is `{ width, height, data }` RGBA bytes, and `report` is
 * `{ faces: { high, low }, resolution, coveredTexels, missShare, maxDistance }`. `missShare` is the share of covered
 * texels whose ray met no high surface; `maxDistance` is the largest distance, in metres, between the low surface and
 * the high surface along the low face normal over those texel samples. The normal map comes from the high mesh; AO and
 * curvature are baked from the low mesh itself. Options: resolution (8 to 2048, 512), cage, rayDistance and bleed (as
 * `bakeHighToLowNormalMap`), rays (1 to 64, 16; AO) and seed. The inputs are not changed and the same input gives the
 * same bytes. Throws, with what to pass instead, on a value out of range.
 */
export function bakeSculptToLowMesh(highMesh, options = {}) {
  const highGeometry = checkedGeometry(highMesh, 'highMesh', { allowMissingUvs: true });
  const settings = checkedOptions(highGeometry, options);
  const lowGeometry = lowMeshOf(options, highGeometry, settings);
  const lowTriangles = trianglesOf(lowGeometry);
  if (lowTriangles > SCULPT_BAKE_LIMITS.lowTriangles[1]) {
    throw invalidField('options.low triangles', lowTriangles, `at most ${SCULPT_BAKE_LIMITS.lowTriangles[1]} triangles`);
  }
  const bakeOptions = { resolution: settings.resolution, cage: settings.cage, rayDistance: settings.rayDistance, bleed: settings.bleed };
  const normal = bakeHighToLowNormalMap(lowGeometry, highGeometry, bakeOptions);
  const mapOptions = { resolution: settings.resolution, rays: settings.rays, seed: settings.seed };
  const ao = bakeMeshMap(lowGeometry, 'ao', mapOptions);
  const curvature = bakeMeshMap(lowGeometry, 'curvature', { resolution: settings.resolution });
  const measured = measureAgainstHigh(lowGeometry, highGeometry, bakeOptions);
  const report = Object.freeze({
    faces: Object.freeze({ high: trianglesOf(highGeometry), low: lowTriangles }),
    resolution: settings.resolution,
    coveredTexels: measured.covered,
    missShare: measured.missShare,
    maxDistance: measured.maxDistance,
  });
  return Object.freeze({ mesh: lowGeometry, maps: Object.freeze({ normal, ao, curvature }), report });
}
