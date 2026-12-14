import { mat4 } from 'gl-matrix';
import { invalidField } from './field-error.js';
import { buildChildrenMap, mergeBounds, subtreeMeshNodes, transformedLocalBounds, withCenter } from './node-bounds.js';

// The align and distribute scene operators (#3895). Both move whole nodes along the world axes by changing only their
// translation, measured from the axis-aligned world bounds of each node's own geometry, so a turned or scaled part lines up
// by what is drawn and not by its origin. A node is never moved twice: a listed node with a listed ancestor is refused,
// because the child already travels with its parent and two instructions for it would disagree.

const AXES = Object.freeze(['x', 'y', 'z']);
const ALIGN_MODES = Object.freeze(['min', 'center', 'max']);
const DISTRIBUTE_MODES = Object.freeze(['gaps', 'centers']);
const TARGET_KEYWORDS = Object.freeze(['first', 'last', 'selection']);
const NODE_FIELDS_WITHOUT_RECIPE_GEOMETRY = Object.freeze(['asset', 'instances', 'vegetation', 'clutter', 'grass', 'skin']);
const MAXIMUM_NODES = 64;
const MAXIMUM_LISTED_NODES = 8;
// Recipes store translations as 32-bit floats, so a part already in line differs from its target by about 1e-8.
const NEGLIGIBLE_MOVE = 1e-6;

function nodeIndex(recipe) {
  return new Map(recipe.nodes.map(node => [node.id, node]));
}

export function localMatrixOf(node) {
  const matrix = mat4.fromRotationTranslationScale(mat4.create(), node.rotation ?? [0, 0, 0, 1], node.translation ?? [0, 0, 0], node.scale ?? [1, 1, 1]);
  const pivot = node.pivot ?? [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    matrix[12 + axis] += pivot[axis] - matrix[axis] * pivot[0] - matrix[4 + axis] * pivot[1] - matrix[8 + axis] * pivot[2];
  }
  return matrix;
}

function worldMatrixOf(nodes, node) {
  let matrix = localMatrixOf(node);
  let parent = nodes.get(node.parent);
  for (let depth = 0; parent && depth < nodes.size; depth++) {
    matrix = mat4.multiply(mat4.create(), localMatrixOf(parent), matrix);
    parent = nodes.get(parent.parent);
  }
  return matrix;
}

function worldBoundsOf(matrix, positions) {
  return transformedLocalBounds(positions, matrix);
}

function readAxes(name, axis) {
  const axes = Array.isArray(axis) ? axis : [axis];
  const valid = axes.length >= 1 && axes.length <= 3 && axes.every(entry => AXES.includes(entry)) && new Set(axes).size === axes.length;
  if (!valid) {
    throw invalidField(`${name}.axis`, axis, 'x, y or z, or a list of different ones such as ["x", "z"]', TypeError);
  }
  return axes.map(entry => AXES.indexOf(entry));
}

function readMode(name, mode, allowed) {
  if (!allowed.includes(mode)) {
    throw invalidField(`${name}.mode`, mode, `one of ${allowed.join(', ')}`, TypeError);
  }
  return mode;
}

export function readNodeIds(name, nodes, minimum, recipeNodes) {
  if (!Array.isArray(nodes) || nodes.length < minimum || nodes.length > MAXIMUM_NODES) {
    throw invalidField(`${name}.nodes`, nodes, `a list of ${minimum} to ${MAXIMUM_NODES} node IDs, such as ["post-1", "post-2"]`, TypeError);
  }
  const seen = new Set();
  for (const id of nodes) {
    if (typeof id !== 'string' || !recipeNodes.has(id)) {
      throw invalidField(`${name}.nodes`, id, `the ID of an existing node; scene_inspect lists them, and "${id}" is not one`);
    }
    if (seen.has(id)) {
      throw invalidField(`${name}.nodes`, id, `each node once; "${id}" is listed twice, remove the repeat`);
    }
    seen.add(id);
  }
  return nodes;
}

function refuseListedDescendants(name, ids, recipeNodes) {
  const listed = new Set(ids);
  for (const id of ids) {
    for (let owner = recipeNodes.get(recipeNodes.get(id).parent); owner; owner = recipeNodes.get(owner.parent)) {
      if (listed.has(owner.id)) {
        throw invalidField(`${name}.nodes`, id, `a list without both a parent and its child; "${id}" is under "${owner.id}" and moves with it, so remove "${id}" from the list`);
      }
    }
  }
}

function refuseIfPositionIsFixed(recipe, recipeNodes, id) {
  const tracks = recipe.motion?.tracks ?? [];
  if (tracks.some(track => track.kind === 'node' && track.id === id)) {
    throw invalidField('nodes', id, `a node no motion track drives, but a track moves "${id}"; remove its tracks with set-motion removeTracks first, or the animation would move it again`);
  }
  if ((recipe.motion?.drivers ?? []).some(driver => driver.target.kind === 'node' && driver.target.id === id)) {
    throw invalidField('nodes', id, `a node no driver writes, but a driver sets "${id}"; remove the driver first`);
  }
  if ((recipe.motion?.constraints ?? []).some(constraint => constraint.node === id)) {
    throw invalidField('nodes', id, `a node without a constraint, but a constraint fixes "${id}"; remove the constraint first`);
  }
  for (let owner = recipeNodes.get(id); owner; owner = recipeNodes.get(owner.parent)) {
    if (owner.relations?.length > 0) {
      throw invalidField('nodes', id, `a node whose own and parents' relations are removed first, because "${owner.id}" has relations that place the part when the scene is built; remove them with set-node relations: [], then move the part`);
    }
  }
}

function boundsOfNode(recipe, recipeNodes, id, context, cache, childrenByParent) {
  const node = recipeNodes.get(id);
  const rejectGroupOrEmpty = () => {
    throw invalidField('nodes', id, `a node with a geometry of the recipe, but "${id}" is a group or an imported, placed or scattered node with no bounds of its own; list its parts instead`);
  };
  if (NODE_FIELDS_WITHOUT_RECIPE_GEOMETRY.some(field => node[field] !== undefined)) {
    rejectGroupOrEmpty();
  }
  const targets = typeof node.geometry === 'string'
    ? [node]
    : subtreeMeshNodes(id, recipeNodes, childrenByParent).filter(candidate => typeof candidate.geometry === 'string' && !NODE_FIELDS_WITHOUT_RECIPE_GEOMETRY.some(field => candidate[field] !== undefined));
  if (targets.length === 0) {
    rejectGroupOrEmpty();
  }
  if (typeof context.sourceGeometry !== 'function') {
    throw new TypeError('align and distribute need the generated geometry; run them through scene_apply.');
  }
  let combined = null;
  for (const target of targets) {
    if (!cache.has(target.geometry)) {
      cache.set(target.geometry, context.sourceGeometry(target.geometry).positions);
    }
    const positions = cache.get(target.geometry);
    if (positions.length === 0) {
      if (target.id === id) {
        throw invalidField('nodes', id, `a node that draws something, but "${id}" has an empty geometry and so no bounds`);
      }
      continue;
    }
    combined = mergeBounds(combined, worldBoundsOf(worldMatrixOf(recipeNodes, target), positions));
  }
  if (!combined) {
    throw invalidField('nodes', id, `a node that draws something, but "${id}" has an empty geometry and so no bounds`);
  }
  return withCenter(combined);
}

function measureNodes(recipe, recipeNodes, movedIds, context, measuredIds = movedIds) {
  for (const id of movedIds) refuseIfPositionIsFixed(recipe, recipeNodes, id);
  const cache = new Map();
  const childrenByParent = buildChildrenMap(recipe.nodes);
  return new Map(measuredIds.map(id => [id, boundsOfNode(recipe, recipeNodes, id, context, cache, childrenByParent)]));
}

function boundsValue(bounds, axis, mode) {
  return bounds[mode === 'min' ? 'min' : mode === 'max' ? 'max' : 'center'][axis];
}

function readTarget(name, to, recipeNodes) {
  if (to === undefined) return { kind: 'selection' };
  if (typeof to === 'number' && Number.isFinite(to)) return { kind: 'number', value: to };
  if (typeof to === 'string' && TARGET_KEYWORDS.includes(to)) return { kind: to };
  if (typeof to === 'string' && recipeNodes.has(to)) return { kind: 'node', id: to };
  throw invalidField(`${name}.to`, to, `first, last, selection (the default), the ID of an existing node, or a number in world units such as 1.5`, TypeError);
}

function targetValue(target, bounds, ids, axis, mode) {
  if (target.kind === 'number') return target.value;
  if (target.kind === 'first') return boundsValue(bounds.get(ids[0]), axis, mode);
  if (target.kind === 'last') return boundsValue(bounds.get(ids[ids.length - 1]), axis, mode);
  if (target.kind === 'node') return boundsValue(bounds.get(target.id), axis, mode);
  const all = ids.map(id => bounds.get(id));
  const low = Math.min(...all.map(entry => entry.min[axis]));
  const high = Math.max(...all.map(entry => entry.max[axis]));
  return { min: low, max: high, center: (low + high) / 2 }[mode];
}

function addDelta(deltas, id, axis, amount) {
  if (!deltas.has(id)) deltas.set(id, [0, 0, 0]);
  deltas.get(id)[axis] += amount;
}

function alignDeltas(ids, bounds, axes, mode, target) {
  const deltas = new Map();
  for (const axis of axes) {
    const wanted = targetValue(target, bounds, ids, axis, mode);
    for (const id of ids) addDelta(deltas, id, axis, wanted - boundsValue(bounds.get(id), axis, mode));
  }
  return deltas;
}

function readSpacing(name, spacing) {
  if (spacing === undefined) return undefined;
  if (typeof spacing !== 'number' || !Number.isFinite(spacing) || spacing < 0) {
    throw invalidField(`${name}.spacing`, spacing, 'a finite length of 0 or more in world units, such as 0.5; leave it out to fit between the two outermost nodes', TypeError);
  }
  return spacing;
}

function orderAlong(ids, bounds, axis) {
  return ids.map((id, order) => ({ id, order, entry: bounds.get(id) }))
    .sort((left, right) => left.entry.center[axis] - right.entry.center[axis] || left.order - right.order);
}

function gapPositions(ordered, axis, spacing) {
  const sizes = ordered.map(({ entry }) => entry.max[axis] - entry.min[axis]);
  const first = ordered[0].entry.min[axis];
  const span = ordered[ordered.length - 1].entry.max[axis] - first;
  const free = span - sizes.reduce((sum, size) => sum + size, 0);
  if (spacing === undefined && free < 0) {
    throw invalidField('spacing', undefined, `a gap to fit with, because the ${ordered.length} parts are ${(-free).toFixed(4)} wider together than the span between the two outermost; pass spacing, or move the outermost apart first`);
  }
  const gap = spacing ?? free / (ordered.length - 1);
  let cursor = first;
  return ordered.map((_, index) => {
    const position = cursor;
    cursor += sizes[index] + gap;
    return position - ordered[index].entry.min[axis];
  });
}

function centerPositions(ordered, axis, spacing) {
  const first = ordered[0].entry.center[axis];
  const pitch = spacing ?? (ordered[ordered.length - 1].entry.center[axis] - first) / (ordered.length - 1);
  return ordered.map(({ entry }, index) => first + index * pitch - entry.center[axis]);
}

function distributeDeltas(ids, bounds, axes, mode, spacing) {
  const deltas = new Map();
  for (const axis of axes) {
    const ordered = orderAlong(ids, bounds, axis);
    const shifts = mode === 'gaps' ? gapPositions(ordered, axis, spacing) : centerPositions(ordered, axis, spacing);
    ordered.forEach(({ id }, index) => addDelta(deltas, id, axis, shifts[index]));
  }
  return deltas;
}

// A world-space shift expressed in the parent's space, which is what a translation is.
function shiftInParentSpace(recipeNodes, node, shift) {
  const parent = recipeNodes.get(node.parent);
  if (!parent) return shift;
  const inverse = mat4.invert(mat4.create(), worldMatrixOf(recipeNodes, parent));
  if (!inverse) {
    throw invalidField('nodes', node.id, `a node whose parent "${parent.id}" has a scale above 0 on every axis, so the move can be worked out; fix that scale first`);
  }
  return [0, 1, 2].map(axis => inverse[axis] * shift[0] + inverse[4 + axis] * shift[1] + inverse[8 + axis] * shift[2]);
}

function applyDeltas(recipeNodes, deltas) {
  const moved = [];
  for (const [id, shift] of deltas) {
    if (shift.every(amount => Math.abs(amount) < NEGLIGIBLE_MOVE)) continue;
    const node = recipeNodes.get(id);
    const local = shiftInParentSpace(recipeNodes, node, shift);
    node.translation = (node.translation ?? [0, 0, 0]).map((value, axis) => value + local[axis]);
    moved.push(id);
  }
  return moved;
}

function rounded(value) {
  return Number(value.toFixed(4));
}

function movedSummary(headline, recipe, movedIds, totalCount) {
  if (movedIds.length === 0) return `${headline}: already in place, nothing moved`;
  const nodes = nodeIndex(recipe);
  const shown = movedIds.slice(0, MAXIMUM_LISTED_NODES).map(id => {
    const matrix = worldMatrixOf(nodes, nodes.get(id));
    return `${id} (${[12, 13, 14].map(index => rounded(matrix[index])).join(', ')})`;
  });
  const more = movedIds.length > shown.length ? ` and ${movedIds.length - shown.length} more` : '';
  return `${headline}: moved ${movedIds.length} of ${totalCount}, now at ${shown.join(', ')}${more}`;
}

function headlineOf(name, fields) {
  const axes = (Array.isArray(fields.axis) ? fields.axis : [fields.axis]).join('');
  if (name === 'align') return `aligned ${fields.mode} on ${axes} to ${fields.to ?? 'selection'}`;
  return `distributed ${fields.mode} on ${axes}${fields.spacing === undefined ? '' : ` at ${fields.spacing}`}`;
}

function plan(name, recipe, fields, context) {
  const recipeNodes = nodeIndex(recipe);
  const ids = readNodeIds(name, fields.nodes, name === 'align' ? 2 : 3, recipeNodes);
  const axes = readAxes(name, fields.axis);
  refuseListedDescendants(name, ids, recipeNodes);
  if (name === 'align') {
    const mode = readMode(name, fields.mode, ALIGN_MODES);
    const target = readTarget(name, fields.to, recipeNodes);
    const referenceIds = target.kind === 'node' && !ids.includes(target.id) ? [...ids, target.id] : ids;
    const bounds = measureNodes(recipe, recipeNodes, ids, context, referenceIds);
    return { recipeNodes, ids, deltas: alignDeltas(ids, bounds, axes, mode, target) };
  }
  const mode = readMode(name, fields.mode, DISTRIBUTE_MODES);
  const spacing = readSpacing(name, fields.spacing);
  const bounds = measureNodes(recipe, recipeNodes, ids, context);
  return { recipeNodes, ids, deltas: distributeDeltas(ids, bounds, axes, mode, spacing) };
}

function runnerFor(name) {
  return function run(recipe, fields, context) {
    const { recipeNodes, ids, deltas } = plan(name, recipe, fields, context);
    const moved = applyDeltas(recipeNodes, deltas);
    return { summary: movedSummary(headlineOf(name, fields), recipe, moved, ids.length) };
  };
}

// Used by the apply report, which only has the recipe before and after: it copies the new translations onto its working copy.
function reporterFor(name) {
  return function report(working, fields, after) {
    const afterNodes = nodeIndex(after);
    const moved = [];
    for (const node of working.nodes.filter(entry => fields.nodes.includes(entry.id))) {
      const next = afterNodes.get(node.id)?.translation;
      if (next && JSON.stringify(node.translation) !== JSON.stringify(next)) {
        node.translation = [...next];
        moved.push(node.id);
      }
    }
    return { summary: movedSummary(headlineOf(name, fields), after, moved, fields.nodes.length) };
  };
}

export const ALIGN_OPERATORS = Object.freeze({
  align: {
    fields: ['nodes', 'axis', 'mode', 'to'],
    describe: 'moves 2 to 64 nodes along axis x, y, z or a list of them so the world bounds of each land on one line: mode min, center or max of the bounds, to first, last, selection (the default), a node ID or a number in world units; only translation changes, a node listed with its own parent is refused, and so is one animated, constrained or placed by a relation',
    run: runnerFor('align'),
    report: reporterFor('align'),
  },
  distribute: {
    fields: ['nodes', 'axis', 'mode', 'spacing'],
    describe: 'spaces 3 to 64 nodes evenly along axis x, y, z or a list of them, ordered by the centre of their world bounds: mode gaps (equal empty space) or centers (equal pitch); the two outermost stay put, or with spacing (0 or more, world units) a fixed gap or pitch from the first; same refusals as align',
    run: runnerFor('distribute'),
    report: reporterFor('distribute'),
  },
});
