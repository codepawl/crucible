// The first paint stroke on an object that has no UVs (#4119): the object is unwrapped in the same scene change as the stroke,
// so a primitive can be painted at once and one undo removes the stroke and the unwrap together.
import { CONVERTIBLE_PRIMITIVES, planOwnMesh, uniqueGeometryId } from './studio-own-mesh.js';

// The unwrap the UV tab calls Angle Unwrap: it works for any mesh, cuts its own seams and gives the same UVs for the same mesh.
export const AUTO_UNWRAP_EDIT = Object.freeze({ op: 'uv_unwrap', method: 'angle_based', seams: Object.freeze({ angle: 60 }), margin: 0.02 });
// A unit sphere with 20,000 faces unwraps in under a second; 80,000 faces take about eight, too long to hide inside one stroke.
export const AUTO_UNWRAP_MAX_TRIANGLES = 25000;

const NO_UVS_NOTICE = 'This object has no UVs, so a stroke has nowhere to be saved. Add UVs first (UV tab, or a uv_project edit), then paint again.';

/** The refusal for an object with no UVs that the first stroke cannot unwrap. `reason` says why, `fix` what to do. */
export function noUvsRefusal(reason, fix = 'Add UVs first (UV tab, or a uv_project edit), then paint again.') {
  return { ok: false, message: `This object has no UVs, so a stroke has nowhere to be saved. ${reason} ${fix}`.replace('  ', ' ') };
}

// A shape becomes the mesh of its own description with its bevel kept, so the surface the stroke was dragged on does not move.
function planUnwrapGeometry(recipe, nodeId) {
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  const spec = recipe.geometries.find(candidate => candidate.id === node.geometry);
  if (!CONVERTIBLE_PRIMITIVES.has(spec.type)) return planOwnMesh(recipe, nodeId);
  const { id: _id, ...base } = structuredClone(spec);
  const ownId = uniqueGeometryId(recipe, `${spec.id}-mesh`);
  const shared = recipe.nodes.some(candidate => candidate.id !== nodeId && candidate.geometry === spec.id);
  const operations = [{ type: 'add-geometry', geometry: { id: ownId, type: 'mesh', base } }, { type: 'set-node', id: nodeId, geometry: ownId }];
  if (!shared) operations.push({ type: 'remove-geometry', id: spec.id });
  return { operations, geometryId: ownId };
}

/**
 * The scene operations that unwrap `nodeId` and then add one stroke, from `planStroke` (the stroke plan made as if the object had
 * UVs), or `{ ok: false, message }` when the object is too big or is not a mesh the unwrap can edit. Nothing is unwrapped for a stroke
 * the paint node would refuse anyway.
 */
export function planUnwrapForStroke(recipe, nodeId, planStroke, { triangleCount }) {
  if (!planStroke.ok) return planStroke;
  if (triangleCount > AUTO_UNWRAP_MAX_TRIANGLES) {
    return noUvsRefusal(`It has ${triangleCount} triangles, more than the ${AUTO_UNWRAP_MAX_TRIANGLES} that can be unwrapped with a stroke.`, 'Add UVs in the UV tab, or lower its detail, then paint again.');
  }
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  let own;
  try {
    own = planUnwrapGeometry(recipe, nodeId);
  } catch {
    return { ok: false, message: NO_UVS_NOTICE };
  }
  const unwrap = { type: 'edit-mesh', geometry: own.geometryId, edits: [{ ...AUTO_UNWRAP_EDIT, seams: { ...AUTO_UNWRAP_EDIT.seams } }] };
  return { ...planStroke, unwrapped: node.label ?? node.id, operations: [...own.operations, unwrap, ...planStroke.operations] };
}
