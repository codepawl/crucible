// Plain JavaScript plane sweep, the reference the WebGL2 version is checked against. Small images only.
//
// For every object pixel of a photo, the model's surface point slides along the pixel's ray within +-searchMm of the model's depth.
// At each step the other photos are warped through that point and compared with this photo by normalised cross-correlation over a
// window. The offset where the photos agree best is kept when the peak is clear. A point is visible in another photo when the model
// there is not clearly in front of it.
import { projectPoint, pixelRay } from './cameras.mjs';
import {
  boxSum, createInitialState, finishSweep, MINIMUM_REFERENCE_VARIANCE, preparePhotos, resolveSweepOptions, UNMEASURED_SCORE,
} from './depth-sweep-shared.mjs';

export const MAXIMUM_CPU_SWEEP_SIZE = 256;
// About 6 passes of window taps per pixel (three box sums, each horizontal and vertical).
const TAP_PASSES_PER_WINDOW_SIDE = 6;
// A 3 photo, 256 px sweep with the defaults is about 1.1e9 taps and takes tens of seconds; the limit allows a few times that.
export const MAXIMUM_CPU_SWEEP_TAPS = 4e9;
const UNUSABLE_PIXEL_DEPTH = 1;

function sampleBilinear(image, size, column, row) {
  const baseColumn = Math.floor(column);
  const baseRow = Math.floor(row);
  const fractionColumn = column - baseColumn;
  const fractionRow = row - baseRow;
  const tap = (x, y) => (x < 0 || y < 0 || x >= size || y >= size ? 0 : image[y * size + x]);
  const top = tap(baseColumn, baseRow) * (1 - fractionColumn) + tap(baseColumn + 1, baseRow) * fractionColumn;
  const bottom = tap(baseColumn, baseRow + 1) * (1 - fractionColumn) + tap(baseColumn + 1, baseRow + 1) * fractionColumn;
  return top * (1 - fractionRow) + bottom * fractionRow;
}

// The other photo's grayscale at the point and whether the point is visible there. Continuous pixel coordinates sample at index - 0.5.
function warpPoint(point, other, otherPhoto, resolved) {
  const { size, visibilityToleranceUnits } = resolved;
  const projected = projectPoint(other, point, size);
  if (!(projected.depth > 0)) return { warped: 0, visible: false };
  const column = projected.column - 0.5;
  const row = projected.row - 0.5;
  if (!(column > -2 && column < size + 1 && row > -2 && row < size + 1)) return { warped: 0, visible: false };
  const warped = sampleBilinear(otherPhoto.gray, size, column, row);
  const nearestColumn = Math.floor(column + 0.5);
  const nearestRow = Math.floor(row + 0.5);
  const onImage = nearestColumn >= 0 && nearestRow >= 0 && nearestColumn < size && nearestRow < size;
  const seenDepth = onImage ? otherPhoto.seenDepth[nearestRow * size + nearestColumn] : Infinity;
  const inside = column >= 0 && column < size - 1 && row >= 0 && row < size - 1;
  return { warped, visible: inside && projected.depth <= seenDepth + visibilityToleranceUnits };
}

function warpOthers(photoIndex, otherIndex, offset, photos, resolved) {
  const { size } = resolved;
  const photo = photos[photoIndex];
  const otherPhoto = photos[otherIndex];
  const warped = new Float64Array(size * size);
  const visible = new Uint8Array(size * size);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const index = row * size + column;
      const distance = photo.usable[index] ? photo.prior[index] + offset : UNUSABLE_PIXEL_DEPTH;
      const { origin, direction } = pixelRay(photo.basis, column, row, size);
      const point = [0, 1, 2].map(axis => origin[axis] + direction[axis] * distance);
      const result = warpPoint(point, otherPhoto.basis, otherPhoto, resolved);
      warped[index] = result.warped;
      visible[index] = result.visible ? 1 : 0;
    }
  }
  return { warped, visible };
}

// Per pixel normalised cross-correlation of the photo against one warped photo over the window, or NaN when it cannot be scored.
function correlationAgainst(photo, warpedPhoto, resolved) {
  const { size, window } = resolved;
  const radius = (window - 1) / 2;
  const area = window * window;
  const { warped, visible } = warpedPhoto;
  const squared = warped.map(value => value * value);
  const crossed = warped.map((value, index) => value * photo.gray[index]);
  const sums = boxSum(warped, size, radius);
  const squareSums = boxSum(squared, size, radius);
  const crossSums = boxSum(crossed, size, radius);
  const scores = new Float64Array(size * size).fill(NaN);
  for (let index = 0; index < size * size; index++) {
    const referenceMean = photo.statistics[index * 2];
    const referenceVariance = photo.statistics[index * 2 + 1];
    if (!visible[index] || !(referenceVariance > MINIMUM_REFERENCE_VARIANCE)) continue;
    const mean = sums[index] / area;
    const variance = squareSums[index] / area - mean * mean;
    const covariance = crossSums[index] / area - referenceMean * mean;
    const score = covariance / Math.sqrt(Math.max(referenceVariance * variance, 1e-8));
    if (!Number.isNaN(score)) scores[index] = score;
  }
  return scores;
}

function scoreOffset(photoIndex, offset, photos, resolved) {
  const { size } = resolved;
  const total = new Float64Array(size * size);
  const weight = new Float64Array(size * size);
  for (let otherIndex = 0; otherIndex < photos.length; otherIndex++) {
    if (otherIndex === photoIndex) continue;
    const warpedPhoto = warpOthers(photoIndex, otherIndex, offset, photos, resolved);
    const scores = correlationAgainst(photos[photoIndex], warpedPhoto, resolved);
    for (let index = 0; index < scores.length; index++) {
      if (Number.isNaN(scores[index])) continue;
      total[index] += scores[index];
      weight[index] += 1;
    }
  }
  const combined = new Float32Array(size * size);
  for (let index = 0; index < combined.length; index++) combined[index] = weight[index] > 0 ? total[index] / weight[index] : UNMEASURED_SCORE;
  return combined;
}

// Tracks the best offset per pixel with the scores either side of it, so the peak can be refined without keeping every score.
// An offset no photo measured competes as -1 (the Python reference's value) but is remembered as UNMEASURED_SCORE next to a peak.
function updateState(state, scores, previousScores, offsetIndex) {
  for (let index = 0; index < scores.length; index++) {
    const score = scores[index];
    const comparable = score === UNMEASURED_SCORE ? -1 : score;
    if (state[index * 4 + 1] === offsetIndex - 1) state[index * 4 + 3] = score;
    if (comparable > state[index * 4]) {
      state[index * 4] = comparable;
      state[index * 4 + 1] = offsetIndex;
      state[index * 4 + 2] = previousScores ? previousScores[index] : UNMEASURED_SCORE;
      state[index * 4 + 3] = UNMEASURED_SCORE;
    }
  }
}

function sweepPhoto(photoIndex, photos, resolved) {
  const { size, offsetCount, searchUnits, stepUnits } = resolved;
  const state = createInitialState(size);
  let previousScores = null;
  for (let offsetIndex = 0; offsetIndex < offsetCount; offsetIndex++) {
    const offset = -searchUnits + offsetIndex * stepUnits;
    const scores = scoreOffset(photoIndex, offset, photos, resolved);
    updateState(state, scores, previousScores, offsetIndex);
    previousScores = scores;
  }
  return state;
}

/** Window taps of the whole sweep: every ordered pair of photos, at every offset, over every pixel. */
export function estimateCpuSweepTaps({ cameras, offsetCount, size, window }) {
  const orderedPairs = cameras.length * (cameras.length - 1);
  return orderedPairs * offsetCount * size * size * window * TAP_PASSES_PER_WINDOW_SIDE;
}

function assertCpuWorkWithinBudget(resolved) {
  const taps = estimateCpuSweepTaps(resolved);
  if (taps <= MAXIMUM_CPU_SWEEP_TAPS) return;
  const { cameras, size, offsetCount, window } = resolved;
  throw new Error(
    `sweepDepthCpu would run about ${taps.toExponential(1)} window taps (${cameras.length} photos, ${size} px, ${offsetCount} offsets, window ${window}); the most is ${MAXIMUM_CPU_SWEEP_TAPS.toExponential(0)}. `
    + 'Pass fewer photos, smaller images or a smaller searchMm, or use createDepthSweepGl on a GPU.',
  );
}

/**
 * Measures how far the photos pull a model's surface, on the CPU. Use it for small images (up to 256 px square) and as the
 * reference for the WebGL2 version.
 *
 * @param {object} options
 * @param {(Float32Array|Uint8Array)[]} options.images one grayscale photo per camera, row-major, size * size (Float32 0..1 or Uint8 0..255)
 * @param {Uint8Array[]} options.masks one object mask per photo (non-zero = object)
 * @param {{eye: number[], target: number[], up?: number[], fov: number}[]} options.cameras one camera per photo
 * @param {Float32Array[]} options.priorDepths the model's depth per pixel of each photo along the camera's forward axis, NaN where the model misses
 * @param {number} options.size side of the square images in pixels
 * @param {number} options.metresPerUnit metres in one unit of the camera positions and depths (1 for metres, 0.001 for millimetres)
 * @param {number} [options.searchMm] how far either side of the model's depth to look, in millimetres (default 25, at most 100)
 * @param {number} [options.window] odd side in pixels of the matching window (default 9)
 * @param {number} [options.visibilityToleranceMm] how far behind the other photo's model depth a point may lie and still count as seen by that photo (default 15)
 * @returns {{depths: Float32Array[], summary: {keptFraction: number, medianMoveMm: number, meanMoveMm: number, within3MmOfUsable: number}}}
 *   depths holds the refined depth per photo, NaN where the photos give no clear answer
 */
export function sweepDepthCpu(options) {
  const resolved = resolveSweepOptions(options, { maximumSize: MAXIMUM_CPU_SWEEP_SIZE, label: 'sweepDepthCpu' });
  assertCpuWorkWithinBudget(resolved);
  const photos = preparePhotos(resolved);
  const states = photos.map((_, photoIndex) => sweepPhoto(photoIndex, photos, resolved));
  return finishSweep(states, photos, resolved);
}
