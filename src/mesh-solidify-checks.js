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

const CELL_TOLERANCES = 4;
const CELL_MARGIN_TOLERANCES = 1.5;

function cornerDistance(mesh, first, second) {
  const from = first * 3;
  const to = second * 3;
  return Math.hypot(mesh.positions[from] - mesh.positions[to], mesh.positions[from + 1] - mesh.positions[to + 1], mesh.positions[from + 2] - mesh.positions[to + 2]);
}

/** True when every corner of one face has its own corner of the other face within the tolerance, whichever way the faces wind. */
function sameCorners(mesh, firstFace, secondFace, tolerance) {
  const firstStart = mesh.faceOffsets[firstFace];
  const secondStart = mesh.faceOffsets[secondFace];
  const count = mesh.faceOffsets[firstFace + 1] - firstStart;
  if (count !== mesh.faceOffsets[secondFace + 1] - secondStart) return false;
  const used = new Uint8Array(count);
  for (let corner = 0; corner < count; corner++) {
    const vertex = mesh.cornerVertices[firstStart + corner];
    let match = -1;
    for (let other = 0; other < count && match < 0; other++) {
      if (!used[other] && cornerDistance(mesh, vertex, mesh.cornerVertices[secondStart + other]) <= tolerance) match = other;
    }
    if (match < 0) return false;
    used[match] = 1;
  }
  return true;
}

function faceCentre(mesh, face, into) {
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  for (let axis = 0; axis < 3; axis++) {
    let sum = 0;
    for (let corner = start; corner < end; corner++) sum += mesh.positions[mesh.cornerVertices[corner] * 3 + axis];
    into[axis] = sum / (end - start);
  }
}

/** Where a twin sits among the 27 cells of one tolerance around a face, in the order they were first searched, so a face with several twins names the same one. */
function twinPosition(centres, other, centre, tolerance) {
  let position = 0;
  for (let axis = 0; axis < 3; axis++) {
    const step = Math.floor(centres[other * 3 + axis] / tolerance) - Math.floor(centre[axis] / tolerance);
    position = position * 3 + Math.min(1, Math.max(-1, step)) + 1;
  }
  return position;
}

/**
 * Two faces over the same points (the same vertices, or points within a millionth of the mesh size of each other), whatever their
 * winding, make slabs that fill the same space: the union has no volume there. Refuse them and say which faces to look at.
 * Faces are binned by their centre in cells of four tolerances; a face looks into a neighbour cell only along an axis where its centre
 * is within one and a half tolerances of the cell border, so a pair split by a border is found and most faces visit one cell.
 */
export function assertNoCoincidentFaces(mesh) {
  const tolerance = Math.max(meshDiagonal(mesh) * COINCIDENT_TOLERANCE, 1e-30);
  const cellSize = tolerance * CELL_TOLERANCES;
  const cells = new Map();
  const centres = new Float64Array(mesh.faceCount * 3);
  const centre = [0, 0, 0];
  const cell = [0, 0, 0];
  const lowSteps = [0, 0, 0];
  const highSteps = [0, 0, 0];
  for (let face = 0; face < mesh.faceCount; face++) {
    faceCentre(mesh, face, centre);
    for (let axis = 0; axis < 3; axis++) {
      centres[face * 3 + axis] = centre[axis];
      cell[axis] = Math.floor(centre[axis] / cellSize);
      const inside = centre[axis] - cell[axis] * cellSize;
      lowSteps[axis] = inside < tolerance * CELL_MARGIN_TOLERANCES ? -1 : 0;
      highSteps[axis] = cellSize - inside < tolerance * CELL_MARGIN_TOLERANCES ? 1 : 0;
    }
    let twin = -1;
    let twinRank = Infinity;
    for (let x = lowSteps[0]; x <= highSteps[0]; x++) {
      for (let y = lowSteps[1]; y <= highSteps[1]; y++) {
        for (let z = lowSteps[2]; z <= highSteps[2]; z++) {
          for (const other of cells.get(`${cell[0] + x},${cell[1] + y},${cell[2] + z}`) ?? []) {
            if (!sameCorners(mesh, face, other, tolerance)) continue;
            const rank = twinPosition(centres, other, centre, tolerance);
            if (rank < twinRank || (rank === twinRank && other < twin)) {
              twin = other;
              twinRank = rank;
            }
          }
        }
      }
    }
    if (twin >= 0) throw new RangeError(`solidify complex found faces ${twin} and ${face} on the same points; two faces on top of each other have no volume between them. Delete one of them, or weld the mesh and remove doubles.`);
    const key = `${cell[0]},${cell[1]},${cell[2]}`;
    const members = cells.get(key);
    if (members) members.push(face);
    else cells.set(key, [face]);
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
