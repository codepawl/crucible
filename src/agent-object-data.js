import { invalidField } from './field-error.js';
import { readNodeIds } from './agent-align.js';
import { solveRelations } from './agent-relations.js';
import { taggedFacePositions } from './agent-mesh-engine.js';

// The make-single-user, link-data and apply-transform-visual scene operators (#3895).
// Data is shared by ID: several nodes may name one geometry or one material. make-single-user gives a node its own copy so editing
// one part no longer changes the others; link-data points nodes at another node's entry; apply-transform-visual writes the place
// a node's relations put it at into its own translation and rotation.

const WHAT_VALUES = Object.freeze(['geometry', 'material', 'both']);
const NODE_FIELDS_WITHOUT_OWN_GEOMETRY = Object.freeze(['asset', 'instances', 'vegetation', 'clutter', 'grass', 'skin']);
const MAXIMUM_LISTED = 8;
const MAXIMUM_ID_LENGTH = 48;

function readWhat(name, what) {
  if (what === undefined) return 'both';
  if (!WHAT_VALUES.includes(what)) {
    throw invalidField(`${name}.what`, what, `one of ${WHAT_VALUES.join(', ')}; leave it out for both`, TypeError);
  }
  return what;
}

function listed(items) {
  const shown = items.slice(0, MAXIMUM_LISTED).join('; ');
  return items.length > MAXIMUM_LISTED ? `${shown}; and ${items.length - MAXIMUM_LISTED} more` : shown;
}

function nodeKind(node) {
  const field = NODE_FIELDS_WITHOUT_OWN_GEOMETRY.find(name => node[name] !== undefined);
  if (field) return `a node with ${field}`;
  return typeof node.geometry === 'string' ? 'a mesh node' : 'a group or empty node';
}

function collectIds(value, found) {
  if (value === null || typeof value !== 'object') return;
  if (!Array.isArray(value) && typeof value.id === 'string') found.add(value.id);
  for (const child of Object.values(value)) collectIds(child, found);
}

// A copy is named `<old id>-<node id>`; when that ID is invalid or any record of any kind already uses it, it is `<old id>-2`, `-3`, and so on.
function freshId(recipe, oldId, nodeId) {
  const taken = new Set();
  collectIds(recipe, taken);
  const safeNode = nodeId.replace(/[^A-Za-z0-9._-]/g, '-');
  const preferred = `${oldId}-${safeNode}`;
  if (preferred.length <= MAXIMUM_ID_LENGTH && !taken.has(preferred)) return preferred;
  const stem = oldId.slice(0, MAXIMUM_ID_LENGTH - 6);
  for (let counter = 2; ; counter += 1) {
    if (!taken.has(`${stem}-${counter}`)) return `${stem}-${counter}`;
  }
}

const MOTION_KIND_OF = Object.freeze({ materials: 'material', geometries: 'geometry' });

function mentionsId(value, id) {
  if (typeof value === 'string') return value === id;
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => (!Array.isArray(value) && key === id) || mentionsId(child, id));
}

function otherMentionPath(recipe, oldId, includeOwnMotion = false) {
  const { tracks, drivers, ...otherMotion } = recipe.motion ?? {};
  const motion = includeOwnMotion ? recipe.motion : otherMotion;
  const places = { ...recipe, nodes: undefined, geometries: undefined, materials: undefined, motion };
  return Object.keys(places).find(key => mentionsId(places[key], oldId));
}

// Sections that name the entry other than nodes, geometry and material records and its own tracks and drivers (asset overrides,
// variant tables, motion layers) are not duplicated, so the split is refused rather than leaving the copy different.
function refuseUncopyableReferences(recipe, collection, oldId, nodeId) {
  const path = otherMentionPath(recipe, oldId);
  if (!path) return;
  const kind = collection === 'materials' ? 'material' : 'geometry';
  throw invalidField('make-single-user.nodes', nodeId, `an entry whose references can all be copied, but ${kind} "${oldId}" is named under "${path}", which this operator does not duplicate; edit that section by hand first, or give "${nodeId}" its own ${kind} with add-${kind}`);
}

// Tracks and drivers that animate the entry's own properties follow the copy, so the split part keeps moving as before.
function duplicateMotion(recipe, collection, oldId, newId) {
  const kind = MOTION_KIND_OF[collection];
  if (!recipe.motion) return 0;
  const tracks = (recipe.motion.tracks ?? []).filter(track => track.kind === kind && track.id === oldId);
  const drivers = (recipe.motion.drivers ?? []).filter(driver => driver.target.kind === kind && driver.target.id === oldId);
  if (tracks.length > 0) recipe.motion.tracks = [...recipe.motion.tracks, ...tracks.map(track => ({ ...structuredClone(track), id: newId }))];
  if (drivers.length > 0) {
    recipe.motion.drivers = [...recipe.motion.drivers, ...drivers.map(driver => ({ ...structuredClone(driver), target: { ...structuredClone(driver.target), id: newId } }))];
  }
  return tracks.length + drivers.length;
}

function copyEntry(recipe, collection, oldId, nodeId, changes) {
  const original = recipe[collection].find(entry => entry.id === oldId);
  if (!original) return null;
  refuseUncopyableReferences(recipe, collection, oldId, nodeId);
  const copy = structuredClone(original);
  copy.id = freshId(recipe, oldId, nodeId);
  recipe[collection].push(copy);
  changes.motionCopies += duplicateMotion(recipe, collection, oldId, copy.id);
  return copy;
}

function geometryOf(recipe, node) {
  return recipe.geometries.find(geometry => geometry.id === node.geometry);
}

function usesMaterial(recipe, node, materialId) {
  return node.material === materialId || (geometryOf(recipe, node)?.slots ?? []).includes(materialId);
}

function otherUsersOfGeometry(recipe, node, geometryId) {
  return recipe.nodes.some(other => other !== node && other.geometry === geometryId);
}

function otherUsersOfMaterial(recipe, node, materialId) {
  return recipe.nodes.some(other => other !== node && usesMaterial(recipe, other, materialId));
}

function splitGeometry(recipe, node, changes) {
  if (typeof node.geometry !== 'string' || !otherUsersOfGeometry(recipe, node, node.geometry)) return;
  const copy = copyEntry(recipe, 'geometries', node.geometry, node.id, changes);
  if (!copy) return;
  changes.push(`${node.id} geometry ${node.geometry} -> ${copy.id}`);
  node.geometry = copy.id;
}

function splitSlotMaterials(recipe, node, changes) {
  const geometry = geometryOf(recipe, node);
  if (!geometry?.slots) return;
  const shared = geometry.slots.filter(id => otherUsersOfMaterial(recipe, node, id));
  if (shared.length === 0) return;
  if (otherUsersOfGeometry(recipe, node, geometry.id)) splitGeometry(recipe, node, changes);
  const own = geometryOf(recipe, node);
  own.slots = own.slots.map(id => {
    if (!shared.includes(id)) return id;
    const copy = copyEntry(recipe, 'materials', id, node.id, changes);
    if (!copy) return id;
    changes.push(`${node.id} slot material ${id} -> ${copy.id}`);
    return copy.id;
  });
}

function splitNodeMaterial(recipe, node, changes) {
  if (typeof node.material !== 'string' || !otherUsersOfMaterial(recipe, node, node.material)) return;
  const copy = copyEntry(recipe, 'materials', node.material, node.id, changes);
  if (!copy) return;
  changes.push(`${node.id} material ${node.material} -> ${copy.id}`);
  node.material = copy.id;
}

function hasSplittableData(recipe, node, what) {
  const hasGeometry = typeof node.geometry === 'string';
  const hasMaterial = typeof node.material === 'string' || Boolean(geometryOf(recipe, node)?.slots);
  if (what === 'geometry') return hasGeometry;
  if (what === 'material') return hasMaterial;
  return hasGeometry || hasMaterial;
}

function makeSingleUser(recipe, fields) {
  const ids = readNodeIds('make-single-user', fields.nodes, 1, new Map(recipe.nodes.map(node => [node.id, node])));
  const what = readWhat('make-single-user', fields.what);
  const nodes = ids.map(id => recipe.nodes.find(node => node.id === id));
  for (const node of nodes) {
    if (!hasSplittableData(recipe, node, what)) {
      throw invalidField('make-single-user.nodes', node.id, `a node with ${what === 'both' ? 'a geometry or a material' : `a ${what}`} of its own, but "${node.id}" is ${nodeKind(node)} with none`);
    }
  }
  const changes = Object.assign([], { motionCopies: 0 });
  for (const node of nodes) {
    if (what !== 'material') splitGeometry(recipe, node, changes);
    if (what !== 'geometry') {
      splitSlotMaterials(recipe, node, changes);
      splitNodeMaterial(recipe, node, changes);
    }
  }
  return { summary: changes.length === 0 ? 'already single-user, nothing copied' : `made single user: ${listed(changes)}${changes.motionCopies > 0 ? `; copied ${changes.motionCopies} motion tracks and drivers with them` : ''}` };
}

function readNodeId(name, field, id, recipeNodes) {
  if (typeof id !== 'string' || !recipeNodes.has(id)) {
    throw invalidField(`${name}.${field}`, id, `the ID of an existing node; scene_inspect lists them, and "${id}" is not one`, TypeError);
  }
  return recipeNodes.get(id);
}

// A target that leaves an entry other sections name (its tracks, a hair or particle system, an override) would silently lose that behaviour.
function refuseLeavingNamedEntry(recipe, target, field) {
  const oldId = target[field];
  const path = typeof oldId === 'string' ? otherMentionPath(recipe, oldId, true) : undefined;
  if (!path) return;
  throw invalidField('link-data.to', target.id, `a node whose ${field} "${oldId}" nothing else depends on, but "${oldId}" is named under "${path}" and "${target.id}" would lose that; move or remove it there first, or link a node that does not use it`);
}

function linkData(recipe, fields) {
  const recipeNodes = new Map(recipe.nodes.map(node => [node.id, node]));
  const source = readNodeId('link-data', 'from', fields.from, recipeNodes);
  const targets = readNodeIds('link-data', fields.to, 1, recipeNodes).map(id => recipeNodes.get(id));
  const what = readWhat('link-data', fields.what);
  if (targets.includes(source)) {
    throw invalidField('link-data.to', source.id, `nodes other than from; "${source.id}" is the node it copies from, so remove it from to`);
  }
  const sourceKind = nodeKind(source);
  for (const target of targets) {
    if (nodeKind(target) !== sourceKind) {
      throw invalidField('link-data.to', target.id, `a node of the same kind as "${source.id}", which is ${sourceKind}; "${target.id}" is ${nodeKind(target)}, and only mesh nodes share geometry and material`);
    }
  }
  if (sourceKind !== 'a mesh node') {
    throw invalidField('link-data.from', source.id, `a mesh node, but "${source.id}" is ${sourceKind}; only mesh nodes hold a geometry and a material to share`);
  }
  const wanted = what === 'both' ? ['geometry', 'material'] : [what];
  const missing = wanted.find(field => typeof source[field] !== 'string');
  if (missing) {
    throw invalidField('link-data.what', what, `a data kind that "${source.id}" has, but it has no ${missing}; use what: ${missing === 'material' ? 'geometry' : 'material'}`);
  }
  const changes = [];
  for (const target of targets) {
    for (const field of wanted) {
      if (target[field] === source[field]) continue;
      refuseLeavingNamedEntry(recipe, target, field);
      changes.push(`${target.id} ${field} ${target[field] ?? 'none'} -> ${source[field]}`);
      target[field] = source[field];
    }
  }
  const note = 'entries nothing uses now stay in the recipe; purge-unused removes them';
  return { summary: changes.length === 0 ? 'already linked, nothing changed' : `linked data from ${source.id}: ${listed(changes)}; ${note}` };
}

function boundsOfNode(context, node, worldMatrix, region) {
  if (typeof node.geometry !== 'string') {
    throw invalidField('apply-transform-visual.nodes', node.id, `a node whose relations can be measured, but "${node.id}" or a node it relates to has no geometry; relate parts, not groups`);
  }
  const geometry = context.sourceGeometry(node.geometry);
  const source = region === undefined ? geometry : taggedFacePositions(geometry, region);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < source.positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = worldMatrix[axis] * source.positions[offset] + worldMatrix[4 + axis] * source.positions[offset + 1] + worldMatrix[8 + axis] * source.positions[offset + 2] + worldMatrix[12 + axis];
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  return { min, max };
}

function withDefaults(node) {
  return { ...node, parent: node.parent ?? null, translation: node.translation ?? [0, 0, 0], rotation: node.rotation ?? [0, 0, 0, 1], scale: node.scale ?? [1, 1, 1] };
}

function applyTransformVisual(recipe, fields, context) {
  const recipeNodes = new Map(recipe.nodes.map(node => [node.id, node]));
  const ids = readNodeIds('apply-transform-visual', fields.nodes, 1, recipeNodes);
  const constrained = (recipe.motion?.constraints ?? []).find(constraint => ids.includes(constraint.node));
  if (constrained) {
    throw invalidField('apply-transform-visual.nodes', constrained.node, `a node without a motion constraint, but a constraint fixes "${constrained.node}" and is solved only while playing; remove the constraint first`);
  }
  const related = ids.filter(id => recipeNodes.get(id).relations?.length > 0);
  if (related.length === 0) return { summary: 'nothing to bake: no listed node has relations' };
  if (typeof context.sourceGeometry !== 'function') {
    throw new TypeError('apply-transform-visual needs the generated geometry; run it through scene_apply.');
  }
  const solved = new Map(solveRelations(recipe.nodes.map(withDefaults), (node, matrix, region) => boundsOfNode(context, node, matrix, region)).map(node => [node.id, node]));
  for (const id of related) {
    const node = recipeNodes.get(id);
    node.translation = [...solved.get(id).translation];
    node.rotation = [...solved.get(id).rotation];
    delete node.relations;
  }
  return { summary: `baked relations into the transform of ${listed(related)}; parents are kept` };
}

// The apply report holds only the recipe before and after, so it copies the baked values onto its working copy.
function reportApplyTransformVisual(working, fields, after) {
  const afterNodes = new Map(after.nodes.map(node => [node.id, node]));
  const baked = [];
  for (const node of working.nodes.filter(entry => fields.nodes.includes(entry.id) && entry.relations?.length > 0)) {
    const next = afterNodes.get(node.id);
    node.translation = [...next.translation];
    node.rotation = [...next.rotation];
    delete node.relations;
    baked.push(node.id);
  }
  return { summary: baked.length === 0 ? 'nothing to bake: no listed node has relations' : `baked relations into the transform of ${listed(baked)}; parents are kept` };
}

export const OBJECT_DATA_OPERATORS = Object.freeze({
  'make-single-user': {
    fields: ['nodes', 'what'],
    describe: 'gives 1 to 64 nodes their own copy of a geometry or material another node also uses, so editing one part leaves the others alone; what is geometry, material (includes the materials of a mesh slots list) or both (the default); a copy is named <old id>-<node id>, or <old id>-2, -3 when that is taken or too long; unshared entries are left alone, so a second call changes nothing',
    run: (recipe, fields) => makeSingleUser(recipe, fields),
  },
  'link-data': {
    fields: ['from', 'to', 'what'],
    describe: 'points 1 to 64 mesh nodes in to at the geometry, the material or both (what, default both) of the node from; kinds must match (a group cannot take mesh data), from may not be in to; entries nothing uses afterwards stay, purge-unused removes them',
    run: (recipe, fields) => linkData(recipe, fields),
  },
  'apply-transform-visual': {
    fields: ['nodes'],
    describe: 'writes where the relations of 1 to 64 nodes place each one into its own translation and rotation and removes those relations, so it stays where it is drawn; the parent is kept; a node a motion constraint fixes is refused',
    run: applyTransformVisual,
    report: reportApplyTransformVisual,
  },
});
