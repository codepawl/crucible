import { buildTriangleBvh, rayBoxDistance, traverseTriangleBvh } from './triangle-bvh.js';
import { intersectRayTriangle, readTriangle } from './triangle-math.js';
import { triangulatedSurface } from './mesh-surface-distance.js';

// Checks that run around complex solidify: faces on top of each other are refused before building, and the finished shell is
// tested for vertices whose offset passes through another face (thickness larger than the gap there).

const COINCIDENT_TOLERANCE = 1e-6;
const MAX_OVERLAP_RAYS = 150_000;
const HIT_MARGIN = 1e-6;

/** Length of the diagonal of the box around the mesh, from the extent on each axis so it does not change when the mesh moves. */
export function meshDiagonal(mesh) {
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

function facePoints(mesh, face) {
  const points = [];
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
    const vertex = mesh.cornerVertices[corner] * 3;
    points.push([mesh.positions[vertex], mesh.positions[vertex + 1], mesh.positions[vertex + 2]]);
  }
  return points;
}

function sameCorners(first, second, tolerance) {
  if (first.length !== second.length) return false;
  const used = new Set();
  return first.every(point => {
    const match = second.findIndex((other, index) => !used.has(index) && Math.hypot(point[0] - other[0], point[1] - other[1], point[2] - other[2]) <= tolerance);
    if (match < 0) return false;
    used.add(match);
    return true;
  });
}

/**
 * Two faces over the same points (the same vertices, or points within a millionth of the mesh size of each other), whatever their
 * winding, make slabs that fill the same space: the union has no volume there. Refuse them and say which faces to look at.
 * Faces are binned by their centre and compared with the faces in the 27 cells around it, so a pair split by a cell border is found too.
 */
export function assertNoCoincidentFaces(mesh) {
  const tolerance = Math.max(meshDiagonal(mesh) * COINCIDENT_TOLERANCE, 1e-30);
  const cells = new Map();
  for (let face = 0; face < mesh.faceCount; face++) {
    const points = facePoints(mesh, face);
    const cell = [0, 1, 2].map(axis => Math.floor(points.reduce((sum, point) => sum + point[axis], 0) / points.length / tolerance));
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        for (let z = -1; z <= 1; z++) {
          const others = cells.get(`${cell[0] + x},${cell[1] + y},${cell[2] + z}`) ?? [];
          const twin = others.find(other => sameCorners(points, other.points, tolerance));
          if (twin) throw new RangeError(`solidify complex found faces ${twin.face} and ${face} on the same points; two faces on top of each other have no volume between them. Delete one of them, or weld the mesh and remove doubles.`);
        }
      }
    }
    const key = cell.join(',');
    cells.set(key, [...(cells.get(key) ?? []), { face, points }]);
  }
}

/**
 * Cast a ray from the source vertex of every shell vertex along its offset, as far as the offset is long, and count the ones that meet a
 * face of the source mesh that does not touch that vertex first: there the thickness is larger than the gap and the shell overlaps itself.
 * Returns {} when none does, else { thicknessExceedsGap: true, overlappingVertices, smallestGap } (the shortest distance to such a face).
 * Only shell vertices that move are tested. Past `maxRays` of them every nth one is tested and `overlapSampled` is true, also when none hits.
 */
export function measureShellOverlap(mesh, shellSources, shellShifts, maxRays = MAX_OVERLAP_RAYS) {
  const { positions, indices } = triangulatedSurface(mesh);
  const bvh = buildTriangleBvh(positions, indices);
  const moving = [];
  for (let shellVertex = 0; shellVertex < shellSources.length; shellVertex++) {
    if (Math.hypot(shellShifts[shellVertex * 3], shellShifts[shellVertex * 3 + 1], shellShifts[shellVertex * 3 + 2]) > 0) moving.push(shellVertex);
  }
  const stride = Math.max(1, Math.ceil(moving.length / maxRays));
  const triangle = new Float64Array(9);
  const origin = [0, 0, 0];
  const direction = [0, 0, 0];
  let overlapping = 0;
  let smallestGap = Infinity;
  for (let position = 0; position < moving.length; position += stride) {
    const shellVertex = moving[position];
    const length = Math.hypot(shellShifts[shellVertex * 3], shellShifts[shellVertex * 3 + 1], shellShifts[shellVertex * 3 + 2]);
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
  const sampled = stride > 1 ? { overlapSampled: true } : {};
  if (overlapping === 0) return sampled;
  return { thicknessExceedsGap: true, overlappingVertices: overlapping, smallestGap, ...sampled };
}
