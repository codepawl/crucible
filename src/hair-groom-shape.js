// Hair shape strokes: trim, resample, straighten and roll. Like the texture strokes they act on every strand and keep the
// root where it is. A strand keeps its number of points, so trim and resample spread the same points along the path.
// Every step is a pure function of the strand and the stroke.

import { normalized } from './particles.js';
import { invalidField } from './field-error.js';
import { finiteNumber, knownKeys, vectorOfThree } from './agent-recipe-checks.js';

export const SHAPE_TYPES = ['trim', 'resample', 'straighten', 'roll'];

const OPTION_KEYS = {
  trim: ['type', 'length', 'fraction'],
  resample: ['type'],
  straighten: ['type', 'amount'],
  roll: ['type', 'axis', 'angle', 'fraction'],
};
const MAXIMUM_ANGLE = 100;

/** Check one shape stroke and return it with every default filled in. */
export function normalizeShapeStroke(stroke, path) {
  knownKeys(stroke, OPTION_KEYS[stroke.type], path);
  if (stroke.type === 'resample') return { type: 'resample' };
  if (stroke.type === 'straighten') return { type: 'straighten', amount: finiteNumber(stroke.amount ?? 1, `${path}.amount`, 0, 1) };
  if (stroke.type === 'trim') return normalizeTrim(stroke, path);
  const axis = vectorOfThree(stroke.axis, `${path}.axis`, 1000);
  if (!Math.hypot(...axis)) {
    throw invalidField(`${path}.axis`, axis, 'an axis that is not [0, 0, 0], such as [0, 0, 1]');
  }
  return {
    type: 'roll',
    axis,
    angle: finiteNumber(stroke.angle, `${path}.angle`, -MAXIMUM_ANGLE, MAXIMUM_ANGLE),
    fraction: finiteNumber(stroke.fraction ?? 0.3, `${path}.fraction`, 0.01, 1),
  };
}

function normalizeTrim(stroke, path) {
  if ((stroke.length === undefined) === (stroke.fraction === undefined)) {
    throw invalidField(path, 'trim with both or neither of length and fraction', 'exactly one of `length` (metres, such as 0.05) or `fraction` (0 to 1 of each strand, such as 0.5)');
  }
  if (stroke.length !== undefined) return { type: 'trim', length: finiteNumber(stroke.length, `${path}.length`, 0.0001, 10000) };
  return { type: 'trim', fraction: finiteNumber(stroke.fraction, `${path}.fraction`, 0.01, 1) };
}

/** Lengths and the roll axis are given in the surface node's space; this puts them in world space. */
export function scaleShapeStroke(stroke, factor, directionToWorld) {
  if (stroke.type === 'trim' && stroke.length !== undefined) return { ...stroke, length: stroke.length * factor };
  if (stroke.type === 'roll') return { ...stroke, axis: directionToWorld(stroke.axis) };
  return stroke;
}

export const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
export const add = (a, b) => a.map((value, axis) => value + b[axis]);
export const scale = (a, factor) => a.map(value => value * factor);
export const mix = (a, b, amount) => a.map((value, axis) => value + (b[axis] - value) * amount);
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const vectorLength = vector => Math.hypot(vector[0], vector[1], vector[2]);
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const MINIMUM_LENGTH = 1e-12;

/** The vector scaled to length 1, or null when it is shorter than a picometre. */
export function unit(vector) {
  const size = vectorLength(vector);
  return size > MINIMUM_LENGTH ? scale(vector, 1 / size) : null;
}

export function distancesAlong(points) {
  const distances = [0];
  for (let ring = 1; ring < points.length; ring++) {
    distances.push(distances[ring - 1] + vectorLength(subtract(points[ring], points[ring - 1])));
  }
  return distances;
}

export function pointAt(points, distances, target) {
  let segment = 1;
  while (segment < points.length - 1 && distances[segment] < target) segment++;
  const span = distances[segment] - distances[segment - 1];
  return mix(points[segment - 1], points[segment], span > 0 ? (target - distances[segment - 1]) / span : 0);
}

// The same number of points, evenly spaced over the first `length` of the path; the root and the cut end are exact.
function spreadOver(points, length) {
  const distances = distancesAlong(points);
  const rings = points.length - 1;
  return points.map((point, ring) => {
    if (ring === 0) return point;
    if (ring === rings && length >= distances[rings]) return point;
    return pointAt(points, distances, (length * ring) / rings);
  });
}

function trimStrand(points, stroke) {
  const total = distancesAlong(points).at(-1);
  const wanted = stroke.length ?? total * stroke.fraction;
  return wanted >= total ? points : spreadOver(points, wanted);
}

function straightenStrand(points, stroke) {
  const distances = distancesAlong(points);
  const total = distances.at(-1);
  if (!total) return points;
  const line = subtract(points.at(-1), points[0]);
  return points.map((point, ring) => mix(point, add(points[0], scale(line, distances[ring] / total)), stroke.amount));
}

function rotatedAbout(vector, axis, angle) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const along = scale(axis, dot(axis, vector) * (1 - cosine));
  return add(add(scale(vector, cosine), scale(cross(axis, vector), sine)), along);
}

// Each segment in the last `fraction` of the length turns about the axis by more of the angle the nearer it is to the
// tip (none where the roll starts, all of it at the tip), so the end winds up; segment lengths stay.
function rollStrand(points, stroke) {
  const distances = distancesAlong(points);
  const total = distances.at(-1);
  const start = total * (1 - stroke.fraction);
  const axis = normalized(stroke.axis);
  const rolled = [...points];
  for (let ring = 1; ring < points.length; ring++) {
    const middle = (distances[ring] + distances[ring - 1]) / 2;
    if (middle <= start) continue;
    const turn = stroke.angle * ((middle - start) / (total - start));
    const segment = subtract(points[ring], points[ring - 1]);
    rolled[ring] = add(rolled[ring - 1], rotatedAbout(segment, axis, turn));
  }
  return rolled;
}

/** Apply a shape stroke to one strand's control points. */
export function applyShapeStroke(points, stroke) {
  if (stroke.type === 'trim') return trimStrand(points, stroke);
  if (stroke.type === 'resample') return spreadOver(points, distancesAlong(points).at(-1));
  if (stroke.type === 'straighten') return straightenStrand(points, stroke);
  return rollStrand(points, stroke);
}
