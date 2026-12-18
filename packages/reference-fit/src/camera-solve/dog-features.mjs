// Scale-invariant keypoints and 128-value descriptors from a difference-of-Gaussians scale space.
// Written from Lowe, "Distinctive Image Features from Scale-Invariant Keypoints" (IJCV 2004), the written
// spec in Rey-Otero and Delbracio, "Anatomy of the SIFT Method" (IPOL 2014), and Arandjelovic and Zisserman, "Three
// things everyone should know to improve object retrieval" (CVPR 2012) for the RootSIFT step. No other implementation
// was read. Typed arrays, deterministic, no allocation in the pixel loops.
//
// Stages, each shaped to become one GPU pass later:
//   1 buildGaussianLevels   separable blurs of one octave from its base           (one blur pass per level)
//   2 buildDifferences      DoG level = next Gaussian level minus this one          (one subtract pass)
//   3 scan in processOctave 26-neighbour extremum flags above a pre-threshold       (one flag pass)
//   4 refineExtremum        quadratic sub-pixel fit, contrast and edge tests        (one thread per flag)
//   5 orientationAngles     36-bin gradient histogram, smoothed, peaks              (one thread per keypoint)
//   6 describeKeypoint      4 x 4 x 8 trilinear histogram, clip, RootSIFT, uint8   (one thread per keypoint)
// Coordinates: a pixel centre sits at an integer index, in the pixels of the image given to detectDog.
import { describeBuffer, isByteImage } from "../typed-arrays.mjs";

export const DESCRIPTOR_LENGTH = 128;

export const SCALES_PER_OCTAVE = 3;
export const SIGMA_INPUT = 0.5; // assumed blur of the input photo, in its own pixels
export const BASE_SIGMA = 1.6; // blur of the first level, in samples of the first octave (0.8 input pixels when it is doubled)
const MAX_REFINE_STEPS = 5;
export const ORIENTATION_BINS = 36;
export const ORIENTATION_WINDOW = 1.5; // Gaussian window sigma, times the keypoint scale
export const ORIENTATION_PEAK_RATIO = 0.8;
const ORIENTATION_SMOOTHING_PASSES = 6;
export const DESCRIPTOR_WINDOW = 6; // Gaussian window sigma of the descriptor, times the keypoint scale
export const CELLS = 4;
export const ORIENTATION_CELLS = 8;
const CLIP = 0.2;
const QUANTISATION = 512;
export const TWO_PI = Math.PI * 2;
export const MINIMUM_OCTAVE_SIZE = 20;
export const DOUBLE_BELOW = 800; // photos whose long side is below this get an upsampled first octave

// A&S 4.4.49 arctangent polynomial (error about 1e-5 rad), so the angle does not depend on the engine's atan2.
export function fastAtan2(y, x) {
  const absoluteX = Math.abs(x);
  const absoluteY = Math.abs(y);
  const largest = absoluteX > absoluteY ? absoluteX : absoluteY;
  if (largest === 0) {
    return 0;
  }
  const ratio = (absoluteX > absoluteY ? absoluteY : absoluteX) / largest;
  const squared = ratio * ratio;
  let angle = ratio * (0.999866 + squared * (-0.3302995 + squared * (0.180141 + squared * (-0.085133 + squared * 0.0208351))));
  if (absoluteY > absoluteX) {
    angle = Math.PI / 2 - angle;
  }
  if (x < 0) {
    angle = Math.PI - angle;
  }
  return y < 0 ? -angle : angle;
}

function reflectIndex(index, size) {
  while (index < 0 || index >= size) {
    index = index < 0 ? -1 - index : 2 * size - 1 - index;
  }
  return index;
}

// Half of a symmetric Gaussian kernel, taps 0..radius, radius = 4 sigma (IPOL).
export function gaussianHalfKernel(sigma) {
  const radius = Math.max(1, Math.ceil(4 * sigma));
  const kernel = new Float64Array(radius + 1);
  let sum = 0;
  for (let tap = 0; tap <= radius; tap++) {
    kernel[tap] = Math.exp(-(tap * tap) / (2 * sigma * sigma));
    sum += tap === 0 ? kernel[tap] : 2 * kernel[tap];
  }
  for (let tap = 0; tap <= radius; tap++) {
    kernel[tap] /= sum;
  }
  return kernel;
}

// Separable blur with mirrored borders. temporary holds width*height floats, line holds width + 2 * radius, column holds width.
function blur(source, target, temporary, line, column, width, height, kernel) {
  const radius = kernel.length - 1;
  const centre = kernel[0];
  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    for (let x = 0; x < width; x++) {
      line[radius + x] = source[rowStart + x];
    }
    for (let tap = 1; tap <= radius; tap++) {
      line[radius - tap] = source[rowStart + reflectIndex(-tap, width)];
      line[radius + width - 1 + tap] = source[rowStart + reflectIndex(width - 1 + tap, width)];
    }
    for (let x = 0; x < width; x++) {
      const at = x + radius;
      let sum = centre * line[at];
      for (let tap = 1; tap <= radius; tap++) {
        sum += kernel[tap] * (line[at - tap] + line[at + tap]);
      }
      temporary[rowStart + x] = sum;
    }
  }
  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    for (let x = 0; x < width; x++) {
      column[x] = centre * temporary[rowStart + x];
    }
    for (let tap = 1; tap <= radius; tap++) {
      const above = reflectIndex(y - tap, height) * width;
      const below = reflectIndex(y + tap, height) * width;
      const weight = kernel[tap];
      for (let x = 0; x < width; x++) {
        column[x] += weight * (temporary[above + x] + temporary[below + x]);
      }
    }
    for (let x = 0; x < width; x++) {
      target[rowStart + x] = column[x];
    }
  }
}

// Bilinear upsampling by 2 with sample (2i, 2j) equal to input (i, j), so output coordinates are input coordinates times 2.
function upsampleDouble(source, width, height, target) {
  const outputWidth = width * 2;
  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    const nextRow = (y + 1 < height ? y + 1 : y) * width;
    const outEven = y * 2 * outputWidth;
    const outOdd = outEven + outputWidth;
    for (let x = 0; x < width; x++) {
      const next = x + 1 < width ? x + 1 : x;
      const topLeft = source[rowStart + x] / 255;
      const topRight = source[rowStart + next] / 255;
      const bottomLeft = source[nextRow + x] / 255;
      const bottomRight = source[nextRow + next] / 255;
      target[outEven + 2 * x] = topLeft;
      target[outEven + 2 * x + 1] = (topLeft + topRight) * 0.5;
      target[outOdd + 2 * x] = (topLeft + bottomLeft) * 0.5;
      target[outOdd + 2 * x + 1] = (topLeft + topRight + bottomLeft + bottomRight) * 0.25;
    }
  }
}

function createWorkspace(width, height) {
  const size = width * height;
  const levelCount = SCALES_PER_OCTAVE + 3;
  const longest = Math.max(width, height) + 8;
  return {
    width,
    height,
    levelBuffers: Array.from({ length: levelCount }, () => new Float32Array(size)),
    differenceBuffers: Array.from({ length: levelCount - 1 }, () => new Float32Array(size)),
    temporary: new Float32Array(size),
    line: new Float32Array(width + 64),
    column: new Float64Array(width),
    weightX: new Float64Array(longest),
    weightY: new Float64Array(longest),
  };
}

let cachedWorkspace = null;
function workspaceFor(width, height) {
  if (!cachedWorkspace || cachedWorkspace.width < width || cachedWorkspace.height < height) {
    cachedWorkspace = createWorkspace(width, height);
  }
  return cachedWorkspace;
}

function growableKeypoints(initialCapacity) {
  return {
    count: 0,
    capacity: initialCapacity,
    x: new Float32Array(initialCapacity),
    y: new Float32Array(initialCapacity),
    size: new Float32Array(initialCapacity),
    angle: new Float32Array(initialCapacity),
    response: new Float32Array(initialCapacity),
    descriptors: new Uint8Array(initialCapacity * DESCRIPTOR_LENGTH),
  };
}

function ensureCapacity(store) {
  if (store.count < store.capacity) {
    return;
  }
  const capacity = store.capacity * 2;
  for (const field of ["x", "y", "size", "angle", "response"]) {
    const grown = new Float32Array(capacity);
    grown.set(store[field]);
    store[field] = grown;
  }
  const descriptors = new Uint8Array(capacity * DESCRIPTOR_LENGTH);
  descriptors.set(store.descriptors);
  store.descriptors = descriptors;
  store.capacity = capacity;
}

// Stage 1. levels[0] holds the octave base. Level s has blur sigma0 * 2^(s / 3) in octave pixels, built one step after
// another with the incremental blur sqrt(sigma_s^2 - sigma_(s-1)^2) (Lowe).
function buildGaussianLevels(workspace, levels, width, height, sigmaZero) {
  const scales = SCALES_PER_OCTAVE;
  for (let level = 1; level < levels.length; level++) {
    const total = sigmaZero * Math.pow(2, level / scales);
    const reference = sigmaZero * Math.pow(2, (level - 1) / scales);
    const kernel = gaussianHalfKernel(Math.sqrt(total * total - reference * reference));
    blur(levels[level - 1], levels[level], workspace.temporary, workspace.line, workspace.column, width, height, kernel);
  }
}

// Stage 2.
function buildDifferences(levels, differences, count) {
  for (let level = 0; level < differences.length; level++) {
    const upper = levels[level + 1];
    const lower = levels[level];
    const target = differences[level];
    for (let index = 0; index < count; index++) {
      target[index] = upper[index] - lower[index];
    }
  }
}

// Stage 4. Quadratic fit of the DoG around (level, x, y): up to 5 steps, moving to the neighbouring sample when an
// offset passes 0.5. Writes [x, y, level, value] into result and returns true when the extremum stays, is strong enough
// and is not an edge.
function refineExtremum(differences, width, height, level, x, y, contrastMinimum, edgeLimit, result) {
  const maximumLevel = differences.length - 2;
  let offsetX = 0;
  let offsetY = 0;
  let offsetLevel = 0;
  let value = 0;
  let converged = false;
  let hessianXX = 0;
  let hessianYY = 0;
  let hessianXY = 0;
  for (let step = 0; step < MAX_REFINE_STEPS; step++) {
    const index = y * width + x;
    const middle = differences[level];
    const lower = differences[level - 1];
    const upper = differences[level + 1];
    const centre = middle[index];
    const gradientX = (middle[index + 1] - middle[index - 1]) * 0.5;
    const gradientY = (middle[index + width] - middle[index - width]) * 0.5;
    const gradientLevel = (upper[index] - lower[index]) * 0.5;
    hessianXX = middle[index + 1] + middle[index - 1] - 2 * centre;
    hessianYY = middle[index + width] + middle[index - width] - 2 * centre;
    const hessianLL = upper[index] + lower[index] - 2 * centre;
    hessianXY = (middle[index + width + 1] - middle[index + width - 1] - middle[index - width + 1] + middle[index - width - 1]) * 0.25;
    const hessianXL = (upper[index + 1] - upper[index - 1] - lower[index + 1] + lower[index - 1]) * 0.25;
    const hessianYL = (upper[index + width] - upper[index - width] - lower[index + width] + lower[index - width]) * 0.25;
    const cofactorXX = hessianYY * hessianLL - hessianYL * hessianYL;
    const cofactorXY = hessianXL * hessianYL - hessianXY * hessianLL;
    const cofactorXL = hessianXY * hessianYL - hessianYY * hessianXL;
    const determinant = hessianXX * cofactorXX + hessianXY * cofactorXY + hessianXL * cofactorXL;
    if (Math.abs(determinant) < 1e-30) {
      return false;
    }
    const cofactorYY = hessianXX * hessianLL - hessianXL * hessianXL;
    const cofactorYL = hessianXY * hessianXL - hessianXX * hessianYL;
    const cofactorLL = hessianXX * hessianYY - hessianXY * hessianXY;
    const inverse = 1 / determinant;
    offsetX = -(cofactorXX * gradientX + cofactorXY * gradientY + cofactorXL * gradientLevel) * inverse;
    offsetY = -(cofactorXY * gradientX + cofactorYY * gradientY + cofactorYL * gradientLevel) * inverse;
    offsetLevel = -(cofactorXL * gradientX + cofactorYL * gradientY + cofactorLL * gradientLevel) * inverse;
    value = centre + 0.5 * (gradientX * offsetX + gradientY * offsetY + gradientLevel * offsetLevel);
    if (Math.abs(offsetX) < 0.5 && Math.abs(offsetY) < 0.5 && Math.abs(offsetLevel) < 0.5) {
      converged = true;
      break;
    }
    x += Math.round(offsetX);
    y += Math.round(offsetY);
    level += Math.round(offsetLevel);
    if (x < 1 || y < 1 || x > width - 2 || y > height - 2 || level < 1 || level > maximumLevel) {
      return false;
    }
  }
  if (!converged || Math.abs(value) < contrastMinimum) {
    return false;
  }
  const trace = hessianXX + hessianYY;
  const spatialDeterminant = hessianXX * hessianYY - hessianXY * hessianXY;
  if (spatialDeterminant <= 0 || trace * trace >= edgeLimit * spatialDeterminant) {
    return false;
  }
  result[0] = x + offsetX;
  result[1] = y + offsetY;
  result[2] = level + offsetLevel;
  result[3] = value;
  return true;
}

// Stage 5. Fills angles (radians, up to 4) and returns how many.
function orientationAngles(image, width, x, y, sigma, histogram, scratch, weightX, weightY, angles) {
  const windowSigma = ORIENTATION_WINDOW * sigma;
  const radius = Math.ceil(3 * windowSigma);
  const centreX = Math.round(x);
  const centreY = Math.round(y);
  histogram.fill(0);
  const denominator = 1 / (2 * windowSigma * windowSigma);
  for (let offset = -radius; offset <= radius; offset++) {
    const deltaX = centreX + offset - x;
    const deltaY = centreY + offset - y;
    weightX[offset + radius] = Math.exp(-deltaX * deltaX * denominator);
    weightY[offset + radius] = Math.exp(-deltaY * deltaY * denominator);
  }
  const binScale = ORIENTATION_BINS / TWO_PI;
  for (let row = -radius; row <= radius; row++) {
    const rowStart = (centreY + row) * width;
    const rowWeight = weightY[row + radius];
    for (let column = -radius; column <= radius; column++) {
      const index = rowStart + centreX + column;
      const gradientX = (image[index + 1] - image[index - 1]) * 0.5;
      const gradientY = (image[index + width] - image[index - width]) * 0.5;
      const magnitude = Math.sqrt(gradientX * gradientX + gradientY * gradientY) * rowWeight * weightX[column + radius];
      let position = fastAtan2(gradientY, gradientX) * binScale;
      if (position < 0) {
        position += ORIENTATION_BINS;
      }
      let lowBin = Math.floor(position);
      const fraction = position - lowBin;
      if (lowBin >= ORIENTATION_BINS) {
        lowBin = 0;
      }
      const highBin = lowBin + 1 === ORIENTATION_BINS ? 0 : lowBin + 1;
      histogram[lowBin] += magnitude * (1 - fraction);
      histogram[highBin] += magnitude * fraction;
    }
  }
  return orientationPeakAngles(histogram, scratch, angles);
}

// Stage 5, second half. Smooths the 36-bin histogram in place and fills angles (radians, up to angles.length) with its peaks.
export function orientationPeakAngles(histogram, scratch, angles) {
  for (let pass = 0; pass < ORIENTATION_SMOOTHING_PASSES; pass++) {
    for (let bin = 0; bin < ORIENTATION_BINS; bin++) {
      scratch[bin] = (histogram[(bin + ORIENTATION_BINS - 1) % ORIENTATION_BINS] + histogram[bin] + histogram[(bin + 1) % ORIENTATION_BINS]) / 3;
    }
    histogram.set(scratch);
  }
  let largest = 0;
  for (let bin = 0; bin < ORIENTATION_BINS; bin++) {
    largest = Math.max(largest, histogram[bin]);
  }
  let count = 0;
  for (let bin = 0; bin < ORIENTATION_BINS && count < angles.length; bin++) {
    const before = histogram[(bin + ORIENTATION_BINS - 1) % ORIENTATION_BINS];
    const here = histogram[bin];
    const after = histogram[(bin + 1) % ORIENTATION_BINS];
    if (here > before && here > after && here >= ORIENTATION_PEAK_RATIO * largest && largest > 0) {
      const shift = (0.5 * (before - after)) / (before - 2 * here + after);
      let angle = ((bin + shift) * TWO_PI) / ORIENTATION_BINS;
      if (angle < 0) {
        angle += TWO_PI;
      }
      angles[count++] = angle;
    }
  }
  return count;
}

// Stage 6. Writes the 128 values into descriptors at offset: unit L2, clip at 0.2, unit L2 again; then either 512 times
// the values (plain) or RootSIFT (L1 normalise, square root, 512 times the unit-L2 result), saturating at 255.
function describeKeypoint(image, width, x, y, sigma, angle, histogram, weightX, weightY, rootSift, descriptors, offset) {
  const reach = Math.SQRT2 * DESCRIPTOR_WINDOW * sigma * ((CELLS + 1) / CELLS);
  const left = Math.floor(x - reach);
  const top = Math.floor(y - reach);
  const spanX = Math.ceil(x + reach) - left;
  const spanY = Math.ceil(y + reach) - top;
  const windowSigma = DESCRIPTOR_WINDOW * sigma;
  const denominator = 1 / (2 * windowSigma * windowSigma);
  for (let index = 0; index <= spanX; index++) {
    const delta = left + index - x;
    weightX[index] = Math.exp(-delta * delta * denominator);
  }
  for (let index = 0; index <= spanY; index++) {
    const delta = top + index - y;
    weightY[index] = Math.exp(-delta * delta * denominator);
  }
  histogram.fill(0);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const inverseCell = 1 / ((2 * DESCRIPTOR_WINDOW * sigma) / CELLS);
  const cellOffset = (CELLS - 1) / 2; // cell i is centred on coordinate i
  const binScale = ORIENTATION_CELLS / TWO_PI;
  for (let row = 0; row <= spanY; row++) {
    const pixelY = top + row;
    const deltaY = pixelY - y;
    const rowStart = pixelY * width;
    for (let column = 0; column <= spanX; column++) {
      const pixelX = left + column;
      const deltaX = pixelX - x;
      const cellX = (cosine * deltaX + sine * deltaY) * inverseCell + cellOffset;
      const cellY = (-sine * deltaX + cosine * deltaY) * inverseCell + cellOffset;
      if (cellX <= -1 || cellX >= CELLS || cellY <= -1 || cellY >= CELLS) {
        continue;
      }
      const index = rowStart + pixelX;
      const gradientX = (image[index + 1] - image[index - 1]) * 0.5;
      const gradientY = (image[index + width] - image[index - width]) * 0.5;
      const magnitude = Math.sqrt(gradientX * gradientX + gradientY * gradientY) * weightY[row] * weightX[column];
      let orientation = (fastAtan2(gradientY, gradientX) - angle) * binScale;
      orientation -= ORIENTATION_CELLS * Math.floor(orientation / ORIENTATION_CELLS);
      if (orientation >= ORIENTATION_CELLS) {
        orientation -= ORIENTATION_CELLS;
      }
      const lowOrientation = Math.floor(orientation);
      const orientationFraction = orientation - lowOrientation;
      const highOrientation = lowOrientation + 1 === ORIENTATION_CELLS ? 0 : lowOrientation + 1;
      const lowCellX = Math.floor(cellX);
      const lowCellY = Math.floor(cellY);
      const fractionX = cellX - lowCellX;
      const fractionY = cellY - lowCellY;
      for (let stepY = 0; stepY < 2; stepY++) {
        const cellRow = lowCellY + stepY;
        if (cellRow < 0 || cellRow >= CELLS) {
          continue;
        }
        const weightRow = magnitude * (stepY ? fractionY : 1 - fractionY);
        for (let stepX = 0; stepX < 2; stepX++) {
          const cellColumn = lowCellX + stepX;
          if (cellColumn < 0 || cellColumn >= CELLS) {
            continue;
          }
          const weight = weightRow * (stepX ? fractionX : 1 - fractionX);
          const base = (cellRow * CELLS + cellColumn) * ORIENTATION_CELLS;
          histogram[base + lowOrientation] += weight * (1 - orientationFraction);
          histogram[base + highOrientation] += weight * orientationFraction;
        }
      }
    }
  }
  finishDescriptor(histogram, rootSift, descriptors, offset);
}

// Stage 6, second half: the 128 summed histogram values to one quantised descriptor (see describeKeypoint).
export function finishDescriptor(histogram, rootSift, descriptors, offset) {
  normaliseAndClip(histogram);
  if (rootSift) {
    let sum = 0;
    for (let index = 0; index < DESCRIPTOR_LENGTH; index++) {
      sum += histogram[index];
    }
    const inverse = sum > 0 ? 1 / sum : 0;
    for (let index = 0; index < DESCRIPTOR_LENGTH; index++) {
      histogram[index] = Math.sqrt(histogram[index] * inverse);
    }
  }
  for (let index = 0; index < DESCRIPTOR_LENGTH; index++) {
    const scaled = Math.round(histogram[index] * QUANTISATION);
    descriptors[offset + index] = scaled > 255 ? 255 : scaled;
  }
}

function normaliseAndClip(vector) {
  for (let pass = 0; pass < 2; pass++) {
    let sum = 0;
    for (let index = 0; index < DESCRIPTOR_LENGTH; index++) {
      sum += vector[index] * vector[index];
    }
    const inverse = sum > 0 ? 1 / Math.sqrt(sum) : 0;
    for (let index = 0; index < DESCRIPTOR_LENGTH; index++) {
      const value = vector[index] * inverse;
      vector[index] = pass === 0 && value > CLIP ? CLIP : value;
    }
  }
}

// Stages 3 to 6 for one octave whose levels and differences are built. delta is the octave's pixel size in input pixels.
function processOctave(workspace, state, octave) {
  const { width, height, delta, levels, differences } = octave;
  const { options, store, scratch } = state;
  const scales = SCALES_PER_OCTAVE;
  const preThreshold = 0.8 * options.contrastMinimum;
  const reachRatio = Math.SQRT2 * DESCRIPTOR_WINDOW * ((CELLS + 1) / CELLS);
  for (let level = 1; level <= scales; level++) {
    const middle = differences[level];
    const lower = differences[level - 1];
    const upper = differences[level + 1];
    for (let y = 1; y < height - 1; y++) {
      const rowStart = y * width;
      for (let x = 1; x < width - 1; x++) {
        const index = rowStart + x;
        const value = middle[index];
        if (value < preThreshold && value > -preThreshold) {
          continue;
        }
        if (value > 0) {
          if (!(value > middle[index - 1] && value > middle[index + 1] && value > middle[index - width] && value > middle[index + width] && value > middle[index - width - 1] && value > middle[index - width + 1] && value > middle[index + width - 1] && value > middle[index + width + 1])) {
            continue;
          }
          if (!(value > lower[index] && value > lower[index - 1] && value > lower[index + 1] && value > lower[index - width] && value > lower[index + width] && value > lower[index - width - 1] && value > lower[index - width + 1] && value > lower[index + width - 1] && value > lower[index + width + 1])) {
            continue;
          }
          if (!(value > upper[index] && value > upper[index - 1] && value > upper[index + 1] && value > upper[index - width] && value > upper[index + width] && value > upper[index - width - 1] && value > upper[index - width + 1] && value > upper[index + width - 1] && value > upper[index + width + 1])) {
            continue;
          }
        } else {
          if (!(value < middle[index - 1] && value < middle[index + 1] && value < middle[index - width] && value < middle[index + width] && value < middle[index - width - 1] && value < middle[index - width + 1] && value < middle[index + width - 1] && value < middle[index + width + 1])) {
            continue;
          }
          if (!(value < lower[index] && value < lower[index - 1] && value < lower[index + 1] && value < lower[index - width] && value < lower[index + width] && value < lower[index - width - 1] && value < lower[index - width + 1] && value < lower[index + width - 1] && value < lower[index + width + 1])) {
            continue;
          }
          if (!(value < upper[index] && value < upper[index - 1] && value < upper[index + 1] && value < upper[index - width] && value < upper[index + width] && value < upper[index - width - 1] && value < upper[index - width + 1] && value < upper[index + width - 1] && value < upper[index + width + 1])) {
            continue;
          }
        }
        const kept = refineExtremum(differences, width, height, level, x, y, options.contrastMinimum, options.edgeLimit, scratch.refined);
        if (!kept) {
          continue;
        }
        const refinedX = scratch.refined[0];
        const refinedY = scratch.refined[1];
        const refinedLevel = scratch.refined[2];
        const sigma = options.sigmaZero * Math.pow(2, refinedLevel / scales);
        const reach = reachRatio * sigma;
        if (refinedX - reach < 1 || refinedY - reach < 1 || refinedX + reach > width - 2 || refinedY + reach > height - 2) {
          continue;
        }
        const imageLevel = Math.min(scales, Math.max(1, Math.round(refinedLevel)));
        const image = levels[imageLevel];
        const angleCount = orientationAngles(image, width, refinedX, refinedY, sigma, scratch.orientationHistogram, scratch.orientationScratch, workspace.weightX, workspace.weightY, scratch.angles);
        for (let angleIndex = 0; angleIndex < angleCount; angleIndex++) {
          ensureCapacity(store);
          const slot = store.count++;
          describeKeypoint(image, width, refinedX, refinedY, sigma, scratch.angles[angleIndex], scratch.descriptorHistogram, workspace.weightX, workspace.weightY, options.rootSift, store.descriptors, slot * DESCRIPTOR_LENGTH);
          store.x[slot] = refinedX * delta;
          store.y[slot] = refinedY * delta;
          store.size[slot] = 2 * sigma * delta;
          store.angle[slot] = (scratch.angles[angleIndex] * 180) / Math.PI;
          store.response[slot] = Math.abs(scratch.refined[3]);
        }
      }
    }
  }
}

// Keeps the maximumFeatures strongest keypoints.
function selectKeypoints(store, maximumFeatures) {
  const order = Array.from({ length: store.count }, (_, index) => index);
  order.sort((first, second) => store.response[second] - store.response[first] || first - second);
  return order.slice(0, maximumFeatures);
}

const FIRST_OCTAVE_MODES = ["auto", "double", "native"];

function assertPositiveNumber(value, name, hint) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a finite number above 0 (${hint}); got ${JSON.stringify(value)}.`);
  }
}

/**
 * The detector's options with their defaults and the photo size's choices applied, checked once for the CPU and GPU detectors.
 * Returns { maximumFeatures, contrastThreshold, edgeThreshold, rootSift, firstOctave, baseSigma, doubled }.
 */
export function resolveDetectorOptions(gray, options = {}) {
  const { maximumFeatures = 4000, contrastThreshold = 0.01, edgeThreshold = 20, rootSift = true, firstOctave = "auto", baseSigma = BASE_SIGMA } = options;
  const hasSize = gray && Number.isInteger(gray.width) && Number.isInteger(gray.height) && gray.width > 0 && gray.height > 0;
  if (!hasSize || !isByteImage(gray.data) || gray.data.length !== gray.width * gray.height) {
    throw new Error(`The detector needs a gray photo { width, height, data } with a Uint8Array of width * height bytes; got ${JSON.stringify(gray && { width: gray.width, height: gray.height })} with ${describeBuffer(gray?.data)}.`);
  }
  if (!Number.isInteger(maximumFeatures) || maximumFeatures < 1) {
    throw new Error(`maximumFeatures must be a whole number of at least 1 (how many strongest keypoints to keep); got ${JSON.stringify(maximumFeatures)}.`);
  }
  assertPositiveNumber(contrastThreshold, "contrastThreshold", "the DoG response a keypoint must reach, divided by 3; the default is 0.01");
  assertPositiveNumber(edgeThreshold, "edgeThreshold", "the principal curvature ratio limit; the default is 20");
  if (typeof rootSift !== "boolean") {
    throw new Error(`rootSift must be true or false; got ${JSON.stringify(rootSift)}.`);
  }
  if (!FIRST_OCTAVE_MODES.includes(firstOctave)) {
    throw new Error(`firstOctave must be one of ${FIRST_OCTAVE_MODES.map((mode) => JSON.stringify(mode)).join(", ")}; got ${JSON.stringify(firstOctave)}.`);
  }
  const doubled = firstOctave === "double" || (firstOctave === "auto" && Math.max(gray.width, gray.height) < DOUBLE_BELOW);
  const inputBlur = SIGMA_INPUT / (doubled ? 0.5 : 1);
  if (typeof baseSigma !== "number" || !Number.isFinite(baseSigma) || baseSigma <= inputBlur) {
    throw new Error(`baseSigma must be a number above ${inputBlur} for a ${doubled ? "doubled" : "native"} first octave (the photo is assumed blurred by ${SIGMA_INPUT} of its pixels, which is ${inputBlur} samples of the first octave); got ${JSON.stringify(baseSigma)}.`);
  }
  return { maximumFeatures, contrastThreshold, edgeThreshold, rootSift, firstOctave, baseSigma, doubled };
}

// gray: { width, height, data: Uint8Array 0..255 }. Returns { keypoints: [{ x, y, size, angle, response }], descriptors }.
// Options: maximumFeatures 4000, contrastThreshold 0.01 (the DoG, photo scaled to 0..1, must reach contrastThreshold / 3),
// edgeThreshold 20 (principal curvature ratio limit r), rootSift true, firstOctave 'auto' | 'double' | 'native' (auto
// doubles photos whose long side is under 800 px), baseSigma 1.6 (blur of the first level in samples of the first octave:
// 0.8 photo pixels when doubled, the Lowe value; 1.6 photo pixels when native).
export function detectDog(gray, options = {}) {
  const { maximumFeatures, contrastThreshold, edgeThreshold, rootSift, baseSigma, doubled } = resolveDetectorOptions(gray, options);
  const input = gray;
  const firstWidth = doubled ? input.width * 2 : input.width;
  const firstHeight = doubled ? input.height * 2 : input.height;
  const workspace = workspaceFor(firstWidth, firstHeight);
  const firstDelta = doubled ? 0.5 : 1;
  const sigmaZero = baseSigma;
  const sigmaInput = SIGMA_INPUT / firstDelta;
  const levelBase = workspace.levelBuffers[0].subarray(0, firstWidth * firstHeight);
  if (doubled) {
    upsampleDouble(input.data, input.width, input.height, levelBase);
  } else {
    for (let index = 0; index < levelBase.length; index++) {
      levelBase[index] = input.data[index] / 255;
    }
  }
  const baseKernel = gaussianHalfKernel(Math.sqrt(sigmaZero * sigmaZero - sigmaInput * sigmaInput));
  blur(levelBase, levelBase, workspace.temporary, workspace.line, workspace.column, firstWidth, firstHeight, baseKernel);
  const state = {
    options: { sigmaZero, contrastMinimum: contrastThreshold / SCALES_PER_OCTAVE, edgeLimit: ((edgeThreshold + 1) * (edgeThreshold + 1)) / edgeThreshold, rootSift },
    store: growableKeypoints(4096),
    scratch: {
      refined: new Float64Array(4),
      angles: new Float64Array(4),
      orientationHistogram: new Float64Array(ORIENTATION_BINS),
      orientationScratch: new Float64Array(ORIENTATION_BINS),
      descriptorHistogram: new Float64Array(DESCRIPTOR_LENGTH),
    },
  };
  let width = firstWidth;
  let height = firstHeight;
  let delta = firstDelta;
  while (Math.min(width, height) >= MINIMUM_OCTAVE_SIZE) {
    const count = width * height;
    const levels = workspace.levelBuffers.map((buffer) => buffer.subarray(0, count));
    const differences = workspace.differenceBuffers.map((buffer) => buffer.subarray(0, count));
    buildGaussianLevels(workspace, levels, width, height, sigmaZero);
    buildDifferences(levels, differences, count);
    processOctave(workspace, state, { width, height, delta, levels, differences });
    const nextWidth = width >> 1;
    const nextHeight = height >> 1;
    if (Math.min(nextWidth, nextHeight) < MINIMUM_OCTAVE_SIZE) {
      break;
    }
    const sourceLevel = levels[SCALES_PER_OCTAVE];
    const nextBase = workspace.levelBuffers[0];
    for (let y = 0; y < nextHeight; y++) {
      for (let x = 0; x < nextWidth; x++) {
        nextBase[y * nextWidth + x] = sourceLevel[2 * y * width + 2 * x];
      }
    }
    width = nextWidth;
    height = nextHeight;
    delta *= 2;
  }
  const { store } = state;
  const chosen = selectKeypoints(store, maximumFeatures);
  const keypoints = new Array(chosen.length);
  const descriptors = new Uint8Array(chosen.length * DESCRIPTOR_LENGTH);
  for (let rank = 0; rank < chosen.length; rank++) {
    const slot = chosen[rank];
    keypoints[rank] = { x: store.x[slot], y: store.y[slot], size: store.size[slot], angle: store.angle[slot], response: store.response[slot] };
    descriptors.set(store.descriptors.subarray(slot * DESCRIPTOR_LENGTH, (slot + 1) * DESCRIPTOR_LENGTH), rank * DESCRIPTOR_LENGTH);
  }
  return { keypoints, descriptors };
}
