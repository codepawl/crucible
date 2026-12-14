import { vertexGroupNames } from './mesh-data.js';
import {
  MAX_ITERATIONS, MAX_WORK, groupColumns, pointNeighbours, pointValues, readBoundedNumber, readGroups, readSelection,
  requireMesh, requireOptions, selectedPoints, describeValue, toolError, weldVertices, writeToMembers,
} from './weight-shared.js';
import { finishWithNormalize, prepareAutoNormalize, withoutLocked } from './weight-normalize.js';

export { mirrorWeights } from './weight-mirror.js';
export { normalizeWeights } from './weight-normalize.js';
export { deleteWeightGroups, renameWeightGroup } from './weight-groups.js';
export { cleanWeights, limitWeights, sampleWeights, smearWeights, transferWeights } from './weight-edits.js';

// Clean-up tools for skin weights (#3875). Each takes a mesh whose vertex groups are the weights and returns
// { mesh, weights, summary }: a new mesh, the edited groups as Float32Array by name, and { changedVertices, maxChange, ... }.
// The input mesh is never changed. Same input gives the same bytes. Values are computed in double precision and stored as
// float32, as every vertex group is, so a normalised vertex sums to 1 within about 1e-6, not exactly.
//
// Vertices at exactly the same position (a seam) are one welded point: they are read and written together, so they stay equal.
// Selection is a list of vertex indices, a Uint8Array flag per vertex, or a face rule such as { "all": true }; leave it out for all.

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
  requireOptions(tool, options, ['group', 'groups', 'iterations', 'strength', 'selection', 'lockedGroups', 'autoNormalize']);
  const lock = withoutLocked(tool, mesh, options.lockedGroups, readGroups(tool, mesh, options, { required: true }));
  const names = lock.names;
  const iterations = readBoundedNumber(tool, 'iterations', options.iterations, { minimum: 1, maximum: MAX_ITERATIONS, integer: true, fallback: 1 });
  const strength = readBoundedNumber(tool, 'strength', options.strength, { minimum: 0, maximum: 1, fallback: 1 });
  const flags = readSelection(tool, mesh, options.selection);
  const auto = prepareAutoNormalize(tool, mesh, options.autoNormalize, names);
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
  return finishWithNormalize(tool, mesh, before, after, { iterations }, flags, auto, lock.locked);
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
  requireOptions(tool, options, ['group', 'groups', 'selection', 'lockedGroups', 'autoNormalize']);
  const lock = withoutLocked(tool, mesh, options.lockedGroups, readGroups(tool, mesh, options, { required: true }));
  const names = lock.names;
  const flags = readSelection(tool, mesh, options.selection);
  const auto = prepareAutoNormalize(tool, mesh, options.autoNormalize, names);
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
  return finishWithNormalize(tool, mesh, before, after, {}, flags, auto, lock.locked);
}

const FALLOFFS = Object.freeze(['linear', 'smooth']);

function readPoint(tool, name, value) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
    throw toolError(tool, `${name} must be a point in object space as three finite numbers, such as [0, 1.2, 0]; got ${describeValue(value)}.`);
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
  requireOptions(tool, options, ['group', 'from', 'to', 'fromValue', 'toValue', 'falloff', 'selection', 'lockedGroups', 'autoNormalize']);
  if (typeof options.group !== 'string' || options.group === '') throw toolError(tool, 'group must be the name of the group to write, such as "spine".');
  const locked = withoutLocked(tool, mesh, options.lockedGroups, []).locked;
  if (locked.includes(options.group)) throw toolError(tool, `group ${options.group} is in lockedGroups, so the gradient could not write it. Unlock it or name another group.`);
  const from = readPoint(tool, 'from', options.from);
  const to = readPoint(tool, 'to', options.to);
  const fromValue = readBoundedNumber(tool, 'fromValue', options.fromValue, { minimum: 0, maximum: 1, fallback: 1 });
  const toValue = readBoundedNumber(tool, 'toValue', options.toValue, { minimum: 0, maximum: 1, fallback: 0 });
  const falloff = options.falloff ?? 'linear';
  if (!FALLOFFS.includes(falloff)) throw toolError(tool, `falloff must be one of ${FALLOFFS.join(', ')}; got ${describeValue(falloff)}.`);
  const axis = to.map((value, index) => value - from[index]);
  const lengthSquared = axis.reduce((total, value) => total + value * value, 0);
  if (!(lengthSquared > 1e-18)) throw toolError(tool, 'from and to are the same point. Pass two different points.');
  const flags = readSelection(tool, mesh, options.selection);
  const auto = prepareAutoNormalize(tool, mesh, options.autoNormalize, [options.group]);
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
  return finishWithNormalize(tool, mesh, before, new Map([[options.group, column]]), {}, flags, auto, [options.group, ...locked]);
}
