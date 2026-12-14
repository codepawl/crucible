// Hair texture strokes: curl, frizz and noise. Unlike the area strokes they act on every strand, and each displacement
// grows from zero at the root to its full size at the tip, so the root stays on the surface. Every step is a pure
// function of the strand, its index and the stroke seed.

import { createGenerator, normalized } from './particles.js';
import { invalidField } from './field-error.js';
import { finiteNumber, knownKeys } from './agent-recipe-checks.js';

export const TEXTURE_TYPES = ['curl', 'frizz', 'noise'];

const OPTION_KEYS = {
  curl: ['type', 'radius', 'turns', 'phase', 'seed'],
  frizz: ['type', 'amount', 'fraction', 'seed'],
  noise: ['type', 'amount', 'scale', 'seed'],
};
const TWO_PI = Math.PI * 2;
const SQRT_THREE = Math.sqrt(3);

/** Check one texture stroke and return it with every default filled in. */
export function normalizeTextureStroke(stroke, path) {
  knownKeys(stroke, OPTION_KEYS[stroke.type], path);
  const seed = stroke.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw invalidField(`${path}.seed`, seed, 'a whole number from 0 to 4294967295, such as 1');
  }
  if (stroke.type === 'curl') {
    return {
      type: 'curl', seed,
      radius: finiteNumber(stroke.radius ?? 0.01, `${path}.radius`, 0.0001, 100),
      turns: finiteNumber(stroke.turns ?? 3, `${path}.turns`, 0.25, 16),
      phase: finiteNumber(stroke.phase ?? 0, `${path}.phase`, 0, 1),
    };
  }
  const amount = finiteNumber(stroke.amount ?? 0.02, `${path}.amount`, 0.0001, 100);
  if (stroke.type === 'frizz') return { type: 'frizz', seed, amount, fraction: finiteNumber(stroke.fraction ?? 1, `${path}.fraction`, 0, 1) };
  return { type: 'noise', seed, amount, scale: finiteNumber(stroke.scale ?? 0.1, `${path}.scale`, 0.001, 100) };
}

/** Lengths in a texture stroke are in the surface node's space; this puts them in world space. */
export function scaleTextureStroke(stroke, factor) {
  if (stroke.type === 'curl') return { ...stroke, radius: stroke.radius * factor };
  if (stroke.type === 'frizz') return { ...stroke, amount: stroke.amount * factor };
  return { ...stroke, amount: stroke.amount * factor, scale: stroke.scale * factor };
}

const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const displaced = (point, offset) => point.map((value, axis) => value + offset[axis]);

function curlStrand(points, stroke, strandIndex) {
  const rings = points.length - 1;
  const axis = normalized(subtract(points.at(-1), points[0]));
  const helper = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const reference = normalized(cross(axis, helper));
  const phase = createGenerator(stroke.seed, strandIndex)() * TWO_PI * stroke.phase;
  return points.map((point, ring) => {
    const along = ring / rings;
    const tangent = normalized(subtract(points[Math.min(ring + 1, rings)], points[Math.max(ring - 1, 0)]));
    const side = normalized(subtract(reference, tangent.map(value => value * dot(reference, tangent))));
    const other = cross(tangent, side);
    const angle = TWO_PI * stroke.turns * along + phase;
    const reach = stroke.radius * along;
    return displaced(point, side.map((value, index) => (value * Math.cos(angle) + other[index] * Math.sin(angle)) * reach));
  });
}

function randomUnitVector(random) {
  const height = random() * 2 - 1;
  const around = random() * TWO_PI;
  const flat = Math.sqrt(1 - height * height);
  return [flat * Math.cos(around), height, flat * Math.sin(around)];
}

function frizzStrand(points, stroke, strandIndex) {
  const random = createGenerator(stroke.seed, strandIndex);
  if (random() >= stroke.fraction) return points;
  const rings = points.length - 1;
  return points.map((point, ring) => {
    const direction = randomUnitVector(random);
    return displaced(point, direction.map(value => value * stroke.amount * (ring / rings)));
  });
}

function latticeValue(seed, cell, channel) {
  let hash = Math.imul(cell[0], 0x27d4eb2d) ^ Math.imul(cell[1], 0x165667b1) ^ Math.imul(cell[2], 0x9e3779b1) ^ Math.imul(channel + 1, 0x85ebca6b) ^ seed;
  hash = Math.imul(hash ^ hash >>> 15, 0x2c1b3c6d);
  hash = Math.imul(hash ^ hash >>> 12, 0x297a2d39);
  return (((hash ^ hash >>> 15) >>> 0) / 4294967296) * 2 - 1;
}

// Smooth value noise in [-1, 1]: lattice values blended with a smoothstep.
export function smoothNoise(seed, position, channel) {
  const floors = position.map(Math.floor);
  const fractions = position.map((value, axis) => {
    const fraction = value - floors[axis];
    return fraction * fraction * (3 - 2 * fraction);
  });
  let total = 0;
  for (let corner = 0; corner < 8; corner++) {
    const bits = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1];
    const weight = bits.reduce((product, bit, axis) => product * (bit ? fractions[axis] : 1 - fractions[axis]), 1);
    total += weight * latticeValue(seed, floors.map((value, axis) => value + bits[axis]), channel);
  }
  return total;
}

function noiseStrand(points, stroke) {
  const rings = points.length - 1;
  return points.map((point, ring) => {
    const sample = point.map(value => value / stroke.scale);
    const offset = [0, 1, 2].map(channel => smoothNoise(stroke.seed, sample, channel) * stroke.amount * (ring / rings) / SQRT_THREE);
    return displaced(point, offset);
  });
}

/** Apply a texture stroke to one strand's control points; `strandIndex` picks the strand's own random stream. */
export function applyTextureStroke(points, stroke, strandIndex) {
  if (stroke.type === 'curl') return curlStrand(points, stroke, strandIndex);
  if (stroke.type === 'frizz') return frizzStrand(points, stroke, strandIndex);
  return noiseStrand(points, stroke);
}
