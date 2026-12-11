// Groom strokes that need the root surface (#3881): `add` grows new strands on the surface under the brush and `slide` moves
// strand roots along the surface with their shape. Both are pure functions of the strokes and the seeded roots, so a seek repeats.

import { createGenerator, normalized } from './particles.js';

export const SURFACE_STROKE_LIMITS = Object.freeze({ maxAddCount: 64, maxAddedStrands: 4096 });
const SLIDE_REACH = 0.25;
const ATTEMPTS_PER_STRAND = 40;

const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
const add = (a, b) => a.map((value, axis) => value + b[axis]);
const scale = (a, factor) => a.map(value => value * factor);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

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

// Triangles whose box touches the ball around the stroke centre, so each stroke scans only the surface under the brush.
function trianglesNear(surface, center, reach) {
  return surface.triangles.filter(triangle => [0, 1, 2].every(axis => {
    const values = triangle.points.map(point => point[axis]);
    return Math.max(...values) >= center[axis] - reach && Math.min(...values) <= center[axis] + reach;
  }));
}

function pointOnTriangle(triangle, weights) {
  return triangle.points.reduce((sum, point, corner) => add(sum, scale(point, weights[corner])), [0, 0, 0]);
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
    const near = trianglesNear(surface, stroke.center, stroke.radius);
    if (!near.length) continue;
    const total = near.reduce((sum, triangle) => sum + triangle.area, 0);
    let kept = 0;
    for (let attempt = 0; attempt < stroke.count * ATTEMPTS_PER_STRAND && kept < stroke.count; attempt++) {
      const random = createGenerator(stroke.seed, attempt);
      const strand = growCandidate(random, near, total, surface.normals, settings);
      if (falloffWeight(stroke, strand.root) <= random()) continue;
      added.push({ ...strand, introducedBy: strokeIndex });
      kept++;
    }
  }
  return added.length ? joinStrands(strands, added) : strands;
}

function growCandidate(random, triangles, totalArea, normals, settings) {
  let target = random() * totalArea;
  const triangle = triangles.find(entry => (target -= entry.area) <= 0) ?? triangles.at(-1);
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

// The closest point of the triangle to `point` (the standard region test on its corners, edges and face).
function closestOnTriangle(point, [cornerA, cornerB, cornerC]) {
  const ab = subtract(cornerB, cornerA);
  const ac = subtract(cornerC, cornerA);
  const ap = subtract(point, cornerA);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return cornerA;
  const bp = subtract(point, cornerB);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return cornerB;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(cornerA, scale(ab, d1 / (d1 - d3)));
  const cp = subtract(point, cornerC);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return cornerC;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(cornerA, scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(cornerB, scale(subtract(cornerC, cornerB), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
  const denominator = 1 / (va + vb + vc);
  return add(cornerA, add(scale(ab, vb * denominator), scale(ac, vc * denominator)));
}

function closestOnSurface(point, triangles) {
  let best = null;
  let bestDistance = Infinity;
  for (const triangle of triangles) {
    const candidate = closestOnTriangle(point, triangle.points);
    const distance = Math.hypot(...subtract(candidate, point));
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * A function that applies one `slide` stroke to one strand: the root moves up to a quarter of the radius along the stroke
 * direction and lands on the nearest point of the surface, and the whole strand moves with it, so it keeps its shape.
 */
export function createSlider(surface) {
  const nearByStroke = new Map();
  return (points, stroke) => {
    const weight = falloffWeight(stroke, points[0]);
    if (!weight) return points;
    if (!nearByStroke.has(stroke)) nearByStroke.set(stroke, trianglesNear(surface, stroke.center, stroke.radius * (1 + SLIDE_REACH)));
    const target = add(points[0], scale(normalized(stroke.direction), weight * stroke.radius * SLIDE_REACH));
    const landing = closestOnSurface(target, nearByStroke.get(stroke));
    if (!landing) return points;
    const shift = subtract(landing, points[0]);
    return points.map(point => add(point, shift));
  };
}
