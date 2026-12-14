import { allEdgeLoops } from './mesh-select-topology.js';
import { cornerFaces, edgeCornerTable } from './mesh-topology.js';
import { createSurfaceProjector } from './mesh-retopo.js';
import { createMeshData } from './mesh-data.js';
import { editBoolean, editField, editInteger } from './mesh-edit-field.js';
import { withPositions } from './mesh-field-edits.js';
import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';

// Two clean-ups that keep the topology: `relax` evens out the vertex spacing while the surface stays where it was, and
// `space_loops` spaces the vertices of each quad edge loop evenly by arc length. Both move vertices only; faces, UV
// indices and attributes carry over, and both project every result back onto the mesh they started from.
// Vertices that share a position (a UV seam, split normals) are one vertex here: each group gets one move, written to every
// member, so a seam never opens. An open border is an edge that one face uses after that welding.

export const MAX_RELAX_VERTICES = 100_000;
export const MAX_RELAX_ITERATIONS = 100;
const MAX_RELAX_WORK = 5_000_000;
const DEFAULT_RELAX_ITERATIONS = 10;
const DEFAULT_RELAX_STRENGTH = 0.5;
const DEFAULT_SHARP_ANGLE = 30;
const SPACE_LOOP_PASSES = 10;
const MOVED_DISTANCE = 1e-9;

function normalizeRelax(edit, normalized, index, { finiteNumber }) {
  normalized.iterations = edit.iterations === undefined ? DEFAULT_RELAX_ITERATIONS : editInteger(edit.iterations, index, 'iterations', 1, MAX_RELAX_ITERATIONS);
  normalized.strength = edit.strength === undefined ? DEFAULT_RELAX_STRENGTH : finiteNumber(edit.strength, index, 'strength', { minimum: 0, maximum: 1 });
  normalized.keepBoundary = editBoolean(edit.keepBoundary, index, 'keepBoundary') ?? true;
  normalized.sharpAngle = edit.sharpAngle === undefined ? DEFAULT_SHARP_ANGLE : finiteNumber(edit.sharpAngle, index, 'sharpAngle', { minimum: 0, maximum: 180 });
}

function normalizeSpaceLoops(edit, normalized, index) {
  if (edit.loops !== undefined && edit.loops !== 'all') throw editField(index, 'loops', edit.loops, '"all", or left out');
  normalized.loops = 'all';
}

function assertWithinCeiling(name, mesh, work = 0) {
  if (mesh.vertexCount > MAX_RELAX_VERTICES) {
    throw new RangeError(`${name} handles up to ${MAX_RELAX_VERTICES} vertices and this mesh has ${mesh.vertexCount}; run decimate or retopo first.`);
  }
  if (work > MAX_RELAX_WORK) {
    throw new RangeError(`${name} on ${mesh.vertexCount} vertices with that many iterations is too much work; pass fewer iterations (at most ${Math.floor(MAX_RELAX_WORK / mesh.vertexCount)} here).`);
  }
}

/** The mesh with vertices at equal positions merged: `{ mesh, groupOfVertex }`. Faces that collapse to fewer than 3 corners are dropped. */
export function weldByPosition(mesh) {
  const groupOfVertex = new Uint32Array(mesh.vertexCount);
  const groupOfKey = new Map();
  const groupPositions = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const point = [0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis] + 0);
    const key = point.join(',');
    if (!groupOfKey.has(key)) {
      groupOfKey.set(key, groupOfKey.size);
      groupPositions.push(...point);
    }
    groupOfVertex[vertex] = groupOfKey.get(key);
  }
  const faceOffsets = [0];
  const cornerVertices = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = cornerVertices.length;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const group = groupOfVertex[mesh.cornerVertices[corner]];
      if (cornerVertices.length === start || cornerVertices.at(-1) !== group) cornerVertices.push(group);
    }
    if (cornerVertices.length - start > 1 && cornerVertices.at(-1) === cornerVertices[start]) cornerVertices.pop();
    if (cornerVertices.length - start < 3) cornerVertices.length = start;
    else faceOffsets.push(cornerVertices.length);
  }
  const welded = createMeshData({ positions: Float32Array.from(groupPositions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) });
  return { mesh: welded, groupOfVertex };
}

export function expandToVertices(positions, groupOfVertex) {
  const expanded = new Float32Array(groupOfVertex.length * 3);
  for (let vertex = 0; vertex < groupOfVertex.length; vertex++) {
    for (let axis = 0; axis < 3; axis++) expanded[vertex * 3 + axis] = positions[groupOfVertex[vertex] * 3 + axis];
  }
  return expanded;
}

/** One unnormalised normal per face (Newell's sum), so its length is twice the face area. */
function faceVectors(mesh, positions) {
  const vectors = new Float64Array(mesh.faceCount * 3);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const current = mesh.cornerVertices[corner] * 3;
      const following = mesh.cornerVertices[corner + 1 < end ? corner + 1 : start] * 3;
      vectors[face * 3] += (positions[current + 1] - positions[following + 1]) * (positions[current + 2] + positions[following + 2]);
      vectors[face * 3 + 1] += (positions[current + 2] - positions[following + 2]) * (positions[current] + positions[following]);
      vectors[face * 3 + 2] += (positions[current] - positions[following]) * (positions[current + 1] + positions[following + 1]);
    }
  }
  return vectors;
}

function unitVector(vectors, index) {
  const length = Math.hypot(vectors[index * 3], vectors[index * 3 + 1], vectors[index * 3 + 2]) || 1;
  return [vectors[index * 3] / length, vectors[index * 3 + 1] / length, vectors[index * 3 + 2] / length];
}

function vertexDirections(mesh, positions) {
  const vectors = faceVectors(mesh, positions);
  const sums = new Float64Array(mesh.vertexCount * 3);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      for (let axis = 0; axis < 3; axis++) sums[mesh.cornerVertices[corner] * 3 + axis] += vectors[face * 3 + axis];
    }
  }
  return sums;
}

/**
 * What holds a vertex back: neighbours along every edge, the neighbours along sharp edges, and the vertices that must not move.
 * A sharp edge has two faces that meet at more than `sharpAngle` degrees. A vertex with exactly two sharp edges slides along that
 * line; one with one sharp edge (a feature ends) or three or more (a corner) stays. An open border is held when `keepBoundary`.
 */
export function findFeatures(mesh, { keepBoundary, sharpAngle }) {
  const { edgeOffsets, edgeCorners } = edgeCornerTable(mesh);
  const faceOfCorner = cornerFaces(mesh);
  const vectors = faceVectors(mesh, mesh.positions);
  const cosineLimit = Math.cos(sharpAngle * Math.PI / 180);
  const neighbours = Array.from({ length: mesh.vertexCount }, () => []);
  const sharpNeighbours = Array.from({ length: mesh.vertexCount }, () => []);
  const pinned = new Uint8Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const [first, second] = [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]];
    neighbours[first].push(second);
    neighbours[second].push(first);
    const facesHere = edgeOffsets[edge + 1] - edgeOffsets[edge];
    if (facesHere !== 2) {
      if (keepBoundary) pinned[first] = pinned[second] = 1;
      continue;
    }
    const [one, other] = [0, 1].map(slot => unitVector(vectors, faceOfCorner[edgeCorners[edgeOffsets[edge] + slot]]));
    if (one[0] * other[0] + one[1] * other[1] + one[2] * other[2] < cosineLimit) {
      sharpNeighbours[first].push(second);
      sharpNeighbours[second].push(first);
    }
  }
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (sharpNeighbours[vertex].length === 1 || sharpNeighbours[vertex].length >= 3) pinned[vertex] = 1;
  }
  return { neighbours, sharpNeighbours, pinned };
}

function meanOf(positions, vertices) {
  const mean = [0, 0, 0];
  for (const vertex of vertices) for (let axis = 0; axis < 3; axis++) mean[axis] += positions[vertex * 3 + axis] / vertices.length;
  return mean;
}

/** One relax pass: smooth vertices step toward the neighbour mean with the normal part removed, sharp-line vertices toward the mean of their two line neighbours. */
export function relaxPass(mesh, positions, { neighbours, sharpNeighbours, pinned }, strength) {
  const directions = vertexDirections(mesh, positions);
  const relaxed = Float32Array.from(positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (pinned[vertex] || neighbours[vertex].length === 0) continue;
    const slides = sharpNeighbours[vertex].length === 2;
    const mean = meanOf(positions, slides ? sharpNeighbours[vertex] : neighbours[vertex]);
    const step = mean.map((value, axis) => value - positions[vertex * 3 + axis]);
    if (!slides) {
      const [nx, ny, nz] = unitVector(directions, vertex);
      const along = step[0] * nx + step[1] * ny + step[2] * nz;
      step[0] -= along * nx;
      step[1] -= along * ny;
      step[2] -= along * nz;
    }
    for (let axis = 0; axis < 3; axis++) relaxed[vertex * 3 + axis] += strength * step[axis];
  }
  return relaxed;
}

/** Put back the vertices that were meant to stay, since a projection can nudge them by float noise. */
export function restoreStill(projected, previous, still) {
  for (let vertex = 0; vertex < still.length; vertex++) {
    if (!still[vertex]) continue;
    for (let axis = 0; axis < 3; axis++) projected[vertex * 3 + axis] = previous[vertex * 3 + axis];
  }
  return projected;
}

function describeMove(mesh, before, after) {
  let movedVertices = 0;
  let largestMove = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const distance = Math.hypot(after[vertex * 3] - before[vertex * 3], after[vertex * 3 + 1] - before[vertex * 3 + 1], after[vertex * 3 + 2] - before[vertex * 3 + 2]);
    if (distance > MOVED_DISTANCE) movedVertices++;
    largestMove = Math.max(largestMove, distance);
  }
  return { movedVertices, largestMove: Number(largestMove.toPrecision(5)) };
}

function finish(mesh, positions) {
  return { mesh: withPositions(mesh, positions), result: describeMove(mesh, mesh.positions, positions) };
}

/**
 * Even out vertex spacing: steps toward the neighbour mean, each projected back onto the original surface. Edges sharper than
 * `sharpAngle` degrees (180 turns this off) keep their line, and their corners stay.
 */
export function relaxMesh(mesh, { iterations = DEFAULT_RELAX_ITERATIONS, strength = DEFAULT_RELAX_STRENGTH, keepBoundary = true, sharpAngle = DEFAULT_SHARP_ANGLE } = {}) {
  if (mesh.faceCount === 0) throw new RangeError('relax needs a mesh with at least one face.');
  assertWithinCeiling('relax', mesh, mesh.vertexCount * iterations);
  const { mesh: welded, groupOfVertex } = weldByPosition(mesh);
  const features = findFeatures(welded, { keepBoundary, sharpAngle });
  const projectOnto = createSurfaceProjector(mesh);
  let positions = welded.positions;
  for (let pass = 0; pass < iterations; pass++) {
    positions = restoreStill(projectOnto(relaxPass(welded, positions, features, strength)), positions, features.pinned);
  }
  return finish(mesh, expandToVertices(positions, groupOfVertex));
}

/** The vertices of one loop in walking order, and whether it closes. Open loops start at their lower end. */
function orderLoop(mesh, loopEdges) {
  const next = new Map();
  for (const edge of loopEdges) {
    const [first, second] = [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]];
    for (const [from, to] of [[first, second], [second, first]]) {
      if (!next.has(from)) next.set(from, []);
      next.get(from).push(to);
    }
  }
  const ends = [...next.keys()].filter(vertex => next.get(vertex).length === 1).sort((a, b) => a - b);
  const closed = ends.length === 0;
  const start = closed ? Math.min(...next.keys()) : ends[0];
  const order = [start];
  let previous = -1;
  let current = start;
  for (;;) {
    const forward = next.get(current).filter(vertex => vertex !== previous).sort((a, b) => a - b)[0];
    if (forward === undefined || forward === start) break;
    order.push(forward);
    previous = current;
    current = forward;
  }
  return { order, closed };
}

function pointAtDistance(positions, chain, cumulative, distance) {
  let segment = 1;
  while (segment < chain.length - 1 && cumulative[segment] < distance) segment++;
  const length = cumulative[segment] - cumulative[segment - 1];
  const along = length > 0 ? (distance - cumulative[segment - 1]) / length : 0;
  return [0, 1, 2].map(axis => {
    const from = positions[chain[segment - 1] * 3 + axis];
    return from + (positions[chain[segment] * 3 + axis] - from) * along;
  });
}

/** Where each moving vertex of one loop should sit so its neighbours along the loop are an equal arc length apart. */
function evenTargets(positions, { order, closed }) {
  const chain = closed ? [...order, order[0]] : order;
  const cumulative = [0];
  for (let step = 1; step < chain.length; step++) {
    cumulative.push(cumulative[step - 1] + Math.hypot(...[0, 1, 2].map(axis => positions[chain[step] * 3 + axis] - positions[chain[step - 1] * 3 + axis])));
  }
  const total = cumulative[cumulative.length - 1];
  const gaps = closed ? order.length : order.length - 1;
  const targets = [];
  for (let step = 1; step < gaps; step++) targets.push([order[step], pointAtDistance(positions, chain, cumulative, total * step / gaps)]);
  return targets;
}

/**
 * Even spacing along every quad edge loop by arc length; the ends of open loops stay, and so does the first vertex of a closed one.
 * A loop stops at an open border, so the border itself keeps its shape and the loops inside it are spaced to fit.
 */
export function spaceLoops(mesh) {
  assertWithinCeiling('space_loops', mesh);
  const { mesh: welded, groupOfVertex } = weldByPosition(mesh);
  const loops = allEdgeLoops(welded).filter(edges => edges.length >= 2).map(edges => orderLoop(welded, edges));
  if (loops.length === 0) {
    throw new RangeError('space_loops found no quad edge loop with a vertex to move: loops need 4-valent quad corners. Run retopo first to turn the mesh into quads.');
  }
  const pinned = new Uint8Array(welded.vertexCount);
  for (const { order, closed } of loops) {
    if (!closed) pinned[order[0]] = pinned[order[order.length - 1]] = 1;
  }
  const projectOnto = createSurfaceProjector(mesh);
  let positions = welded.positions;
  for (let pass = 0; pass < SPACE_LOOP_PASSES; pass++) {
    const sums = new Float64Array(welded.vertexCount * 3);
    const counts = new Uint8Array(welded.vertexCount);
    for (const loop of loops) {
      for (const [vertex, point] of evenTargets(positions, loop)) {
        if (pinned[vertex]) continue;
        for (let axis = 0; axis < 3; axis++) sums[vertex * 3 + axis] += point[axis];
        counts[vertex]++;
      }
    }
    const moved = Float32Array.from(positions);
    for (let vertex = 0; vertex < welded.vertexCount; vertex++) {
      if (counts[vertex] === 0) continue;
      for (let axis = 0; axis < 3; axis++) moved[vertex * 3 + axis] = sums[vertex * 3 + axis] / counts[vertex];
    }
    positions = restoreStill(projectOnto(moved), positions, counts.map(count => (count === 0 ? 1 : 0)));
  }
  return finish(mesh, expandToVertices(positions, groupOfVertex));
}

registerModifierNormalizer('relax', normalizeRelax);
registerModifierNormalizer('space_loops', normalizeSpaceLoops);
registerModifierRunner('relax', (mesh, edit) => relaxMesh(mesh, edit));
registerModifierRunner('space_loops', mesh => spaceLoops(mesh));
