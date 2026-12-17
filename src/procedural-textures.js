import { hashCell } from './seeded-random.js';

// Pure 3D and 4D procedural texture evaluators shared by field expressions (src/field-textures.js) and material
// graphs (src/material-graph.js). Every value is deterministic and bounded to 0..1.

export const PROCEDURAL_TEXTURE_TYPES = Object.freeze(['fractal', 'cells', 'magic', 'gabor']);
export const FRACTAL_KINDS = Object.freeze(['fbm', 'multifractal', 'hybrid', 'ridged', 'hetero']);
export const CELL_METRICS = Object.freeze(['euclidean', 'manhattan', 'chebyshev', 'minkowski']);
export const CELL_OUTPUTS = Object.freeze(['f1', 'f2', 'f2MinusF1', 'cell', 'smoothF1']);
export const MAX_TEXTURE_OCTAVES = 8;
export const MAX_MAGIC_DEPTH = 10;
export const MAX_GABOR_IMPULSES = 4;
export const MAX_TEXTURE_SCALE = 1000;
export const MAX_TEXTURE_SEED = 0x7fffffff;
export const MAX_TEXTURE_DISTORTION = 10;

const TEXTURE_KEYS = {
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

export const clampUnit = value => Math.min(1, Math.max(0, value));
// Maps 0 and above onto 0 to 1 (1 goes to 0.5); the products of multifractal and hetero have no fixed top.
const softCap = value => (value <= 0 ? 0 : value / (1 + value));

function fade(fraction) {
  return fraction * fraction * fraction * (fraction * (fraction * 6 - 15) + 10);
}

function interpolate(start, end, fraction) {
  return start + (end - start) * fraction;
}

/** Smooth 3D value noise in 0 to 1. */
export function valueNoise(x, y, z, seed) {
  const cellX = Math.floor(x);
  const cellY = Math.floor(y);
  const cellZ = Math.floor(z);
  const fractionX = fade(x - cellX);
  const fractionY = fade(y - cellY);
  const fractionZ = fade(z - cellZ);
  const corner = (offsetX, offsetY, offsetZ) => hashCell(cellX + offsetX, cellY + offsetY, cellZ + offsetZ, seed);
  const nearY0 = interpolate(interpolate(corner(0, 0, 0), corner(1, 0, 0), fractionX), interpolate(corner(0, 1, 0), corner(1, 1, 0), fractionX), fractionY);
  const nearY1 = interpolate(interpolate(corner(0, 0, 1), corner(1, 0, 1), fractionX), interpolate(corner(0, 1, 1), corner(1, 1, 1), fractionX), fractionY);
  return interpolate(nearY0, nearY1, fractionZ);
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
  const distortionSeed = seed + 1013;
  return [
    x + amount * (valueNoise4(x + WARP_OFFSETS[0][0], y + WARP_OFFSETS[0][1], z + WARP_OFFSETS[0][2], w, distortionSeed) * 2 - 1),
    y + amount * (valueNoise4(x + WARP_OFFSETS[1][0], y + WARP_OFFSETS[1][1], z + WARP_OFFSETS[1][2], w, distortionSeed) * 2 - 1),
    z + amount * (valueNoise4(x + WARP_OFFSETS[2][0], y + WARP_OFFSETS[2][1], z + WARP_OFFSETS[2][2], w, distortionSeed) * 2 - 1),
  ];
}

function fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, octave) {
  const frequency = lacunarity ** octave;
  return valueNoise4(pointX * frequency, pointY * frequency, pointZ * frequency, w * frequency, seed + octave) * 2 - 1;
}

// Musgrave's fractal sums. `signal` is signed noise in -1 to 1; the weight of octave i is lacunarity^(-roughness * i).
// fbm is divided by the weight sum, hybrid and ridged by the largest value they can reach, and multifractal and hetero
// (whose products have no top) go through v / (1 + v), so that all stay in 0 to 1.
export function fractalValue(kind, x, y, z, w, seed, shape) {
  const { octaves, roughness, lacunarity, offset, gain, distortion } = shape;
  let pointX = x;
  let pointY = y;
  let pointZ = z;
  if (distortion !== 0) [pointX, pointY, pointZ] = distortedPoint(x, y, z, w, seed, distortion);
  if (kind === 'fbm' || kind === 'billow') {
    let sum = 0;
    let weights = 0;
    for (let octave = 0; octave < octaves; octave++) {
      const sample = fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, octave);
      const weight = lacunarity ** (-roughness * octave);
      sum += (kind === 'billow' ? Math.abs(sample) : sample) * weight;
      weights += weight;
    }
    return clampUnit(kind === 'billow' ? sum / weights : 0.5 + 0.5 * sum / weights);
  }
  if (kind === 'multifractal') {
    let product = 1;
    for (let octave = 0; octave < octaves; octave++) {
      product *= offset + fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, octave) * (lacunarity ** (-roughness * octave));
    }
    return softCap(product);
  }
  if (kind === 'hetero') {
    let value = offset + fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, 0);
    for (let octave = 1; octave < octaves; octave++) {
      value += (fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, octave) + offset) * (lacunarity ** (-roughness * octave)) * value;
    }
    return softCap(value);
  }
  if (kind === 'hybrid') {
    let result = (fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, 0) + offset);
    let weight = result;
    let largest = (1 + offset);
    for (let octave = 1; octave < octaves; octave++) {
      weight = Math.min(weight, 1);
      const octaveWeight = lacunarity ** (-roughness * octave);
      const added = (fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, octave) + offset) * octaveWeight;
      result += weight * added;
      largest += (1 + offset) * octaveWeight;
      weight *= added * gain;
    }
    return clampUnit(result / largest);
  }
  let signalValue = (offset - Math.abs(fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, 0))) ** 2;
  let result = signalValue;
  let largest = Math.max(offset, Math.abs(offset - 1)) ** 2;
  const peak = largest;
  for (let octave = 1; octave < octaves; octave++) {
    const weight = clampUnit(signalValue * gain);
    const octaveWeight = lacunarity ** (-roughness * octave);
    signalValue = (offset - Math.abs(fractalSignal(pointX, pointY, pointZ, w, seed, lacunarity, octave))) ** 2 * weight;
    result += signalValue * octaveWeight;
    largest += peak * octaveWeight;
  }
  return clampUnit(result / largest);
}

// ---------------------------------------------------------------------------------------------------------------
// Cells: one feature point per integer cell, searched in the 27 cells around the lookup (81 with w).

function distance3(metric, exponent, deltaX, deltaY, deltaZ) {
  if (metric === 'euclidean') return Math.hypot(deltaX, deltaY, deltaZ);
  if (metric === 'manhattan') return Math.abs(deltaX) + Math.abs(deltaY) + Math.abs(deltaZ);
  if (metric === 'chebyshev') return Math.max(Math.abs(deltaX), Math.abs(deltaY), Math.abs(deltaZ));
  return (Math.abs(deltaX) ** exponent + Math.abs(deltaY) ** exponent + Math.abs(deltaZ) ** exponent) ** (1 / exponent);
}

function distance4(metric, exponent, deltaX, deltaY, deltaZ, deltaW) {
  if (metric === 'euclidean') return Math.hypot(deltaX, deltaY, deltaZ, deltaW);
  if (metric === 'manhattan') return Math.abs(deltaX) + Math.abs(deltaY) + Math.abs(deltaZ) + Math.abs(deltaW);
  if (metric === 'chebyshev') return Math.max(Math.abs(deltaX), Math.abs(deltaY), Math.abs(deltaZ), Math.abs(deltaW));
  return (Math.abs(deltaX) ** exponent + Math.abs(deltaY) ** exponent + Math.abs(deltaZ) ** exponent + Math.abs(deltaW) ** exponent) ** (1 / exponent);
}

function featureOffset(cellX, cellY, cellZ, cellW, coordinate, axis, seed, jitter) {
  const cellSeed = seed ^ AXIS_SALTS[axis] ^ (cellW === 0 ? 0 : Math.imul(cellW, W_SALT));
  return coordinate + (hashCell(cellX, cellY, cellZ, cellSeed) - 0.5) * jitter + 0.5;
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
  const pointX = point[0];
  const pointY = point[1];
  const pointZ = point[2];
  const baseX = Math.floor(pointX);
  const baseY = Math.floor(pointY);
  const baseZ = Math.floor(pointZ);
  const baseW = fourD ? Math.floor(w) : 0;
  const wRange = fourD ? 1 : 0;
  const blend = smoothness / 2;
  let nearest = Infinity;
  let second = Infinity;
  let smooth = 8;
  let nearestX = 0;
  let nearestY = 0;
  let nearestZ = 0;
  let nearestW = 0;
  for (let offsetW = -wRange; offsetW <= wRange; offsetW++) {
    const cellW = fourD ? baseW + offsetW : 0;
    for (let offsetZ = -1; offsetZ <= 1; offsetZ++) {
      const cellZ = baseZ + offsetZ;
      for (let offsetY = -1; offsetY <= 1; offsetY++) {
        const cellY = baseY + offsetY;
        for (let offsetX = -1; offsetX <= 1; offsetX++) {
          const cellX = baseX + offsetX;
          const deltaX = featureOffset(cellX, cellY, cellZ, cellW, cellX, 0, seed, jitter) - pointX;
          const deltaY = featureOffset(cellX, cellY, cellZ, cellW, cellY, 1, seed, jitter) - pointY;
          const deltaZ = featureOffset(cellX, cellY, cellZ, cellW, cellZ, 2, seed, jitter) - pointZ;
          const distance = fourD
            ? distance4(metric, exponent, deltaX, deltaY, deltaZ, featureOffset(cellX, cellY, cellZ, cellW, cellW, 3, seed, jitter) - w)
            : distance3(metric, exponent, deltaX, deltaY, deltaZ);
          smooth = smoothMinimum(smooth, distance, blend);
          if (distance < nearest) {
            second = nearest;
            nearest = distance;
            nearestX = cellX;
            nearestY = cellY;
            nearestZ = cellZ;
            nearestW = cellW;
          } else if (distance < second) {
            second = distance;
          }
        }
      }
    }
  }
  const cell = hashCell(nearestX, nearestY, nearestZ, seed ^ CELL_SALT ^ Math.imul(nearestW, W_SALT));
  return { nearest, second, cell, smooth };
}

export function cellsValue(output, search) {
  if (output === 'cell') return search.cell;
  if (output === 'smoothF1') return clampUnit(search.smooth);
  if (output === 'f1') return clampUnit(search.nearest);
  return clampUnit(output === 'f2' ? search.second : search.second - search.nearest);
}

// ---------------------------------------------------------------------------------------------------------------
// Magic: q is moved by the sines of its own sums, depth + 1 times, then three sines are averaged.

export function magicValue(x, y, z, seed, depth, distortion) {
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

export function gaborValue(x, y, z, seed, { impulses, bandwidth, frequency, direction }) {
  const baseX = Math.floor(x);
  const baseY = Math.floor(y);
  const baseZ = Math.floor(z);
  const axisX = Math.cos(direction);
  const axisZ = Math.sin(direction);
  const gaussScale = -Math.PI * bandwidth * bandwidth;
  const waveScale = 2 * Math.PI * frequency;
  let sum = 0;
  for (let offsetZ = -1; offsetZ <= 1; offsetZ++) {
    const cellZ = baseZ + offsetZ;
    for (let offsetY = -1; offsetY <= 1; offsetY++) {
      const cellY = baseY + offsetY;
      for (let offsetX = -1; offsetX <= 1; offsetX++) {
        const cellX = baseX + offsetX;
        for (let impulse = 0; impulse < impulses; impulse++) {
          const baseSalt = impulse * 4;
          const deltaX = cellX + hashCell(cellX, cellY, cellZ, seed ^ Math.imul(baseSalt + 1, 0x9e3779b1)) - x;
          const deltaY = cellY + hashCell(cellX, cellY, cellZ, seed ^ Math.imul(baseSalt + 2, 0x9e3779b1)) - y;
          const deltaZ = cellZ + hashCell(cellX, cellY, cellZ, seed ^ Math.imul(baseSalt + 3, 0x9e3779b1)) - z;
          const squared = deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ;
          if (squared >= 1) continue;
          const window = (1 - squared) ** 2;
          const wave = Math.cos(waveScale * (deltaX * axisX + deltaZ * axisZ));
          const sign = hashCell(cellX, cellY, cellZ, seed ^ Math.imul(baseSalt + 4, 0x9e3779b1)) < 0.5 ? -1 : 1;
          sum += sign * Math.exp(gaussScale * squared) * window * wave;
        }
      }
    }
  }
  return clampUnit(0.5 + 0.5 * sum);
}

// ---------------------------------------------------------------------------------------------------------------
// Shared option validation for procedural texture descriptors.

export function textureNumberOption(settings, name, fallback, [minimum, maximum], makeError) {
  const value = settings[name] ?? fallback;
  if (typeof value !== 'number' || !(value >= minimum && value <= maximum)) {
    throw makeError(`texture ${name} must be a number from ${minimum} to ${maximum}, got ${JSON.stringify(value)?.slice(0, 24)}; pass e.g. ${fallback}.`);
  }
  return value;
}

export function textureIntegerOption(settings, name, fallback, [minimum, maximum], makeError) {
  const value = settings[name] ?? fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw makeError(`texture ${name} must be an integer from ${minimum} to ${maximum}, got ${JSON.stringify(value)?.slice(0, 24)}; pass e.g. ${fallback}.`);
  }
  return value;
}

export function textureChoiceOption(settings, name, fallback, choices, makeError) {
  const value = settings[name] ?? fallback;
  if (!choices.includes(value)) throw makeError(`texture ${name} must be one of ${choices.join(', ')}, got ${JSON.stringify(value)?.slice(0, 24)}.`);
  return value;
}

export function readFractalSettings(settings, makeError) {
  const kind = textureChoiceOption(settings, 'fractal', 'fbm', FRACTAL_KINDS, makeError);
  const shape = {
    octaves: textureIntegerOption(settings, 'octaves', 4, [1, MAX_TEXTURE_OCTAVES], makeError),
    roughness: textureNumberOption(settings, 'roughness', 0.5, [0, 2], makeError),
    lacunarity: textureNumberOption(settings, 'lacunarity', 2, [1, 4], makeError),
    offset: textureNumberOption(settings, 'offset', kind === 'hetero' ? 0.5 : 1, [0, 4], makeError),
    gain: textureNumberOption(settings, 'gain', kind === 'ridged' ? 2 : 1, [0, 8], makeError),
    distortion: textureNumberOption(settings, 'distortion', 0, [0, MAX_TEXTURE_DISTORTION], makeError),
  };
  return { kind, shape };
}

export function readCellsSettings(settings, makeError) {
  const metric = textureChoiceOption(settings, 'metric', 'euclidean', CELL_METRICS, makeError);
  const exponent = textureNumberOption(settings, 'exponent', 3, [1, 16], makeError);
  const jitter = textureNumberOption(settings, 'jitter', 1, [0, 1], makeError);
  const smoothness = textureNumberOption(settings, 'smoothness', 1, [0, 1], makeError);
  const output = textureChoiceOption(settings, 'output', 'f1', CELL_OUTPUTS, makeError);
  if (settings.exponent !== undefined && metric !== 'minkowski') throw makeError('texture exponent only applies to metric "minkowski"; remove it or set metric to "minkowski".');
  if (settings.smoothness !== undefined && output !== 'smoothF1') throw makeError('texture smoothness only applies to output "smoothF1"; remove it or set output to "smoothF1".');
  return { output, options: { metric, exponent, jitter, smoothness } };
}

export function readMagicSettings(settings, makeError) {
  return {
    depth: textureIntegerOption(settings, 'depth', 2, [0, MAX_MAGIC_DEPTH], makeError),
    distortion: textureNumberOption(settings, 'distortion', 1, [0, MAX_TEXTURE_DISTORTION], makeError),
  };
}

export function readGaborSettings(settings, makeError) {
  return {
    impulses: textureIntegerOption(settings, 'impulses', 2, [1, MAX_GABOR_IMPULSES], makeError),
    bandwidth: textureNumberOption(settings, 'bandwidth', 1, [0.25, 4], makeError),
    frequency: textureNumberOption(settings, 'frequency', 2, [0, 8], makeError),
    direction: textureNumberOption(settings, 'direction', 0, [-1000, 1000], makeError),
  };
}

function isPlainSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Validates and extracts common and type-specific options for a `{ texture: ... }` node. */
export function readProceduralTextureOptions(settings, makeError, { extraCommonKeys = [] } = {}) {
  if (!isPlainSettings(settings)) throw makeError(`texture takes { type: ${PROCEDURAL_TEXTURE_TYPES.join(' | ')}, scale, seed, at, ... }.`);
  if (!PROCEDURAL_TEXTURE_TYPES.includes(settings.type)) {
    throw makeError(`texture type must be one of ${PROCEDURAL_TEXTURE_TYPES.join(', ')}, got ${JSON.stringify(settings.type)?.slice(0, 24)}.`);
  }
  const allowed = [...TEXTURE_KEYS.common, ...extraCommonKeys, ...TEXTURE_KEYS[settings.type]];
  for (const key of Object.keys(settings)) {
    if (!allowed.includes(key)) throw makeError(`texture type ${settings.type} does not take ${JSON.stringify(key.slice(0, 24))}; fields: ${allowed.join(', ')}.`);
  }
  const scale = settings.scale ?? 4;
  if (typeof scale !== 'number' || !(scale > 0) || scale > MAX_TEXTURE_SCALE) {
    throw makeError(`texture scale must be above 0 and at most ${MAX_TEXTURE_SCALE}, got ${JSON.stringify(scale)?.slice(0, 24)}; pass e.g. 4.`);
  }
  const seed = textureIntegerOption(settings, 'seed', 0, [0, MAX_TEXTURE_SEED], makeError);
  if (settings.type === 'fractal') return { type: 'fractal', scale, seed, ...readFractalSettings(settings, makeError) };
  if (settings.type === 'cells') return { type: 'cells', scale, seed, ...readCellsSettings(settings, makeError) };
  if (settings.type === 'magic') return { type: 'magic', scale, seed, ...readMagicSettings(settings, makeError) };
  return { type: 'gabor', scale, seed, options: readGaborSettings(settings, makeError) };
}
