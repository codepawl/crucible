import { attributeTools, isRotationData, markRotationData } from './mesh-attribute-tools.js';
import { buildPointTree } from './point-kd-tree.js';
import { requireWholeSeed, seededRandom } from './seeded-random.js';

// Sampling an attribute from another mesh, rotations stored as data, and seeded random attributes (#3885).
//
// A rotation is a unit quaternion [x, y, z, w] of four floats per element, stored like a colour (a Float32Array of size 4),
// so listAttributes reports it as `color`; the functions here take its name and read it as a rotation. Euler angles are in
// radians in the XYZ order (the matrix is Rx * Ry * Rz), axis-angle angles in radians. Matrices are column-major 4x4 (16 numbers).

export const RANDOM_ATTRIBUTE_TYPES = Object.freeze(['float', 'float2', 'float3', 'color', 'int', 'bool', 'rotation']);
const SIZE_OF_TYPE = Object.freeze({ float: 1, float2: 2, float3: 3, color: 4, int: 1, bool: 1, rotation: 4 });
const IDENTITY_ROTATION = Object.freeze([0, 0, 0, 1]);
const MINIMUM_LENGTH = 1e-12;
const INT_RANGE = 2 ** 31;

function getAttribute(...args) {
  return attributeTools().getAttribute(...args);
}

function removeAttribute(...args) {
  return attributeTools().removeAttribute(...args);
}

function sourceLists(...args) {
  return attributeTools().sourceLists(...args);
}

function setAttribute(...args) {
  return attributeTools().setAttribute(...args);
}

function setRotationData(mesh, { name, domain, values }) {
  const stored = setAttribute(mesh, { name, domain, type: 'color', values });
  markRotationData(getAttribute(stored, name, domain).data);
  return stored;
}

function requireDomain(domain, label) {
  const { DOMAINS } = attributeTools();
  if (!DOMAINS.includes(domain)) throw new TypeError(`${label} must be one of ${attributeTools().DOMAINS.join(', ')}; got ${JSON.stringify(domain)}.`);
  return domain;
}

function domainCount(mesh, domain) {
  if (domain === 'point') return mesh.vertexCount;
  if (domain === 'edge') return mesh.edgeCount;
  if (domain === 'face') return mesh.faceCount;
  return mesh.cornerCount;
}

function requireRoom(mesh, domain, label) {
  const count = domainCount(mesh, domain);
  const limit = attributeTools().MAX_ATTRIBUTE_ELEMENTS;
  if (count > limit) throw new RangeError(`${label}: a ${domain} domain of ${count} elements is over the limit of ${limit}; split the mesh first.`);
  return count;
}

// ---------------------------------------------------------------------------------------------------------------
// Rotation maths on plain arrays.

function requireNumbers(values, length, label) {
  if (!Array.isArray(values) && !ArrayBuffer.isView(values)) throw new TypeError(`${label} must be an array of ${length} numbers.`);
  if (values.length !== length) throw new RangeError(`${label} needs ${length} numbers, got ${values.length}.`);
  for (let index = 0; index < length; index++) {
    if (!Number.isFinite(values[index])) throw new RangeError(`${label} must hold finite numbers, got ${values[index]} at position ${index}.`);
  }
}

function normalizeQuaternion(x, y, z, w, label) {
  const length = Math.hypot(x, y, z, w);
  if (length < MINIMUM_LENGTH) throw new RangeError(`${label} is the zero quaternion, which holds no orientation; pass a quaternion with a nonzero length such as [0, 0, 0, 1].`);
  return [x / length, y / length, z / length, w / length];
}

/** A unit quaternion [x, y, z, w] from `quaternion` of any nonzero length. */
export function normalizeRotation(quaternion) {
  requireNumbers(quaternion, 4, 'quaternion');
  return normalizeQuaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3], 'quaternion');
}

/** The rotation of Euler angles [x, y, z] in radians, XYZ order. */
export function quaternionFromEuler(euler) {
  requireNumbers(euler, 3, 'euler');
  const [sx, cx, sy, cy, sz, cz] = [Math.sin(euler[0] / 2), Math.cos(euler[0] / 2), Math.sin(euler[1] / 2), Math.cos(euler[1] / 2), Math.sin(euler[2] / 2), Math.cos(euler[2] / 2)];
  return normalizeQuaternion(sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz, 'euler');
}

/** Euler angles [x, y, z] in radians, XYZ order, of a quaternion. At a gimbal pole z is 0. */
export function eulerFromQuaternion(quaternion) {
  const [x, y, z, w] = normalizeRotation(quaternion);
  const m11 = 1 - 2 * (y * y + z * z);
  const m12 = 2 * (x * y - z * w);
  const m13 = 2 * (x * z + y * w);
  const m23 = 2 * (y * z - x * w);
  const m33 = 1 - 2 * (x * x + y * y);
  const pitch = Math.asin(Math.max(-1, Math.min(1, m13)));
  if (Math.abs(m13) < 0.9999999) return [Math.atan2(-m23, m33), pitch, Math.atan2(-m12, m11)];
  return [Math.atan2(2 * (y * z + x * w), 1 - 2 * (x * x + z * z)), pitch, 0];
}

/** The rotation by `angle` radians around `axis` (any nonzero length). */
export function quaternionFromAxisAngle(axis, angle) {
  requireNumbers(axis, 3, 'axis');
  if (!Number.isFinite(angle)) throw new RangeError(`angle must be a finite number of radians, got ${angle}.`);
  const length = Math.hypot(axis[0], axis[1], axis[2]);
  if (length < MINIMUM_LENGTH) throw new RangeError('axis has no length; pass a direction such as [0, 1, 0].');
  const sine = Math.sin(angle / 2) / length;
  return normalizeQuaternion(axis[0] * sine, axis[1] * sine, axis[2] * sine, Math.cos(angle / 2), 'axis and angle');
}

/** { axis, angle } of a quaternion, the angle from 0 to pi radians. The identity has no axis and answers [1, 0, 0]. */
export function axisAngleFromQuaternion(quaternion) {
  const unit = normalizeRotation(quaternion);
  const sign = unit[3] < 0 ? -1 : 1;
  const sine = Math.hypot(unit[0], unit[1], unit[2]);
  const angle = 2 * Math.atan2(sine, unit[3] * sign);
  if (sine < MINIMUM_LENGTH) return { axis: [1, 0, 0], angle: 0 };
  return { axis: [sign * unit[0] / sine, sign * unit[1] / sine, sign * unit[2] / sine], angle };
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function quaternionFromBasis(xAxis, yAxis, zAxis) {
  const [m11, m21, m31] = xAxis;
  const [m12, m22, m32] = yAxis;
  const [m13, m23, m33] = zAxis;
  const trace = m11 + m22 + m33;
  if (trace > 0) {
    const scale = Math.sqrt(trace + 1) * 2;
    return [(m32 - m23) / scale, (m13 - m31) / scale, (m21 - m12) / scale, scale / 4];
  }
  if (m11 > m22 && m11 > m33) {
    const scale = Math.sqrt(1 + m11 - m22 - m33) * 2;
    return [scale / 4, (m12 + m21) / scale, (m13 + m31) / scale, (m32 - m23) / scale];
  }
  if (m22 > m33) {
    const scale = Math.sqrt(1 + m22 - m11 - m33) * 2;
    return [(m12 + m21) / scale, scale / 4, (m23 + m32) / scale, (m13 - m31) / scale];
  }
  const scale = Math.sqrt(1 + m33 - m11 - m22) * 2;
  return [(m13 + m31) / scale, (m23 + m32) / scale, scale / 4, (m21 - m12) / scale];
}

/** The rotation that turns +z to `normal` and +x to the part of `tangent` across the normal; y follows by the right-hand rule. */
export function rotationFromNormalAndTangent(normal, tangent) {
  requireNumbers(normal, 3, 'normal');
  requireNumbers(tangent, 3, 'tangent');
  const normalLength = Math.hypot(...normal);
  if (normalLength < MINIMUM_LENGTH) throw new RangeError('normal has no length; pass a direction such as [0, 0, 1].');
  const zAxis = normal.map(value => value / normalLength);
  const along = dot(tangent, zAxis);
  const across = [tangent[0] - zAxis[0] * along, tangent[1] - zAxis[1] * along, tangent[2] - zAxis[2] * along];
  const acrossLength = Math.hypot(...across);
  if (acrossLength < MINIMUM_LENGTH * Math.max(1, Math.hypot(...tangent))) {
    throw new RangeError('tangent has no length across the normal (it is zero or runs along the normal); pass a tangent that points sideways, such as [1, 0, 0] for the normal [0, 0, 1].');
  }
  const xAxis = across.map(value => value / acrossLength);
  return normalizeQuaternion(...quaternionFromBasis(xAxis, cross(zAxis, xAxis), zAxis), 'normal and tangent');
}

// ---------------------------------------------------------------------------------------------------------------
// Rotation attributes.

/**
 * A copy of the mesh with rotation attribute `name` on `domain`. Pass `values` (count x 4 numbers, quaternions), `eulers`
 * (count x 3 numbers, radians) or `value` (one quaternion for every element). Every quaternion is normalised on write.
 */
export function setRotationAttribute(mesh, { name, domain, values, eulers, value }) {
  requireDomain(domain, 'domain');
  const count = requireRoom(mesh, domain, 'setRotationAttribute');
  const given = [values, eulers, value].filter(entry => entry !== undefined).length;
  if (given !== 1) throw new TypeError(`setRotationAttribute ${name} needs exactly one of values (${count * 4} numbers), eulers (${count * 3} numbers) or value (one quaternion).`);
  const data = new Float32Array(count * 4);
  if (value !== undefined) {
    const constant = normalizeRotation(value);
    for (let element = 0; element < count; element++) data.set(constant, element * 4);
  } else if (eulers !== undefined) {
    requireNumbers(eulers, count * 3, `eulers for ${name}`);
    for (let element = 0; element < count; element++) data.set(quaternionFromEuler(eulers.slice(element * 3, element * 3 + 3)), element * 4);
  } else {
    requireNumbers(values, count * 4, `values for ${name}`);
    for (let element = 0; element < count; element++) {
      data.set(normalizeQuaternion(values[element * 4], values[element * 4 + 1], values[element * 4 + 2], values[element * 4 + 3], `rotation ${element} of ${name}`), element * 4);
    }
  }
  return setRotationData(mesh, { name, domain, values: data });
}

function blendedRotation(rows, sources) {
  if (sources.length === 0) return IDENTITY_ROTATION;
  const sum = [0, 0, 0, 0];
  const reference = sources[0] * 4;
  for (const source of sources) {
    const base = source * 4;
    const sign = rows[base] * rows[reference] + rows[base + 1] * rows[reference + 1] + rows[base + 2] * rows[reference + 2] + rows[base + 3] * rows[reference + 3] < 0 ? -1 : 1;
    for (let channel = 0; channel < 4; channel++) sum[channel] += sign * rows[base + channel];
  }
  if (Math.hypot(...sum) < MINIMUM_LENGTH) return Array.from(rows.subarray(reference, reference + 4));
  return normalizeQuaternion(...sum, 'blend');
}

/**
 * A copy with rotation attribute `name` moved to `domain`. Each target element blends the rotations of the source elements
 * the same way `convertAttribute` collects them: a sum with each quaternion flipped to the side of the first one (q and -q
 * are one rotation), then normalised. An element nothing reaches gets the identity [0, 0, 0, 1]. `from` names the source domain.
 */
export function convertRotationAttribute(mesh, name, { domain, from }) {
  const source = getAttribute(mesh, name, from);
  if (source.size !== 4) throw new RangeError(`${name} holds ${source.size} numbers per element; a rotation holds 4 (x, y, z, w). Pass a rotation attribute made by setRotationAttribute or randomAttribute.`);
  requireDomain(domain, 'domain');
  if (domain === source.domain) return mesh;
  requireRoom(mesh, domain, 'convertRotationAttribute');
  const lists = sourceLists(mesh, source.domain, domain);
  const moved = new Float32Array(lists.length * 4);
  for (let target = 0; target < lists.length; target++) moved.set(blendedRotation(source.data, lists[target]), target * 4);
  const without = removeAttribute(mesh, name, source.domain);
  return setRotationData(without, { name, domain, values: moved });
}

// ---------------------------------------------------------------------------------------------------------------
// Sample the nearest element of another mesh.

function requireMatrix(matrix, label) {
  if (matrix === undefined) return null;
  requireNumbers(matrix, 16, label);
  return matrix;
}

function elementPoints(mesh, domain, matrix) {
  const count = domainCount(mesh, domain);
  const points = new Float64Array(count * 3);
  const { positions, edgeVertices, faceOffsets, cornerVertices } = mesh;
  for (let element = 0; element < count; element++) {
    if (domain === 'point') {
      for (let axis = 0; axis < 3; axis++) points[element * 3 + axis] = positions[element * 3 + axis];
    } else if (domain === 'corner') {
      for (let axis = 0; axis < 3; axis++) points[element * 3 + axis] = positions[cornerVertices[element] * 3 + axis];
    } else if (domain === 'edge') {
      for (let axis = 0; axis < 3; axis++) points[element * 3 + axis] = (positions[edgeVertices[element * 2] * 3 + axis] + positions[edgeVertices[element * 2 + 1] * 3 + axis]) / 2;
    } else {
      const first = faceOffsets[element];
      const last = faceOffsets[element + 1];
      for (let corner = first; corner < last; corner++) {
        for (let axis = 0; axis < 3; axis++) points[element * 3 + axis] += positions[cornerVertices[corner] * 3 + axis] / (last - first);
      }
    }
  }
  return matrix ? transformPoints(points, matrix) : points;
}

function transformPoints(points, matrix) {
  for (let offset = 0; offset < points.length; offset += 3) {
    const [x, y, z] = [points[offset], points[offset + 1], points[offset + 2]];
    for (let row = 0; row < 3; row++) points[offset + row] = matrix[12 + row] + matrix[row] * x + matrix[4 + row] * y + matrix[8 + row] * z;
  }
  return points;
}

/**
 * A copy of `targetMesh` whose `domain` carries attribute `as` (default: the source name): for every target element, the value
 * of source attribute `attribute` at the nearest source element. An element is a point, the middle of an edge, the centre of
 * a face (mean of its corner points) or, on the corner domain, the point of that corner. The source element domain is the one
 * the attribute lives on (`sourceDomain` when the name is on several). A tie goes to the lowest source index. `targetMatrix`
 * and `sourceMatrix` are column-major 4x4 matrices that place each mesh in one shared space before the distance is measured.
 * A rotation attribute copies as it is: it keeps its type because it is stored like a colour.
 */
export function sampleNearest(targetMesh, sourceMesh, { attribute, domain, as, sourceDomain, targetMatrix, sourceMatrix } = {}) {
  if (typeof attribute !== 'string') throw new TypeError('sampleNearest needs attribute, the name of the source attribute to read, such as "height".');
  requireDomain(domain, 'domain (the target domain to fill)');
  const source = getAttribute(sourceMesh, attribute, sourceDomain);
  const sourceCount = requireRoom(sourceMesh, source.domain, 'sampleNearest source');
  const targetCount = requireRoom(targetMesh, domain, 'sampleNearest target');
  if (sourceCount === 0) throw new RangeError(`The source mesh has no ${source.domain} elements to sample ${attribute} from; pass a mesh that has some.`);
  if (!SIZE_OF_TYPE[source.type] || SIZE_OF_TYPE[source.type] !== source.size) {
    throw new RangeError(`${attribute} holds ${source.size} numbers per element, which no attribute type describes; sample only attributes made by setAttribute or randomAttribute.`);
  }
  const tree = buildPointTree(elementPoints(sourceMesh, source.domain, requireMatrix(sourceMatrix, 'sourceMatrix')));
  const queries = elementPoints(targetMesh, domain, requireMatrix(targetMatrix, 'targetMatrix'));
  const size = source.size;
  const values = new (source.data.constructor)(targetCount * size);
  for (let element = 0; element < targetCount; element++) {
    const nearest = tree.nearest(queries[element * 3], queries[element * 3 + 1], queries[element * 3 + 2]);
    values.set(source.data.subarray(nearest * size, (nearest + 1) * size), element * size);
  }
  const target = as ?? attribute;
  if (isRotationData(source.data)) return setRotationData(targetMesh, { name: target, domain, values });
  return setAttribute(targetMesh, { name: target, domain, type: source.type, values });
}

// ---------------------------------------------------------------------------------------------------------------
// Seeded random values. Component `channel` of element `index` is seededRandom(index, channel, seed): it depends on the
// element index and the seed only, so other attributes, other domains and the mesh itself do not change it.

function rangeEnds(range, fallback, size, label) {
  if (range === undefined) return new Array(size).fill(fallback);
  if (typeof range === 'number') {
    if (!Number.isFinite(range)) throw new RangeError(`${label} must be a finite number or an array of ${size} numbers, got ${range}.`);
    return new Array(size).fill(range);
  }
  requireNumbers(range, size, label);
  return Array.from(range);
}

function randomInt(unit, minimum, maximum) {
  return minimum + Math.min(maximum - minimum, Math.floor(unit * (maximum - minimum + 1)));
}

function randomRotation(seed, element) {
  const [first, second, third] = [seededRandom(element, 0, seed), seededRandom(element, 1, seed), seededRandom(element, 2, seed)];
  const [outer, inner] = [Math.sqrt(1 - first), Math.sqrt(first)];
  return [outer * Math.sin(Math.PI * 2 * second), outer * Math.cos(Math.PI * 2 * second), inner * Math.sin(Math.PI * 2 * third), inner * Math.cos(Math.PI * 2 * third)];
}

function requireRandomOptions({ name, domain, type, seed, probability }) {
  if (!RANDOM_ATTRIBUTE_TYPES.includes(type)) throw new TypeError(`type must be one of ${RANDOM_ATTRIBUTE_TYPES.join(', ')}; got ${JSON.stringify(type)}.`);
  requireDomain(domain, 'domain');
  if (typeof name !== 'string') throw new TypeError('randomAttribute needs name, the attribute to write, such as "jitter".');
  requireWholeSeed(seed, 'seed');
  if (probability !== undefined && (typeof probability !== 'number' || !(probability >= 0 && probability <= 1))) {
    throw new RangeError(`probability must be a number from 0 to 1 (the chance of true), got ${JSON.stringify(probability)}.`);
  }
}

/**
 * A copy with attribute `name` on `domain` filled with seeded random values of `type`: float, float2, float3, color, int,
 * bool or rotation. `min` and `max` are numbers or one number per component (default 0 and 1; a colour keeps alpha 1 unless
 * you pass four numbers); an int takes whole numbers from min to max, both included; a bool is true with `probability`
 * (default 0.5); a rotation is uniform over all orientations and takes no range. The same seed gives the same bytes.
 */
export function randomAttribute(mesh, { name, domain, type, min, max, seed = 0, probability } = {}) {
  requireRandomOptions({ name, domain, type, seed, probability });
  const count = requireRoom(mesh, domain, 'randomAttribute');
  const size = SIZE_OF_TYPE[type];
  if (type === 'rotation' && (min !== undefined || max !== undefined)) throw new TypeError('A rotation is uniform over all orientations and takes no min or max; leave them out.');
  if (type !== 'bool' && probability !== undefined) throw new TypeError(`probability applies to type bool only; for ${type} pass min and max.`);
  const low = rangeEnds(min, 0, size, 'min');
  const high = rangeEnds(max, 1, size, 'max');
  if (type === 'color' && typeof min !== 'object') low[3] = 1;
  if (type === 'color' && typeof max !== 'object') high[3] = 1;
  for (let channel = 0; channel < size; channel++) {
    if (low[channel] > high[channel]) throw new RangeError(`min ${low[channel]} is above max ${high[channel]}; pass min no larger than max.`);
  }
  if (type === 'int') {
    for (const bound of [...low, ...high]) {
      if (!Number.isInteger(bound) || Math.abs(bound) >= INT_RANGE) throw new RangeError(`An int range takes whole numbers within 32 bits; got ${bound}.`);
    }
  }
  const values = new Float64Array(count * size);
  for (let element = 0; element < count; element++) {
    if (type === 'rotation') {
      values.set(randomRotation(seed, element), element * 4);
      continue;
    }
    for (let channel = 0; channel < size; channel++) {
      const unit = seededRandom(element, channel, seed);
      if (type === 'bool') values[element] = unit < (probability ?? 0.5) ? 1 : 0;
      else if (type === 'int') values[element] = randomInt(unit, low[0], high[0]);
      else values[element * size + channel] = low[channel] + unit * (high[channel] - low[channel]);
    }
  }
  if (type === 'rotation') return setRotationData(mesh, { name, domain, values });
  return setAttribute(mesh, { name, domain, type, values });
}
