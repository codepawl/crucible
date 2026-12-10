import { createMeshData, meshBounds } from './mesh-data.js';
import { lintMesh } from './mesh-lint.js';
import { vertexNormals } from './mesh-normals.js';
import { MAX_REMESH_RESOLUTION, remeshMesh } from './mesh-remesh.js';
import { createSurfaceDistance, surfaceDeviation, triangulatedSurface } from './mesh-surface-distance.js';
import { closestPointOnTriangle, readTriangle } from './triangle-math.js';
import { requireFiniteInRange } from './modeling-limits.js';
import { MAX_RETOPO_FACES, MAX_RETOPO_RELAX_ITERATIONS, MIN_RETOPO_FACES, RETOPO_MODES } from './mesh-operations.js';

// Retopo: rebuild a dense mesh as a closed quad surface of about `targetFaces` faces. The remesh grid is searched
// until the face count lands within the tolerance, vertices are relaxed along the surface, and every pass pulls them
// back onto the source. The quads are uniform: they do not follow edge flow.

const RETOPO_FACE_TOLERANCE = 0.15;
const RELAX_STEP = 0.5;
const SEARCH_ATTEMPTS = 10;

function checkOptions(mesh, { targetFaces, mode, relaxIterations }) {
  if (!Number.isInteger(targetFaces) || targetFaces < MIN_RETOPO_FACES || targetFaces > MAX_RETOPO_FACES) {
    throw new RangeError(`retopo: targetFaces was ${targetFaces}; pass a whole number from ${MIN_RETOPO_FACES} to ${MAX_RETOPO_FACES}, such as 1000.`);
  }
  if (!RETOPO_MODES.includes(mode)) {
    throw new RangeError(`retopo: mode was "${mode}"; pass one of ${RETOPO_MODES.join(', ')}.`);
  }
  requireFiniteInRange('retopo', 'relaxIterations', relaxIterations, 0, MAX_RETOPO_RELAX_ITERATIONS, true);
  if (mesh.faceCount === 0) throw new RangeError('retopo needs a mesh with at least one face.');
}

function surfaceArea(mesh) {
  const { positions, indices } = triangulatedSurface(mesh);
  let area = 0;
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const [first, second, third] = [0, 1, 2].map(corner => indices[triangle + corner] * 3);
    const ux = positions[second] - positions[first];
    const uy = positions[second + 1] - positions[first + 1];
    const uz = positions[second + 2] - positions[first + 2];
    const vx = positions[third] - positions[first];
    const vy = positions[third + 1] - positions[first + 1];
    const vz = positions[third + 2] - positions[first + 2];
    area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return area;
}

/** Remesh at the resolution whose face count lands closest to the target; throws when none lands inside the tolerance. */
function searchResolution(mesh, targetFaces, mode) {
  const bounds = meshBounds(mesh);
  const longest = Math.max(...bounds.max.map((value, axis) => value - bounds.min[axis]));
  const area = surfaceArea(mesh);
  const tried = [];
  let best = null;
  let resolution = Math.min(MAX_REMESH_RESOLUTION, Math.max(4, longest * Math.sqrt(targetFaces / Math.max(area, 1e-30))));
  for (let attempt = 0; attempt < SEARCH_ATTEMPTS; attempt++) {
    const outcome = remeshMesh(mesh, { mode, resolution });
    const faces = outcome.mesh.faceCount;
    tried.push(`${faces} faces at resolution ${Number(resolution.toPrecision(4))}`);
    if (!best || Math.abs(faces - targetFaces) < Math.abs(best.mesh.faceCount - targetFaces)) best = { ...outcome, resolution };
    if (Math.abs(faces - targetFaces) <= RETOPO_FACE_TOLERANCE * targetFaces) return best;
    const next = Math.min(MAX_REMESH_RESOLUTION, Math.max(4, resolution * Math.sqrt(targetFaces / faces)));
    if (next === resolution) break;
    resolution = next;
  }
  throw new RangeError(`retopo could not land within ${RETOPO_FACE_TOLERANCE * 100}% of ${targetFaces} faces (tried ${tried.join('; ')}). Pass a targetFaces the remesh grid can reach, up to ${MAX_REMESH_RESOLUTION} cells along the longest side.`);
}

export function vertexNeighbours(mesh) {
  const neighbours = Array.from({ length: mesh.vertexCount }, () => new Set());
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner];
      const next = mesh.cornerVertices[corner + 1 < end ? corner + 1 : start];
      neighbours[vertex].add(next);
      neighbours[next].add(vertex);
    }
  }
  return neighbours.map(set => [...set].sort((a, b) => a - b));
}

/** One relax pass: each vertex steps toward the mean of its neighbours, with the step along the normal removed; `pinned` flags hold vertices still. */
export function relaxTangentially(mesh, positions, neighbours, step = RELAX_STEP, pinned = null) {
  const normals = vertexNormals(createMeshData({ positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices }));
  const relaxed = Float32Array.from(positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const around = neighbours[vertex];
    if (around.length === 0 || pinned?.[vertex]) continue;
    const toMean = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      let mean = 0;
      for (const other of around) mean += positions[other * 3 + axis];
      toMean[axis] = mean / around.length - positions[vertex * 3 + axis];
    }
    const along = toMean[0] * normals[vertex * 3] + toMean[1] * normals[vertex * 3 + 1] + toMean[2] * normals[vertex * 3 + 2];
    for (let axis = 0; axis < 3; axis++) {
      relaxed[vertex * 3 + axis] += step * (toMean[axis] - along * normals[vertex * 3 + axis]);
    }
  }
  return relaxed;
}

export function createSurfaceProjector(source) {
  const distanceService = createSurfaceDistance(source);
  const { positions, indices } = triangulatedSurface(source);
  const triangle = new Float64Array(9);
  const point = [0, 0, 0];
  const closest = [0, 0, 0];
  return function projectOnto(vertexPositions) {
    const projected = Float32Array.from(vertexPositions);
    for (let vertex = 0; vertex < projected.length / 3; vertex++) {
      for (let axis = 0; axis < 3; axis++) point[axis] = projected[vertex * 3 + axis];
      const { triangle: triangleId } = distanceService.query(point);
      if (triangleId < 0) continue;
      readTriangle(positions, indices, triangleId, triangle);
      closestPointOnTriangle(point, triangle, closest);
      for (let axis = 0; axis < 3; axis++) projected[vertex * 3 + axis] = closest[axis];
    }
    return projected;
  };
}

/**
 * Rebuild `mesh` as a closed quad mesh of about `targetFaces` faces (within 15%). `mode` is `sharp` for a closed,
 * outward-facing mesh or `soup` for open or messy polygon soups; `relaxIterations` (0 to 16, default 3) relax-and-project passes.
 * Returns `{ mesh, report }` with the face count, quad share, lint scores and the deviation from the source.
 */
export function retopoMesh(mesh, { targetFaces, mode = 'sharp', relaxIterations = 3 } = {}) {
  checkOptions(mesh, { targetFaces, mode, relaxIterations });
  const found = searchResolution(mesh, targetFaces, mode);
  const quads = found.mesh;
  const neighbours = vertexNeighbours(quads);
  const projectOnto = createSurfaceProjector(mesh);
  let positions = quads.positions;
  for (let pass = 0; pass < relaxIterations; pass++) {
    positions = projectOnto(relaxTangentially(quads, positions, neighbours));
  }
  positions = projectOnto(positions);
  const retopo = createMeshData({ positions, faceOffsets: quads.faceOffsets, cornerVertices: quads.cornerVertices });

  const lint = lintMesh(retopo);
  const bounds = meshBounds(mesh);
  const diagonal = Math.hypot(...bounds.max.map((value, axis) => value - bounds.min[axis]));
  const deviation = surfaceDeviation(retopo, mesh);
  let quadFaces = 0;
  for (let face = 0; face < retopo.faceCount; face++) {
    if (retopo.faceOffsets[face + 1] - retopo.faceOffsets[face] === 4) quadFaces++;
  }
  const report = {
    faces: retopo.faceCount,
    targetFaces,
    quadShare: quadFaces / retopo.faceCount,
    resolution: Number(found.resolution.toPrecision(5)),
    topologyScore: lint.topologyScore,
    quadQuality: lint.quadQuality,
    deviation: Number(deviation.hausdorff.toPrecision(5)),
    relativeDeviation: Number((deviation.hausdorff / diagonal).toPrecision(4)),
    voxelSize: found.voxelSize,
  };
  return { mesh: retopo, report };
}
