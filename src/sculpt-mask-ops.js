import { weldByPosition } from './mesh-relax.js';

// Mask operations and face hiding as entries of a sculpt edit's `strokes` list, next to the whole-mesh filters:
//   { filter: 'grow_mask' | 'shrink_mask' | 'sharpen_mask', iterations, strength }  (strength only for sharpen_mask)
//   { filter: 'hide', faceSets: [ids], maskAbove: 0..1 }  and  { filter: 'show_all' }
// Hiding lasts for the edit, like Studio's hide: a face is hidden when its face set is listed or one of its corners has a
// mask at or above `maskAbove` (Studio uses 0.5), and the strokes after it move only the vertices of faces still visible.
// The mesh keeps no hidden attribute. `sculpt-filters.js` registers these with the filter hooks, so they load on demand.

export const MASK_OP_NAMES = Object.freeze(['grow_mask', 'shrink_mask', 'sharpen_mask']);
export const VISIBILITY_NAMES = Object.freeze(['hide', 'show_all']);
export const MAX_MASK_ITERATIONS = 32;
const DEFAULT_SHARPEN_STRENGTH = 0.5;
const MAX_HIDE_FACE_SETS = 64;
const ENTRY_KEYS = Object.freeze({
  grow_mask: ['filter', 'iterations'],
  shrink_mask: ['filter', 'iterations'],
  sharpen_mask: ['filter', 'iterations', 'strength'],
  hide: ['filter', 'faceSets', 'maskAbove'],
  show_all: ['filter'],
});

export function isMaskEntryName(name) {
  return MASK_OP_NAMES.includes(name) || VISIBILITY_NAMES.includes(name);
}

/** The entry with defaults filled in, or an error from `report(field, value, expected)` that says what to pass. */
export function normalizeMaskEntry(entry, report) {
  const allowed = ENTRY_KEYS[entry.filter];
  for (const key of Object.keys(entry)) {
    if (!allowed.includes(key)) throw report(key, entry[key], `one of ${allowed.join(', ')} for ${entry.filter}; remove "${key.slice(0, 32)}"`);
  }
  if (entry.filter === 'show_all') return { filter: 'show_all' };
  if (entry.filter === 'hide') return normalizeHide(entry, report);
  const iterations = entry.iterations === undefined ? 1 : entry.iterations;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_MASK_ITERATIONS) {
    throw report('iterations', iterations, `a whole number from 1 to ${MAX_MASK_ITERATIONS}, such as 3`);
  }
  if (entry.filter !== 'sharpen_mask') return { filter: entry.filter, iterations };
  const strength = entry.strength === undefined ? DEFAULT_SHARPEN_STRENGTH : entry.strength;
  if (typeof strength !== 'number' || !Number.isFinite(strength) || strength <= 0 || strength > 1) {
    throw report('strength', strength, 'a number above 0 and at most 1 for sharpen_mask, such as 0.5 (1 makes the mask all 0 or 1)');
  }
  return { filter: 'sharpen_mask', iterations, strength };
}

function normalizeHide(entry, report) {
  const hide = { filter: 'hide' };
  if (entry.faceSets !== undefined) {
    const ids = entry.faceSets;
    const valid = Array.isArray(ids) && ids.length >= 1 && ids.length <= MAX_HIDE_FACE_SETS && ids.every(id => Number.isInteger(id) && id >= 0);
    if (!valid) throw report('faceSets', ids, `a list of 1 to ${MAX_HIDE_FACE_SETS} face set ids (whole numbers from 0, 0 means faces in no set), such as [2]`);
    hide.faceSets = [...new Set(ids)].sort((first, second) => first - second);
  }
  if (entry.maskAbove !== undefined) {
    const threshold = entry.maskAbove;
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
      throw report('maskAbove', threshold, 'a number above 0 and at most 1, such as 0.5');
    }
    hide.maskAbove = threshold;
  }
  if (hide.faceSets === undefined && hide.maskAbove === undefined) {
    throw report('faceSets', undefined, 'faceSets (a list of ids such as [2]) or maskAbove (a number such as 0.5) on a hide entry');
  }
  return hide;
}

/** Neighbour lists over the vertices at distinct positions, so the two sides of a UV seam share one value. */
function weldedNeighbours(mesh) {
  const { mesh: welded, groupOfVertex } = weldByPosition(mesh);
  const neighbours = Array.from({ length: welded.vertexCount }, () => []);
  for (let edge = 0; edge < welded.edgeCount; edge++) {
    const first = welded.edgeVertices[edge * 2];
    const second = welded.edgeVertices[edge * 2 + 1];
    neighbours[first].push(second);
    neighbours[second].push(first);
  }
  return { neighbours, groupOfVertex, groupCount: welded.vertexCount };
}

function sharpenValue(value, strength) {
  const target = value > 0.5 ? 1 : value < 0.5 ? 0 : 0.5;
  return value + strength * (target - value);
}

function maskStep(entry, values, neighbours) {
  const next = new Float64Array(values.length);
  for (let vertex = 0; vertex < values.length; vertex++) {
    let value = values[vertex];
    if (entry.filter === 'sharpen_mask') {
      next[vertex] = sharpenValue(value, entry.strength);
      continue;
    }
    for (const neighbour of neighbours[vertex]) {
      const other = values[neighbour];
      if (entry.filter === 'grow_mask' ? other > value : other < value) value = other;
    }
    next[vertex] = value;
  }
  return next;
}

/** Grow (max over edge neighbours), shrink (min) or sharpen the mask on the stroke groups; seam copies take their group's largest mask first. */
function runMaskOp(mesh, groups, entry) {
  const { neighbours, groupOfVertex, groupCount } = weldedNeighbours(mesh);
  let values = new Float64Array(groupCount);
  for (let vertex = 0; vertex < groups.length; vertex++) {
    values[groupOfVertex[vertex]] = Math.max(values[groupOfVertex[vertex]], groups[vertex].mask ?? 0);
  }
  for (let pass = 0; pass < (entry.iterations ?? 1); pass++) values = maskStep(entry, values, neighbours);
  for (let vertex = 0; vertex < groups.length; vertex++) groups[vertex].mask = values[groupOfVertex[vertex]];
}

const hiddenFacesByGroups = new WeakMap();

function hiddenFacesOfRun(groups, mesh) {
  if (!hiddenFacesByGroups.has(groups)) hiddenFacesByGroups.set(groups, new Uint8Array(mesh.faceCount));
  return hiddenFacesByGroups.get(groups);
}

function knownFaceSetIds(mesh) {
  const data = mesh.attributes.face?.face_set?.size === 1 ? mesh.attributes.face.face_set.data : null;
  return { data, ids: new Set(data ?? []) };
}

function hiddenFacesOf(mesh, groups, entry) {
  const { data, ids } = knownFaceSetIds(mesh);
  const listed = new Set(entry.faceSets ?? []);
  for (const id of listed) {
    if (id !== 0 && !ids.has(id)) {
      const existing = [...ids].filter(known => known !== 0).sort((first, second) => first - second);
      throw new RangeError(`hide faceSets names face set ${id}, which this mesh does not have. Pass one of [${existing.join(', ')}] or use maskAbove.`);
    }
  }
  const hidden = new Uint8Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    if (listed.size > 0 && listed.has(data ? data[face] : 0)) hidden[face] = 1;
    if (entry.maskAbove === undefined) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      if ((groups[mesh.cornerVertices[corner]].mask ?? 0) >= entry.maskAbove) hidden[face] = 1;
    }
  }
  return hidden;
}

// A hidden vertex keeps the position it has when the hide runs: its `point` reads as a fresh copy and ignores writes until show_all. The sculpt
// edit moves vertices by changing group.point in place or by writing it, so this holds them with no change to the stroke code.
function freezePoint(group) {
  const held = [...group.point];
  Object.defineProperty(group, 'point', { configurable: true, enumerable: true, get: () => [...held], set: () => {} });
}

/** True while a hide entry holds this vertex still. */
export function isFrozenGroup(group) {
  return typeof Object.getOwnPropertyDescriptor(group, 'point')?.get === 'function';
}

function unfreezePoint(group) {
  Object.defineProperty(group, 'point', { configurable: true, enumerable: true, writable: true, value: group.point });
}

/** Freeze the vertices that sit only on hidden faces; a vertex shared with a visible face, or on no face, stays free. */
function applyHiddenFaces(mesh, groups, hiddenFaces) {
  const onVisible = new Uint8Array(mesh.vertexCount);
  const onAnyFace = new Uint8Array(mesh.vertexCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner];
      onAnyFace[vertex] = 1;
      if (!hiddenFaces[face]) onVisible[vertex] = 1;
    }
  }
  groups.forEach((group, vertex) => {
    unfreezePoint(group);
    if (onAnyFace[vertex] && !onVisible[vertex]) freezePoint(group);
  });
}

function runVisibility(mesh, groups, entry) {
  const hiddenFaces = hiddenFacesOfRun(groups, mesh);
  if (entry.filter === 'show_all') {
    hiddenFaces.fill(0);
  } else {
    const newlyHidden = hiddenFacesOf(mesh, groups, entry);
    for (let face = 0; face < mesh.faceCount; face++) hiddenFaces[face] = hiddenFaces[face] | newlyHidden[face];
    if (hiddenFaces.every(Boolean)) {
      throw new RangeError('hide would hide every face of the mesh, so no stroke could reach it. Hide fewer face sets, raise maskAbove, or add a show_all entry first.');
    }
  }
  applyHiddenFaces(mesh, groups, hiddenFaces);
}

/** Run a mask or visibility entry on the stroke groups. */
export function runMaskEntry(mesh, groups, entry) {
  if (VISIBILITY_NAMES.includes(entry.filter)) runVisibility(mesh, groups, entry);
  else runMaskOp(mesh, groups, entry);
}
