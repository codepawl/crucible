import { joinMeshes } from './mesh-join.js';
import { resolveGeometryReference } from './mesh-data-transfer.js';

// The array modifier's transform step and end caps. With shape "transform" copy k is the mesh moved by one given
// transform applied k times (a spiral staircase, a growing row). startCap and endCap are meshes placed one step
// before the first copy and one step after the last, so they meet the array. Matrices are column-major 4x4, the
// layout of the join modifier.

export const MAX_TRANSFORM_MAGNITUDE = 1e6;
export const MAX_TRANSFORM_RESULT = 1e9;
const MIN_SCALE = 1e-3;
const MAX_SCALE = 1e3;
const NEAR_ZERO = 1e-12;
const TRANSFORM_KEYS = Object.freeze(['translation', 'rotation', 'scale']);
const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const TRANSFORM_EXAMPLE = '{ "translation": [1, 0, 0], "rotation": [0, 0, 1.5708], "scale": 1 } (rotation as XYZ Euler radians, or an XYZW quaternion of four numbers) or a column-major 4x4 matrix of sixteen numbers';

function snap(value) {
  return Math.abs(value) < NEAR_ZERO ? 0 : value;
}

function boundedNumbers(value, length, field, fail, limit) {
  const valid = Array.isArray(value) && value.length === length && value.every(item => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= limit);
  if (!valid) fail(field, value, `${length} finite numbers within ${limit}`);
  return value;
}

/** Column-major product `left * right`. */
export function multiplyMatrices(left, right) {
  const product = new Array(16).fill(0);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let inner = 0; inner < 4; inner++) sum += left[inner * 4 + row] * right[column * 4 + inner];
      product[column * 4 + row] = snap(sum);
    }
  }
  return product;
}

function quaternionMatrix([x, y, z, w]) {
  const length = Math.hypot(x, y, z, w);
  const [qx, qy, qz, qw] = [x, y, z, w].map(component => component / length);
  return [
    1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw), 0,
    2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw), 0,
    2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy), 0,
    0, 0, 0, 1,
  ].map(snap);
}

function axisTurn(axis, radians) {
  const cosine = snap(Math.cos(radians));
  const sine = snap(Math.sin(radians));
  const matrix = [...IDENTITY];
  const first = (axis + 1) % 3;
  const second = (axis + 2) % 3;
  matrix[first * 4 + first] = cosine;
  matrix[second * 4 + first] = -sine;
  matrix[first * 4 + second] = sine;
  matrix[second * 4 + second] = cosine;
  return matrix;
}

// Euler XYZ is Rx * Ry * Rz, the order of the studio's rotation channels.
function eulerMatrix([x, y, z]) {
  return multiplyMatrices(axisTurn(0, x), multiplyMatrices(axisTurn(1, y), axisTurn(2, z)));
}

// The 3x3 part of a column-major matrix as rows.
function linearRows(matrix) {
  return [0, 1, 2].map(row => [matrix[row], matrix[4 + row], matrix[8 + row]]);
}

function determinant(matrix) {
  const [first, second, third] = linearRows(matrix);
  return first[0] * (second[1] * third[2] - second[2] * third[1])
    - first[1] * (second[0] * third[2] - second[2] * third[0])
    + first[2] * (second[0] * third[1] - second[1] * third[0]);
}

function recordMatrix(record, fail) {
  for (const key of Object.keys(record)) {
    if (!TRANSFORM_KEYS.includes(key)) fail(`transform.${key}`, record[key], `one of ${TRANSFORM_KEYS.join(', ')}; remove "${key}"`);
  }
  const translation = record.translation === undefined ? [0, 0, 0] : boundedNumbers(record.translation, 3, 'transform.translation', fail, MAX_TRANSFORM_MAGNITUDE);
  let rotation = [...IDENTITY];
  if (record.rotation !== undefined) {
    const given = record.rotation;
    if (Array.isArray(given) && given.length === 4) {
      boundedNumbers(given, 4, 'transform.rotation', fail, MAX_TRANSFORM_MAGNITUDE);
      if (given.every(component => component === 0)) fail('transform.rotation', given, 'a quaternion that is not all 0, such as [0, 0, 0.7071, 0.7071]');
      rotation = quaternionMatrix(given);
    } else {
      rotation = eulerMatrix(boundedNumbers(given, 3, 'transform.rotation', fail, 1e4));
    }
  }
  const rawScale = record.scale ?? 1;
  const scale = typeof rawScale === 'number' ? [rawScale, rawScale, rawScale] : rawScale;
  boundedNumbers(scale, 3, 'transform.scale', fail, MAX_SCALE);
  // A mirroring step would turn every other copy inside out, so a step keeps its handedness; mirror the finished array instead.
  if (scale.some(factor => factor < MIN_SCALE)) fail('transform.scale', rawScale, `positive factors of at least ${MIN_SCALE}, such as 1.1 or [1, 0.9, 1]; a negative scale mirrors the copies, so add a mirror after the array instead`);
  const matrix = rotation.map((value, index) => (index < 12 ? value * scale[Math.floor(index / 4)] : value));
  matrix[12] = translation[0];
  matrix[13] = translation[1];
  matrix[14] = translation[2];
  return matrix;
}

function checkedMatrix(matrix, fail) {
  const valid = Array.isArray(matrix) && matrix.length === 16 && matrix.every(item => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= MAX_TRANSFORM_MAGNITUDE);
  if (!valid) fail('transform', matrix, TRANSFORM_EXAMPLE);
  if (matrix[3] !== 0 || matrix[7] !== 0 || matrix[11] !== 0 || matrix[15] !== 1) fail('transform', matrix, 'an affine matrix whose entries 3, 7, 11 and 15 are 0, 0, 0 and 1');
  if (determinant(matrix) < 1e-9) fail('transform', matrix, 'a matrix that neither flattens nor mirrors the mesh: no scale of 0 and no negative scale (add a mirror after the array instead)');
  return matrix;
}

/** The step of a "transform" array as a column-major matrix. `value` is a record or sixteen numbers. */
export function normalizeTransformStep(value, fail) {
  if (value === undefined) fail('transform', value, `${TRANSFORM_EXAMPLE}, because shape "transform" needs a step`);
  if (Array.isArray(value)) return checkedMatrix(value, fail);
  if (typeof value !== 'object' || value === null) fail('transform', value, TRANSFORM_EXAMPLE);
  return checkedMatrix(recordMatrix(value, fail), fail);
}

function invertAffine(matrix) {
  const rows = linearRows(matrix);
  const det = determinant(matrix);
  const cofactor = (row, column) => {
    const [firstRow, secondRow] = [0, 1, 2].filter(index => index !== row);
    const [firstColumn, secondColumn] = [0, 1, 2].filter(index => index !== column);
    const minor = rows[firstRow][firstColumn] * rows[secondRow][secondColumn] - rows[firstRow][secondColumn] * rows[secondRow][firstColumn];
    return (row + column) % 2 === 0 ? minor : -minor;
  };
  const inverse = new Array(16).fill(0);
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) inverse[column * 4 + row] = cofactor(column, row) / det;
  }
  inverse[15] = 1;
  const [x, y, z] = [matrix[12], matrix[13], matrix[14]];
  inverse[12] = -(inverse[0] * x + inverse[4] * y + inverse[8] * z);
  inverse[13] = -(inverse[1] * x + inverse[5] * y + inverse[9] * z);
  inverse[14] = -(inverse[2] * x + inverse[6] * y + inverse[10] * z);
  return inverse.map(snap);
}

/** The step applied `power` times, a whole number from -1 up. Throws when the result runs off to huge numbers. */
export function matrixPower(step, power) {
  let result = [...IDENTITY];
  const base = power < 0 ? invertAffine(step) : step;
  for (let turn = 0; turn < Math.abs(power); turn++) result = multiplyMatrices(base, result);
  if (result.some(value => Math.abs(value) > MAX_TRANSFORM_RESULT)) {
    throw new RangeError(`array transform applied ${power} times grows past ${MAX_TRANSFORM_RESULT}. Pass a smaller scale or translation, or a smaller count.`);
  }
  return result;
}

export function translationMatrix([x, y, z]) {
  const matrix = [...IDENTITY];
  matrix[12] = x;
  matrix[13] = y;
  matrix[14] = z;
  return matrix;
}

/** Applies a column-major matrix to a point. */
export function applyMatrix(matrix, [x, y, z]) {
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

function isMeshData(value) {
  return value !== null && typeof value === 'object' && value.positions instanceof Float32Array && value.faceOffsets instanceof Uint32Array;
}

/** Checks one cap: a mesh (library) or a recipe geometry reference such as { "geometry": "end-post" } or a primitive record. */
export function normalizeCap(value, field, fail) {
  if (isMeshData(value)) return value;
  const isRecord = value !== null && typeof value === 'object' && !Array.isArray(value);
  const named = isRecord && typeof value.geometry === 'string' && value.geometry.length > 0 && Object.keys(value).length === 1;
  const primitive = isRecord && typeof value.type === 'string' && !Object.hasOwn(value, 'geometry');
  if (!named && !primitive) fail(field, value, 'a mesh, a recipe geometry such as { "geometry": "end-post" } or a primitive record such as { "type": "box", "size": [1, 1, 1] }');
  return value;
}

/** Turns the caps of an array edit that name recipe geometry into meshes. A mesh passes through. */
export function resolveArrayCaps(edit, resolvers = {}) {
  const resolved = {};
  for (const field of ['startCap', 'endCap']) {
    const cap = edit[field];
    if (cap === undefined) continue;
    resolved[field] = isMeshData(cap) ? cap : resolveGeometryReference(cap, 'array', field, resolvers);
  }
  return { ...edit, ...resolved };
}

/** Adds the caps to an array result. `placementOf(index)` is the matrix of copy `index`; the start cap sits at -1 and the end cap after the last. */
export function addArrayCaps(built, options, count, placementOf) {
  for (const field of ['startCap', 'endCap']) {
    if (options[field] !== undefined && !isMeshData(options[field])) {
      throw new TypeError(`array ${field} names recipe geometry, so it works as an edit or stack node of a recipe mesh. In the library pass a mesh.`);
    }
  }
  let result = built;
  if (options.startCap) result = joinMeshes(result, options.startCap, placementOf(-1));
  if (options.endCap) result = joinMeshes(result, options.endCap, placementOf(count));
  return result;
}
