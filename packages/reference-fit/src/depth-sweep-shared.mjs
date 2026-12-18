// Shared by the CPU reference and the WebGL2 sweep: input checks, the per-photo preparation, the peak and confidence rule, and the summary.
// Depth is measured along each camera's forward axis in model units; `metresPerUnit` says how long a unit is.
import { assertCamera, assertImageSize, cameraBasis } from './cameras.mjs';
import { describeBuffer, isByteImage, isDepthBuffer, isGrayImage, isMaskBuffer } from './typed-arrays.mjs';

export const STEP_MM = 1;
export const MINIMUM_SCORE = 0.5;
export const MINIMUM_CURVATURE = 1e-3;
export const MINIMUM_REFERENCE_VARIANCE = 1e-4;
export const FAR_DEPTH = 1e30;
export const MAXIMUM_OFFSETS = 201;
export const MAXIMUM_WINDOW = 31;
export const DEFAULT_SEARCH_MM = 25;
export const DEFAULT_WINDOW = 9;
export const DEFAULT_VISIBILITY_TOLERANCE_MM = 15;
export const MASK_ERODE_KERNEL = 5;
// Stored in place of a score when no other photo measured an offset. It sits outside the score range [-1, 1] so a peak next to such an
// offset is not refined from a made-up number. Everywhere else it counts as -1, the score the Python reference stores for the same case.
export const UNMEASURED_SCORE = -2;

/** Checks the options of a sweep and returns them with defaults filled and the derived sizes. `photoCount` fixes the number of photos when set. */
export function resolveSweepOptions(options, { maximumSize, photoCount = null, label }) {
  if (!options || typeof options !== 'object') {
    throw new Error(`${label} takes one object { images, masks, cameras, priorDepths, size, metresPerUnit, searchMm?, window? }.`);
  }
  const { images, masks, cameras, priorDepths, size, metresPerUnit } = options;
  assertImageSize(size);
  if (size > maximumSize) {
    throw new Error(`${label} handles images up to ${maximumSize} px square; got ${size}. Shrink the photos first.`);
  }
  if (!(metresPerUnit > 0) || !Number.isFinite(metresPerUnit)) {
    throw new Error(`metresPerUnit must be a positive number saying how many metres one unit of the cameras and depths is (0.001 for millimetres); got ${metresPerUnit}.`);
  }
  const count = Array.isArray(cameras) ? cameras.length : 0;
  const countFits = photoCount === null ? count >= 2 : count === photoCount;
  if (!countFits) {
    const wanted = photoCount === null ? 'at least 2' : `exactly ${photoCount}`;
    throw new Error(`${label} needs ${wanted} photos with one camera each; got ${count} cameras.`);
  }
  for (let index = 0; index < count; index++) assertCamera(cameras[index], `cameras[${index}]`);
  assertPerPhoto(images, count, size * size, 'images', 'grayscale image (Float32Array 0 to 1, or Uint8Array 0 to 255)', isGrayImage);
  assertPerPhoto(masks, count, size * size, 'masks', 'mask (Uint8Array, 1 = object)', isMaskBuffer);
  assertPerPhoto(priorDepths, count, size * size, 'priorDepths', 'depth map (Float32Array, NaN where the model misses)', isDepthBuffer);
  const searchMm = options.searchMm ?? DEFAULT_SEARCH_MM;
  const window = options.window ?? DEFAULT_WINDOW;
  const visibilityToleranceMm = options.visibilityToleranceMm ?? DEFAULT_VISIBILITY_TOLERANCE_MM;
  if (!(searchMm >= STEP_MM) || !Number.isFinite(searchMm)) throw new Error(`searchMm must be at least ${STEP_MM} (millimetres either side of the model surface); got ${searchMm}.`);
  const offsetCount = searchOffsetCount(searchMm);
  if (offsetCount > MAXIMUM_OFFSETS) throw new Error(`searchMm ${searchMm} needs ${offsetCount} offsets; the most is ${MAXIMUM_OFFSETS}, so pass searchMm up to ${(MAXIMUM_OFFSETS - 1) / 2}.`);
  if (!Number.isInteger(window) || window < 3 || window > MAXIMUM_WINDOW || window % 2 === 0) {
    throw new Error(`window must be an odd integer from 3 to ${MAXIMUM_WINDOW} (the side of the matching window in pixels); got ${window}.`);
  }
  if (window > size) {
    throw new Error(`window ${window} is larger than the ${size} px image, so the window border would reflect past the image; pass window ${largestWindowFor(size)} or less, or larger photos.`);
  }
  if (!(visibilityToleranceMm >= 0) || !Number.isFinite(visibilityToleranceMm)) throw new Error(`visibilityToleranceMm must be 0 or more; got ${visibilityToleranceMm}.`);
  const metresPerMillimetre = 0.001;
  const unitsPerMillimetre = metresPerMillimetre / metresPerUnit;
  return {
    images, masks, cameras, priorDepths, size, metresPerUnit, searchMm, window, offsetCount,
    stepUnits: STEP_MM * unitsPerMillimetre,
    searchUnits: searchMm * unitsPerMillimetre,
    visibilityToleranceUnits: visibilityToleranceMm * unitsPerMillimetre,
  };
}

function largestWindowFor(size) {
  const odd = size % 2 === 0 ? size - 1 : size;
  return Math.max(odd, 1);
}

/**
 * The offsets of the Python reference's `np.arange(-S, S + step / 2, step)`: when searchMm is not a whole multiple of the step the
 * last offset lands up to half a step past +searchMm.
 */
export function searchOffsetCount(searchMm) {
  return Math.ceil((2 * searchMm + STEP_MM / 2) / STEP_MM - 1e-9);
}

// Checked by index, not forEach, so an empty slot of a sparse array is rejected instead of skipped.
function assertPerPhoto(list, count, length, name, description, hasType) {
  if (!Array.isArray(list) || list.length !== count) {
    throw new Error(`${name} must be an array of ${count} items, one per camera; got ${Array.isArray(list) ? list.length : typeof list}.`);
  }
  for (let index = 0; index < count; index++) {
    const item = list[index];
    if (!hasType(item) || item.length !== length) {
      const got = hasType(item) ? `${item.length} values` : describeBuffer(item);
      throw new Error(`${name}[${index}] must be a ${description} of ${length} values (size * size); got ${got}.`);
    }
  }
}

function grayscaleToUnit(image) {
  const converted = new Float32Array(image.length);
  const scale = isByteImage(image) ? 1 / 255 : 1;
  for (let index = 0; index < image.length; index++) converted[index] = image[index] * scale;
  return converted;
}

function reflect(index, size) {
  if (index < 0) return -index - 1;
  if (index >= size) return 2 * size - 1 - index;
  return index;
}

/** Sum over a (2 * radius + 1) square window with the border reflected by mirroring the edge pixel (the border mode called reflect). */
export function boxSum(image, size, radius) {
  const horizontal = new Float64Array(size * size);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      let sum = 0;
      for (let offset = -radius; offset <= radius; offset++) sum += image[row * size + reflect(column + offset, size)];
      horizontal[row * size + column] = sum;
    }
  }
  const output = new Float64Array(size * size);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      let sum = 0;
      for (let offset = -radius; offset <= radius; offset++) sum += horizontal[reflect(row + offset, size) * size + column];
      output[row * size + column] = sum;
    }
  }
  return output;
}

// Mask pixels the model misses start from the depth of a nearby covered pixel. A breadth-first spread from every
// covered pixel over the 8 neighbours visits each pixel once, so the cost stays linear in the image even when the
// model covers almost nothing; it stands in for the exact nearest pixel, which only seeds the sweep's search.
// `work` counts the pixels queued and the in-image neighbours looked at, so a test can pin the linear bound.
export function fillFromNearest(prior, mask, size) {
  const filled = Float32Array.from(prior);
  const work = { queuedPixels: 0, neighbourChecks: 0 };
  const pixelCount = size * size;
  const queue = new Int32Array(pixelCount);
  const reached = new Uint8Array(pixelCount);
  let tail = 0;
  for (let index = 0; index < pixelCount; index++) {
    if (!Number.isFinite(prior[index])) continue;
    reached[index] = 1;
    queue[tail++] = index;
  }
  for (let head = 0; head < tail; head++) {
    const index = queue[head];
    const row = Math.floor(index / size);
    const column = index - row * size;
    for (let deltaRow = -1; deltaRow <= 1; deltaRow++) {
      for (let deltaColumn = -1; deltaColumn <= 1; deltaColumn++) {
        const y = row + deltaRow;
        const x = column + deltaColumn;
        if (y < 0 || y >= size || x < 0 || x >= size) continue;
        work.neighbourChecks++;
        const neighbour = y * size + x;
        if (reached[neighbour]) continue;
        reached[neighbour] = 1;
        filled[neighbour] = filled[index];
        queue[tail++] = neighbour;
      }
    }
  }
  work.queuedPixels = tail;
  for (let index = 0; index < pixelCount; index++) {
    if (!mask[index] && !Number.isFinite(prior[index])) filled[index] = prior[index];
  }
  return { filled, work };
}

/** Local mean and variance of the reference photo over the matching window, two numbers per pixel. */
function localStatistics(gray, size, window) {
  const radius = (window - 1) / 2;
  const area = window * window;
  const squared = new Float32Array(gray.length);
  for (let index = 0; index < gray.length; index++) squared[index] = gray[index] * gray[index];
  const sums = boxSum(gray, size, radius);
  const squareSums = boxSum(squared, size, radius);
  const statistics = new Float32Array(size * size * 2);
  for (let index = 0; index < gray.length; index++) {
    const mean = sums[index] / area;
    statistics[index * 2] = mean;
    statistics[index * 2 + 1] = squareSums[index] / area - mean * mean;
  }
  return statistics;
}

/**
 * Per photo: grayscale in 0..1, the filled prior depth, which pixels are usable, the depth other photos see (FAR where unknown),
 * and the local statistics of the photo.
 */
export function preparePhotos(resolved) {
  const { images, masks, priorDepths, cameras, size, window } = resolved;
  return images.map((image, photo) => {
    const gray = grayscaleToUnit(image);
    const mask = Uint8Array.from(masks[photo], value => (value ? 1 : 0));
    const { filled: prior } = fillFromNearest(priorDepths[photo], mask, size);
    const usable = new Uint8Array(size * size);
    const seenDepth = new Float32Array(size * size);
    for (let index = 0; index < usable.length; index++) {
      usable[index] = mask[index] && Number.isFinite(prior[index]) && prior[index] > 0 ? 1 : 0;
      seenDepth[index] = Number.isFinite(priorDepths[photo][index]) ? priorDepths[photo][index] : FAR_DEPTH;
    }
    return { gray, mask, prior, usable, seenDepth, statistics: localStatistics(gray, size, window), basis: cameraBasis(cameras[photo]) };
  });
}

function erode(mask, size, kernel) {
  const radius = (kernel - 1) / 2;
  const output = new Uint8Array(size * size);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      output[row * size + column] = windowIsFull(mask, size, row, column, radius) ? 1 : 0;
    }
  }
  return output;
}

function windowIsFull(mask, size, row, column, radius) {
  for (let deltaRow = -radius; deltaRow <= radius; deltaRow++) {
    for (let deltaColumn = -radius; deltaColumn <= radius; deltaColumn++) {
      const y = row + deltaRow;
      const x = column + deltaColumn;
      const inside = y >= 0 && y < size && x >= 0 && x < size;
      if (inside && !mask[y * size + x]) return false;
    }
  }
  return true;
}

/** A fresh best-score state for one photo: four numbers per pixel (best score, best offset index, score below it, score above it). */
export function createInitialState(size) {
  const state = new Float32Array(size * size * 4);
  for (let index = 0; index < size * size; index++) state.set([-1e9, -5, UNMEASURED_SCORE, UNMEASURED_SCORE], index * 4);
  return state;
}

/**
 * Turns the best-score state of one photo into refined depths. A pixel is confident when it is usable, its best offset is not at either end
 * of the search, its score is above 0.5, its score curve bends down by more than 1e-3 and it sits at least 2 pixels inside the mask.
 * The peak is refined by a parabola through the best score and its two neighbours. When either neighbour offset was measured by no photo
 * (UNMEASURED_SCORE) the parabola is skipped and the best sample is returned unrefined; the confidence rule reads such a neighbour as -1.
 */
export function finishPhoto(state, photo, resolved) {
  const { size, offsetCount, searchUnits, stepUnits } = resolved;
  const depth = new Float32Array(size * size).fill(NaN);
  const movesUnits = [];
  const inside = erode(photo.mask, size, MASK_ERODE_KERNEL);
  for (let index = 0; index < size * size; index++) {
    const bestScore = state[index * 4];
    const bestIndex = state[index * 4 + 1];
    const rawBelow = state[index * 4 + 2];
    const rawAbove = state[index * 4 + 3];
    const below = rawBelow === UNMEASURED_SCORE ? -1 : rawBelow;
    const above = rawAbove === UNMEASURED_SCORE ? -1 : rawAbove;
    const curvature = below - 2 * bestScore + above;
    const interior = bestIndex > 0 && bestIndex < offsetCount - 1;
    const confident = photo.usable[index] && interior && bestScore > MINIMUM_SCORE && curvature < -MINIMUM_CURVATURE && inside[index];
    if (!confident) continue;
    const neighboursMeasured = rawBelow !== UNMEASURED_SCORE && rawAbove !== UNMEASURED_SCORE;
    const subStep = neighboursMeasured && curvature < -1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (below - above)) / curvature)) : 0;
    const move = -searchUnits + bestIndex * stepUnits + subStep * stepUnits;
    depth[index] = photo.prior[index] + move;
    movesUnits.push(Math.abs(move));
  }
  return { depth, movesUnits };
}

function median(sorted) {
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function roundTo(value, digits) {
  return Number(value.toFixed(digits));
}

/**
 * How far the photos pull the model's surface, over every photo's usable pixels:
 * keptFraction (confident pixels / usable pixels), medianMoveMm and meanMoveMm over the confident pixels,
 * within3MmOfUsable (confident pixels that moved at most 3 mm / usable pixels). A small pull with a large keptFraction means the surface agrees with the photos.
 */
export function depthCheckSummary(movesMm, usableCount) {
  const moves = Float64Array.from(movesMm).sort();
  const usable = Math.max(usableCount, 1);
  const total = moves.reduce((sum, value) => sum + value, 0);
  const within3 = moves.filter(value => value <= 3).length;
  return {
    keptFraction: roundTo(moves.length / usable, 3),
    medianMoveMm: moves.length ? roundTo(median(moves), 2) : 0,
    meanMoveMm: moves.length ? roundTo(total / moves.length, 2) : 0,
    within3MmOfUsable: roundTo(within3 / usable, 3),
  };
}

/** Finishes every photo from its state and builds the summary. */
export function finishSweep(states, photos, resolved) {
  const depths = [];
  const movesMm = [];
  let usableCount = 0;
  const millimetresPerUnit = resolved.metresPerUnit * 1000;
  states.forEach((state, index) => {
    const { depth, movesUnits } = finishPhoto(state, photos[index], resolved);
    depths.push(depth);
    for (const move of movesUnits) movesMm.push(move * millimetresPerUnit);
    usableCount += photos[index].usable.reduce((sum, value) => sum + value, 0);
  });
  return { depths, summary: depthCheckSummary(movesMm, usableCount) };
}
