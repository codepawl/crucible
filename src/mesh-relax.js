import { allEdgeLoops } from './mesh-select-topology.js';
import { edgeCornerTable } from './mesh-topology.js';
import { createSurfaceProjector, relaxTangentially, vertexNeighbours } from './mesh-retopo.js';
import { editBoolean, editField, editInteger } from './mesh-edit-field.js';
import { withPositions } from './mesh-field-edits.js';
import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';

// Two clean-ups that keep the topology: `relax` evens out the vertex spacing while the surface stays where it was, and
// `space_loops` spaces the vertices of each quad edge loop evenly by arc length. Both move vertices only; faces, UV
// indices and attributes carry over, and both project every result back onto the mesh they started from.

export const MAX_RELAX_VERTICES = 100_000;
export const MAX_RELAX_ITERATIONS = 100;
const MAX_RELAX_WORK = 5_000_000;
const DEFAULT_RELAX_ITERATIONS = 10;
const DEFAULT_RELAX_STRENGTH = 0.5;
const SPACE_LOOP_PASSES = 10;
const MOVED_DISTANCE = 1e-9;

function normalizeRelax(edit, normalized, index, { finiteNumber }) {
  normalized.iterations = edit.iterations === undefined ? DEFAULT_RELAX_ITERATIONS : editInteger(edit.iterations, index, 'iterations', 1, MAX_RELAX_ITERATIONS);
  normalized.strength = edit.strength === undefined ? DEFAULT_RELAX_STRENGTH : finiteNumber(edit.strength, index, 'strength', { minimum: 0, maximum: 1 });
  normalized.keepBoundary = editBoolean(edit.keepBoundary, index, 'keepBoundary') ?? true;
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

function boundaryVertices(mesh) {
  const { edgeOffsets } = edgeCornerTable(mesh);
  const flags = new Uint8Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (edgeOffsets[edge + 1] - edgeOffsets[edge] !== 2) {
      flags[mesh.edgeVertices[edge * 2]] = 1;
      flags[mesh.edgeVertices[edge * 2 + 1]] = 1;
    }
  }
  return flags;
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

/** Put back the vertices that were meant to stay, since a projection can nudge them by float noise. */
function restoreStill(projected, previous, still) {
  if (!still) return projected;
  for (let vertex = 0; vertex < still.length; vertex++) {
    if (!still[vertex]) continue;
    for (let axis = 0; axis < 3; axis++) projected[vertex * 3 + axis] = previous[vertex * 3 + axis];
  }
  return projected;
}

function finish(mesh, positions) {
  return { mesh: withPositions(mesh, positions), result: describeMove(mesh, mesh.positions, positions) };
}

/** Even out vertex spacing: tangential steps toward the neighbour mean, each projected back onto the original surface. */
export function relaxMesh(mesh, { iterations = DEFAULT_RELAX_ITERATIONS, strength = DEFAULT_RELAX_STRENGTH, keepBoundary = true } = {}) {
  if (mesh.faceCount === 0) throw new RangeError('relax needs a mesh with at least one face.');
  assertWithinCeiling('relax', mesh, mesh.vertexCount * iterations);
  const neighbours = vertexNeighbours(mesh);
  const pinned = keepBoundary ? boundaryVertices(mesh) : null;
  const projectOnto = createSurfaceProjector(mesh);
  let positions = mesh.positions;
  for (let pass = 0; pass < iterations; pass++) {
    positions = restoreStill(projectOnto(relaxTangentially(mesh, positions, neighbours, strength, pinned)), positions, pinned);
  }
  return finish(mesh, positions);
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

/** Even spacing along every quad edge loop by arc length; the ends of open loops stay, and so does the first vertex of a closed one. */
export function spaceLoops(mesh) {
  assertWithinCeiling('space_loops', mesh);
  const loops = allEdgeLoops(mesh).filter(edges => edges.length >= 3).map(edges => orderLoop(mesh, edges));
  if (loops.length === 0) {
    throw new RangeError('space_loops found no quad edge loop with a vertex to move: loops need 4-valent quad corners. Run retopo first to turn the mesh into quads.');
  }
  const pinned = new Uint8Array(mesh.vertexCount);
  for (const { order, closed } of loops) {
    if (!closed) pinned[order[0]] = pinned[order[order.length - 1]] = 1;
  }
  const projectOnto = createSurfaceProjector(mesh);
  let positions = mesh.positions;
  for (let pass = 0; pass < SPACE_LOOP_PASSES; pass++) {
    const sums = new Float64Array(mesh.vertexCount * 3);
    const counts = new Uint8Array(mesh.vertexCount);
    for (const loop of loops) {
      for (const [vertex, point] of evenTargets(positions, loop)) {
        if (pinned[vertex]) continue;
        for (let axis = 0; axis < 3; axis++) sums[vertex * 3 + axis] += point[axis];
        counts[vertex]++;
      }
    }
    const moved = Float32Array.from(positions);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      if (counts[vertex] === 0) continue;
      for (let axis = 0; axis < 3; axis++) moved[vertex * 3 + axis] = sums[vertex * 3 + axis] / counts[vertex];
    }
    positions = restoreStill(projectOnto(moved), positions, counts.map(count => (count === 0 ? 1 : 0)));
  }
  return finish(mesh, positions);
}

registerModifierNormalizer('relax', normalizeRelax);
registerModifierNormalizer('space_loops', normalizeSpaceLoops);
registerModifierRunner('relax', (mesh, edit) => relaxMesh(mesh, edit));
registerModifierRunner('space_loops', mesh => spaceLoops(mesh));
