import { buildTriangleBvh, rayBoxDistance, traverseTriangleBvh } from './triangle-bvh.js';
import { intersectRayTriangle, readTriangle } from './triangle-math.js';
import { triangulatedSurface } from './mesh-surface-distance.js';

// Checks that run around complex solidify: faces on top of each other are refused before building, and the finished shell is
// tested for vertices whose offset passes through another face (thickness larger than the gap there).

const COINCIDENT_TOLERANCE = 1e-6;
const MAX_OVERLAP_RAYS = 150_000;
const HIT_MARGIN = 1e-6;

function meshDiagonal(mesh) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], mesh.positions[vertex * 3 + axis]);
      high[axis] = Math.max(high[axis], mesh.positions[vertex * 3 + axis]);
    }
  }
  return Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
}

/**
 * Two faces over the same points (the same vertices, or points that coincide within a millionth of the mesh size), whatever their
 * winding, make slabs that fill the same space: the union has no volume there. Refuse them and say which faces to look at.
 */
export function assertNoCoincidentFaces(mesh) {
  const step = Math.max(meshDiagonal(mesh) * COINCIDENT_TOLERANCE, Number.MIN_VALUE);
  const seen = new Map();
  for (let face = 0; face < mesh.faceCount; face++) {
    const points = [];
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner] * 3;
      points.push(`${Math.round(mesh.positions[vertex] / step)},${Math.round(mesh.positions[vertex + 1] / step)},${Math.round(mesh.positions[vertex + 2] / step)}`);
    }
    const key = points.sort().join(';');
    if (seen.has(key)) {
      throw new RangeError(`solidify complex found faces ${seen.get(key)} and ${face} on the same points; two faces on top of each other have no volume between them. Delete one of them, or weld the mesh and remove doubles.`);
    }
    seen.set(key, face);
  }
}

/**
 * Cast a ray from the source vertex of every shell vertex along its offset, as far as the offset is long, and count the ones that meet a
 * face of the source mesh that does not touch that vertex first: there the thickness is larger than the gap and the shell overlaps itself.
 * Returns {} when none does, else { thicknessExceedsGap: true, overlappingVertices, smallestGap } (the shortest distance to such a face).
 * Past MAX_OVERLAP_RAYS shell vertices every nth one is tested and `overlapSampled` is true.
 */
export function measureShellOverlap(mesh, shellSources, shellShifts) {
  const { positions, indices } = triangulatedSurface(mesh);
  const bvh = buildTriangleBvh(positions, indices);
  const stride = Math.max(1, Math.ceil(shellSources.length / MAX_OVERLAP_RAYS));
  const triangle = new Float64Array(9);
  const origin = [0, 0, 0];
  const direction = [0, 0, 0];
  let overlapping = 0;
  let smallestGap = Infinity;
  for (let shellVertex = 0; shellVertex < shellSources.length; shellVertex += stride) {
    const length = Math.hypot(shellShifts[shellVertex * 3], shellShifts[shellVertex * 3 + 1], shellShifts[shellVertex * 3 + 2]);
    if (!(length > 0)) continue;
    const source = shellSources[shellVertex];
    for (let axis = 0; axis < 3; axis++) {
      origin[axis] = positions[source * 3 + axis];
      direction[axis] = shellShifts[shellVertex * 3 + axis] / length;
    }
    let nearest = length * (1 - HIT_MARGIN);
    let hit = false;
    traverseTriangleBvh(bvh, (bounds, offset) => rayBoxDistance(origin, direction, bounds, offset), score => score <= nearest, triangleId => {
      if (indices[triangleId * 3] === source || indices[triangleId * 3 + 1] === source || indices[triangleId * 3 + 2] === source) return false;
      readTriangle(positions, indices, triangleId, triangle);
      const distance = intersectRayTriangle(origin, direction, triangle);
      if (distance >= 0 && distance < nearest) {
        nearest = distance;
        hit = true;
      }
      return false;
    });
    if (!hit) continue;
    overlapping++;
    smallestGap = Math.min(smallestGap, nearest);
  }
  if (overlapping === 0) return {};
  return { thicknessExceedsGap: true, overlappingVertices: overlapping, smallestGap, ...(stride > 1 ? { overlapSampled: true } : {}) };
}
