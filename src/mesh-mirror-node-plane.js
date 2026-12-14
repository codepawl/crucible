import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import { createMeshData } from './mesh-data.js';
import { invalidField } from './field-error.js';

// A mirror plane that comes from another node (#3752): the plane passes through the reference node's world origin and is
// perpendicular to the reference's chosen local axis, like a mirror object. The mesh is carried into world space, mirrored about
// that plane with the ordinary mirror edit (so merge, bisect, clipping, UV and group options behave as they do for a plane given by
// numbers), and carried back into the mesh's own space. With a mesh node that is scaled unevenly the result is the true world
// reflection, which in the mesh's own space is a slanted reflection rather than a perpendicular one.

const AXIS_NAMES = Object.freeze(['x', 'y', 'z']);
const MATRIX_HINT = '16 finite numbers, a column-major 4x4 world matrix such as [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]';
// A scale this much smaller than the reference's largest scale cannot give a plane that means anything.
const COLLAPSED_AXIS_RATIO = 1e-6;
const COLLAPSED_VOLUME_RATIO = 1e-9;

/** The matrix as a Float64Array, or a thrown error that names `label` and what to pass. */
export function checkWorldMatrix(label, matrix) {
  if (!Array.isArray(matrix) && !ArrayBuffer.isView(matrix)) throw invalidField(label, matrix, MATRIX_HINT);
  if (matrix.length !== 16) throw invalidField(label, matrix, MATRIX_HINT);
  for (let index = 0; index < 16; index++) {
    if (typeof matrix[index] !== 'number' || !Number.isFinite(matrix[index])) throw invalidField(label, matrix, MATRIX_HINT);
  }
  return Float64Array.from(matrix);
}

function column(matrix, index) {
  return vec3.fromValues(matrix[index * 4], matrix[index * 4 + 1], matrix[index * 4 + 2]);
}

function meshInverse(label, meshWorld) {
  const columns = [0, 1, 2].map(index => vec3.length(column(meshWorld, index)));
  const volume = Math.abs(mat3.determinant(mat3.fromMat4(mat3.create(), meshWorld)));
  const inverse = mat4.invert(new Float64Array(16), meshWorld);
  if (!inverse || volume <= COLLAPSED_VOLUME_RATIO * columns[0] * columns[1] * columns[2]) {
    throw invalidField(label, Array.from(meshWorld), 'a world matrix of the mesh node that does not flatten any axis (no scale of 0), so the plane can be placed in its space');
  }
  return inverse;
}

// A right-handed orthonormal basis whose column `axisIndex` is the reference's own axis, with the others the nearest to it.
function frameRotation(referenceWorld, axisIndex, label) {
  const lengths = [0, 1, 2].map(index => vec3.length(column(referenceWorld, index)));
  const longest = Math.max(...lengths);
  if (lengths[axisIndex] === 0 || lengths[axisIndex] < COLLAPSED_AXIS_RATIO * longest) {
    throw invalidField(label, lengths[axisIndex], `a reference whose scale along its ${AXIS_NAMES[axisIndex]} axis is not 0, since that axis is the plane's normal; give it a scale above 0 or choose another axis`);
  }
  const primary = vec3.normalize(vec3.create(), column(referenceWorld, axisIndex));
  const nextIndex = (axisIndex + 1) % 3;
  const next = column(referenceWorld, nextIndex);
  vec3.scaleAndAdd(next, next, primary, -vec3.dot(next, primary));
  if (vec3.length(next) <= COLLAPSED_AXIS_RATIO * longest) {
    const helper = Math.abs(primary[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    vec3.cross(next, primary, helper);
  }
  vec3.normalize(next, next);
  const third = vec3.cross(vec3.create(), primary, next);
  const basis = [null, null, null];
  basis[axisIndex] = primary;
  basis[nextIndex] = next;
  basis[(axisIndex + 2) % 3] = third;
  const rotation = mat3.fromValues(...basis[0], ...basis[1], ...basis[2]);
  return { rotation: Array.from(quat.normalize(quat.create(), quat.fromMat3(quat.create(), rotation))), normal: primary };
}

/**
 * The mirror planes of the reference node, one per axis name, in the mesh's own space.
 * `meshWorld` and `referenceWorld` are column-major 4x4 world matrices. Each plane is `{ axis, point, normal, direction }`:
 * `point` is the reference's world origin, `normal` is the unit plane normal, and `direction` is the way a vertex moves when it
 * is reflected (the same as `normal` unless the mesh node is scaled unevenly or sheared). Reflecting p gives
 * p - 2 * dot(normal_unnormalized, p - point) * direction; for the plain case that is the ordinary reflection.
 */
export function nodeMirrorPlanes({ meshWorld, referenceWorld, axes = ['x'] }, label = 'nodeMirrorPlanes') {
  const mesh = checkWorldMatrix(`${label}.meshWorld`, meshWorld);
  const reference = checkWorldMatrix(`${label}.referenceWorld`, referenceWorld);
  const inverse = meshInverse(`${label}.meshWorld`, mesh);
  const origin = vec3.fromValues(reference[12], reference[13], reference[14]);
  const point = Array.from(vec3.transformMat4(vec3.create(), origin, inverse));
  const meshLinear = mat3.fromMat4(mat3.create(), mesh);
  const inverseLinear = mat3.fromMat4(mat3.create(), inverse);
  return axes.map(axis => {
    const axisIndex = AXIS_NAMES.indexOf(axis);
    const { normal: worldNormal, rotation } = frameRotation(reference, axisIndex, `${label}.referenceWorld`);
    const covariant = vec3.transformMat3(vec3.create(), worldNormal, mat3.transpose(mat3.create(), meshLinear));
    const direction = vec3.transformMat3(vec3.create(), worldNormal, inverseLinear);
    return {
      axis, point, normal: Array.from(vec3.normalize(vec3.create(), covariant)), direction: Array.from(direction),
      frame: { origin: Array.from(origin), rotation, stretch: vec3.length(covariant) },
    };
  });
}

function transformPositions(mesh, matrix) {
  const positions = new Float32Array(mesh.positions.length);
  const point = vec3.create();
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    vec3.set(point, mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
    vec3.transformMat4(point, point, matrix);
    positions.set(point, vertex * 3);
  }
  return createMeshData({
    positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes: mesh.attributes,
  });
}

/**
 * Runs `mirrorStep(mesh, { ...edit, axes: [axis], translation, rotation, merge })` once per axis of `edit.axes` (or `edit.axis`)
 * about the reference node's planes. `edit.planeMatrices` is `{ mesh, reference }`. Used by the mirror edit through mirrorWithOptions.
 */
export function mirrorAboutNodePlanes(mesh, edit, mirrorStep) {
  const { mesh: meshWorld, reference: referenceWorld } = edit.planeMatrices;
  const axes = edit.axes ?? [edit.axis];
  const planes = nodeMirrorPlanes({ meshWorld, referenceWorld, axes }, 'planeMatrices');
  const matrix = checkWorldMatrix('planeMatrices.mesh', meshWorld);
  const { planeMatrices, axis, ...rest } = edit;
  let current = transformPositions(mesh, matrix);
  for (const plane of planes) {
    // The merge distance is read in the mesh's own space, so it grows with the mesh node's scale along the plane's normal.
    const merge = (edit.merge ?? 0.001) * plane.frame.stretch;
    current = mirrorStep(current, { ...rest, axes: [plane.axis], translation: plane.frame.origin, rotation: plane.frame.rotation, merge });
  }
  return transformPositions(current, mat4.invert(new Float64Array(16), matrix));
}
