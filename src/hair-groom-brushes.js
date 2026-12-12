// Hair brush strokes on whole strands, library only and loaded on demand: `snakeHookStrands` drags the tips of strands
// along a stroke and `adjustStrandDensity` thins the strands under a brush or fills gaps between them. A strand is a
// polyline of [x, y, z] points, root first. Both return new arrays, never change their input and are the same for the
// same input and seed. The groom strokes of the `particles` recipe are not changed; these two have no recipe stroke yet.

import { createGenerator } from './particles.js';
import { invalidField } from './field-error.js';
import { finiteNumber, knownKeys, vectorOfThree } from './agent-recipe-checks.js';
import { buildSurfaceIndex } from './hair-surface-index.js';
import { falloffWeight } from './hair-groom-surface.js';
import { checkedStrands, HAIR_OPS_LIMITS } from './hair-groom-ops.js';
import { add, cross, distancesAlong, scale, subtract, unit, vectorLength } from './hair-groom-shape.js';

export const HAIR_BRUSH_LIMITS = Object.freeze({
  maxAdded: 4096,
  defaultAdded: 256,
  attemptsPerAdded: 8,
  maxCandidateWork: 20000000,
  neighbours: 3,
});

const FALLOFFS = ['smooth', 'linear', 'constant'];
const DENSITY_MODES = ['both', 'add', 'remove'];
const POSITION_LIMIT = 10000;
const SEED_LIMIT = 0xffffffff;

function checkedBrush(given, label) {
  return {
    center: vectorOfThree(given.center, `${label}.center`, POSITION_LIMIT),
    radius: finiteNumber(given.radius, `${label}.radius`, 0.0001, POSITION_LIMIT),
  };
}

function checkedFalloff(falloff, label) {
  const value = falloff ?? 'smooth';
  if (!FALLOFFS.includes(value)) throw invalidField(`${label}.falloff`, value, `one of ${FALLOFFS.join(', ')}`);
  return value;
}

function checkedOptionObject(options, keys, label) {
  const given = options ?? {};
  knownKeys(given, keys, label);
  return given;
}

// Move one point to `target`'s side of `previous`, keeping the segment `length` it had.
function swungPoint(previous, target, length, originalDirection) {
  const direction = unit(subtract(target, previous)) ?? originalDirection;
  return direction ? add(previous, scale(direction, length)) : [...previous];
}

function hookOne(points, brush, drag) {
  const result = points.map(point => [...point]);
  const distances = distancesAlong(points);
  const total = distances.at(-1);
  const weights = points.map((point, ring) => (ring ? falloffWeight(brush, point) : 0));
  let first = points.length;
  while (first > 1 && weights[first - 1] > 0) first--;
  if (first === points.length || total === 0) return result;
  for (let ring = first; ring < points.length; ring++) {
    const reach = weights[ring] * (distances[ring] / total);
    const target = add(points[ring], scale(drag, reach));
    const length = vectorLength(subtract(points[ring], points[ring - 1]));
    result[ring] = swungPoint(result[ring - 1], target, length, unit(subtract(points[ring], points[ring - 1])));
  }
  return result;
}

/**
 * Drag the tips of strands along a stroke (snake hook). `center` and `radius` (metres) are the brush sphere, `drag` is
 * how far the stroke goes in metres as [x, y, z] (not [0, 0, 0]), `strength` (0 to 1, default 1) scales it and `falloff`
 * ('smooth' default, 'linear' or 'constant') fades it toward the rim. A point is asked to move by `drag` x the brush weight
 * at its place x its share of the strand length from the root, so the tip moves most and the root not at all. A strand is
 * hooked when its tip is inside the brush: the run of points at the tip end that are inside move, the rest of the
 * strand does not move at all. Segments never stretch: each hooked point swings about the point before it to the side its
 * target lies on, so every segment keeps its length and a long drag turns the tip round its parent instead of carrying it
 * the whole way (a tip with a straight segment at right angles to a drag of d metres ends up L x d / sqrt(1 + d x d) along
 * the drag for a segment of length L = 1). Roots never move, point counts stay and strands with a tip outside the brush are
 * copied unchanged.
 */
export function snakeHookStrands(strands, options) {
  const given = checkedOptionObject(options, ['center', 'radius', 'drag', 'strength', 'falloff'], 'snakeHook');
  const brush = {
    ...checkedBrush(given, 'snakeHook'),
    strength: finiteNumber(given.strength ?? 1, 'snakeHook.strength', 0, 1),
    falloff: checkedFalloff(given.falloff, 'snakeHook'),
  };
  const drag = vectorOfThree(given.drag, 'snakeHook.drag', 1000);
  if (!vectorLength(drag)) throw invalidField('snakeHook.drag', drag, 'a stroke that is not [0, 0, 0], in metres, such as [0.2, 0, 0]');
  return checkedStrands(strands, 'strands').map(points => hookOne(points, brush, drag));
}

function createRootGrid(spacing) {
  const cells = new Map();
  const cellOf = root => root.map(value => Math.floor(value / spacing));
  const keyOf = (x, y, z) => `${x},${y},${z}`;
  return {
    insert(root) {
      const key = keyOf(...cellOf(root));
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(root);
    },
    hasRootCloserThanSpacing(root) {
      const [x, y, z] = cellOf(root);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const near = cells.get(keyOf(x + dx, y + dy, z + dz));
            if (near?.some(other => Math.hypot(root[0] - other[0], root[1] - other[1], root[2] - other[2]) < spacing)) return true;
          }
        }
      }
      return false;
    },
  };
}

function distanceBetween(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// Strands under the brush keep in a seeded order and drop when a root already kept is closer than `spacing`.
function thinnedIndexes(strands, brush, spacing, seed) {
  const grid = createRootGrid(spacing);
  const underBrush = [];
  const kept = new Set();
  strands.forEach((points, index) => {
    if (distanceBetween(points[0], brush.center) <= brush.radius) {
      underBrush.push(index);
      return;
    }
    kept.add(index);
    grid.insert(points[0]);
  });
  const keys = new Map(underBrush.map(index => [index, createGenerator(seed, index)()]));
  underBrush.sort((a, b) => keys.get(a) - keys.get(b) || a - b);
  for (const index of underBrush) {
    if (grid.hasRootCloserThanSpacing(strands[index][0])) continue;
    kept.add(index);
    grid.insert(strands[index][0]);
  }
  return [...kept].sort((a, b) => a - b);
}

function nearestNeighbours(sources, point) {
  const found = [];
  for (const source of sources) {
    const distance = distanceBetween(source[0], point);
    let slot = found.length;
    while (slot > 0 && found[slot - 1].distance > distance) slot--;
    if (slot < HAIR_BRUSH_LIMITS.neighbours) found.splice(slot, 0, { points: source, distance });
    if (found.length > HAIR_BRUSH_LIMITS.neighbours) found.pop();
  }
  return found.filter(entry => entry.points.length === found[0].points.length);
}

function blendedStrand(neighbours, surfaceIndex) {
  const exact = neighbours[0].distance < 1e-9;
  const weights = neighbours.map((entry, slot) => (exact ? (slot === 0 ? 1 : 0) : 1 / (entry.distance * entry.distance)));
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const blend = pick => pick.reduce((sum, vector, slot) => add(sum, scale(vector, weights[slot] / weightSum)), [0, 0, 0]);
  let root = blend(neighbours.map(entry => entry.points[0]));
  if (surfaceIndex) root = surfaceIndex.closestPoint(root) ?? root;
  const offsets = neighbours[0].points.map((_, ring) => blend(neighbours.map(entry => subtract(entry.points[ring], entry.points[0]))));
  return offsets.map(offset => add(root, offset));
}

function surfaceIndexOf(surface) {
  if (surface === undefined) return null;
  if (!surface?.positions || !surface.triangles || surface.triangles.length < 3) {
    throw invalidField('density.surface', surface, '{ positions, triangles } (flat world-space xyz and triangle indices) with at least one triangle, or leave surface out');
  }
  const triangles = [];
  for (let corner = 0; corner + 2 < surface.triangles.length; corner += 3) {
    const points = [0, 1, 2].map(slot => [0, 1, 2].map(axis => surface.positions[surface.triangles[corner + slot] * 3 + axis]));
    if (!points.every(point => point.every(Number.isFinite))) {
      throw invalidField('density.surface', `triangle ${corner / 3}`, 'finite positions that every triangle index points at');
    }
    triangles.push({ points, area: vectorLength(cross(subtract(points[1], points[0]), subtract(points[2], points[0]))) / 2 });
  }
  return buildSurfaceIndex(triangles);
}

function checkedDensity(options) {
  const given = checkedOptionObject(options, ['center', 'radius', 'spacing', 'mode', 'seed', 'maxAdded', 'surface'], 'density');
  const mode = given.mode ?? 'both';
  if (!DENSITY_MODES.includes(mode)) throw invalidField('density.mode', mode, `one of ${DENSITY_MODES.join(', ')}`);
  const seed = given.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > SEED_LIMIT) throw invalidField('density.seed', seed, `a whole number from 0 to ${SEED_LIMIT}, such as 1`);
  const maxAdded = given.maxAdded ?? HAIR_BRUSH_LIMITS.defaultAdded;
  if (!Number.isInteger(maxAdded) || maxAdded < 0 || maxAdded > HAIR_BRUSH_LIMITS.maxAdded) {
    throw invalidField('density.maxAdded', maxAdded, `a whole number from 0 to ${HAIR_BRUSH_LIMITS.maxAdded}, such as ${HAIR_BRUSH_LIMITS.defaultAdded}`);
  }
  return {
    ...checkedBrush(given, 'density'),
    spacing: finiteNumber(given.spacing, 'density.spacing', 0.0001, POSITION_LIMIT),
    mode,
    seed,
    maxAdded,
    surface: given.surface,
  };
}

function checkAddWork(density, strandCount, sourceCount) {
  if (strandCount + density.maxAdded > HAIR_OPS_LIMITS.maxStrands) {
    throw invalidField('density.maxAdded', density.maxAdded, `at most ${Math.max(HAIR_OPS_LIMITS.maxStrands - strandCount, 0)} for ${strandCount} strands (one set holds ${HAIR_OPS_LIMITS.maxStrands}); pass a smaller maxAdded or thin the strands first`);
  }
  const work = density.maxAdded * HAIR_BRUSH_LIMITS.attemptsPerAdded * sourceCount;
  if (work > HAIR_BRUSH_LIMITS.maxCandidateWork) {
    const allowed = Math.floor(HAIR_BRUSH_LIMITS.maxCandidateWork / (HAIR_BRUSH_LIMITS.attemptsPerAdded * Math.max(sourceCount, 1)));
    throw invalidField('density.maxAdded', density.maxAdded, `at most ${allowed} with ${sourceCount} strands near the brush; pass a smaller maxAdded or a smaller radius`);
  }
}

function addedStrands(kept, density) {
  const reach = density.radius + 2 * density.spacing;
  const sources = kept.filter(points => distanceBetween(points[0], density.center) <= reach);
  checkAddWork(density, kept.length, sources.length);
  if (!sources.length || !density.maxAdded) return [];
  const surfaceIndex = surfaceIndexOf(density.surface);
  const grid = createRootGrid(density.spacing);
  kept.forEach(points => grid.insert(points[0]));
  const added = [];
  const attempts = density.maxAdded * HAIR_BRUSH_LIMITS.attemptsPerAdded;
  for (let attempt = 0; attempt < attempts && added.length < density.maxAdded; attempt++) {
    const random = createGenerator(density.seed, kept.length + attempt);
    const height = random() * 2 - 1;
    const angle = random() * 2 * Math.PI;
    const ring = Math.sqrt(1 - height * height);
    const distance = density.radius * Math.cbrt(random());
    const spot = add(density.center, scale([ring * Math.cos(angle), height, ring * Math.sin(angle)], distance));
    const strand = blendedStrand(nearestNeighbours(sources, spot), surfaceIndex);
    if (distanceBetween(strand[0], density.center) > density.radius || grid.hasRootCloserThanSpacing(strand[0])) continue;
    grid.insert(strand[0]);
    added.push(strand);
  }
  return added;
}

/**
 * Thin or fill the strands under a brush so their roots are about `spacing` metres apart (density). The brush is the sphere
 * `center` and `radius`. `mode` is 'both' (default), 'remove' or 'add'.
 * Remove: strands with a root inside the brush are visited in an order the `seed` (a whole number, default 1) sets, and one
 * is dropped when a kept root, inside the brush or not, is closer than `spacing`; afterwards no two roots inside the brush
 * are closer than `spacing`, and strands outside the brush are never dropped.
 * Add: up to `maxAdded` (0 to 4096, default 256; at most 16384 strands in all) new strands are tried at seeded spots
 * in the brush, 8 spots for each one asked for. A spot becomes a strand when its root, the blend of the 3 nearest roots
 * weighted by 1 / distance squared, is inside the brush and at least `spacing` from every other root; its points are the
 * root plus the blend of the neighbours' points relative to their own roots, so it has the same point count as the nearest
 * strand (neighbours with another count are left out of the blend). Gaps narrower than `spacing` stay empty, and the
 * count stops short of a perfect packing: a full try only fills about half of what the spacing would allow, so run it
 * again with another seed to fill more. With `surface` ({ positions, triangles }) each new root is moved to the nearest
 * point of that surface, so new roots stay on the skin.
 * Returns { strands, keptIndexes, addedCount, removedCount }: the kept strands in their input order, then the added ones.
 */
export function adjustStrandDensity(strands, options) {
  const density = checkedDensity(options);
  const checked = checkedStrands(strands, 'strands');
  const keptIndexes = density.mode === 'add' ? checked.map((_, index) => index) : thinnedIndexes(checked, density, density.spacing, density.seed);
  const kept = keptIndexes.map(index => checked[index].map(point => [...point]));
  const added = density.mode === 'remove' ? [] : addedStrands(kept, density);
  return { strands: [...kept, ...added], keptIndexes, addedCount: added.length, removedCount: checked.length - kept.length };
}
