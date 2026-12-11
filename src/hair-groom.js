// Shaping recipe hair: guide strands, clumps and groom strokes. Every step is a pure function of the seeded roots and
// the recipe, so a seek repeats exactly. Points are world-space arrays of [x, y, z], root first.

import { createGenerator, normalized } from './particles.js';
import { invalidField } from './field-error.js';
import { applyTextureStroke, normalizeTextureStroke, TEXTURE_TYPES } from './hair-groom-texture.js';
import { applyShapeStroke, normalizeShapeStroke, SHAPE_TYPES } from './hair-groom-shape.js';
import { addedStrandCount, falloffWeight, createSlider, SURFACE_STROKE_LIMITS } from './hair-groom-surface.js';
import { boundedArray, finiteNumber, knownKeys, vectorOfThree } from './agent-recipe-checks.js';

export const GROOM_LIMITS = Object.freeze({ maxGuides: 64, minGuidePoints: 2, maxGuidePoints: 9, maxClumps: 256, maxStrokes: 256 });

const GROOM_TYPES = ['comb', 'cut', 'length', 'puff', 'smooth', 'pinch', 'add', 'slide', ...TEXTURE_TYPES, ...SHAPE_TYPES];
const DIRECTED_TYPES = ['comb', 'slide'];
const FALLOFFS = ['smooth', 'linear', 'constant'];
const POSITION_LIMIT = 10000;
const MINIMUM_CUT_SCALE = 0.02;
const NEAREST_GUIDES = 3;
const ROOT_MATCH = 1e-9;

/** Check the three optional hair fields and return them in a plain form, or `undefined` for each one left out. */
export function normalizeGroomFields(input, path) {
  const result = {};
  if (input.guides !== undefined) result.guides = normalizeGuides(input.guides, `${path}.guides`);
  if (input.clump !== undefined) result.clump = normalizeClump(input.clump, `${path}.clump`);
  if (input.groom !== undefined) result.groom = normalizeStrokes(input.groom, `${path}.groom`);
  if (addedStrandCount(result.groom) > SURFACE_STROKE_LIMITS.maxAddedStrands) {
    throw invalidField(`${path}.groom`, `${addedStrandCount(result.groom)} added strands`, `add strokes that grow ${SURFACE_STROKE_LIMITS.maxAddedStrands} strands or fewer in all (the most one hair system takes), such as fewer or smaller add strokes`);
  }
  return result;
}

function normalizeGuides(value, path) {
  boundedArray(value, GROOM_LIMITS.maxGuides, path);
  if (!value.length) throw invalidField(path, value, 'up to 64 guides of 2 to 9 points each, or leave guides out');
  return value.map((guide, index) => {
    const guidePath = `${path}[${index}]`;
    const points = boundedArray(guide, GROOM_LIMITS.maxGuidePoints, guidePath);
    if (points.length < GROOM_LIMITS.minGuidePoints) {
      throw invalidField(guidePath, `${points.length} points`, 'a polyline of 2 to 9 points, root first, such as [[0, 1, 0], [0, 1.1, 0]]');
    }
    return points.map((point, pointIndex) => vectorOfThree(point, `${guidePath}[${pointIndex}]`, POSITION_LIMIT));
  });
}

function normalizeClump(value, path) {
  knownKeys(value, ['count', 'amount', 'taper', 'seed'], path);
  const count = value.count ?? 8;
  if (!Number.isInteger(count) || count < 1 || count > GROOM_LIMITS.maxClumps) {
    throw invalidField(`${path}.count`, count, `a whole number from 1 to ${GROOM_LIMITS.maxClumps}, such as 8`);
  }
  const seed = value.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw invalidField(`${path}.seed`, seed, 'a whole number from 0 to 4294967295, such as 1');
  }
  return { count, amount: finiteNumber(value.amount ?? 0.5, `${path}.amount`, 0, 1), taper: finiteNumber(value.taper ?? 0.5, `${path}.taper`, 0, 1), seed };
}

function normalizedAddOptions(stroke, path) {
  const count = stroke.count ?? 8;
  if (!Number.isInteger(count) || count < 1 || count > SURFACE_STROKE_LIMITS.maxAddCount) {
    throw invalidField(`${path}.count`, count, `a whole number from 1 to ${SURFACE_STROKE_LIMITS.maxAddCount}, such as 8`);
  }
  const seed = stroke.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw invalidField(`${path}.seed`, seed, 'a whole number from 0 to 4294967295, such as 1');
  }
  return { count, seed };
}

function normalizeStrokes(value, path) {
  boundedArray(value, GROOM_LIMITS.maxStrokes, path);
  return value.map((stroke, index) => {
    const strokePath = `${path}[${index}]`;
    if (TEXTURE_TYPES.includes(stroke?.type)) return normalizeTextureStroke(stroke, strokePath);
    if (SHAPE_TYPES.includes(stroke?.type)) return normalizeShapeStroke(stroke, strokePath);
    knownKeys(stroke, stroke.type === 'add' ? ['type', 'center', 'radius', 'strength', 'falloff', 'count', 'seed'] : ['type', 'center', 'radius', 'strength', 'direction', 'falloff'], strokePath);
    if (!GROOM_TYPES.includes(stroke.type)) {
      throw invalidField(`${strokePath}.type`, stroke.type, `one of ${GROOM_TYPES.join(', ')}`);
    }
    const falloff = stroke.falloff ?? 'smooth';
    if (!FALLOFFS.includes(falloff)) {
      throw invalidField(`${strokePath}.falloff`, falloff, `one of ${FALLOFFS.join(', ')}`);
    }
    if (!DIRECTED_TYPES.includes(stroke.type) && stroke.direction !== undefined) {
      throw invalidField(`${strokePath}.direction`, stroke.direction, `left out unless the type is comb or slide (this stroke is ${stroke.type})`);
    }
    const normalizedStroke = {
      type: stroke.type,
      center: vectorOfThree(stroke.center, `${strokePath}.center`, POSITION_LIMIT),
      radius: finiteNumber(stroke.radius, `${strokePath}.radius`, 0.0001, POSITION_LIMIT),
      strength: finiteNumber(stroke.strength ?? 0.5, `${strokePath}.strength`, 0, 1),
      falloff,
    };
    if (stroke.type === 'add') Object.assign(normalizedStroke, normalizedAddOptions(stroke, strokePath));
    if (DIRECTED_TYPES.includes(stroke.type)) {
      const direction = vectorOfThree(stroke.direction, `${strokePath}.direction`, 1000);
      if (!Math.hypot(...direction)) {
        throw invalidField(`${strokePath}.direction`, direction, 'a direction that is not [0, 0, 0], such as [0, -1, 0]');
      }
      normalizedStroke.direction = direction;
    }
    return normalizedStroke;
  });
}

const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
const add = (a, b) => a.map((value, axis) => value + b[axis]);
const scale = (a, factor) => a.map(value => value * factor);
const mix = (a, b, amount) => a.map((value, axis) => value + (b[axis] - value) * amount);

function segmentLengthsOf(points) {
  return points.slice(1).map((point, index) => Math.hypot(...subtract(point, points[index])));
}

// Walk out from the root along the given directions with the given segment lengths.
function growFromRoot(root, directions, lengths) {
  const points = [root];
  directions.forEach((direction, index) => points.push(add(points[index], scale(direction, lengths[index]))));
  return points;
}

function segmentDirections(points) {
  return points.slice(1).map((point, index) => normalized(subtract(point, points[index])));
}

// Resample a guide polyline to `count` points at equal fractions of its arc length.
function resampleGuide(guide, count) {
  const lengths = segmentLengthsOf(guide);
  const total = lengths.reduce((sum, length) => sum + length, 0);
  return Array.from({ length: count }, (_, index) => {
    if (index === 0 || total === 0) return guide[0];
    let remaining = (index / (count - 1)) * total;
    for (let segment = 0; segment < lengths.length; segment++) {
      if (remaining <= lengths[segment] || segment === lengths.length - 1) {
        return mix(guide[segment], guide[segment + 1], lengths[segment] ? Math.min(remaining / lengths[segment], 1) : 0);
      }
      remaining -= lengths[segment];
    }
    return guide.at(-1);
  });
}

// Each strand takes the root-relative shape of its nearest guides, weighted by 1 / root distance.
function applyGuides(strandPoints, guides, segments) {
  const shapes = guides.map(guide => {
    const resampled = resampleGuide(guide, segments + 1);
    return { root: resampled[0], offsets: resampled.map(point => subtract(point, resampled[0])) };
  });
  return strandPoints.map(points => {
    const root = points[0];
    const nearest = shapes
      .map(shape => ({ shape, distance: Math.hypot(...subtract(shape.root, root)) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, NEAREST_GUIDES);
    const exact = nearest[0].distance < ROOT_MATCH;
    const weights = nearest.map(entry => (exact ? (entry === nearest[0] ? 1 : 0) : 1 / entry.distance));
    const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
    return points.map((_, ring) => {
      let offset = [0, 0, 0];
      nearest.forEach((entry, index) => { offset = add(offset, scale(entry.shape.offsets[ring], weights[index] / weightSum)); });
      return add(root, offset);
    });
  });
}

// Pull every strand toward the strand of its nearest seeded centre, more toward the tip; the root stays on the surface.
function applyClump(strandPoints, clump) {
  const strandCount = strandPoints.length;
  const centreIndexes = Array.from({ length: clump.count }, (_, index) => Math.min(Math.floor(createGenerator(clump.seed, index)() * strandCount), strandCount - 1));
  const rings = strandPoints[0].length - 1;
  return strandPoints.map(points => {
    let best = centreIndexes[0];
    let bestDistance = Infinity;
    for (const centreIndex of centreIndexes) {
      const distance = Math.hypot(...subtract(strandPoints[centreIndex][0], points[0]));
      if (distance < bestDistance) {
        best = centreIndex;
        bestDistance = distance;
      }
    }
    const centre = strandPoints[best];
    const pulled = points.map((point, ring) => {
      const along = ring / rings;
      const weight = clump.amount * (along + (along * along - along) * clump.taper);
      return mix(point, centre[ring], weight);
    });
    return growFromRoot(points[0], segmentDirections(pulled), segmentLengthsOf(points));
  });
}

// Turn each segment toward `target(point)` by the stroke's weight at the segment's start; segment lengths stay.
function steer(points, stroke, target) {
  const directions = segmentDirections(points).map((direction, index) => {
    const weight = falloffWeight(stroke, points[index]);
    return weight ? normalized(mix(direction, target(points[index]), weight)) : direction;
  });
  return growFromRoot(points[0], directions, segmentLengthsOf(points));
}

function scaleAboutRoot(points, factor) {
  return points.map(point => add(points[0], scale(subtract(point, points[0]), factor)));
}

function applyStroke(points, stroke, rootDirection, strandIndex, slide) {
  if (TEXTURE_TYPES.includes(stroke.type)) return applyTextureStroke(points, stroke, strandIndex);
  if (SHAPE_TYPES.includes(stroke.type)) return applyShapeStroke(points, stroke);
  const tipWeight = falloffWeight(stroke, points.at(-1));
  switch (stroke.type) {
    case 'add': return points;
    case 'slide': return slide ? slide(points, stroke) : points;
    case 'comb': return steer(points, stroke, () => stroke.direction);
    case 'puff': return steer(points, stroke, () => rootDirection);
    case 'pinch': return steer(points, stroke, point => normalized(subtract(stroke.center, point)));
    case 'smooth': {
      const along = normalized(subtract(points.at(-1), points[0]));
      return steer(points, stroke, () => along);
    }
    case 'cut': return tipWeight ? scaleAboutRoot(points, Math.max(1 - tipWeight, MINIMUM_CUT_SCALE)) : points;
    default: return tipWeight ? scaleAboutRoot(points, 1 + tipWeight) : points;
  }
}

/**
 * The control points of every strand after guides, clump and groom strokes, as arrays of world-space points.
 * `baseStrands(index)` gives a strand's own polyline; `rootDirections` its surface normal direction for puff.
 */
export function groomStrands(basePoints, rootDirections, segments, shaping) {
  let strandPoints = basePoints;
  if (shaping.guides) strandPoints = applyGuides(strandPoints, shaping.guides, segments);
  if (shaping.clump) strandPoints = applyClump(strandPoints, shaping.clump);
  const slide = shaping.surface ? createSlider(shaping.surface) : null;
  for (const [strokeIndex, stroke] of (shaping.groom ?? []).entries()) {
    strandPoints = strandPoints.map((points, index) => (strokeIndex < (shaping.introducedBy?.[index] ?? -1) ? points : applyStroke(points, stroke, rootDirections[index], index, slide)));
  }
  return strandPoints;
}
