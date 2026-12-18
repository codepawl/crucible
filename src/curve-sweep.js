import { MAX_CURVE_POINTS } from './curve-operations.js';
import { sweepSamples, taperAt } from './modeling-bezier.js';
import { requireFiniteInRange } from './modeling-limits.js';
import { sampleCountOf, sampleSpline } from './modeling-splines.js';

// A curve swept into a mesh with a thickness and a roll that change along it. Each point may carry its own `radius`
// and `tilt`; `taper` and `twist` ramp over the whole length. The ring frames are rotation-minimising (parallel
// transport), so the profile never spins unless `tilt` or `twist` asks it to.
//
// Order at one ring: size = radius(point values, interpolated) x taper(length fraction);
// roll = tilt(point values, interpolated) + twist x length fraction, turned about the tangent after the frame.

export const CURVE_SHAPE_KINDS = ['bezier', 'poly'];
const DEFAULT_RADIUS = 0.05;
const DEFAULT_MAX_VERTICES = 250000;
const MAX_RADIUS = 1e6;
const MAX_TILT = 1000;
const MAX_TWIST = 1e4;
// Samples per segment, matching sweep.resolution in packages/scene-v2/src/geo.js; maxVertices still bounds the mesh.
const MAX_RESOLUTION = 256;
const FULL_TURN = Math.PI * 2;
const TURN_TOLERANCE = 1e-9;
// A size under this is a point: an open end may be that thin, the middle may not.
const TIP_SIZE = 1e-6;

function readPoints(points, closed) {
  const minimum = closed ? 3 : 2;
  if (!Array.isArray(points) || points.length < minimum || points.length > MAX_CURVE_POINTS) {
    throw new RangeError(`sweepCurve: points needs ${minimum} to ${MAX_CURVE_POINTS} entries, each [x, y, z] or { position, radius, tilt }.`);
  }
  return points.map((point, index) => {
    const entry = Array.isArray(point) ? { position: point } : point;
    const position = entry?.position;
    if (!Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)) {
      throw new TypeError(`sweepCurve: points[${index}] needs three finite numbers, as [x, y, z] or { position: [x, y, z] }.`);
    }
    return entry;
  });
}

function readPointValues(entries, field, fallback, low, high) {
  return entries.map((entry, index) => {
    const value = entry[field] ?? fallback;
    requireFiniteInRange('sweepCurve', `points[${index}].${field}`, value, low, high);
    return value;
  });
}

function readTaper(taper) {
  if (taper === undefined) return null;
  const valid = Array.isArray(taper) && taper.length >= 2 && taper.length <= 64 && taper.every(factor => Number.isFinite(factor) && factor >= 0 && factor <= MAX_RADIUS);
  if (!valid) throw new RangeError('sweepCurve: taper needs 2 to 64 size factors that are not negative, such as [1, 0.2] for a start-to-end ramp.');
  return taper;
}

function readProfile(profile) {
  if (profile === undefined) return null;
  const valid = Array.isArray(profile) && profile.length >= 3 && profile.length <= 256 && profile.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite));
  if (!valid) throw new RangeError('sweepCurve: profile needs 3 to 256 points of two numbers, such as [[1, 0], [0, 1], [-1, 0], [0, -1]].');
  return profile;
}

function readOptions(options) {
  const { closed = false, kind = 'bezier', radius = DEFAULT_RADIUS, twist = 0, resolution = 12, radialSegments = 8, maxVertices = DEFAULT_MAX_VERTICES } = options;
  if (typeof closed !== 'boolean') throw new TypeError('sweepCurve: closed must be true or false.');
  if (!CURVE_SHAPE_KINDS.includes(kind)) throw new RangeError(`sweepCurve: kind was ${JSON.stringify(kind)}; pass one of ${CURVE_SHAPE_KINDS.join(', ')}.`);
  requireFiniteInRange('sweepCurve', 'radius', radius, 0, MAX_RADIUS);
  requireFiniteInRange('sweepCurve', 'twist', twist, -MAX_TWIST, MAX_TWIST);
  requireFiniteInRange('sweepCurve', 'resolution', resolution, 1, MAX_RESOLUTION, true);
  requireFiniteInRange('sweepCurve', 'radialSegments', radialSegments, 3, 128, true);
  requireFiniteInRange('sweepCurve', 'maxVertices', maxVertices, 3, 1000000, true);
  const turns = twist / FULL_TURN;
  if (closed && Math.abs(turns - Math.round(turns)) > TURN_TOLERANCE) {
    throw new RangeError(`sweepCurve: twist was ${twist} on a closed curve; the last ring must meet the first, so pass a whole number of turns (a multiple of ${FULL_TURN}), such as ${Math.round(turns) * FULL_TURN}.`);
  }
  return { closed, kind, radius, twist, resolution, radialSegments, maxVertices };
}

// Point values for every sample: linear in the span parameter between neighbouring points, the same equal steps in which the samples sit.
function interpolateValues(values, sampleCount, { closed, kind, resolution }) {
  if (kind === 'poly') return values;
  const count = values.length;
  return Array.from({ length: sampleCount }, (_, sample) => {
    const span = Math.floor(sample / resolution);
    if (!closed && span >= count - 1) return values[count - 1];
    const weight = (sample % resolution) / resolution;
    const from = values[span];
    const to = values[(span + 1) % count];
    return from + (to - from) * weight;
  });
}

function arcFractions(points, closed) {
  const distances = [0];
  for (let index = 1; index < points.length; index++) {
    distances.push(distances[index - 1] + Math.hypot(...points[index].map((value, axis) => value - points[index - 1][axis])));
  }
  const closing = closed ? Math.hypot(...points[0].map((value, axis) => value - points.at(-1)[axis])) : 0;
  const total = distances.at(-1) + closing;
  return distances.map(distance => (total > 0 ? distance / total : 0));
}

function estimateVertices(sampleCount, sides, closed) {
  const rings = sampleCount + (closed ? 1 : 0);
  return rings * sides * 2 + (closed ? 0 : 2 * (sides + 1));
}

// A zero size in the middle of a curve would pinch the tube shut into zero-area faces, so only an end may be zero.
function refuseZeroInside(radii, taper, closed) {
  const inside = (count, index) => closed || (index > 0 && index < count - 1);
  radii.forEach((value, index) => {
    if (inside(radii.length, index) && value < TIP_SIZE) {
      throw new RangeError(`sweepCurve: points[${index}].radius is ${value} in the middle of the curve, which would pinch it shut. Only the first or last point of an open curve may be 0 (it becomes a point); give this one at least ${TIP_SIZE}.`);
    }
  });
  taper?.forEach((value, index) => {
    if (inside(taper.length, index) && value < TIP_SIZE) {
      throw new RangeError(`sweepCurve: taper[${index}] is ${value} in the middle of the curve, which would pinch it shut. Only the last factor of an open curve may be 0 (it becomes a point); give this one at least ${TIP_SIZE}.`);
    }
  });
  if (closed && taper && taper[0] < TIP_SIZE) throw new RangeError(`sweepCurve: taper[0] is ${taper[0]} on a closed curve, which would pinch it shut. Give it at least ${TIP_SIZE}.`);
}

// The unit direction of the segment from one point to the next, or null for a repeat.
function directionBetween(from, to) {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  return length < 1e-12 ? null : [(to[0] - from[0]) / length, (to[1] - from[1]) / length, (to[2] - from[2]) / length];
}

// The radius of the bend at sample `index`: a poly corner counts as the circle that would fit in half the shorter
// neighbouring segment; a smooth curve uses the turn of the tangent over the chord around the sample.
function bendRadiusAt(samples, index, { closed, kind }) {
  const count = samples.points.length;
  const before = closed ? (index + count - 1) % count : index - 1;
  const after = closed ? (index + 1) % count : index + 1;
  if (before < 0 || after >= count) return Infinity;
  const [previous, current, next] = [samples.points[before], samples.points[index], samples.points[after]];
  const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
  if (kind === 'poly') {
    const incoming = directionBetween(previous, current);
    const outgoing = directionBetween(current, next);
    if (!incoming || !outgoing) return Infinity;
    const angle = Math.acos(Math.min(1, Math.max(-1, dot(incoming, outgoing))));
    const shorter = Math.min(Math.hypot(...current.map((value, axis) => value - previous[axis])), Math.hypot(...next.map((value, axis) => value - current[axis])));
    return angle < 1e-9 ? Infinity : shorter / 2 / Math.tan(angle / 2);
  }
  const angle = Math.acos(Math.min(1, Math.max(-1, dot(samples.tangents[before], samples.tangents[after]))));
  const chord = Math.hypot(...next.map((value, axis) => value - previous[axis]));
  return angle < 1e-9 ? Infinity : chord / angle;
}

// A warning, not an error, for the first place the bend is tighter than the tube: there the inside of the bend folds over itself.
function bendWarnings({ samples, sizes, profile, settings, pointCount }) {
  const extent = profile ? Math.max(...profile.map(point => Math.hypot(point[0], point[1]))) : 1;
  const tip = index => !settings.closed && (index === 0 || index === sizes.length - 1);
  for (let index = 0; index < sizes.length; index++) {
    const radius = sizes[index] * extent;
    if (tip(index) || radius < TIP_SIZE) continue;
    const bendRadius = bendRadiusAt(samples, index, settings);
    if (bendRadius < radius) {
      const nearest = settings.kind === 'poly' ? index : Math.round(index / settings.resolution);
      const point = Math.min(nearest, pointCount - 1);
      return [{
        code: 'bend-tighter-than-radius',
        point,
        bendRadius,
        radius,
        message: `sweepCurve: near points[${point}] the bend radius ${bendRadius} is smaller than the tube radius ${radius}, so the inside of the bend folds over itself. Spread the points, lower the radius there, or round the corner.`,
      }];
    }
  }
  return [];
}

/**
 * Sweeps a round or custom `profile` along a curve through `points` with a size and roll that change along it.
 * `points` are [x, y, z] or { position, radius, tilt, handleIn, handleOut }; a point's `radius` (default: `radius`) and
 * `tilt` (radians, default 0) are interpolated linearly in the span parameter between points. `taper` is a list of size
 * factors spread over the length; `twist` is the extra roll, in radians, from start to end (a whole number of turns
 * when `closed`, so the loop meets itself). Returns { positions, normals, uvs, indices }.
 */
export function sweepCurve(points, options = {}) {
  const settings = readOptions(options);
  const entries = readPoints(points, settings.closed);
  const radii = readPointValues(entries, 'radius', settings.radius, 0, MAX_RADIUS);
  const tilts = readPointValues(entries, 'tilt', 0, -MAX_TILT, MAX_TILT);
  const taper = readTaper(options.taper);
  const profile = readProfile(options.profile);
  if (settings.closed && taper && taper[0] !== taper.at(-1)) {
    throw new RangeError(`sweepCurve: taper starts at ${taper[0]} and ends at ${taper.at(-1)} on a closed curve, which would leave a step where the loop meets. Start and end on the same factor, or open the curve.`);
  }
  refuseZeroInside(radii, taper, settings.closed);
  if (!radii.some(radius => radius > 0)) throw new RangeError('sweepCurve: every radius is 0. Give at least one point a radius above 0.');
  const spline = { type: settings.kind, closed: settings.closed, points: settings.kind === 'poly' ? entries.map(entry => entry.position) : entries };
  const sides = profile ? profile.length : settings.radialSegments;
  const sampleCount = sampleCountOf(spline, settings.resolution);
  const vertices = estimateVertices(sampleCount, sides, settings.closed);
  if (vertices > settings.maxVertices) {
    throw new RangeError(`sweepCurve: the sweep needs ${vertices} vertices, over maxVertices ${settings.maxVertices}. Lower resolution or radialSegments, or use fewer points.`);
  }
  const samples = sampleSpline(spline, settings.resolution);
  const interpolation = { closed: settings.closed, kind: settings.kind, resolution: settings.resolution };
  const fractions = arcFractions(samples.points, settings.closed);
  const sampleTilts = interpolateValues(tilts, samples.points.length, interpolation);
  const ringRolls = sampleTilts.map((tilt, index) => tilt + settings.twist * fractions[index]);
  const ringScales = interpolateValues(radii, samples.points.length, interpolation);
  const mesh = sweepSamples({ ...samples, closed: settings.closed, radius: 1, taper, profile, radialSegments: settings.radialSegments, ringScales, ringRolls });
  const ringSizes = ringScales.map((scale, index) => scale * taperAt(taper, fractions[index]));
  mesh.warnings = bendWarnings({ samples, sizes: ringSizes, profile, settings, pointCount: entries.length });
  return mesh;
}
