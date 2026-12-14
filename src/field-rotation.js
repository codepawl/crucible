import { compileNode, isPlainObject, partsOf, requireScalar, vectorValue } from './expression.js';
import { registerFieldOperator, registerFieldSource } from './mesh-fields.js';

// Rotation and matrix operators of the field language, kept apart from the vector basics in mesh-fields.js.
// Angles are radians and an Euler triple is X then Y then Z (the rotation of a node), like sin and cos.
//
//   { "rotate": [vector, axis, angle] }          turn a vector about an axis
//   { "align": [direction, axis] }               Euler angles that turn an axis (default +Y) onto the direction
//   { "frame": { "normal", "tangent", "primary", "secondary" } }  Euler angles of the frame from a normal and a tangent
//   { "transform": [point, move, euler, size] }  scale, rotate, then move a point (move, euler and size are optional)

const UP = Object.freeze([0, 1, 0]);
const PARALLEL_LIMIT = 1 - 1e-12;
const GIMBAL_LIMIT = 1 - 1e-9;

function normalizedOrZero(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return length === 0 ? [0, 0, 0] : [vector[0] / length, vector[1] / length, vector[2] / length];
}

/** Rodrigues rotation of a vector about an axis; a zero axis leaves the vector as it is. */
export function rotateAboutAxis(vector, axis, angle) {
  const unit = normalizedOrZero(axis);
  if (unit[0] === 0 && unit[1] === 0 && unit[2] === 0) return [...vector];
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const along = unit[0] * vector[0] + unit[1] * vector[1] + unit[2] * vector[2];
  const crossed = [
    unit[1] * vector[2] - unit[2] * vector[1],
    unit[2] * vector[0] - unit[0] * vector[2],
    unit[0] * vector[1] - unit[1] * vector[0],
  ];
  return vector.map((component, axisIndex) => component * cosine + crossed[axisIndex] * sine + unit[axisIndex] * along * (1 - cosine));
}

/** Rotation matrix (row major, 9 numbers) for XYZ Euler angles: Rz * Ry * Rx. */
export function eulerMatrix([angleX, angleY, angleZ]) {
  const [sinX, cosX, sinY, cosY, sinZ, cosZ] = [Math.sin(angleX), Math.cos(angleX), Math.sin(angleY), Math.cos(angleY), Math.sin(angleZ), Math.cos(angleZ)];
  return [
    cosZ * cosY, cosZ * sinY * sinX - sinZ * cosX, cosZ * sinY * cosX + sinZ * sinX,
    sinZ * cosY, sinZ * sinY * sinX + cosZ * cosX, sinZ * sinY * cosX - cosZ * sinX,
    -sinY, cosY * sinX, cosY * cosX,
  ];
}

function dot(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function cross(left, right) {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

// The XYZ Euler angles of a rotation given by the images of +X, +Y and +Z (its columns).
function eulerOfColumns(columns) {
  const entry = (row, column) => columns[column][row];
  if (Math.abs(entry(2, 0)) >= GIMBAL_LIMIT) {
    return [Math.atan2(-entry(1, 2), entry(1, 1)), Math.asin(Math.max(-1, Math.min(1, -entry(2, 0)))), 0];
  }
  return [Math.atan2(entry(2, 1), entry(2, 2)), Math.asin(-entry(2, 0)), Math.atan2(entry(1, 0), entry(0, 0))];
}

// A turn by half a circle needs some axis across the one being turned; the world X axis wins unless it lies along it.
function perpendicularTo(unit) {
  const helper = Math.abs(unit[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const along = dot(helper, unit);
  return normalizedOrZero(helper.map((component, axis) => component - along * unit[axis]));
}

/** XYZ Euler angles of the shortest turn that takes an axis (default +Y) onto the direction; a zero direction or axis gives no turn. */
export function alignEuler(direction, from = UP) {
  const target = normalizedOrZero(direction);
  const source = from === UP ? UP : normalizedOrZero(from);
  if ((target[0] === 0 && target[1] === 0 && target[2] === 0) || (source[0] === 0 && source[1] === 0 && source[2] === 0)) return [0, 0, 0];
  const cosine = dot(source, target);
  let axis = cross(source, target);
  if (cosine <= -PARALLEL_LIMIT) axis = from === UP ? [1, 0, 0] : perpendicularTo(source);
  const angle = Math.acos(Math.min(1, Math.max(-1, cosine)));
  return eulerOfColumns([[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(basis => rotateAboutAxis(basis, axis, angle)));
}

const AXIS_INDEX = Object.freeze({ x: 0, y: 1, z: 2 });
const FRAME_KEYS = Object.freeze(['normal', 'tangent', 'primary', 'secondary']);
const TANGENT_LIMIT = 1e-9;

function axisName(value, label, fallback) {
  const name = value ?? fallback;
  if (typeof name !== 'string' || !Object.hasOwn(AXIS_INDEX, name)) throw new TypeError(`Field expression: frame ${label} must be 'x', 'y' or 'z'.`);
  return AXIS_INDEX[name];
}

// The tangent with its part along the normal removed; when none is left (zero, or parallel to the normal) the world axis
// least aligned with the normal stands in, so the same inputs always give the same frame.
function secondaryDirection(unitNormal, tangent) {
  const byAlignment = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].sort((left, right) => Math.abs(dot(left, unitNormal)) - Math.abs(dot(right, unitNormal)));
  for (const candidate of [tangent, ...byAlignment]) {
    const unit = normalizedOrZero(candidate);
    const along = dot(unit, unitNormal);
    const flat = unit.map((component, axis) => component - along * unitNormal[axis]);
    if (Math.hypot(...flat) > TANGENT_LIMIT) return normalizedOrZero(flat);
  }
  return perpendicularTo(unitNormal);
}

/**
 * XYZ Euler angles of the right-handed frame whose primary axis points along the normal and whose secondary axis is as
 * close to the tangent as it can be; the third axis completes the frame. A zero normal gives no turn.
 */
export function frameEuler(normal, tangent, primary, secondary) {
  const unitNormal = normalizedOrZero(normal);
  if (unitNormal[0] === 0 && unitNormal[1] === 0 && unitNormal[2] === 0) return [0, 0, 0];
  const unitSecondary = secondaryDirection(unitNormal, tangent);
  const isForward = (primary + 1) % 3 === secondary;
  const completing = cross(unitNormal, unitSecondary).map(component => (isForward ? component : -component));
  const columns = new Array(3);
  columns[primary] = unitNormal;
  columns[secondary] = unitSecondary;
  columns[3 - primary - secondary] = completing;
  return eulerOfColumns(columns);
}

// `operand` names the argument that is wrong, so a recipe with three vectors tells which one to fix.
function vectorOperand(value, operator, operand, example) {
  if (value.kind !== 'vector') throw new TypeError(`Field expression: ${operator} ${operand} needs a vector, such as ${example}.`);
  return value.parts;
}

// One result per element is shared by the three parts, so a vector result is computed once per element.
function sharedVector(compute) {
  let cachedIndex = -1;
  let cachedResult = null;
  return axis => index => {
    if (index !== cachedIndex) {
      cachedResult = compute(index);
      cachedIndex = index;
    }
    return cachedResult[axis];
  };
}

function readVector(parts, index) {
  return [parts[0](index), parts[1](index), parts[2](index)];
}

function buildRotate([vector, axis, angle]) {
  const vectorParts = vectorOperand(vector, 'rotate', 'vector', '[1, 0, 0]');
  const axisParts = vectorOperand(axis, 'rotate', 'axis', '[0, 1, 0]');
  const angleAt = requireScalar(angle, 'rotate angle');
  const part = sharedVector(index => rotateAboutAxis(readVector(vectorParts, index), readVector(axisParts, index), angleAt(index)));
  return vectorValue(part(0), part(1), part(2));
}

function buildAlign([direction, axis]) {
  const directionParts = vectorOperand(direction, 'align', 'direction', '[0, 1, 0]');
  const axisParts = axis === undefined ? null : vectorOperand(axis, 'align', 'axis', '[0, 0, 1]');
  const part = sharedVector(index => (axisParts ? alignEuler(readVector(directionParts, index), readVector(axisParts, index)) : alignEuler(readVector(directionParts, index))));
  return vectorValue(part(0), part(1), part(2));
}

function buildTransform([point, move, euler, size]) {
  const pointParts = vectorOperand(point, 'transform', 'point', '[1, 0, 0]');
  const moveParts = move === undefined ? null : partsOf(move);
  const eulerParts = euler === undefined ? null : vectorOperand(euler, 'transform', 'euler', '[0, 0, 1.57]');
  const sizeParts = size === undefined ? null : partsOf(size);
  const part = sharedVector(index => {
    const scaled = readVector(pointParts, index).map((component, axis) => (sizeParts ? component * sizeParts[axis](index) : component));
    const matrix = eulerParts ? eulerMatrix(readVector(eulerParts, index)) : null;
    const turned = matrix
      ? [0, 1, 2].map(row => matrix[row * 3] * scaled[0] + matrix[row * 3 + 1] * scaled[1] + matrix[row * 3 + 2] * scaled[2])
      : scaled;
    return turned.map((component, axis) => (moveParts ? component + moveParts[axis](index) : component));
  });
  return vectorValue(part(0), part(1), part(2));
}

export const ROTATION_OPERATORS = Object.freeze({
  rotate: { min: 3, max: 3, build: buildRotate },
  align: { min: 1, max: 2, build: buildAlign },
  transform: { min: 1, max: 4, build: buildTransform },
});

function compileFrame(node, state, depth) {
  const settings = node.frame;
  if (!isPlainObject(settings)) throw new TypeError(`Field expression: frame takes { ${FRAME_KEYS.join(', ')} }.`);
  for (const key of Object.keys(settings)) {
    if (!FRAME_KEYS.includes(key)) throw new TypeError(`Field expression: frame does not take ${JSON.stringify(key.slice(0, 24))}; fields: ${FRAME_KEYS.join(', ')}.`);
  }
  if (settings.normal === undefined || settings.tangent === undefined) throw new TypeError('Field expression: frame needs a "normal" and a "tangent", each a vector such as [0, 0, 1].');
  const primary = axisName(settings.primary, 'primary', 'y');
  const secondary = axisName(settings.secondary, 'secondary', 'xyz'[(primary + 1) % 3]);
  if (primary === secondary) throw new TypeError('Field expression: frame primary and secondary must be different axes.');
  const normalParts = vectorOperand(compileNode(settings.normal, state, depth + 1), 'frame', 'normal', '[0, 0, 1]');
  const tangentParts = vectorOperand(compileNode(settings.tangent, state, depth + 1), 'frame', 'tangent', '[1, 0, 0]');
  const part = sharedVector(index => frameEuler(readVector(normalParts, index), readVector(tangentParts, index), primary, secondary));
  return vectorValue(part(0), part(1), part(2));
}

for (const [name, operator] of Object.entries(ROTATION_OPERATORS)) registerFieldOperator(name, operator);
registerFieldSource('frame', compileFrame);
