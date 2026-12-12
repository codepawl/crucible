import { meshBounds } from './mesh-data.js';
import { MeshBuilder, arrayMesh, copyFace, removeCoincidentFaces } from './mesh-stack.js';
import { mergeByDistance } from './mesh-ops.js';
import { curveLength, resampleCurve } from './curve-operations.js';
import { addArrayCaps, applyMatrix, matrixPower, normalizeCap, normalizeTransformStep, translationMatrix } from './mesh-array-transform.js';

// The array modifier's extra layouts: copies around a circle, along a curve, by a repeated transform, as many as fit a length, with a seeded jitter and end caps.
// A plain line of copies stays in arrayMesh, so a recipe that uses none of these options keeps its exact bytes.

export const ARRAY_SHAPES = Object.freeze(['line', 'circle', 'curve', 'transform']);
export const MAX_ARRAY_COPIES = 256;
export const MAX_ARRAY_CURVE_POINTS = 64;
const MAX_VALUE = 1e6;
const MAX_SEED = 4294967295;
const MAX_SCALE_JITTER = 0.99;
const AXES = Object.freeze(['x', 'y', 'z']);
const SHAPE_FIELDS = Object.freeze({ line: ['fitLength'], circle: ['axis', 'center', 'angle'], curve: ['curve'], transform: ['transform'] });
export const ARRAY_SHAPE_FIELDS = Object.freeze(['shape', 'fitLength', 'axis', 'center', 'angle', 'curve', 'transform', 'startCap', 'endCap', 'randomize']);
const RANDOMIZE_FIELDS = Object.freeze(['seed', 'translation', 'rotation', 'scale']);
const NEAR_ZERO = 1e-12;

function number(value, field, fail, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    fail(field, value, `a number from ${minimum} to ${maximum}`);
  }
  return value;
}

function vector(value, field, fail, minimum = -MAX_VALUE, maximum = MAX_VALUE) {
  if (!Array.isArray(value) || value.length !== 3) fail(field, value, 'an array of three numbers, such as [0, 1, 0]');
  return value.map(component => number(component, field, fail, minimum, maximum));
}

function normalizeRandomize(value, fail) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('randomize', value, 'an object such as { "seed": 3, "translation": [0.1, 0, 0.1], "rotation": [0, 15, 0], "scale": 0.2 }');
  }
  for (const key of Object.keys(value)) {
    if (!RANDOMIZE_FIELDS.includes(key)) fail(`randomize.${key}`, value[key], `one of ${RANDOMIZE_FIELDS.join(', ')}; remove "${key}"`);
  }
  const seed = value.seed ?? 0;
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) fail('randomize.seed', seed, `a whole number from 0 to ${MAX_SEED}, such as 7`);
  return {
    seed,
    translation: value.translation === undefined ? [0, 0, 0] : vector(value.translation, 'randomize.translation', fail, 0, MAX_VALUE),
    rotation: value.rotation === undefined ? [0, 0, 0] : vector(value.rotation, 'randomize.rotation', fail, 0, 360),
    scale: value.scale === undefined ? 0 : number(value.scale, 'randomize.scale', fail, 0, MAX_SCALE_JITTER),
  };
}

function normalizeCurve(value, fail) {
  const valid = Array.isArray(value) && value.length >= 2 && value.length <= MAX_ARRAY_CURVE_POINTS;
  if (!valid) fail('curve', value, `a list of 2 to ${MAX_ARRAY_CURVE_POINTS} points, such as [[0, 0, 0], [2, 0, 0], [2, 0, 2]]`);
  const points = value.map((point, index) => vector(point, `curve[${index}]`, fail));
  if (!(curveLength(points) > 1e-9)) fail('curve', value, 'points that are not all at one spot, so the curve has a length');
  return points;
}

/**
 * Check the shape, fitLength and randomize options of an array and return the normalized ones (only those given).
 * `fail(field, value, expected)` throws the caller's error type. `raw` is the user's edit or the library options.
 */
export function normalizeArrayShape(raw, fail) {
  const shape = raw.shape ?? 'line';
  if (!ARRAY_SHAPES.includes(shape)) fail('shape', raw.shape, `one of ${ARRAY_SHAPES.join(', ')}`);
  const normalized = {};
  if (raw.shape !== undefined) normalized.shape = shape;
  for (const [owner, fields] of Object.entries(SHAPE_FIELDS)) {
    for (const field of fields) {
      if (raw[field] !== undefined && owner !== shape) fail(field, raw[field], `used with shape "${owner}"; set shape: "${owner}" or remove ${field}`);
    }
  }
  if (shape !== 'line' && shape !== 'transform') {
    for (const field of ['offset', 'relativeOffset']) {
      if (raw[field] !== undefined) fail(field, raw[field], `left out with shape "${shape}", which places copies by ${{ circle: 'angle', curve: 'curve length', transform: 'its transform' }[shape]}; remove ${field}`);
    }
  }
  if (raw.fitLength !== undefined) {
    if (raw.count !== undefined) fail('count', raw.count, 'left out when fitLength is set, because fitLength decides the count; remove count or fitLength');
    normalized.fitLength = number(raw.fitLength, 'fitLength', fail, 1e-6, MAX_VALUE);
  }
  if (shape === 'circle') {
    if (raw.axis !== undefined && !AXES.includes(raw.axis)) fail('axis', raw.axis, 'one of x, y, z');
    normalized.axis = raw.axis ?? 'y';
    normalized.center = raw.center === undefined ? [0, 0, 0] : vector(raw.center, 'center', fail);
    const angle = raw.angle === undefined ? 360 : number(raw.angle, 'angle', fail, -360, 360);
    if (angle === 0) fail('angle', angle, 'a number from -360 to 360 other than 0, such as 360 for a full turn');
    normalized.angle = angle;
  }
  if (shape === 'curve') {
    if (raw.curve === undefined) fail('curve', raw.curve, `a list of 2 to ${MAX_ARRAY_CURVE_POINTS} points, such as [[0, 0, 0], [2, 0, 0], [2, 0, 2]], because shape "curve" needs a path`);
    normalized.curve = normalizeCurve(raw.curve, fail);
  }
  if (shape === 'transform') {
    normalized.transform = normalizeTransformStep(raw.transform, fail);
    for (const field of ['offset', 'relativeOffset']) {
      if (raw[field] !== undefined) normalized[field] = vector(raw[field], field, fail);
    }
  }
  for (const field of ['startCap', 'endCap']) {
    if (raw[field] === undefined) continue;
    if (shape === 'circle' && Math.abs(normalized.angle) === 360) fail(field, raw[field], `left out with a full turn, because a closed ring has no ends; set angle to less than 360 (such as 270) or remove ${field}`);
    if (shape === 'curve' && isClosedCurve(normalized.curve)) fail(field, raw[field], `left out with a closed curve (first point equals last), because a closed path has no ends; open the curve or remove ${field}`);
    normalized[field] = normalizeCap(raw[field], field, fail);
  }
  if (raw.randomize !== undefined) normalized.randomize = normalizeRandomize(raw.randomize, fail);
  return normalized;
}

function isClosedCurve(points) {
  return Math.hypot(...[0, 1, 2].map(axis => points[0][axis] - points.at(-1)[axis])) < 1e-9;
}

/** True when the options ask for anything beyond a plain line of `count` copies. */
export function usesArrayShape(options) {
  return options.shape === 'circle' || options.shape === 'curve' || options.shape === 'transform' || options.fitLength !== undefined || options.randomize !== undefined || options.startCap !== undefined || options.endCap !== undefined;
}

function snap(value) {
  return Math.abs(value) < NEAR_ZERO ? 0 : value;
}

function identity() {
  return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
}

function multiply(left, right) {
  return left.map(row => [0, 1, 2].map(column => snap(row[0] * right[0][column] + row[1] * right[1][column] + row[2] * right[2][column])));
}

function turnAbout(axisIndex, radians) {
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const [first, second] = [(axisIndex + 1) % 3, (axisIndex + 2) % 3];
  const matrix = identity();
  matrix[first][first] = snap(cosine);
  matrix[first][second] = snap(-sine);
  matrix[second][first] = snap(sine);
  matrix[second][second] = snap(cosine);
  return matrix;
}

function apply(matrix, point) {
  return matrix.map(row => row[0] * point[0] + row[1] * point[1] + row[2] * point[2]);
}

function toRadians(degrees) {
  return degrees * Math.PI / 180;
}

// The turn that carries +x onto `direction`, about the axis they span (about y when they are opposite).
function turnXOnto(direction) {
  const length = Math.hypot(...direction) || 1;
  const [x, y, z] = direction.map(component => component / length);
  if (x < -1 + 1e-9) return turnAbout(1, Math.PI);
  const axis = [0, -z, y];
  const sine = Math.hypot(...axis);
  if (sine < 1e-12) return identity();
  const unit = axis.map(component => component / sine);
  const angle = Math.atan2(sine, x);
  const cosine = Math.cos(angle);
  const sin = Math.sin(angle);
  const oneMinus = 1 - cosine;
  const [ux, uy, uz] = unit;
  return [
    [cosine + ux * ux * oneMinus, ux * uy * oneMinus - uz * sin, ux * uz * oneMinus + uy * sin],
    [uy * ux * oneMinus + uz * sin, cosine + uy * uy * oneMinus, uy * uz * oneMinus - ux * sin],
    [uz * ux * oneMinus - uy * sin, uz * uy * oneMinus + ux * sin, cosine + uz * uz * oneMinus],
  ].map(row => row.map(snap));
}

function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

// Seven draws per copy whatever the amplitudes, so raising one amplitude never reshuffles the others.
function jitterFor(randomize, random, pivot) {
  const draws = Array.from({ length: 7 }, () => random() * 2 - 1);
  const [shiftX, shiftY, shiftZ, turnX, turnY, turnZ, grow] = draws;
  const turns = [turnX, turnY, turnZ].map((draw, axis) => turnAbout(axis, toRadians(draw * randomize.rotation[axis])));
  const rotation = multiply(turns[2], multiply(turns[1], turns[0]));
  const scale = 1 + grow * randomize.scale;
  const shift = [shiftX * randomize.translation[0], shiftY * randomize.translation[1], shiftZ * randomize.translation[2]];
  return point => {
    const local = apply(rotation, [0, 1, 2].map(axis => (point[axis] - pivot[axis]) * scale));
    return [0, 1, 2].map(axis => pivot[axis] + local[axis] + shift[axis]);
  };
}

function lineStep(mesh, options) {
  const bounds = meshBounds(mesh);
  const offset = options.offset ?? [0, 0, 0];
  const relative = options.relativeOffset ?? [1, 0, 0];
  return [0, 1, 2].map(axis => offset[axis] + relative[axis] * (bounds.max[axis] - bounds.min[axis]));
}

/** Most copies a fitLength array can make without the mesh: exact for a fixed step, else the array limit. */
export function fitLengthCopyBound(options) {
  const fixedStep = options.relativeOffset.every(component => component === 0) ? Math.hypot(...options.offset) : 0;
  if (fixedStep < 1e-9) return MAX_ARRAY_COPIES;
  return Math.min(MAX_ARRAY_COPIES, Math.floor(options.fitLength / fixedStep + 1e-9) + 1);
}

export function fittedCount(mesh, options) {
  const stepLength = Math.hypot(...lineStep(mesh, options));
  if (stepLength < 1e-9) throw new RangeError(`fitLength needs a copy step above 0, but the offset moves each copy ${stepLength}. Pass offset or relativeOffset that moves the copies.`);
  const count = Math.floor(options.fitLength / stepLength + 1e-9) + 1;
  if (count > MAX_ARRAY_COPIES) {
    throw new RangeError(`fitLength ${options.fitLength} needs ${count} copies of a ${stepLength} step, but an array holds at most ${MAX_ARRAY_COPIES}. Pass a smaller fitLength or a larger offset.`);
  }
  return count;
}

function circleStepDegrees(angle, count) {
  return Math.abs(angle) === 360 ? angle / count : angle / Math.max(count - 1, 1);
}

// Column-major matrix from a row-major 3x3 turn and a translation.
function columnMajor(rows, translation) {
  const matrix = new Array(16).fill(0);
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) matrix[column * 4 + row] = rows[row][column];
    matrix[12 + row] = translation[row];
  }
  matrix[15] = 1;
  return matrix;
}

function circleMatrix(options, count, index) {
  const center = options.center ?? [0, 0, 0];
  const rows = turnAbout(AXES.indexOf(options.axis ?? 'y'), toRadians(circleStepDegrees(options.angle ?? 360, count) * index));
  const turnedCenter = apply(rows, center);
  return columnMajor(rows, [0, 1, 2].map(axis => center[axis] - turnedCenter[axis]));
}

// A cap at index -1 or count sits one arc step beyond the path end, along the end direction, with the end frame.
function curveMatrix(options, count, index) {
  const samples = resampleCurve(options.curve, Math.max(count, 2));
  const step = curveLength(options.curve) / (samples.length - 1);
  const clamped = Math.min(Math.max(index, 0), samples.length - 1);
  const { point, direction } = samples[clamped];
  const length = Math.hypot(...direction) || 1;
  const beyond = index - clamped;
  return columnMajor(turnXOnto(direction), [0, 1, 2].map(axis => point[axis] + direction[axis] / length * step * beyond));
}

function copyPlacements(mesh, options, count) {
  if (options.shape === 'circle') {
    const axisIndex = AXES.indexOf(options.axis ?? 'y');
    const center = options.center ?? [0, 0, 0];
    const angle = options.angle ?? 360;
    const stepDegrees = circleStepDegrees(angle, count);
    return Array.from({ length: count }, (_, copy) => {
      const matrix = turnAbout(axisIndex, toRadians(stepDegrees * copy));
      return point => {
        const turned = apply(matrix, [0, 1, 2].map(axis => point[axis] - center[axis]));
        return [0, 1, 2].map(axis => center[axis] + turned[axis]);
      };
    });
  }
  if (options.shape === 'curve') {
    const samples = resampleCurve(options.curve, Math.max(count, 2));
    return samples.slice(0, count).map(({ point, direction }) => {
      const matrix = turnXOnto(direction);
      return vertex => {
        const turned = apply(matrix, vertex);
        return [0, 1, 2].map(axis => point[axis] + turned[axis]);
      };
    });
  }
  return Array.from({ length: count }, (_, copy) => {
    const matrix = stepMatrix(mesh, options, copy, count);
    return vertex => applyMatrix(matrix, vertex);
  });
}

// A transform copy is the transform to the power `index`, then moved by `index` times the constant and relative offset.
function transformStepMatrix(mesh, options, index) {
  const power = matrixPower(options.transform, index);
  if (options.offset === undefined && options.relativeOffset === undefined) return power;
  const bounds = meshBounds(mesh);
  const offset = options.offset ?? [0, 0, 0];
  const relative = options.relativeOffset ?? [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    power[12 + axis] += index * (offset[axis] + relative[axis] * (bounds.max[axis] - bounds.min[axis]));
  }
  return power;
}

// The matrix of copy `index` for caps (index -1 and `count`) and for the shapes with a step.
function stepMatrix(mesh, options, index, count) {
  if (options.shape === 'circle') return circleMatrix(options, count, index);
  if (options.shape === 'curve') return curveMatrix(options, count, index);
  if (options.shape === 'transform') return transformStepMatrix(mesh, options, index);
  const step = lineStep(mesh, options);
  return translationMatrix(step.map(component => component * index));
}

/**
 * arrayMesh plus the layouts of the array modifier: `shape` "circle" (`axis`, `center`, `angle`) turns copies about an
 * axis, "curve" (`curve`) puts them at equal arc lengths along a polyline with +x following it, `fitLength` picks the
 * count from a length, and `randomize` ({ seed, translation, rotation, scale }) jitters every copy. Without any of
 * these it is arrayMesh, byte for byte.
 */
export function arrayMeshShaped(mesh, options = {}) {
  const fail = (field, value, expected) => {
    throw new RangeError(`array ${field} ${JSON.stringify(value)} is not valid. Pass ${expected}.`);
  };
  const shaped = normalizeArrayShape(options, fail);
  const { count: givenCount, merge = 0, name = 'array' } = options;
  const lineOptions = { ...options, ...shaped };
  if (!usesArrayShape(lineOptions)) return arrayMesh(mesh, options);
  const count = shaped.fitLength === undefined ? givenCount ?? 2 : fittedCount(mesh, lineOptions);
  if (!Number.isInteger(count) || count < 1 || count > MAX_ARRAY_COPIES) fail('count', count, `a whole number from 1 to ${MAX_ARRAY_COPIES}`);
  const placements = copyPlacements(mesh, lineOptions, count);
  const bounds = meshBounds(mesh);
  const pivot = [0, 1, 2].map(axis => (bounds.min[axis] + bounds.max[axis]) / 2);
  const random = shaped.randomize ? createRandom(shaped.randomize.seed) : null;
  const builder = new MeshBuilder(mesh);
  for (let copy = 0; copy < count; copy++) {
    const jitter = random ? jitterFor(shaped.randomize, random, pivot) : point => point;
    const place = placements[copy];
    const vertexMap = new Uint32Array(mesh.vertexCount);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const source = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
      const [x, y, z] = place(jitter(source));
      vertexMap[vertex] = builder.addVertex(x, y, z);
    }
    const tags = copy === count - 1 && count > 1 ? [`${name}.last`] : [];
    for (let face = 0; face < mesh.faceCount; face++) copyFace(builder, mesh, face, vertexMap, { tags });
  }
  const hasCaps = lineOptions.startCap !== undefined || lineOptions.endCap !== undefined;
  const arrayed = builder.build();
  const built = hasCaps ? addArrayCaps(arrayed, lineOptions, count, index => stepMatrix(mesh, lineOptions, index, count)) : arrayed;
  if (!(merge > 0)) return built;
  return removeCoincidentFaces(mergeByDistance(built, merge).mesh).mesh;
}
