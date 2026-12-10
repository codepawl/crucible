import { MAX_CURVE_POINTS } from './curve-operations.js';
import { checkPoints, checkTolerance, dropClosingPoint, firstCrossing, fromPlane, planeOf, toPlane } from './curve-planar.js';
import { requireFiniteInRange } from './modeling-limits.js';

// Offsets a flat curve sideways by a distance in its own plane. Positive distances go to the left of the direction of
// travel, seen from the side the right-hand-rule normal points to.

export const OFFSET_JOINS = ['miter', 'round'];
export const MAX_OFFSET_ARC_SEGMENTS = 16;
// A miter longer than this many offset distances is cut off flat (a bevel), so a sharp corner cannot shoot out a spike.
export const MITER_LIMIT = 4;
const STRAIGHT = 1e-9;

function unitDirection(from, to) {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  return [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
}

function leftOf(direction) {
  return [-direction[1], direction[0]];
}

function shifted(point, normal, distance) {
  return [point[0] + normal[0] * distance, point[1] + normal[1] * distance];
}

// The points that replace one vertex: where the previous offset segment ends and the next one starts.
function cornerPoints(point, before, after, distance, join, arcSegments) {
  const normalBefore = leftOf(before);
  const normalAfter = leftOf(after);
  const turn = before[0] * after[1] - before[1] * after[0];
  const alignment = before[0] * after[0] + before[1] * after[1];
  if (Math.abs(turn) < STRAIGHT && alignment > 0) return [shifted(point, normalBefore, distance)];
  if (Math.abs(turn) < STRAIGHT) return null;
  const outside = turn * distance < 0;
  const bisector = [normalBefore[0] + normalAfter[0], normalBefore[1] + normalAfter[1]];
  const miterScale = 1 / Math.max(1 + alignment, STRAIGHT);
  const miterRatio = Math.sqrt(2 * miterScale);
  const miter = shifted(point, bisector, distance * miterScale);
  if (!outside) return [miter];
  if (join === 'miter' && miterRatio <= MITER_LIMIT) return [miter];
  if (join === 'miter') return [shifted(point, normalBefore, distance), shifted(point, normalAfter, distance)];
  const startAngle = Math.atan2(normalBefore[1], normalBefore[0]);
  const sweep = Math.atan2(normalBefore[0] * normalAfter[1] - normalBefore[1] * normalAfter[0], alignment);
  return Array.from({ length: arcSegments + 1 }, (_, step) => {
    const angle = startAngle + sweep * step / arcSegments;
    return [point[0] + Math.cos(angle) * distance, point[1] + Math.sin(angle) * distance];
  });
}

function offsetFlat(flat, distance, closed, join, arcSegments) {
  const count = flat.length;
  const directions = Array.from({ length: closed ? count : count - 1 }, (_, index) => unitDirection(flat[index], flat[(index + 1) % count]));
  const result = [];
  const exits = [];
  const entries = [];
  for (let index = 0; index < count; index++) {
    const isEnd = !closed && (index === 0 || index === count - 1);
    let corner;
    if (isEnd) {
      const direction = index === 0 ? directions[0] : directions[count - 2];
      corner = [shifted(flat[index], leftOf(direction), distance)];
    } else {
      corner = cornerPoints(flat[index], directions[(index + directions.length - 1) % directions.length], directions[index % directions.length], distance, join, arcSegments);
      if (!corner) throw new RangeError(`offsetCurve: the curve turns back on itself at point ${index}. Remove the doubled-back segment.`);
    }
    entries.push(corner[0]);
    exits.push(corner.at(-1));
    result.push(...corner);
  }
  directions.forEach((direction, index) => {
    const entry = entries[(index + 1) % count];
    const exit = exits[index];
    if ((entry[0] - exit[0]) * direction[0] + (entry[1] - exit[1]) * direction[1] <= 0) {
      throw new RangeError(`offsetCurve: an offset of ${distance} is more than the curve allows; segment ${index} would turn inside out. Use a smaller distance.`);
    }
  });
  return result;
}

/**
 * Offsets a flat curve of [x, y, z] points by `distance` in its plane. Corners that open up are mitered (cut flat when
 * the miter is longer than 4 distances) or, with `join: 'round'`, rounded with `arcSegments` pieces. An offset that turns a
 * segment inside out or crosses itself is refused, so a result is always a simple curve that follows the original.
 */
export function offsetCurve(points, distance, { closed = false, join = 'miter', arcSegments = 8, tolerance } = {}) {
  requireFiniteInRange('offsetCurve', 'distance', distance, -1e6, 1e6);
  requireFiniteInRange('offsetCurve', 'arcSegments', arcSegments, 1, MAX_OFFSET_ARC_SEGMENTS, true);
  if (!OFFSET_JOINS.includes(join)) throw new RangeError(`offsetCurve: join was ${JSON.stringify(join)}; pass one of ${OFFSET_JOINS.join(', ')}.`);
  const checked = checkPoints('offsetCurve', 'points', points, closed ? 3 : 2, MAX_CURVE_POINTS);
  const ring = closed ? dropClosingPoint(checked) : checked;
  if (ring.length < (closed ? 3 : 2)) throw new RangeError('offsetCurve: a closed curve needs at least 3 different points.');
  const plane = planeOf('offsetCurve', ring);
  const allowed = tolerance ?? plane.extent * 1e-4;
  checkTolerance('offsetCurve', allowed);
  if (plane.deviation > allowed) {
    throw new RangeError(`offsetCurve: the curve is not flat. The farthest point is ${plane.deviation} from the best-fit plane and the tolerance is ${allowed}. Flatten the points or pass a larger tolerance.`);
  }
  const flat = ring.map(point => toPlane(plane, point));
  flat.forEach((point, index) => {
    const next = flat[(index + 1) % flat.length];
    if ((closed || index < flat.length - 1) && Math.hypot(next[0] - point[0], next[1] - point[1]) < STRAIGHT) {
      throw new RangeError(`offsetCurve: points ${index} and ${(index + 1) % flat.length} are the same point. Remove the repeat.`);
    }
  });
  const moved = offsetFlat(flat, distance, closed, join, arcSegments);
  const crossing = firstCrossing([{ points: moved, closed }]);
  if (crossing) {
    throw new RangeError(`offsetCurve: an offset of ${distance} makes the curve cross itself (its segments ${crossing.segmentA} and ${crossing.segmentB} meet). Use a smaller distance or fewer sharp turns.`);
  }
  return moved.map(point => fromPlane(plane, point));
}
