import { mat3, mat4, vec3 } from 'gl-matrix';

// The geometry_attribute motion constraint reads one element of a target node's render geometry. A point is a render
// vertex and a face is a render triangle, in the order of the geometry's `positions` and `indices`, so a box with hard
// edges has 24 points and 12 faces. The element frame is in the target's local space: +z is the normal, +x runs along the
// first triangle edge (or a stable tangent for a point) and +y completes the right-handed frame.

export const GEOMETRY_ATTRIBUTE_DOMAINS = Object.freeze(['point', 'face']);
export const GEOMETRY_ATTRIBUTE_CHANNELS = Object.freeze(['position', 'rotation', 'scale']);
export const GEOMETRY_ATTRIBUTE_MIXES = Object.freeze(['replace', 'before', 'after']);
export const MAX_GEOMETRY_ELEMENT_INDEX = 1_000_000;
const NEAR_ZERO = 1e-12;

function elementCount(geometry, domain) {
  return domain === 'point' ? geometry.positions.length / 3 : Math.floor((geometry.indices?.length ?? 0) / 3);
}

function vectorAttributeOf(geometry, attribute, label) {
  const vectors = geometry.vertexVectors?.[attribute];
  if (!vectors) {
    const known = Object.keys(geometry.vertexVectors ?? {});
    throw new RangeError(`${label} attribute ${JSON.stringify(attribute)} is not a vector of the target mesh (known vectors: ${known.join(', ') || 'none'}); leave attribute out to use the element position.`);
  }
  return vectors;
}

/** Check the element the constraint names exists on the built geometry. Throws an error that says what to pass instead. */
export function checkGeometryElement(geometry, constraint, label) {
  if (!geometry?.positions?.length) throw new RangeError(`${label} target ${JSON.stringify(constraint.target)} draws no mesh; pass a node that has a geometry.`);
  const count = elementCount(geometry, constraint.domain);
  if (constraint.index >= count) {
    throw new RangeError(`${label} index ${constraint.index} is outside the ${count} ${constraint.domain}${count === 1 ? '' : 's'} of ${JSON.stringify(constraint.target)}; pass an index from 0 to ${count - 1}.`);
  }
  if (constraint.attribute !== undefined) {
    if (constraint.domain !== 'point') throw new RangeError(`${label} attribute is read on the point domain; pass domain "point" or leave attribute out.`);
    vectorAttributeOf(geometry, constraint.attribute, label);
  }
}

function pointOf(geometry, vertex) {
  return vec3.fromValues(geometry.positions[vertex * 3], geometry.positions[vertex * 3 + 1], geometry.positions[vertex * 3 + 2]);
}

function stableTangent(normal) {
  const reference = Math.abs(normal[1]) > 0.9 ? vec3.fromValues(1, 0, 0) : vec3.fromValues(0, 1, 0);
  const along = vec3.scaleAndAdd(vec3.create(), reference, normal, -vec3.dot(reference, normal));
  return vec3.normalize(along, along);
}

function faceElement(geometry, face) {
  const [first, second, third] = [0, 1, 2].map(corner => pointOf(geometry, geometry.indices[face * 3 + corner]));
  const edge = vec3.subtract(vec3.create(), second, first);
  const other = vec3.subtract(vec3.create(), third, first);
  const cross = vec3.cross(vec3.create(), edge, other);
  const doubleArea = vec3.length(cross);
  const normal = doubleArea < NEAR_ZERO ? vec3.fromValues(0, 1, 0) : vec3.scale(cross, cross, 1 / doubleArea);
  const tangent = vec3.length(edge) < NEAR_ZERO ? stableTangent(normal) : vec3.normalize(edge, edge);
  const sum = vec3.add(vec3.create(), vec3.add(vec3.create(), first, second), third);
  return { position: vec3.scale(sum, sum, 1 / 3), normal, tangent, size: Math.sqrt(doubleArea / 2) };
}

function pointElement(geometry, vertex, attribute) {
  const stored = geometry.normals
    ? vec3.fromValues(geometry.normals[vertex * 3], geometry.normals[vertex * 3 + 1], geometry.normals[vertex * 3 + 2])
    : vec3.fromValues(0, 1, 0);
  const normal = vec3.length(stored) < NEAR_ZERO ? vec3.fromValues(0, 1, 0) : vec3.normalize(stored, stored);
  const vectors = attribute === undefined ? null : vectorAttributeOf(geometry, attribute, 'geometry_attribute');
  const position = vectors ? vec3.fromValues(vectors[vertex * 3], vectors[vertex * 3 + 1], vectors[vertex * 3 + 2]) : pointOf(geometry, vertex);
  return { position, normal, tangent: stableTangent(normal), size: 1 };
}

/** The element's frame in target-local space: { position, normal, tangent, size }. `size` is sqrt(area) for a face and 1 for a point. */
export function geometryElementFrame(geometry, constraint) {
  return constraint.domain === 'face'
    ? faceElement(geometry, constraint.index)
    : pointElement(geometry, constraint.index, constraint.attribute);
}

function orthonormalBasis(normal, tangent) {
  const z = vec3.normalize(vec3.create(), normal);
  const along = vec3.scaleAndAdd(vec3.create(), tangent, z, -vec3.dot(tangent, z));
  const x = vec3.length(along) < NEAR_ZERO ? stableTangent(z) : vec3.normalize(along, along);
  return { x, y: vec3.cross(vec3.create(), z, x), z };
}

/**
 * The matrix the element gives its owner: translation, rotation and uniform scale as the `apply` list asks, identity for
 * the channels it leaves out. With `targetMatrix` the element is placed in world space, otherwise it stays in the
 * target's local space.
 */
export function geometryElementMatrix(element, apply, targetMatrix) {
  let { position, normal, tangent } = element;
  let size = element.size;
  if (targetMatrix) {
    const normalMatrix = mat3.normalFromMat4(mat3.create(), targetMatrix) ?? mat3.create();
    position = vec3.transformMat4(vec3.create(), position, targetMatrix);
    normal = vec3.transformMat3(vec3.create(), normal, normalMatrix);
    tangent = vec3.transformMat3(vec3.create(), tangent, mat3.fromMat4(mat3.create(), targetMatrix));
    size *= Math.cbrt(Math.abs(mat4.determinant(targetMatrix)));
  }
  const basis = apply.includes('rotation') ? orthonormalBasis(normal, tangent) : { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const scale = apply.includes('scale') ? Math.max(size, 1e-6) : 1;
  const matrix = mat4.fromValues(...basis.x, 0, ...basis.y, 0, ...basis.z, 0, 0, 0, 0, 1);
  for (const column of [0, 4, 8]) {
    for (let row = 0; row < 3; row++) matrix[column + row] *= scale;
  }
  if (apply.includes('position')) matrix.set(position, 12);
  return matrix;
}
