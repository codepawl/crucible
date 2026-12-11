import { createMeshData, GROUP_PREFIX, vertexGroupNames, vertexGroupWeights } from './mesh-data.js';
import { selectedVertices } from './mesh-field-edits.js';
import { MAX_VERTEX_GROUPS } from './mesh-attribute-edits.js';

// Shared parts of the weight tools (weight-tools.js, weight-mirror.js): reading options, choosing vertices, welding vertices that
// share a position, and building the result. Skin weights live on a mesh as vertex groups, the point attributes
// "group:<name>" of one float in 0 to 1 per vertex, so every tool takes a mesh and returns a new one.

export const MAX_ITERATIONS = 100;
export const MAX_WORK = 50_000_000;
export const MAX_LISTED_VERTICES = 16;
export const DEFAULT_EPSILON = 1e-6;

export function toolError(tool, message) {
  return new TypeError(`${tool}: ${message}`);
}

/** A value as an error message shows it: NaN and Infinity by name (JSON would print null), strings and lists as JSON. */
export function describeValue(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  if (value === undefined) return 'nothing';
  return JSON.stringify(value);
}

/**
 * The groups a normalise may touch, and only those: an explicit `groups` list, or `bones` (the bone names; each group named
 * after a bone is a skin group). Nothing is guessed from the other groups of the mesh, which can hold masks and densities.
 */
export function readSkinGroups(tool, mesh, { groups, bones }, where = '') {
  if (groups === undefined && bones === undefined) {
    throw toolError(tool, `${where}pass groups (the names of the skin weight groups, such as ["hips", "spine"]) or bones (the bone names, whose groups are the skin groups). Other groups, such as masks, are never normalised.`);
  }
  if (groups !== undefined) return readGroups(tool, mesh, { groups }, { required: true });
  if (!Array.isArray(bones) || bones.some(name => typeof name !== 'string' || name === '')) {
    throw toolError(tool, `${where}bones must be a list of bone names such as ["hips", "spine"]; got ${describeValue(bones)}.`);
  }
  const known = new Set(vertexGroupNames(mesh));
  const names = [...new Set(bones)].filter(name => known.has(name));
  if (names.length === 0) throw toolError(tool, `${where}none of the bones ${describeValue(bones)} has a vertex group of its name. Known groups: ${[...known].join(', ') || 'none'}.`);
  return readGroups(tool, mesh, { groups: names }, { required: true });
}

export function pointValues(welded, column) {
  const values = new Float64Array(welded.pointCount);
  for (let point = 0; point < welded.pointCount; point++) values[point] = column[welded.members[welded.memberOffsets[point]]];
  return values;
}

export function requireMesh(tool, mesh) {
  if (!mesh || !(mesh.positions instanceof Float32Array) || !mesh.attributes?.point) {
    throw toolError(tool, 'pass a mesh made by createMeshData as the first argument.');
  }
}

export function requireOptions(tool, options, allowedKeys) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw toolError(tool, `pass an options object as the second argument, such as { groups: ["arm.L"] }.`);
  }
  const unknown = Object.keys(options).filter(key => !allowedKeys.includes(key));
  if (unknown.length) throw toolError(tool, `unknown option ${unknown.join(', ')}. Pass only ${allowedKeys.join(', ')}.`);
}

export function readBoundedNumber(tool, name, value, { minimum, maximum, integer = false, fallback }) {
  const given = value === undefined ? fallback : value;
  const valid = Number.isFinite(given) && given >= minimum && given <= maximum && (!integer || Number.isInteger(given));
  if (!valid) {
    throw toolError(tool, `${name} must be ${integer ? 'a whole number' : 'a number'} from ${minimum} to ${maximum}; got ${describeValue(value)}.`);
  }
  return given;
}

/** The group names an option names, in the order given, each checked against the mesh. `group` and `groups` are the same option. */
export function readGroups(tool, mesh, { group, groups }, { required, fallbackAll = false }) {
  if (group !== undefined && groups !== undefined) throw toolError(tool, 'pass group or groups, not both.');
  let names = groups ?? (group === undefined ? undefined : [group]);
  if (names === undefined) {
    if (!fallbackAll && required) throw toolError(tool, 'pass group (one name) or groups (a list of names); known groups: ' + (vertexGroupNames(mesh).join(', ') || 'none') + '.');
    names = vertexGroupNames(mesh);
  }
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || name === '')) {
    throw toolError(tool, `groups must be a list of group names such as ["arm.L", "arm.R"]; got ${describeValue(names)}.`);
  }
  if (new Set(names).size !== names.length) throw toolError(tool, `groups lists a name twice: ${JSON.stringify(names)}. List each group once.`);
  if (names.length > MAX_VERTEX_GROUPS) throw toolError(tool, `at most ${MAX_VERTEX_GROUPS} groups at a time; got ${names.length}.`);
  const known = vertexGroupNames(mesh);
  const missing = names.filter(name => !known.includes(name));
  if (missing.length) throw toolError(tool, `unknown vertex group ${missing.join(', ')}. Known groups: ${known.join(', ') || 'none'}.`);
  return names;
}

/** One flag per vertex. Accepts nothing (all), a list of vertex indices, a Uint8Array flag per vertex, or a face rule as a vertex_group edit takes. */
export function readSelection(tool, mesh, selection) {
  if (selection === undefined || selection === null) return selectedVertices(mesh);
  const flags = new Uint8Array(mesh.vertexCount);
  if (selection instanceof Uint8Array) {
    if (selection.length !== mesh.vertexCount) throw toolError(tool, `selection flags need one byte per vertex (${mesh.vertexCount}); got ${selection.length}.`);
    selection.forEach((flag, vertex) => { flags[vertex] = flag ? 1 : 0; });
  } else if (Array.isArray(selection)) {
    for (const vertex of selection) {
      if (!Number.isInteger(vertex) || vertex < 0 || vertex >= mesh.vertexCount) {
        throw toolError(tool, `selection lists vertex ${describeValue(vertex)}, but the mesh has vertices 0 to ${mesh.vertexCount - 1}. Pass whole numbers in that range.`);
      }
      flags[vertex] = 1;
    }
  } else if (typeof selection === 'object') {
    flags.set(selectedVertices(mesh, selection));
  } else {
    throw toolError(tool, 'selection is a list of vertex indices, a Uint8Array flag per vertex or a face rule such as { "all": true }.');
  }
  if (!flags.includes(1)) throw toolError(tool, 'the selection holds no vertices. Select at least one, or leave selection out to use every vertex.');
  return flags;
}

/**
 * Vertices that sit at exactly the same position are one welded point (a seam split by UVs or a hard edge). Every tool works on
 * welded points and writes the result to all members, so the two sides of a seam always stay equal.
 */
export function weldVertices(mesh) {
  const pointOf = new Uint32Array(mesh.vertexCount);
  const firstOf = new Map();
  const memberCounts = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const key = `${mesh.positions[vertex * 3]},${mesh.positions[vertex * 3 + 1]},${mesh.positions[vertex * 3 + 2]}`;
    let point = firstOf.get(key);
    if (point === undefined) {
      point = memberCounts.length;
      firstOf.set(key, point);
      memberCounts.push(0);
    }
    pointOf[vertex] = point;
    memberCounts[point]++;
  }
  const memberOffsets = new Uint32Array(memberCounts.length + 1);
  memberCounts.forEach((count, point) => { memberOffsets[point + 1] = memberOffsets[point] + count; });
  const fill = memberOffsets.slice(0, memberCounts.length);
  const members = new Uint32Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) members[fill[pointOf[vertex]]++] = vertex;
  return { pointOf, pointCount: memberCounts.length, memberOffsets, members };
}

/** A welded point counts as selected when any of its vertices is, so a seam is never half edited. */
export function selectedPoints(welded, flags) {
  const selected = new Uint8Array(welded.pointCount);
  for (let vertex = 0; vertex < flags.length; vertex++) if (flags[vertex]) selected[welded.pointOf[vertex]] = 1;
  return selected;
}

/** The first vertex of each welded point reads the value; writeToMembers copies it to the others. */
export function writeToMembers(welded, pointValues, target) {
  for (let point = 0; point < welded.pointCount; point++) {
    for (let at = welded.memberOffsets[point]; at < welded.memberOffsets[point + 1]; at++) target[welded.members[at]] = pointValues[point];
  }
}

/** Welded neighbours of each point over mesh edges, as sorted unique rows. A seam edge listed twice counts once. */
export function pointNeighbours(mesh, welded) {
  const keys = new Set();
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = welded.pointOf[mesh.edgeVertices[edge * 2]];
    const second = welded.pointOf[mesh.edgeVertices[edge * 2 + 1]];
    if (first === second) continue;
    keys.add(Math.min(first, second) * welded.pointCount + Math.max(first, second));
  }
  const rows = Array.from({ length: welded.pointCount }, () => []);
  for (const key of [...keys].sort((left, right) => left - right)) {
    const first = Math.floor(key / welded.pointCount);
    const second = key - first * welded.pointCount;
    rows[first].push(second);
    rows[second].push(first);
  }
  return rows;
}

export function groupColumns(mesh, names) {
  return new Map(names.map(name => [name, Float32Array.from(vertexGroupWeights(mesh, name))]));
}

export function boundedList(vertices) {
  return { count: vertices.length, vertices: vertices.slice(0, MAX_LISTED_VERTICES) };
}

/** A new mesh with these point attributes; the input mesh and its arrays are untouched. */
export function meshWithPoint(mesh, point) {
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: { ...mesh.attributes, point },
  });
}

/** A new mesh with the columns written as groups. */
export function meshWithColumns(mesh, columns) {
  const point = { ...mesh.attributes.point };
  for (const [name, data] of columns) point[GROUP_PREFIX + name] = { data, size: 1 };
  return meshWithPoint(mesh, point);
}

export function checkNewGroupRoom(tool, mesh, columns) {
  const known = new Set(vertexGroupNames(mesh));
  const added = [...columns.keys()].filter(name => !known.has(name));
  if (known.size + added.length > MAX_VERTEX_GROUPS) {
    throw toolError(tool, `this would make ${known.size + added.length} vertex groups; a mesh holds at most ${MAX_VERTEX_GROUPS}.`);
  }
}

/** Summary of what changed between the first column values and the edited ones: changed vertices and the largest change. */
export function changeSummary(mesh, before, after) {
  const changedFlags = new Uint8Array(mesh.vertexCount);
  let maxChange = 0;
  for (const [name, data] of after) {
    const original = before.get(name);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const change = Math.abs(data[vertex] - (original ? original[vertex] : 0));
      if (change > 0) changedFlags[vertex] = 1;
      if (change > maxChange) maxChange = change;
    }
  }
  return { changedVertices: changedFlags.reduce((total, flag) => total + flag, 0), maxChange };
}

export function finishEdit(tool, mesh, before, after, extra = {}) {
  checkNewGroupRoom(tool, mesh, after);
  const weights = Object.fromEntries(after);
  return { mesh: meshWithColumns(mesh, after), weights, summary: { ...changeSummary(mesh, before, after), ...extra } };
}
