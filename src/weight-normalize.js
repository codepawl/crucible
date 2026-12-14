import { vertexGroupNames } from './mesh-data.js';
import { MAX_VERTEX_GROUPS } from './mesh-attribute-edits.js';
import {
  DEFAULT_EPSILON, boundedList, describeValue, finishEdit, groupColumns, pointValues, readBoundedNumber,
  readSelection, readSkinGroups, requireMesh, requireOptions, selectedPoints, toolError, weldVertices, writeToMembers,
} from './weight-shared.js';

// normalizeWeights and the autoNormalize step of the other tools. Only the skin groups the caller names (groups, or bones)
// are ever read into a sum or written; a mask or density group on the same mesh is left byte for byte as it was.

const NORMALIZE_KEYS = ['groups', 'bones', 'lockedGroups', 'maxInfluences', 'epsilon', 'selection'];
const AUTO_NORMALIZE_KEYS = ['groups', 'bones', 'lockedGroups', 'maxInfluences', 'epsilon'];

export function readLocked(tool, mesh, names, lockedGroups) {
  const locked = lockedGroups ?? [];
  if (!Array.isArray(locked) || locked.some(name => typeof name !== 'string')) {
    throw toolError(tool, `lockedGroups must be a list of group names such as ["root"]; got ${describeValue(locked)}.`);
  }
  const known = vertexGroupNames(mesh);
  const missing = locked.filter(name => !known.includes(name));
  if (missing.length) throw toolError(tool, `unknown locked group ${missing.join(', ')}. Known groups: ${known.join(', ') || 'none'}.`);
  return [...new Set(locked)].filter(name => names.includes(name));
}

function checkLockedRange(tool, welded, selected, names, lockedFlags, columns) {
  names.forEach((name, index) => {
    if (!lockedFlags[index]) return;
    for (let point = 0; point < welded.pointCount; point++) {
      const value = columns[index][point];
      if (!selected[point] || (value >= 0 && value <= 1)) continue;
      const vertex = welded.members[welded.memberOffsets[point]];
      throw toolError(tool, `locked group ${name} holds weight ${describeValue(value)} at vertex ${vertex}; a locked weight must be 0 to 1. Fix that weight before normalising, or unlock the group.`);
    }
  });
}

/**
 * Makes the weights of each selected vertex sum to 1. `groups` names the skin groups, or `bones` the bone names whose groups
 * are the skin groups; with neither it refuses, because guessing from every group would rescale masks. Steps per welded point:
 * values under epsilon (default 1e-6) become 0; with maxInfluences N only the N largest stay (locked groups always stay and use
 * up slots; ties keep the earlier group in groups order); the unlocked groups are scaled so locked plus unlocked sum to 1.
 * Locked groups keep their value and must hold 0 to 1 on selected vertices, else the call throws naming the group and vertex.
 * A vertex is left unchanged and reported, not invented, when: every weight is 0 (problems.zero), the locked groups already
 * sum past 1 (problems.lockedOverflow), or the locked groups sum below 1 and no unlocked weight exists to fill the rest
 * (problems.lockedShort). Each report is { count, vertices } with the first 16 vertex indices.
 */
export function normalizeWeights(mesh, options = {}) {
  const tool = 'normalizeWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, NORMALIZE_KEYS);
  const names = readSkinGroups(tool, mesh, options);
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
  checkLockedRange(tool, welded, selected, names, lockedFlags, columns);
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
  return finishEdit(tool, mesh, before, after, { problems: reports });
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
  const kept = unlocked.slice(0, Math.max(0, maxInfluences - lockedActive));
  const keptSum = kept.reduce((total, index) => total + values[index], 0);
  if (kept.length === 0) {
    if (lockedSum < 1 - 1e-9) return 'lockedShort';
    columns.forEach((column, index) => { if (!lockedFlags[index]) column[point] = 0; });
    return null;
  }
  const scale = (1 - lockedSum) / keptSum;
  for (let index = 0; index < count; index++) {
    if (lockedFlags[index]) continue;
    columns[index][point] = kept.includes(index) ? values[index] * scale : 0;
  }
  return null;
}

/** autoNormalize: false or nothing is off; true is refused (it would have to guess the skin groups); an object names them. */
function readAutoNormalize(tool, autoNormalize) {
  if (autoNormalize === undefined || autoNormalize === false) return null;
  if (autoNormalize === true) {
    throw toolError(tool, 'autoNormalize: true cannot tell skin groups from masks. Pass autoNormalize: { groups: [...] } with the skin group names, or { bones: [...] } with the bone names.');
  }
  requireOptions(`${tool} autoNormalize`, autoNormalize, AUTO_NORMALIZE_KEYS);
  return autoNormalize;
}

/** Checks autoNormalize before the edit runs, so a refusal never costs a computed result. */
export function prepareAutoNormalize(tool, mesh, autoNormalize, editedGroups) {
  const settings = readAutoNormalize(tool, autoNormalize);
  if (!settings) return null;
  const skinGroups = readSkinGroups(tool, mesh, settings, 'autoNormalize: ');
  const outside = editedGroups.filter(name => !skinGroups.includes(name));
  if (outside.length) {
    throw toolError(tool, `autoNormalize groups must include every group the edit changes; ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} missing. Add ${outside.length === 1 ? 'it' : 'them'} to groups or bones, or leave autoNormalize out.`);
  }
  return { ...settings, groups: skinGroups, bones: undefined };
}

/**
 * Finishes an edit: with autoNormalize settings it runs normalizeWeights on the changed skin groups over `flags` and merges
 * the result. `lockedExtra` names groups the edit set on purpose (the gradient group), so the others make room for them.
 */
export function finishWithNormalize(tool, mesh, before, after, extra, flags, settings, lockedExtra = []) {
  if (!settings || flags === null) return finishEdit(tool, mesh, before, after, extra);
  const edited = finishEdit(tool, mesh, before, after, extra);
  const normalized = normalizeWeights(edited.mesh, {
    groups: settings.groups,
    lockedGroups: [...new Set([...(settings.lockedGroups ?? []), ...lockedExtra])],
    maxInfluences: settings.maxInfluences,
    epsilon: settings.epsilon,
    selection: flags,
  });
  const merged = new Map([...after, ...Object.entries(normalized.weights)]);
  const known = new Set(vertexGroupNames(mesh));
  const original = groupColumns(mesh, [...merged.keys()].filter(name => known.has(name)));
  return finishEdit(tool, mesh, original, merged, { ...extra, normalize: normalized.summary.problems });
}

/**
 * The lock of an edit tool (`lockedGroups`): the names an edit may write, without the locked ones, and the locked ones that
 * exist on the mesh. A locked group keeps every value; with autoNormalize the other groups scale around it.
 */
export function withoutLocked(tool, mesh, lockedGroups, names) {
  const locked = readLocked(tool, mesh, vertexGroupNames(mesh), lockedGroups);
  const editable = names.filter(name => !locked.includes(name));
  if (names.length > 0 && editable.length === 0) {
    throw toolError(tool, `every group named is in lockedGroups (${locked.join(', ')}), so nothing could change. Name a group that is not locked, or unlock one.`);
  }
  return { names: editable, locked };
}
