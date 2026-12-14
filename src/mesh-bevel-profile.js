import { invalidField } from './field-error.js';

// A custom bevel profile: a polyline in the unit square from (0, 1), on the first face, to (1, 0), on the second. The corner
// of the original edge is (1, 1), so a straight line is the chamfer and a line through (1, 1) keeps the edge sharp.
// Mirrors the superellipse samples of mesh-bevel.js: `segments` points spaced evenly along the length of the polyline.

export const MIN_PROFILE_POINTS = 2;
export const MAX_PROFILE_POINTS = 32;
const END_TOLERANCE = 1e-9;
const EXAMPLE = 'a list of 2 to 32 points [x, y] in the unit square from [0, 1] to [1, 0], x never decreasing and y never increasing, such as [[0, 1], [0.5, 0.8], [1, 0]]';

/** Why `points` is not a usable profile curve, as the text that follows "expected", or null when it is fine. */
export function profileCurveProblem(points) {
  if (!Array.isArray(points) || points.length < MIN_PROFILE_POINTS || points.length > MAX_PROFILE_POINTS) return EXAMPLE;
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) return `${EXAMPLE}, each point two finite numbers`;
    if (point[0] < 0 || point[0] > 1 || point[1] < 0 || point[1] > 1) return `${EXAMPLE}, each coordinate from 0 to 1`;
  }
  const first = points[0];
  const last = points[points.length - 1];
  if (Math.abs(first[0]) > END_TOLERANCE || Math.abs(first[1] - 1) > END_TOLERANCE) return `${EXAMPLE}, starting at [0, 1]`;
  if (Math.abs(last[0] - 1) > END_TOLERANCE || Math.abs(last[1]) > END_TOLERANCE) return `${EXAMPLE}, ending at [1, 0]`;
  for (let index = 1; index < points.length; index++) {
    const [previousX, previousY] = points[index - 1];
    const [x, y] = points[index];
    if (x < previousX || y > previousY) return `${EXAMPLE}; point ${index} goes back (x must not decrease, y must not increase)`;
    if (x === previousX && y === previousY) return `${EXAMPLE}; point ${index} repeats point ${index - 1}`;
  }
  return null;
}

export function requireProfileCurve(points, label = 'profile') {
  const problem = profileCurveProblem(points);
  if (problem) throw invalidField(label, points, problem);
}

function segmentLengths(points) {
  return points.slice(1).map((point, index) => Math.hypot(point[0] - points[index][0], point[1] - points[index][1]));
}

/** Where the curve crosses the diagonal y = x, squared: the scalar `profile` that corners and clamping use (0.5 circle, 0.25 line). */
export function curveProfileValue(points, label = 'profile') {
  requireProfileCurve(points, label);
  for (let index = 1; index < points.length; index++) {
    const startGap = points[index - 1][1] - points[index - 1][0];
    const endGap = points[index][1] - points[index][0];
    if (endGap > 0) continue;
    const fraction = startGap === endGap ? 0 : startGap / (startGap - endGap);
    const crossing = points[index - 1][0] + fraction * (points[index][0] - points[index - 1][0]);
    return crossing * crossing;
  }
  return 0.25;
}

/** `segments + 1` points evenly spaced along the curve, in the shape mesh-bevel.js reads: { xValues, yValues }. */
export function curveChords(points, segments) {
  const lengths = segmentLengths(points);
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const xValues = new Float64Array(segments + 1);
  const yValues = new Float64Array(segments + 1);
  let index = 0;
  let walked = 0;
  for (let step = 0; step <= segments; step++) {
    const target = (total * step) / segments;
    while (index < lengths.length - 1 && walked + lengths[index] < target) {
      walked += lengths[index];
      index++;
    }
    const fraction = Math.min(1, Math.max(0, (target - walked) / lengths[index]));
    xValues[step] = points[index][0] + fraction * (points[index + 1][0] - points[index][0]);
    yValues[step] = points[index][1] + fraction * (points[index + 1][1] - points[index][1]);
  }
  xValues[0] = 0;
  yValues[0] = 1;
  xValues[segments] = 1;
  yValues[segments] = 0;
  return { xValues, yValues };
}
