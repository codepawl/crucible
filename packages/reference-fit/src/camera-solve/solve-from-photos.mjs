// The whole camera solve for three photos: features and matches once, then one geometry run per RANSAC seed, then the
// consensus of the seeds. Callers that want the seeds in workers call prepareInput, solveCameras and consensusPose
// themselves (see the guide) instead of this function.
import { consensusPose } from "./consensus.mjs";
import { assertGpuOptions, prepareInput } from "./prepare-input.mjs";
import { solveCameras } from "./solve-cameras.mjs";

export const DEFAULT_SEED_COUNT = 1;
export const MAXIMUM_SEED_COUNT = 64;

/**
 * photos, masks: three { width, height, data } with one gray byte per pixel (masks above 0 mark the object), all one size.
 * intrinsics: the row-major 3 x 3 matrix as 9 numbers in pixels of the full-size photo, or an array of three of them.
 * options.seeds: how many RANSAC seeds to run (default 1; more seeds are combined by consensusPose). options.gpu: a session from createReferenceFitGpu(gl), which
 * puts the detector and the matcher on the GPU (options.detector "cpu" keeps the detector on the CPU); options.nearest: your own matcher such as createGpuMatcher(canvas).
 * options.maximumFeatures: the most features kept per photo (default 4000; fewer is faster and less exact).
 * Returns { pose, runs, featureCounts, matchCounts }: pose is { order, rotations, translations, used, flagged } with world-to-camera
 * rotations (9 numbers, row-major) and translations in solve order, where `order` lists the photo indices.
 */
export async function solveCamerasFromPhotos(photos, masks, intrinsics, { seeds = DEFAULT_SEED_COUNT, nearest = undefined, gpu = null, detector = gpu ? "gpu" : "cpu", maximumFeatures = 4000 } = {}) {
  if (!Number.isInteger(seeds) || seeds < 1 || seeds > MAXIMUM_SEED_COUNT) {
    throw new Error(`seeds must be a whole number from 1 to ${MAXIMUM_SEED_COUNT}; got ${JSON.stringify(seeds)}.`);
  }
  assertGpuOptions({ gpu, detector, nearest });
  const input = await prepareInput(photos, masks, intrinsics, { nearest, gpu, detector, maximumFeatures });
  const runs = [];
  for (let seed = 0; seed < seeds; seed++) {
    runs.push({ seed, ...solveCameras(input, { seed }) });
  }
  const matchCounts = Object.fromEntries(Object.entries(input.matches).map(([pair, list]) => [pair, list.length]));
  return { pose: consensusPose(runs), runs, featureCounts: input.featureCounts, matchCounts };
}
