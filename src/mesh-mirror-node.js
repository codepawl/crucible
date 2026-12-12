import { invalidField } from './field-error.js';
import { normalizeMeshEdits } from './mesh-recipe.js';
import { mirrorWithOptions } from './mesh-mirror-options.js';
import { nodeWorldMatrix } from './node-world-matrix.js';
import { nodeMirrorPlanes } from './mesh-mirror-node-plane.js';

export { nodeMirrorPlanes };

// The mirror edit with its plane taken from another node (#3752). A scene recipe names the node with `planeNode` on a `mirror` edit
// or stack node; the plane passes through that node's world origin, perpendicular to its own `axis` (or each of `axes`). The library
// function takes the two world matrices directly.

const NODE_HINT = 'the ID of another node in this scene, such as "mirror_plane"';

/**
 * Mirrors `mesh` about the plane of a reference node and returns the new mesh.
 * `meshWorld` and `referenceWorld` are column-major 4x4 world matrices of the mesh's node and the reference node. The plane passes
 * through the reference's origin, perpendicular to its local `axis` (default x) or to each of `axes`. The other mirror options
 * (`merge`, `bisect`, `flip`, `clipping`, `mirrorU`, `mirrorV`, `mirrorGroups`, `name`) mean what they do for the `mirror` edit.
 * It reads the matrices once: call it again when the reference moves.
 */
export function mirrorMeshAboutNode(mesh, { meshWorld, referenceWorld, ...options } = {}) {
  const [edit] = normalizeMeshEdits([{ op: 'mirror', ...options, planeMatrices: { mesh: meshWorld, reference: referenceWorld } }]);
  nodeMirrorPlanes({ meshWorld, referenceWorld, axes: edit.axes ?? [edit.axis] }, 'mirrorMeshAboutNode');
  return mirrorWithOptions(mesh, edit);
}

function hasNodePlane(edits) {
  return edits.some(edit => edit?.op === 'mirror' && edit.planeNode !== undefined);
}

function resolveEdit(edit, index, recipe, nodesById, drawing, meshWorld, label) {
  const field = `${label}[${index}].planeNode`;
  const reference = typeof edit.planeNode === 'string' ? nodesById.get(edit.planeNode) : undefined;
  if (!reference) {
    throw invalidField(field, edit.planeNode, `${NODE_HINT}; this recipe has no node ${JSON.stringify(edit.planeNode)}`);
  }
  if (drawing && reference.id === drawing.id) {
    throw invalidField(field, edit.planeNode, `${NODE_HINT} other than the node that draws this mesh, since a mesh cannot mirror about itself; add an empty node for the plane`);
  }
  const referenceWorld = Array.from(nodeWorldMatrix(nodesById, reference));
  const axes = edit.axes ?? [edit.axis ?? 'x'];
  nodeMirrorPlanes({ meshWorld, referenceWorld, axes }, field);
  const { planeNode, ...rest } = edit;
  return { ...rest, planeMatrices: { mesh: meshWorld, reference: referenceWorld } };
}

function variantGeometryId(variant) {
  return typeof variant === 'string' ? variant : variant?.geometry;
}

function placementVariants(node) {
  return Array.isArray(node.instances?.place?.variants) ? node.instances.place.variants : [];
}

function drawingNodes(recipe, geometryId) {
  return (recipe.nodes ?? []).filter(node => node.geometry === geometryId || placementVariants(node).some(variant => variantGeometryId(variant) === geometryId));
}

// A mesh is built once per geometry, so a plane read from one node cannot be right for a second placement of the same mesh.
function requireSinglePlacement(drawing, geometryId) {
  const quoted = JSON.stringify(geometryId);
  if (drawing.length === 0) {
    throw invalidField(`geometries.${geometryId}`, geometryId, `a mesh that mirrors about planeNode must be drawn by a node, since the plane is read from that node's placement. Add a node whose geometry is ${quoted}, or pass the plane with center, translation and rotation instead of planeNode`);
  }
  const instanced = drawing.find(node => node.instances !== undefined);
  if (drawing.length === 1 && !instanced) return;
  const ids = drawing.map(node => JSON.stringify(node.id)).join(', ');
  const why = instanced ? `drawn by ${ids}, and node ${JSON.stringify(instanced.id)} has instances, which place it more than once` : `drawn by ${drawing.length} nodes (${ids})`;
  throw invalidField(`geometries.${geometryId}`, geometryId, `a mesh that mirrors about planeNode must be placed once, since the mesh is built once and one plane cannot fit every placement; geometry ${quoted} is ${why}. Give each node its own geometry (a copy of this mesh), or pass the plane with center, translation and rotation instead of planeNode`);
}

// Every place a recipe names a geometry by ID is an object with a `geometry` field (a join, a boolean cutter, a target, a cap, an
// instances surface or variant) or the `source` of a fragment or dented geometry. One walk over the records finds all of them, so
// a reference kind added later with a `geometry` field is covered without a new list. The one other form is a field expression of
// `instances` (where, density, variant, rotation, size) that reads a surface by its bare geometry ID: `{ nearest: { surface } }` or
// `{ raycast: { surface } }`. Only those two keys count, so a label or property that happens to equal the ID is not a reference.
const SURFACE_READERS = ['nearest', 'raycast'];

function readsSurface(value, geometryId) {
  return SURFACE_READERS.some(reader => value[reader]?.surface === geometryId);
}

function namesGeometry(value, geometryId) {
  if (Array.isArray(value)) return value.some(item => namesGeometry(item, geometryId));
  if (value === null || typeof value !== 'object') return false;
  return value.geometry === geometryId || readsSurface(value, geometryId) || Object.values(value).some(item => namesGeometry(item, geometryId));
}

function geometryReferrers(recipe, geometryId) {
  const fromGeometries = (recipe.geometries ?? [])
    .filter(definition => definition?.id !== geometryId)
    .filter(definition => namesGeometry(definition, geometryId) || ((definition.type === 'fragment' || definition.type === 'dented') && definition.source === geometryId))
    .map(definition => `geometry ${JSON.stringify(definition.id)}`);
  const fromNodes = (recipe.nodes ?? [])
    .filter(node => namesGeometry(node.instances, geometryId))
    .map(node => `node ${JSON.stringify(node.id)} (instances)`);
  return [...fromGeometries, ...fromNodes];
}

// The mesh is built once, in the placement of its own node, so another geometry that joins, cuts with, fragments or scatters on it
// would read a plane meant for a different place.
function requireNotReferenced(recipe, geometryId) {
  const referrers = geometryReferrers(recipe, geometryId);
  if (referrers.length === 0) return;
  const quoted = JSON.stringify(geometryId);
  throw invalidField(`geometries.${geometryId}`, geometryId, `a mesh that mirrors about planeNode cannot be used by another geometry, since it is built once for the placement of the node that draws it; geometry ${quoted} is used by ${referrers.join(', ')}. Put the mirror with planeNode on the geometry the node draws (after the join or cut), or pass the plane with center, translation and rotation instead of planeNode`);
}

/**
 * The mirror edits of a mesh with each `planeNode` replaced by the two world matrices the mirror needs. `geometryId` is the
 * geometry the edits belong to; the one node that draws it is the mesh's node. A geometry drawn by no node, by several, or
 * placed more than once by `instances` is refused, because one built mesh cannot take a different plane for each.
 */
export function resolveMirrorNodeEdits(edits, recipe = {}, geometryId, label = 'edits') {
  if (!hasNodePlane(edits)) return edits;
  const nodesById = new Map((recipe.nodes ?? []).map(node => [node.id, node]));
  const placements = drawingNodes(recipe, geometryId);
  if (geometryId !== undefined) {
    requireSinglePlacement(placements, geometryId);
    requireNotReferenced(recipe, geometryId);
  }
  const [drawing] = placements;
  const meshWorld = drawing ? Array.from(nodeWorldMatrix(nodesById, drawing)) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return edits.map((edit, index) => (edit?.op === 'mirror' && edit.planeNode !== undefined ? resolveEdit(edit, index, recipe, nodesById, drawing, meshWorld, label) : edit));
}

/** A string that changes when a node a mirror names, or the node that draws the mesh, moves: part of the mesh's cache key. */
export function mirrorNodeDependencies(meshDefinition, recipe) {
  const all = [...(meshDefinition.edits ?? []), ...(meshDefinition.stack ?? [])];
  if (!hasNodePlane(all) || !recipe) return '';
  return JSON.stringify([
    resolveMirrorNodeEdits(meshDefinition.edits ?? [], recipe, meshDefinition.id, 'edits'),
    resolveMirrorNodeEdits(meshDefinition.stack ?? [], recipe, meshDefinition.id, 'stack'),
  ]);
}
