import { MAX_CURVE_POINTS } from './curve-operations.js';
import { sweepSamples } from './modeling-bezier.js';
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
const FULL_TURN = Math.PI * 2;
const TURN_TOLERANCE = 1e-9;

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
  requireFiniteInRange('sweepCurve', 'resolution', resolution, 1, 64, true);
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
  return sweepSamples({ ...samples, closed: settings.closed, radius: 1, taper, profile, radialSegments: settings.radialSegments, ringScales, ringRolls });
}
