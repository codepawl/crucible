import { MAX_CURVE_POINTS } from './curve-operations.js';
import { checkPoints, dropClosingPoint, planeOf } from './curve-planar.js';
import { requireFiniteInRange } from './modeling-limits.js';

// A curve pushed sideways by a width into a flat strip: one row of vertices on the curve, one row a width away along a
// direction. u runs 0 to 1 along the curve by length, v is 0 on the curve row and 1 on the far row.

export const RIBBON_ALIGNMENTS = ['edge', 'center'];
const NO_LENGTH = 1e-12;

function unitVector(vector, functionName, field) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (!(length > NO_LENGTH)) {
    throw new RangeError(`${functionName}: ${field} was [${vector}]; pass a direction that is not zero, such as [0, 0, 1].`);
  }
  return vector.map(value => value / length);
}

function crossOf(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

function readDirection(direction, ring) {
  if (direction !== undefined) {
    const valid = Array.isArray(direction) && direction.length === 3 && direction.every(Number.isFinite);
    if (!valid) throw new TypeError('ribbonCurve: direction needs three finite numbers, such as [0, 0, 1].');
    return unitVector(direction, 'ribbonCurve', 'direction');
  }
  try {
    return planeOf('ribbonCurve', ring).normal;
  } catch {
    throw new RangeError('ribbonCurve: the points lie on one line, so there is no normal to extrude along. Pass direction, such as [0, 0, 1].');
  }
}

function segmentTangents(ring, closed) {
  const count = closed ? ring.length : ring.length - 1;
  return Array.from({ length: count }, (_, index) => {
    const from = ring[index];
    const to = ring[(index + 1) % ring.length];
    const tangent = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    if (!(Math.hypot(...tangent) > NO_LENGTH)) {
      throw new RangeError(`ribbonCurve: points ${index} and ${(index + 1) % ring.length} are the same point. Remove the repeat.`);
    }
    return unitVector(tangent, 'ribbonCurve', 'a segment');
  });
}

// A vertex takes the average of the tangents on its two sides, so a smooth bend shades smoothly.
function vertexTangent(tangents, index, closed) {
  const before = closed ? tangents[(index + tangents.length - 1) % tangents.length] : tangents[Math.max(index - 1, 0)];
  const after = closed ? tangents[index % tangents.length] : tangents[Math.min(index, tangents.length - 1)];
  const sum = [before[0] + after[0], before[1] + after[1], before[2] + after[2]];
  return Math.hypot(...sum) > NO_LENGTH ? unitVector(sum, 'ribbonCurve', 'a corner') : after;
}

function readOptions(options) {
  const { width = 1, direction, align = 'edge', closed = false } = options;
  requireFiniteInRange('ribbonCurve', 'width', width, 1e-9, 1e6);
  if (!RIBBON_ALIGNMENTS.includes(align)) throw new RangeError(`ribbonCurve: align was ${JSON.stringify(align)}; pass one of ${RIBBON_ALIGNMENTS.join(', ')}.`);
  if (typeof closed !== 'boolean') throw new TypeError('ribbonCurve: closed must be true or false.');
  return { width, direction, align, closed };
}

/**
 * Extrudes a curve of [x, y, z] points into a flat strip of `width` along `direction` (default: the normal of a flat
 * curve). `align: 'edge'` keeps the curve on one edge, `'center'` puts it in the middle. Returns
 * `{ positions, normals, uvs, indices }`; the front faces look along the curve's left side, cross(tangent, direction).
 * A closed curve gets a seam row so u still reaches 1.
 */
export function ribbonCurve(points, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('ribbonCurve: options must be an object such as { width: 0.5, direction: [0, 0, 1] }.');
  const { width, direction, align, closed } = readOptions(options);
  const checked = checkPoints('ribbonCurve', 'points', points, closed ? 3 : 2, MAX_CURVE_POINTS);
  const ring = closed ? dropClosingPoint(checked) : checked;
  if (ring.length < (closed ? 3 : 2)) throw new RangeError('ribbonCurve: a closed curve needs at least 3 different points.');
  const axis = readDirection(direction, ring);
  const tangents = segmentTangents(ring, closed);
  const rows = closed ? ring.length + 1 : ring.length;
  const lengths = [0];
  for (let index = 1; index < rows; index++) {
    const from = ring[index - 1];
    const to = ring[index % ring.length];
    lengths.push(lengths[index - 1] + Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]));
  }
  const total = lengths.at(-1);
  const shift = align === 'center' ? -width / 2 : 0;
  const positions = new Float32Array(rows * 6);
  const normals = new Float32Array(rows * 6);
  const uvs = new Float32Array(rows * 4);
  for (let row = 0; row < rows; row++) {
    const point = ring[row % ring.length];
    const normal = unitVector(crossOf(vertexTangent(tangents, row % ring.length, closed), axis), 'ribbonCurve', 'direction along the curve (it must not run parallel to the curve)');
    for (let side = 0; side < 2; side++) {
      const slot = row * 2 + side;
      for (let component = 0; component < 3; component++) {
        positions[slot * 3 + component] = point[component] + axis[component] * (shift + side * width);
        normals[slot * 3 + component] = normal[component];
      }
      uvs[slot * 2] = lengths[row] / total;
      uvs[slot * 2 + 1] = side;
    }
  }
  const indices = new Uint32Array((rows - 1) * 6);
  for (let segment = 0; segment < rows - 1; segment++) {
    const near = segment * 2;
    indices.set([near, near + 2, near + 3, near, near + 3, near + 1], segment * 6);
  }
  return { positions, normals, uvs, indices };
}
