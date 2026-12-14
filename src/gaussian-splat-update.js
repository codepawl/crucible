// Packing of splat covariances and the in-place update of an attached splat set (#2756): checks what a caller passes to
// `update`, writes it into the CPU copy of the data texture and says which texture rows changed.

export const DATA_TEXTURE_WIDTH = 2048;
export const TEXELS_PER_SPLAT = 3;
export const WORDS_PER_TEXEL = 4;
const MAXIMUM_SCALE = 1e19;

// Writes the six unique covariance entries of splat `index` directly into `output[destination .. destination + 5]`.
function writeCovarianceValues(output, destination, scales, rotations, index) {
  const scaleOffset = index * 3;
  const scaleX = scales[scaleOffset];
  const scaleY = scales[scaleOffset + 1];
  const scaleZ = scales[scaleOffset + 2];
  if (rotations === null) {
    output[destination] = scaleX * scaleX;
    output[destination + 1] = 0;
    output[destination + 2] = 0;
    output[destination + 3] = scaleY * scaleY;
    output[destination + 4] = 0;
    output[destination + 5] = scaleZ * scaleZ;
    return;
  }
  const rotationOffset = index * 4;
  let w = rotations[rotationOffset];
  let x = rotations[rotationOffset + 1];
  let y = rotations[rotationOffset + 2];
  let z = rotations[rotationOffset + 3];
  if (x === 0 && y === 0 && z === 0 && Number.isFinite(w)) {
    output[destination] = scaleX * scaleX;
    output[destination + 1] = 0;
    output[destination + 2] = 0;
    output[destination + 3] = scaleY * scaleY;
    output[destination + 4] = 0;
    output[destination + 5] = scaleZ * scaleZ;
    return;
  }
  const length = Math.hypot(w, x, y, z);
  if (length > 0 && Number.isFinite(length)) {
    const inverse = 1 / length;
    w *= inverse;
    x *= inverse;
    y *= inverse;
    z *= inverse;
  }
  // Rotation columns scaled by axis lengths give M = R S; covariance is M M^T.
  const m00 = (1 - 2 * (y * y + z * z)) * scaleX;
  const m10 = (2 * (x * y + w * z)) * scaleX;
  const m20 = (2 * (x * z - w * y)) * scaleX;
  const m01 = (2 * (x * y - w * z)) * scaleY;
  const m11 = (1 - 2 * (x * x + z * z)) * scaleY;
  const m21 = (2 * (y * z + w * x)) * scaleY;
  const m02 = (2 * (x * z + w * y)) * scaleZ;
  const m12 = (2 * (y * z - w * x)) * scaleZ;
  const m22 = (1 - 2 * (x * x + y * y)) * scaleZ;
  output[destination] = m00 * m00 + m01 * m01 + m02 * m02;
  output[destination + 1] = m00 * m10 + m01 * m11 + m02 * m12;
  output[destination + 2] = m00 * m20 + m01 * m21 + m02 * m22;
  output[destination + 3] = m10 * m10 + m11 * m11 + m12 * m12;
  output[destination + 4] = m10 * m20 + m11 * m21 + m12 * m22;
  output[destination + 5] = m20 * m20 + m21 * m21 + m22 * m22;
}

function writeCovariance(floats, destination, scales, rotations, index, splatIndex) {
  writeCovarianceValues(floats, destination, scales, rotations, index);
  for (let offset = 0; offset < 6; offset++) {
    if (!Number.isFinite(floats[destination + offset])) {
      throw new RangeError(`Gaussian splat ${splatIndex} has a covariance that overflows 32-bit floats (its scales or rotation are non-finite or too large). Re-export the file or drop that splat.`);
    }
  }
}

// `rotations` may be null for splats that are not rotated.
export function covarianceOf(scales, rotations, index) {
  const result = new Array(6);
  writeCovarianceValues(result, 0, scales, rotations, index);
  return result;
}

export function checkCovarianceFinite(covariance, index) {
  if (!covariance.every(value => Number.isFinite(Math.fround(value)))) {
    throw new RangeError(`Gaussian splat ${index} has a covariance that overflows 32-bit floats (its scales or rotation are non-finite or too large). Re-export the file or drop that splat.`);
  }
}

const UPDATE_FIELDS = [
  { field: 'positions', stride: 3, types: [Float32Array, Float64Array], meaning: 'x, y, z per splat' },
  { field: 'colors', stride: 4, types: [Uint8Array, Uint8ClampedArray], meaning: 'red, green, blue, opacity bytes per splat' },
  { field: 'scales', stride: 3, types: [Float32Array, Float64Array], meaning: 'three axis lengths per splat' },
  { field: 'rotations', stride: 4, types: [Float32Array, Float64Array], meaning: 'quaternion w, x, y, z per splat' },
];
const UPDATE_KEYS = new Set(['count', 'start', 'length', 'bounds', ...UPDATE_FIELDS.map(description => description.field)]);

function checkWholeNumber(name, value, minimum, maximum, advice) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`update ${name} must be a whole number from ${minimum} to ${maximum}, got ${String(value)}. ${advice}`);
  }
}

function checkUpdateArray({ field, stride, types, meaning }, values, length) {
  const typeNames = types.map(type => type.name).join(' or ');
  if (!types.some(type => values instanceof type)) {
    throw new TypeError(`update needs ${field} as a ${typeNames} of ${length * stride} values (${length} splats x ${stride}: ${meaning}), got ${values === null ? 'null' : typeof values === 'object' ? values.constructor?.name ?? 'an object' : typeof values}`);
  }
  if (values.length < length * stride) {
    throw new RangeError(`update needs ${field} to hold ${length * stride} values (${length} splats x ${stride}: ${meaning}), got ${values.length}. Pass ${stride} values for every splat in the range, or lower length`);
  }
  if (field === 'positions' || field === 'scales' || field === 'rotations') {
    for (let index = 0; index < length * stride; index++) {
      if (!Number.isFinite(values[index])) throw new RangeError(`update ${field}[${index}] is ${String(values[index])}; every value must be a finite number`);
      // A squared scale past the 32-bit float range overflows the covariance; refuse it before anything is written.
      if (field === 'scales' && Math.abs(values[index]) > MAXIMUM_SCALE) throw new RangeError(`update scales[${index}] is ${values[index]}; a scale above ${MAXIMUM_SCALE} overflows 32-bit floats. Pass a smaller axis length`);
    }
  }
}

/**
 * Checks `change` against the splats it updates: `{ positions, colors, scales, rotations, count, start, length }`. The arrays hold
 * `length` splats that replace splats `start` to `start + length` (default: from 0 to the new count); `count` is the new number of
 * splats (default: unchanged, at most the capacity); `bounds` is the box that holds every centre (default: measured). Returns the change with the numbers resolved.
 */
export function resolveSplatUpdate(change, splats) {
  if (change === null || typeof change !== 'object') {
    throw new TypeError(`update needs an object such as { positions, colors, scales, rotations, count, start, length }, got ${change === null ? 'null' : typeof change}`);
  }
  const unknown = Object.keys(change).filter(key => !UPDATE_KEYS.has(key));
  if (unknown.length > 0) throw new TypeError(`update does not take ${unknown.join(', ')}. It takes ${[...UPDATE_KEYS].join(', ')}`);
  if (splats.harmonicBands) throw new Error('update does not support splats with spherical harmonic bands: their bands are fixed at create time. Create the splats without sphericalHarmonics to animate them');
  const total = change.count ?? splats.count;
  checkWholeNumber('count', total, 1, splats.capacity, 'Create the splats with a larger capacity option to hold more');
  const start = change.start ?? 0;
  checkWholeNumber('start', start, 0, splats.count, 'A range starts inside the splats or right after the last one');
  const length = change.length ?? total - start;
  checkWholeNumber('length', length, 0, total - start, 'The range must end inside the new count');
  const present = UPDATE_FIELDS.filter(description => change[description.field] !== undefined);
  for (const description of present) checkUpdateArray(description, change[description.field], length);
  if (change.rotations !== undefined && change.scales === undefined) throw new TypeError('update needs scales together with rotations: a splat shape comes from both. Pass scales too');
  if (total > splats.count) checkGrowth(change, splats.count, start, length, total);
  return { positions: change.positions ?? null, colors: change.colors ?? null, scales: change.scales ?? null, rotations: change.rotations ?? null, bounds: change.bounds ?? null, count: total, start, length };
}

function checkGrowth(change, oldCount, start, length, total) {
  if (start > oldCount || start + length < total) {
    throw new RangeError(`update grows the splats from ${oldCount} to ${total}, so its range must cover splats ${oldCount} to ${total}; got start ${start} and length ${length}`);
  }
  for (const field of ['positions', 'colors', 'scales']) {
    if (change[field] === undefined) throw new TypeError(`update grows the splats to ${total}, so it needs ${field} for the new splats. Pass positions, colors and scales`);
  }
}

// Writes the passed attributes into the CPU copy `words` (the data texture) and returns the texture rows that changed.
export function writeSplatUpdate(words, update) {
  const { positions, colors, scales, rotations, start, length } = update;
  if (length === 0) return { firstRow: 0, endRow: 0 };
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const bytes = new Uint8Array(words.buffer, words.byteOffset, words.byteLength);
  const strideWords = TEXELS_PER_SPLAT * WORDS_PER_TEXEL;
  for (let offset = 0; offset < length; offset++) {
    const splatIndex = start + offset;
    const base = splatIndex * strideWords;
    if (positions) {
      const positionOffset = offset * 3;
      floats[base] = positions[positionOffset];
      floats[base + 1] = positions[positionOffset + 1];
      floats[base + 2] = positions[positionOffset + 2];
    }
    if (colors) {
      const colorOffset = offset * 4;
      const byteBase = (base + 3) * 4;
      bytes[byteBase] = colors[colorOffset];
      bytes[byteBase + 1] = colors[colorOffset + 1];
      bytes[byteBase + 2] = colors[colorOffset + 2];
      bytes[byteBase + 3] = colors[colorOffset + 3];
    }
    if (scales) {
      writeCovariance(floats, base + 4, scales, rotations, offset, splatIndex);
    }
  }
  const firstTexel = start * TEXELS_PER_SPLAT;
  const endTexel = (start + length) * TEXELS_PER_SPLAT;
  return { firstRow: Math.floor(firstTexel / DATA_TEXTURE_WIDTH), endRow: Math.ceil(endTexel / DATA_TEXTURE_WIDTH) };
}
