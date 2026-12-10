// Bevel for extruded text: the glyph outline is moved inward by the bevel depth, then extruded with a rim that grows back to the
// real outline. The outside of the letter keeps its size and the front and back faces sit one bevel depth inside it.
import { extrude } from './modeling.js';
import { ringDirections } from './modeling-shapes.js';

export const TEXT_BEVEL_LIMITS = Object.freeze({ segments: [1, 8], defaultSegments: 3, maxHalvings: 6 });

const MITER_LIMIT = Math.SQRT2;
const MINIMUM_REMAINING_AREA = 1e-3;
const EXPECTED_SHRINK_SHARE = 0.25;
const BOUNDS_MARGIN = 0.01;
const REGROWTH_ALLOWANCE = 0.02;

function signedArea(ring) {
  let area = 0;
  ring.forEach((point, index) => {
    const next = ring[(index + 1) % ring.length];
    area += point[0] * next[1] - next[0] * point[1];
  });
  return area / 2;
}

function leftNormal(from, to) {
  const deltaX = to[0] - from[0];
  const deltaY = to[1] - from[1];
  const length = Math.hypot(deltaX, deltaY) || 1;
  return [-deltaY / length, deltaX / length];
}

// Offsets every vertex along the bisector of its two edges; `side` is +1 toward the left of the walk direction.
function offsetRing(ring, distance, side) {
  return ring.map((point, index) => {
    const previous = ring[(index + ring.length - 1) % ring.length];
    const next = ring[(index + 1) % ring.length];
    const first = leftNormal(previous, point);
    const second = leftNormal(point, next);
    const scale = 1 / Math.max(1 + first[0] * second[0] + first[1] * second[1], 1e-6);
    let moveX = (first[0] + second[0]) * scale;
    let moveY = (first[1] + second[1]) * scale;
    const length = Math.hypot(moveX, moveY);
    if (length > MITER_LIMIT) {
      moveX *= MITER_LIMIT / length;
      moveY *= MITER_LIMIT / length;
    }
    return [point[0] + side * moveX * distance, point[1] + side * moveY * distance];
  });
}

function orientation(origin, first, second) {
  return (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (second[0] - origin[0]);
}

function segmentsCross(startA, endA, startB, endB) {
  return orientation(startA, endA, startB) * orientation(startA, endA, endB) < 0 && orientation(startB, endB, startA) * orientation(startB, endB, endA) < 0;
}

function anyCrossing(rings) {
  const edges = rings.flatMap((ring, ringIndex) => ring.map((point, index) => ({ from: point, to: ring[(index + 1) % ring.length], ringIndex, index, count: ring.length })));
  for (let first = 0; first < edges.length; first++) {
    for (let second = first + 1; second < edges.length; second++) {
      const a = edges[first];
      const b = edges[second];
      const neighbours = a.ringIndex === b.ringIndex && (b.index - a.index === 1 || a.index + a.count - b.index === 1);
      if (!neighbours && segmentsCross(a.from, a.to, b.from, b.to)) return true;
    }
  }
  return false;
}

function insetRings(contour, holes, distance) {
  const outerSide = signedArea(contour) > 0 ? 1 : -1;
  const inset = { contour: offsetRing(contour, distance, outerSide), holes: holes.map(hole => offsetRing(hole, distance, signedArea(hole) > 0 ? -1 : 1)) };
  return inset;
}

function boundsOf(ring) {
  const xs = ring.map(point => point[0]);
  const ys = ring.map(point => point[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function perimeterOf(ring) {
  return ring.reduce((total, point, index) => total + Math.hypot(ring[(index + 1) % ring.length][0] - point[0], ring[(index + 1) % ring.length][1] - point[1]), 0);
}

function pointInRing(point, ring) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const from = ring[index];
    const to = ring[previous];
    if ((from[1] > point[1]) !== (to[1] > point[1]) && point[0] < (to[0] - from[0]) * (point[1] - from[1]) / (to[1] - from[1]) + from[0]) inside = !inside;
  }
  return inside;
}

// The solid's area has to shrink by about the depth times the outline length; an inset that went past the middle of a shape
// turns inside out and its area grows again, so that is caught here although the area keeps its sign.
function shrinksEnough(original, inset, distance) {
  const solidArea = ({ contour, holes }) => Math.abs(signedArea(contour)) - holes.reduce((total, hole) => total + Math.abs(signedArea(hole)), 0);
  const outline = [original.contour, ...original.holes].reduce((total, ring) => total + perimeterOf(ring), 0);
  return solidArea(inset) <= solidArea(original) - EXPECTED_SHRINK_SHARE * distance * outline;
}

function insetIsValid(original, inset, distance) {
  const sameTurn = (before, after) => Math.sign(signedArea(before)) === Math.sign(signedArea(after)) && Math.abs(signedArea(after)) > MINIMUM_REMAINING_AREA * Math.abs(signedArea(before));
  if (!sameTurn(original.contour, inset.contour)) return false;
  if (!original.holes.every((hole, index) => sameTurn(hole, inset.holes[index]))) return false;
  const limit = boundsOf(original.contour);
  const inner = boundsOf(inset.contour);
  const margin = BOUNDS_MARGIN * distance;
  if (inner.minX < limit.minX - margin || inner.maxX > limit.maxX + margin || inner.minY < limit.minY - margin || inner.maxY > limit.maxY + margin) return false;
  // The rim grows the inset contour back out with the extrusion's own corner directions, which at a very sharp corner can overshoot the original.
  const regrown = ringDirections(inset.contour).map((direction, index) => [inset.contour[index][0] + direction[0] * distance, inset.contour[index][1] + direction[1] * distance]);
  const reach = boundsOf(regrown);
  const allowance = REGROWTH_ALLOWANCE * distance;
  if (reach.minX < limit.minX - allowance || reach.maxX > limit.maxX + allowance || reach.minY < limit.minY - allowance || reach.maxY > limit.maxY + allowance) return false;
  if (!shrinksEnough(original, inset, distance)) return false;
  if (!inset.holes.every(hole => pointInRing(hole[0], inset.contour))) return false;
  const holeInsideHole = inset.holes.some((hole, index) => inset.holes.some((other, otherIndex) => index !== otherIndex && pointInRing(hole[0], other)));
  return !holeInsideHole && !anyCrossing([inset.contour, ...inset.holes]);
}

/** Checks the `bevel` option: a depth, or `{ depth, segments }`. Returns null for no bevel. */
export function checkedBevel(bevel, depth) {
  if (bevel === undefined || bevel === null || bevel === 0) return null;
  const options = typeof bevel === 'number' ? { depth: bevel } : bevel;
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('bevel must be a depth such as 0.02 or { "depth": 0.02, "segments": 3 }.');
  for (const key of Object.keys(options)) if (!['depth', 'segments'].includes(key)) throw new TypeError(`Unknown bevel field: ${key}. Use depth and segments.`);
  const { depth: bevelDepth, segments = TEXT_BEVEL_LIMITS.defaultSegments } = options;
  if (typeof bevelDepth !== 'number' || !Number.isFinite(bevelDepth) || bevelDepth <= 0 || bevelDepth >= depth / 2) {
    throw new RangeError(`bevel.depth must be a number above 0 and below half the text depth (${depth / 2}), got ${String(bevelDepth)}. Lower it or raise depth.`);
  }
  const [minimum, maximum] = TEXT_BEVEL_LIMITS.segments;
  if (!Number.isInteger(segments) || segments < minimum || segments > maximum) {
    throw new RangeError(`bevel.segments must be an integer from ${minimum} to ${maximum}, got ${JSON.stringify(segments)}.`);
  }
  return { depth: bevelDepth, segments };
}

/** The largest `requested / 2^k` at which every outline of a glyph insets without folding, or throws when even the smallest does not fit. */
export function validBevelDepth(groups, requested, character) {
  let applied = requested;
  for (let attempt = 0; attempt <= TEXT_BEVEL_LIMITS.maxHalvings; attempt++, applied /= 2) {
    const fits = groups.every(({ contour, holes }) => insetIsValid({ contour, holes }, insetRings(contour, holes, applied), applied));
    if (fits) return applied;
  }
  throw new RangeError(`bevel.depth ${requested} does not fit the outline of ${JSON.stringify(character)} even at ${requested / 2 ** TEXT_BEVEL_LIMITS.maxHalvings}. Pass a smaller depth.`);
}

/** Extrudes one outline with its holes with a rim of `bevel.depth` on both faces; the depth must already be valid for the glyph. */
export function bevelledExtrusion(contour, holes, { depth, bevel, maxVertices }) {
  const inset = insetRings(contour, holes, bevel.depth);
  const mesh = extrude(inset.contour, {
    holes: inset.holes, depth: depth - 2 * bevel.depth, bevel: bevel.depth, bevelThickness: bevel.depth, bevelSegments: bevel.segments, maxVertices,
  });
  // The rim reaches `bevel.depth` below z = 0 of the shortened extrusion; moving it up makes the text span exactly 0 to `depth`.
  for (let index = 2; index < mesh.positions.length; index += 3) mesh.positions[index] += bevel.depth;
  return mesh;
}
