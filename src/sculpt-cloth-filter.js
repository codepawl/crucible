// The cloth filter of the whole-mesh sculpt filters: { filter: 'cloth', mode, strength, iterations, axis, useMask }.
// The surface that the mask lets move acts as cloth for `iterations` steps (1 to 64). Each step pushes every free vertex by
// strength * CLOTH_STEP_FRACTION * (mean edge length) in the direction of the mode, then sweeps the edges in a fixed order,
// pulling each edge that is outside 95 to 105 percent of its starting length back to that range, until a sweep finds no edge to
// correct or CLOTH_MAX_SWEEPS sweeps have run (position-based, so the same input gives the same bytes). Modes:
//   gravity  along `axis` (default [0, -1, 0]); the only mode that takes an axis
//   inflate  along the vertex normal, like pressure inside the cloth
//   expand   away from the centre of the mesh
//   pinch    toward the mean of the neighbours, which tightens the surface
// A vertex with mask 1 stays exactly where it is, mask 0.5 moves half as far, unless `useMask` is false. Hidden faces of a
// sculpt edit hold their vertices. The sweep cap is a cap: where the mask pins conflict with the push (a sheet held by two
// corners) the last step can end a little past the range, and docs/sculpt.md states the measured worst ratios that
// tests/sculpt-cloth-filter.test.js pins.

export const CLOTH_FILTER = 'cloth';
export const CLOTH_MODES = Object.freeze(['gravity', 'inflate', 'expand', 'pinch']);
export const MAX_CLOTH_ITERATIONS = 64;
export const CLOTH_STEP_FRACTION = 0.1;
export const CLOTH_STIFFNESS = 1;
// An edge may stray this share from its starting length, longer or shorter, before the solver pulls it back.
export const CLOTH_EDGE_SLACK = 0.05;
// Sweeps over all edges one step may run, and how far past the range (as a share of the starting length) an edge may sit before it counts as out.
export const CLOTH_MAX_SWEEPS = 32;
export const CLOTH_SOLVER_TOLERANCE = 0.002;
// Edge corrections one filter may run (edges * iterations * CLOTH_MAX_SWEEPS, plus inflate's normal passes); over it the filter is refused before any work.
export const MAX_CLOTH_EDGE_UPDATES = 40_000_000;
export const DEFAULT_CLOTH_ITERATIONS = 8;
const DEFAULT_GRAVITY_AXIS = Object.freeze([0, -1, 0]);
const CLOTH_KEYS = ['filter', 'mode', 'strength', 'iterations', 'axis', 'useMask'];

export function isClothEntry(entry) {
  return entry !== null && typeof entry === 'object' && entry.filter === CLOTH_FILTER;
}

/** The entry with its defaults filled in, or an error from `report(field, value, expected)` that says what to pass. */
export function normalizeClothEntry(entry, report) {
  for (const key of Object.keys(entry).filter(name => entry[name] !== undefined)) {
    if (!CLOTH_KEYS.includes(key)) throw report(key, entry[key], `one of ${CLOTH_KEYS.join(', ')} for cloth; remove "${key.slice(0, 32)}"`);
  }
  if (!CLOTH_MODES.includes(entry.mode)) throw report('mode', entry.mode, `one of ${CLOTH_MODES.join(', ')}`);
  const strength = entry.strength === undefined ? 0.5 : entry.strength;
  if (typeof strength !== 'number' || !Number.isFinite(strength) || strength < 0 || strength > 1) {
    throw report('strength', strength, 'a number from 0 to 1 for cloth, such as 0.5');
  }
  const iterations = entry.iterations === undefined ? DEFAULT_CLOTH_ITERATIONS : entry.iterations;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_CLOTH_ITERATIONS) {
    throw report('iterations', iterations, `a whole number from 1 to ${MAX_CLOTH_ITERATIONS}, such as 8`);
  }
  const useMask = entry.useMask === undefined ? true : entry.useMask;
  if (typeof useMask !== 'boolean') throw report('useMask', useMask, 'true or false');
  const axis = normalizeAxis(entry, report);
  return { filter: CLOTH_FILTER, mode: entry.mode, strength, iterations, axis, useMask };
}

function normalizeAxis(entry, report) {
  if (entry.axis === undefined) return entry.mode === 'gravity' ? [...DEFAULT_GRAVITY_AXIS] : undefined;
  if (entry.mode !== 'gravity') throw report('axis', entry.axis, 'left out unless mode is gravity; only gravity has a direction');
  const { axis } = entry;
  const isVector = Array.isArray(axis) && axis.length === 3 && axis.every(component => typeof component === 'number' && Number.isFinite(component));
  if (!isVector || Math.hypot(...axis) === 0) throw report('axis', axis, 'three finite numbers that are not all zero, such as [0, -1, 0]');
  const length = Math.hypot(...axis);
  return axis.map(component => component / length);
}

// Cost of one inflate normal pass per corner, in edge corrections (measured: about one correction per corner).
const NORMAL_PASS_COST_PER_CORNER = 1;

/** The number of distinct edges of `mesh`. Welding vertices only merges edges, so this bounds the welded count from above. */
function distinctEdgeCount(mesh) {
  const vertexCount = mesh.vertexCount;
  const seen = new Set();
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const first = mesh.cornerVertices[corner];
      const second = mesh.cornerVertices[corner + 1 === end ? start : corner + 1];
      seen.add(Math.min(first, second) * vertexCount + Math.max(first, second));
    }
  }
  return seen.size;
}

/**
 * The most edge corrections this entry could run on `mesh`: every step may use all CLOTH_MAX_SWEEPS sweeps over every edge, and
 * inflate adds one normal pass per step. Corners bound the edge count from above, so the exact count is taken only when that
 * bound is over the limit.
 */
export function clothEdgeUpdates(mesh, entry) {
  const iterations = entry.iterations ?? DEFAULT_CLOTH_ITERATIONS;
  const corners = mesh.cornerVertices.length;
  const normalPasses = entry.mode === 'inflate' ? corners * NORMAL_PASS_COST_PER_CORNER : 0;
  const upperBound = iterations * (corners * CLOTH_MAX_SWEEPS + normalPasses);
  if (upperBound <= MAX_CLOTH_EDGE_UPDATES) return upperBound;
  return iterations * (distinctEdgeCount(mesh) * CLOTH_MAX_SWEEPS + normalPasses);
}

/** Refuse a cloth entry whose estimated work is over the limit, before any of it runs. */
export function checkClothBudget(mesh, entry) {
  const updates = clothEdgeUpdates(mesh, entry);
  if (updates > MAX_CLOTH_EDGE_UPDATES) {
    throw new RangeError(`The cloth filter would run about ${updates} edge corrections and the limit is ${MAX_CLOTH_EDGE_UPDATES}; pass fewer iterations or a coarser mesh.`);
  }
}

function meanEdgeLength(restLengths) {
  if (restLengths.length === 0) return 0;
  let total = 0;
  for (const length of restLengths) total += length;
  return total / restLengths.length;
}

function restLengthsOf(welded) {
  const lengths = new Float64Array(welded.edgeCount);
  for (let edge = 0; edge < lengths.length; edge++) {
    const first = welded.edgeVertices[edge * 2] * 3;
    const second = welded.edgeVertices[edge * 2 + 1] * 3;
    lengths[edge] = Math.hypot(
      welded.positions[first] - welded.positions[second],
      welded.positions[first + 1] - welded.positions[second + 1],
      welded.positions[first + 2] - welded.positions[second + 2],
    );
  }
  return lengths;
}

function neighbourLists(welded) {
  const neighbours = Array.from({ length: welded.vertexCount }, () => []);
  for (let edge = 0; edge < welded.edgeCount; edge++) {
    const first = welded.edgeVertices[edge * 2];
    const second = welded.edgeVertices[edge * 2 + 1];
    neighbours[first].push(second);
    neighbours[second].push(first);
  }
  return neighbours;
}

function centreOf(positions) {
  const centre = [0, 0, 0];
  const count = positions.length / 3;
  for (let vertex = 0; vertex < count; vertex++) for (let axis = 0; axis < 3; axis++) centre[axis] += positions[vertex * 3 + axis];
  return centre.map(sum => sum / count);
}

/** Unit vertex normals from each face's area-weighted normal (Newell); one pass over the corners, no trigonometry. */
function areaWeightedNormals(welded, positions) {
  const sums = new Float64Array(welded.vertexCount * 3);
  for (let face = 0; face < welded.faceCount; face++) {
    const start = welded.faceOffsets[face];
    const end = welded.faceOffsets[face + 1];
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let corner = start; corner < end; corner++) {
      const current = welded.cornerVertices[corner] * 3;
      const next = welded.cornerVertices[corner + 1 === end ? start : corner + 1] * 3;
      nx += (positions[current + 1] - positions[next + 1]) * (positions[current + 2] + positions[next + 2]);
      ny += (positions[current + 2] - positions[next + 2]) * (positions[current] + positions[next]);
      nz += (positions[current] - positions[next]) * (positions[current + 1] + positions[next + 1]);
    }
    for (let corner = start; corner < end; corner++) {
      const vertex = welded.cornerVertices[corner] * 3;
      sums[vertex] += nx;
      sums[vertex + 1] += ny;
      sums[vertex + 2] += nz;
    }
  }
  for (let vertex = 0; vertex < welded.vertexCount; vertex++) {
    const length = Math.hypot(sums[vertex * 3], sums[vertex * 3 + 1], sums[vertex * 3 + 2]);
    if (length === 0) continue;
    for (let axis = 0; axis < 3; axis++) sums[vertex * 3 + axis] /= length;
  }
  return sums;
}

/** One push per vertex for this step, as a vector field of `reach` long steps; null vertices stay. */
function pushForMode(welded, positions, neighbours, entry, reach) {
  const push = new Float64Array(positions.length);
  if (entry.mode === 'gravity') {
    for (let vertex = 0; vertex < welded.vertexCount; vertex++) for (let axis = 0; axis < 3; axis++) push[vertex * 3 + axis] = entry.axis[axis] * reach;
    return push;
  }
  if (entry.mode === 'inflate') {
    const normals = areaWeightedNormals(welded, positions);
    for (let index = 0; index < push.length; index++) push[index] = normals[index] * reach;
    return push;
  }
  if (entry.mode === 'expand') {
    const centre = centreOf(positions);
    for (let vertex = 0; vertex < welded.vertexCount; vertex++) {
      const away = [0, 1, 2].map(axis => positions[vertex * 3 + axis] - centre[axis]);
      const length = Math.hypot(...away);
      if (length === 0) continue;
      for (let axis = 0; axis < 3; axis++) push[vertex * 3 + axis] = (away[axis] / length) * reach;
    }
    return push;
  }
  for (let vertex = 0; vertex < welded.vertexCount; vertex++) {
    const around = neighbours[vertex];
    if (around.length === 0) continue;
    const toward = [0, 1, 2].map(axis => around.reduce((sum, neighbour) => sum + positions[neighbour * 3 + axis], 0) / around.length - positions[vertex * 3 + axis]);
    const length = Math.hypot(...toward);
    const shrink = length > reach ? reach / length : 1;
    for (let axis = 0; axis < 3; axis++) push[vertex * 3 + axis] = toward[axis] * shrink;
  }
  return push;
}

/**
 * One sweep over the edges in index order: each end of an edge outside its allowed length range moves back toward the range in
 * proportion to its freedom. Returns how many edges it corrected, so the caller can stop when none needed it.
 */
function relaxEdges(welded, positions, restLengths, freedom) {
  let corrected = 0;
  for (let edge = 0; edge < welded.edgeCount; edge++) {
    const first = welded.edgeVertices[edge * 2];
    const second = welded.edgeVertices[edge * 2 + 1];
    const total = freedom[first] + freedom[second];
    if (total === 0) continue;
    const dx = positions[second * 3] - positions[first * 3];
    const dy = positions[second * 3 + 1] - positions[first * 3 + 1];
    const dz = positions[second * 3 + 2] - positions[first * 3 + 2];
    const length = Math.hypot(dx, dy, dz);
    if (length === 0) continue;
    const nearest = Math.min(restLengths[edge] * (1 + CLOTH_EDGE_SLACK), Math.max(restLengths[edge] * (1 - CLOTH_EDGE_SLACK), length));
    if (Math.abs(length - nearest) <= CLOTH_SOLVER_TOLERANCE * restLengths[edge]) continue;
    corrected++;
    const correction = (CLOTH_STIFFNESS * (length - nearest)) / (length * total);
    const firstShare = freedom[first] * correction;
    const secondShare = freedom[second] * correction;
    positions[first * 3] += dx * firstShare;
    positions[first * 3 + 1] += dy * firstShare;
    positions[first * 3 + 2] += dz * firstShare;
    positions[second * 3] -= dx * secondShare;
    positions[second * 3 + 1] -= dy * secondShare;
    positions[second * 3 + 2] -= dz * secondShare;
  }
  return corrected;
}

/**
 * Run the cloth filter on a welded mesh. `weights` holds how free each vertex is (0 stays exactly in place). Returns the new
 * positions as a Float64Array.
 */
export function clothFilter(welded, weights, entry) {
  const positions = Float64Array.from(welded.positions);
  const restLengths = restLengthsOf(welded);
  const neighbours = entry.mode === 'pinch' ? neighbourLists(welded) : null;
  const reach = entry.strength * CLOTH_STEP_FRACTION * meanEdgeLength(restLengths);
  for (let step = 0; step < entry.iterations; step++) {
    const push = pushForMode(welded, positions, neighbours, entry, reach);
    for (let vertex = 0; vertex < weights.length; vertex++) {
      if (weights[vertex] === 0) continue;
      for (let axis = 0; axis < 3; axis++) positions[vertex * 3 + axis] += weights[vertex] * push[vertex * 3 + axis];
    }
    for (let sweep = 0; sweep < CLOTH_MAX_SWEEPS; sweep++) {
      if (relaxEdges(welded, positions, restLengths, weights) === 0) break;
    }
  }
  return positions;
}
