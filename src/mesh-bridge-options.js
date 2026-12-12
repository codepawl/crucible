import { invalidField } from './field-error.js';
import { facePolygons, buildPolygonMesh, faceOfCorner } from './mesh-polygons.js';

// Options of bridge_edge_loops (merge, smoothness, profile) and grid_fill (span, offset). Kept apart from mesh-bridge.js
// so a bridge or a grid fill that uses none of them runs the plain code path.

export const BRIDGE_OPTION_FIELDS = Object.freeze(['merge', 'mergeFactor', 'smoothness', 'profileFactor', 'profileShape']);
export const GRID_FILL_OPTION_FIELDS = Object.freeze(['span', 'offset']);
export const BRIDGE_PROFILE_SHAPES = Object.freeze(['smooth', 'sphere', 'sharp']);
export const MAX_PROFILE_FACTOR = 4;
export const MAX_GRID_OFFSET = 4096;

const libraryFail = (field, value, expected) => invalidField(field, value, expected);

function number(value, field, minimum, maximum, fail) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw fail(field, value, `a number from ${minimum} to ${maximum}`);
  }
  return value;
}

/**
 * Check the bridge options, which are all off by default. Returns null when none is given, so the plain bridge runs,
 * and otherwise the options with their defaults. `fail(field, value, expected)` builds the error to throw.
 */
export function readBridgeOptions(options, segments, fail = libraryFail) {
  const given = BRIDGE_OPTION_FIELDS.filter(field => options[field] !== undefined);
  if (given.length === 0) return null;
  const { merge, mergeFactor, smoothness, profileFactor, profileShape } = options;
  if (merge !== undefined && typeof merge !== 'boolean') throw fail('merge', merge, 'true or false (default false)');
  if (mergeFactor !== undefined) number(mergeFactor, 'mergeFactor', 0, 1, fail);
  if (smoothness !== undefined) number(smoothness, 'smoothness', 0, 1, fail);
  if (profileFactor !== undefined) number(profileFactor, 'profileFactor', -MAX_PROFILE_FACTOR, MAX_PROFILE_FACTOR, fail);
  if (profileShape !== undefined && !BRIDGE_PROFILE_SHAPES.includes(profileShape)) {
    throw fail('profileShape', profileShape, `one of ${BRIDGE_PROFILE_SHAPES.join(', ')} (default smooth)`);
  }
  if (mergeFactor !== undefined && !merge) throw fail('mergeFactor', mergeFactor, 'unset unless merge is true, since only a merge uses it');
  const shaping = (smoothness ?? 0) !== 0 || (profileFactor ?? 0) !== 0;
  if (merge && (shaping || (segments ?? 1) > 1)) {
    throw fail('merge', merge, 'false when segments is above 1 or smoothness or profileFactor is set, since a merge leaves no rows to shape');
  }
  if (shaping && (segments ?? 1) < 2) throw fail('segments', segments ?? 1, 'at least 2 when smoothness or profileFactor is set, since the shape acts on the rows between the loops');
  return { merge: merge ?? false, mergeFactor: mergeFactor ?? 0.5, smoothness: smoothness ?? 0, profileFactor: profileFactor ?? 0, profileShape: profileShape ?? 'smooth' };
}

/** Check the grid fill options. Returns null when none is given. */
export function readGridFillOptions(options, fail = libraryFail) {
  const { span, offset } = options;
  if (span === undefined && offset === undefined) return null;
  if (span !== undefined && (!Number.isInteger(span) || span < 1)) throw fail('span', span, 'a whole number from 1 up to half the loop length minus 1, such as 2');
  if (offset !== undefined && (!Number.isInteger(offset) || Math.abs(offset) > MAX_GRID_OFFSET)) {
    throw fail('offset', offset, `a whole number from -${MAX_GRID_OFFSET} to ${MAX_GRID_OFFSET}, such as 1`);
  }
  return { span: span ?? null, offset: offset ?? 0 };
}

const pointOf = (mesh, vertex) => [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
const subtract = (first, second) => first.map((value, axis) => value - second[axis]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = vector => {
  const length = Math.hypot(...vector);
  return length === 0 ? [0, 0, 0] : vector.map(value => value / length);
};

function faceNormal(mesh, face) {
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  const sum = [0, 0, 0];
  for (let corner = start; corner < end; corner++) {
    const here = pointOf(mesh, mesh.cornerVertices[corner]);
    const there = pointOf(mesh, mesh.cornerVertices[corner + 1 === end ? start : corner + 1]);
    const part = cross(here, there);
    for (let axis = 0; axis < 3; axis++) sum[axis] += part[axis];
  }
  return unit(sum);
}

/** For each vertex of a boundary loop, the unit direction in which its faces continue past the loop (zero when they cancel). */
function loopTangents(mesh, loop) {
  const sums = new Map();
  loop.corners.forEach(corner => {
    const face = faceOfCorner(mesh, corner);
    const end = mesh.faceOffsets[face + 1];
    const from = mesh.cornerVertices[corner];
    const to = mesh.cornerVertices[corner + 1 === end ? mesh.faceOffsets[face] : corner + 1];
    const outward = unit(cross(unit(subtract(pointOf(mesh, to), pointOf(mesh, from))), faceNormal(mesh, face)));
    for (const vertex of [from, to]) {
      const sum = sums.get(vertex) ?? [0, 0, 0];
      sums.set(vertex, sum.map((value, axis) => value + outward[axis]));
    }
  });
  return new Map([...sums].map(([vertex, sum]) => [vertex, unit(sum)]));
}

const PROFILE_CURVES = {
  smooth: fraction => 4 * fraction * (1 - fraction),
  sphere: fraction => 2 * Math.sqrt(fraction * (1 - fraction)),
  sharp: fraction => 1 - Math.abs(2 * fraction - 1),
};

function hermite(start, end, startSlope, endSlope, fraction) {
  const squared = fraction * fraction;
  const cubed = squared * fraction;
  const weights = [2 * cubed - 3 * squared + 1, cubed - 2 * squared + fraction, -2 * cubed + 3 * squared, cubed - squared];
  return start.map((value, axis) => weights[0] * value + weights[1] * startSlope[axis] + weights[2] * end[axis] + weights[3] * endSlope[axis]);
}

/**
 * Positions of the rows between the loops, as rows[row - 1][index] for row 1 to segments - 1. Each starts on the straight
 * line between a vertex and its partner. `smoothness` blends toward a cubic curve that leaves each loop the way its own
 * faces continue (so a bridge between two facing squares bulges outward). `profileFactor` then pushes the row away from
 * the middle of the row by factor x shape(t) x the distance between the partners.
 */
export function bridgeRowPoints(mesh, loops, near, far, segments, options) {
  const tangents = loops.map(loop => loopTangents(mesh, loop));
  const nearTangent = vertex => tangents[0].get(vertex) ?? tangents[1].get(vertex) ?? [0, 0, 0];
  const farTangent = vertex => tangents[1].get(vertex) ?? tangents[0].get(vertex) ?? [0, 0, 0];
  const rows = [];
  let smallestFactor = -Infinity;
  for (let row = 1; row < segments; row++) {
    const fraction = row / segments;
    const straight = near.map((vertex, index) => {
      const start = pointOf(mesh, vertex);
      const end = pointOf(mesh, far[index]);
      return start.map((value, axis) => value + (end[axis] - value) * fraction);
    });
    const middle = [0, 1, 2].map(axis => straight.reduce((sum, point) => sum + point[axis], 0) / straight.length);
    rows.push(straight.map((point, index) => {
      const start = pointOf(mesh, near[index]);
      const end = pointOf(mesh, far[index]);
      const distance = Math.hypot(...subtract(end, start));
      const slopeStart = nearTangent(near[index]).map(value => value * distance);
      const slopeEnd = farTangent(far[index]).map(value => -value * distance);
      const curved = hermite(start, end, slopeStart, slopeEnd, fraction);
      const outward = unit(subtract(point, middle));
      const reach = PROFILE_CURVES[options.profileShape](fraction) * distance;
      const push = options.profileFactor * reach;
      const radius = Math.hypot(...subtract(point, middle));
      if (reach > 0 && radius > 1e-9) smallestFactor = Math.max(smallestFactor, -radius / reach);
      return point.map((value, axis) => value + options.smoothness * (curved[axis] - value) + push * outward[axis]);
    }));
  }
  if (options.profileFactor < 0 && options.profileFactor <= smallestFactor + 1e-9) {
    throw new RangeError(`profileFactor: got ${options.profileFactor}; expected a number above ${smallestFactor} for this bridge, since a lower one pulls a row onto the centre line or through it. Pass a factor above ${smallestFactor}.`);
  }
  return rows;
}

function refuseOverSharedEdges(polygons) {
  const faceCounts = new Map();
  for (const { vertices } of polygons) {
    vertices.forEach((vertex, corner) => {
      const next = vertices[(corner + 1) % vertices.length];
      const key = vertex < next ? `${vertex}:${next}` : `${next}:${vertex}`;
      faceCounts.set(key, (faceCounts.get(key) ?? 0) + 1);
    });
  }
  if ([...faceCounts.values()].some(count => count > 2)) {
    throw new RangeError('The loops are too close to merge: the weld would leave an edge shared by more than two faces. Bridge them with merge: false, or remove the faces between them first.');
  }
}

/**
 * Join two loops by merging each vertex with its partner into one vertex at `factor` of the way from the near loop to
 * the far one, instead of adding a strip. A face that would end up with one vertex twice is refused.
 */
export function mergeBridgeLoops(mesh, near, far, factor) {
  const replacement = new Map();
  const extraPositions = [];
  const extraSources = [];
  near.forEach((vertex, index) => {
    if (far[index] === vertex) return;
    const start = pointOf(mesh, vertex);
    const end = pointOf(mesh, far[index]);
    extraPositions.push(start.map((value, axis) => value + (end[axis] - value) * factor));
    extraSources.push({ from: vertex, to: far[index], t: factor });
    replacement.set(vertex, mesh.vertexCount + extraPositions.length - 1);
    replacement.set(far[index], mesh.vertexCount + extraPositions.length - 1);
  });
  const polygons = facePolygons(mesh).map(polygon => {
    const vertices = polygon.vertices.map(vertex => replacement.get(vertex) ?? vertex);
    if (new Set(vertices).size !== vertices.length) {
      throw new RangeError('The loops are too close to merge: the weld would make a face touch one vertex twice, because one face lies between them. Bridge them with merge: false, or remove the faces between them first.');
    }
    return { ...polygon, vertices };
  });
  refuseOverSharedEdges(polygons);
  return { mesh: buildPolygonMesh(mesh, polygons, extraPositions, extraSources), mergedVertices: extraPositions.length };
}
