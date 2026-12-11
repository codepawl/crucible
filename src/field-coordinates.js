import { isBoundedNumber, isPlainObject, requireScalar, scalarValue, vectorValue, compileNode } from './expression.js';
import { registerFieldOperator, registerFieldSource } from './mesh-fields.js';

// Coordinate systems and a float curve for the field language. Angles are radians; the angle is measured from +X toward
// +Y in the XY plane (like atan2), and the spherical polar angle from +Z. Each pair is an exact inverse, and a point on
// the axis (radius 0) has angle 0.
//
//   { "polar": [x, y] }          vec(radius, angle, 0)           { "fromPolar": [radius, angle] }  vec(x, y, 0)
//   { "cylindrical": [v] }       vec(radius, angle, z)           { "fromCylindrical": [v] }        vec(x, y, z)
//   { "spherical": [v] }         vec(radius, angle, polar)       { "fromSpherical": [v] }          vec(x, y, z)
//   { "curve": { "value": n, "points": [[x, y], ...], "interpolation": "linear" | "smooth" } }

export const MIN_CURVE_POINTS = 2;
export const MAX_CURVE_POINTS = 32;
const CURVE_KEYS = ['value', 'points', 'interpolation'];
const INTERPOLATIONS = ['linear', 'smooth'];

function coordinateError(message) {
  return new TypeError(`Field expression: ${message}`);
}

function requireVector(value, label) {
  if (value.kind !== 'vector') throw coordinateError(`${label} needs a vector.`);
  return value.parts;
}

function polarValue([horizontal, vertical]) {
  const readX = requireScalar(horizontal, 'polar');
  const readY = requireScalar(vertical, 'polar');
  return vectorValue(index => Math.hypot(readX(index), readY(index)), index => Math.atan2(readY(index), readX(index)), () => 0);
}

function fromPolarValue([radius, angle]) {
  const readRadius = requireScalar(radius, 'fromPolar');
  const readAngle = requireScalar(angle, 'fromPolar');
  return vectorValue(index => readRadius(index) * Math.cos(readAngle(index)), index => readRadius(index) * Math.sin(readAngle(index)), () => 0);
}

function cylindricalValue([operand]) {
  const [readX, readY, readZ] = requireVector(operand, 'cylindrical');
  return vectorValue(index => Math.hypot(readX(index), readY(index)), index => Math.atan2(readY(index), readX(index)), readZ);
}

function fromCylindricalValue([operand]) {
  const [readRadius, readAngle, readZ] = requireVector(operand, 'fromCylindrical');
  return vectorValue(index => readRadius(index) * Math.cos(readAngle(index)), index => readRadius(index) * Math.sin(readAngle(index)), readZ);
}

function sphericalValue([operand]) {
  const [readX, readY, readZ] = requireVector(operand, 'spherical');
  const radiusAt = index => Math.hypot(readX(index), readY(index), readZ(index));
  const polarAt = index => {
    const radius = radiusAt(index);
    return radius === 0 ? 0 : Math.acos(Math.min(1, Math.max(-1, readZ(index) / radius)));
  };
  return vectorValue(radiusAt, index => Math.atan2(readY(index), readX(index)), polarAt);
}

function fromSphericalValue([operand]) {
  const [readRadius, readAngle, readPolar] = requireVector(operand, 'fromSpherical');
  const flatAt = index => readRadius(index) * Math.sin(readPolar(index));
  return vectorValue(index => flatAt(index) * Math.cos(readAngle(index)), index => flatAt(index) * Math.sin(readAngle(index)), index => readRadius(index) * Math.cos(readPolar(index)));
}

const vectorOperator = (min, max, build) => ({ min, max, build });

export const COORDINATE_OPERATORS = Object.freeze({
  polar: vectorOperator(2, 2, polarValue),
  fromPolar: vectorOperator(2, 2, fromPolarValue),
  cylindrical: vectorOperator(1, 1, cylindricalValue),
  fromCylindrical: vectorOperator(1, 1, fromCylindricalValue),
  spherical: vectorOperator(1, 1, sphericalValue),
  fromSpherical: vectorOperator(1, 1, fromSphericalValue),
});

for (const [name, operator] of Object.entries(COORDINATE_OPERATORS)) registerFieldOperator(name, operator);

// ---------------------------------------------------------------------------------------------------------------
// The curve: a float curve through 2 to 32 points, clamped to the first and last value outside them.

function checkedPoints(points) {
  const reason = `curve points must be a list of ${MIN_CURVE_POINTS} to ${MAX_CURVE_POINTS} [x, y] pairs`;
  if (!Array.isArray(points) || points.length < MIN_CURVE_POINTS || points.length > MAX_CURVE_POINTS) throw coordinateError(`${reason}.`);
  points.forEach((point, position) => {
    const isPair = Array.isArray(point) && point.length === 2 && isBoundedNumber(point[0]) && isBoundedNumber(point[1]);
    if (!isPair) throw coordinateError(`${reason}; point ${position} is not two finite numbers.`);
    if (position > 0 && !(point[0] > points[position - 1][0])) throw coordinateError(`curve point ${position} has x ${point[0]}, which must be above the previous x ${points[position - 1][0]}.`);
  });
  return points;
}

// Monotone cubic slopes (Fritsch and Carlson): the curve passes through every point and never overshoots between them.
function smoothSlopes(points) {
  const secants = points.slice(1).map((point, position) => (point[1] - points[position][1]) / (point[0] - points[position][0]));
  return points.map((_, position) => {
    if (position === 0) return secants[0];
    if (position === points.length - 1) return secants[position - 1];
    const before = secants[position - 1];
    const after = secants[position];
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
}

function segmentAt(points, input) {
  let low = 0;
  let high = points.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (points[middle][0] <= input) low = middle;
    else high = middle - 1;
  }
  return low;
}

function curveEvaluator(points, interpolation) {
  const slopes = interpolation === 'smooth' ? smoothSlopes(points) : null;
  const last = points.length - 1;
  return input => {
    if (!(input > points[0][0])) return points[0][1];
    if (input >= points[last][0]) return points[last][1];
    const segment = segmentAt(points, input);
    const [startX, startY] = points[segment];
    const [endX, endY] = points[segment + 1];
    const width = endX - startX;
    const fraction = (input - startX) / width;
    if (!slopes) return startY + (endY - startY) * fraction;
    const squared = fraction * fraction;
    const cubed = squared * fraction;
    return (2 * cubed - 3 * squared + 1) * startY + (cubed - 2 * squared + fraction) * width * slopes[segment]
      + (-2 * cubed + 3 * squared) * endY + (cubed - squared) * width * slopes[segment + 1];
  };
}

function compileCurve(node, state, depth) {
  const settings = node.curve;
  if (!isPlainObject(settings)) throw coordinateError(`curve takes { ${CURVE_KEYS.join(', ')} }.`);
  for (const key of Object.keys(settings)) {
    if (!CURVE_KEYS.includes(key)) throw coordinateError(`curve does not take ${JSON.stringify(key.slice(0, 24))}; fields: ${CURVE_KEYS.join(', ')}.`);
  }
  if (settings.value === undefined) throw coordinateError('curve needs a "value", the number expression to look up.');
  const interpolation = settings.interpolation ?? 'linear';
  if (!INTERPOLATIONS.includes(interpolation)) throw coordinateError(`curve interpolation must be one of ${INTERPOLATIONS.join(', ')}.`);
  const points = checkedPoints(settings.points);
  const readValue = requireScalar(compileNode(settings.value, state, depth + 1), 'curve');
  const lookUp = curveEvaluator(points, interpolation);
  return scalarValue(index => lookUp(readValue(index)));
}

registerFieldSource('curve', compileCurve);
