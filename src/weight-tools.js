import { vertexGroupNames } from './mesh-data.js';
import { MAX_VERTEX_GROUPS } from './mesh-attribute-edits.js';
import {
  DEFAULT_EPSILON, MAX_ITERATIONS, MAX_WORK, boundedList, finishEdit, groupColumns, pointNeighbours, readBoundedNumber,
  readGroups, readSelection, requireMesh, requireOptions, selectedPoints, toolError, weldVertices, writeToMembers,
} from './weight-shared.js';

export { mirrorWeights } from './weight-mirror.js';

// Clean-up tools for skin weights (#3875). Each takes a mesh whose vertex groups are the weights and returns
// { mesh, weights, summary }: a new mesh, the edited groups as Float32Array by name, and { changedVertices, maxChange, ... }.
// The input mesh is never changed. Same input gives the same bytes. Values are computed in double precision and stored as
// float32, as every vertex group is, so a normalised vertex sums to 1 within about 1e-6, not exactly.
//
// Vertices at exactly the same position (a seam) are one welded point: they are read and written together, so they stay equal.
// Selection is a list of vertex indices, a Uint8Array flag per vertex, or a face rule such as { "all": true }; leave it out for all.

const AUTO_NORMALIZE_KEYS = ['lockedGroups', 'maxInfluences', 'epsilon'];

function readAutoNormalize(tool, autoNormalize) {
  if (autoNormalize === undefined || autoNormalize === false) return null;
  if (autoNormalize === true) return {};
  requireOptions(`${tool} autoNormalize`, autoNormalize, AUTO_NORMALIZE_KEYS);
  return autoNormalize;
}

function afterEdit(tool, mesh, before, after, extra, selectionFlags, autoNormalize, lockedExtra = []) {
  const settings = readAutoNormalize(tool, autoNormalize);
  if (!settings) return finishEdit(tool, mesh, before, after, extra);
  const asMesh = finishEdit(tool, mesh, before, after, extra);
  const normalized = normalizeWeights(asMesh.mesh, {
    groups: vertexGroupNames(asMesh.mesh),
    lockedGroups: [...new Set([...(settings.lockedGroups ?? []), ...lockedExtra])],
    maxInfluences: settings.maxInfluences,
    epsilon: settings.epsilon,
    selection: selectionFlags,
  });
  const afterAll = new Map(Object.entries(normalized.weights));
  const beforeAll = groupColumns(mesh, vertexGroupNames(mesh));
  const result = finishEdit(tool, mesh, beforeAll, afterAll, { ...extra, normalize: normalized.summary.problems });
  return result;
}

/**
 * Smooths the named groups over mesh edges. Each iteration moves a selected point by strength / maxValence times the sum of
 * (neighbour - itself) over its edges: the combinatorial Laplacian (heat flow). Chosen over cotangent weights because it needs
 * no geometry, cannot go negative on obtuse triangles (every result stays between the lowest and highest neighbour value),
 * and moves value along each edge in equal and opposite amounts, so on a closed mesh with every vertex selected the total of
 * a group is kept. The cost is a slower step on high valence meshes. Unselected points are read as neighbours and never change.
 */
export function blurWeights(mesh, options = {}) {
  const tool = 'blurWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['group', 'groups', 'iterations', 'strength', 'selection', 'autoNormalize']);
  const names = readGroups(tool, mesh, options, { required: true });
  const iterations = readBoundedNumber(tool, 'iterations', options.iterations, { minimum: 1, maximum: MAX_ITERATIONS, integer: true, fallback: 1 });
  const strength = readBoundedNumber(tool, 'strength', options.strength, { minimum: 0, maximum: 1, fallback: 1 });
  const flags = readSelection(tool, mesh, options.selection);
  if (iterations * mesh.edgeCount * names.length > MAX_WORK) {
    throw toolError(tool, `${iterations} iterations over ${mesh.edgeCount} edges and ${names.length} groups is too much work. Lower iterations or blur fewer groups at once.`);
  }
  const welded = weldVertices(mesh);
  const rows = pointNeighbours(mesh, welded);
  const maxValence = Math.max(1, ...rows.map(row => row.length));
  const selected = selectedPoints(welded, flags);
  const before = groupColumns(mesh, names);
  const after = new Map();
  for (const name of names) {
    let current = pointValues(welded, before.get(name));
    for (let step = 0; step < iterations; step++) current = diffuse(rows, selected, current, strength / maxValence);
    const column = Float32Array.from(before.get(name));
    writeToMembers(welded, current, column);
    after.set(name, column);
  }
  return afterEdit(tool, mesh, before, after, { iterations }, flags, options.autoNormalize);
}

function pointValues(welded, column) {
  const values = new Float64Array(welded.pointCount);
  for (let point = 0; point < welded.pointCount; point++) values[point] = column[welded.members[welded.memberOffsets[point]]];
  return values;
}

function diffuse(rows, selected, current, step) {
  const next = Float64Array.from(current);
  for (let point = 0; point < rows.length; point++) {
    if (!selected[point]) continue;
    let flow = 0;
    for (const neighbour of rows[point]) flow += current[neighbour] - current[point];
    next[point] = current[point] + step * flow;
  }
  return next;
}

/** Gives every selected point, per group, the mean of the selected points' values (each welded point counted once). */
export function averageWeights(mesh, options = {}) {
  const tool = 'averageWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['group', 'groups', 'selection', 'autoNormalize']);
  const names = readGroups(tool, mesh, options, { required: true });
  const flags = readSelection(tool, mesh, options.selection);
  const welded = weldVertices(mesh);
  const selected = selectedPoints(welded, flags);
  const before = groupColumns(mesh, names);
  const after = new Map();
  for (const name of names) {
    const values = pointValues(welded, before.get(name));
    let total = 0;
    let count = 0;
    for (let point = 0; point < welded.pointCount; point++) {
      if (!selected[point]) continue;
      total += values[point];
      count++;
    }
    const mean = total / count;
    for (let point = 0; point < welded.pointCount; point++) if (selected[point]) values[point] = mean;
    const column = Float32Array.from(before.get(name));
    writeToMembers(welded, values, column);
    after.set(name, column);
  }
  return afterEdit(tool, mesh, before, after, {}, flags, options.autoNormalize);
}

const FALLOFFS = Object.freeze(['linear', 'smooth']);

function readPoint(tool, name, value) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
    throw toolError(tool, `${name} must be a point in object space as three finite numbers, such as [0, 1.2, 0]; got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * Lays a ramp on one group: a vertex takes fromValue at the `from` point and toValue at the `to` point, by its position
 * projected on that segment and clamped to it. falloff `linear` is a straight ramp, `smooth` an ease in and out (smoothstep).
 * The group is created when it does not exist yet. Vertices outside the selection keep their value.
 */
export function gradientWeights(mesh, options = {}) {
  const tool = 'gradientWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['group', 'from', 'to', 'fromValue', 'toValue', 'falloff', 'selection', 'autoNormalize']);
  if (typeof options.group !== 'string' || options.group === '') throw toolError(tool, 'group must be the name of the group to write, such as "spine".');
  const from = readPoint(tool, 'from', options.from);
  const to = readPoint(tool, 'to', options.to);
  const fromValue = readBoundedNumber(tool, 'fromValue', options.fromValue, { minimum: 0, maximum: 1, fallback: 1 });
  const toValue = readBoundedNumber(tool, 'toValue', options.toValue, { minimum: 0, maximum: 1, fallback: 0 });
  const falloff = options.falloff ?? 'linear';
  if (!FALLOFFS.includes(falloff)) throw toolError(tool, `falloff must be one of ${FALLOFFS.join(', ')}; got ${JSON.stringify(falloff)}.`);
  const axis = to.map((value, index) => value - from[index]);
  const lengthSquared = axis.reduce((total, value) => total + value * value, 0);
  if (!(lengthSquared > 1e-18)) throw toolError(tool, 'from and to are the same point. Pass two different points.');
  const flags = readSelection(tool, mesh, options.selection);
  const known = vertexGroupNames(mesh).includes(options.group);
  const original = known ? groupColumns(mesh, [options.group]).get(options.group) : new Float32Array(mesh.vertexCount);
  const column = Float32Array.from(original);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!flags[vertex]) continue;
    let along = 0;
    for (let component = 0; component < 3; component++) along += (mesh.positions[vertex * 3 + component] - from[component]) * axis[component];
    const unit = Math.min(1, Math.max(0, along / lengthSquared));
    const eased = falloff === 'smooth' ? unit * unit * (3 - 2 * unit) : unit;
    column[vertex] = fromValue + (toValue - fromValue) * eased;
  }
  const before = new Map([[options.group, original]]);
  return afterEdit(tool, mesh, before, new Map([[options.group, column]]), {}, flags, options.autoNormalize, [options.group]);
}

const NORMALIZE_KEYS = ['groups', 'lockedGroups', 'maxInfluences', 'epsilon', 'selection'];

function readLocked(tool, mesh, names, lockedGroups) {
  const locked = lockedGroups ?? [];
  if (!Array.isArray(locked) || locked.some(name => typeof name !== 'string')) {
    throw toolError(tool, `lockedGroups must be a list of group names such as ["root"]; got ${JSON.stringify(locked)}.`);
  }
  const known = vertexGroupNames(mesh);
  const missing = locked.filter(name => !known.includes(name));
  if (missing.length) throw toolError(tool, `unknown locked group ${missing.join(', ')}. Known groups: ${known.join(', ') || 'none'}.`);
  return [...new Set(locked)].filter(name => names.includes(name));
}

/**
 * Makes the weights of each selected vertex sum to 1. Steps per welded point: values under epsilon (default 1e-6) become 0;
 * with maxInfluences N only the N largest stay (locked groups always stay and use up slots; ties keep the earlier group in
 * groups order); the unlocked groups are scaled so locked plus unlocked sum to 1. Locked groups keep their value.
 * A vertex is left unchanged and reported, not invented, when: every weight is 0 (problems.zero), the locked groups already
 * sum past 1 (problems.lockedOverflow), or the locked groups sum below 1 and no unlocked weight exists to fill the rest
 * (problems.lockedShort). Each report is { count, vertices } with the first 16 vertex indices.
 */
export function normalizeWeights(mesh, options = {}) {
  const tool = 'normalizeWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, NORMALIZE_KEYS);
  const names = readGroups(tool, mesh, { groups: options.groups }, { required: false, fallbackAll: true });
  if (names.length === 0) throw toolError(tool, 'the mesh has no vertex groups to normalise. Paint or compute some weights first.');
  const locked = readLocked(tool, mesh, names, options.lockedGroups);
  const maxInfluences = options.maxInfluences === undefined
    ? names.length
    : readBoundedNumber(tool, 'maxInfluences', options.maxInfluences, { minimum: 1, maximum: MAX_VERTEX_GROUPS, integer: true });
  const epsilon = readBoundedNumber(tool, 'epsilon', options.epsilon, { minimum: 0, maximum: 0.5, fallback: DEFAULT_EPSILON });
  const flags = readSelection(tool, mesh, options.selection);
  const welded = weldVertices(mesh);
  const selected = selectedPoints(welded, flags);
  const before = groupColumns(mesh, names);
  const columns = names.map(name => pointValues(welded, before.get(name)));
  const lockedFlags = names.map(name => locked.includes(name));
  const problems = { zero: [], lockedOverflow: [], lockedShort: [] };
  for (let point = 0; point < welded.pointCount; point++) {
    if (!selected[point]) continue;
    const verdict = normalizePoint(columns, lockedFlags, point, maxInfluences, epsilon);
    if (verdict) problems[verdict].push(welded.members[welded.memberOffsets[point]]);
  }
  const after = new Map();
  names.forEach((name, index) => {
    const column = Float32Array.from(before.get(name));
    writeToMembers(welded, columns[index], column);
    after.set(name, column);
  });
  const reports = Object.fromEntries(Object.entries(problems).map(([key, vertices]) => [key, boundedList(vertices.sort((a, b) => a - b))]));
  const result = finishEdit(tool, mesh, before, after, { problems: reports });
  return result;
}

/** Edits one point's values in place. Returns the problem name when the point is left as it was, else null. */
function normalizePoint(columns, lockedFlags, point, maxInfluences, epsilon) {
  const count = columns.length;
  const values = columns.map(column => column[point]);
  let lockedSum = 0;
  let lockedActive = 0;
  for (let index = 0; index < count; index++) {
    if (!lockedFlags[index]) continue;
    lockedSum += values[index];
    if (values[index] > 0) lockedActive++;
  }
  if (lockedSum > 1 + 1e-9) return 'lockedOverflow';
  const unlocked = [];
  for (let index = 0; index < count; index++) {
    if (!lockedFlags[index] && values[index] > epsilon) unlocked.push(index);
  }
  if (lockedSum === 0 && unlocked.length === 0) return 'zero';
  if (unlocked.length === 0) return lockedSum < 1 - 1e-9 ? 'lockedShort' : null;
  unlocked.sort((left, right) => values[right] - values[left] || left - right);
  const room = Math.max(0, maxInfluences - lockedActive);
  const kept = unlocked.slice(0, room);
  const keptSum = kept.reduce((total, index) => total + values[index], 0);
  if (kept.length === 0) return lockedSum < 1 - 1e-9 ? 'lockedShort' : zeroUnlocked(columns, lockedFlags, point);
  const scale = (1 - lockedSum) / keptSum;
  for (let index = 0; index < count; index++) {
    if (lockedFlags[index]) continue;
    columns[index][point] = kept.includes(index) ? values[index] * scale : 0;
  }
  return null;
}

function zeroUnlocked(columns, lockedFlags, point) {
  columns.forEach((column, index) => { if (!lockedFlags[index]) column[point] = 0; });
  return null;
}
