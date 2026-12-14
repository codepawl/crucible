import { MAX_CURVE_POINTS, curveLength, resampleCurve } from './curve-operations.js';
import { checkPoints, checkTolerance } from './curve-planar.js';
import { resolveHandles } from './modeling-bezier.js';
import { MAX_RESAMPLE_COUNT, requireFiniteInRange } from './modeling-limits.js';

// Edits of a polyline curve given as [x, y, z] points: reverse, subdivide, split, join, close, open and resample.
// Every function returns new arrays and leaves its input alone.

export const HANDLE_TYPES = ['auto', 'vector', 'aligned', 'free'];
const SAME_POINT = 1e-9;
const DEFAULT_JOIN_TOLERANCE = 1e-6;

function distance(first, second) {
  return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]);
}

function mix(first, second, weight) {
  return first.map((value, axis) => value + (second[axis] - value) * weight);
}

function pointsOf(functionName, points, minimum = 2) {
  return checkPoints(functionName, 'points', points, minimum, MAX_CURVE_POINTS);
}

/** The curve walked the other way. */
export function reverseCurve(points) {
  return pointsOf('reverseCurve', points, 1).reverse();
}

/** Inserts `parts - 1` evenly spaced points into segment `segment`, the one from point `segment` to the next. */
export function subdivideSegment(points, segment, { parts = 2, closed = false } = {}) {
  const copy = pointsOf('subdivideSegment', points);
  const segments = closed ? copy.length : copy.length - 1;
  requireFiniteInRange('subdivideSegment', 'segment', segment, 0, segments - 1, true);
  requireFiniteInRange('subdivideSegment', 'parts', parts, 2, 64, true);
  if (copy.length + parts - 1 > MAX_CURVE_POINTS) {
    throw new RangeError(`subdivideSegment: the result would hold ${copy.length + parts - 1} points; at most ${MAX_CURVE_POINTS}. Use fewer parts or fewer points.`);
  }
  const from = copy[segment];
  const to = copy[(segment + 1) % copy.length];
  const inserted = Array.from({ length: parts - 1 }, (_, index) => mix(from, to, (index + 1) / parts));
  copy.splice(segment + 1, 0, ...inserted);
  return copy;
}

/** Inserts `parts - 1` evenly spaced points into every segment, so the shape stays the same and the point count grows. */
export function subdivideCurve(points, { parts = 2, closed = false } = {}) {
  const copy = pointsOf('subdivideCurve', points);
  requireFiniteInRange('subdivideCurve', 'parts', parts, 2, 64, true);
  const segments = closed ? copy.length : copy.length - 1;
  const total = copy.length + segments * (parts - 1);
  if (total > MAX_CURVE_POINTS) {
    throw new RangeError(`subdivideCurve: the result would hold ${total} points; at most ${MAX_CURVE_POINTS}. Use fewer parts or fewer points.`);
  }
  const result = [];
  for (let segment = 0; segment < segments; segment++) {
    result.push(copy[segment]);
    for (let part = 1; part < parts; part++) result.push(mix(copy[segment], copy[(segment + 1) % copy.length], part / parts));
  }
  if (!closed) result.push(copy.at(-1));
  return result.map(point => [...point]);
}

function segmentEnds(points, index) {
  return [points[index], points[(index + 1) % points.length]];
}

// A zero-length segment has no direction, so it takes the nearest real segment after it, then the nearest one before it.
function tangentOfSegment(points, closed, segment) {
  const count = closed ? points.length : points.length - 1;
  const isReal = index => distance(...segmentEnds(points, index)) >= SAME_POINT;
  const forward = Array.from({ length: count - segment }, (_, offset) => segment + offset).find(isReal);
  const real = forward ?? Array.from({ length: segment }, (_, offset) => segment - 1 - offset).find(isReal);
  const [from, to] = segmentEnds(points, real);
  const length = distance(from, to);
  return to.map((value, axis) => (value - from[axis]) / length);
}

/**
 * The point and unit tangent at `fraction` (0 to 1) of the curve's length: { point, tangent }. At a corner the tangent
 * is the one of the segment that ends there; at the start it is the first segment's.
 */
export function sampleCurve(points, fraction, { closed = false } = {}) {
  const copy = pointsOf('sampleCurve', points);
  requireFiniteInRange('sampleCurve', 'fraction', fraction, 0, 1);
  const total = curveLength(copy, closed);
  if (!(total > SAME_POINT)) throw new RangeError('sampleCurve: the curve has no length. Move its points apart.');
  const found = pointAtDistance(copy, closed, fraction * total);
  return { point: found.point, tangent: tangentOfSegment(copy, closed, found.segment) };
}

function pointAtDistance(points, closed, target) {
  const last = closed ? points.length : points.length - 1;
  let travelled = 0;
  for (let index = 0; index < last; index++) {
    const from = points[index];
    const to = points[(index + 1) % points.length];
    const length = distance(from, to);
    if (travelled + length >= target || index === last - 1) {
      const weight = length < SAME_POINT ? 0 : Math.min(1, Math.max(0, (target - travelled) / length));
      return { segment: index, weight, point: mix(from, to, weight) };
    }
    travelled += length;
  }
  throw new RangeError('splitCurve: the curve has no segments.');
}

/**
 * Cuts the curve at `fraction` (0 to 1) of its length. An open curve gives { first, second } that share the cut point.
 * A closed curve gives one open curve that starts and ends at the cut point: { first, second: null }.
 */
export function splitCurve(points, fraction, { closed = false } = {}) {
  const copy = pointsOf('splitCurve', points);
  if (closed) requireFiniteInRange('splitCurve', 'fraction', fraction, 0, 1);
  else requireFiniteInRange('splitCurve', 'fraction', fraction, 1e-9, 1 - 1e-9);
  const total = curveLength(copy, closed);
  if (!(total > SAME_POINT)) throw new RangeError('splitCurve: the curve has no length. Move its points apart.');
  const cut = pointAtDistance(copy, closed, fraction * total);
  const before = copy.slice(0, cut.segment + 1);
  const after = copy.slice(cut.segment + 1);
  if (closed) {
    return { first: [cut.point, ...after, ...before, cut.point], second: null };
  }
  const first = [...before, cut.point];
  const second = [cut.point, ...after];
  return { first: dedupeEnd(first), second: dedupeStart(second) };
}

function dedupeEnd(points) {
  const count = points.length;
  return count > 2 && distance(points[count - 1], points[count - 2]) < SAME_POINT ? points.slice(0, -1) : points;
}

function dedupeStart(points) {
  return points.length > 2 && distance(points[0], points[1]) < SAME_POINT ? points.slice(1) : points;
}

// A join point that lies on the straight line between its neighbours adds nothing, so it is dropped: that is what
// gives back the original point count after a split in the middle of a segment.
function dropStraightJoin(points, joinIndex, tolerance) {
  if (joinIndex < 1 || joinIndex >= points.length - 1) return points;
  const [previous, joint, next] = [points[joinIndex - 1], points[joinIndex], points[joinIndex + 1]];
  const span = distance(previous, next);
  if (span < SAME_POINT) return points;
  const along = mix(previous, next, distance(previous, joint) / span);
  const onLine = distance(along, joint) <= tolerance && distance(previous, joint) + distance(joint, next) - span <= tolerance;
  return onLine ? points.filter((_, index) => index !== joinIndex) : points;
}

/** Joins the end of `first` to the start of `second`; ends farther apart than `tolerance` are refused with the gap. A join point on the straight line between its neighbours is dropped. */
export function joinCurves(first, second, { tolerance = DEFAULT_JOIN_TOLERANCE } = {}) {
  const head = checkPoints('joinCurves', 'first', first, 2, MAX_CURVE_POINTS);
  const tail = checkPoints('joinCurves', 'second', second, 2, MAX_CURVE_POINTS);
  checkTolerance('joinCurves', tolerance);
  const gap = distance(head.at(-1), tail[0]);
  if (gap > tolerance) {
    throw new RangeError(`joinCurves: the end of the first curve is ${gap} from the start of the second and the tolerance is ${tolerance}. Move the ends together, pass a larger tolerance, or turn one curve around with reverseCurve.`);
  }
  const joined = dropStraightJoin([...head, ...tail.slice(1)], head.length - 1, tolerance);
  if (joined.length > MAX_CURVE_POINTS) throw new RangeError(`joinCurves: the result would hold ${joined.length} points; at most ${MAX_CURVE_POINTS}. Resample the curves first.`);
  return joined;
}

/** A closed curve from an open one: a last point within `tolerance` of the first is dropped, since closing adds that segment. */
export function closeCurve(points, { tolerance = DEFAULT_JOIN_TOLERANCE } = {}) {
  const copy = pointsOf('closeCurve', points, 3);
  checkTolerance('closeCurve', tolerance);
  const repeated = distance(copy[0], copy.at(-1)) <= tolerance;
  const kept = repeated ? copy.slice(0, -1) : copy;
  if (kept.length < 3) throw new RangeError('closeCurve: a closed curve needs at least 3 different points. Add a point.');
  return kept;
}

/** An open curve from a closed one, cut at point `index`: it starts and ends there and keeps the segment that closed the loop. */
export function openCurve(points, { index = 0 } = {}) {
  const copy = pointsOf('openCurve', points, 3);
  requireFiniteInRange('openCurve', 'index', index, 0, copy.length - 1, true);
  const rotated = [...copy.slice(index), ...copy.slice(0, index)];
  return [...rotated, rotated[0]];
}

/**
 * Points at even arc-length spacing: pass `count` points, or a `step` length (the spacing is the nearest even
 * division of the length, within half a step of `step`). A closed curve does not repeat its first point.
 */
export function resamplePoints(points, { count, step, closed = false } = {}) {
  const copy = pointsOf('resamplePoints', points);
  if ((count === undefined) === (step === undefined)) throw new TypeError('resamplePoints: pass exactly one of count (a whole number of points) or step (a length), such as { count: 16 } or { step: 0.25 }.');
  let total = count;
  if (step !== undefined) {
    requireFiniteInRange('resamplePoints', 'step', step, 1e-9, 1e9);
    const length = curveLength(copy, closed);
    const divisions = Math.max(1, Math.round(length / step));
    total = closed ? Math.max(3, divisions) : divisions + 1;
    if (total > MAX_RESAMPLE_COUNT) {
      throw new RangeError(`resamplePoints: step ${step} on a curve of length ${length} needs ${total} points; at most ${MAX_RESAMPLE_COUNT}. Pass a larger step.`);
    }
  }
  return resampleCurve(copy, total, closed).map(sample => sample.point);
}

function knotCopy(knot) {
  return { position: [...knot.position], ...(knot.handleIn ? { handleIn: [...knot.handleIn] } : {}), ...(knot.handleOut ? { handleOut: [...knot.handleOut] } : {}) };
}

function checkKnots(knots, closed) {
  const valid = Array.isArray(knots)
    && knots.length >= (closed ? 3 : 2)
    && knots.length <= MAX_CURVE_POINTS
    && knots.every(knot => knot && Array.isArray(knot.position) && knot.position.length === 3);
  if (!valid) throw new TypeError(`setHandleType: knots needs ${closed ? 3 : 2} to ${MAX_CURVE_POINTS} objects like { position: [x, y, z], handleIn: [x, y, z], handleOut: [x, y, z] }.`);
}

/**
 * Sets the handle type of the knots at `indices` (a list of numbers, or 'all') of a Bezier curve. 'auto' removes the
 * handles so they follow the neighbours; 'vector' points them a third of the way to the neighbours; 'aligned' turns
 * handleIn opposite to handleOut and keeps its length; 'free' writes the automatic handles out so each can move alone.
 */
export function setHandleType(knots, indices, type, { closed = false } = {}) {
  checkKnots(knots, closed);
  if (!HANDLE_TYPES.includes(type)) throw new RangeError(`setHandleType: type was ${JSON.stringify(type)}; pass one of ${HANDLE_TYPES.join(', ')}.`);
  const chosen = indices === 'all' ? knots.map((_, index) => index) : indices;
  if (!Array.isArray(chosen) || chosen.some(index => !Number.isInteger(index) || index < 0 || index >= knots.length)) {
    throw new RangeError(`setHandleType: indices needs whole numbers from 0 to ${knots.length - 1}, or 'all'.`);
  }
  const resolved = resolveHandles(knots.map(knotCopy), closed);
  return knots.map((knot, index) => {
    if (!chosen.includes(index)) return knotCopy(knot);
    const position = knot.position;
    if (type === 'auto') return { position: [...position] };
    if (type === 'free') return { position: [...position], handleIn: [...resolved[index].handleIn], handleOut: [...resolved[index].handleOut] };
    const previous = knots[closed ? (index + knots.length - 1) % knots.length : Math.max(index - 1, 0)].position;
    const next = knots[closed ? (index + 1) % knots.length : Math.min(index + 1, knots.length - 1)].position;
    if (type === 'vector') return { position: [...position], handleIn: mix(position, previous, 1 / 3), handleOut: mix(position, next, 1 / 3) };
    const out = resolved[index].handleOut;
    const outArm = out.map((value, axis) => value - position[axis]);
    const outLength = Math.hypot(...outArm) || 1;
    const inLength = distance(resolved[index].handleIn, position);
    return { position: [...position], handleIn: position.map((value, axis) => value - outArm[axis] / outLength * inLength), handleOut: [...out] };
  });
}
