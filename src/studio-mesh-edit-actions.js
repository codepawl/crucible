// Pure planners and Studio Edit Mode actions for inset options, vertex groups (create, assign, remove, select,
// rename, delete, lock) and custom corner normal tools (set from faces, average, point at, smooth, copy/paste,
// weighted, reset). Every mutating action writes one atomic recipe edit-log entry (one undo/redo step).
import { vertexGroupNames, vertexGroupWeights } from './mesh-data.js';
import { GROUP_NAME_PATTERN } from './mesh-edit-field.js';
import { MAX_SELECTED_ELEMENTS } from './mesh-operations.js';
import { copyNormal, AVERAGE_NORMAL_WEIGHTS, MAX_NORMAL_SMOOTH_ITERATIONS } from './mesh-custom-normals.js';
import { DEFAULT_NORMAL_ANGLE, MAXIMUM_NORMAL_WEIGHT, WEIGHTED_NORMAL_MODES } from './mesh-normal-modifiers.js';
import { faceToolEdit, normalizeInsetOptions, roundAmount } from './studio-mesh-tool.js';
import { facesInsideVertexSet, verticesOfSelection } from './studio-mesh-tools.js';

const CUSTOM_NORMAL_ACTIONS = Object.freeze([
  'set_from_faces',
  'average',
  'point_at',
  'smooth',
  'paste',
  'reset',
  'flip',
  'weighted',
]);

function roundVector3(vector) {
  return [roundAmount(vector[0]), roundAmount(vector[1]), roundAmount(vector[2])];
}

function validateGroupName(name, label = 'Group name') {
  const cleaned = typeof name === 'string' ? name.trim() : '';
  if (!GROUP_NAME_PATTERN.test(cleaned)) {
    throw new RangeError(`${label} must be 1 to 48 letters, digits, dots, dashes or underscores, such as "arm.L".`);
  }
  return cleaned;
}

function selectionFieldForVertices(mesh, mode, selected, verb) {
  const vertexSet = verticesOfSelection(mesh, mode, selected);
  if (vertexSet.size === 0) {
    throw new RangeError(`Pick at least one vertex, edge or face to ${verb} first.`);
  }
  const { faces, covered } = facesInsideVertexSet(mesh, vertexSet);
  if (faces.length > 0 && covered.size === vertexSet.size) {
    return { select: { faces } };
  }
  if (vertexSet.size > MAX_SELECTED_ELEMENTS) {
    throw new RangeError(`Cannot ${verb} more than ${MAX_SELECTED_ELEMENTS} vertices at once; select whole faces or fewer vertices.`);
  }
  return { verts: { vertices: [...vertexSet].sort((first, second) => first - second) } };
}

/** Plan a direct inset edit (`inset_region` or `inset_individual`) with full inset options. */
export function planMeshInset(mesh, mode, selected, options = {}) {
  const thickness = options.thickness;
  if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0 || thickness > 1000) {
    throw new RangeError(`Inset thickness must be a positive number up to 1000, not ${String(thickness)}.`);
  }
  const normalized = normalizeInsetOptions(options);
  let faces;
  if (mode === 'face') {
    faces = [...selected].sort((first, second) => first - second);
  } else {
    const picked = verticesOfSelection(mesh, mode, selected);
    const { faces: inside, covered } = facesInsideVertexSet(mesh, picked);
    faces = inside.length > 0 && covered.size === picked.size ? inside : [];
  }
  if (faces.length === 0) {
    throw new RangeError('Pick whole faces to inset: press 3 for face mode, then select the faces.');
  }
  const kind = normalized.mode === 'individual' ? 'insetIndividual' : 'inset';
  return faceToolEdit(kind, faces, thickness, normalized);
}

/** Summarize every vertex group on `mesh`: name, number of weighted vertices, and max weight. */
export function vertexGroupSummary(mesh) {
  return vertexGroupNames(mesh).map(name => {
    const weights = vertexGroupWeights(mesh, name);
    let count = 0;
    let maxWeight = 0;
    for (let vertex = 0; vertex < weights.length; vertex += 1) {
      if (weights[vertex] > 0) count += 1;
      if (weights[vertex] > maxWeight) maxWeight = weights[vertex];
    }
    return { name, count, maxWeight };
  });
}

/** Sorted vertex indices belonging to `name` with weight strictly above `threshold`. */
export function vertexGroupMembers(mesh, name, { threshold = 0 } = {}) {
  const weights = vertexGroupWeights(mesh, name);
  const members = [];
  for (let vertex = 0; vertex < weights.length; vertex += 1) {
    if (weights[vertex] > threshold) members.push(vertex);
  }
  return members;
}

/** Elements in `mode` ("vertex", "edge" or "face") covered by `memberSet`. */
export function elementsForVertexSet(mesh, mode, memberSet) {
  if (mode === 'vertex') {
    return [...memberSet].sort((first, second) => first - second);
  }
  if (mode === 'edge') {
    const edges = [];
    for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
      if (memberSet.has(mesh.edgeVertices[edge * 2]) && memberSet.has(mesh.edgeVertices[edge * 2 + 1])) {
        edges.push(edge);
      }
    }
    return edges;
  }
  return facesInsideVertexSet(mesh, memberSet).faces;
}

/** Plan creating a new empty vertex group (weight 0 across all vertices). */
export function planVertexGroupCreate(mesh, name) {
  const cleaned = validateGroupName(name);
  if (vertexGroupNames(mesh).includes(cleaned)) {
    throw new RangeError(`A vertex group named "${cleaned}" already exists.`);
  }
  return { op: 'vertex_group', select: { all: true }, name: cleaned, weight: 0 };
}

/** Plan assigning `weight` (0..1) on the current Edit Mode selection to vertex group `name`. */
export function planVertexGroupAssign(mesh, mode, selected, { name, weight = 1 } = {}) {
  const cleaned = validateGroupName(name);
  if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 1) {
    throw new RangeError(`Vertex group weight must be a number from 0 to 1, not ${String(weight)}.`);
  }
  const target = selectionFieldForVertices(mesh, mode, selected, 'assign');
  return { op: 'vertex_group', ...target, name: cleaned, weight: roundAmount(weight) };
}

/** Plan removing the current Edit Mode selection from vertex group `name` (sets weight to 0). */
export function planVertexGroupRemove(mesh, mode, selected, { name } = {}) {
  const cleaned = validateGroupName(name);
  if (!vertexGroupNames(mesh).includes(cleaned)) {
    throw new RangeError(`Unknown vertex group "${cleaned}".`);
  }
  const target = selectionFieldForVertices(mesh, mode, selected, 'remove');
  return { op: 'vertex_group', ...target, name: cleaned, action: 'remove' };
}

/** Plan renaming vertex group `from` to `to`. */
export function planVertexGroupRename(mesh, { from, to } = {}) {
  const source = validateGroupName(from, 'Current group name');
  const next = validateGroupName(to, 'New group name');
  const existing = vertexGroupNames(mesh);
  if (!existing.includes(source)) {
    throw new RangeError(`Unknown vertex group "${source}".`);
  }
  if (source === next) {
    throw new RangeError(`Enter a different name than "${source}".`);
  }
  if (existing.includes(next)) {
    throw new RangeError(`A vertex group named "${next}" already exists.`);
  }
  return { op: 'vertex_group', name: source, action: 'rename', renameTo: next };
}

/** Plan deleting vertex group `name`. */
export function planVertexGroupDelete(mesh, { name } = {}) {
  const cleaned = validateGroupName(name);
  if (!vertexGroupNames(mesh).includes(cleaned)) {
    throw new RangeError(`Unknown vertex group "${cleaned}".`);
  }
  return { op: 'vertex_group', name: cleaned, action: 'delete' };
}

/** Plan a custom normal edit (`normal_edit` or `weighted_normal`) for Studio Edit Mode. */
export function planCustomNormalEdit(mesh, mode, selected, options = {}) {
  const action = options.action;
  if (!CUSTOM_NORMAL_ACTIONS.includes(action)) {
    throw new RangeError(`Unknown custom normal action "${String(action)}"; use one of ${CUSTOM_NORMAL_ACTIONS.join(', ')}.`);
  }
  if (action === 'weighted') {
    const angle = options.angle === undefined ? DEFAULT_NORMAL_ANGLE : options.angle;
    const weight = options.weight === undefined ? 50 : options.weight;
    const weightedMode = options.weightedMode ?? 'face_area';
    const keepSharp = options.keepSharp === undefined ? true : Boolean(options.keepSharp);
    if (typeof angle !== 'number' || !Number.isFinite(angle) || angle < 0 || angle > 180) {
      throw new RangeError(`Weighted normal angle must be from 0 to 180 degrees, not ${String(angle)}.`);
    }
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 1 || weight > MAXIMUM_NORMAL_WEIGHT) {
      throw new RangeError(`Weighted normal weight must be from 1 to ${MAXIMUM_NORMAL_WEIGHT}, not ${String(weight)}.`);
    }
    if (!WEIGHTED_NORMAL_MODES.includes(weightedMode)) {
      throw new RangeError(`Weighted normal mode must be one of ${WEIGHTED_NORMAL_MODES.join(', ')}.`);
    }
    return { op: 'weighted_normal', angle: roundAmount(angle), weight: roundAmount(weight), mode: weightedMode, keepSharp };
  }
  const entry = { op: 'normal_edit', mode: action };
  if (selected && selected.size > 0) {
    Object.assign(entry, selectionFieldForVertices(mesh, mode, selected, 'edit normals on'));
  }
  if (options.smoothAngle !== undefined) {
    if (typeof options.smoothAngle !== 'number' || !Number.isFinite(options.smoothAngle) || options.smoothAngle < 0 || options.smoothAngle > 180) {
      throw new RangeError(`Smooth angle must be from 0 to 180 degrees, not ${String(options.smoothAngle)}.`);
    }
    entry.smoothAngle = roundAmount(options.smoothAngle);
  }
  if (action === 'average') {
    const weight = options.weight ?? 'angle';
    if (!AVERAGE_NORMAL_WEIGHTS.includes(weight)) {
      throw new RangeError(`Average weight must be one of ${AVERAGE_NORMAL_WEIGHTS.join(', ')}.`);
    }
    entry.weight = weight;
  } else if (action === 'point_at') {
    const target = options.target;
    if (!Array.isArray(target) || target.length !== 3 || !target.every(Number.isFinite)) {
      throw new TypeError('Point target must be three finite numbers [x, y, z].');
    }
    entry.target = roundVector3(target);
    if (options.away) entry.away = true;
  } else if (action === 'smooth') {
    const factor = options.factor === undefined ? 0.5 : options.factor;
    const iterations = options.iterations === undefined ? 1 : options.iterations;
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0 || factor > 1) {
      throw new RangeError(`Smooth factor must be from 0 to 1, not ${String(factor)}.`);
    }
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_NORMAL_SMOOTH_ITERATIONS) {
      throw new RangeError(`Smooth passes must be a whole number from 1 to ${MAX_NORMAL_SMOOTH_ITERATIONS}.`);
    }
    entry.factor = roundAmount(factor);
    entry.iterations = iterations;
  } else if (action === 'paste') {
    const direction = options.direction;
    if (!Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite) || Math.hypot(...direction) <= 1e-9) {
      throw new TypeError('Paste normal needs a non-zero [x, y, z] direction; copy a normal first or enter a direction.');
    }
    entry.direction = roundVector3(direction);
  }
  return entry;
}

const NORMAL_DONE_MESSAGES = Object.freeze({
  set_from_faces: 'Set custom normals from faces',
  average: 'Averaged custom normals',
  point_at: 'Pointed custom normals at target',
  smooth: 'Smoothed custom normals',
  paste: 'Pasted custom normal',
  reset: 'Reset custom normals',
  flip: 'Flipped custom normals',
  weighted: 'Applied weighted normals',
});

/**
 * Creates the Edit Mode vertex group and custom normal actions bound to the mesh editor's state.
 * Lock state for vertex groups and copied normal vector live per edit session.
 */
export function createMeshEditActions({
  getState,
  isBusy,
  refuse,
  selectedVertices,
  selectElements,
  runTopologyEdit,
  announce,
}) {
  const lockedGroups = new Set();
  let copiedNormal = null;

  function requireUnlocked(name) {
    if (lockedGroups.has(name)) {
      return refuse(`Vertex group "${name}" is locked. Unlock it before editing.`);
    }
    return null;
  }

  function vertexGroups() {
    const state = getState();
    if (!state) return [];
    const summary = vertexGroupSummary(state.mesh);
    const known = new Set(summary.map(entry => entry.name));
    for (const locked of [...lockedGroups]) {
      if (!known.has(locked)) lockedGroups.delete(locked);
    }
    return summary.map(entry => ({ ...entry, locked: lockedGroups.has(entry.name) }));
  }

  function isVertexGroupLocked(name) {
    return lockedGroups.has(name);
  }

  function toggleVertexGroupLock(name) {
    const state = getState();
    if (!state) return refuse('Enter edit mode on a mesh to lock vertex groups.');
    if (!vertexGroupNames(state.mesh).includes(name)) return refuse(`Unknown vertex group "${name}".`);
    if (lockedGroups.has(name)) {
      lockedGroups.delete(name);
      announce(`Unlocked vertex group ${name}`);
      return { ok: true, locked: false };
    }
    lockedGroups.add(name);
    announce(`Locked vertex group ${name}`);
    return { ok: true, locked: true };
  }

  function createVertexGroup(name) {
    const state = getState();
    if (!state) return refuse('Enter edit mode on a mesh to create a vertex group.');
    const cleaned = typeof name === 'string' ? name.trim() : '';
    return runTopologyEdit(() => planVertexGroupCreate(state.mesh, cleaned), `Created vertex group ${cleaned}`);
  }

  function assignVertexGroup(name, weight = 1) {
    const state = getState();
    if (!state) return refuse('Enter edit mode on a mesh to assign vertices to a group.');
    const blocked = requireUnlocked(name);
    if (blocked) return blocked;
    return runTopologyEdit(
      () => planVertexGroupAssign(state.mesh, state.mode, state.selected, { name, weight }),
      `Assigned selection to ${name} (${roundAmount(weight)})`,
    );
  }

  function removeVertexGroup(name) {
    const state = getState();
    if (!state) return refuse('Enter edit mode on a mesh to remove vertices from a group.');
    const blocked = requireUnlocked(name);
    if (blocked) return blocked;
    return runTopologyEdit(
      () => planVertexGroupRemove(state.mesh, state.mode, state.selected, { name }),
      `Removed selection from ${name}`,
    );
  }

  function renameVertexGroup(from, to) {
    const state = getState();
    if (!state) return refuse('Enter edit mode on a mesh to rename a vertex group.');
    const blocked = requireUnlocked(from);
    if (blocked) return blocked;
    const cleanedTo = typeof to === 'string' ? to.trim() : '';
    const outcome = runTopologyEdit(
      () => planVertexGroupRename(state.mesh, { from, to: cleanedTo }),
      `Renamed vertex group ${from} to ${cleanedTo}`,
    );
    return outcome;
  }

  function deleteVertexGroup(name) {
    const state = getState();
    if (!state) return refuse('Enter edit mode on a mesh to delete a vertex group.');
    const blocked = requireUnlocked(name);
    if (blocked) return blocked;
    const outcome = runTopologyEdit(
      () => planVertexGroupDelete(state.mesh, { name }),
      `Deleted vertex group ${name}`,
    );
    if (outcome.ok) lockedGroups.delete(name);
    return outcome;
  }

  function selectVertexGroup(name) {
    const state = getState();
    if (!state || isBusy()) return refuse('Enter edit mode on a mesh to select a vertex group.');
    if (!vertexGroupNames(state.mesh).includes(name)) return refuse(`Unknown vertex group "${name}".`);
    const members = new Set(vertexGroupMembers(state.mesh, name));
    const elements = elementsForVertexSet(state.mesh, state.mode, members);
    if (elements.length === 0) {
      return refuse(`Vertex group "${name}" has no ${state.mode === 'vertex' ? 'vertices' : `${state.mode}s`} with weight above 0.`);
    }
    selectElements(state.mode, elements);
    announce(`Selected ${elements.length} ${state.mode === 'vertex' ? (elements.length === 1 ? 'vertex' : 'vertices') : `${state.mode}${elements.length === 1 ? '' : 's'}`} from ${name}`);
    return { ok: true, count: elements.length };
  }

  function deselectVertexGroup(name) {
    const state = getState();
    if (!state || isBusy()) return refuse('Enter edit mode on a mesh to deselect a vertex group.');
    if (!vertexGroupNames(state.mesh).includes(name)) return refuse(`Unknown vertex group "${name}".`);
    const members = new Set(vertexGroupMembers(state.mesh, name));
    const toRemove = new Set(elementsForVertexSet(state.mesh, state.mode, members));
    const remaining = [...state.selected].filter(index => !toRemove.has(index));
    selectElements(state.mode, remaining);
    announce(`Deselected ${name}`);
    return { ok: true, count: remaining.length };
  }

  function customNormalState() {
    const state = getState();
    if (!state) return { hasCustomNormals: false, copiedNormal, selectedCount: 0 };
    return {
      hasCustomNormals: Boolean(state.mesh.attributes.corner?.normal),
      copiedNormal: copiedNormal ? [...copiedNormal] : null,
      selectedCount: state.selected.size,
    };
  }

  function copySelectedNormal() {
    const state = getState();
    if (!state || isBusy()) return refuse('Enter edit mode on a mesh to copy a normal.');
    const vertices = [...selectedVertices()];
    if (vertices.length === 0) return refuse('Pick a vertex, edge or face to copy its normal.');
    try {
      copiedNormal = roundVector3(copyNormal(state.mesh, { vertex: vertices[0] }));
    } catch (error) {
      return refuse(error.message);
    }
    announce(`Copied normal [${copiedNormal.join(', ')}]`);
    return { ok: true, normal: [...copiedNormal] };
  }

  function applyCustomNormal(options = {}) {
    const state = getState();
    if (!state) return refuse('Enter edit mode on a mesh to edit custom normals.');
    const resolved = options.action === 'paste' && !options.direction && copiedNormal
      ? { ...options, direction: copiedNormal }
      : options;
    const message = NORMAL_DONE_MESSAGES[resolved.action] ?? 'Updated custom normals';
    return runTopologyEdit(
      () => planCustomNormalEdit(state.mesh, state.mode, state.selected, resolved),
      message,
    );
  }

  return {
    vertexGroups,
    isVertexGroupLocked,
    toggleVertexGroupLock,
    createVertexGroup,
    assignVertexGroup,
    removeVertexGroup,
    renameVertexGroup,
    deleteVertexGroup,
    selectVertexGroup,
    deselectVertexGroup,
    customNormalState,
    copySelectedNormal,
    applyCustomNormal,
  };
}
