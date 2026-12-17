// Shaping recipe hair: guide strands, clumps and groom strokes. Every step is a pure function of the seeded roots and
// the recipe, so a seek repeats exactly. Points are world-space arrays of [x, y, z], root first.

import { createGenerator, normalized } from './particles.js';
import { invalidField } from './field-error.js';
import { adjustStrandDensity, HAIR_BRUSH_LIMITS, snakeHookStrands } from './hair-groom-brushes.js';
import { applyTextureStroke, normalizeTextureStroke, TEXTURE_TYPES } from './hair-groom-texture.js';
import { applyShapeStroke, normalizeShapeStroke, SHAPE_TYPES } from './hair-groom-shape.js';
import { addedStrandCount, falloffWeight, createSlider, SURFACE_STROKE_LIMITS } from './hair-groom-surface.js';
import { boundedArray, finiteNumber, knownKeys, vectorOfThree } from './agent-recipe-checks.js';

export const GROOM_LIMITS = Object.freeze({ maxGuides: 64, minGuidePoints: 2, maxGuidePoints: 9, maxClumps: 256, maxStrokes: 256 });

const GROOM_TYPES = ['comb', 'cut', 'length', 'puff', 'smooth', 'pinch', 'add', 'slide', ...TEXTURE_TYPES, ...SHAPE_TYPES, 'snakeHook', 'density'];
const DIRECTED_TYPES = ['comb', 'slide'];
const DENSITY_MODES = ['both', 'add', 'remove'];
const DEFAULT_DENSITY_ADDED = 64;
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

function normalizeSnakeHookStroke(stroke, strokePath) {
  knownKeys(stroke, ['type', 'center', 'radius', 'drag', 'strength', 'falloff'], strokePath);
  const falloff = stroke.falloff ?? 'smooth';
  if (!FALLOFFS.includes(falloff)) {
    throw invalidField(`${strokePath}.falloff`, falloff, `one of ${FALLOFFS.join(', ')}`);
  }
  const drag = vectorOfThree(stroke.drag, `${strokePath}.drag`, 1000);
  if (!Math.hypot(...drag)) {
    throw invalidField(`${strokePath}.drag`, drag, 'a stroke that is not [0, 0, 0], in metres, such as [0.2, 0, 0]');
  }
  return {
    type: 'snakeHook',
    center: vectorOfThree(stroke.center, `${strokePath}.center`, POSITION_LIMIT),
    radius: finiteNumber(stroke.radius, `${strokePath}.radius`, 0.0001, POSITION_LIMIT),
    drag,
    strength: finiteNumber(stroke.strength ?? 1, `${strokePath}.strength`, 0, 1),
    falloff,
  };
}

function normalizeDensityStroke(stroke, strokePath) {
  knownKeys(stroke, ['type', 'center', 'radius', 'spacing', 'mode', 'seed', 'maxAdded'], strokePath);
  const mode = stroke.mode ?? 'both';
  if (!DENSITY_MODES.includes(mode)) {
    throw invalidField(`${strokePath}.mode`, mode, `one of ${DENSITY_MODES.join(', ')}`);
  }
  const seed = stroke.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw invalidField(`${strokePath}.seed`, seed, 'a whole number from 0 to 4294967295, such as 1');
  }
  const fallbackAdded = mode === 'remove' ? 0 : DEFAULT_DENSITY_ADDED;
  const maxAdded = stroke.maxAdded ?? fallbackAdded;
  if (!Number.isInteger(maxAdded) || maxAdded < 0 || maxAdded > SURFACE_STROKE_LIMITS.maxAddedStrands) {
    throw invalidField(`${strokePath}.maxAdded`, maxAdded, `a whole number from 0 to ${SURFACE_STROKE_LIMITS.maxAddedStrands}, such as ${DEFAULT_DENSITY_ADDED}`);
  }
  return {
    type: 'density',
    center: vectorOfThree(stroke.center, `${strokePath}.center`, POSITION_LIMIT),
    radius: finiteNumber(stroke.radius, `${strokePath}.radius`, 0.0001, POSITION_LIMIT),
    spacing: finiteNumber(stroke.spacing, `${strokePath}.spacing`, 0.0001, POSITION_LIMIT),
    mode,
    seed,
    maxAdded: mode === 'remove' ? 0 : maxAdded,
  };
}

function normalizeStrokes(value, path) {
  boundedArray(value, GROOM_LIMITS.maxStrokes, path);
  return value.map((stroke, index) => {
    const strokePath = `${path}[${index}]`;
    if (TEXTURE_TYPES.includes(stroke?.type)) return normalizeTextureStroke(stroke, strokePath);
    if (SHAPE_TYPES.includes(stroke?.type)) return normalizeShapeStroke(stroke, strokePath);
    if (stroke?.type === 'snakeHook') return normalizeSnakeHookStroke(stroke, strokePath);
    if (stroke?.type === 'density') return normalizeDensityStroke(stroke, strokePath);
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

function triangleBarycentrics(point, [cornerA, cornerB, cornerC]) {
  const edgeOne = subtract(cornerB, cornerA);
  const edgeTwo = subtract(cornerC, cornerA);
  const offset = subtract(point, cornerA);
  const d00 = edgeOne[0] * edgeOne[0] + edgeOne[1] * edgeOne[1] + edgeOne[2] * edgeOne[2];
  const d01 = edgeOne[0] * edgeTwo[0] + edgeOne[1] * edgeTwo[1] + edgeOne[2] * edgeTwo[2];
  const d11 = edgeTwo[0] * edgeTwo[0] + edgeTwo[1] * edgeTwo[1] + edgeTwo[2] * edgeTwo[2];
  const d20 = offset[0] * edgeOne[0] + offset[1] * edgeOne[1] + offset[2] * edgeOne[2];
  const d21 = offset[0] * edgeTwo[0] + offset[1] * edgeTwo[1] + offset[2] * edgeTwo[2];
  const denom = d00 * d11 - d01 * d01;
  if (Math.abs(denom) < 1e-18) return [1, 0, 0];
  let along = Math.min(1, Math.max(0, (d11 * d20 - d01 * d21) / denom));
  let across = Math.min(1, Math.max(0, (d00 * d21 - d01 * d20) / denom));
  const excess = along + across - 1;
  if (excess > 0) {
    along -= excess * 0.5;
    across -= excess * 0.5;
  }
  return [1 - along - across, along, across];
}

function closestSurfaceAttachment(root, fallbackMeta, surface) {
  const triangles = surface?.triangles;
  if (!triangles?.length || !Array.isArray(triangles[0]?.points)) {
    return { face: fallbackMeta.face, barycentric: fallbackMeta.barycentric, surfaceNormal: fallbackMeta.surfaceNormal };
  }
  let bestDistanceSquared = Infinity;
  let bestTriangle = triangles[0];
  let bestWeights = [1, 0, 0];
  for (const triangle of triangles) {
    const weights = triangleBarycentrics(root, triangle.points);
    let closestX = 0;
    let closestY = 0;
    let closestZ = 0;
    for (let corner = 0; corner < 3; corner += 1) {
      closestX += triangle.points[corner][0] * weights[corner];
      closestY += triangle.points[corner][1] * weights[corner];
      closestZ += triangle.points[corner][2] * weights[corner];
    }
    const distanceSquared = (closestX - root[0]) ** 2 + (closestY - root[1]) ** 2 + (closestZ - root[2]) ** 2;
    if (distanceSquared < bestDistanceSquared) {
      bestDistanceSquared = distanceSquared;
      bestTriangle = triangle;
      bestWeights = weights;
    }
  }
  const normal = [0, 0, 0];
  if (surface.normals) {
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = bestTriangle.vertices[corner];
      for (let axis = 0; axis < 3; axis += 1) {
        normal[axis] += surface.normals[vertex * 3 + axis] * bestWeights[corner];
      }
    }
  }
  const normalLength = Math.hypot(...normal);
  const surfaceNormal = normalLength > 1e-9 ? scale(normal, 1 / normalLength) : fallbackMeta.surfaceNormal;
  return { face: bestTriangle.face, barycentric: bestWeights, surfaceNormal };
}

function nearestMetaEntry(root, strandPoints, metaList) {
  let bestIndex = 0;
  let bestDistanceSquared = Infinity;
  for (let index = 0; index < strandPoints.length; index += 1) {
    const candidate = strandPoints[index][0];
    const distanceSquared = (candidate[0] - root[0]) ** 2 + (candidate[1] - root[1]) ** 2 + (candidate[2] - root[2]) ** 2;
    if (distanceSquared < bestDistanceSquared) {
      bestDistanceSquared = distanceSquared;
      bestIndex = index;
    }
  }
  return metaList[bestIndex];
}

function applySnakeHookStroke(strandPoints, metaList, stroke, strokeIndex) {
  const activeIndices = [];
  const activePoints = [];
  for (let index = 0; index < strandPoints.length; index += 1) {
    if (strokeIndex < (metaList[index].introducedBy ?? -1)) continue;
    activeIndices.push(index);
    activePoints.push(strandPoints[index]);
  }
  if (activePoints.length === 0) return strandPoints;
  const hooked = snakeHookStrands(activePoints, {
    center: stroke.center,
    radius: stroke.radius,
    drag: stroke.drag,
    strength: stroke.strength,
    falloff: stroke.falloff,
  });
  const nextPoints = strandPoints.slice();
  activeIndices.forEach((strandIndex, slot) => {
    nextPoints[strandIndex] = hooked[slot];
  });
  return nextPoints;
}

function applyDensityStroke(strandPoints, metaList, stroke, strokeIndex, shaping, sourceCounter) {
  const activePoints = [];
  const activeMeta = [];
  const futurePoints = [];
  const futureMeta = [];
  for (let index = 0; index < strandPoints.length; index += 1) {
    if (strokeIndex < (metaList[index].introducedBy ?? -1)) {
      futurePoints.push(strandPoints[index]);
      futureMeta.push(metaList[index]);
    } else {
      activePoints.push(strandPoints[index]);
      activeMeta.push(metaList[index]);
    }
  }
  if (activePoints.length === 0) return { strandPoints, metaList };

  const dense = adjustStrandDensity(activePoints, {
    center: stroke.center,
    radius: stroke.radius,
    spacing: stroke.spacing,
    mode: stroke.mode,
    seed: stroke.seed,
    maxAdded: stroke.mode === 'remove' ? 0 : Math.min(HAIR_BRUSH_LIMITS.maxAdded, stroke.maxAdded),
    ...(shaping.densitySurface && { surface: shaping.densitySurface }),
  });

  const nextPoints = [];
  const nextMeta = [];
  for (let slot = 0; slot < dense.keptIndexes.length; slot += 1) {
    nextPoints.push(dense.strands[slot]);
    nextMeta.push(activeMeta[dense.keptIndexes[slot]]);
  }
  for (let slot = dense.keptIndexes.length; slot < dense.strands.length; slot += 1) {
    const addedPoints = dense.strands[slot];
    const root = addedPoints[0];
    const fallbackMeta = nearestMetaEntry(root, activePoints, activeMeta);
    const attachment = closestSurfaceAttachment(root, fallbackMeta, shaping.surface);
    const firstStep = subtract(addedPoints[1], addedPoints[0]);
    const rootDirection = Math.hypot(...firstStep) > 1e-9 ? normalized(firstStep) : fallbackMeta.rootDirection;
    const totalLength = segmentLengthsOf(addedPoints).reduce((sum, segment) => sum + segment, 0);
    const phase = createGenerator(stroke.seed, slot)() * Math.PI * 2;
    nextPoints.push(addedPoints);
    nextMeta.push({
      rootDirection,
      surfaceNormal: attachment.surfaceNormal,
      barycentric: attachment.barycentric,
      length: totalLength,
      phase,
      source: sourceCounter.value++,
      face: attachment.face,
      introducedBy: strokeIndex,
    });
  }
  for (let index = 0; index < futurePoints.length; index += 1) {
    nextPoints.push(futurePoints[index]);
    nextMeta.push(futureMeta[index]);
  }
  return { strandPoints: nextPoints, metaList: nextMeta };
}

function executeGroom(basePoints, initialMeta, segments, shaping) {
  let strandPoints = basePoints;
  let metaList = initialMeta;
  if (shaping.guides) strandPoints = applyGuides(strandPoints, shaping.guides, segments);
  if (shaping.clump) strandPoints = applyClump(strandPoints, shaping.clump);
  const slide = shaping.surface ? createSlider(shaping.surface) : null;
  const sourceCounter = { value: metaList.reduce((maxSource, entry) => Math.max(maxSource, entry.source + 1), metaList.length) };
  for (const [strokeIndex, stroke] of (shaping.groom ?? []).entries()) {
    if (stroke.type === 'snakeHook') {
      strandPoints = applySnakeHookStroke(strandPoints, metaList, stroke, strokeIndex);
      continue;
    }
    if (stroke.type === 'density') {
      ({ strandPoints, metaList } = applyDensityStroke(strandPoints, metaList, stroke, strokeIndex, shaping, sourceCounter));
      continue;
    }
    strandPoints = strandPoints.map((points, index) => (
      strokeIndex < (metaList[index].introducedBy ?? -1)
        ? points
        : applyStroke(points, stroke, metaList[index].rootDirection, index, slide)
    ));
  }
  return { strandPoints, metaList };
}

/**
 * The control points of every strand after guides, clump and groom strokes, as arrays of world-space points.
 * `baseStrands(index)` gives a strand's own polyline; `rootDirections` its surface normal direction for puff.
 */
export function groomStrands(basePoints, rootDirections, segments, shaping) {
  const metaList = rootDirections.map((rootDirection, index) => ({
    rootDirection,
    surfaceNormal: rootDirection,
    barycentric: [1, 0, 0],
    length: 0.1,
    phase: 0,
    source: index,
    face: 0,
    introducedBy: shaping.introducedBy?.[index] ?? -1,
  }));
  return executeGroom(basePoints, metaList, segments, shaping).strandPoints;
}

/** Shapes strands with `groom`, updating strand counts and metadata when `density` strokes add or thin strands. */
export function shapeGroomedStrands(strands, restPoints, segments, shaping) {
  const initialMeta = Array.from({ length: strands.count }, (_, index) => ({
    rootDirection: [...strands.directions.subarray(index * 3, index * 3 + 3)],
    surfaceNormal: [...strands.surfaceNormals.subarray(index * 3, index * 3 + 3)],
    barycentric: [...strands.barycentrics.subarray(index * 3, index * 3 + 3)],
    length: strands.lengths[index],
    phase: strands.phases[index],
    source: strands.sources[index],
    face: strands.faces[index],
    introducedBy: strands.introducedBy?.[index] ?? -1,
  }));
  const { strandPoints, metaList } = executeGroom(restPoints, initialMeta, segments, shaping);
  const count = strandPoints.length;
  const roots = new Float64Array(count * 3);
  const directions = new Float64Array(count * 3);
  const surfaceNormals = new Float64Array(count * 3);
  const barycentrics = new Float64Array(count * 3);
  const lengths = new Float64Array(count);
  const phases = new Float64Array(count);
  const sources = new Uint32Array(count);
  const faces = new Uint32Array(count);
  const introducedBy = new Array(count);
  for (let index = 0; index < count; index += 1) {
    const entry = metaList[index];
    roots.set(strandPoints[index][0], index * 3);
    directions.set(entry.rootDirection, index * 3);
    surfaceNormals.set(entry.surfaceNormal, index * 3);
    barycentrics.set(entry.barycentric, index * 3);
    lengths[index] = entry.length;
    phases[index] = entry.phase;
    sources[index] = entry.source;
    faces[index] = entry.face;
    introducedBy[index] = entry.introducedBy;
  }
  return { ...strands, count, roots, directions, surfaceNormals, barycentrics, lengths, phases, sources, faces, introducedBy, controls: strandPoints };
}
