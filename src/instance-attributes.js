import { createMeshData } from './mesh-data.js';
import { attributeTools } from './mesh-attribute-tools.js';
import { requireWholeSeed, seededRandom } from './seeded-random.js';

// Instances as data (#3885): read where each copy of a part is, move, turn and scale some of them, filter them, give each
// copy its own values and merge the copies into one mesh. An instance set is a plain object:
//   { count, positions: Float32Array(3 * count), rotations: Float32Array(4 * count) quaternions [x, y, z, w],
//     scales: Float32Array(3 * count), attributes: { name: { type, size, values: Float32Array } } }
// Nothing here changes its input; every function returns a new set or mesh. The same input gives the same bytes.

export const MAX_INSTANCES = 100_000;
export const MAX_INSTANCE_ATTRIBUTES = 16;
export const MAX_REALIZED_VERTICES = 250_000;
export const INSTANCE_ATTRIBUTE_TYPES = Object.freeze(['float', 'vector', 'color']);

const SIZE_OF_TYPE = Object.freeze({ float: 1, vector: 3, color: 4 });
const MESH_TYPE_OF = Object.freeze({ float: 'float', vector: 'float3', color: 'color' });
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const UNIT_TOLERANCE = 1e-5;
const MINIMUM_LENGTH = 1e-12;
const DEFAULT_ALIGN_AXIS = Object.freeze([0, 1, 0]);

function numberList(values, length, label) {
  if (!Array.isArray(values) && !ArrayBuffer.isView(values)) throw new TypeError(`${label} must be an array of ${length} numbers.`);
  if (values.length !== length) throw new RangeError(`${label} needs ${length} numbers, got ${values.length}.`);
  for (let index = 0; index < length; index++) {
    if (!Number.isFinite(values[index])) throw new RangeError(`${label} must hold finite numbers, got ${values[index]} at position ${index}.`);
  }
  return values;
}

function requireCount(count) {
  if (count > MAX_INSTANCES) throw new RangeError(`An instance set holds at most ${MAX_INSTANCES} instances, got ${count}; split the set first.`);
  return count;
}

function normalizedQuaternion(x, y, z, w, label) {
  const length = Math.hypot(x, y, z, w);
  if (length < MINIMUM_LENGTH) throw new RangeError(`${label} is the zero quaternion, which holds no orientation; pass a quaternion such as [0, 0, 0, 1].`);
  return [x / length, y / length, z / length, w / length];
}

function multiplyQuaternions(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function rotateVector(quaternion, vector) {
  const [x, y, z, w] = quaternion;
  const crossX = y * vector[2] - z * vector[1];
  const crossY = z * vector[0] - x * vector[2];
  const crossZ = x * vector[1] - y * vector[0];
  const twiceX = y * crossZ - z * crossY;
  const twiceY = z * crossX - x * crossZ;
  const twiceZ = x * crossY - y * crossX;
  return [vector[0] + 2 * (w * crossX + twiceX), vector[1] + 2 * (w * crossY + twiceY), vector[2] + 2 * (w * crossZ + twiceZ)];
}

function readQuaternion(rotations, index) {
  return [rotations[index * 4], rotations[index * 4 + 1], rotations[index * 4 + 2], rotations[index * 4 + 3]];
}

function copyAttributes(attributes, keep) {
  const copied = {};
  for (const [name, attribute] of Object.entries(attributes)) {
    const values = keep ? new Float32Array(keep.length * attribute.size) : new Float32Array(attribute.values);
    if (keep) keep.forEach((source, target) => values.set(attribute.values.subarray(source * attribute.size, (source + 1) * attribute.size), target * attribute.size));
    copied[name] = { type: attribute.type, size: attribute.size, values };
  }
  return copied;
}

function requireSet(set, label) {
  const valid = set && typeof set === 'object' && Number.isInteger(set.count) && set.positions instanceof Float32Array
    && set.rotations instanceof Float32Array && set.scales instanceof Float32Array
    && set.positions.length === set.count * 3 && set.rotations.length === set.count * 4 && set.scales.length === set.count * 3;
  if (!valid) throw new TypeError(`${label} needs an instance set from createInstances or instancesFromPlacements, an object with count, positions, rotations and scales typed arrays.`);
  return set;
}

function buildSet(count, positions, rotations, scales, attributes) {
  return { count, positions, rotations, scales, attributes };
}

/**
 * An instance set from `positions` (count x 3 numbers), and optionally `rotations` (count x 4, quaternions; default none)
 * and `scales` (count x 3, default 1). Quaternions that are not unit length are normalised; the zero quaternion is refused.
 */
export function createInstances({ positions, rotations, scales } = {}) {
  if (!Array.isArray(positions) && !ArrayBuffer.isView(positions)) throw new TypeError('createInstances needs positions: an array of count x 3 numbers (x, y, z per instance).');
  if (positions.length % 3 !== 0) throw new RangeError(`positions needs a multiple of 3 numbers (x, y, z per instance), got ${positions.length}.`);
  const count = requireCount(positions.length / 3);
  numberList(positions, count * 3, 'positions');
  const rotationData = new Float32Array(count * 4);
  const scaleData = new Float32Array(count * 3).fill(1);
  if (rotations === undefined) {
    for (let index = 0; index < count; index++) rotationData[index * 4 + 3] = 1;
  } else {
    numberList(rotations, count * 4, 'rotations');
    for (let index = 0; index < count; index++) {
      const quaternion = readQuaternion(rotations, index);
      const length = Math.hypot(...quaternion);
      const unit = Math.abs(length - 1) <= UNIT_TOLERANCE ? quaternion : normalizedQuaternion(...quaternion, `rotations[${index}]`);
      rotationData.set(unit, index * 4);
    }
  }
  if (scales !== undefined) {
    numberList(scales, count * 3, 'scales');
    scaleData.set(scales);
  }
  return buildSet(count, new Float32Array(positions), rotationData, scaleData, {});
}

/** An instance set from placements shaped like the ones the instances node makes: [{ translation, rotation, scale }]. */
export function instancesFromPlacements(placements) {
  if (!Array.isArray(placements)) throw new TypeError('instancesFromPlacements needs an array of { translation: [x, y, z], rotation: [x, y, z, w], scale: [x, y, z] }.');
  requireCount(placements.length);
  const positions = [];
  const rotations = [];
  const scales = [];
  placements.forEach((placement, index) => {
    positions.push(...numberList(placement?.translation, 3, `placements[${index}].translation`));
    rotations.push(...numberList(placement?.rotation ?? [0, 0, 0, 1], 4, `placements[${index}].rotation`));
    scales.push(...numberList(placement?.scale ?? [1, 1, 1], 3, `placements[${index}].scale`));
  });
  return createInstances({ positions, rotations, scales });
}

/** Per-instance { positions, rotations, scales } as copies of the typed arrays, so changing them never changes the set. */
export function readInstances(set) {
  requireSet(set, 'readInstances');
  return { count: set.count, positions: new Float32Array(set.positions), rotations: new Float32Array(set.rotations), scales: new Float32Array(set.scales) };
}

/** The set back as placements [{ translation, rotation, scale }] of plain arrays; instancesFromPlacements of them gives the same bytes. */
export function placementsFromInstances(set) {
  requireSet(set, 'placementsFromInstances');
  return Array.from({ length: set.count }, (_, index) => ({
    translation: Array.from(set.positions.subarray(index * 3, index * 3 + 3)),
    rotation: Array.from(set.rotations.subarray(index * 4, index * 4 + 4)),
    scale: Array.from(set.scales.subarray(index * 3, index * 3 + 3)),
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// Re-transform.

function valueSource(spec, { size, set, label, uniform, perInstance = false }) {
  const position = index => Array.from(set.positions.subarray(index * 3, index * 3 + 3));
  if (typeof spec === 'function') {
    return index => {
      const result = spec(index, position(index));
      if (uniform && typeof result === 'number') return numberList([result, result, result], 3, `${label}(${index})`);
      return numberList(result, size, `${label}(${index})`);
    };
  }
  if (spec && typeof spec === 'object' && !Array.isArray(spec) && !ArrayBuffer.isView(spec)) {
    if (!('values' in spec)) throw new TypeError(`${label} takes a number, a list of ${size} numbers, { values } with one entry per instance, or a function of (index, position).`);
    return valueSource(spec.values, { size, set, label, uniform, perInstance: true });
  }
  if (uniform && typeof spec === 'number') {
    numberList([spec], 1, label);
    return () => [spec, spec, spec];
  }
  const list = Array.isArray(spec) || ArrayBuffer.isView(spec) ? spec : null;
  if (!list) throw new TypeError(`${label} takes a number, a list of ${size} numbers, { values } with one entry per instance, or a function of (index, position); got ${spec === null ? 'null' : typeof spec}.`);
  if (list.length === size && !perInstance) {
    numberList(list, size, label);
    return () => list;
  }
  if (uniform && list.length === set.count) {
    numberList(list, set.count, label);
    return index => [list[index], list[index], list[index]];
  }
  numberList(list, set.count * size, label);
  return index => Array.from(list.slice(index * size, (index + 1) * size));
}

/**
 * A new set with every instance moved, turned and scaled. `translate` adds a vector in world space, `rotate` turns each
 * instance in place by a quaternion [x, y, z, w] in world space, `scale` multiplies its scale by a number or a vector.
 * Each takes one constant, `{ values }` with one entry per instance (a scale may take one number per instance) or a function
 * of (index, position) that returns the entry. Scale applies first, then rotate, then translate.
 */
export function transformInstances(set, { translate, rotate, scale } = {}) {
  requireSet(set, 'transformInstances');
  const readTranslate = translate === undefined ? null : valueSource(translate, { size: 3, set, label: 'translate' });
  const readRotate = rotate === undefined ? null : valueSource(rotate, { size: 4, set, label: 'rotate' });
  const readScale = scale === undefined ? null : valueSource(scale, { size: 3, set, label: 'scale', uniform: true });
  const positions = new Float32Array(set.positions);
  const rotations = new Float32Array(set.rotations);
  const scales = new Float32Array(set.scales);
  for (let index = 0; index < set.count; index++) {
    if (readScale) {
      const factor = readScale(index);
      for (let axis = 0; axis < 3; axis++) scales[index * 3 + axis] = set.scales[index * 3 + axis] * factor[axis];
    }
    if (readRotate) {
      const turn = normalizedQuaternion(...readRotate(index), `rotate for instance ${index}`);
      rotations.set(normalizedQuaternion(...multiplyQuaternions(turn, readQuaternion(set.rotations, index)), 'the turned rotation'), index * 4);
    }
    if (readTranslate) {
      const offset = readTranslate(index);
      for (let axis = 0; axis < 3; axis++) positions[index * 3 + axis] = set.positions[index * 3 + axis] + offset[axis];
    }
  }
  return buildSet(set.count, positions, rotations, scales, copyAttributes(set.attributes));
}

function shortestArc(from, to) {
  const alignment = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (alignment < -1 + 1e-9) {
    const sideways = Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const axis = [from[1] * sideways[2] - from[2] * sideways[1], from[2] * sideways[0] - from[0] * sideways[2], from[0] * sideways[1] - from[1] * sideways[0]];
    return normalizedQuaternion(axis[0], axis[1], axis[2], 0, 'the half turn');
  }
  const axis = [from[1] * to[2] - from[2] * to[1], from[2] * to[0] - from[0] * to[2], from[0] * to[1] - from[1] * to[0]];
  return normalizedQuaternion(axis[0], axis[1], axis[2], 1 + alignment, 'the arc');
}

function unitDirection(vector, label) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (length < MINIMUM_LENGTH) throw new RangeError(`${label} has no length; pass a direction such as [0, 1, 0].`);
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

/**
 * A new set whose instances turn their local `axis` (default [0, 1, 0]) toward `point` ([x, y, z]) or along `normals`
 * (count x 3 numbers, one direction per instance). Use the shortest turn, so the instance keeps its roll as far as it can.
 * An instance that already sits at `point` has no direction and stays as it is.
 */
export function alignInstances(set, { axis = DEFAULT_ALIGN_AXIS, point, normals } = {}) {
  requireSet(set, 'alignInstances');
  if ((point === undefined) === (normals === undefined)) throw new TypeError('alignInstances needs either point ([x, y, z] to face) or normals (count x 3 numbers, one direction per instance), not both and not neither.');
  const localAxis = unitDirection(numberList(axis, 3, 'axis'), 'axis');
  if (point !== undefined) numberList(point, 3, 'point');
  if (normals !== undefined) numberList(normals, set.count * 3, 'normals');
  const rotations = new Float32Array(set.rotations);
  for (let index = 0; index < set.count; index++) {
    const target = point === undefined
      ? [normals[index * 3], normals[index * 3 + 1], normals[index * 3 + 2]]
      : [point[0] - set.positions[index * 3], point[1] - set.positions[index * 3 + 1], point[2] - set.positions[index * 3 + 2]];
    if (point !== undefined && Math.hypot(...target) < MINIMUM_LENGTH) continue;
    const current = readQuaternion(set.rotations, index);
    const currentAxis = unitDirection(rotateVector(current, localAxis), 'the rotated axis');
    const arc = shortestArc(currentAxis, unitDirection(target, `normals[${index}]`));
    rotations.set(normalizedQuaternion(...multiplyQuaternions(arc, current), 'the aligned rotation'), index * 4);
  }
  return buildSet(set.count, new Float32Array(set.positions), rotations, new Float32Array(set.scales), copyAttributes(set.attributes));
}

/** A new set with the instances where `mask` is true (an array of one boolean or number per instance, or a function of (index, position)); attributes keep step. */
export function filterInstances(set, mask) {
  requireSet(set, 'filterInstances');
  const keep = [];
  for (let index = 0; index < set.count; index++) {
    const entry = typeof mask === 'function' ? mask(index, Array.from(set.positions.subarray(index * 3, index * 3 + 3))) : mask?.[index];
    if (typeof mask !== 'function' && (!(Array.isArray(mask) || ArrayBuffer.isView(mask)) || mask.length !== set.count)) {
      throw new RangeError(`filterInstances needs a mask with one entry per instance (${set.count}), or a function of (index, position); got ${mask?.length ?? typeof mask}.`);
    }
    if (entry) keep.push(index);
  }
  const positions = new Float32Array(keep.length * 3);
  const rotations = new Float32Array(keep.length * 4);
  const scales = new Float32Array(keep.length * 3);
  keep.forEach((source, target) => {
    positions.set(set.positions.subarray(source * 3, source * 3 + 3), target * 3);
    rotations.set(set.rotations.subarray(source * 4, source * 4 + 4), target * 4);
    scales.set(set.scales.subarray(source * 3, source * 3 + 3), target * 3);
  });
  return buildSet(keep.length, positions, rotations, scales, copyAttributes(set.attributes, keep));
}

// ---------------------------------------------------------------------------------------------------------------
// Per-instance attributes.

function requireAttributeName(name, set) {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new TypeError(`An instance attribute needs a name of 1 to 48 letters, digits, dots, dashes or underscores that starts with a letter or digit; got ${JSON.stringify(name)}.`);
  }
  if (!Object.hasOwn(set.attributes, name) && Object.keys(set.attributes).length >= MAX_INSTANCE_ATTRIBUTES) {
    throw new RangeError(`An instance set holds at most ${MAX_INSTANCE_ATTRIBUTES} attributes; remove one with removeInstanceAttribute first.`);
  }
}

function requireType(type) {
  if (!INSTANCE_ATTRIBUTE_TYPES.includes(type)) throw new TypeError(`An instance attribute type is one of ${INSTANCE_ATTRIBUTE_TYPES.join(', ')}; got ${JSON.stringify(type)}.`);
  return SIZE_OF_TYPE[type];
}

function withAttribute(set, name, type, values) {
  const attributes = copyAttributes(set.attributes);
  attributes[name] = { type, size: SIZE_OF_TYPE[type], values };
  return buildSet(set.count, new Float32Array(set.positions), new Float32Array(set.rotations), new Float32Array(set.scales), attributes);
}

/** A new set with attribute `name` of `type` (float, vector or color) holding `values`, count x size numbers (a vector has 3, a colour 4: r, g, b, a). */
export function setInstanceAttribute(set, { name, type, values } = {}) {
  requireSet(set, 'setInstanceAttribute');
  requireAttributeName(name, set);
  const size = requireType(type);
  numberList(values, set.count * size, `values of ${name} (one ${type} of ${size} number${size === 1 ? '' : 's'} per instance)`);
  return withAttribute(set, name, type, new Float32Array(values));
}

/** A new set without attribute `name`. */
export function removeInstanceAttribute(set, name) {
  requireSet(set, 'removeInstanceAttribute');
  if (!Object.hasOwn(set.attributes, name)) throw new RangeError(`There is no instance attribute ${JSON.stringify(name)}; the set has ${Object.keys(set.attributes).join(', ') || 'none'}.`);
  const attributes = copyAttributes(set.attributes);
  delete attributes[name];
  return buildSet(set.count, new Float32Array(set.positions), new Float32Array(set.rotations), new Float32Array(set.scales), attributes);
}

function rangeEnds(bound, fallback, size, label) {
  const list = bound === undefined ? Array(size).fill(fallback) : Array.isArray(bound) ? [...bound] : Array(size).fill(bound);
  if (size === 4 && list.length === 3) list.push(1);
  return numberList(list, size, label);
}

/**
 * A new set with attribute `name` filled with seeded random values of `type` between `min` and `max` (a number, or one
 * number per component; default 0 and 1; a colour keeps alpha 1 unless you pass four numbers). The same seed gives the same bytes.
 */
export function randomInstanceAttribute(set, { name, type, min, max, seed = 0 } = {}) {
  requireSet(set, 'randomInstanceAttribute');
  requireAttributeName(name, set);
  const size = requireType(type);
  requireWholeSeed(seed, 'seed');
  const low = rangeEnds(min, 0, size, 'min');
  const high = rangeEnds(max, 1, size, 'max');
  if (type === 'color' && !Array.isArray(min)) low[3] = 1;
  if (type === 'color' && !Array.isArray(max)) high[3] = 1;
  for (let channel = 0; channel < size; channel++) {
    if (low[channel] > high[channel]) throw new RangeError(`min ${low[channel]} is above max ${high[channel]}; pass min no larger than max.`);
  }
  const values = new Float32Array(set.count * size);
  for (let index = 0; index < set.count; index++) {
    for (let channel = 0; channel < size; channel++) values[index * size + channel] = low[channel] + seededRandom(index, channel, seed) * (high[channel] - low[channel]);
  }
  return withAttribute(set, name, type, values);
}

// ---------------------------------------------------------------------------------------------------------------
// Realize.

function instanceMatrixApply(set, index, source, target, offset) {
  const rotation = readQuaternion(set.rotations, index);
  for (let vertex = 0; vertex < source.length / 3; vertex++) {
    const scaled = [source[vertex * 3] * set.scales[index * 3], source[vertex * 3 + 1] * set.scales[index * 3 + 1], source[vertex * 3 + 2] * set.scales[index * 3 + 2]];
    const turned = rotateVector(rotation, scaled);
    for (let axis = 0; axis < 3; axis++) target[(offset + vertex) * 3 + axis] = turned[axis] + set.positions[index * 3 + axis];
  }
}

/**
 * One mesh from `sourceMesh` copied once per instance (scale, then rotation, then position), with every instance attribute
 * written on the points of its copy. A negative scale that mirrors a copy flips its faces so they keep facing outward. The
 * source mesh's own attributes are not carried over. `maxVertices` (default 250000) bounds the result.
 */
export function realizeInstances(set, sourceMesh, { maxVertices = MAX_REALIZED_VERTICES } = {}) {
  requireSet(set, 'realizeInstances');
  if (!sourceMesh || !(sourceMesh.positions instanceof Float32Array) || !sourceMesh.faceOffsets) throw new TypeError('realizeInstances needs a source mesh from createMeshData, the part each instance copies.');
  const totalVertices = set.count * sourceMesh.vertexCount;
  if (set.count === 0) throw new RangeError('realizeInstances needs at least one instance; the set is empty, so filter less or pass another set.');
  if (totalVertices > maxVertices) throw new RangeError(`Realizing ${set.count} instances of a ${sourceMesh.vertexCount} vertex mesh makes ${totalVertices} vertices, over the limit of ${maxVertices}; use fewer instances or a smaller mesh.`);
  const positions = new Float32Array(totalVertices * 3);
  const faceOffsets = new Uint32Array(set.count * sourceMesh.faceCount + 1);
  const cornerVertices = new Uint32Array(set.count * sourceMesh.cornerCount);
  for (let index = 0; index < set.count; index++) {
    const vertexBase = index * sourceMesh.vertexCount;
    const cornerBase = index * sourceMesh.cornerCount;
    instanceMatrixApply(set, index, sourceMesh.positions, positions, vertexBase);
    const mirrored = set.scales[index * 3] * set.scales[index * 3 + 1] * set.scales[index * 3 + 2] < 0;
    for (let face = 0; face < sourceMesh.faceCount; face++) {
      const start = sourceMesh.faceOffsets[face];
      const end = sourceMesh.faceOffsets[face + 1];
      faceOffsets[index * sourceMesh.faceCount + face + 1] = cornerBase + end;
      for (let corner = start; corner < end; corner++) {
        const from = mirrored ? end - 1 - (corner - start) : corner;
        cornerVertices[cornerBase + corner] = sourceMesh.cornerVertices[from] + vertexBase;
      }
    }
  }
  let merged = createMeshData({ positions, faceOffsets, cornerVertices });
  const { setAttribute } = attributeTools();
  for (const [name, attribute] of Object.entries(set.attributes)) {
    const values = new Float32Array(totalVertices * attribute.size);
    for (let index = 0; index < set.count; index++) {
      const entry = attribute.values.subarray(index * attribute.size, (index + 1) * attribute.size);
      for (let vertex = 0; vertex < sourceMesh.vertexCount; vertex++) values.set(entry, (index * sourceMesh.vertexCount + vertex) * attribute.size);
    }
    merged = setAttribute(merged, { name, domain: 'point', type: MESH_TYPE_OF[attribute.type], values });
  }
  return merged;
}
