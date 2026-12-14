// Hair groom ops on whole strands, library only and loaded on demand: `frizzStrands` and `noiseStrands` roughen strands
// by a displacement that is zero at the root and grows toward the tip, and `trimStrandsToPlane` cuts strands where they
// first cross a plane. A strand is a polyline of [x, y, z] points, root first. Every op returns `{ strands, report }`
// with new arrays, never changes its input and is the same for the same input and seed.

import { createGenerator } from './particles.js';
import { invalidField } from './field-error.js';
import { finiteNumber, knownKeys, vectorOfThree } from './agent-recipe-checks.js';
import { smoothNoise } from './hair-groom-texture.js';
import { checkedStrands, resampleOne } from './hair-groom-ops.js';
import { add, cross, distancesAlong, dot, scale, subtract, unit, vectorLength } from './hair-groom-shape.js';

export const HAIR_TEXTURE_OP_LIMITS = Object.freeze({
  maxAmplitude: 100,
  maxFrequency: 64,
  maxProfile: 8,
  minScale: 0.0001,
  maxScale: 10000,
  maxSeed: 0xffffffff,
});

const SQRT_TWO = Math.SQRT2;
const SQRT_THREE = Math.sqrt(3);
const ROOT_BEYOND = ['remove', 'keep'];

function checkedOptions(options, keys, label) {
  const given = options ?? {};
  knownKeys(given, keys, label);
  return given;
}

function checkedSeed(seed, label) {
  const value = seed ?? 1;
  if (!Number.isInteger(value) || value < 0 || value > HAIR_TEXTURE_OP_LIMITS.maxSeed) {
    throw invalidField(label, value, `a whole number from 0 to ${HAIR_TEXTURE_OP_LIMITS.maxSeed}, such as 1`);
  }
  return value;
}

// One number from 0 to 1 per strand: how much of the effect a strand gets. Absent means 1 for every strand.
function checkedPerStrand(values, count, label) {
  if (values === undefined) return null;
  if (!Array.isArray(values) || values.length !== count) {
    throw invalidField(label, Array.isArray(values) ? values.length : values, `a list with one number from 0 to 1 per strand (${count} here), or leave it out`);
  }
  for (let index = 0; index < values.length; index++) finiteNumber(values[index], `${label}[${index}]`, 0, 1);
  return values;
}

function checkedProfile(profile, label) {
  return finiteNumber(profile ?? 1, label, 0.1, HAIR_TEXTURE_OP_LIMITS.maxProfile);
}

// The share of the strand's length from the root to each point, 0 at the root and 1 at the tip.
function lengthShares(points, distances) {
  const total = distances.at(-1);
  return points.map((_, ring) => (total > 0 ? distances[ring] / total : ring / (points.length - 1)));
}

function rootToTipDirection(points) {
  return unit(subtract(points.at(-1), points[0])) ?? [0, 1, 0];
}

// Two unit vectors perpendicular to `tangent`, built from a helper fixed per strand so neighbouring points agree.
function perpendicularPair(tangent, helper) {
  const side = unit(cross(tangent, helper)) ?? unit(cross(tangent, [1, 0, 0])) ?? [0, 0, 1];
  return [side, cross(tangent, side)];
}

function frizzKnots(random, frequency) {
  return Array.from({ length: (Math.ceil(frequency) + 2) * 2 }, () => random() * 2 - 1);
}

// Smooth random value in [-1, 1] along the strand: `frequency` lattice cells from root to tip, channel 0 or 1.
function knotValue(knots, frequency, share, channel) {
  const position = share * frequency;
  const cell = Math.floor(position);
  const blend = position - cell;
  const eased = blend * blend * (3 - 2 * blend);
  const low = knots[cell * 2 + channel];
  const high = knots[(cell + 1) * 2 + channel];
  return low + (high - low) * eased;
}

function renormalisedSegments(original, displaced) {
  const result = [[...displaced[0]]];
  for (let ring = 1; ring < displaced.length; ring++) {
    const length = vectorLength(subtract(original[ring], original[ring - 1]));
    const direction = unit(subtract(displaced[ring], result[ring - 1])) ?? unit(subtract(original[ring], original[ring - 1])) ?? [0, 1, 0];
    result.push(add(result[ring - 1], scale(direction, length)));
  }
  return result;
}

function frizzOne(points, frizz, strandIndex, factor) {
  const distances = distancesAlong(points);
  const shares = lengthShares(points, distances);
  const random = createGenerator(frizz.seed, strandIndex);
  const knots = frizzKnots(random, frizz.frequency);
  const helper = Math.abs(rootToTipDirection(points)[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const displaced = points.map((point, ring) => {
    if (ring === 0) return [...point];
    const tangent = unit(subtract(points[Math.min(ring + 1, points.length - 1)], points[ring - 1])) ?? rootToTipDirection(points);
    const [first, second] = perpendicularPair(tangent, helper);
    const reach = (frizz.amplitude * factor * shares[ring] ** frizz.profile) / SQRT_TWO;
    const offset = add(scale(first, knotValue(knots, frizz.frequency, shares[ring], 0) * reach), scale(second, knotValue(knots, frizz.frequency, shares[ring], 1) * reach));
    return add(point, offset);
  });
  return frizz.preserveLength ? renormalisedSegments(points, displaced) : displaced;
}

function largestMove(before, after) {
  let largest = 0;
  before.forEach((points, index) => points.forEach((point, ring) => {
    largest = Math.max(largest, vectorLength(subtract(after[index][ring], point)));
  }));
  return largest;
}

function pathLength(points) {
  return distancesAlong(points).at(-1);
}

function largestLengthChange(before, after) {
  return before.reduce((largest, points, index) => Math.max(largest, Math.abs(pathLength(after[index]) - pathLength(points))), 0);
}

/**
 * Roughen strands with a random sideways offset that grows from the root (never moves) to the tip. `amplitude` (metres,
 * 0 to 100, required) is the largest offset a point can have, reached only at the tip. The offset is perpendicular to the
 * strand's local direction, built from smooth random values that change `frequency` times from root to tip (0.25 to 64,
 * default 8), and its size follows the share of the strand length to the power `profile` (0.1 to 8, default 1; above 1
 * keeps the roots calm). `factor` is an optional list with one number from 0 to 1 per strand that scales its offset
 * (a strand with 0 stays as it was). Each strand has its own random stream from `seed` and its index (0 to 4294967295,
 * default 1). An amplitude of 0 returns the strands unchanged. Because the offset is sideways, a segment changes by
 * at most twice `amplitude` and the whole strand by at most `2 x amplitude x (points - 1)`; the report states the largest
 * change measured. `preserveLength` (default false) rebuilds every segment with its original length from the root on, so
 * the strand keeps its total length, at the price that points may end further from their old place than `amplitude`.
 * Returns `{ strands, report: { strandCount, moved, maxDisplacement, maxLengthChange } }`.
 */
export function frizzStrands(strands, options) {
  const given = checkedOptions(options, ['amplitude', 'profile', 'frequency', 'seed', 'factor', 'preserveLength'], 'frizz');
  const frizz = {
    amplitude: finiteNumber(given.amplitude, 'frizz.amplitude', 0, HAIR_TEXTURE_OP_LIMITS.maxAmplitude),
    profile: checkedProfile(given.profile, 'frizz.profile'),
    frequency: finiteNumber(given.frequency ?? 8, 'frizz.frequency', 0.25, HAIR_TEXTURE_OP_LIMITS.maxFrequency),
    seed: checkedSeed(given.seed, 'frizz.seed'),
    preserveLength: given.preserveLength ?? false,
  };
  if (typeof frizz.preserveLength !== 'boolean') throw invalidField('frizz.preserveLength', frizz.preserveLength, 'true or false (default false)');
  const checked = checkedStrands(strands, 'strands');
  const factors = checkedPerStrand(given.factor, checked.length, 'frizz.factor');
  const result = checked.map((points, index) => {
    const factor = factors ? factors[index] : 1;
    if (frizz.amplitude === 0 || factor === 0) return points.map(point => [...point]);
    return frizzOne(points, frizz, index, factor);
  });
  const moved = result.filter((points, index) => points.some((point, ring) => point.some((value, axis) => value !== checked[index][ring][axis]))).length;
  return { strands: result, report: { strandCount: result.length, moved, maxDisplacement: largestMove(checked, result), maxLengthChange: largestLengthChange(checked, result) } };
}

function noiseOne(points, noise, mask) {
  const shares = lengthShares(points, distancesAlong(points));
  return points.map((point, ring) => {
    if (ring === 0) return [...point];
    const sample = point.map(value => value / noise.scale);
    const reach = (noise.amplitude * mask * shares[ring] ** noise.profile) / SQRT_THREE;
    return add(point, [0, 1, 2].map(channel => smoothNoise(noise.seed, sample, channel) * reach));
  });
}

/**
 * Move strand points along one smooth 3D noise field in object space, so strands that lie close together move together
 * (frizz moves each strand on its own). `amplitude` (metres, 0 to 100, required) is the largest a point can move, at the
 * tip; `scale` (metres, 0.0001 to 10000, default 0.1) is about the size of a feature of the field; `seed` is 0 to
 * 4294967295 (default 1); `profile` (0.1 to 8, default 1) is the power of the length share that sets how fast the effect
 * grows from the root, which never moves. `mask` is an optional list with one number from 0 to 1 per strand that scales
 * its displacement. The field is read at each point's own position, so two strands a tiny distance apart move by
 * almost the same vector, and the same position always gives the same move. Returns `{ strands, report: { strandCount,
 * moved, maxDisplacement } }`.
 */
export function noiseStrands(strands, options) {
  const given = checkedOptions(options, ['amplitude', 'scale', 'seed', 'profile', 'mask'], 'noise');
  const noise = {
    amplitude: finiteNumber(given.amplitude, 'noise.amplitude', 0, HAIR_TEXTURE_OP_LIMITS.maxAmplitude),
    scale: finiteNumber(given.scale ?? 0.1, 'noise.scale', HAIR_TEXTURE_OP_LIMITS.minScale, HAIR_TEXTURE_OP_LIMITS.maxScale),
    seed: checkedSeed(given.seed, 'noise.seed'),
    profile: checkedProfile(given.profile, 'noise.profile'),
  };
  const checked = checkedStrands(strands, 'strands');
  const masks = checkedPerStrand(given.mask, checked.length, 'noise.mask');
  const result = checked.map((points, index) => {
    const mask = masks ? masks[index] : 1;
    if (noise.amplitude === 0 || mask === 0) return points.map(point => [...point]);
    return noiseOne(points, noise, mask);
  });
  const moved = result.filter((points, index) => points.some((point, ring) => point.some((value, axis) => value !== checked[index][ring][axis]))).length;
  return { strands: result, report: { strandCount: result.length, moved, maxDisplacement: largestMove(checked, result) } };
}

// The kept part of a strand up to its first crossing of the plane, with a point on the plane; null when it never crosses.
function keptUntilPlane(points, plane) {
  const heights = points.map(point => dot(subtract(point, plane.point), plane.normal));
  for (let ring = 0; ring < points.length - 1; ring++) {
    if (!(heights[ring] <= 0 && heights[ring + 1] > 0)) continue;
    const kept = points.slice(0, ring + 1).map(point => [...point]);
    const along = -heights[ring] / (heights[ring + 1] - heights[ring]);
    if (along > 0) kept.push(points[ring].map((value, axis) => value + (points[ring + 1][axis] - value) * along));
    return kept;
  }
  return null;
}

function checkedPlane(given) {
  const normal = vectorOfThree(given.normal, 'trimToPlane.normal', 1e6);
  const size = vectorLength(normal);
  if (!size) throw invalidField('trimToPlane.normal', normal, 'a direction that is not [0, 0, 0], such as [0, 1, 0]; strands are cut where they reach the side it points to');
  return { point: vectorOfThree(given.point, 'trimToPlane.point', 1e6), normal: normal.map(component => component / size) };
}

/**
 * Cut every strand where it first reaches the far side of a plane, keeping the part on the root side. `point` (a point on
 * the plane) and `normal` (not [0, 0, 0], any length) are required; the far side is where `normal` points. The cut puts a
 * new last point exactly on the plane (to float precision), so the strand ends there; a point already on the plane stays
 * the end, and a strand that never gets past the plane is copied unchanged. A strand whose root is on the far side, or
 * on the plane with the strand leaving it to the far side, has nothing left to keep: `rootBeyond` is `'remove'`
 * (default, the strand is left out of the result and counted) or `'keep'` (it is returned as it was). Strands may end
 * with different point counts, which the other groom ops accept; `resample: true` puts every cut strand back on its
 * original point count, evenly along what is left, root and the cut point exact, so the set stays uniform for
 * `braidStrands`. Returns `{ strands, report: { strandCount, cut, untouched, rootBeyond, removed, keptIndexes } }`
 * where `keptIndexes` names the input strand of every output strand.
 */
export function trimStrandsToPlane(strands, options) {
  const given = checkedOptions(options, ['point', 'normal', 'rootBeyond', 'resample'], 'trimToPlane');
  const plane = checkedPlane(given);
  const rootBeyond = given.rootBeyond ?? 'remove';
  if (!ROOT_BEYOND.includes(rootBeyond)) throw invalidField('trimToPlane.rootBeyond', rootBeyond, "'remove' (default) or 'keep'");
  const resample = given.resample ?? false;
  if (typeof resample !== 'boolean') throw invalidField('trimToPlane.resample', resample, 'true or false (default false)');
  const checked = checkedStrands(strands, 'strands');
  const report = { strandCount: checked.length, cut: 0, untouched: 0, rootBeyond: 0, removed: 0, keptIndexes: [] };
  const result = [];
  checked.forEach((points, index) => {
    const startsBeyond = dot(subtract(points[0], plane.point), plane.normal) > 0;
    const kept = startsBeyond ? null : keptUntilPlane(points, plane);
    const nothingLeft = startsBeyond || (kept !== null && kept.length < 2);
    if (nothingLeft) {
      report.rootBeyond++;
      if (rootBeyond === 'remove') {
        report.removed++;
        return;
      }
    }
    report.keptIndexes.push(index);
    if (nothingLeft || kept === null) {
      if (!nothingLeft) report.untouched++;
      result.push(points.map(point => [...point]));
      return;
    }
    report.cut++;
    result.push(resample ? resampleOne(kept, points.length) : kept);
  });
  return { strands: result, report };
}
