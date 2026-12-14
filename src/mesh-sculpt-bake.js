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
  highTriangles: Object.freeze([4, 100_000]),
  lowTriangles: Object.freeze([MIN_DECIMATED_TRIANGLES, 10_000]),
  resolution: Object.freeze([8, 1024]),
  defaultResolution: 512,
  // Estimated milliseconds of work (see estimatedWorkMs); a call above it is refused before any work starts.
  workBudgetMs: 10_000,
});
// Milliseconds measured on a busy laptop (docs/sculpt.md), so a quiet machine is faster: decimating costs per high face,
// unwrapping per low face, the normal bake, its distance check and the curvature bake per covered texel, and the
// occlusion bake per ray.
const HIGH_FACE_MS = 0.025;
const LOW_FACE_MS = 0.06;
const TEXEL_MS = 0.012;
const RAY_MS = 0.0018;
// A closed mesh unwrapped by this module covers about half of the map; UVs the caller made may cover all of it.
const UNWRAPPED_COVERED_SHARE = 0.5;
const FLAT_CHANNEL = 128;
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
  for (const value of positions) {
    if (!Number.isFinite(value)) throw invalidField(`${label}.positions`, value, 'finite numbers only; remove or fix the NaN and Infinity positions');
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

export function estimatedWorkMs({ highTriangles, lowTriangles, resolution, rays, coveredShare = UNWRAPPED_COVERED_SHARE }) {
  const coveredTexels = resolution * resolution * coveredShare;
  return highTriangles * HIGH_FACE_MS + lowTriangles * LOW_FACE_MS + coveredTexels * (TEXEL_MS + rays * RAY_MS);
}

// Every limit of the later steps (the occlusion ray budget included) is checked here, so a call that cannot finish is
// refused at once and not after the first bake.
function checkWorkBudget(work) {
  const estimate = estimatedWorkMs(work);
  if (estimate <= SCULPT_BAKE_LIMITS.workBudgetMs) return;
  const { highTriangles, lowTriangles, resolution, rays } = work;
  throw invalidField(
    'work estimate',
    `${Math.round(estimate / 100) / 10} s`,
    `at most ${SCULPT_BAKE_LIMITS.workBudgetMs / 1000} s of work for ${highTriangles} high triangles, ${lowTriangles} low triangles, resolution ${resolution} and ${rays} rays; lower resolution, rays (the occlusion bake costs most) or targetFaces`,
  );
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
  const suppliedUvs = options.low?.uvs !== undefined;
  const lowTriangles = options.low === undefined
    ? targetFaces
    : checkedGeometry(options.low, 'options.low', { allowMissingUvs: true }).indices.length / 3;
  checkWorkBudget({ highTriangles, lowTriangles, resolution, rays, coveredShare: suppliedUvs ? 1 : UNWRAPPED_COVERED_SHARE });
  return { suppliedUvs, resolution, targetFaces, cage: options.cage, rayDistance: options.rayDistance, bleed, rays, seed };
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
  return options.low.uvs === undefined ? unwrappedGeometry(options.low) : options.low;
}

// The UV area of every triangle that has a surface area, with a count of the ones that have none in UV space.
function triangleUvAreas(geometry) {
  const { positions, indices, uvs } = geometry;
  const areas = [];
  let nonFinite = false;
  let zeroArea = 0;
  for (let triangle = 0; triangle < indices.length / 3; triangle++) {
    const [first, second, third] = [indices[triangle * 3], indices[triangle * 3 + 1], indices[triangle * 3 + 2]];
    const edgeOne = [0, 1, 2].map(axis => positions[second * 3 + axis] - positions[first * 3 + axis]);
    const edgeTwo = [0, 1, 2].map(axis => positions[third * 3 + axis] - positions[first * 3 + axis]);
    const surfaceArea = Math.hypot(
      edgeOne[1] * edgeTwo[2] - edgeOne[2] * edgeTwo[1],
      edgeOne[2] * edgeTwo[0] - edgeOne[0] * edgeTwo[2],
      edgeOne[0] * edgeTwo[1] - edgeOne[1] * edgeTwo[0],
    );
    const uvArea = (uvs[second * 2] - uvs[first * 2]) * (uvs[third * 2 + 1] - uvs[first * 2 + 1])
      - (uvs[third * 2] - uvs[first * 2]) * (uvs[second * 2 + 1] - uvs[first * 2 + 1]);
    if (!Number.isFinite(uvArea)) nonFinite = true;
    else if (surfaceArea > 0 && Math.abs(uvArea) < 1e-20) zeroArea++;
    else if (surfaceArea > 0) areas.push(uvArea);
  }
  return { areas, nonFinite, zeroArea };
}

// The path tracer builds each triangle's bitangent along dP/dv, while the baker always uses normal x tangent. They agree
// where the UV triangle winds like the surface (positive UV area) and differ where it is mirrored. True when every
// triangle is mirrored.
function allTrianglesMirrored(geometry) {
  const { areas, nonFinite, zeroArea } = triangleUvAreas(geometry);
  if (nonFinite) throw invalidField('options.low.uvs', 'NaN or Infinity', 'finite numbers only; unwrap the mesh again or leave out the UVs');
  if (zeroArea > 0) {
    throw invalidField('options.low.uvs', `${zeroArea} triangles with zero UV area`, 'UVs that give every triangle an area; unwrap the mesh again or leave out the UVs');
  }
  const mirrored = areas.filter(area => area < 0).length;
  const upright = areas.length - mirrored;
  if (mirrored > 0 && upright > 0) {
    throw invalidField('options.low.uvs', 'mixed UV winding', `${upright} triangles wound like the surface and ${mirrored} mirrored; unwrap the mesh again or pass a low mesh without mirrored islands`);
  }
  return mirrored > 0;
}

// Texels that carry a tilt get their green channel inverted; flat texels stay flat.
function withGreenInverted(map) {
  const data = Uint8ClampedArray.from(map.data);
  for (let offset = 1; offset < data.length; offset += 4) {
    if (data[offset] !== FLAT_CHANNEL) data[offset] = 255 - data[offset];
  }
  return Object.freeze({ width: map.width, height: map.height, data });
}

function copiedGeometry(geometry) {
  const copy = { positions: Float32Array.from(geometry.positions), indices: Uint32Array.from(geometry.indices), uvs: Float32Array.from(geometry.uvs) };
  if (geometry.normals instanceof Float32Array) copy.normals = Float32Array.from(geometry.normals);
  return copy;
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
 * Uint32Array }` of 4 to 100000 triangles. The low mesh is `options.low` (the same geometry shape, with `uvs`, or
 * without them to have them unwrapped), or the high mesh decimated to `options.targetFaces` triangles (4 to 10000,
 * default a quarter of the high mesh) and unwrapped. Returns `{ mesh, maps: { normal, ao, curvature }, report }`: `mesh`
 * is `{ positions, normals?, indices, uvs }` (a copy when `options.low` is given), each map is `{ width, height, data }`
 * RGBA bytes, and `report` is `{ faces: { high, low }, resolution, coveredTexels, missShare, maxDistance, flippedGreen }`.
 * `missShare` is the share of covered texels whose ray met no high surface; `maxDistance` is the largest distance, in
 * metres, between the low surface and the high surface along the low face normal over those texel samples;
 * `flippedGreen` is true when every UV triangle of the low mesh is mirrored and the green channel was inverted so the
 * path tracer reads it right. The normal map comes from the high mesh; AO and curvature are baked from the low mesh
 * itself. Options: resolution (8 to 1024, 512), cage, rayDistance and bleed (as `bakeHighToLowNormalMap`), rays (1 to
 * 64, 16; AO) and seed. A call whose estimated work passes `SCULPT_BAKE_LIMITS.workBudgetMs` is refused before any work.
 * The inputs are not changed and the same input gives the same bytes. Throws, with what to pass instead, on a value out
 * of range, UVs that are not finite or have zero area, or a low mesh with both mirrored and unmirrored UV triangles.
 */
export function bakeSculptToLowMesh(highMesh, options = {}) {
  const highGeometry = checkedGeometry(highMesh, 'highMesh', { allowMissingUvs: true });
  const settings = checkedOptions(highGeometry, options);
  const lowGeometry = lowMeshOf(options, highGeometry, settings);
  const lowTriangles = trianglesOf(lowGeometry);
  if (lowTriangles > SCULPT_BAKE_LIMITS.lowTriangles[1]) {
    throw invalidField('low mesh triangles', lowTriangles, `at most ${SCULPT_BAKE_LIMITS.lowTriangles[1]} triangles; pass a smaller targetFaces, since decimation stops early on a mesh with many boundaries or sharp features`);
  }
  checkWorkBudget({ highTriangles: trianglesOf(highGeometry), lowTriangles, resolution: settings.resolution, rays: settings.rays, coveredShare: settings.suppliedUvs ? 1 : UNWRAPPED_COVERED_SHARE });
  const mirrored = allTrianglesMirrored(lowGeometry);
  const bakeOptions = { resolution: settings.resolution, cage: settings.cage, rayDistance: settings.rayDistance, bleed: settings.bleed };
  const baked = bakeHighToLowNormalMap(lowGeometry, highGeometry, bakeOptions);
  const normal = mirrored ? withGreenInverted(baked) : baked;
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
    flippedGreen: mirrored,
  });
  return Object.freeze({ mesh: options.low === undefined ? lowGeometry : copiedGeometry(lowGeometry), maps: Object.freeze({ normal, ao, curvature }), report });
}
