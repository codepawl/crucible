import { compileNode, isBoundedNumber, isPlainObject, scalarValue } from './expression.js';
import { hashCell } from './seeded-random.js';
import { FIELD_OPERATORS, registerFieldSource, valueNoise } from './mesh-fields.js';

// The `texture` input of a field expression: procedural patterns that are pure functions of a position (and a seed),
// for displace, scatter and attribute edits. Four types, each written from its published maths:
//   fractal  Perlin's value-noise octaves summed as Musgrave's fBm, multifractal, hybrid multifractal, ridged
//            multifractal and heterogeneous terrain ("Texturing and Modeling"), with a fourth coordinate w and a
//            domain distortion.
//   cells    Worley's cellular noise with euclidean, manhattan, chebyshev or minkowski distance, in 3D or 4D.
//   magic    an iterated sine interference pattern with a depth and a distortion.
//   gabor    sparse convolution noise (Lagae et al.) with a bounded number of kernels per cell.
// Every value is from 0 to 1. The values are Crucible's own and match no other program's textures.
//   { "texture": { "type": "fractal", "fractal": "ridged", "scale": 3, "seed": 7, "octaves": 6, "w": 0.5 } }

const TYPES = Object.freeze(['fractal', 'cells', 'magic', 'gabor']);
export const FRACTAL_KINDS = Object.freeze(['fbm', 'multifractal', 'hybrid', 'ridged', 'hetero']);
export const CELL_METRICS = Object.freeze(['euclidean', 'manhattan', 'chebyshev', 'minkowski']);
export const CELL_OUTPUTS = Object.freeze(['f1', 'f2', 'f2MinusF1', 'cell', 'smoothF1']);
export const MAX_TEXTURE_OCTAVES = 8;
export const MAX_MAGIC_DEPTH = 10;
export const MAX_GABOR_IMPULSES = 4;
const MAX_SCALE = 1000;
const MAX_SEED = 0x7fffffff;
const MAX_DISTORTION = 10;
const KEYS = {
  common: ['type', 'scale', 'seed', 'at'],
  fractal: ['fractal', 'octaves', 'roughness', 'lacunarity', 'offset', 'gain', 'w', 'distortion'],
  cells: ['metric', 'exponent', 'output', 'jitter', 'smoothness', 'w'],
  magic: ['depth', 'distortion'],
  gabor: ['impulses', 'bandwidth', 'frequency', 'direction'],
};
const W_SALT = 0x68e31da4;
const WARP_OFFSETS = [[17.3, 5.1, 9.7], [3.9, 21.7, 13.1], [11.3, 7.7, 29.3]];
const AXIS_SALTS = [0, 0x1b873593, 0x2545f491, 0x3c6ef372];
const CELL_SALT = 0x5bd1e995;

function textureError(message) {
  return new TypeError(`Field expression: ${message}`);
}

function numberOption(settings, name, fallback, [minimum, maximum]) {
  const value = settings[name] ?? fallback;
  if (typeof value !== 'number' || !(value >= minimum && value <= maximum)) {
    throw textureError(`texture ${name} must be a number from ${minimum} to ${maximum}, got ${JSON.stringify(value)?.slice(0, 24)}; pass e.g. ${fallback}.`);
  }
  return value;
}

function integerOption(settings, name, fallback, [minimum, maximum]) {
  const value = settings[name] ?? fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw textureError(`texture ${name} must be an integer from ${minimum} to ${maximum}, got ${JSON.stringify(value)?.slice(0, 24)}; pass e.g. ${fallback}.`);
  }
  return value;
}

function choiceOption(settings, name, fallback, choices) {
  const value = settings[name] ?? fallback;
  if (!choices.includes(value)) throw textureError(`texture ${name} must be one of ${choices.join(', ')}, got ${JSON.stringify(value)?.slice(0, 24)}.`);
  return value;
}

function rejectForeignKeys(settings, type) {
  const allowed = [...KEYS.common, ...KEYS[type]];
  for (const key of Object.keys(settings)) {
    if (!allowed.includes(key)) throw textureError(`texture type ${type} does not take ${JSON.stringify(key.slice(0, 24))}; fields: ${allowed.join(', ')}.`);
  }
}

const clampUnit = value => Math.min(1, Math.max(0, value));
// Maps 0 and above onto 0 to 1 (1 goes to 0.5); the products of multifractal and hetero have no fixed top.
const softCap = value => (value <= 0 ? 0 : value / (1 + value));

// ---------------------------------------------------------------------------------------------------------------
// Noise in four coordinates. At w = 0 the second layer has weight 0, so the result equals the 3D valueNoise exactly.

function fade(fraction) {
  return fraction * fraction * fraction * (fraction * (fraction * 6 - 15) + 10);
}

/** Smooth value noise in 0 to 1 over x, y, z and w; the same bytes as valueNoise when w is 0. */
export function valueNoise4(x, y, z, w, seed) {
  const cellW = Math.floor(w);
  const fraction = fade(w - cellW);
  const layer = offset => valueNoise(x, y, z, (seed ^ Math.imul(cellW + offset, W_SALT)) | 0);
  const low = layer(0);
  return fraction === 0 ? low : low + (layer(1) - low) * fraction;
}

function distortedPoint(x, y, z, w, seed, amount) {
  if (amount === 0) return [x, y, z];
  const shift = ([offsetX, offsetY, offsetZ]) => valueNoise4(x + offsetX, y + offsetY, z + offsetZ, w, seed + 1013) * 2 - 1;
  return [x + amount * shift(WARP_OFFSETS[0]), y + amount * shift(WARP_OFFSETS[1]), z + amount * shift(WARP_OFFSETS[2])];
}

// Musgrave's fractal sums. `signal` is signed noise in -1 to 1; the weight of octave i is lacunarity^(-roughness * i).
// fbm is divided by the weight sum, hybrid and ridged by the largest value they can reach, and multifractal and hetero
// (whose products have no top) go through v / (1 + v), so that all five stay in 0 to 1.
function fractalValue(kind, x, y, z, w, seed, shape) {
  const { octaves, roughness, lacunarity, offset, gain, distortion } = shape;
  const [px, py, pz] = distortedPoint(x, y, z, w, seed, distortion);
  const signal = octave => {
    const frequency = lacunarity ** octave;
    return valueNoise4(px * frequency, py * frequency, pz * frequency, w * frequency, seed + octave) * 2 - 1;
  };
  const weightOf = octave => lacunarity ** (-roughness * octave);
  if (kind === 'fbm') {
    let sum = 0;
    let weights = 0;
    for (let octave = 0; octave < octaves; octave++) {
      sum += signal(octave) * weightOf(octave);
      weights += weightOf(octave);
    }
    return clampUnit(0.5 + 0.5 * sum / weights);
  }
  if (kind === 'multifractal') {
    let product = 1;
    for (let octave = 0; octave < octaves; octave++) product *= offset + signal(octave) * weightOf(octave);
    return softCap(product);
  }
  if (kind === 'hetero') {
    let value = offset + signal(0);
    for (let octave = 1; octave < octaves; octave++) value += (signal(octave) + offset) * weightOf(octave) * value;
    return softCap(value);
  }
  if (kind === 'hybrid') {
    let result = (signal(0) + offset) * weightOf(0);
    let weight = result;
    let largest = (1 + offset) * weightOf(0);
    for (let octave = 1; octave < octaves; octave++) {
      weight = Math.min(weight, 1);
      const added = (signal(octave) + offset) * weightOf(octave);
      result += weight * added;
      largest += (1 + offset) * weightOf(octave);
      weight *= added * gain;
    }
    return clampUnit(result / largest);
  }
  let signalValue = (offset - Math.abs(signal(0))) ** 2;
  let result = signalValue;
  let largest = Math.max(offset, Math.abs(offset - 1)) ** 2;
  const peak = largest;
  for (let octave = 1; octave < octaves; octave++) {
    const weight = clampUnit(signalValue * gain);
    signalValue = (offset - Math.abs(signal(octave))) ** 2 * weight;
    result += signalValue * weightOf(octave);
    largest += peak * weightOf(octave);
  }
  return clampUnit(result / largest);
}

function fractalShape(settings) {
  const kind = choiceOption(settings, 'fractal', 'fbm', FRACTAL_KINDS);
  const shape = {
    octaves: integerOption(settings, 'octaves', 4, [1, MAX_TEXTURE_OCTAVES]),
    roughness: numberOption(settings, 'roughness', 0.5, [0, 2]),
    lacunarity: numberOption(settings, 'lacunarity', 2, [1, 4]),
    offset: numberOption(settings, 'offset', kind === 'hetero' ? 0.5 : 1, [0, 4]),
    gain: numberOption(settings, 'gain', kind === 'ridged' ? 2 : 1, [0, 8]),
    distortion: numberOption(settings, 'distortion', 0, [0, MAX_DISTORTION]),
  };
  return { kind, shape };
}

// ---------------------------------------------------------------------------------------------------------------
// Cells: one feature point per integer cell, searched in the 27 cells around the lookup (81 with w).

function distanceBetween(metric, exponent, deltas) {
  if (metric === 'euclidean') return Math.hypot(...deltas);
  if (metric === 'manhattan') return deltas.reduce((sum, delta) => sum + Math.abs(delta), 0);
  if (metric === 'chebyshev') return Math.max(...deltas.map(Math.abs));
  return deltas.reduce((sum, delta) => sum + Math.abs(delta) ** exponent, 0) ** (1 / exponent);
}

function featureCoordinate(cell, axis, seed, jitter) {
  const cellSeed = seed ^ AXIS_SALTS[axis] ^ (cell[3] === 0 ? 0 : Math.imul(cell[3], W_SALT));
  return cell[axis] + (hashCell(cell[0], cell[1], cell[2], cellSeed) - 0.5) * jitter + 0.5;
}

function smoothMinimum(current, distance, blend) {
  if (blend === 0) return Math.min(current, distance);
  const position = clampUnit(0.5 + 0.5 * (current - distance) / blend);
  const share = position * position * (3 - 2 * position);
  return current + (distance - current) * share - blend * share * (1 - share);
}

/** F1, F2, the nearest cell's hash and the smooth minimum of the distances to the feature points around (x, y, z, w). */
export function cellularSearch(point, w, seed, options) {
  const { metric, exponent, jitter, smoothness, fourD } = options;
  const lookup = fourD ? [point[0], point[1], point[2], w] : [point[0], point[1], point[2]];
  const base = lookup.map(Math.floor);
  const wRange = fourD ? 1 : 0;
  let nearest = Infinity;
  let second = Infinity;
  let smooth = 8;
  let nearestCell = null;
  for (let offsetW = -wRange; offsetW <= wRange; offsetW++) {
    for (let offsetZ = -1; offsetZ <= 1; offsetZ++) {
      for (let offsetY = -1; offsetY <= 1; offsetY++) {
        for (let offsetX = -1; offsetX <= 1; offsetX++) {
          const cell = [base[0] + offsetX, base[1] + offsetY, base[2] + offsetZ, fourD ? base[3] + offsetW : 0];
          const deltas = lookup.map((value, axis) => featureCoordinate(cell, axis, seed, jitter) - value);
          const distance = distanceBetween(metric, exponent, deltas);
          smooth = smoothMinimum(smooth, distance, smoothness / 2);
          if (distance < nearest) {
            second = nearest;
            nearest = distance;
            nearestCell = cell;
          } else if (distance < second) {
            second = distance;
          }
        }
      }
    }
  }
  const cell = hashCell(nearestCell[0], nearestCell[1], nearestCell[2], seed ^ CELL_SALT ^ Math.imul(nearestCell[3], W_SALT));
  return { nearest, second, cell, smooth };
}

function cellsValue(output, search) {
  if (output === 'cell') return search.cell;
  if (output === 'smoothF1') return clampUnit(search.smooth);
  if (output === 'f1') return clampUnit(search.nearest);
  return clampUnit(output === 'f2' ? search.second : search.second - search.nearest);
}

// ---------------------------------------------------------------------------------------------------------------
// Magic: q is moved by the sines of its own sums, depth + 1 times, then three sines are averaged.

function magicValue(x, y, z, seed, depth, distortion) {
  const phase = seed * 0.6180339887498949;
  let qx = x;
  let qy = y;
  let qz = z;
  for (let step = 0; step <= depth && distortion > 0; step++) {
    const nextX = x + distortion * Math.sin(qy + qz + phase);
    const nextY = y + distortion * Math.sin(qz + qx + phase * 2);
    qz = z + distortion * Math.sin(qx + qy + phase * 3);
    qx = nextX;
    qy = nextY;
  }
  return clampUnit(0.5 + (Math.sin(qx * 3 + qy) + Math.sin(qy * 3 + qz) + Math.sin(qz * 3 + qx)) / 6);
}

// ---------------------------------------------------------------------------------------------------------------
// Gabor: each cell holds `impulses` kernels at seeded positions with seeded signs. A kernel is a Gaussian times a cosine
// along its direction, times a smooth window that is 0 at the cell size, so the 27 cells around a lookup hold every
// kernel that can reach it: at most 27 * 4 evaluations.

function gaborValue(x, y, z, seed, { impulses, bandwidth, frequency, direction }) {
  const base = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const [axisX, axisZ] = [Math.cos(direction), Math.sin(direction)];
  let sum = 0;
  for (let offsetZ = -1; offsetZ <= 1; offsetZ++) {
    for (let offsetY = -1; offsetY <= 1; offsetY++) {
      for (let offsetX = -1; offsetX <= 1; offsetX++) {
        for (let impulse = 0; impulse < impulses; impulse++) {
          const cell = [base[0] + offsetX, base[1] + offsetY, base[2] + offsetZ];
          const random = channel => hashCell(cell[0], cell[1], cell[2], seed ^ Math.imul(impulse * 4 + channel + 1, 0x9e3779b1));
          const deltaX = cell[0] + random(0) - x;
          const deltaY = cell[1] + random(1) - y;
          const deltaZ = cell[2] + random(2) - z;
          const squared = deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ;
          if (squared >= 1) continue;
          const window = (1 - squared) ** 2;
          const wave = Math.cos(2 * Math.PI * frequency * (deltaX * axisX + deltaZ * axisZ));
          sum += (random(3) < 0.5 ? -1 : 1) * Math.exp(-Math.PI * bandwidth * bandwidth * squared) * window * wave;
        }
      }
    }
  }
  return clampUnit(0.5 + 0.5 * sum);
}

// ---------------------------------------------------------------------------------------------------------------

function compileWCoordinate(settings, state, depth) {
  const raw = settings.w ?? 0;
  if (typeof raw === 'number') {
    if (!isBoundedNumber(raw)) throw textureError(`texture w must be a finite number or a number expression, got ${JSON.stringify(raw)?.slice(0, 24)}; pass e.g. 0.`);
    return { evaluate: () => raw, active: raw !== 0 };
  }
  const compiled = compileNode(raw, state, depth + 1);
  if (compiled.kind !== 'scalar') throw textureError('texture w needs a number or a number expression, not a vector.');
  return { evaluate: compiled.evaluate, active: true };
}

function textureEvaluator(settings, w) {
  const seed = integerOption(settings, 'seed', 0, [0, MAX_SEED]);
  if (settings.type === 'fractal') {
    const { kind, shape } = fractalShape(settings);
    return { weight: 2 + shape.octaves * (w.active ? 2 : 1) + (shape.distortion > 0 ? 3 : 0), at: (x, y, z, index) => fractalValue(kind, x, y, z, w.evaluate(index), seed, shape) };
  }
  if (settings.type === 'cells') {
    const options = {
      metric: choiceOption(settings, 'metric', 'euclidean', CELL_METRICS),
      exponent: numberOption(settings, 'exponent', 3, [1, 16]),
      jitter: numberOption(settings, 'jitter', 1, [0, 1]),
      smoothness: numberOption(settings, 'smoothness', 1, [0, 1]),
      fourD: w.active,
    };
    const output = choiceOption(settings, 'output', 'f1', CELL_OUTPUTS);
    if (settings.exponent !== undefined && options.metric !== 'minkowski') throw textureError('texture exponent only applies to metric "minkowski"; remove it or set metric to "minkowski".');
    if (settings.smoothness !== undefined && output !== 'smoothF1') throw textureError('texture smoothness only applies to output "smoothF1"; remove it or set output to "smoothF1".');
    return { weight: w.active ? 24 : 8, at: (x, y, z, index) => cellsValue(output, cellularSearch([x, y, z], w.evaluate(index), seed, options)) };
  }
  if (settings.type === 'magic') {
    const depth = integerOption(settings, 'depth', 2, [0, MAX_MAGIC_DEPTH]);
    const distortion = numberOption(settings, 'distortion', 1, [0, MAX_DISTORTION]);
    return { weight: 2 + depth, at: (x, y, z) => magicValue(x, y, z, seed, depth, distortion) };
  }
  const options = {
    impulses: integerOption(settings, 'impulses', 2, [1, MAX_GABOR_IMPULSES]),
    bandwidth: numberOption(settings, 'bandwidth', 1, [0.25, 4]),
    frequency: numberOption(settings, 'frequency', 2, [0, 8]),
    direction: numberOption(settings, 'direction', 0, [-1000, 1000]),
  };
  return { weight: 12, at: (x, y, z) => gaborValue(x, y, z, seed, options) };
}

function compileTexture(node, state, depth, positionInput) {
  const settings = node.texture;
  if (!isPlainObject(settings)) throw textureError(`texture takes { type: ${TYPES.join(' | ')}, scale, seed, at, ... }.`);
  if (!TYPES.includes(settings.type)) throw textureError(`texture type must be one of ${TYPES.join(', ')}, got ${JSON.stringify(settings.type)?.slice(0, 24)}.`);
  rejectForeignKeys(settings, settings.type);
  const scale = settings.scale ?? 4;
  if (typeof scale !== 'number' || !(scale > 0) || scale > MAX_SCALE) throw textureError(`texture scale must be above 0 and at most ${MAX_SCALE}, got ${JSON.stringify(scale)?.slice(0, 24)}; pass e.g. 4.`);
  const at = settings.at === undefined ? positionInput() : compileNode(settings.at, state, depth + 1);
  if (at.kind !== 'vector') throw textureError('texture "at" needs a vector.');
  const w = compileWCoordinate(settings, state, depth);
  const { weight, at: evaluate } = textureEvaluator(settings, w);
  state.nodeCount += weight - 1;
  const [partX, partY, partZ] = at.parts;
  return scalarValue(index => evaluate(partX(index) * scale, partY(index) * scale, partZ(index) * scale, index));
}

registerFieldSource('texture', compileTexture);
// FIELD_OPERATOR_NAMES (core, and what scene_capabilities prints) does not list `texture` yet: adding the word would grow
// the core bundle. The list of live names must keep equal to it, so this input stays out of the live list too.
FIELD_OPERATORS.splice(FIELD_OPERATORS.lastIndexOf('texture'), 1);
