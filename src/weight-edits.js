import { vertexGroupNames, vertexGroupWeights } from './mesh-data.js';
import {
  MAX_WORK, describeValue, groupColumns, pointValues, readBoundedNumber, readGroups, readSelection, requireMesh,
  requireOptions, selectedPoints, toolError, weldVertices, writeToMembers,
} from './weight-shared.js';
import { finishWithNormalize, normalizeWeights, prepareAutoNormalize, withoutLocked } from './weight-normalize.js';

// Group clean-up and brush tools for skin weights (#3752): cleanWeights, limitWeights, transferWeights, sampleWeights and
// smearWeights. They follow blurWeights: a mesh in, { mesh, weights, summary } out, the input never changed, same input
// gives the same bytes, vertices at one position are one welded point and stay equal. sampleWeights only reads.

export const MAX_INFLUENCES = 8;
export const MAX_SMEAR_POINTS = 20_000;
export const MAX_STROKE_POINTS = 64;
export const MAX_SMEAR_STEPS = 256;
export const MAX_TRANSFER_VERTICES = 200_000;

function pointPositions(mesh, welded) {
  const positions = new Float64Array(welded.pointCount * 3);
  for (let point = 0; point < welded.pointCount; point++) {
    const vertex = welded.members[welded.memberOffsets[point]];
    for (let component = 0; component < 3; component++) positions[point * 3 + component] = mesh.positions[vertex * 3 + component];
  }
  return positions;
}

function readVector(tool, name, value) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
    throw toolError(tool, `${name} must be a point in object space as three finite numbers, such as [0, 1.2, 0]; got ${describeValue(value)}.`);
  }
  return value;
}

/**
 * Sets every weight under `threshold` (default 0.01, 0 to 1; a weight equal to it stays) to 0 on the selected vertices.
 * Pass group or groups, or allGroups: true for every group of the mesh (masks included, so name the groups when the mesh has any).
 * summary.emptied counts the selected vertices whose weights in these groups all became 0 by this call.
 */
export function cleanWeights(mesh, options = {}) {
  const tool = 'cleanWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['group', 'groups', 'allGroups', 'threshold', 'selection', 'lockedGroups', 'autoNormalize']);
  if (options.allGroups !== undefined && typeof options.allGroups !== 'boolean') throw toolError(tool, `allGroups must be true or false; got ${describeValue(options.allGroups)}.`);
  if (options.allGroups && (options.group !== undefined || options.groups !== undefined)) throw toolError(tool, 'pass allGroups: true or group/groups, not both.');
  const requested = options.allGroups
    ? readGroups(tool, mesh, {}, { required: true, fallbackAll: true })
    : readGroups(tool, mesh, options, { required: true });
  if (requested.length === 0) throw toolError(tool, 'the mesh has no vertex groups to clean.');
  const lock = withoutLocked(tool, mesh, options.lockedGroups, requested);
  const names = lock.names;
  const threshold = readBoundedNumber(tool, 'threshold', options.threshold, { minimum: 0, maximum: 1, fallback: 0.01 });
  const flags = readSelection(tool, mesh, options.selection);
  const auto = prepareAutoNormalize(tool, mesh, options.autoNormalize, names);
  const before = groupColumns(mesh, names);
  const after = new Map();
  for (const name of names) {
    const column = Float32Array.from(before.get(name));
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      if (flags[vertex] && column[vertex] < threshold) column[vertex] = 0;
    }
    after.set(name, column);
  }
  const emptied = countEmptied(names, before, after, flags);
  return finishWithNormalize(tool, mesh, before, after, { threshold, emptied }, flags, auto, lock.locked);
}

/** Selected vertices that held weight in the cleaned groups before and hold none after. */
function countEmptied(names, before, after, flags) {
  let emptied = 0;
  for (let vertex = 0; vertex < flags.length; vertex++) {
    if (!flags[vertex]) continue;
    const held = names.some(name => before.get(name)[vertex] > 0);
    const kept = names.some(name => after.get(name)[vertex] > 0);
    if (held && !kept) emptied++;
  }
  return emptied;
}

/**
 * Keeps the `maxInfluences` (1 to 8, required) largest skin weights on each selected vertex, drops the rest and scales the
 * kept ones to sum 1. Name the skin groups with groups, or bones. It is normalizeWeights with the limit made mandatory, so
 * ties, epsilon, lockedGroups and the problems report work as there.
 */
export function limitWeights(mesh, options = {}) {
  const tool = 'limitWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['groups', 'bones', 'lockedGroups', 'maxInfluences', 'epsilon', 'selection']);
  readBoundedNumber(tool, 'maxInfluences', options.maxInfluences, { minimum: 1, maximum: MAX_INFLUENCES, integer: true });
  return normalizeWeights(mesh, options);
}

/**
 * Copies groups from another mesh by nearest vertex: each selected vertex of `mesh` takes the value of the closest vertex of
 * `source` (the lowest index on a tie). A group the mesh lacks is created. With maxDistance, vertices farther than that from
 * every source vertex keep their value and are counted in summary.skipped. Needs source vertices times mesh vertices of at
 * most 50,000,000 and each mesh under 200,000 vertices.
 */
export function transferWeights(mesh, options = {}) {
  const tool = 'transferWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['source', 'group', 'groups', 'maxDistance', 'selection', 'lockedGroups', 'autoNormalize']);
  requireMesh(tool, options.source ?? null);
  const source = options.source;
  const lock = withoutLocked(tool, mesh, options.lockedGroups, readGroups(tool, source, options, { required: true }));
  const names = lock.names;
  const maxDistance = options.maxDistance === undefined
    ? Infinity
    : readBoundedNumber(tool, 'maxDistance', options.maxDistance, { minimum: 0, maximum: 1e9 });
  if (mesh.vertexCount > MAX_TRANSFER_VERTICES || source.vertexCount > MAX_TRANSFER_VERTICES || mesh.vertexCount * source.vertexCount > MAX_WORK) {
    throw toolError(tool, `the mesh has ${mesh.vertexCount} vertices and the source ${source.vertexCount}; the cap is ${MAX_TRANSFER_VERTICES} each and ${MAX_WORK} for the two multiplied. Transfer to a lighter mesh or in selected parts.`);
  }
  const flags = readSelection(tool, mesh, options.selection);
  const auto = prepareAutoNormalize(tool, mesh, options.autoNormalize, names);
  const known = new Set(vertexGroupNames(mesh));
  const before = groupColumns(mesh, names.filter(name => known.has(name)));
  const after = new Map(names.map(name => [name, Float32Array.from(before.get(name) ?? new Float32Array(mesh.vertexCount))]));
  let skipped = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!flags[vertex]) continue;
    const nearest = nearestVertex(source, mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
    if (nearest.distance > maxDistance) {
      skipped++;
      continue;
    }
    for (const name of names) after.get(name)[vertex] = vertexGroupWeights(source, name)[nearest.vertex];
  }
  return finishWithNormalize(tool, mesh, before, after, { skipped }, flags, auto, lock.locked);
}

function nearestVertex(mesh, x, y, z) {
  let best = -1;
  let bestSquared = Infinity;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const dx = mesh.positions[vertex * 3] - x;
    const dy = mesh.positions[vertex * 3 + 1] - y;
    const dz = mesh.positions[vertex * 3 + 2] - z;
    const squared = dx * dx + dy * dy + dz * dz;
    if (squared < bestSquared) {
      bestSquared = squared;
      best = vertex;
    }
  }
  return { vertex: best, distance: Math.sqrt(bestSquared) };
}

/**
 * Reads the weights under a spot so a brush can pick them up: pass `vertex` (an index) or `point` (object space, the nearest
 * vertex answers). groups defaults to every group. Returns { vertex, distance, weights } with the value of each group;
 * distance is 0 for a vertex. The mesh is not changed.
 */
export function sampleWeights(mesh, options = {}) {
  const tool = 'sampleWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['vertex', 'point', 'group', 'groups']);
  if ((options.vertex === undefined) === (options.point === undefined)) throw toolError(tool, 'pass vertex (an index) or point ([x, y, z]), one of the two.');
  const names = readGroups(tool, mesh, options, { required: false, fallbackAll: true });
  let vertex = options.vertex;
  let distance = 0;
  if (options.point !== undefined) {
    const point = readVector(tool, 'point', options.point);
    if (mesh.vertexCount === 0) throw toolError(tool, 'the mesh has no vertices to sample.');
    ({ vertex, distance } = nearestVertex(mesh, point[0], point[1], point[2]));
  } else if (!Number.isInteger(vertex) || vertex < 0 || vertex >= mesh.vertexCount) {
    throw toolError(tool, `vertex must be a whole number from 0 to ${mesh.vertexCount - 1}; got ${describeValue(vertex)}.`);
  }
  const weights = Object.fromEntries(names.map(name => [name, vertexGroupWeights(mesh, name)[vertex]]));
  return { vertex, distance, weights };
}

function readStroke(tool, stroke) {
  if (!Array.isArray(stroke) || stroke.length < 2 || stroke.length > MAX_STROKE_POINTS) {
    throw toolError(tool, `stroke must be a list of 2 to ${MAX_STROKE_POINTS} points such as [[0, 0, 0], [1, 0, 0]]; got ${Array.isArray(stroke) ? `${stroke.length} points` : describeValue(stroke)}.`);
  }
  return stroke.map((point, index) => readVector(tool, `stroke[${index}]`, point));
}

/** Brush steps along the stroke, one every quarter radius: { center, direction } with a unit direction of travel. */
function strokeSteps(tool, stroke, radius) {
  const steps = [];
  const spacing = radius / 4;
  for (let segment = 0; segment + 1 < stroke.length; segment++) {
    const from = stroke[segment];
    const delta = stroke[segment + 1].map((value, index) => value - from[index]);
    const length = Math.hypot(...delta);
    if (length === 0) continue;
    const count = Math.ceil(length / spacing);
    for (let step = 1; step <= count; step++) {
      const travelled = Math.min(length, step * spacing);
      steps.push({
        center: from.map((value, index) => value + (delta[index] / length) * travelled),
        direction: delta.map(value => value / length),
        stride: spacing,
      });
    }
  }
  if (steps.length === 0) throw toolError(tool, 'the stroke has no length. Pass points that are not all the same.');
  if (steps.length > MAX_SMEAR_STEPS) {
    throw toolError(tool, `the stroke needs ${steps.length} brush steps; at most ${MAX_SMEAR_STEPS}. Raise radius or shorten the stroke.`);
  }
  return steps;
}

/**
 * Drags weight along a stroke. The brush walks the stroke in quarter-radius steps; at each step every selected point within
 * `radius` of the brush takes, by strength times a linear falloff (1 at the centre, 0 at the radius), the value that lay just
 * behind it along the stroke. That value is read from points at or behind the point (never ahead of it), so weight moves with
 * the stroke and never against it. strength is 0 to 1 (default 1). Needs under 20,000 welded points.
 */
export function smearWeights(mesh, options = {}) {
  const tool = 'smearWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['group', 'groups', 'stroke', 'radius', 'strength', 'selection', 'lockedGroups', 'autoNormalize']);
  const lock = withoutLocked(tool, mesh, options.lockedGroups, readGroups(tool, mesh, options, { required: true }));
  const names = lock.names;
  const stroke = readStroke(tool, options.stroke);
  if (!Number.isFinite(options.radius) || options.radius <= 0) throw toolError(tool, `radius must be a number above 0 in object units; got ${describeValue(options.radius)}.`);
  const radius = options.radius;
  const strength = readBoundedNumber(tool, 'strength', options.strength, { minimum: 0, maximum: 1, fallback: 1 });
  const flags = readSelection(tool, mesh, options.selection);
  const auto = prepareAutoNormalize(tool, mesh, options.autoNormalize, names);
  const welded = weldVertices(mesh);
  if (welded.pointCount > MAX_SMEAR_POINTS) {
    throw toolError(tool, `the mesh has ${welded.pointCount} welded points; smear takes at most ${MAX_SMEAR_POINTS}. Smear a lighter mesh or a selected part.`);
  }
  const steps = strokeSteps(tool, stroke, radius);
  const selected = selectedPoints(welded, flags);
  const positions = pointPositions(mesh, welded);
  const before = groupColumns(mesh, names);
  const after = new Map();
  const budget = { left: MAX_WORK };
  for (const name of names) {
    const values = pointValues(welded, before.get(name));
    for (const step of steps) smearStep(tool, positions, selected, values, step, radius, strength, budget);
    const column = Float32Array.from(before.get(name));
    writeToMembers(welded, values, column);
    after.set(name, column);
  }
  return finishWithNormalize(tool, mesh, before, after, { steps: steps.length }, flags, auto, lock.locked);
}

function smearStep(tool, positions, selected, values, step, radius, strength, budget) {
  const count = values.length;
  const snapshot = Float64Array.from(values);
  const gather = Math.max(2 * step.stride, radius / 2);
  const [cx, cy, cz] = step.center;
  const [ux, uy, uz] = step.direction;
  for (let point = 0; point < count; point++) {
    if (!selected[point]) continue;
    const x = positions[point * 3];
    const y = positions[point * 3 + 1];
    const z = positions[point * 3 + 2];
    const distance = Math.hypot(x - cx, y - cy, z - cz);
    if (distance >= radius) continue;
    budget.left -= count;
    if (budget.left < 0) throw toolError(tool, 'this stroke is too much work. Lower radius, shorten the stroke or smear a lighter mesh.');
    const behind = behindValue(positions, snapshot, point, [x - ux * step.stride, y - uy * step.stride, z - uz * step.stride], step.direction, gather);
    values[point] += strength * (1 - distance / radius) * (behind - snapshot[point]);
  }
}

/** Inverse-distance mean of the values within `gather` of `spot`, from points not ahead of `origin` along `direction`. */
function behindValue(positions, snapshot, origin, spot, direction, gather) {
  const ox = positions[origin * 3];
  const oy = positions[origin * 3 + 1];
  const oz = positions[origin * 3 + 2];
  let total = 0;
  let weightSum = 0;
  for (let other = 0; other < snapshot.length; other++) {
    const x = positions[other * 3];
    const y = positions[other * 3 + 1];
    const z = positions[other * 3 + 2];
    const ahead = (x - ox) * direction[0] + (y - oy) * direction[1] + (z - oz) * direction[2];
    if (ahead > 1e-9) continue;
    const distance = Math.hypot(x - spot[0], y - spot[1], z - spot[2]);
    if (distance > gather) continue;
    const weight = 1 / (distance * distance + 1e-12);
    total += weight * snapshot[other];
    weightSum += weight;
  }
  return total / weightSum;
}
