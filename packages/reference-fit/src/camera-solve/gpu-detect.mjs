// The difference-of-Gaussians detector of dog-features.mjs with its heavy stages on the GPU (WebGL2, float textures), written from the
// same papers (Lowe 2004, IPOL "Anatomy of SIFT" 2014, RootSIFT). It follows the CPU detector's options and result shape, so
// prepareInput can switch between them. float32 on the GPU will not match the CPU's float64 bit for bit: keypoints and descriptors
// agree to a fraction of a pixel and of a scale step (scripts/check-reference-fit-gpu.mjs measures it).
//
// Passes, each a pass of the CPU detector:
//   scale space   per octave: source, separable blurs, difference of Gaussians           (R32F textures, GPU only)
//   flags         3 x 3 x 3 extremum above the pre-threshold, 8 pixels per RGBA8 texel   (one read-back, a byte per pixel and level)
//   refine        quadratic fit, contrast and edge tests, one fragment per candidate     (one read-back of 16 bytes per candidate)
//   orientation   raw 36-bin histogram per keypoint                                      (one read-back of 144 bytes per keypoint)
//   descriptor    raw 4 x 4 x 8 histogram per keypoint orientation                       (one read-back of 512 bytes per descriptor)
// The CPU keeps the cheap serial parts: the border test, ranking by response (only the strongest maximumFeatures are described),
// histogram smoothing and peaks, descriptor clipping, RootSIFT and quantising. Those are the functions of dog-features.mjs.
import { beginProgram, finishProgram, uniformLocations } from "../gl-programs.mjs";
import { withCallerState } from "../gl-state.mjs";
import {
  CELLS, DESCRIPTOR_LENGTH, DESCRIPTOR_WINDOW, finishDescriptor, gaussianHalfKernel, MINIMUM_OCTAVE_SIZE, ORIENTATION_BINS,
  ORIENTATION_CELLS, orientationPeakAngles, resolveDetectorOptions, SCALES_PER_OCTAVE, SIGMA_INPUT,
} from "./dog-features.mjs";
import { assertWebGl2WithFloatTargets } from "./gpu-match.mjs";
import {
  BLUR_SHADER, DESCRIPTOR_SHADER, DIFFERENCE_SHADER, FLAGS_SHADER, MAXIMUM_KERNEL_TAPS, ORIENTATION_SHADER, REFINE_SHADER, SOURCE_SHADER,
  SUBSAMPLE_SHADER,
} from "./gpu-detect-shaders.mjs";

const LEVEL_COUNT = SCALES_PER_OCTAVE + 3;
const CANDIDATE_ROW_WIDTH = 256;
const KEYPOINTS_PER_BATCH = 4096;
const CACHED_PHOTOS = 6;
const TWO_PI = Math.PI * 2;
const REACH_RATIO = Math.SQRT2 * DESCRIPTOR_WINDOW * ((CELLS + 1) / CELLS);

const PROGRAM_SOURCES = {
  source: ["photo source", SOURCE_SHADER],
  blur: ["Gaussian blur", BLUR_SHADER],
  difference: ["difference of Gaussians", DIFFERENCE_SHADER],
  subsample: ["octave subsampling", SUBSAMPLE_SHADER],
  flags: ["extremum flags", FLAGS_SHADER],
  refine: ["extremum refinement", REFINE_SHADER],
  orientation: ["orientation histogram", ORIENTATION_SHADER],
  descriptor: ["descriptor histogram", DESCRIPTOR_SHADER],
};

const UNIFORM_NAMES = {
  source: ["photo", "photoSize", "doubled"],
  blur: ["source", "size", "axis", "radius", "weights"],
  difference: ["upper", "lower"],
  subsample: ["source"],
  flags: ["difference0", "difference1", "difference2", "difference3", "difference4", "size", "preThreshold"],
  refine: ["difference0", "difference1", "difference2", "difference3", "difference4", "candidates", "size", "contrastMinimum", "edgeLimit"],
  orientation: ["level1", "level2", "level3", "entries"],
  descriptor: ["level1", "level2", "level3", "entries"],
};

/** Starts compiling every detector program (see gl-programs.mjs); pass the result to createDetector. */
export function beginDetectorPrograms(gl) {
  return Object.fromEntries(Object.entries(PROGRAM_SOURCES).map(([name, [label, source]]) => [name, beginProgram(gl, label, source)]));
}

// Octave sizes as the CPU detector walks them: until a side drops below MINIMUM_OCTAVE_SIZE.
function octaveSizes(firstWidth, firstHeight, firstDelta) {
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

// The blur of each level from the one before (Lowe), as half kernels padded into the shader's weight array.
function levelKernels(sigmaZero) {
  const kernels = [];
  for (let level = 1; level < LEVEL_COUNT; level++) {
    const total = sigmaZero * Math.pow(2, level / SCALES_PER_OCTAVE);
    const reference = sigmaZero * Math.pow(2, (level - 1) / SCALES_PER_OCTAVE);
    kernels.push(gaussianHalfKernel(Math.sqrt(total * total - reference * reference)));
  }
  return kernels;
}

function assertKernelFits(kernel, baseSigma) {
  if (kernel.length - 1 > MAXIMUM_KERNEL_TAPS) {
    throw new Error(`baseSigma ${baseSigma} needs a blur of ${kernel.length - 1} taps and the GPU detector supports ${MAXIMUM_KERNEL_TAPS}; pass a baseSigma of at most 4, or detect on the CPU.`);
  }
}

/**
 * The detector on a context: detect(gray, options, timings) returns what detectDog returns, { keypoints, descriptors }. options are
 * detectDog's. timings, when given, is filled with the milliseconds of each stage (the GPU stages include waiting for the
 * read-back). The caller's GL state is saved and restored around a call.
 */
export function createDetector(gl, begunPrograms) {
  assertWebGl2WithFloatTargets(gl, "The GPU detector");
  const programs = Object.fromEntries(Object.entries(begunPrograms).map(([name, begun]) => [name, finishProgram(gl, begun)]));
  const locations = Object.fromEntries(Object.entries(UNIFORM_NAMES).map(([name, names]) => [name, uniformLocations(gl, programs[name], names)]));
  const vertexArray = gl.createVertexArray();
  const photos = new Map();
  const maximumTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);

  function configureTexture(texture) {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // The photo's upload is kept for the next calls (the last few photos), keyed by the photo's data array.
  function photoTexture(gray) {
    const cached = photos.get(gray.data);
    if (cached) {
      return cached.texture;
    }
    if (photos.size >= CACHED_PHOTOS) {
      const [oldest, entry] = photos.entries().next().value;
      gl.deleteTexture(entry.texture);
      photos.delete(oldest);
    }
    const texture = gl.createTexture();
    configureTexture(texture);
    const bytes = new Uint8Array(gray.data.buffer, gray.data.byteOffset, gray.data.length);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gray.width, gray.height, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
    photos.set(gray.data, { texture });
    return texture;
  }

  function run(gray, resolved, timings) {
    const { maximumFeatures, contrastThreshold, edgeThreshold, rootSift, baseSigma, doubled } = resolved;
    const firstDelta = doubled ? 0.5 : 1;
    const firstWidth = doubled ? gray.width * 2 : gray.width;
    const firstHeight = doubled ? gray.height * 2 : gray.height;
    if (Math.max(firstWidth, firstHeight) > maximumTextureSize) {
      throw new Error(`The first octave is ${firstWidth} x ${firstHeight} and this GPU's textures stop at ${maximumTextureSize}; pass a smaller photo or firstOctave "native", or detect on the CPU.`);
    }
    const kernels = levelKernels(baseSigma);
    const baseKernel = gaussianHalfKernel(Math.sqrt(baseSigma * baseSigma - (SIGMA_INPUT / firstDelta) ** 2));
    [baseKernel, ...kernels].forEach((kernel) => assertKernelFits(kernel, baseSigma));

    const owned = [];
    const framebuffer = gl.createFramebuffer();
    const pairFramebuffer = gl.createFramebuffer();
    gl.bindVertexArray(vertexArray);
    const stageStart = () => performance.now();
    const track = (texture) => {
      owned.push(texture);
      return texture;
    };

    function newTexture(width, height, internalFormat = gl.R32F) {
      const texture = track(gl.createTexture());
      configureTexture(texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height);
      return texture;
    }

    function bindTextures(...bound) {
      bound.forEach((texture, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
      });
    }

    function drawInto(targets, x, y, width, height) {
      const target = targets.length === 1 ? framebuffer : pairFramebuffer;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      targets.forEach((texture, index) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, texture, 0));
      gl.drawBuffers(targets.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error("The GPU detector's float framebuffer is not complete on this GPU; it needs rendering to R32F and RGBA32F textures (EXT_color_buffer_float). Detect on the CPU instead.");
      }
      gl.viewport(x, y, width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function blurPass(source, target, temporary, size, kernel) {
      const weights = new Float32Array(MAXIMUM_KERNEL_TAPS + 1);
      weights.set(kernel);
      gl.useProgram(programs.blur);
      gl.uniform2i(locations.blur.size, size.width, size.height);
      gl.uniform1i(locations.blur.radius, kernel.length - 1);
      gl.uniform1fv(locations.blur.weights, weights);
      gl.uniform1i(locations.blur.source, 0);
      bindTextures(source);
      gl.uniform2i(locations.blur.axis, 1, 0);
      drawInto([temporary], 0, 0, size.width, size.height);
      bindTextures(temporary);
      gl.uniform2i(locations.blur.axis, 0, 1);
      drawInto([target], 0, 0, size.width, size.height);
    }

    function buildFirstLevel(size) {
      const staged = newTexture(size.width, size.height);
      const temporary = newTexture(size.width, size.height);
      const level = newTexture(size.width, size.height);
      gl.useProgram(programs.source);
      gl.uniform1i(locations.source.photo, 0);
      gl.uniform2i(locations.source.photoSize, gray.width, gray.height);
      gl.uniform1i(locations.source.doubled, doubled ? 1 : 0);
      bindTextures(photoTexture(gray));
      drawInto([staged], 0, 0, size.width, size.height);
      blurPass(staged, level, temporary, size, baseKernel);
      return { level, temporary };
    }

    function subsample(source, size) {
      const level = newTexture(size.width, size.height);
      gl.useProgram(programs.subsample);
      gl.uniform1i(locations.subsample.source, 0);
      bindTextures(source);
      drawInto([level], 0, 0, size.width, size.height);
      return { level, temporary: newTexture(size.width, size.height) };
    }

    function buildOctave(size, previousOctave) {
      const first = previousOctave ? subsample(previousOctave.levels[SCALES_PER_OCTAVE], size) : buildFirstLevel(size);
      const levels = [first.level];
      for (let level = 1; level < LEVEL_COUNT; level++) {
        const target = newTexture(size.width, size.height);
        blurPass(levels[level - 1], target, first.temporary, size, kernels[level - 1]);
        levels.push(target);
      }
      gl.useProgram(programs.difference);
      gl.uniform1i(locations.difference.upper, 0);
      gl.uniform1i(locations.difference.lower, 1);
      const differences = [];
      for (let level = 0; level < LEVEL_COUNT - 1; level++) {
        const target = newTexture(size.width, size.height);
        bindTextures(levels[level + 1], levels[level]);
        drawInto([target], 0, 0, size.width, size.height);
        differences.push(target);
      }
      return { ...size, levels, differences };
    }

    function drawFlags(octave) {
      const flagWidth = Math.ceil(octave.width / 8);
      const flags = newTexture(flagWidth, octave.height, gl.RGBA8);
      gl.useProgram(programs.flags);
      octave.differences.forEach((_, level) => gl.uniform1i(locations.flags[`difference${level}`], level));
      gl.uniform2i(locations.flags.size, octave.width, octave.height);
      gl.uniform1f(locations.flags.preThreshold, 0.8 * contrastThreshold / SCALES_PER_OCTAVE);
      bindTextures(...octave.differences);
      drawInto([flags], 0, 0, flagWidth, octave.height);
      return { flags, flagWidth };
    }

    // The candidates of one octave in the CPU's scan order: level, then row, then column.
    function readCandidates(octave, flagged) {
      const bytes = new Uint8Array(flagged.flagWidth * octave.height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, flagged.flags, 0);
      gl.readPixels(0, 0, flagged.flagWidth, octave.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      const found = [];
      for (let level = 0; level < SCALES_PER_OCTAVE; level++) {
        for (let y = 0; y < octave.height; y++) {
          for (let texel = 0; texel < flagged.flagWidth; texel++) {
            const flagsByte = bytes[(y * flagged.flagWidth + texel) * 4 + level];
            for (let bit = 0; flagsByte !== 0 && bit < 8; bit++) {
              if (flagsByte & (1 << bit)) {
                found.push(texel * 8 + bit, y, level + 1);
              }
            }
          }
        }
      }
      return found;
    }

    const octaves = [];
    try {
      const photoStart = stageStart();
      for (const size of octaveSizes(firstWidth, firstHeight, firstDelta)) {
        const octave = buildOctave(size, octaves[octaves.length - 1]);
        octave.flagged = drawFlags(octave);
        octaves.push(octave);
      }
      octaves.forEach((octave) => {
        octave.candidates = readCandidates(octave, octave.flagged);
      });
      timings.scaleSpaceAndFlags = performance.now() - photoStart;
      let started = stageStart();
      const refined = refineCandidates(octaves);
      timings.refine = performance.now() - started;
      started = stageStart();
      const results = describeInRankOrder(rankKeepers(refined, octaves));
      timings.orientationAndDescriptor = performance.now() - started;
      return assembleResult(results);
    } finally {
      gl.deleteFramebuffer(framebuffer);
      gl.deleteFramebuffer(pairFramebuffer);
      owned.forEach((texture) => gl.deleteTexture(texture));
    }

    // Stage 4. One fragment per candidate, octaves in rows of their own so each draw binds its octave's differences.
    function refineCandidates(allOctaves) {
      const rowsOf = allOctaves.map((octave) => Math.ceil(octave.candidates.length / 3 / CANDIDATE_ROW_WIDTH));
      const totalRows = rowsOf.reduce((sum, rows) => sum + rows, 0);
      if (totalRows === 0) {
        return [];
      }
      const candidateData = new Float32Array(totalRows * CANDIDATE_ROW_WIDTH * 4);
      for (let slot = 3; slot < candidateData.length; slot += 4) {
        candidateData[slot - 1] = -1;
      }
      let rowStart = 0;
      allOctaves.forEach((octave, index) => {
        octave.rowStart = rowStart;
        const count = octave.candidates.length / 3;
        for (let candidate = 0; candidate < count; candidate++) {
          const at = (rowStart * CANDIDATE_ROW_WIDTH + candidate) * 4;
          candidateData[at] = octave.candidates[candidate * 3];
          candidateData[at + 1] = octave.candidates[candidate * 3 + 1];
          candidateData[at + 2] = octave.candidates[candidate * 3 + 2];
        }
        rowStart += rowsOf[index];
      });
      const candidateTexture = newTexture(CANDIDATE_ROW_WIDTH, totalRows, gl.RGBA32F);
      gl.bindTexture(gl.TEXTURE_2D, candidateTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CANDIDATE_ROW_WIDTH, totalRows, gl.RGBA, gl.FLOAT, candidateData);
      const refinedTexture = newTexture(CANDIDATE_ROW_WIDTH, totalRows, gl.RGBA32F);
      gl.useProgram(programs.refine);
      for (let level = 0; level < LEVEL_COUNT - 1; level++) {
        gl.uniform1i(locations.refine[`difference${level}`], level);
      }
      gl.uniform1i(locations.refine.candidates, LEVEL_COUNT - 1);
      gl.uniform1f(locations.refine.contrastMinimum, contrastThreshold / SCALES_PER_OCTAVE);
      gl.uniform1f(locations.refine.edgeLimit, ((edgeThreshold + 1) * (edgeThreshold + 1)) / edgeThreshold);
      allOctaves.forEach((octave, index) => {
        if (rowsOf[index] === 0) {
          return;
        }
        gl.uniform2i(locations.refine.size, octave.width, octave.height);
        bindTextures(...octave.differences, candidateTexture);
        drawInto([refinedTexture], 0, octave.rowStart, CANDIDATE_ROW_WIDTH, rowsOf[index]);
      });
      const pixels = new Float32Array(totalRows * CANDIDATE_ROW_WIDTH * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, refinedTexture, 0);
      gl.readPixels(0, 0, CANDIDATE_ROW_WIDTH, totalRows, gl.RGBA, gl.FLOAT, pixels);
      return allOctaves.map((octave) => ({ octave, pixels, base: octave.rowStart * CANDIDATE_ROW_WIDTH * 4, count: octave.candidates.length / 3 }));
    }

    // The border test and the ranking: strongest response first, scan order among equals, as the CPU's selectKeypoints.
    function rankKeepers(refinedOctaves, allOctaves) {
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

    function uploadEntries(columns, rows, data) {
      const texture = newTexture(columns, rows, gl.RGBA32F);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, columns, rows, gl.RGBA, gl.FLOAT, data);
      return texture;
    }

    // Runs program (orientation or descriptor) over rows that are grouped by octave: each group draws with its octave's levels 1 to 3.
    function drawGrouped(programName, entriesTexture, rowOctaves, targets, columns) {
      gl.useProgram(programs[programName]);
      gl.uniform1i(locations[programName].level1, 0);
      gl.uniform1i(locations[programName].level2, 1);
      gl.uniform1i(locations[programName].level3, 2);
      gl.uniform1i(locations[programName].entries, 3);
      let start = 0;
      while (start < rowOctaves.length) {
        let end = start;
        while (end < rowOctaves.length && rowOctaves[end] === rowOctaves[start]) {
          end++;
        }
        const { levels } = octaves[rowOctaves[start]];
        bindTextures(levels[1], levels[2], levels[3], entriesTexture);
        drawInto(targets, 0, start, columns, end - start);
        start = end;
      }
    }

    function readTexture(texture, columns, rows) {
      const pixels = new Float32Array(columns * rows * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.readPixels(0, 0, columns, rows, gl.RGBA, gl.FLOAT, pixels);
      return pixels;
    }

    // Stages 5 and 6 for one batch of ranked keypoints. Returns one record per orientation, in rank order.
    function describeBatch(batch) {
      const byOctave = batch.map((keeper, rank) => ({ keeper, rank })).sort((first, second) => first.keeper.octaveIndex - second.keeper.octaveIndex || first.rank - second.rank);
      const orientationEntries = new Float32Array(byOctave.length * 4);
      byOctave.forEach(({ keeper }, row) => orientationEntries.set([keeper.x, keeper.y, keeper.sigma, keeper.imageLevel], row * 4));
      const orientationTarget = newTexture(ORIENTATION_BINS / 4, byOctave.length, gl.RGBA32F);
      drawGrouped("orientation", uploadEntries(1, byOctave.length, orientationEntries), byOctave.map(({ keeper }) => keeper.octaveIndex), [orientationTarget], ORIENTATION_BINS / 4);
      const histograms = readTexture(orientationTarget, ORIENTATION_BINS / 4, byOctave.length);
      const smoothing = new Float64Array(ORIENTATION_BINS);
      const histogram = new Float64Array(ORIENTATION_BINS);
      const angles = new Float64Array(4);
      const perRank = new Array(batch.length);
      byOctave.forEach(({ keeper, rank }, row) => {
        histogram.set(histograms.subarray(row * ORIENTATION_BINS, (row + 1) * ORIENTATION_BINS));
        const count = orientationPeakAngles(histogram, smoothing, angles);
        perRank[rank] = Array.from(angles.subarray(0, count), (angle) => ({ keeper, angle }));
      });
      return perRank.flat();
    }

    function fillDescriptors(orientations) {
      if (orientations.length === 0) {
        return;
      }
      const grouped = orientations.map((entry, rank) => ({ entry, rank })).sort((first, second) => first.entry.keeper.octaveIndex - second.entry.keeper.octaveIndex || first.rank - second.rank);
      const data = new Float32Array(grouped.length * 8);
      grouped.forEach(({ entry }, row) => {
        data.set([entry.keeper.x, entry.keeper.y, entry.keeper.sigma, entry.keeper.imageLevel, entry.angle, 0, 0, 0], row * 8);
      });
      const cellCount = CELLS * CELLS;
      const firstTarget = newTexture(cellCount, grouped.length, gl.RGBA32F);
      const secondTarget = newTexture(cellCount, grouped.length, gl.RGBA32F);
      drawGrouped("descriptor", uploadEntries(2, grouped.length, data), grouped.map(({ entry }) => entry.keeper.octaveIndex), [firstTarget, secondTarget], cellCount);
      const first = readTexture(firstTarget, cellCount, grouped.length);
      const second = readTexture(secondTarget, cellCount, grouped.length);
      const histogram = new Float64Array(DESCRIPTOR_LENGTH);
      grouped.forEach(({ entry }, row) => {
        for (let cell = 0; cell < cellCount; cell++) {
          for (let bin = 0; bin < 4; bin++) {
            histogram[cell * ORIENTATION_CELLS + bin] = first[(row * cellCount + cell) * 4 + bin];
            histogram[cell * ORIENTATION_CELLS + 4 + bin] = second[(row * cellCount + cell) * 4 + bin];
          }
        }
        entry.descriptor = new Uint8Array(DESCRIPTOR_LENGTH);
        finishDescriptor(histogram, rootSift, entry.descriptor, 0);
      });
    }

    // Describes keypoints from the strongest down in batches until maximumFeatures orientations exist (a keypoint can have up to
    // four, or none): the first maximumFeatures in rank order are the CPU's selection.
    function describeInRankOrder(ranked) {
      const results = [];
      const batchSize = Math.min(KEYPOINTS_PER_BATCH, maximumFeatures);
      for (let start = 0; start < ranked.length && results.length < maximumFeatures; start += batchSize) {
        const orientations = describeBatch(ranked.slice(start, start + batchSize));
        fillDescriptors(orientations);
        results.push(...orientations);
      }
      return results.slice(0, maximumFeatures);
    }

    function assembleResult(results) {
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
  }

  function detect(gray, options = {}, timings = {}) {
    const resolved = resolveDetectorOptions(gray, options);
    return withCallerState(gl, () => {
      const started = performance.now();
      try {
        const result = run(gray, resolved, timings);
        const error = gl.getError();
        if (gl.isContextLost() || error !== gl.NO_ERROR) {
          throw new Error(`The GPU detector failed with WebGL error 0x${error.toString(16)} on a ${gray.width} x ${gray.height} photo; pass a smaller photo or detect on the CPU.`);
        }
        return result;
      } finally {
        timings.total = performance.now() - started;
      }
    });
  }

  function dispose() {
    for (const { texture } of photos.values()) gl.deleteTexture(texture);
    photos.clear();
    gl.deleteVertexArray(vertexArray);
    Object.values(programs).forEach((program) => gl.deleteProgram(program));
  }

  return { detect, dispose };
}
