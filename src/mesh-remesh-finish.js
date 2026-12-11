import { createMeshData, meshBounds } from './mesh-data.js';
import { decimateMesh } from './mesh-decimate.js';
import { remeshMesh } from './mesh-remesh.js';
import { createSurfaceProjector, relaxTangentially, vertexNeighbours } from './mesh-retopo.js';
import { signedVolume } from './mesh-surface-distance.js';
import { requireFiniteInRange } from './modeling-limits.js';
import { checkRemoveDisconnected, removeDisconnectedPieces, REMOVE_DISCONNECTED_FIELDS } from './mesh-remove-disconnected.js';

// Finishing options of the remesh edit, applied after the grid surface is built, in this order: `removeDisconnected` drops loose
// pieces below `threshold` of the largest, `relaxIterations` evens out the
// quads, `adaptivity` merges flat regions into fewer faces, `preserveVolume` rescales the result to the volume of the input.
// Each is deterministic and bounded; with none set the result is the plain `remeshMesh` result.

export const MAX_REMESH_RELAX_ITERATIONS = 8;
export const MAX_REMESH_ADAPTIVITY = 1;
// The fields `remesh` takes beyond the core list in mesh-operations.js, so the core bundle does not carry their names.
export const REMESH_FINISH_FIELDS = Object.freeze(['relaxIterations', 'adaptivity', 'preserveVolume', ...REMOVE_DISCONNECTED_FIELDS]);
// Adaptivity 1 merges neighbouring faces whose normals differ by up to this many degrees.
export const ADAPTIVITY_MAX_ANGLE_DEGREES = 15;
const ADAPTIVITY_LADDER_STEP_DEGREES = 1.5;

function checkFinishOptions(options) {
  const { relaxIterations = 0, adaptivity = 0, preserveVolume = false, mode = 'voxel' } = options;
  checkRemoveDisconnected(options);
  requireFiniteInRange('remesh', 'relaxIterations', relaxIterations, 0, MAX_REMESH_RELAX_ITERATIONS, true);
  requireFiniteInRange('remesh', 'adaptivity', adaptivity, 0, MAX_REMESH_ADAPTIVITY);
  if (typeof preserveVolume !== 'boolean') throw new TypeError('remesh: preserveVolume must be true or false.');
  if (preserveVolume && mode === 'soup') {
    throw new RangeError('remesh: preserveVolume needs a closed input mesh, and soup mode takes open ones; use another mode or leave preserveVolume off.');
  }
}

function relaxOntoSource(quads, source, iterations) {
  const neighbours = vertexNeighbours(quads);
  const projectOnto = createSurfaceProjector(source);
  let positions = quads.positions;
  for (let pass = 0; pass < iterations; pass++) {
    positions = projectOnto(relaxTangentially(quads, positions, neighbours));
  }
  return createMeshData({ positions, faceOffsets: quads.faceOffsets, cornerVertices: quads.cornerVertices });
}

// A merge at one angle can be refused for a region (its outline is not a simple polygon) while a smaller angle merges it, so
// the angles are tried on a fixed ladder up to the limit and the result with the fewest faces wins. A higher limit tries a
// superset of the angles, so the face count never goes up with adaptivity.
function mergeFlatFaces(mesh, limitDegrees) {
  let best = mesh;
  for (let angle = ADAPTIVITY_LADDER_STEP_DEGREES; angle <= limitDegrees + 1e-9; angle += ADAPTIVITY_LADDER_STEP_DEGREES) {
    const merged = decimateMesh(mesh, { mode: 'planar', angleLimit: angle }).mesh;
    if (merged.faceCount < best.faceCount) best = merged;
  }
  return best;
}

function scaleToVolume(mesh, targetVolume) {
  const current = signedVolume(mesh);
  if (!(current > 0) || !(targetVolume > 0)) {
    throw new RangeError('remesh: preserveVolume needs an outward-facing mesh with volume; run flip_normals first or leave preserveVolume off.');
  }
  const scale = Math.cbrt(targetVolume / current);
  const bounds = meshBounds(mesh);
  const center = bounds.min.map((value, axis) => (value + bounds.max[axis]) / 2);
  const positions = Float32Array.from(mesh.positions);
  for (let vertex = 0; vertex < positions.length / 3; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      positions[vertex * 3 + axis] = center[axis] + (positions[vertex * 3 + axis] - center[axis]) * scale;
    }
  }
  return createMeshData({ positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices });
}

/**
 * `remeshMesh` plus the finishing options `relaxIterations` (0 to 8 relax-and-project passes), `adaptivity` (0 to 1, merges flat
 * faces: 1 joins faces within 15 degrees) and `preserveVolume` (rescales about the centre of the bounds so the volume equals the
 * input volume). Returns the `remeshMesh` result with the faces `after` finishing.
 */
export function remeshWithFinish(mesh, options) {
  checkFinishOptions(options ?? {});
  const { relaxIterations = 0, adaptivity = 0, preserveVolume = false } = options;
  const outcome = remeshMesh(mesh, options);
  let result = outcome.mesh;
  if (options.removeDisconnected) result = removeDisconnectedPieces(result, options.threshold);
  if (relaxIterations > 0) result = relaxOntoSource(result, mesh, relaxIterations);
  if (adaptivity > 0) {
    result = mergeFlatFaces(result, adaptivity * ADAPTIVITY_MAX_ANGLE_DEGREES);
  }
  if (preserveVolume) result = scaleToVolume(result, signedVolume(mesh));
  return { ...outcome, mesh: result };
}
