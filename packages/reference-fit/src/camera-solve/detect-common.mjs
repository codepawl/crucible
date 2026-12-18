// The CPU side that the WebGL2 detector (gpu-detect.mjs) and the WebGPU detector (webgpu/detect.mjs) share: the octave sizes and
// blur kernels, the border test and ranking of refined keypoints, the orientation peaks, the descriptor finishing and the result.
// All of it is the serial, cheap part of dog-features.mjs, written from the same papers (Lowe 2004, IPOL "Anatomy of SIFT" 2014).
import {
  CELLS, DESCRIPTOR_LENGTH, DESCRIPTOR_WINDOW, finishDescriptor, gaussianHalfKernel, MINIMUM_OCTAVE_SIZE, ORIENTATION_BINS,
  ORIENTATION_CELLS, orientationPeakAngles, SCALES_PER_OCTAVE,
} from "./dog-features.mjs";

export const LEVEL_COUNT = SCALES_PER_OCTAVE + 3;
export const KEYPOINTS_PER_BATCH = 4096;
export const REACH_RATIO = Math.SQRT2 * DESCRIPTOR_WINDOW * ((CELLS + 1) / CELLS);

// Octave sizes as the CPU detector walks them: until a side drops below MINIMUM_OCTAVE_SIZE.
export function octaveSizes(firstWidth, firstHeight, firstDelta) {
  const sizes = [];
  let width = firstWidth;
  let height = firstHeight;
  let delta = firstDelta;
  while (Math.min(width, height) >= MINIMUM_OCTAVE_SIZE) {
    sizes.push({ width, height, delta });
    width >>= 1;
    height >>= 1;
    delta *= 2;
  }
  return sizes;
}

// The blur of each level from the one before (Lowe), as half kernels.
export function levelKernels(sigmaZero) {
  const kernels = [];
  for (let level = 1; level < LEVEL_COUNT; level++) {
    const total = sigmaZero * Math.pow(2, level / SCALES_PER_OCTAVE);
    const reference = sigmaZero * Math.pow(2, (level - 1) / SCALES_PER_OCTAVE);
    kernels.push(gaussianHalfKernel(Math.sqrt(total * total - reference * reference)));
  }
  return kernels;
}

export function assertKernelFits(kernel, baseSigma, maximumTaps, who) {
  if (kernel.length - 1 > maximumTaps) {
    throw new Error(`baseSigma ${baseSigma} needs a blur of ${kernel.length - 1} taps and the ${who} detector supports ${maximumTaps}; pass a baseSigma of at most 4, or detect on the CPU.`);
  }
}

/**
 * The border test and the ranking: strongest response first, scan order among equals, as the CPU's selectKeypoints. Each entry of
 * refinedOctaves is { pixels, base, count } with four numbers per candidate from `base` on: x, y, refined level (below 0 when the
 * candidate failed) and value.
 */
export function rankKeepers(refinedOctaves, allOctaves, baseSigma) {
  const keepers = [];
  refinedOctaves.forEach(({ pixels, base, count }, octaveIndex) => {
    const { width, height, delta } = allOctaves[octaveIndex];
    for (let candidate = 0; candidate < count; candidate++) {
      const at = base + candidate * 4;
      const refinedLevel = pixels[at + 2];
      if (refinedLevel < 0) {
        continue;
      }
      const sigma = baseSigma * Math.pow(2, refinedLevel / SCALES_PER_OCTAVE);
      const reach = REACH_RATIO * sigma;
      const x = pixels[at];
      const y = pixels[at + 1];
      if (x - reach < 1 || y - reach < 1 || x + reach > width - 2 || y + reach > height - 2) {
        continue;
      }
      keepers.push({ order: keepers.length, octaveIndex, delta, x, y, sigma, imageLevel: Math.min(SCALES_PER_OCTAVE, Math.max(1, Math.round(refinedLevel))), response: Math.abs(pixels[at + 3]) });
    }
  });
  return keepers.sort((first, second) => second.response - first.response || first.order - second.order);
}

/** Entries sorted by octave and then by their rank, so one draw or dispatch covers all rows of an octave. */
export function groupByOctave(entries, octaveOf) {
  return entries.map((entry, rank) => ({ entry, rank })).sort((first, second) => octaveOf(first.entry) - octaveOf(second.entry) || first.rank - second.rank);
}

/** The orientation peaks of a batch from its raw histograms (36 numbers per row of `grouped`), one record per orientation in rank order. */
export function orientationsFromHistograms(grouped, histograms, batchLength) {
  const smoothing = new Float64Array(ORIENTATION_BINS);
  const histogram = new Float64Array(ORIENTATION_BINS);
  const angles = new Float64Array(4);
  const perRank = new Array(batchLength);
  grouped.forEach(({ entry: keeper, rank }, row) => {
    histogram.set(histograms.subarray(row * ORIENTATION_BINS, (row + 1) * ORIENTATION_BINS));
    const count = orientationPeakAngles(histogram, smoothing, angles);
    perRank[rank] = Array.from(angles.subarray(0, count), (angle) => ({ keeper, angle }));
  });
  return perRank.flat();
}

/** Clips, normalises and quantises the raw histogram of every row; readHistogram(row, histogram) fills one raw 4 x 4 x 8 histogram. */
export function finishDescriptorRows(grouped, rootSift, readHistogram) {
  const histogram = new Float64Array(DESCRIPTOR_LENGTH);
  grouped.forEach(({ entry }, row) => {
    readHistogram(row, histogram);
    entry.descriptor = new Uint8Array(DESCRIPTOR_LENGTH);
    finishDescriptor(histogram, rootSift, entry.descriptor, 0);
  });
}

/**
 * How many ranked keypoints one batch describes. A detector describes batches from the strongest down until maximumFeatures
 * orientations exist (a keypoint can have up to four, or none): the first maximumFeatures in rank order are the CPU's selection.
 */
export function keypointBatchSize(maximumFeatures) {
  return Math.min(KEYPOINTS_PER_BATCH, maximumFeatures);
}

export function assembleResult(results) {
  const keypoints = new Array(results.length);
  const descriptors = new Uint8Array(results.length * DESCRIPTOR_LENGTH);
  results.forEach(({ keeper, angle, descriptor }, rank) => {
    keypoints[rank] = {
      x: Math.fround(keeper.x * keeper.delta),
      y: Math.fround(keeper.y * keeper.delta),
      size: Math.fround(2 * keeper.sigma * keeper.delta),
      angle: Math.fround((angle * 180) / Math.PI),
      response: Math.fround(keeper.response),
    };
    descriptors.set(descriptor, rank * DESCRIPTOR_LENGTH);
  });
  return { keypoints, descriptors };
}

export { CELLS, DESCRIPTOR_LENGTH, ORIENTATION_BINS, ORIENTATION_CELLS };
