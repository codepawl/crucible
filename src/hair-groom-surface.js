// Groom strokes that need the root surface (#3881): `add` grows new strands on the surface under the brush and `slide` moves
// strand roots along the surface with their shape. Both are pure functions of the strokes and the seeded roots, so a seek repeats.
// They share one bounding box tree of the surface per hair build (hair-surface-index.js), so their cost follows the strands
// and strokes, not the triangle count, and `slideWork` bounds that cost.

import { createGenerator, normalized } from './particles.js';
import { buildSurfaceIndex } from './hair-surface-index.js';

export const SURFACE_STROKE_LIMITS = Object.freeze({ maxAddCount: 64, maxAddedStrands: 4096, maxSlideWork: 1_000_000 });
// A slide dab moves a root up to this fraction of the stroke radius, so a drag across the brush moves roots about one radius.
export const SLIDE_REACH = 0.5;
const ATTEMPTS_PER_STRAND = 40;

const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
const add = (a, b) => a.map((value, axis) => value + b[axis]);
const scale = (a, factor) => a.map(value => value * factor);

/** The stroke's strength at a point: zero outside the radius, `strength` at the centre, shaped by the falloff. */
export function falloffWeight(stroke, point) {
  const distance = Math.hypot(...subtract(point, stroke.center));
  if (distance >= stroke.radius) return 0;
  const inside = 1 - distance / stroke.radius;
  const shaped = stroke.falloff === 'constant' ? 1 : stroke.falloff === 'linear' ? inside : inside * inside * (3 - 2 * inside);
  return stroke.strength * shaped;
}

/** How many strands the `add` strokes of a list grow in total (before any are refused for finding no surface). */
export function addedStrandCount(strokes = []) {
  return strokes.reduce((sum, stroke) => sum + (stroke.type === 'add' ? stroke.count : 0), 0);
}

/** The strand moves the `slide` strokes of a list ask for: each slide stroke tests every strand once. */
export function slideWork(strokes = [], strandCount = 0) {
  return strokes.filter(stroke => stroke.type === 'slide').length * strandCount;
}

const indexes = new WeakMap();
function indexOf(surface) {
  if (!indexes.has(surface)) indexes.set(surface, buildSurfaceIndex(surface.triangles));
  return indexes.get(surface);
}

function pointOnTriangle(triangle, weights) {
  return triangle.points.reduce((sum, point, corner) => add(sum, scale(point, weights[corner])), [0, 0, 0]);
}

// The first slot whose running total reaches `target` (the triangle a uniform draw over the area falls in).
function slotReaching(cumulative, target) {
  let low = 0;
  let high = cumulative.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cumulative[middle] >= target) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * Append the strands of every `add` stroke to the seeded roots. A candidate spot is a random point of the surface triangles
 * under the brush; it is kept with the probability the stroke's falloff gives there, until `count` strands are kept or the
 * attempts run out (a stroke over empty air adds nothing). Added strands draw from the stroke's own seed, so they never
 * change an earlier strand, and they remember which stroke grew them (`introducedBy`) so earlier strokes do not shape them.
 */
export function appendAddedStrands(strands, surface, settings, strokes) {
  const added = [];
  for (const [strokeIndex, stroke] of strokes.entries()) {
    if (stroke.type !== 'add') continue;
    const near = indexOf(surface).trianglesInBox(stroke.center, stroke.radius);
    if (!near.length) continue;
    let running = 0;
    const cumulative = near.map(triangle => (running += triangle.area));
    let kept = 0;
    for (let attempt = 0; attempt < stroke.count * ATTEMPTS_PER_STRAND && kept < stroke.count; attempt++) {
      const random = createGenerator(stroke.seed, attempt);
      const strand = growCandidate(random, near, cumulative, surface.normals, settings);
      if (falloffWeight(stroke, strand.root) <= random()) continue;
      added.push({ ...strand, introducedBy: strokeIndex });
      kept++;
    }
  }
  return added.length ? joinStrands(strands, added) : strands;
}

function growCandidate(random, triangles, cumulative, normals, settings) {
  const triangle = triangles[slotReaching(cumulative, random() * cumulative.at(-1))];
  let first = random();
  let second = random();
  if (first + second > 1) {
    first = 1 - first;
    second = 1 - second;
  }
  const weights = [1 - first - second, first, second];
  const direction = [0, 0, 0];
  triangle.vertices.forEach((vertex, corner) => {
    for (let axis = 0; axis < 3; axis++) direction[axis] += normals[vertex * 3 + axis] * weights[corner];
  });
  const lean = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1].map(value => value * settings.spread);
  const surfaceNormal = normalized(direction);
  return {
    root: pointOnTriangle(triangle, weights),
    direction: normalized(surfaceNormal.map((value, axis) => value + lean[axis])),
    surfaceNormal,
    length: settings.length[0] + (settings.length[1] - settings.length[0]) * random(),
    phase: random() * Math.PI * 2,
    face: triangle.face,
    weights,
  };
}

function joinStrands(strands, added) {
  const count = strands.count + added.length;
  const vectors = (name, pick) => {
    const joined = new Float64Array(count * 3);
    joined.set(strands[name]);
    added.forEach((strand, index) => joined.set(pick(strand), (strands.count + index) * 3));
    return joined;
  };
  const scalars = (name, Type, pick) => {
    const joined = new Type(count);
    joined.set(strands[name]);
    added.forEach((strand, index) => { joined[strands.count + index] = pick(strand, index); });
    return joined;
  };
  return {
    ...strands,
    count,
    roots: vectors('roots', strand => strand.root),
    directions: vectors('directions', strand => strand.direction),
    surfaceNormals: vectors('surfaceNormals', strand => strand.surfaceNormal),
    barycentrics: vectors('barycentrics', strand => strand.weights),
    lengths: scalars('lengths', Float64Array, strand => strand.length),
    phases: scalars('phases', Float64Array, strand => strand.phase),
    sources: scalars('sources', Uint32Array, (_, index) => strands.count + index),
    faces: scalars('faces', Uint32Array, strand => strand.face),
    introducedBy: [...(strands.introducedBy ?? Array(strands.count).fill(-1)), ...added.map(strand => strand.introducedBy)],
  };
}

/**
 * A function that applies one `slide` stroke to one strand: a strand whose root is outside the radius is returned at once, and
 * otherwise the root moves up to `SLIDE_REACH` of the radius along the stroke direction and lands on the nearest point of the
 * surface, and the whole strand moves with it, so it keeps its shape.
 */
export function createSlider(surface) {
  const index = indexOf(surface);
  return (points, stroke) => {
    const weight = falloffWeight(stroke, points[0]);
    if (!weight) return points;
    const travel = Math.min(weight, 1) * stroke.radius * SLIDE_REACH;
    const target = add(points[0], scale(normalized(stroke.direction), travel));
    const landing = index.closestPoint(target);
    if (!landing) return points;
    const shift = subtract(landing, points[0]);
    return points.map(point => add(point, shift));
  };
}
