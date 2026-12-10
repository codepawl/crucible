import { requireFiniteInRange } from './modeling-limits.js';

// Shared by curve fill and curve offset: check [x, y, z] lists, find the plane a flat curve lies in, and find the
// first place a drawn outline crosses itself or another one.

const NO_AREA = 1e-12;

/** A copy of the points, or an error that names the call, the field and what to pass. */
export function checkPoints(functionName, field, points, minimum, maximum) {
  const valid = Array.isArray(points)
    && points.length >= minimum
    && points.length <= maximum
    && points.every(point => (Array.isArray(point) || ArrayBuffer.isView(point)) && point.length === 3 && Array.from(point).every(Number.isFinite));
  if (!valid) {
    throw new TypeError(`${functionName}: ${field} needs ${minimum} to ${maximum} points of three finite numbers, such as [[0, 0, 0], [1, 0, 0], [1, 1, 0]].`);
  }
  return points.map(point => Array.from(point));
}

/** The same ring without a last point that repeats the first, so a closed outline can be given either way. */
export function dropClosingPoint(points) {
  const first = points[0];
  const last = points.at(-1);
  const repeated = points.length > 1 && first.every((value, axis) => value === last[axis]);
  return repeated ? points.slice(0, -1) : points;
}

export function checkTolerance(functionName, tolerance) {
  requireFiniteInRange(functionName, 'tolerance', tolerance, 0, 1e6);
  return tolerance;
}

function subtract(first, second) {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

function cross(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function unit(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function newellNormal(points) {
  const normal = [0, 0, 0];
  points.forEach((current, index) => {
    const next = points[(index + 1) % points.length];
    normal[0] += (current[1] - next[1]) * (current[2] + next[2]);
    normal[1] += (current[2] - next[2]) * (current[0] + next[0]);
    normal[2] += (current[0] - next[0]) * (current[1] + next[1]);
  });
  return normal;
}

// An open path that bends in one plane has no enclosed area, so the plane comes from its first two turning segments.
function turningNormal(points) {
  for (let index = 1; index + 1 < points.length; index++) {
    const normal = cross(subtract(points[index], points[index - 1]), subtract(points[index + 1], points[index]));
    if (Math.hypot(...normal) > NO_AREA) return normal;
  }
  return [0, 0, 0];
}

function boundsDiagonal(points) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], point[axis]);
      high[axis] = Math.max(high[axis], point[axis]);
    }
  }
  return Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
}

/**
 * The plane of the first ring: `normal` follows the winding (right hand rule), `u` and `v` span the plane with
 * u x v = normal, `deviation` is the farthest any of `allPoints` lies from it, `extent` the bounding box diagonal.
 */
export function planeOf(functionName, ring, allPoints = ring) {
  let normal = newellNormal(ring);
  if (Math.hypot(...normal) < NO_AREA) normal = turningNormal(ring);
  if (Math.hypot(...normal) < NO_AREA) {
    throw new RangeError(`${functionName}: the points lie on one line and enclose no area. Pass points that bend, such as [[0, 0, 0], [1, 0, 0], [1, 1, 0]].`);
  }
  normal = unit(normal);
  const origin = [0, 1, 2].map(axis => ring.reduce((sum, point) => sum + point[axis], 0) / ring.length);
  const absolute = normal.map(Math.abs);
  const smallest = absolute.indexOf(Math.min(...absolute));
  const axis = [0, 0, 0];
  axis[smallest] = 1;
  const u = unit(cross(axis, normal));
  const v = cross(normal, u);
  const deviation = Math.max(...allPoints.map(point => Math.abs(dot(subtract(point, origin), normal))));
  return { origin, normal, u, v, deviation, extent: boundsDiagonal(allPoints) };
}

export function toPlane(plane, point) {
  const offset = subtract(point, plane.origin);
  return [dot(offset, plane.u), dot(offset, plane.v)];
}

export function fromPlane(plane, flat) {
  return [0, 1, 2].map(axis => plane.origin[axis] + plane.u[axis] * flat[0] + plane.v[axis] * flat[1]);
}

function orientation(first, second, third) {
  return (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0]);
}

function onSegment(start, end, point) {
  return point[0] >= Math.min(start[0], end[0]) && point[0] <= Math.max(start[0], end[0])
    && point[1] >= Math.min(start[1], end[1]) && point[1] <= Math.max(start[1], end[1]);
}

function segmentsMeet(startA, endA, startB, endB) {
  const d1 = orientation(startB, endB, startA);
  const d2 = orientation(startB, endB, endA);
  const d3 = orientation(startA, endA, startB);
  const d4 = orientation(startA, endA, endB);
  if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  return (d1 === 0 && onSegment(startB, endB, startA))
    || (d2 === 0 && onSegment(startB, endB, endA))
    || (d3 === 0 && onSegment(startA, endA, startB))
    || (d4 === 0 && onSegment(startA, endA, endB));
}

function segmentsOfRing({ points, closed }) {
  const count = closed ? points.length : points.length - 1;
  return Array.from({ length: count }, (_, index) => ({ start: points[index], end: points[(index + 1) % points.length] }));
}

/**
 * The first pair of segments that cross or touch, in flat [x, y] rings `{ points, closed }`, as
 * { ringA, segmentA, ringB, segmentB }; segments that follow each other in one ring only share their end and are skipped.
 */
export function firstCrossing(rings) {
  const lists = rings.map(segmentsOfRing);
  for (let ringA = 0; ringA < lists.length; ringA++) {
    for (let segmentA = 0; segmentA < lists[ringA].length; segmentA++) {
      for (let ringB = ringA; ringB < lists.length; ringB++) {
        const firstB = ringB === ringA ? segmentA + 1 : 0;
        for (let segmentB = firstB; segmentB < lists[ringB].length; segmentB++) {
          const sameRing = ringA === ringB;
          const count = lists[ringA].length;
          const neighbours = sameRing && (segmentB === segmentA + 1 || (rings[ringA].closed && segmentA === 0 && segmentB === count - 1));
          if (neighbours) continue;
          const a = lists[ringA][segmentA];
          const b = lists[ringB][segmentB];
          if (segmentsMeet(a.start, a.end, b.start, b.end)) return { ringA, segmentA, ringB, segmentB };
        }
      }
    }
  }
  return null;
}

/** Whether a flat point lies inside a flat closed ring (even-odd rule). */
export function pointInRing(point, ring) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const a = ring[index];
    const b = ring[previous];
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
