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

/**
 * The mirror edits of a mesh with each `planeNode` replaced by the two world matrices the mirror needs. `geometryId` is the
 * geometry the edits belong to; the first node that draws it is the mesh's node (an identity matrix when none does).
 */
export function resolveMirrorNodeEdits(edits, recipe = {}, geometryId, label = 'edits') {
  if (!hasNodePlane(edits)) return edits;
  const nodesById = new Map((recipe.nodes ?? []).map(node => [node.id, node]));
  const drawing = (recipe.nodes ?? []).find(node => node.geometry === geometryId);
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
