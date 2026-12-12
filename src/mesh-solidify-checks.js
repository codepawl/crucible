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
const RADIUS_CELL_TOLERANCES = 8;
const RADIUS_MARGIN_TOLERANCES = 2.5;

function cornerDistance(mesh, first, second) {
  const from = first * 3;
  const to = second * 3;
  return Math.hypot(mesh.positions[from] - mesh.positions[to], mesh.positions[from + 1] - mesh.positions[to + 1], mesh.positions[from + 2] - mesh.positions[to + 2]);
}

const SMALL_FACE_CORNERS = 16;

function gridKey(mesh, vertex, tolerance, stepX, stepY, stepZ) {
  return `${Math.floor(mesh.positions[vertex * 3] / tolerance) + stepX},${Math.floor(mesh.positions[vertex * 3 + 1] / tolerance) + stepY},${Math.floor(mesh.positions[vertex * 3 + 2] / tolerance) + stepZ}`;
}

/** True when every corner of `from` has a corner of `to` within the tolerance; a large face looks the corners up in a grid of one tolerance. */
function coversCorners(mesh, from, to, tolerance) {
  const fromStart = mesh.faceOffsets[from];
  const toStart = mesh.faceOffsets[to];
  const count = mesh.faceOffsets[from + 1] - fromStart;
  const grid = count > SMALL_FACE_CORNERS ? new Map() : null;
  for (let other = 0; grid && other < count; other++) {
    const vertex = mesh.cornerVertices[toStart + other];
    const key = gridKey(mesh, vertex, tolerance, 0, 0, 0);
    if (grid.has(key)) grid.get(key).push(vertex);
    else grid.set(key, [vertex]);
  }
  for (let corner = 0; corner < count; corner++) {
    const vertex = mesh.cornerVertices[fromStart + corner];
    let found = false;
    if (grid) {
      for (let x = -1; x <= 1 && !found; x++) {
        for (let y = -1; y <= 1 && !found; y++) {
          for (let z = -1; z <= 1 && !found; z++) found = grid.get(gridKey(mesh, vertex, tolerance, x, y, z))?.some(other => cornerDistance(mesh, vertex, other) <= tolerance) ?? false;
        }
      }
    } else {
      for (let other = 0; other < count && !found; other++) found = cornerDistance(mesh, vertex, mesh.cornerVertices[toStart + other]) <= tolerance;
    }
    if (!found) return false;
  }
  return true;
}

/**
 * True when the faces have the same number of corners and every corner of each has a corner of the other within the tolerance, whichever
 * way they wind or where they start. Looking both ways does not depend on the order of the corners, and a large face costs time linear in them.
 */
function sameCorners(mesh, firstFace, secondFace, tolerance) {
  if (mesh.faceOffsets[firstFace + 1] - mesh.faceOffsets[firstFace] !== mesh.faceOffsets[secondFace + 1] - mesh.faceOffsets[secondFace]) return false;
  return coversCorners(mesh, firstFace, secondFace, tolerance) && coversCorners(mesh, secondFace, firstFace, tolerance);
}

/** One number per bin. Two bins may share it; that only adds candidates, which `sameCorners` then tests, so a clash never changes the answer. */
function binHash(count, cellX, cellY, cellZ, cellRadius) {
  return (Math.imul(count, 0x27d4eb2f) ^ Math.imul(cellX, 0x9e3779b1) ^ Math.imul(cellY, 0x85ebca6b) ^ Math.imul(cellZ, 0xc2b2ae35) ^ Math.imul(cellRadius, 0x165667b1)) | 0;
}

/** Largest distance from the centre to a corner. Faces over the same points share it, so concentric faces of other sizes fall into other bins. */
function faceRadius(mesh, face, centre) {
  let largest = 0;
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
    const vertex = mesh.cornerVertices[corner] * 3;
    const dx = mesh.positions[vertex] - centre[0];
    const dy = mesh.positions[vertex + 1] - centre[1];
    const dz = mesh.positions[vertex + 2] - centre[2];
    largest = Math.max(largest, dx * dx + dy * dy + dz * dz);
  }
  return Math.sqrt(largest);
}

// The middle of the face box, not the mean of its corners: a corner listed twice shifts the mean, and faces over the same points must share a bin.
function faceCentre(mesh, face, into) {
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  for (let axis = 0; axis < 3; axis++) {
    let low = Infinity;
    let high = -Infinity;
    for (let corner = start; corner < end; corner++) {
      const value = mesh.positions[mesh.cornerVertices[corner] * 3 + axis];
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    into[axis] = (low + high) / 2;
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
 * Faces are binned by their corner count, their centre in cells of four tolerances and their radius (see `faceRadius`) in cells of eight;
 * a face looks into a neighbour cell only along an axis where its value is within the margin of the cell border, so a pair split by a
 * border is found and most faces visit one cell. Concentric faces of other sizes, or with other corner counts, are never compared.
 */
export function assertNoCoincidentFaces(mesh) {
  const tolerance = Math.max(meshDiagonal(mesh) * COINCIDENT_TOLERANCE, 1e-30);
  const cellSizes = [CELL_TOLERANCES, CELL_TOLERANCES, CELL_TOLERANCES, RADIUS_CELL_TOLERANCES].map(value => value * tolerance);
  const margins = [CELL_MARGIN_TOLERANCES, CELL_MARGIN_TOLERANCES, CELL_MARGIN_TOLERANCES, RADIUS_MARGIN_TOLERANCES].map(value => value * tolerance);
  const cells = new Map();
  const centres = new Float64Array(mesh.faceCount * 3);
  const binValues = [0, 0, 0, 0];
  const centre = [0, 0, 0];
  const cell = [0, 0, 0, 0];
  const lowSteps = [0, 0, 0, 0];
  const highSteps = [0, 0, 0, 0];
  for (let face = 0; face < mesh.faceCount; face++) {
    faceCentre(mesh, face, centre);
    const count = mesh.faceOffsets[face + 1] - mesh.faceOffsets[face];
    for (let axis = 0; axis < 3; axis++) {
      centres[face * 3 + axis] = centre[axis];
      binValues[axis] = centre[axis];
    }
    binValues[3] = faceRadius(mesh, face, centre);
    for (let axis = 0; axis < 4; axis++) {
      cell[axis] = Math.floor(binValues[axis] / cellSizes[axis]);
      const inside = binValues[axis] - cell[axis] * cellSizes[axis];
      lowSteps[axis] = inside < margins[axis] ? -1 : 0;
      highSteps[axis] = cellSizes[axis] - inside < margins[axis] ? 1 : 0;
    }
    let twin = -1;
    let twinRank = Infinity;
    for (let x = lowSteps[0]; x <= highSteps[0]; x++) {
      for (let y = lowSteps[1]; y <= highSteps[1]; y++) {
        for (let z = lowSteps[2]; z <= highSteps[2]; z++) {
          for (let radius = lowSteps[3]; radius <= highSteps[3]; radius++) {
            for (const other of cells.get(binHash(count, cell[0] + x, cell[1] + y, cell[2] + z, cell[3] + radius)) ?? []) {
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
    }
    if (twin >= 0) throw new RangeError(`solidify complex found faces ${twin} and ${face} on the same points; two faces on top of each other have no volume between them. Delete one of them, or weld the mesh and remove doubles.`);
    const key = binHash(count, cell[0], cell[1], cell[2], cell[3]);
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
