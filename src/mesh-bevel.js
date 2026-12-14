import { createMeshData, TAG_PREFIX } from './mesh-data.js';
import { editMesh } from './mesh-edit.js';
import { edgePairProblem } from './mesh-edit-field.js';
import { faceNormals } from './mesh-normals.js';
import { selectFaces, selectByProblem } from './mesh-select.js';
import { EDGE_PATTERN_KEYS, VERTEX_PATTERN_KEYS, requirePatternRules } from './mesh-select-hooks.js';
import { MeshBuilder } from './mesh-stack.js';
import { requireFiniteInRange } from './modeling-limits.js';
import { curveChords, curveProfileValue } from './mesh-bevel-profile.js';

export const MAX_BEVEL_SEGMENTS = 16;
export const MAX_BEVEL_WIDTH = 1e6;
export const BEVEL_AFFECT_TYPES = Object.freeze(['edges', 'vertices']);
export const BEVEL_OFFSET_TYPES = Object.freeze(['offset', 'width', 'depth', 'percent', 'absolute']);
export const BEVEL_VMESH_METHODS = Object.freeze(['grid_fill', 'cutoff']);
export const BEVEL_MITER_MODES = Object.freeze(['sharp', 'patch', 'arc']);

let bevelAccelerator = null;

/** Install an optional Rust or WASM accelerator function for `bevelEdges`, or pass `null` to clear it. */
export function setBevelAccelerator(accelerator) {
  if (accelerator !== null && typeof accelerator !== 'function') {
    throw new TypeError('Bevel accelerator must be a function or null.');
  }
  bevelAccelerator = accelerator;
}

/**
 * Edge selection rules (loop, ring, checker and random wrap another edge rule: mesh-select-rules.js):
 *   { "between": [faceRule, faceRule] }  edges shared by a face matching the first rule and one matching the second
 *   { "angle": 30 }                      edges whose two faces bend by at least this many degrees
 *   { "boundaryOf": faceRule }           edges between a matching face and a non-matching one
 *   { "along": [x, y, z], "maxAngle": 10 } edges parallel to a direction (either way) within maxAngle degrees
 *   { "all": true } every edge with two faces; { "open": true } every boundary edge, or { "open": { "inside": { min, max } } } those in a box
 *   { "edges": [[a, b], ...] }           the edges between these vertex pairs (MeshData vertex indices, either order), boundary edges too
 */
export function selectEdges(mesh, rule, table, depth = 0) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new TypeError('Edge rule must be an object.');
  const keys = Object.keys(rule);
  const mask = new Uint8Array(mesh.edgeCount);
  const facesOf = edge => table.faces[edge];
  for (const alone of ['edges', 'open']) if (rule[alone] !== undefined && keys.length > 1) throw new TypeError(`Edge rule ${alone} does not take ${keys.filter(key => key !== alone).join(', ')}; pass it alone or another edge rule without it.`);
  if (rule.problem !== undefined) return selectByProblem(mesh, rule, 'edges');
  if (EDGE_PATTERN_KEYS.some(key => rule[key] !== undefined)) return requirePatternRules(rule, EDGE_PATTERN_KEYS).edge(mesh, rule, inner => selectEdges(mesh, inner, table, depth + 1), depth);
  if (keys.length !== 1 && rule.along === undefined) throw new TypeError('Edge rule takes exactly one of between, angle, boundaryOf, along, open, all, edges.');
  if (rule.open !== undefined) return selectOpenEdges(mesh, rule, table);
  if (rule.edges !== undefined) return selectEdgesByVertexPairs(mesh, rule.edges);
  if (rule.all === true) {
    for (let edge = 0; edge < mesh.edgeCount; edge++) mask[edge] = facesOf(edge).length === 2 ? 1 : 0;
    return mask;
  }
  if (rule.angle !== undefined) {
    if (!Number.isFinite(rule.angle) || rule.angle < 0 || rule.angle > 180) throw new RangeError('Edge rule angle is degrees from 0 to 180.');
    const { normals } = faceNormals(mesh);
    const limit = Math.cos(rule.angle * Math.PI / 180) + 1e-9;
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const faces = facesOf(edge);
      if (faces.length !== 2) continue;
      const [first, second] = faces;
      const cosine = normals[first * 3] * normals[second * 3] + normals[first * 3 + 1] * normals[second * 3 + 1] + normals[first * 3 + 2] * normals[second * 3 + 2];
      if (cosine <= limit) mask[edge] = 1;
    }
    return mask;
  }
  if (rule.along !== undefined) {
    const extra = keys.filter(key => key !== 'along' && key !== 'maxAngle');
    if (extra.length) throw new TypeError(`Edge rule along does not take ${extra.join(', ')}.`);
    if (!Array.isArray(rule.along) || rule.along.length !== 3 || !rule.along.every(Number.isFinite)) throw new TypeError('along needs a direction [x, y, z].');
    const direction = normalize(rule.along);
    if (vectorLength(direction) === 0) throw new RangeError('along cannot be zero.');
    const maxAngle = rule.maxAngle ?? 10;
    if (!Number.isFinite(maxAngle) || maxAngle < 0 || maxAngle > 90) throw new RangeError('maxAngle is degrees from 0 to 90.');
    const limit = Math.cos(maxAngle * Math.PI / 180) - 1e-9;
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const first = mesh.edgeVertices[edge * 2] * 3;
      const second = mesh.edgeVertices[edge * 2 + 1] * 3;
      const edgeVector = normalize([
        mesh.positions[second] - mesh.positions[first],
        mesh.positions[second + 1] - mesh.positions[first + 1],
        mesh.positions[second + 2] - mesh.positions[first + 2],
      ]);
      if (Math.abs(dot(edgeVector, direction)) >= limit) mask[edge] = 1;
    }
    return mask;
  }
  if (rule.between !== undefined) {
    if (!Array.isArray(rule.between) || rule.between.length !== 2) throw new TypeError('between needs two face rules.');
    const first = selectFaces(mesh, rule.between[0]);
    const second = selectFaces(mesh, rule.between[1]);
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const faces = facesOf(edge);
      if (faces.length !== 2) continue;
      const [left, right] = faces;
      if ((first[left] && second[right]) || (first[right] && second[left])) mask[edge] = 1;
    }
    return mask;
  }
  if (rule.boundaryOf !== undefined) {
    const selected = selectFaces(mesh, rule.boundaryOf);
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const faces = facesOf(edge);
      if (faces.length === 2 && selected[faces[0]] !== selected[faces[1]]) mask[edge] = 1;
    }
    return mask;
  }
  throw new TypeError('Edge rule takes exactly one of between, angle, boundaryOf, along, open, all, edges.');
}

function selectEdgesByVertexPairs(mesh, pairs) {
  const problem = edgePairProblem(pairs);
  if (problem) throw new TypeError(`Edge rule edges got ${JSON.stringify(pairs)?.slice(0, 80)}; pass ${problem}.`);
  const wanted = new Map();
  for (const [first, second] of pairs) {
    if (first >= mesh.vertexCount || second >= mesh.vertexCount) {
      throw new RangeError(`Edge rule edges names vertex ${Math.max(first, second)}, but the mesh has ${mesh.vertexCount} vertices (0 to ${mesh.vertexCount - 1}) at this edit.`);
    }
    wanted.set(Math.min(first, second) * mesh.vertexCount + Math.max(first, second), [first, second]);
  }
  const mask = new Uint8Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    const key = Math.min(first, second) * mesh.vertexCount + Math.max(first, second);
    if (wanted.delete(key)) mask[edge] = 1;
  }
  if (wanted.size) {
    const [first, second] = wanted.values().next().value;
    throw new RangeError(`Edge rule edges names [${first}, ${second}], which is not an edge of this mesh: no face joins those two vertices. Pass vertices that share a face edge.`);
  }
  return mask;
}

function selectOpenEdges(mesh, rule, table) {
  const mask = new Uint8Array(mesh.edgeCount);
  const box = rule.open === true ? null : rule.open?.inside;
  if (!box && rule.open !== true) throw new TypeError('Edge rule open is true or { "inside": { "min": [x, y, z], "max": [x, y, z] } }.');
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.faces[edge].length !== 1) continue;
    const first = mesh.edgeVertices[edge * 2] * 3;
    const second = mesh.edgeVertices[edge * 2 + 1] * 3;
    const inside = !box || [0, 1, 2].every(axis => {
      const middle = (mesh.positions[first + axis] + mesh.positions[second + axis]) / 2;
      return middle >= box.min[axis] - 1e-6 && middle <= box.max[axis] + 1e-6;
    });
    mask[edge] = inside ? 1 : 0;
  }
  return mask;
}

function selectVerticesForBevel(mesh, rule, table, depth = 0) {
  if (rule && typeof rule === 'object' && VERTEX_PATTERN_KEYS.some(key => rule[key] !== undefined)) {
    return requirePatternRules(rule, VERTEX_PATTERN_KEYS).vertex(mesh, rule, inner => selectVerticesForBevel(mesh, inner, table, depth + 1), depth);
  }
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new TypeError(`Vertex rule takes one of all, vertices, valence, inside, ${VERTEX_PATTERN_KEYS.join(', ')}.`);
  }
  const keys = Object.keys(rule);
  if (rule.edges !== undefined || rule.along !== undefined || rule.angle !== undefined || rule.between !== undefined || rule.boundaryOf !== undefined || rule.open !== undefined) {
    const edgeMask = selectEdges(mesh, rule, table);
    const vertexMask = new Uint8Array(mesh.vertexCount);
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (!edgeMask[edge]) continue;
      vertexMask[mesh.edgeVertices[edge * 2]] = 1;
      vertexMask[mesh.edgeVertices[edge * 2 + 1]] = 1;
    }
    return vertexMask;
  }
  if (keys.length !== 1) throw new TypeError(`Vertex rule takes exactly one of all, vertices, valence, inside, ${VERTEX_PATTERN_KEYS.join(', ')}.`);
  const mask = new Uint8Array(mesh.vertexCount);
  if (rule.all === true) return mask.fill(1);
  if (Array.isArray(rule.vertices)) {
    for (const vertex of rule.vertices) {
      if (!Number.isInteger(vertex) || vertex < 0 || vertex >= mesh.vertexCount) {
        throw new RangeError(`Vertex ${vertex} does not exist: this mesh has ${mesh.vertexCount} vertices (0 to ${mesh.vertexCount - 1}) at this edit.`);
      }
      mask[vertex] = 1;
    }
    return mask;
  }
  if (Number.isInteger(rule.valence)) {
    const counts = new Uint32Array(mesh.vertexCount);
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      counts[mesh.edgeVertices[edge * 2]]++;
      counts[mesh.edgeVertices[edge * 2 + 1]]++;
    }
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      mask[vertex] = counts[vertex] === rule.valence ? 1 : 0;
    }
    return mask;
  }
  if (rule.inside && Array.isArray(rule.inside.min) && Array.isArray(rule.inside.max)) {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      mask[vertex] = [0, 1, 2].every(axis => {
        const value = mesh.positions[vertex * 3 + axis];
        return value >= rule.inside.min[axis] - 1e-6 && value <= rule.inside.max[axis] + 1e-6;
      }) ? 1 : 0;
    }
    return mask;
  }
  throw new TypeError('Vertex rule takes exactly one of all, vertices (indices), valence (integer), inside ({ min, max }).');
}

/** Faces of every MeshData edge. */
export function edgeFaces(mesh) {
  const faces = Array.from({ length: mesh.edgeCount }, () => []);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) faces[mesh.cornerEdges[corner]].push(face);
  }
  return { faces };
}

const CLAMP_FRACTION = 0.5;
const MINIMUM_PROFILE = 0.001;
const MAXIMUM_PROFILE = 0.99;
const PROFILE_CIRCLE_EXPONENT = 2.0;
const PROFILE_LINE_EXPONENT = 1.0;
const REACH_SAMPLES = 64;

const CIRCLE_FULLNESS_BY_SEGMENTS = [
  0.0,
  0.559,
  0.642,
  0.551,
  0.646,
  0.624,
  0.646,
  0.619,
  0.647,
  0.639,
  0.647,
];

const subtract = (first, second) => [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
const add = (first, second) => [first[0] + second[0], first[1] + second[1], first[2] + second[2]];
const scale = (vector, factor) => [vector[0] * factor, vector[1] * factor, vector[2] * factor];
const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
const cross = (first, second) => [
  first[1] * second[2] - first[2] * second[1],
  first[2] * second[0] - first[0] * second[2],
  first[0] * second[1] - first[1] * second[0],
];
const vectorLength = vector => Math.hypot(vector[0], vector[1], vector[2]);
const distanceBetween = (first, second) => vectorLength(subtract(first, second));
const normalize = vector => {
  const size = vectorLength(vector);
  return size === 0 ? [0, 0, 0] : scale(vector, 1 / size);
};
const midpoint = (first, second) => [
  (first[0] + second[0]) * 0.5,
  (first[1] + second[1]) * 0.5,
  (first[2] + second[2]) * 0.5,
];
const averageFour = (first, second, third, fourth) => [
  (first[0] + second[0] + third[0] + fourth[0]) * 0.25,
  (first[1] + second[1] + third[1] + fourth[1]) * 0.25,
  (first[2] + second[2] + third[2] + fourth[2]) * 0.25,
];

function profileExponent(profile) {
  const exponent = -Math.LN2 / Math.log(Math.sqrt(Math.max(profile, MINIMUM_PROFILE)));
  if (Math.abs(exponent - PROFILE_CIRCLE_EXPONENT) < 1e-4) return PROFILE_CIRCLE_EXPONENT;
  if (Math.abs(exponent - PROFILE_LINE_EXPONENT) < 1e-4) return PROFILE_LINE_EXPONENT;
  return exponent;
}

function superellipseCoordinate(xValue, exponent, largeExponent) {
  if (largeExponent) {
    const inner = Math.max(0, 1.0 - Math.pow(Math.max(0, xValue), exponent));
    return Math.pow(inner, 1.0 / exponent);
  }
  const inner = Math.max(0, 1.0 - Math.pow(Math.max(0, 1.0 - xValue), exponent));
  return 1.0 - Math.pow(inner, 1.0 / exponent);
}

function findSuperellipseChordEndpoint(xStart, targetDistance, exponent, largeExponent) {
  const yStart = superellipseCoordinate(xStart, exponent, largeExponent);
  const tolerance = 1e-13;
  const maxIterations = 10;
  let minimumX = Math.min(1.0, xStart + (Math.SQRT2 / 2.0) * targetDistance);
  let maximumX = Math.min(1.0, xStart + targetDistance);
  let minimumY = superellipseCoordinate(minimumX, exponent, largeExponent);
  let maximumY = superellipseCoordinate(maximumX, exponent, largeExponent);
  let maximumError = Math.hypot(maximumX - xStart, maximumY - yStart) - targetDistance;
  let minimumError = Math.hypot(minimumX - xStart, minimumY - yStart) - targetDistance;
  if (Math.abs(maximumError - minimumError) < 1e-15) return maximumX;
  let candidateX = maximumX - maximumError * (maximumX - minimumX) / (maximumError - minimumError);
  let lastUpdatedUpper = true;

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const candidateY = superellipseCoordinate(candidateX, exponent, largeExponent);
    const candidateError = Math.hypot(candidateX - xStart, candidateY - yStart) - targetDistance;
    if (Math.abs(candidateError) < tolerance) break;
    if (candidateError < 0) {
      minimumX = candidateX;
      minimumY = candidateY;
      minimumError = candidateError;
      const denom = !lastUpdatedUpper ? (maximumError * 0.5 - minimumError) : (maximumError - minimumError);
      candidateX = Math.abs(denom) < 1e-15
        ? (minimumX + maximumX) * 0.5
        : (!lastUpdatedUpper
            ? (maximumError * 0.5 * minimumX - minimumError * maximumX) / denom
            : maximumX - maximumError * (maximumX - minimumX) / denom);
      lastUpdatedUpper = false;
    } else {
      maximumX = candidateX;
      maximumY = candidateY;
      maximumError = candidateError;
      const denom = lastUpdatedUpper ? (maximumError - minimumError * 0.5) : (maximumError - minimumError);
      candidateX = Math.abs(denom) < 1e-15
        ? (minimumX + maximumX) * 0.5
        : (lastUpdatedUpper
            ? (maximumError * minimumX - minimumError * 0.5 * maximumX) / denom
            : maximumX - maximumError * (maximumX - minimumX) / denom);
      lastUpdatedUpper = true;
    }
  }
  return candidateX;
}

/** Equidistant 2D superellipse sample coordinates `(xValues[k], yValues[k])` from `(0, 1)` to `(1, 0)`. */
function findEvenSuperellipseChords(segments, exponent) {
  const xValues = new Float64Array(segments + 1);
  const yValues = new Float64Array(segments + 1);
  const isOdd = segments % 2 === 1;
  if (Math.abs(exponent - PROFILE_LINE_EXPONENT) < 1e-4) {
    for (let step = 0; step <= segments; step++) {
      xValues[step] = step / segments;
      yValues[step] = 1.0 - step / segments;
    }
    return { xValues, yValues };
  }
  if (Math.abs(exponent - PROFILE_CIRCLE_EXPONENT) < 1e-4) {
    const angleStep = (Math.PI * 0.5) / segments;
    for (let step = 0; step <= segments; step++) {
      xValues[step] = Math.sin(step * angleStep);
      yValues[step] = Math.cos(step * angleStep);
    }
    return { xValues, yValues };
  }

  const maxIndex = Math.floor((segments + 1) / 2) - 1;
  const largeExponent = exponent > 1.0;
  const diagonalPoint = largeExponent ? Math.pow(0.5, 1.0 / exponent) : 1.0 - Math.pow(0.5, 1.0 / exponent);
  for (let step = 0; step <= maxIndex; step++) {
    xValues[step] = (step * diagonalPoint * 2.0) / segments;
    yValues[step] = superellipseCoordinate(xValues[step], exponent, largeExponent);
  }
  yValues[0] = 1.0;

  const smoothTolerance = 1e-7;
  for (let iteration = 0; iteration < 10; iteration++) {
    let total = 0.0;
    let minSegment = 2.0;
    let maxSegment = 0.0;
    for (let step = 0; step < maxIndex; step++) {
      const length = Math.hypot(xValues[step + 1] - xValues[step], yValues[step + 1] - yValues[step]);
      total += length;
      if (length > maxSegment) maxSegment = length;
      if (length < minSegment) minSegment = length;
    }
    let average;
    if (isOdd) {
      total += (Math.SQRT2 / 2.0) * (yValues[maxIndex] - xValues[maxIndex]);
      average = total / (maxIndex + 0.5);
    } else {
      total += Math.hypot(xValues[maxIndex] - diagonalPoint, yValues[maxIndex] - diagonalPoint);
      average = total / (maxIndex + 1.0);
    }
    if (maxSegment - average <= smoothTolerance && minSegment - average >= -smoothTolerance) {
      break;
    }
    for (let step = 1; step <= maxIndex; step++) {
      xValues[step] = findSuperellipseChordEndpoint(xValues[step - 1], average, exponent, largeExponent);
      yValues[step] = superellipseCoordinate(xValues[step], exponent, largeExponent);
    }
  }

  if (!isOdd) {
    xValues[maxIndex + 1] = diagonalPoint;
    yValues[maxIndex + 1] = diagonalPoint;
  }
  for (let step = maxIndex + 1; step <= segments; step++) {
    yValues[step] = xValues[segments - step];
    xValues[step] = yValues[segments - step];
  }
  if (!largeExponent) {
    for (let step = 0; step <= segments; step++) {
      const originalX = xValues[step];
      xValues[step] = 1.0 - yValues[step];
      yValues[step] = 1.0 - originalX;
    }
  }
  return { xValues, yValues };
}

function profileDepthReach(exponent) {
  const { xValues, yValues } = findEvenSuperellipseChords(REACH_SAMPLES, exponent);
  let reach = 1.0;
  for (let step = 1; step < REACH_SAMPLES; step++) {
    const startWeight = 1.0 - xValues[step];
    const endWeight = 1.0 - yValues[step];
    reach = Math.max(reach, startWeight + endWeight);
  }
  return reach;
}

function sabinGamma(valence) {
  if (valence < 3) return 0.0;
  if (valence === 3) return 0.065247584;
  if (valence === 4) return 0.25;
  if (valence === 5) return 0.401983447;
  if (valence === 6) return 0.523423277;
  const cosine = Math.cos(Math.PI / valence);
  const c2 = cosine * cosine;
  const c4 = c2 * c2;
  const c6 = c4 * c2;
  const yTerm = Math.pow(Math.sqrt(3) * Math.sqrt(64.0 * c6 - 144.0 * c4 + 135.0 * c2 - 27.0) + 9.0 * cosine, 1.0 / 3.0);
  const root = 0.480749856769136 * yTerm - (0.231120424783545 * (12.0 * c2 - 9.0)) / yTerm;
  return (cosine * root + 2.0 * c2 - 1.0) / (root * root * (cosine * root + 1.0));
}

function findProfileFullness(profile, segments, exponent) {
  if (Math.abs(exponent - PROFILE_LINE_EXPONENT) < 1e-4) return 0.0;
  if (Math.abs(exponent - PROFILE_CIRCLE_EXPONENT) < 1e-4 && segments >= 1 && segments <= CIRCLE_FULLNESS_BY_SEGMENTS.length) {
    return CIRCLE_FULLNESS_BY_SEGMENTS[segments - 1];
  }
  return segments % 2 === 0
    ? 2.4506 * profile - 0.000003 * segments - 0.6266
    : 2.3635 * profile + 0.000152 * segments - 0.6060;
}

function createVmeshGrid(sideCount, segments) {
  const halfSegments = Math.floor(segments / 2);
  const strideRow = segments + 1;
  const strideSide = (halfSegments + 1) * strideRow;
  const coordinates = Array.from({ length: sideCount * strideSide }, () => [0, 0, 0]);
  return { sideCount, segments, halfSegments, isOdd: segments % 2 === 1, strideRow, strideSide, coordinates };
}

function vmeshSlot(grid, sideIndex, ringIndex, segmentIndex) {
  return sideIndex * grid.strideSide + ringIndex * grid.strideRow + segmentIndex;
}

function vmeshCanonicalCoord(grid, sideIndex, ringIndex, segmentIndex) {
  const { sideCount, segments, halfSegments, isOdd } = grid;
  const oddOffset = isOdd ? 1 : 0;
  if (!isOdd && ringIndex === halfSegments && segmentIndex === halfSegments) {
    return grid.coordinates[vmeshSlot(grid, 0, ringIndex, segmentIndex)];
  }
  if (ringIndex <= halfSegments - 1 + oddOffset && segmentIndex <= halfSegments) {
    return grid.coordinates[vmeshSlot(grid, sideIndex, ringIndex, segmentIndex)];
  }
  if (segmentIndex <= halfSegments) {
    return grid.coordinates[vmeshSlot(grid, (sideIndex + sideCount - 1) % sideCount, segmentIndex, segments - ringIndex)];
  }
  return grid.coordinates[vmeshSlot(grid, (sideIndex + 1) % sideCount, segments - segmentIndex, ringIndex)];
}

function isVmeshCanonical(grid, sideIndex, ringIndex, segmentIndex) {
  const half = grid.halfSegments;
  if (grid.isOdd) return ringIndex <= half && segmentIndex <= half;
  return (ringIndex < half && segmentIndex <= half) || (ringIndex === half && segmentIndex === half && sideIndex === 0);
}

function copyEquivVmeshCoords(grid) {
  const { sideCount, segments, halfSegments } = grid;
  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    for (let ringIndex = 0; ringIndex <= halfSegments; ringIndex++) {
      for (let segmentIndex = 0; segmentIndex <= segments; segmentIndex++) {
        if (isVmeshCanonical(grid, sideIndex, ringIndex, segmentIndex)) continue;
        grid.coordinates[vmeshSlot(grid, sideIndex, ringIndex, segmentIndex)] = [
          ...vmeshCanonicalCoord(grid, sideIndex, ringIndex, segmentIndex),
        ];
      }
    }
  }
}

function cubicSubdivideVmesh(gridIn, profileSampler) {
  const sideCount = gridIn.sideCount;
  const inSegments = gridIn.segments;
  const inHalf = gridIn.halfSegments;
  const outSegments = 2 * inSegments;
  const gridOut = createVmeshGrid(sideCount, outSegments);

  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    gridOut.coordinates[vmeshSlot(gridOut, sideIndex, 0, 0)] = [...gridIn.coordinates[vmeshSlot(gridIn, sideIndex, 0, 0)]];
    for (let segmentIndex = 1; segmentIndex < inSegments; segmentIndex++) {
      const point = [...gridIn.coordinates[vmeshSlot(gridIn, sideIndex, 0, segmentIndex)]];
      const previousPoint = gridIn.coordinates[vmeshSlot(gridIn, sideIndex, 0, segmentIndex - 1)];
      const nextPoint = gridIn.coordinates[vmeshSlot(gridIn, sideIndex, 0, segmentIndex + 1)];
      const secondDifference = add(add(previousPoint, nextPoint), scale(point, -2.0));
      const smoothed = add(point, scale(secondDifference, -1.0 / 6.0));
      const canon = vmeshCanonicalCoord(gridOut, sideIndex, 0, 2 * segmentIndex);
      canon[0] = smoothed[0];
      canon[1] = smoothed[1];
      canon[2] = smoothed[2];
    }
  }

  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    for (let segmentIndex = 1; segmentIndex < outSegments; segmentIndex += 2) {
      const point = profileSampler(sideIndex, segmentIndex, outSegments);
      const previousPoint = vmeshCanonicalCoord(gridOut, sideIndex, 0, segmentIndex - 1);
      const nextPoint = vmeshCanonicalCoord(gridOut, sideIndex, 0, segmentIndex + 1);
      const secondDifference = add(add(previousPoint, nextPoint), scale(point, -2.0));
      const smoothed = add(point, scale(secondDifference, -1.0 / 6.0));
      const canon = vmeshCanonicalCoord(gridOut, sideIndex, 0, segmentIndex);
      canon[0] = smoothed[0];
      canon[1] = smoothed[1];
      canon[2] = smoothed[2];
    }
  }
  copyEquivVmeshCoords(gridOut);

  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    for (let segmentIndex = 0; segmentIndex < inSegments; segmentIndex++) {
      gridIn.coordinates[vmeshSlot(gridIn, sideIndex, 0, segmentIndex)] = [
        ...gridOut.coordinates[vmeshSlot(gridOut, sideIndex, 0, 2 * segmentIndex)],
      ];
    }
  }
  copyEquivVmeshCoords(gridIn);

  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    for (let ringIndex = 0; ringIndex < inHalf; ringIndex++) {
      for (let segmentIndex = 0; segmentIndex < inHalf; segmentIndex++) {
        gridOut.coordinates[vmeshSlot(gridOut, sideIndex, 2 * ringIndex + 1, 2 * segmentIndex + 1)] = averageFour(
          gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex, segmentIndex)],
          gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex, segmentIndex + 1)],
          gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex + 1, segmentIndex)],
          gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex + 1, segmentIndex + 1)],
        );
      }
    }
  }

  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    for (let ringIndex = 0; ringIndex < inHalf; ringIndex++) {
      for (let segmentIndex = 1; segmentIndex <= inHalf; segmentIndex++) {
        gridOut.coordinates[vmeshSlot(gridOut, sideIndex, 2 * ringIndex + 1, 2 * segmentIndex)] = averageFour(
          gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex, segmentIndex)],
          gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex + 1, segmentIndex)],
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex + 1, 2 * segmentIndex - 1),
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex + 1, 2 * segmentIndex + 1),
        );
      }
    }
  }

  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    for (let ringIndex = 1; ringIndex < inHalf; ringIndex++) {
      for (let segmentIndex = 0; segmentIndex < inHalf; segmentIndex++) {
        gridOut.coordinates[vmeshSlot(gridOut, sideIndex, 2 * ringIndex, 2 * segmentIndex + 1)] = averageFour(
          gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex, segmentIndex)],
          gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex, segmentIndex + 1)],
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex - 1, 2 * segmentIndex + 1),
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex + 1, 2 * segmentIndex + 1),
        );
      }
    }
  }

  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    for (let ringIndex = 1; ringIndex < inHalf; ringIndex++) {
      for (let segmentIndex = 1; segmentIndex <= inHalf; segmentIndex++) {
        const edgeAverage = averageFour(
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex, 2 * segmentIndex - 1),
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex, 2 * segmentIndex + 1),
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex - 1, 2 * segmentIndex),
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex + 1, 2 * segmentIndex),
        );
        const faceAverage = averageFour(
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex - 1, 2 * segmentIndex - 1),
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex + 1, 2 * segmentIndex - 1),
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex - 1, 2 * segmentIndex + 1),
          vmeshCanonicalCoord(gridOut, sideIndex, 2 * ringIndex + 1, 2 * segmentIndex + 1),
        );
        const original = gridIn.coordinates[vmeshSlot(gridIn, sideIndex, ringIndex, segmentIndex)];
        gridOut.coordinates[vmeshSlot(gridOut, sideIndex, 2 * ringIndex, 2 * segmentIndex)] = add(
          add(edgeAverage, scale(faceAverage, -0.25)),
          scale(original, 0.25),
        );
      }
    }
  }
  copyEquivVmeshCoords(gridOut);

  const centerGamma = sabinGamma(sideCount);
  let centerEdgeSum = [0, 0, 0];
  let centerFaceSum = [0, 0, 0];
  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    centerEdgeSum = add(centerEdgeSum, gridOut.coordinates[vmeshSlot(gridOut, sideIndex, inSegments, inSegments - 1)]);
    centerFaceSum = add(centerFaceSum, gridOut.coordinates[vmeshSlot(gridOut, sideIndex, inSegments - 1, inSegments - 1)]);
    centerFaceSum = add(centerFaceSum, gridOut.coordinates[vmeshSlot(gridOut, sideIndex, inSegments - 1, inSegments + 1)]);
  }
  const newCenter = add(
    add(
      scale(centerEdgeSum, 1.0 / sideCount),
      scale(centerFaceSum, -centerGamma / (2.0 * sideCount)),
    ),
    scale(gridIn.coordinates[vmeshSlot(gridIn, 0, inHalf, inHalf)], centerGamma),
  );
  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    gridOut.coordinates[vmeshSlot(gridOut, sideIndex, inSegments, inSegments)] = [...newCenter];
  }

  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    const nextSide = (sideIndex + 1) % sideCount;
    for (let segmentIndex = 0; segmentIndex <= outSegments; segmentIndex++) {
      const boundaryPoint = profileSampler(sideIndex, segmentIndex, outSegments);
      gridOut.coordinates[vmeshSlot(gridOut, sideIndex, 0, segmentIndex)] = [...boundaryPoint];
      if (segmentIndex >= inSegments && segmentIndex < outSegments) {
        gridOut.coordinates[vmeshSlot(gridOut, nextSide, outSegments - segmentIndex, 0)] = [...boundaryPoint];
      }
    }
  }
  return gridOut;
}

function fillFractionArray(pointSampler, count) {
  const fractions = new Float64Array(count + 1);
  let total = 0.0;
  let previous = pointSampler(0);
  for (let step = 0; step < count; step++) {
    const next = pointSampler(step + 1);
    total += distanceBetween(previous, next);
    fractions[step + 1] = total;
    previous = next;
  }
  if (total > 0.0) {
    for (let step = 1; step <= count; step++) fractions[step] /= total;
  } else {
    fractions[count] = 1.0;
  }
  return fractions;
}

function interpolateFractionRange(fractions, count, target) {
  for (let step = 0; step < count; step++) {
    if (target <= fractions[step + 1]) {
      const remainder = target - fractions[step];
      let rest = remainder === 0.0 ? 0.0 : remainder / (fractions[step + 1] - fractions[step]);
      if (step === count - 1 && rest === 1.0) return { index: count, rest: 0.0 };
      return { index: step, rest };
    }
  }
  return { index: count, rest: 0.0 };
}

function interpolateVmesh(gridIn, targetSegments, profileSampler) {
  const sideCount = gridIn.sideCount;
  const inSegments = gridIn.segments;
  const outHalf = Math.floor(targetSegments / 2);
  const outOddOffset = targetSegments % 2;
  const gridOut = createVmeshGrid(sideCount, targetSegments);
  const epsilon = 1e-5;

  const previousInFractions = fillFractionArray(step => gridIn.coordinates[vmeshSlot(gridIn, sideCount - 1, 0, step)], inSegments);
  let previousOutFractions = fillFractionArray(step => profileSampler(sideCount - 1, step, targetSegments), targetSegments);
  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    const inFractions = fillFractionArray(step => gridIn.coordinates[vmeshSlot(gridIn, sideIndex, 0, step)], inSegments);
    const outFractions = fillFractionArray(step => profileSampler(sideIndex, step, targetSegments), targetSegments);
    for (let ringIndex = 0; ringIndex <= outHalf - 1 + outOddOffset; ringIndex++) {
      for (let segmentIndex = 0; segmentIndex <= outHalf; segmentIndex++) {
        const kMatch = interpolateFractionRange(inFractions, inSegments, outFractions[segmentIndex]);
        const prevMatch = interpolateFractionRange(previousInFractions, inSegments, previousOutFractions[targetSegments - ringIndex]);
        let jIn = inSegments - prevMatch.index;
        let restJ = -prevMatch.rest;
        if (restJ > -epsilon) {
          restJ = 0.0;
        } else {
          jIn -= 1;
          restJ = 1.0 + restJ;
        }
        let result;
        if (restJ < epsilon && kMatch.rest < epsilon) {
          result = [...vmeshCanonicalCoord(gridIn, sideIndex, jIn, kMatch.index)];
        } else {
          const jStep = restJ < epsilon || jIn === inSegments ? 0 : 1;
          const kStep = kMatch.rest < epsilon || kMatch.index === inSegments ? 0 : 1;
          const p00 = vmeshCanonicalCoord(gridIn, sideIndex, jIn, kMatch.index);
          const p10 = vmeshCanonicalCoord(gridIn, sideIndex, jIn, kMatch.index + kStep);
          const p11 = vmeshCanonicalCoord(gridIn, sideIndex, jIn + jStep, kMatch.index + kStep);
          const p01 = vmeshCanonicalCoord(gridIn, sideIndex, jIn + jStep, kMatch.index);
          const bottom = add(p00, scale(subtract(p10, p00), kMatch.rest));
          const top = add(p01, scale(subtract(p11, p01), kMatch.rest));
          result = add(bottom, scale(subtract(top, bottom), restJ));
        }
        gridOut.coordinates[vmeshSlot(gridOut, sideIndex, ringIndex, segmentIndex)] = result;
      }
    }
    previousInFractions.set(inFractions);
    previousOutFractions = outFractions;
  }
  copyEquivVmeshCoords(gridOut);
  return gridOut;
}

function snapToSuperellipsoid(coordinate, exponent) {
  if (Math.abs(exponent - PROFILE_CIRCLE_EXPONENT) < 1e-4) {
    return normalize(coordinate);
  }
  const axisX = Math.max(0.0, coordinate[0]);
  const axisY = Math.max(0.0, coordinate[1]);
  const axisZ = Math.max(0.0, coordinate[2]);
  const maximum = Math.max(axisX, axisY, axisZ);
  if (maximum === 0.0) return [0.0, 0.0, 0.0];
  const scaledX = axisX / maximum;
  const scaledY = axisY / maximum;
  const scaledZ = axisZ / maximum;
  const poweredSum = Math.pow(scaledX, exponent) + Math.pow(scaledY, exponent) + Math.pow(scaledZ, exponent);
  const factor = Math.pow(poweredSum, -1.0 / exponent) / maximum;
  return [axisX * factor, axisY * factor, axisZ * factor];
}

function transformFromUnitCube(point, vertexA, vertexB, vertexC, originCorner) {
  const column0 = scale(add(subtract(subtract(vertexA, vertexB), vertexC), originCorner), 0.5);
  const column1 = scale(add(subtract(subtract(vertexB, vertexA), vertexC), originCorner), 0.5);
  const column2 = scale(add(subtract(subtract(vertexC, vertexA), vertexB), originCorner), 0.5);
  const offset = scale(subtract(add(add(vertexA, vertexB), vertexC), originCorner), 0.5);
  return add(
    add(scale(column0, point[0]), scale(column1, point[1])),
    add(scale(column2, point[2]), offset),
  );
}

function buildCubeCornerOctantVmesh(segments, exponent, spacingCache) {
  const sampler = (sideIndex, step, segmentCount) => {
    const start = [0, 0, 0];
    const end = [0, 0, 0];
    const corner = [0, 0, 0];
    start[sideIndex] = 1.0;
    end[(sideIndex + 1) % 3] = 1.0;
    corner[sideIndex] = 1.0;
    corner[(sideIndex + 1) % 3] = 1.0;
    if (step === 0) return start;
    if (step === segmentCount) return end;
    const { xValues, yValues } = spacingCache(segmentCount);
    return add(
      add(corner, scale(subtract(start, corner), 1.0 - xValues[step])),
      scale(subtract(end, corner), 1.0 - yValues[step]),
    );
  };

  let grid = createVmeshGrid(3, 2);
  for (let sideIndex = 0; sideIndex < 3; sideIndex++) {
    grid.coordinates[vmeshSlot(grid, sideIndex, 0, 0)] = sampler(sideIndex, 0, 2);
    grid.coordinates[vmeshSlot(grid, sideIndex, 0, 1)] = sampler(sideIndex, 1, 2);
  }
  const initialRadius = segments > 2 ? (exponent > 1.5 ? 1.4 : exponent < 0.75 ? 0.6 : 1.0) : 1.0;
  grid.coordinates[vmeshSlot(grid, 0, 1, 1)] = [
    Math.SQRT1_2 * 0.816496580927726 * initialRadius,
    Math.SQRT1_2 * 0.816496580927726 * initialRadius,
    Math.SQRT1_2 * 0.816496580927726 * initialRadius,
  ];
  // M_SQRT1_3 = sqrt(1/3)
  const sqrtOneThird = 1.0 / Math.sqrt(3.0);
  grid.coordinates[vmeshSlot(grid, 0, 1, 1)] = [sqrtOneThird * initialRadius, sqrtOneThird * initialRadius, sqrtOneThird * initialRadius];
  copyEquivVmeshCoords(grid);

  while (grid.segments < segments) grid = cubicSubdivideVmesh(grid, sampler);
  if (grid.segments !== segments) grid = interpolateVmesh(grid, segments, sampler);

  for (let sideIndex = 0; sideIndex < 3; sideIndex++) {
    for (let ringIndex = 0; ringIndex <= grid.halfSegments; ringIndex++) {
      for (let segmentIndex = 0; segmentIndex <= segments; segmentIndex++) {
        const slot = vmeshSlot(grid, sideIndex, ringIndex, segmentIndex);
        grid.coordinates[slot] = snapToSuperellipsoid(grid.coordinates[slot], exponent);
      }
    }
  }
  return grid;
}

function isTrihedralCubeCorner(cornerPosition, boundaryPoints, exponent, bevelFaceCount) {
  if (boundaryPoints.length !== 3 || bevelFaceCount !== 3) return false;
  const distances = boundaryPoints.map(point => distanceBetween(point, cornerPosition));
  if (distances.some(length => length < 1e-7)) return false;
  const average = (distances[0] + distances[1] + distances[2]) / 3.0;
  if (distances.some(length => Math.abs(length - average) > 1e-4 * Math.max(1.0, average))) return false;
  const rays = boundaryPoints.map((point, index) => scale(subtract(point, cornerPosition), 1.0 / distances[index]));
  const dots = [
    Math.abs(dot(rays[0], rays[1])),
    Math.abs(dot(rays[1], rays[2])),
    Math.abs(dot(rays[2], rays[0])),
  ];
  const limit = Math.abs(exponent - 1e4) < 1.0 ? 0.195 : 0.707;
  return dots.every(value => value <= limit);
}

function closestPointOnEdgeLine(lineOrigin, lineOther, startPoint, endPoint, fallbackCorner) {
  const axis = subtract(lineOther, lineOrigin);
  const seg = subtract(endPoint, startPoint);
  const axisDot = dot(axis, axis);
  const axisSegmentDot = dot(axis, seg);
  const segmentDot = dot(seg, seg);
  const difference = subtract(lineOrigin, startPoint);
  const axisDifferenceDot = dot(axis, difference);
  const segmentDifferenceDot = dot(seg, difference);
  const denom = axisDot * segmentDot - axisSegmentDot * axisSegmentDot;
  if (axisDot < 1e-12 || denom < 1e-12 * axisDot * segmentDot) {
    const mid = midpoint(startPoint, endPoint);
    if (axisDot < 1e-12) return fallbackCorner;
    const projection = dot(subtract(mid, lineOrigin), axis) / axisDot;
    return add(lineOrigin, scale(axis, projection));
  }
  const lineParameter = (axisSegmentDot * segmentDifferenceDot - segmentDot * axisDifferenceDot) / denom;
  return add(lineOrigin, scale(axis, lineParameter));
}

function buildGeneralAdjVmesh(segments, profile, exponent, cornerPosition, bridges, positionOfPoint, spacingCache, cornerResolver) {
  const sideCount = bridges.length;
  const sampler = (sideIndex, step, segmentCount) => {
    const bridge = bridges[sideIndex];
    const startPoint = positionOfPoint(bridge[0]);
    const endPoint = positionOfPoint(bridge[bridge.length - 1]);
    if (step === 0) return startPoint;
    if (step === segmentCount) return endPoint;
    const localCorner = cornerResolver ? cornerResolver(sideIndex, startPoint, endPoint) : cornerPosition;
    const { xValues, yValues } = spacingCache(segmentCount);
    return add(
      add(localCorner, scale(subtract(startPoint, localCorner), 1.0 - xValues[step])),
      scale(subtract(endPoint, localCorner), 1.0 - yValues[step]),
    );
  };

  let grid = createVmeshGrid(sideCount, 2);
  let boundaryCentroid = [0, 0, 0];
  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    const startPoint = positionOfPoint(bridges[sideIndex][0]);
    grid.coordinates[vmeshSlot(grid, sideIndex, 0, 0)] = startPoint;
    grid.coordinates[vmeshSlot(grid, sideIndex, 0, 1)] = sampler(sideIndex, 1, 2);
    boundaryCentroid = add(boundaryCentroid, startPoint);
  }
  boundaryCentroid = scale(boundaryCentroid, 1.0 / sideCount);
  const fullness = findProfileFullness(profile, segments, exponent);
  const centerDirection = subtract(cornerPosition, boundaryCentroid);
  grid.coordinates[vmeshSlot(grid, 0, 1, 1)] = vectorLength(centerDirection) > 1e-7
    ? add(boundaryCentroid, scale(centerDirection, fullness))
    : boundaryCentroid;
  copyEquivVmeshCoords(grid);

  while (grid.segments < segments) grid = cubicSubdivideVmesh(grid, sampler);
  if (grid.segments !== segments) grid = interpolateVmesh(grid, segments, sampler);
  return grid;
}

function emitGridFillCorner({
  builder,
  addPoint,
  positionOfPoint,
  cornerPosition,
  bridges,
  segments,
  profile,
  exponent,
  spacingCache,
  reversed,
  tagName,
  bridgeCornerResolver,
}) {
  const orientedBridges = reversed ? [...bridges].reverse().map(bridge => [...bridge].reverse()) : bridges;
  const sideCount = orientedBridges.length;
  const boundaryCorners = orientedBridges.map(bridge => positionOfPoint(bridge[0]));
  let grid;
  if (isTrihedralCubeCorner(cornerPosition, boundaryCorners, exponent, sideCount)) {
    grid = buildCubeCornerOctantVmesh(segments, exponent, spacingCache);
    const half = grid.halfSegments;
    for (let sideIndex = 0; sideIndex < 3; sideIndex++) {
      for (let ringIndex = 0; ringIndex <= half; ringIndex++) {
        for (let segmentIndex = 0; segmentIndex <= segments; segmentIndex++) {
          const slot = vmeshSlot(grid, sideIndex, ringIndex, segmentIndex);
          grid.coordinates[slot] = transformFromUnitCube(
            grid.coordinates[slot],
            boundaryCorners[0],
            boundaryCorners[1],
            boundaryCorners[2],
            cornerPosition,
          );
        }
      }
    }
  } else {
    grid = buildGeneralAdjVmesh(segments, profile, exponent, cornerPosition, orientedBridges, positionOfPoint, spacingCache, bridgeCornerResolver);
  }

  const pointHandles = Array.from({ length: grid.coordinates.length }, () => -1);
  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    const bridge = orientedBridges[sideIndex];
    for (let step = 0; step <= segments; step++) {
      pointHandles[vmeshSlot(grid, sideIndex, 0, step)] = bridge[step];
    }
  }
  const resolveCanonicalHandle = (sideIndex, ringIndex, segmentIndex) => {
    if (ringIndex === 0) return orientedBridges[sideIndex][segmentIndex];
    if (segmentIndex === 0) return orientedBridges[(sideIndex + sideCount - 1) % sideCount][segments - ringIndex];
    if (segmentIndex === segments) return orientedBridges[(sideIndex + 1) % sideCount][ringIndex];

    let canonicalSide = sideIndex;
    let canonicalRing = ringIndex;
    let canonicalSegment = segmentIndex;
    if (!grid.isOdd && ringIndex === grid.halfSegments && segmentIndex === grid.halfSegments) {
      canonicalSide = 0;
    } else if (!(ringIndex <= grid.halfSegments - 1 + (grid.isOdd ? 1 : 0) && segmentIndex <= grid.halfSegments)) {
      if (segmentIndex <= grid.halfSegments) {
        canonicalSide = (sideIndex + sideCount - 1) % sideCount;
        canonicalRing = segmentIndex;
        canonicalSegment = segments - ringIndex;
      } else {
        canonicalSide = (sideIndex + 1) % sideCount;
        canonicalRing = segments - segmentIndex;
        canonicalSegment = ringIndex;
      }
    }
    if (canonicalRing === 0) return orientedBridges[canonicalSide][canonicalSegment];
    if (canonicalSegment === 0) return orientedBridges[(canonicalSide + sideCount - 1) % sideCount][segments - canonicalRing];
    if (canonicalSegment === segments) return orientedBridges[(canonicalSide + 1) % sideCount][canonicalRing];

    const slot = vmeshSlot(grid, canonicalSide, canonicalRing, canonicalSegment);
    if (pointHandles[slot] === -1) {
      pointHandles[slot] = addPoint(grid.coordinates[slot]);
    }
    return pointHandles[slot];
  };

  let emittedFaces = 0;
  const oddOffset = grid.isOdd ? 1 : 0;
  for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
    for (let ringIndex = 0; ringIndex < grid.halfSegments; ringIndex++) {
      for (let segmentIndex = 0; segmentIndex < grid.halfSegments + oddOffset; segmentIndex++) {
        const quad = [
          resolveCanonicalHandle(sideIndex, ringIndex, segmentIndex),
          resolveCanonicalHandle(sideIndex, ringIndex, segmentIndex + 1),
          resolveCanonicalHandle(sideIndex, ringIndex + 1, segmentIndex + 1),
          resolveCanonicalHandle(sideIndex, ringIndex + 1, segmentIndex),
        ];
        builder.addFace(quad, { keepTags: false, tags: [tagName] });
        emittedFaces++;
      }
    }
  }
  if (grid.isOdd) {
    const centerRing = [];
    for (let sideIndex = 0; sideIndex < sideCount; sideIndex++) {
      centerRing.push(resolveCanonicalHandle(sideIndex, grid.halfSegments, grid.halfSegments));
    }
    if (centerRing.length >= 3 && new Set(centerRing).size === centerRing.length) {
      builder.addFace(centerRing, { keepTags: false, tags: [tagName] });
      emittedFaces++;
    }
  }
  return emittedFaces;
}

function emitCutoffCorner({ builder, addPoint, positionOfPoint, bridges, reversed, tagName }) {
  const orientedBridges = reversed ? [...bridges].reverse().map(bridge => [...bridge].reverse()) : bridges;
  const center = scale(
    orientedBridges.reduce((sum, bridge) => add(sum, positionOfPoint(bridge[0])), [0, 0, 0]),
    1.0 / orientedBridges.length,
  );
  const innerPoints = orientedBridges.map(bridge => addPoint(midpoint(positionOfPoint(bridge[0]), center)));
  let faces = 0;
  for (let sideIndex = 0; sideIndex < orientedBridges.length; sideIndex++) {
    const nextSide = (sideIndex + 1) % orientedBridges.length;
    const bridge = orientedBridges[sideIndex];
    const sidePoly = [...bridge, innerPoints[nextSide], innerPoints[sideIndex]];
    const cleaned = sidePoly.filter((point, index, array) => point !== array[(index + array.length - 1) % array.length]);
    if (cleaned.length >= 3 && new Set(cleaned).size === cleaned.length) {
      builder.addFace(cleaned, { keepTags: false, tags: [tagName] });
      faces++;
    }
  }
  if (innerPoints.length >= 3 && new Set(innerPoints).size === innerPoints.length) {
    builder.addFace(innerPoints, { keepTags: false, tags: [tagName] });
    faces++;
  }
  return faces;
}

function applyEdgeMarkings(mesh, { markSeam, markSharp, name }) {
  if (!markSeam && !markSharp) return mesh;
  const stripAttribute = mesh.attributes.face[TAG_PREFIX + `${name}.strip`]?.data;
  const cornerAttribute = mesh.attributes.face[TAG_PREFIX + `${name}.corner`]?.data;
  if (!stripAttribute && !cornerAttribute) return mesh;

  const isBevelFace = new Uint8Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    if ((stripAttribute && stripAttribute[face]) || (cornerAttribute && cornerAttribute[face])) {
      isBevelFace[face] = 1;
    }
  }

  const edgeIsBorder = new Uint8Array(mesh.edgeCount);
  const table = edgeFaces(mesh);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const faces = table.faces[edge];
    let hasBevel = false;
    let hasNonBevel = false;
    for (const face of faces) {
      if (isBevelFace[face]) hasBevel = true;
      else hasNonBevel = true;
    }
    if (hasBevel && (hasNonBevel || faces.length === 1)) {
      edgeIsBorder[edge] = 1;
    }
  }

  const nextEdgeAttributes = { ...mesh.attributes.edge };
  const stamp = attributeName => {
    const existing = nextEdgeAttributes[attributeName]?.data;
    const data = existing ? new Uint8Array(existing) : new Uint8Array(mesh.edgeCount);
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (edgeIsBorder[edge]) data[edge] = 1;
    }
    nextEdgeAttributes[attributeName] = { data, size: 1 };
  };
  if (markSeam) stamp('seam');
  if (markSharp) stamp('sharp');

  return createMeshData({
    positions: mesh.positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: { ...mesh.attributes, edge: nextEdgeAttributes },
  });
}

function bevelVerticesCore(mesh, edit, vertexMask, options) {
  const { requestedWidth, width, profile, profileClamped, exponent, segments, clampOverlap, vmeshMethod, name, spacingCache, offsetType } = options;
  const loops = edit.loops.arrays;
  const positionOf = vertex => edit.vertexPosition(vertex);
  const otherEnd = (edge, vertex) => edit.edgeOtherVertex(edge, vertex);
  const weightData = options.useWeights ? mesh.attributes.edge.bevel_weight?.data : null;

  let selectedCount = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) selectedCount += vertexMask[vertex];
  if (selectedCount === 0) throw new RangeError('The vertex rule selects no vertices to bevel.');

  let effectiveWidth = width;
  const vertexEdgesMap = new Map();
  const edgeLengthOf = new Float64Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    edgeLengthOf[edge] = distanceBetween(positionOf(first), positionOf(second));
  }

  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!vertexMask[vertex]) continue;
    const incident = [];
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (mesh.edgeVertices[edge * 2] === vertex || mesh.edgeVertices[edge * 2 + 1] === vertex) {
        incident.push(edge);
      }
    }
    if (incident.length < 2) {
      throw new RangeError(`Vertex ${vertex} needs at least two edges to bevel.`);
    }
    vertexEdgesMap.set(vertex, incident);
    for (const edge of incident) {
      const length = edgeLengthOf[edge];
      if (length < 1e-8) continue;
      if (clampOverlap) {
        if (offsetType === 'percent') {
          effectiveWidth = Math.min(effectiveWidth, 50.0);
        } else {
          effectiveWidth = Math.min(effectiveWidth, CLAMP_FRACTION * length);
        }
      }
    }
  }
  const clamped = effectiveWidth < requestedWidth;

  const builder = new MeshBuilder(mesh);
  const originalPoint = new Map();
  const pointPositions = new Map();
  const addPoint = position => {
    const point = builder.addVertex(position[0], position[1], position[2]);
    pointPositions.set(point, position);
    return point;
  };
  const vertexPoint = vertex => {
    if (!originalPoint.has(vertex)) {
      const position = positionOf(vertex);
      const point = builder.addVertex(position[0], position[1], position[2], vertex);
      pointPositions.set(point, position);
      originalPoint.set(vertex, point);
    }
    return originalPoint.get(vertex);
  };
  const positionOfPoint = point => pointPositions.get(point);

  const slidePoint = new Map();
  for (const [vertex, incident] of vertexEdgesMap) {
    const origin = positionOf(vertex);
    for (const edge of incident) {
      const edgeLength = edgeLengthOf[edge];
      const weight = weightData ? weightData[edge] : 1.0;
      const baseAmount = effectiveWidth * weight;
      let distance = offsetType === 'percent' ? edgeLength * (baseAmount / 100.0) : baseAmount;
      if (clampOverlap) distance = Math.min(distance, CLAMP_FRACTION * edgeLength);
      const direction = normalize(subtract(positionOf(otherEnd(edge, vertex)), origin));
      slidePoint.set(`${vertex}|${edge}`, addPoint(add(origin, scale(direction, distance))));
    }
  }

  const curves = new Map();
  const curve = (vertex, from, to) => {
    const key = `${vertex}|${Math.min(from, to)}|${Math.max(from, to)}`;
    let points = curves.get(key);
    if (!points) {
      const low = Math.min(from, to);
      const high = Math.max(from, to);
      const corner = positionOf(vertex);
      const lowPos = positionOfPoint(low);
      const highPos = positionOfPoint(high);
      points = [low];
      if (segments > 1) {
        const { xValues, yValues } = spacingCache(segments);
        const toLow = subtract(lowPos, corner);
        const toHigh = subtract(highPos, corner);
        for (let step = 1; step < segments; step++) {
          points.push(addPoint(add(add(corner, scale(toLow, 1.0 - xValues[step])), scale(toHigh, 1.0 - yValues[step]))));
        }
      }
      points.push(high);
      curves.set(key, points);
    }
    return from === points[0] ? points : [...points].reverse();
  };

  for (let face = 0; face < mesh.faceCount; face++) {
    const vertices = [];
    const sourceCorners = [];
    edit.faceLoops(face).forEach((loop, cornerIndex) => {
      const vertex = loops.vertex[loop];
      if (!vertexMask[vertex]) {
        vertices.push(vertexPoint(vertex));
        sourceCorners.push(mesh.faceOffsets[face] + cornerIndex);
        return;
      }
      const incoming = loops.edge[loops.prev[loop]];
      const outgoing = loops.edge[loop];
      const firstSlide = slidePoint.get(`${vertex}|${incoming}`);
      const secondSlide = slidePoint.get(`${vertex}|${outgoing}`);
      for (const point of curve(vertex, firstSlide, secondSlide)) {
        if (vertices.length && vertices.at(-1) === point) continue;
        vertices.push(point);
        sourceCorners.push(mesh.faceOffsets[face] + cornerIndex);
      }
    });
    while (vertices.length > 1 && vertices[0] === vertices.at(-1)) {
      vertices.pop();
      sourceCorners.pop();
    }
    if (vertices.length >= 3) builder.addFace(vertices, { sourceFace: face, sourceCorners });
  }

  const directedEdges = new Set();
  for (let face = 0; face + 1 < builder.faceOffsets.length; face++) {
    const start = builder.faceOffsets[face];
    const end = builder.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      directedEdges.add(`${builder.cornerVertices[corner]},${builder.cornerVertices[corner + 1 === end ? start : corner + 1]}`);
    }
  }

  let cornerFaces = 0;
  let filledCorners = 0;
  for (const [vertex, incident] of vertexEdgesMap) {
    const anyEdge = incident[0];
    const startLoop = edit.edgeLoops(anyEdge).map(loop => loops.vertex[loop] === vertex ? loop : loops.next[loop])[0];
    if (startLoop === undefined) continue;
    const bridges = [];
    const ring = [];
    let loop = startLoop;
    let guard = 0;
    let open = false;
    do {
      const incoming = loops.edge[loops.prev[loop]];
      const outgoing = loops.edge[loop];
      const slideIn = slidePoint.get(`${vertex}|${incoming}`);
      const slideOut = slidePoint.get(`${vertex}|${outgoing}`);
      const bridge = curve(vertex, slideIn, slideOut);
      bridges.push(bridge);
      for (let index = 0; index < bridge.length - 1; index++) ring.push(bridge[index]);
      const across = loops.radialNext[loop];
      if (across === loop) {
        open = true;
        break;
      }
      loop = loops.next[across];
      guard++;
    } while (loop !== startLoop && guard < 1024);
    if (open || ring.length < 3) continue;

    let sameDirection = 0;
    let oppositeDirection = 0;
    for (let index = 0; index < ring.length; index++) {
      const from = ring[index];
      const to = ring[(index + 1) % ring.length];
      if (directedEdges.has(`${from},${to}`)) sameDirection++;
      if (directedEdges.has(`${to},${from}`)) oppositeDirection++;
    }
    const reversed = sameDirection > oppositeDirection;
    filledCorners++;
    if (segments === 1 || bridges.length < 3) {
      const polygon = reversed ? [...ring].reverse() : ring;
      builder.addFace(polygon, { keepTags: false, tags: [`${name}.corner`] });
      cornerFaces++;
    } else if (vmeshMethod === 'cutoff') {
      cornerFaces += emitCutoffCorner({
        builder,
        addPoint,
        positionOfPoint,
        bridges,
        reversed,
        tagName: `${name}.corner`,
      });
    } else {
      cornerFaces += emitGridFillCorner({
        builder,
        addPoint,
        positionOfPoint,
        cornerPosition: positionOf(vertex),
        bridges,
        segments,
        profile,
        exponent,
        spacingCache,
        reversed,
        tagName: `${name}.corner`,
      });
    }
  }

  let built = builder.build();
  built = applyEdgeMarkings(built, options);
  return {
    mesh: built,
    width: effectiveWidth,
    profile,
    profileClamped,
    clamped,
    bevelEdges: selectedCount,
    stripFaces: 0,
    cornerFaces,
    filledCorners,
  };
}

/**
 * Bevel the selected edges or vertices with full superellipse, quad-grid corner, offset-type, miter, and edge-marking support.
 * Returns `{ mesh, width, profile, profileClamped, clamped, bevelEdges, stripFaces, cornerFaces, filledCorners }`.
 */
export function bevelEdges(mesh, edgeRule, {
  width,
  segments = 1,
  profile: requestedProfile = 0.5,
  clampOverlap = true,
  name = 'bevel',
  affect = 'edges',
  verts = undefined,
  offsetType = 'offset',
  vmeshMethod = 'grid_fill',
  miterOuter = 'sharp',
  miterInner = 'sharp',
  spread = 0.1,
  loopSlide = true,
  markSeam = false,
  markSharp = false,
  useWeights = false,
} = {}) {
  requireFiniteInRange('bevelEdges', 'width', width, 0, MAX_BEVEL_WIDTH);
  if (width === 0) throw new RangeError('bevelEdges: width was 0; pass a number above 0, because a zero width only leaves degenerate faces.');
  requireFiniteInRange('bevelEdges', 'segments', segments, 1, MAX_BEVEL_SEGMENTS, true);
  const profileCurve = Array.isArray(requestedProfile) ? requestedProfile : undefined;
  if (profileCurve) requestedProfile = curveProfileValue(profileCurve, 'bevelEdges profile');
  else requireFiniteInRange('bevelEdges', 'profile', requestedProfile, 0, 1);
  if (!BEVEL_AFFECT_TYPES.includes(affect)) throw new TypeError(`bevelEdges: affect must be one of ${BEVEL_AFFECT_TYPES.join(', ')}.`);
  if (!BEVEL_OFFSET_TYPES.includes(offsetType)) throw new TypeError(`bevelEdges: offsetType must be one of ${BEVEL_OFFSET_TYPES.join(', ')}.`);
  if (!BEVEL_VMESH_METHODS.includes(vmeshMethod)) throw new TypeError(`bevelEdges: vmeshMethod must be one of ${BEVEL_VMESH_METHODS.join(', ')}.`);
  if (!BEVEL_MITER_MODES.includes(miterOuter)) throw new TypeError(`bevelEdges: miterOuter must be one of ${BEVEL_MITER_MODES.join(', ')}.`);
  if (miterInner !== 'sharp' && miterInner !== 'arc') throw new TypeError('bevelEdges: miterInner must be sharp or arc.');
  requireFiniteInRange('bevelEdges', 'spread', spread, 0, MAX_BEVEL_WIDTH);

  const profile = Math.min(requestedProfile, MAXIMUM_PROFILE);
  const profileClamped = profile < requestedProfile;
  const exponent = profileExponent(profile);
  const table = edgeFaces(mesh);
  const selectionRule = affect === 'vertices' ? (verts ?? edgeRule ?? { all: true }) : edgeRule;
  const selectionMask = affect === 'vertices'
    ? selectVerticesForBevel(mesh, selectionRule, table)
    : selectEdges(mesh, selectionRule, table);

  if (bevelAccelerator && !profileCurve) {
    const accelerated = bevelAccelerator(mesh, selectionMask, {
      width,
      segments,
      profile: requestedProfile,
      clampOverlap,
      name,
      affect,
      offsetType,
      vmeshMethod,
      miterOuter,
      miterInner,
      spread,
      loopSlide,
      markSeam,
      markSharp,
      useWeights,
    });
    if (accelerated) return accelerated;
  }

  const spacingBySegments = new Map();
  const spacingCache = count => {
    if (!spacingBySegments.has(count)) spacingBySegments.set(count, profileCurve ? curveChords(profileCurve, count) : findEvenSuperellipseChords(count, exponent));
    return spacingBySegments.get(count);
  };

  const edit = editMesh(mesh);
  const sharedOptions = {
    requestedWidth: width,
    width,
    profile,
    profileClamped,
    exponent,
    segments,
    clampOverlap,
    vmeshMethod,
    miterOuter,
    miterInner,
    spread,
    loopSlide,
    markSeam,
    markSharp,
    useWeights,
    name,
    offsetType,
    spacingCache,
  };

  if (affect === 'vertices') {
    return bevelVerticesCore(mesh, edit, selectionMask, sharedOptions);
  }

  const profileReach = profileDepthReach(exponent);
  const beveled = selectionMask;
  const weightData = useWeights ? mesh.attributes.edge.bevel_weight?.data : null;
  let bevelCount = 0;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (beveled[edge] && weightData && weightData[edge] <= 0) beveled[edge] = 0;
    bevelCount += beveled[edge];
  }
  if (!bevelCount) throw new RangeError('The edge rule selects no edges with two faces. Check tags with mesh_inspect, or lower angle.');

  const loops = edit.loops.arrays;
  const positionOf = vertex => edit.vertexPosition(vertex);
  const { normals: faceNormal } = faceNormals(mesh);
  const normalOf = face => [faceNormal[face * 3], faceNormal[face * 3 + 1], faceNormal[face * 3 + 2]];
  const otherEnd = (edge, vertex) => edit.edgeOtherVertex(edge, vertex);

  const edgeScale = new Float64Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!beveled[edge]) continue;
    const edgeLoops = edit.edgeLoops(edge);
    if (edgeLoops.length !== 2 || loops.vertex[edgeLoops[0]] === loops.vertex[edgeLoops[1]]) {
      throw new RangeError(`Edge ${edge} needs exactly two consistently wound faces to bevel. Run mesh_inspect and fix non-manifold or flipped faces first.`);
    }
    const weight = weightData ? weightData[edge] : 1.0;
    const faceA = loops.face[edgeLoops[0]];
    const faceB = loops.face[edgeLoops[1]];
    const dotNormals = Math.max(-1.0, Math.min(1.0, dot(normalOf(faceA), normalOf(faceB))));
    const interiorAngle = Math.PI - Math.acos(dotNormals);
    if (offsetType === 'width') {
      edgeScale[edge] = weight / Math.max(1e-6, 2.0 * Math.sin(interiorAngle * 0.5));
    } else if (offsetType === 'depth') {
      edgeScale[edge] = weight / Math.max(1e-6, Math.abs(Math.cos(interiorAngle * 0.5)));
    } else {
      edgeScale[edge] = weight;
    }
  }

  const slideNeeds = new Map();
  let effectiveWidth = width;
  const corners = [];
  const beveledDegree = new Uint32Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!beveled[edge]) continue;
    beveledDegree[mesh.edgeVertices[edge * 2]]++;
    beveledDegree[mesh.edgeVertices[edge * 2 + 1]]++;
  }

  for (let face = 0; face < mesh.faceCount; face++) {
    for (const loop of edit.faceLoops(face)) {
      const vertex = loops.vertex[loop];
      const incoming = loops.edge[loops.prev[loop]];
      const outgoing = loops.edge[loop];
      const inBeveled = beveled[incoming] === 1;
      const outBeveled = beveled[outgoing] === 1;
      corners.push({ face, loop, vertex, incoming, outgoing, inBeveled, outBeveled });
      if (inBeveled === outBeveled) continue;
      const bevelEdge = inBeveled ? incoming : outgoing;
      const slideEdge = inBeveled ? outgoing : incoming;
      const origin = positionOf(vertex);
      const along = subtract(positionOf(otherEnd(slideEdge, vertex)), origin);
      const across = normalize(subtract(positionOf(otherEnd(bevelEdge, vertex)), origin));
      const edgeLength = vectorLength(along);
      const sine = vectorLength(cross(normalize(along), across));
      if (sine < 1e-6) throw new RangeError(`Face ${face} has a beveled edge parallel to its neighbour at vertex ${vertex}; bevel cannot slide there.`);

      const key = loopSlide ? `${vertex}|${slideEdge}` : `${face}|${loop}|${vertex}`;
      const scaleFactor = edgeScale[bevelEdge];
      const need = slideNeeds.get(key) ?? { vertex, slideEdge, bevelEdge, face, sine: Infinity, edgeLength, scaleFactor };
      need.sine = Math.min(need.sine, sine);
      need.scaleFactor = Math.max(need.scaleFactor, scaleFactor);
      slideNeeds.set(key, need);
      if (clampOverlap) {
        if (offsetType === 'percent') {
          effectiveWidth = Math.min(effectiveWidth, 50.0 / Math.max(scaleFactor, 1e-6));
        } else if (offsetType === 'absolute') {
          effectiveWidth = Math.min(effectiveWidth, (CLAMP_FRACTION * edgeLength) / Math.max(scaleFactor * profileReach, 1e-6));
        } else {
          effectiveWidth = Math.min(effectiveWidth, (CLAMP_FRACTION * edgeLength * sine) / Math.max(scaleFactor * profileReach, 1e-6));
        }
      }
    }
  }
  if (clampOverlap) {
    for (const corner of corners) {
      if (!corner.inBeveled || !corner.outBeveled) continue;
      const origin = positionOf(corner.vertex);
      const firstLength = vectorLength(subtract(positionOf(otherEnd(corner.incoming, corner.vertex)), origin));
      const secondLength = vectorLength(subtract(positionOf(otherEnd(corner.outgoing, corner.vertex)), origin));
      const maxScale = Math.max(edgeScale[corner.incoming], edgeScale[corner.outgoing], 1e-6);
      if (offsetType === 'percent') {
        effectiveWidth = Math.min(effectiveWidth, 50.0 / maxScale);
      } else {
        effectiveWidth = Math.min(effectiveWidth, (CLAMP_FRACTION * Math.min(firstLength, secondLength)) / (maxScale * profileReach));
      }
    }
  }
  const clamped = effectiveWidth < width;

  const builder = new MeshBuilder(mesh);
  const originalPoint = new Map();
  const pointPositions = new Map();
  const vertexPoint = vertex => {
    if (!originalPoint.has(vertex)) {
      const position = positionOf(vertex);
      const point = builder.addVertex(position[0], position[1], position[2], vertex);
      pointPositions.set(point, position);
      originalPoint.set(vertex, point);
    }
    return originalPoint.get(vertex);
  };
  const addPoint = position => {
    const point = builder.addVertex(position[0], position[1], position[2]);
    pointPositions.set(point, position);
    return point;
  };
  const positionOfPoint = point => pointPositions.get(point);

  const slidePoint = new Map();
  for (const [key, need] of slideNeeds) {
    const origin = positionOf(need.vertex);
    const amount = effectiveWidth * need.scaleFactor;
    let slideDistance;
    if (offsetType === 'percent') slideDistance = need.edgeLength * (amount / 100.0);
    else if (offsetType === 'absolute') slideDistance = amount;
    else slideDistance = amount / need.sine;
    const direction = loopSlide
      ? normalize(subtract(positionOf(otherEnd(need.slideEdge, need.vertex)), origin))
      : (() => {
          const bevelDir = normalize(subtract(positionOf(otherEnd(need.bevelEdge, need.vertex)), origin));
          const perpendicular = normalize(cross(normalOf(need.face), bevelDir));
          const slideDir = normalize(subtract(positionOf(otherEnd(need.slideEdge, need.vertex)), origin));
          return dot(perpendicular, slideDir) >= 0 ? perpendicular : scale(perpendicular, -1.0);
        })();
    slidePoint.set(key, addPoint(add(origin, scale(direction, slideDistance))));
  }
  const slideLookupKey = (corner, edge) => (loopSlide ? `${corner.vertex}|${edge}` : `${corner.face}|${corner.loop}|${corner.vertex}`);
  const pointOnEdge = (vertex, edge, corner) => slidePoint.get(loopSlide ? `${vertex}|${edge}` : `${corner.face}|${corner.loop}|${vertex}`) ?? vertexPoint(vertex);

  const sequenceOfLoop = new Map();
  const effectiveMiterOuter = vmeshMethod === 'cutoff' ? 'sharp' : miterOuter;
  const effectiveMiterInner = vmeshMethod === 'cutoff' ? 'sharp' : miterInner;
  for (const corner of corners) {
    let sequence;
    if (corner.inBeveled && corner.outBeveled) {
      const origin = positionOf(corner.vertex);
      const normal = normalOf(corner.face);
      const previous = positionOf(otherEnd(corner.incoming, corner.vertex));
      const next = positionOf(otherEnd(corner.outgoing, corner.vertex));
      const edgeDirIn = normalize(subtract(previous, origin));
      const edgeDirOut = normalize(subtract(next, origin));
      const inwardIn = normalize(cross(normal, subtract(origin, previous)));
      const inwardOut = normalize(cross(normal, subtract(next, origin)));
      const inWidth = effectiveWidth * edgeScale[corner.incoming];
      const outWidth = effectiveWidth * edgeScale[corner.outgoing];
      const averageWidth = 0.5 * (inWidth + outWidth);
      const bisector = normalize(add(inwardIn, inwardOut));
      const cosine = Math.max(0.05, dot(bisector, inwardIn));
      const centerPos = add(origin, scale(bisector, averageWidth / cosine));

      const turn = dot(cross(edgeDirOut, edgeDirIn), normal);
      const isReflex = turn < -1e-4 && beveledDegree[corner.vertex] >= 3;
      const isConvex = turn > 1e-4;
      const wantOuter = isReflex && effectiveMiterOuter !== 'sharp';
      const wantInner = isConvex && effectiveMiterInner !== 'sharp';

      if (wantOuter || wantInner) {
        const clampedSpread = Math.min(spread, 0.25 * Math.min(distanceBetween(previous, origin), distanceBetween(next, origin)));
        const firstPos = add(centerPos, scale(edgeDirIn, clampedSpread));
        const secondPos = add(centerPos, scale(edgeDirOut, clampedSpread));
        const firstPoint = addPoint(firstPos);
        const secondPoint = addPoint(secondPos);
        if (wantOuter && effectiveMiterOuter === 'patch') {
          const patchMiddle = addPoint(centerPos);
          sequence = [firstPoint, patchMiddle, secondPoint];
        } else if (segments > 1) {
          const { xValues, yValues } = spacingCache(segments);
          const toFirst = subtract(firstPos, centerPos);
          const toSecond = subtract(secondPos, centerPos);
          const arcPoints = [firstPoint];
          for (let step = 1; step < segments; step++) {
            arcPoints.push(addPoint(add(add(centerPos, scale(toFirst, 1.0 - xValues[step])), scale(toSecond, 1.0 - yValues[step]))));
          }
          arcPoints.push(secondPoint);
          sequence = arcPoints;
        } else {
          sequence = [firstPoint, secondPoint];
        }
      } else {
        sequence = [addPoint(centerPos)];
      }
    } else if (corner.inBeveled) {
      sequence = [slidePoint.get(slideLookupKey(corner, corner.outgoing))];
    } else if (corner.outBeveled) {
      sequence = [slidePoint.get(slideLookupKey(corner, corner.incoming))];
    } else {
      const start = pointOnEdge(corner.vertex, corner.incoming, corner);
      const end = pointOnEdge(corner.vertex, corner.outgoing, corner);
      sequence = start === end ? [start] : [start, end];
    }
    sequenceOfLoop.set(corner.loop, sequence);
  }

  const curves = new Map();
  const curveCorners = new Map();
  const resolveCurveCorner = (vertex, from, to, edge) => {
    const fallbackCorner = positionOf(vertex);
    if (edge === -1 || beveledDegree[vertex] === 2) return fallbackCorner;
    const fromPos = positionOfPoint(from);
    const toPos = positionOfPoint(to);
    const projected = closestPointOnEdgeLine(fallbackCorner, positionOf(otherEnd(edge, vertex)), fromPos, toPos, fallbackCorner);
    const legA = normalize(subtract(fromPos, projected));
    const legB = normalize(subtract(toPos, projected));
    if (Math.abs(dot(legA, legB)) > 0.9998) return fallbackCorner;
    return projected;
  };
  const curve = (vertex, from, to, edge = -1) => {
    const key = `${vertex}|${Math.min(from, to)}|${Math.max(from, to)}`;
    let points = curves.get(key);
    if (!points) {
      const low = Math.min(from, to);
      const high = Math.max(from, to);
      const corner = resolveCurveCorner(vertex, low, high, edge);
      curveCorners.set(key, corner);
      const toLow = subtract(positionOfPoint(low), corner);
      const toHigh = subtract(positionOfPoint(high), corner);
      points = [low];
      if (segments > 1) {
        const { xValues, yValues } = spacingCache(segments);
        for (let step = 1; step < segments; step++) {
          points.push(addPoint(add(add(corner, scale(toLow, 1.0 - xValues[step])), scale(toHigh, 1.0 - yValues[step]))));
        }
      }
      points.push(high);
      curves.set(key, points);
    }
    return from === points[0] ? points : [...points].reverse();
  };

  const endsInThirdFace = new Set();
  const cornersOfVertex = new Map();
  for (const corner of corners) {
    if (!cornersOfVertex.has(corner.vertex)) cornersOfVertex.set(corner.vertex, []);
    cornersOfVertex.get(corner.vertex).push(corner);
  }
  for (const [vertex, around] of cornersOfVertex) {
    const third = around.filter(corner => !corner.inBeveled && !corner.outBeveled);
    if (around.length !== 3 || third.length !== 1) continue;
    const [start, end] = sequenceOfLoop.get(third[0].loop);
    if (end === undefined) continue;
    sequenceOfLoop.set(third[0].loop, curve(vertex, start, end));
    endsInThirdFace.add(vertex);
  }

  for (let face = 0; face < mesh.faceCount; face++) {
    const vertices = [];
    const sourceCorners = [];
    edit.faceLoops(face).forEach((loop, index) => {
      for (const point of sequenceOfLoop.get(loop)) {
        if (vertices.length && vertices.at(-1) === point) continue;
        vertices.push(point);
        sourceCorners.push(mesh.faceOffsets[face] + index);
      }
    });
    while (vertices.length > 1 && vertices[0] === vertices.at(-1)) {
      vertices.pop();
      sourceCorners.pop();
    }
    if (vertices.length >= 3) builder.addFace(vertices, { sourceFace: face, sourceCorners });
  }

  let stripFaces = 0;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!beveled[edge]) continue;
    const [first, second] = edit.edgeLoops(edge);
    const start = loops.vertex[first];
    const end = loops.vertex[loops.next[first]];
    const firstAtStart = sequenceOfLoop.get(first).at(-1);
    const firstAtEnd = sequenceOfLoop.get(loops.next[first])[0];
    const secondAtEnd = sequenceOfLoop.get(second).at(-1);
    const secondAtStart = sequenceOfLoop.get(loops.next[second])[0];
    const startCurve = curve(start, firstAtStart, secondAtStart, edge);
    const endCurve = curve(end, firstAtEnd, secondAtEnd, edge);
    for (let step = 0; step < segments; step++) {
      const quad = [endCurve[step], startCurve[step], startCurve[step + 1], endCurve[step + 1]]
        .filter((point, index, list) => point !== list[(index + list.length - 1) % list.length]);
      if (quad.length < 3 || new Set(quad).size !== quad.length) continue;
      builder.addFace(quad, { keepTags: false, tags: [`${name}.strip`] });
      stripFaces++;
    }
  }

  const directedEdges = new Set();
  for (let face = 0; face + 1 < builder.faceOffsets.length; face++) {
    const start = builder.faceOffsets[face];
    const end = builder.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      directedEdges.add(`${builder.cornerVertices[corner]},${builder.cornerVertices[corner + 1 === end ? start : corner + 1]}`);
    }
  }
  let cornerFaces = 0;
  let filledCorners = 0;
  const touched = new Set();
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!beveled[edge]) continue;
    for (const vertex of edit.edgeVertices(edge)) touched.add(vertex);
  }
  for (const vertex of touched) {
    if (endsInThirdFace.has(vertex)) continue;
    const incidentBevelEdge = edit.vertexEdges(vertex).find(edge => beveled[edge]);
    if (incidentBevelEdge === undefined) continue;
    const startLoop = edit.edgeLoops(incidentBevelEdge).map(loop => (loops.vertex[loop] === vertex ? loop : loops.next[loop]))[0];
    const ring = [];
    const bridges = [];
    let singlePointFaces = true;
    let loop = startLoop;
    let guard = 0;
    let open = false;
    do {
      const sequence = sequenceOfLoop.get(loop);
      if (sequence.length !== 1) singlePointFaces = false;
      for (const point of sequence) ring.push(point);
      const outgoing = loops.edge[loop];
      const across = loops.radialNext[loop];
      if (across === loop) {
        open = true;
        break;
      }
      const nextLoop = loops.next[across];
      if (beveled[outgoing]) {
        const bridge = curve(vertex, sequence.at(-1), sequenceOfLoop.get(nextLoop)[0], outgoing);
        bridges.push(bridge);
        for (const point of bridge.slice(1, -1)) ring.push(point);
      }
      loop = nextLoop;
      guard++;
    } while (loop !== startLoop && guard < 1024);
    if (open) continue;
    const polygon = ring.filter((point, index) => point !== ring[(index + ring.length - 1) % ring.length]);
    if (polygon.length < 3 || new Set(polygon).size !== polygon.length) continue;
    let sameDirection = 0;
    let oppositeDirection = 0;
    for (let index = 0; index < polygon.length; index++) {
      const from = polygon[index];
      const to = polygon[(index + 1) % polygon.length];
      if (directedEdges.has(`${from},${to}`)) sameDirection++;
      if (directedEdges.has(`${to},${from}`)) oppositeDirection++;
    }
    const reversed = sameDirection > oppositeDirection;
    if (reversed) polygon.reverse();
    filledCorners++;

    if (segments > 1 && singlePointFaces && bridges.length >= 3 && polygon.length === bridges.length * segments) {
      if (vmeshMethod === 'cutoff') {
        cornerFaces += emitCutoffCorner({
          builder,
          addPoint,
          positionOfPoint,
          bridges,
          reversed,
          tagName: `${name}.corner`,
        });
      } else {
        const bridgeList = reversed ? [...bridges].reverse().map(bridge => [...bridge].reverse()) : bridges;
        cornerFaces += emitGridFillCorner({
          builder,
          addPoint,
          positionOfPoint,
          cornerPosition: positionOf(vertex),
          bridges,
          segments,
          profile,
          exponent,
          spacingCache,
          reversed,
          tagName: `${name}.corner`,
          bridgeCornerResolver: (sideIndex) => {
            const bridge = bridgeList[sideIndex];
            const firstPoint = bridge[0];
            const lastPoint = bridge[bridge.length - 1];
            return curveCorners.get(`${vertex}|${Math.min(firstPoint, lastPoint)}|${Math.max(firstPoint, lastPoint)}`) ?? positionOf(vertex);
          },
        });
      }
      continue;
    }

    if (segments === 1) {
      builder.addFace(polygon, { keepTags: false, tags: [`${name}.corner`] });
      cornerFaces++;
      continue;
    }

    let centroid = [0, 0, 0];
    for (const point of polygon) centroid = add(centroid, positionOfPoint(point));
    centroid = scale(centroid, 1.0 / polygon.length);
    const centerPoint = addPoint(add(centroid, scale(subtract(positionOf(vertex), centroid), 2.0 * Math.sqrt(profile) - 1.0)));
    for (let index = 0; index < polygon.length; index++) {
      builder.addFace([polygon[index], polygon[(index + 1) % polygon.length], centerPoint], { keepTags: false, tags: [`${name}.corner`] });
      cornerFaces++;
    }
  }

  let built = builder.build();
  built = applyEdgeMarkings(built, sharedOptions);
  return {
    mesh: built,
    width: effectiveWidth,
    profile,
    profileClamped,
    clamped,
    bevelEdges: bevelCount,
    stripFaces,
    cornerFaces,
    filledCorners,
  };
}
