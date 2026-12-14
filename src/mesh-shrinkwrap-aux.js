import { invalidField } from './field-error.js';
import { createMeshQueryIndex } from './mesh-query.js';
import { triangulatedSurface } from './mesh-surface-distance.js';
import { vertexGroupWeights } from './mesh-data.js';
import { selectedVertices, withPositions } from './mesh-field-edits.js';
import { MAX_SHRINKWRAP_TRIANGLE_TESTS } from './mesh-operations.js';
import { normalizeMeshEdits } from './mesh-recipe.js';
import { isCulled, projectionNormals, projectVertex } from './mesh-projection-options.js';
import { wrappedPoint } from './mesh-shrinkwrap.js';

// Shrinkwrap with an auxiliary target (#3752), library only and loaded on demand (`loadShrinkwrapAux`). In "project"
// mode each vertex casts its ray against the target and against the auxiliary target and the nearer hit wins, for each
// direction the edit casts (`positive`, `negative`) and across `cull` skips. A tie goes to the target. The nearest
// modes refuse the auxiliary target: the nearer of two closest points is a different edit, not built.

const PLACEMENT_FIELDS = Object.freeze(['translation', 'rotation', 'scale']);

function requireSurfaceMesh(mesh, field) {
  const looksLikeMesh = mesh && typeof mesh === 'object' && Number.isInteger(mesh.vertexCount) && Number.isInteger(mesh.faceCount) && mesh.positions instanceof Float32Array;
  if (!looksLikeMesh || mesh.faceCount === 0) {
    throw invalidField(field, mesh, 'a MeshData with at least one face, such as the result of createMeshData; place it in the mesh\'s space with transformMesh first', TypeError);
  }
}

function normalizeOptions(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw invalidField('options', options, 'an object such as { mode: "project", axis: "z", negative: true }', TypeError);
  }
  if (options.mode !== 'project') {
    throw invalidField('auxTarget', 'an auxiliary target', `mode "project": the auxiliary target only applies to project mode (got mode ${JSON.stringify(options.mode ?? 'nearest')}); pass mode: "project" with an axis or a direction, or leave the auxiliary target out`);
  }
  for (const field of ['target', 'auxTarget', ...PLACEMENT_FIELDS]) {
    if (options[field] !== undefined) throw invalidField(field, options[field], `left out of the options: pass the target and the auxiliary target as arguments, already placed in the mesh's space with transformMesh`);
  }
  return normalizeMeshEdits([{ op: 'shrinkwrap', target: { type: 'box' }, ...options }])[0];
}

// One index that answers a ray against both surfaces, so the cull skips and the two directions of projectVertex work unchanged.
function pairedIndex(targetIndex, auxIndex, cull) {
  return {
    project(query) {
      const onTarget = targetIndex.project(query);
      const auxQuery = { ...query, maxTriangleTests: query.maxTriangleTests - onTarget.triangleTests };
      if (auxQuery.maxTriangleTests <= 0) throw invalidField('select', 'a selection that needs too many triangle tests', 'fewer faces or simpler targets, such as a smaller select');
      const onAux = auxIndex.project(auxQuery);
      const triangleTests = onTarget.triangleTests + onAux.triangleTests;
      const auxWins = onAux.hit && (!onTarget.hit || onAux.hit.distance < onTarget.hit.distance || (onAux.hit.distance === onTarget.hit.distance && isCulled(cull, onTarget.hit.normal, query.direction) && !isCulled(cull, onAux.hit.normal, query.direction)));
      if (auxWins) return { hit: { ...onAux.hit, source: 'aux' }, triangleTests };
      return { hit: onTarget.hit ? { ...onTarget.hit, source: 'target' } : null, triangleTests };
    },
  };
}

function indexOf(mesh) {
  const surface = triangulatedSurface(mesh);
  return createMeshQueryIndex({ positions: new Float32Array(surface.positions), indices: surface.indices });
}

/**
 * Project the selected vertices of `mesh` onto `target` and `auxTarget` (MeshData in the mesh's space), the nearer hit
 * winning. `options` are the fields of a shrinkwrap edit (mode must be "project"; `select`, `axis` or `direction`,
 * `positive`, `negative`, `cull`, `wrapMode`, `offset`, `maxDistance`, `onMiss`, `group`). Returns the new mesh, the
 * moved and missed counts and `report` { onTarget, onAuxTarget, missed }. Inputs are not changed.
 */
export function shrinkwrapWithAuxTarget(mesh, target, auxTarget, options) {
  requireSurfaceMesh(mesh, 'mesh');
  requireSurfaceMesh(target, 'target');
  requireSurfaceMesh(auxTarget, 'auxTarget');
  const edit = normalizeOptions(options);
  const weights = edit.group === undefined ? null : vertexGroupWeights(mesh, edit.group);
  const flags = selectedVertices(mesh, edit.select);
  const sourceNormals = projectionNormals(mesh, edit);
  const targetIndex = indexOf(target);
  let auxIndex = null;
  const positions = new Float32Array(mesh.positions);
  const report = { onTarget: 0, onAuxTarget: 0, missed: 0 };
  let triangleTests = 0;
  try {
    auxIndex = indexOf(auxTarget);
    const paired = pairedIndex(targetIndex, auxIndex, edit.cull);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      if (!flags[vertex]) continue;
      const weight = weights ? weights[vertex] : 1;
      if (!(weight > 0)) continue;
      const remainingTests = MAX_SHRINKWRAP_TRIANGLE_TESTS - triangleTests;
      if (remainingTests <= 0) throw invalidField('select', 'a selection that needs too many triangle tests', 'fewer faces or simpler targets, such as a smaller select');
      const origin = Array.from(mesh.positions.subarray(vertex * 3, vertex * 3 + 3));
      const found = projectVertex(paired, origin, vertex, edit, sourceNormals, remainingTests);
      triangleTests += found.triangleTests;
      if (!found.hit) {
        report.missed++;
        if (edit.onMiss === 'error') throw invalidField('onMiss', edit.onMiss, `"keep", such as onMiss "keep", to leave vertices that find no surface in place (vertex ${vertex} hit neither the target nor the auxiliary target); or raise maxDistance, or change the direction`);
        continue;
      }
      if (found.hit.source === 'aux') report.onAuxTarget++;
      else report.onTarget++;
      const destination = wrappedPoint(origin, found.hit, edit);
      for (let axis = 0; axis < 3; axis++) positions[vertex * 3 + axis] = origin[axis] + (destination[axis] - origin[axis]) * weight;
    }
  } finally {
    targetIndex.dispose();
    auxIndex?.dispose();
  }
  return { mesh: withPositions(mesh, positions), movedVertices: report.onTarget + report.onAuxTarget, missedVertices: report.missed, report };
}
