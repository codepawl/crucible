import { vertexNormals } from './mesh-normals.js';
import { withPositions } from './mesh-field-edits.js';
import { edgeCornerTable } from './mesh-topology.js';
import { createSurfaceProjector } from './mesh-retopo.js';
import { editField } from './mesh-edit-field.js';
import { MAX_SCULPT_VISITS } from './mesh-operations.js';
import { MAX_RELAX_VERTICES, weldByPosition, findFeatures, relaxPass, restoreStill } from './mesh-relax.js';
import { prepareStrokes, expandSymmetryStrokes } from './sculpt-strokes.js';
import { registerSculptFilters, isSculptFilterEntry } from './sculpt-filter-hooks.js';
import { MASK_OP_NAMES, VISIBILITY_NAMES, isMaskEntryName, normalizeMaskEntry, runMaskEntry } from './sculpt-mask-ops.js';
import { DETAIL_FILTER, normalizeDetailEntry, sculptWithDetail } from './sculpt-detail.js';
import { COLOUR_FILTER, sculptColourFilterMesh } from './sculpt-colour-filter.js';
import { CLOTH_FILTER, normalizeClothEntry, checkClothBudget, clothFilter } from './sculpt-cloth-filter.js';
import { isFrozenGroup } from './sculpt-mask-ops.js';

// Whole-mesh sculpt filters: smooth, inflate, relax, sharpen and enhance. A filter is an entry in the same list as the brush
// strokes, { filter, strength, iterations, useMask }, so it runs in order with them and a replay gives the same bytes.
// A filter moves every selected vertex that the mask lets move: a vertex with mask 1 stays, mask 0.5 moves half as far.
// The sculpt edit has no hidden state of its own, so `select` (and a tag) decides which vertices may move.

export const SCULPT_FILTER_NAMES = Object.freeze(['smooth', 'inflate', 'relax', 'sharpen', 'enhance']);
export const MAX_FILTER_ITERATIONS = 64;
const FILTER_KEYS = ['filter', 'strength', 'iterations', 'useMask'];
const DEFAULT_STRENGTH = 0.5;
// Sharpen moves a vertex at most this share of the mean edge length per iteration, so 64 iterations stay bounded.
export const SHARPEN_STEP_LIMIT = 0.1;
// Enhance adds the detail (the gap to a smoothed copy of the mesh) back with a gain of strength * G * n / (n + G) for n
// iterations, so the gain stays under G * strength however many iterations run. The smoothed copy takes this many smooth passes.
export const ENHANCE_GAIN_LIMIT = 1;
const ENHANCE_BASE_PASSES = 2;
const ENHANCE_DRIFT_PASSES = 6;
// A boundary vertex slides along the border only where the border is nearly straight (within 30 degrees); a corner stays.
const STRAIGHT_BORDER_COSINE = -Math.cos(Math.PI / 6);

function strengthRange(name) {
  return name === 'inflate' ? [-1, 1] : [0, 1];
}

/** The entry with its defaults filled in, or an error from `report(field, value, expected)` that says what to pass. */
function normalizeFilterEntry(entry, report) {
  if (isMaskEntryName(entry.filter)) return normalizeMaskEntry(entry, report);
  if (entry.filter === DETAIL_FILTER) return normalizeDetailEntry(entry, report);
  if (entry.filter === CLOTH_FILTER) return normalizeClothEntry(entry, report);
  if (entry.filter === COLOUR_FILTER) throw report('filter', entry.filter, 'a mesh filter; colour paints the corner colours and runs through sculptFilterMesh, not a sculpt edit');
  for (const key of Object.keys(entry)) {
    if (!FILTER_KEYS.includes(key)) throw report(key, entry[key], `one of ${FILTER_KEYS.join(', ')}; remove "${key.slice(0, 32)}"`);
  }
  if (!SCULPT_FILTER_NAMES.includes(entry.filter)) throw report('filter', entry.filter, `one of ${[...SCULPT_FILTER_NAMES, ...MASK_OP_NAMES, ...VISIBILITY_NAMES, DETAIL_FILTER, CLOTH_FILTER].join(', ')}`);
  const [minimum, maximum] = strengthRange(entry.filter);
  const strength = entry.strength === undefined ? DEFAULT_STRENGTH : entry.strength;
  if (typeof strength !== 'number' || !Number.isFinite(strength) || strength < minimum || strength > maximum) {
    throw report('strength', strength, `a number from ${minimum} to ${maximum} for ${entry.filter}, such as 0.5`);
  }
  const iterations = entry.iterations === undefined ? 1 : entry.iterations;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_FILTER_ITERATIONS) {
    throw report('iterations', iterations, `a whole number from 1 to ${MAX_FILTER_ITERATIONS}, such as 4`);
  }
  const useMask = entry.useMask === undefined ? true : entry.useMask;
  if (typeof useMask !== 'boolean') throw report('useMask', useMask, 'true or false');
  return { filter: entry.filter, strength, iterations, useMask };
}

function reportAsTypeError(field, value, expected) {
  return new TypeError(`Sculpt filter ${field} must be ${expected}; got ${JSON.stringify(value)?.slice(0, 40)}.`);
}

function prepareFilterEntry(entry) {
  return normalizeFilterEntry(entry, reportAsTypeError);
}

/** Refuse a filter list whose vertex visits exceed the sculpt budget, or a relax on a mesh too large to project. */
function checkFilterBudget(mesh, entries) {
  let visits = 0;
  for (const entry of entries) {
    if (!entry.filter) continue;
    if (entry.filter === 'relax' && mesh.vertexCount > MAX_RELAX_VERTICES) {
      throw new RangeError(`The relax filter handles up to ${MAX_RELAX_VERTICES} vertices and this mesh has ${mesh.vertexCount}; run decimate or retopo first.`);
    }
    if (entry.filter === CLOTH_FILTER) checkClothBudget(mesh, entry);
    visits += mesh.vertexCount * (entry.iterations ?? 1);
  }
  if (visits > MAX_SCULPT_VISITS) {
    throw new RangeError(`The sculpt filters would visit ${visits} vertices and the limit is ${MAX_SCULPT_VISITS}; pass fewer iterations or a coarser mesh.`);
  }
}

/** Neighbours along every edge, and along the open border only (an edge that one face, or more than two, uses). */
function buildAdjacency(welded) {
  const { edgeOffsets } = edgeCornerTable(welded);
  const neighbours = Array.from({ length: welded.vertexCount }, () => []);
  const borderNeighbours = Array.from({ length: welded.vertexCount }, () => []);
  for (let edge = 0; edge < welded.edgeCount; edge++) {
    const first = welded.edgeVertices[edge * 2];
    const second = welded.edgeVertices[edge * 2 + 1];
    neighbours[first].push(second);
    neighbours[second].push(first);
    if (edgeOffsets[edge + 1] - edgeOffsets[edge] === 2) continue;
    borderNeighbours[first].push(second);
    borderNeighbours[second].push(first);
  }
  return { neighbours, borderNeighbours };
}

function meanOf(values, vertices) {
  const mean = [0, 0, 0];
  for (const vertex of vertices) for (let axis = 0; axis < 3; axis++) mean[axis] += values[vertex * 3 + axis];
  return mean.map(sum => sum / vertices.length);
}

function isStraightBorder(positions, vertex, [first, second]) {
  const toFirst = [0, 1, 2].map(axis => positions[first * 3 + axis] - positions[vertex * 3 + axis]);
  const toSecond = [0, 1, 2].map(axis => positions[second * 3 + axis] - positions[vertex * 3 + axis]);
  const lengths = Math.hypot(...toFirst) * Math.hypot(...toSecond);
  if (lengths === 0) return false;
  return (toFirst[0] * toSecond[0] + toFirst[1] * toSecond[1] + toFirst[2] * toSecond[2]) / lengths <= STRAIGHT_BORDER_COSINE;
}

/** Where a vertex is pulled: the mean of its neighbours, or for a border vertex the mean of its two border neighbours; null when it stays. */
function neighbourMean(positions, adjacency, vertex) {
  const border = adjacency.borderNeighbours[vertex];
  if (border.length > 0) {
    return border.length === 2 && isStraightBorder(positions, vertex, border) ? meanOf(positions, border) : null;
  }
  const around = adjacency.neighbours[vertex];
  return around.length === 0 ? null : meanOf(positions, around);
}

function meanEdgeLength(welded) {
  if (welded.edgeCount === 0) return 0;
  let total = 0;
  for (let edge = 0; edge < welded.edgeCount; edge++) {
    const first = welded.edgeVertices[edge * 2] * 3;
    const second = welded.edgeVertices[edge * 2 + 1] * 3;
    total += Math.hypot(welded.positions[first] - welded.positions[second], welded.positions[first + 1] - welded.positions[second + 1], welded.positions[first + 2] - welded.positions[second + 2]);
  }
  return total / welded.edgeCount;
}

function smoothPass(positions, adjacency, weights, strength) {
  const next = Float64Array.from(positions);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    const weight = weights[vertex] * strength;
    if (weight === 0) continue;
    const target = neighbourMean(positions, adjacency, vertex);
    if (!target) continue;
    for (let axis = 0; axis < 3; axis++) next[vertex * 3 + axis] += weight * (target[axis] - positions[vertex * 3 + axis]);
  }
  return next;
}

function inflatePass(welded, positions, weights, strength, scale) {
  const normals = vertexNormals(withPositions(welded, Float32Array.from(positions)));
  const next = Float64Array.from(positions);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    const distance = weights[vertex] * strength * scale;
    if (distance === 0) continue;
    for (let axis = 0; axis < 3; axis++) {
      const moved = positions[vertex * 3 + axis] + normals[vertex * 3 + axis] * distance;
      if (Number.isFinite(moved)) next[vertex * 3 + axis] = moved;
    }
  }
  return next;
}

/** The unsharp step: away from the neighbour mean, at most `limit` long, then averaged once with the neighbours' steps. */
function sharpenPass(positions, adjacency, weights, strength, limit) {
  const steps = new Float64Array(positions.length);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    const target = weights[vertex] === 0 ? null : neighbourMean(positions, adjacency, vertex);
    if (!target) continue;
    const step = [0, 1, 2].map(axis => strength * (positions[vertex * 3 + axis] - target[axis]));
    const length = Math.hypot(...step);
    const shrink = length > limit ? limit / length : 1;
    for (let axis = 0; axis < 3; axis++) steps[vertex * 3 + axis] = step[axis] * shrink;
  }
  const next = Float64Array.from(positions);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    if (weights[vertex] === 0) continue;
    const around = adjacency.neighbours[vertex];
    const interior = adjacency.borderNeighbours[vertex].length === 0 && around.length > 0;
    const around_mean = interior ? meanOf(steps, around) : null;
    for (let axis = 0; axis < 3; axis++) {
      const own = steps[vertex * 3 + axis];
      const step = around_mean ? 0.5 * own + 0.5 * around_mean[axis] : own;
      next[vertex * 3 + axis] += weights[vertex] * step;
    }
  }
  return next;
}

function enhanceGain(strength, iterations) {
  return (strength * ENHANCE_GAIN_LIMIT * iterations) / (iterations + ENHANCE_GAIN_LIMIT);
}

/** The mean of `values` over a vertex and its neighbours, repeated `passes` times: the slow, large-scale part of a scalar field. */
function lowPassField(values, adjacency, passes) {
  let field = values;
  for (let pass = 0; pass < passes; pass++) {
    const next = Float64Array.from(field);
    for (let vertex = 0; vertex < field.length; vertex++) {
      const around = adjacency.neighbours[vertex];
      if (around.length === 0) continue;
      let total = field[vertex];
      for (const neighbour of around) total += field[neighbour];
      next[vertex] = total / (around.length + 1);
    }
    field = next;
  }
  return field;
}

/**
 * Remove the slow part of the outward push, so a closed shape does not swell: the displacement along each vertex normal is
 * low-passed over `ENHANCE_DRIFT_PASSES` neighbour means and that part is subtracted, which keeps only the fine detail.
 */
function removeNormalDrift(welded, adjacency, positions, next, weights) {
  const normals = vertexNormals(withPositions(welded, Float32Array.from(positions)));
  const pushes = new Float64Array(welded.vertexCount);
  for (let vertex = 0; vertex < pushes.length; vertex++) {
    for (let axis = 0; axis < 3; axis++) pushes[vertex] += (next[vertex * 3 + axis] - positions[vertex * 3 + axis]) * normals[vertex * 3 + axis];
  }
  const drift = lowPassField(pushes, adjacency, ENHANCE_DRIFT_PASSES);
  for (let vertex = 0; vertex < pushes.length; vertex++) {
    for (let axis = 0; axis < 3; axis++) next[vertex * 3 + axis] -= weights[vertex] * drift[vertex] * normals[vertex * 3 + axis];
  }
}

/**
 * Enhance details: the detail is the gap between the mesh and a copy smoothed `ENHANCE_BASE_PASSES` times (measured once, so
 * it does not feed on itself), and the result is p + weight * gain * (p - smoothed p) with gain = enhanceGain(strength, iterations).
 * On a closed mesh the mean outward drift is removed, so the overall shape keeps its size.
 */
function enhanceFilter(welded, adjacency, weights, entry) {
  const start = Float64Array.from(welded.positions);
  const everywhere = new Float64Array(weights.length).fill(1);
  let base = start;
  for (let pass = 0; pass < ENHANCE_BASE_PASSES; pass++) base = smoothPass(base, adjacency, everywhere, 1);
  const gain = enhanceGain(entry.strength, entry.iterations);
  const next = Float64Array.from(start);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    for (let axis = 0; axis < 3; axis++) next[vertex * 3 + axis] += weights[vertex] * gain * (start[vertex * 3 + axis] - base[vertex * 3 + axis]);
  }
  const closed = adjacency.borderNeighbours.every(border => border.length === 0);
  if (closed) removeNormalDrift(welded, adjacency, start, next, weights);
  return next;
}

function relaxFilter(mesh, welded, weights, entry) {
  const features = findFeatures(welded, { keepBoundary: true, sharpAngle: 30 });
  const projectOnto = createSurfaceProjector(mesh);
  let positions = welded.positions;
  for (let pass = 0; pass < entry.iterations; pass++) {
    const candidate = restoreStill(projectOnto(relaxPass(welded, positions, features, entry.strength)), positions, features.pinned);
    const blended = Float32Array.from(positions);
    for (let vertex = 0; vertex < weights.length; vertex++) {
      if (weights[vertex] === 0 || features.neighbours[vertex].length === 0) continue;
      for (let axis = 0; axis < 3; axis++) blended[vertex * 3 + axis] = positions[vertex * 3 + axis] + weights[vertex] * (candidate[vertex * 3 + axis] - positions[vertex * 3 + axis]);
    }
    positions = blended;
  }
  return positions;
}

function runWeldedFilter(mesh, welded, weights, entry) {
  if (entry.filter === 'relax') return relaxFilter(mesh, welded, weights, entry);
  if (entry.filter === CLOTH_FILTER) return clothFilter(welded, weights, entry);
  const adjacency = buildAdjacency(welded);
  if (entry.filter === 'enhance') return enhanceFilter(welded, adjacency, weights, entry);
  const scale = meanEdgeLength(welded);
  let positions = Float64Array.from(welded.positions);
  for (let pass = 0; pass < entry.iterations; pass++) {
    if (entry.filter === 'smooth') positions = smoothPass(positions, adjacency, weights, entry.strength);
    else if (entry.filter === 'inflate') positions = inflatePass(welded, positions, weights, entry.strength, scale);
    else positions = sharpenPass(positions, adjacency, weights, entry.strength, SHARPEN_STEP_LIMIT * scale);
  }
  return positions;
}

/**
 * Run one filter entry. `weights` holds one number from 0 to 1 per vertex: how far that vertex may move (0 stays exactly
 * where it is). Vertices at equal positions (a UV seam) are one vertex here and take the smallest of their weights, so a
 * seam never opens. Returns the new positions of all vertices.
 */
function applyFilter(mesh, entry, weights) {
  const { mesh: welded, groupOfVertex } = weldByPosition(mesh);
  const groupWeights = new Float64Array(welded.vertexCount).fill(1);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const group = groupOfVertex[vertex];
    groupWeights[group] = Math.min(groupWeights[group], weights[vertex]);
  }
  const moved = runWeldedFilter(mesh, welded, groupWeights, entry);
  const result = Float32Array.from(mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const group = groupOfVertex[vertex];
    if (groupWeights[group] === 0) continue;
    for (let axis = 0; axis < 3; axis++) {
      const value = moved[group * 3 + axis];
      if (Number.isFinite(value)) result[vertex * 3 + axis] = value;
    }
  }
  return result;
}

/**
 * Filter a whole mesh: `{ filter: 'smooth' | 'inflate' | 'relax' | 'sharpen' | 'enhance' | 'cloth', strength, iterations, useMask }`, or a
 * colour filter (sculpt-colour-filter.js) that returns a mesh with new corner colours. The mesh's
 * mask (attributes.point.mask) holds vertices back unless `useMask` is false. Returns `{ mesh, movedVertices }`.
 */
export function sculptFilterMesh(mesh, entry) {
  if (mesh.faceCount === 0) throw new RangeError('A sculpt filter needs a mesh with at least one face.');
  if (entry.filter === COLOUR_FILTER) return sculptColourFilterMesh(mesh, entry);
  if (isMaskEntryName(entry.filter)) throw new TypeError(`${entry.filter} runs inside a sculpt edit (an entry of strokes), not through sculptFilterMesh.`);
  if (entry.filter === DETAIL_FILTER) throw new TypeError('detail changes the faces, so it runs inside a sculpt edit (an entry of strokes) or through dynamicDetailMesh, not through sculptFilterMesh.');
  const prepared = prepareFilterEntry(entry);
  checkFilterBudget(mesh, [prepared]);
  const mask = mesh.attributes.point.mask?.size === 1 ? mesh.attributes.point.mask.data : null;
  const weights = new Float64Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    weights[vertex] = prepared.useMask && mask ? 1 - Math.max(0, Math.min(1, mask[vertex])) : 1;
  }
  const positions = applyFilter(mesh, prepared, weights);
  let movedVertices = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (positions[vertex * 3] !== mesh.positions[vertex * 3] || positions[vertex * 3 + 1] !== mesh.positions[vertex * 3 + 1] || positions[vertex * 3 + 2] !== mesh.positions[vertex * 3 + 2]) movedVertices++;
  }
  return { mesh: withPositions(mesh, positions), movedVertices };
}

/** The recipe form: errors name `edits[index].strokes[n].field`. */
function normalizeAtPath(entry, index, label) {
  return normalizeFilterEntry(entry, (field, value, expected) => editField(index, `${label}.${field}`, value, expected));
}

/** Strokes and filter entries in their given order, validated; strokes are mirrored by `symmetryAxes`, filters are not. */
function expandEntries(mesh, entries, symmetryAxes) {
  const prepared = entries.map(entry => (isSculptFilterEntry(entry) ? prepareFilterEntry(entry) : prepareStrokes([entry])[0]));
  checkFilterBudget(mesh, prepared);
  return prepared.flatMap(entry => (entry.filter ? [entry] : expandSymmetryStrokes([entry], symmetryAxes)));
}

/** Run a filter entry on the stroke groups of the sculpt edit: selected vertices move, held back by their mask unless the entry ignores it. */
function runOnGroups(mesh, groups, entry, selection) {
  if (isMaskEntryName(entry.filter)) return runMaskEntry(mesh, groups, entry);
  const weights = new Float64Array(mesh.vertexCount);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    const held = entry.filter === CLOTH_FILTER && isFrozenGroup(groups[vertex]);
    weights[vertex] = selection[vertex] && !held ? (entry.useMask ? 1 - (groups[vertex].mask ?? 0) : 1) : 0;
  }
  const current = new Float32Array(mesh.vertexCount * 3);
  groups.forEach((group, vertex) => current.set(group.point, vertex * 3));
  const moved = applyFilter(withPositions(mesh, current), entry, weights);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    if (weights[vertex] > 0) groups[vertex].point = Array.from(moved.subarray(vertex * 3, vertex * 3 + 3));
  }
}

registerSculptFilters({ normalize: normalizeAtPath, expand: expandEntries, run: runOnGroups, detail: sculptWithDetail });
