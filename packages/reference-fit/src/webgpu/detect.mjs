// The difference-of-Gaussians detector of dog-features.mjs with its heavy stages in WebGPU compute shaders (detect-shaders.mjs),
// written from the same papers (Lowe 2004, IPOL "Anatomy of SIFT" 2014, RootSIFT). It follows the CPU detector's options and result
// shape, so prepareInput can switch between them. float32 on the GPU will not match the CPU's float64 bit for bit: keypoints and
// descriptors agree to a fraction of a pixel and of a scale step (scripts/check-reference-fit-gpu.mjs measures it).
//
// Stages, each a pass of the CPU detector (the same ones the WebGL2 detector runs on the GPU):
//   scale space   per octave: source, separable tiled blurs, difference of Gaussians        (storage buffers, GPU only)
//   flags         3 x 3 x 3 extremum above the pre-threshold, one bit per pixel and level   (one read-back of the bits)
//   refine        quadratic fit, contrast and edge tests, one thread per candidate          (one read-back of 16 bytes per candidate)
//   orientation   raw 36-bin histogram per keypoint, one workgroup each                     (one read-back of 144 bytes per keypoint)
//   descriptor    raw 4 x 4 x 8 histogram per keypoint orientation, one workgroup each      (one read-back of 512 bytes per descriptor)
// The CPU keeps the cheap serial parts (detect-common.mjs): the border test, ranking by response, histogram smoothing and peaks,
// descriptor clipping, RootSIFT and quantising.
import {
  assembleResult, assertKernelFits, finishDescriptorRows, groupByOctave, keypointBatchSize, LEVEL_COUNT, levelKernels, octaveSizes,
  orientationsFromHistograms, rankKeepers,
} from "../camera-solve/detect-common.mjs";
import { DESCRIPTOR_LENGTH, gaussianHalfKernel, ORIENTATION_BINS, resolveDetectorOptions, SCALES_PER_OCTAVE, SIGMA_INPUT } from "../camera-solve/dog-features.mjs";
import {
  BLUR_SHADER, DESCRIPTOR_SHADER, DIFFERENCE_SHADER, FLAG_WORD_BITS, FLAGS_SHADER, HORIZONTAL_TILE, MAXIMUM_KERNEL_TAPS,
  ORIENTATION_SHADER, REFINE_SHADER, REFINE_THREADS, SOURCE_SHADER, SOURCE_TILE, SUBSAMPLE_SHADER, VERTICAL_TILE_COLUMNS, VERTICAL_TILE_ROWS,
} from "./detect-shaders.mjs";

const CACHED_PHOTOS = 6;
const WEIGHT_STRIDE = MAXIMUM_KERNEL_TAPS + 1;
const FLOAT_BYTES = 4;
const DIFFERENCE_COUNT = LEVEL_COUNT - 1;

/** Compiles the detector's pipelines; returns a promise of the object that createWebGpuDetector takes. */
export async function compileDetectorPipelines(kit) {
  const [source, horizontal, vertical, subsample, difference, flags, refine, orientation, descriptor] = await Promise.all([
    kit.pipeline("photo source", SOURCE_SHADER, "main", ["read", "write"]),
    kit.pipeline("horizontal blur", BLUR_SHADER, "horizontal", ["read", "write", "read"]),
    kit.pipeline("vertical blur", BLUR_SHADER, "vertical", ["read", "write", "read"]),
    kit.pipeline("octave subsampling", SUBSAMPLE_SHADER, "main", ["read", "write"]),
    kit.pipeline("difference of Gaussians", DIFFERENCE_SHADER, "main", ["read", "write"]),
    kit.pipeline("extremum flags", FLAGS_SHADER, "main", ["read", "write"]),
    kit.pipeline("extremum refinement", REFINE_SHADER, "main", ["read", "read", "write"]),
    kit.pipeline("orientation histogram", ORIENTATION_SHADER, "main", ["read", "read", "write"]),
    kit.pipeline("descriptor histogram", DESCRIPTOR_SHADER, "main", ["read", "read", "write"]),
  ]);
  return { source, horizontal, vertical, subsample, difference, flags, refine, orientation, descriptor };
}

const groupsOf = (count, tile) => Math.ceil(count / tile);

// The weights of every blur kernel in one buffer, WEIGHT_STRIDE floats each: the first-level kernel, then one per level.
function packKernels(kernels) {
  const weights = new Float32Array(kernels.length * WEIGHT_STRIDE);
  kernels.forEach((kernel, index) => weights.set(kernel, index * WEIGHT_STRIDE));
  return weights;
}

// The candidates of one octave in the CPU's scan order (level, then row, then column) from the bits of its flag words.
function scanFlags(words, octave) {
  const found = [];
  for (let level = 0; level < SCALES_PER_OCTAVE; level++) {
    for (let y = 0; y < octave.height; y++) {
      const rowStart = octave.flagOffset + (level * octave.height + y) * octave.wordsPerRow;
      for (let word = 0; word < octave.wordsPerRow; word++) {
        const bits = words[rowStart + word];
        for (let bit = 0; bits !== 0 && bit < FLAG_WORD_BITS; bit++) {
          if (bits & (1 << bit)) {
            found.push(word * FLAG_WORD_BITS + bit, y, level + 1);
          }
        }
      }
    }
  }
  return found;
}

/**
 * The detector on a compute kit: detect(gray, options, timings) returns what detectDog returns, { keypoints, descriptors }. options
 * are detectDog's. timings, when given, is filled with the milliseconds of each stage (the GPU stages include the read-back).
 */
export function createWebGpuDetector(kit, pipelines) {
  const photos = new Map();

  function photoBuffer(gray) {
    const cached = photos.get(gray.data);
    if (cached) {
      return cached;
    }
    if (photos.size >= CACHED_PHOTOS) {
      const [oldest, evicted] = photos.entries().next().value;
      evicted.destroy();
      photos.delete(oldest);
    }
    const buffer = kit.uploadStorage(gray.data, "photo bytes");
    photos.set(gray.data, buffer);
    return buffer;
  }

  async function run(gray, resolved, timings) {
    const { maximumFeatures, contrastThreshold, edgeThreshold, rootSift, baseSigma, doubled } = resolved;
    const firstDelta = doubled ? 0.5 : 1;
    const firstWidth = doubled ? gray.width * 2 : gray.width;
    const firstHeight = doubled ? gray.height * 2 : gray.height;
    const kernels = [gaussianHalfKernel(Math.sqrt(baseSigma * baseSigma - (SIGMA_INPUT / firstDelta) ** 2)), ...levelKernels(baseSigma)];
    kernels.forEach((kernel) => assertKernelFits(kernel, baseSigma, MAXIMUM_KERNEL_TAPS, "WebGPU"));
    kit.assertBindingFits(LEVEL_COUNT * firstWidth * firstHeight * FLOAT_BYTES, `The first octave of a ${gray.width} x ${gray.height} photo`);

    const owned = [];
    const track = (buffer) => {
      owned.push(buffer);
      return buffer;
    };
    const weightsBuffer = track(kit.uploadStorage(packKernels(kernels), "blur weights"));
    const sizes = octaveSizes(firstWidth, firstHeight, firstDelta);
    let flagWords = 0;
    const octaves = sizes.map((size) => {
      const wordsPerRow = Math.ceil(size.width / FLAG_WORD_BITS);
      const octave = { ...size, wordsPerRow, flagOffset: flagWords };
      flagWords += SCALES_PER_OCTAVE * size.height * wordsPerRow;
      return octave;
    });
    const flagsBuffer = track(kit.createStorage(flagWords * FLOAT_BYTES, "extremum flags"));

    function recordBlur(batch, octave, bind, sourceOffset, destinationOffset, weightsSlot) {
      const radius = kernels[weightsSlot].length - 1;
      const write = (offsetOfSource, offsetOfDestination) => batch.parameters()
        .u32(octave.width).u32(octave.height).u32(radius).u32(offsetOfSource).u32(offsetOfDestination).u32(weightsSlot * WEIGHT_STRIDE);
      batch.run(bind.horizontal, write(sourceOffset, 0), groupsOf(octave.width, HORIZONTAL_TILE), octave.height);
      batch.run(bind.vertical, write(0, destinationOffset), groupsOf(octave.width, VERTICAL_TILE_COLUMNS), groupsOf(octave.height, VERTICAL_TILE_ROWS));
    }

    function recordFirstLevel(batch, octave, previous) {
      const plane = octave.width * octave.height;
      if (previous) {
        const parameters = batch.parameters().u32(octave.width).u32(octave.height).u32(previous.width).u32(SCALES_PER_OCTAVE * previous.width * previous.height);
        batch.run(batch.bind(pipelines.subsample, [previous.levels, octave.levels]), parameters, groupsOf(octave.width, SOURCE_TILE), groupsOf(octave.height, SOURCE_TILE));
        return;
      }
      const staged = track(kit.createStorage(plane * FLOAT_BYTES, "staged photo"));
      const parameters = batch.parameters().u32(octave.width).u32(octave.height).u32(gray.width).u32(gray.height).u32(doubled ? 1 : 0);
      batch.run(batch.bind(pipelines.source, [photoBuffer(gray), staged]), parameters, groupsOf(octave.width, SOURCE_TILE), groupsOf(octave.height, SOURCE_TILE));
      const bind = {
        horizontal: batch.bind(pipelines.horizontal, [staged, octave.temporary, weightsBuffer]),
        vertical: batch.bind(pipelines.vertical, [octave.temporary, octave.levels, weightsBuffer]),
      };
      recordBlur(batch, octave, bind, 0, 0, 0);
    }

    function recordOctave(batch, octave, previous) {
      const plane = octave.width * octave.height;
      octave.levels = track(kit.createStorage(LEVEL_COUNT * plane * FLOAT_BYTES, "Gaussian levels"));
      octave.temporary = track(kit.createStorage(plane * FLOAT_BYTES, "blur scratch"));
      octave.differences = track(kit.createStorage(DIFFERENCE_COUNT * plane * FLOAT_BYTES, "differences"));
      recordFirstLevel(batch, octave, previous);
      const bind = {
        horizontal: batch.bind(pipelines.horizontal, [octave.levels, octave.temporary, weightsBuffer]),
        vertical: batch.bind(pipelines.vertical, [octave.temporary, octave.levels, weightsBuffer]),
      };
      for (let level = 1; level < LEVEL_COUNT; level++) {
        recordBlur(batch, octave, bind, (level - 1) * plane, level * plane, level);
      }
      const differenceParameters = batch.parameters().u32(octave.width).u32(octave.height);
      batch.run(batch.bind(pipelines.difference, [octave.levels, octave.differences]), differenceParameters, groupsOf(octave.width, SOURCE_TILE), groupsOf(octave.height, SOURCE_TILE));
      const flagParameters = batch.parameters().u32(octave.width).u32(octave.height).u32(octave.wordsPerRow).u32(octave.flagOffset).f32(0.8 * contrastThreshold / SCALES_PER_OCTAVE);
      batch.run(batch.bind(pipelines.flags, [octave.differences, flagsBuffer]), flagParameters, groupsOf(octave.width, SOURCE_TILE), groupsOf(octave.height, SOURCE_TILE));
    }

    // Stage 4. One thread per candidate; the candidates of all octaves share one buffer, each octave dispatched with its own differences.
    async function refineCandidates() {
      const total = octaves.reduce((sum, octave) => sum + octave.candidates.length / 3, 0);
      if (total === 0) {
        return [];
      }
      const candidateData = new Uint32Array(total * 4);
      let start = 0;
      octaves.forEach((octave) => {
        octave.candidateStart = start;
        octave.candidateCount = octave.candidates.length / 3;
        for (let candidate = 0; candidate < octave.candidateCount; candidate++) {
          candidateData.set(octave.candidates.slice(candidate * 3, candidate * 3 + 3), (start + candidate) * 4);
        }
        start += octave.candidateCount;
      });
      const candidateBuffer = track(kit.uploadStorage(candidateData, "candidates"));
      const refinedBuffer = track(kit.createStorage(total * 4 * FLOAT_BYTES, "refined candidates"));
      const recorded = kit.record("the detector's refinement", (batch) => {
        octaves.forEach((octave) => {
          const parameters = batch.parameters().u32(octave.width).u32(octave.height).u32(octave.candidateStart).u32(octave.candidateCount)
            .f32(contrastThreshold / SCALES_PER_OCTAVE).f32(((edgeThreshold + 1) * (edgeThreshold + 1)) / edgeThreshold);
          batch.run(batch.bind(pipelines.refine, [octave.differences, candidateBuffer, refinedBuffer]), parameters, groupsOf(octave.candidateCount, REFINE_THREADS));
        });
        return batch.copyOut(refinedBuffer, total * 4 * FLOAT_BYTES);
      });
      const pixels = await kit.readBack(recorded, recorded.result, Float32Array);
      return octaves.map((octave) => ({ pixels, base: octave.candidateStart * 4, count: octave.candidateCount }));
    }

    // Runs a per-keypoint histogram pass over rows grouped by octave, one dispatch per run of rows of one octave. Returns the staging
    // buffer of the output (valuesPerRow floats per row).
    function recordGrouped(batch, pipeline, rows, entriesBuffer, outputBuffer, valuesPerRow) {
      let start = 0;
      while (start < rows.length) {
        let end = start;
        while (end < rows.length && rows[end] === rows[start]) {
          end++;
        }
        const { levels, width, height } = octaves[rows[start]];
        const parameters = batch.parameters().u32(width).u32(height).u32(start);
        batch.run(batch.bind(pipeline, [levels, entriesBuffer, outputBuffer]), parameters, end - start);
        start = end;
      }
      return batch.copyOut(outputBuffer, rows.length * valuesPerRow * FLOAT_BYTES);
    }

    async function describeBatch(batchOfKeepers) {
      const grouped = groupByOctave(batchOfKeepers, (keeper) => keeper.octaveIndex);
      const entries = new Float32Array(grouped.length * 4);
      grouped.forEach(({ entry: keeper }, row) => entries.set([keeper.x, keeper.y, keeper.sigma, keeper.imageLevel], row * 4));
      const entriesBuffer = track(kit.uploadStorage(entries, "orientation entries"));
      const histogramBuffer = track(kit.createStorage(grouped.length * ORIENTATION_BINS * FLOAT_BYTES, "orientation histograms"));
      const rows = grouped.map(({ entry: keeper }) => keeper.octaveIndex);
      const recorded = kit.record("the detector's orientations", (batch) => recordGrouped(batch, pipelines.orientation, rows, entriesBuffer, histogramBuffer, ORIENTATION_BINS));
      const histograms = await kit.readBack(recorded, recorded.result, Float32Array);
      return orientationsFromHistograms(grouped, histograms, batchOfKeepers.length);
    }

    async function fillDescriptors(orientations) {
      if (orientations.length === 0) {
        return;
      }
      const grouped = groupByOctave(orientations, (orientation) => orientation.keeper.octaveIndex);
      const entries = new Float32Array(grouped.length * 8);
      grouped.forEach(({ entry }, row) => {
        entries.set([entry.keeper.x, entry.keeper.y, entry.keeper.sigma, entry.keeper.imageLevel, entry.angle, 0, 0, 0], row * 8);
      });
      const entriesBuffer = track(kit.uploadStorage(entries, "descriptor entries"));
      const histogramBuffer = track(kit.createStorage(grouped.length * DESCRIPTOR_LENGTH * FLOAT_BYTES, "descriptor histograms"));
      const rows = grouped.map(({ entry }) => entry.keeper.octaveIndex);
      const recorded = kit.record("the detector's descriptors", (batch) => recordGrouped(batch, pipelines.descriptor, rows, entriesBuffer, histogramBuffer, DESCRIPTOR_LENGTH));
      const histograms = await kit.readBack(recorded, recorded.result, Float32Array);
      finishDescriptorRows(grouped, rootSift, (row, histogram) => {
        for (let bin = 0; bin < DESCRIPTOR_LENGTH; bin++) {
          histogram[bin] = histograms[row * DESCRIPTOR_LENGTH + bin];
        }
      });
    }

    async function describeInRankOrder(ranked) {
      const results = [];
      const batchSize = keypointBatchSize(maximumFeatures);
      for (let start = 0; start < ranked.length && results.length < maximumFeatures; start += batchSize) {
        const orientations = await describeBatch(ranked.slice(start, start + batchSize));
        await fillDescriptors(orientations);
        results.push(...orientations);
      }
      return results.slice(0, maximumFeatures);
    }

    try {
      const photoStart = performance.now();
      const recorded = kit.record("the detector's scale space", (batch) => {
        octaves.forEach((octave, index) => recordOctave(batch, octave, octaves[index - 1]));
        return batch.copyOut(flagsBuffer, flagWords * FLOAT_BYTES);
      });
      const words = await kit.readBack(recorded, recorded.result, Uint32Array);
      octaves.forEach((octave) => {
        octave.candidates = scanFlags(words, octave);
      });
      timings.scaleSpaceAndFlags = performance.now() - photoStart;
      let started = performance.now();
      const refined = await refineCandidates();
      timings.refine = performance.now() - started;
      started = performance.now();
      const results = await describeInRankOrder(rankKeepers(refined, octaves, baseSigma));
      timings.orientationAndDescriptor = performance.now() - started;
      return assembleResult(results);
    } finally {
      owned.forEach((buffer) => buffer.destroy());
    }
  }

  async function detect(gray, options = {}, timings = {}) {
    const resolved = resolveDetectorOptions(gray, options);
    kit.assertUsable();
    const started = performance.now();
    try {
      return await run(gray, resolved, timings);
    } finally {
      timings.total = performance.now() - started;
    }
  }

  function dispose() {
    photos.forEach((buffer) => buffer.destroy());
    photos.clear();
  }

  return { detect, dispose };
}

