// Follows OpenCV (modules/features2d/src/sift.simd.cpp), Apache License 2.0. See THIRD_PARTY_NOTICES.md.
// SIFT keypoints and descriptors, following OpenCV's sift.simd.cpp step for step (Lowe 2004): the image doubled,
// a Gaussian pyramid of 3 layers per octave, difference-of-Gaussian extrema refined to subpixel, a contrast and an
// edge test, one keypoint per orientation peak, 4 x 4 x 8 descriptors normalized to bytes. Zero dependencies.

const INITIAL_SIGMA = 0.5;
const IMAGE_BORDER = 5;
const MAXIMUM_INTERPOLATION_STEPS = 5;
const ORIENTATION_BINS = 36;
const ORIENTATION_SIGMA_FACTOR = 1.5;
const ORIENTATION_RADIUS = 3 * ORIENTATION_SIGMA_FACTOR;
const ORIENTATION_PEAK_RATIO = 0.8;
const DESCRIPTOR_WIDTH = 4;
const DESCRIPTOR_BINS = 8;
const DESCRIPTOR_SCALE_FACTOR = 3;
const DESCRIPTOR_MAGNITUDE_THRESHOLD = 0.2;
const DESCRIPTOR_INTEGER_FACTOR = 512;
export const DESCRIPTOR_LENGTH = DESCRIPTOR_WIDTH * DESCRIPTOR_WIDTH * DESCRIPTOR_BINS;

function makeImage(width, height, data = new Float32Array(width * height)) {
  return { width, height, data };
}

// Border index as OpenCV's BORDER_REFLECT_101: -1 -> 1, size -> size - 2.
function reflect(index, size) {
  if (size === 1) {
    return 0;
  }
  while (index < 0 || index >= size) {
    index = index < 0 ? -index : 2 * size - 2 - index;
  }
  return index;
}

function gaussianKernel(sigma) {
  const size = Math.round(sigma * 4 * 2 + 1) | 1;
  const half = (size - 1) / 2;
  const kernel = new Float32Array(size);
  let sum = 0;
  for (let index = 0; index < size; index++) {
    kernel[index] = Math.exp(-((index - half) ** 2) / (2 * sigma * sigma));
    sum += kernel[index];
  }
  return kernel.map((value) => value / sum);
}

// Separable Gaussian blur with reflect-101 borders, as cv::GaussianBlur on a float image.
export function gaussianBlur(image, sigma) {
  const kernel = gaussianKernel(sigma);
  const half = (kernel.length - 1) / 2;
  const { width, height, data } = image;
  const horizontal = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let sum = 0;
      if (x >= half && x < width - half) {
        for (let k = 0; k < kernel.length; k++) {
          sum += kernel[k] * data[row + x + k - half];
        }
      } else {
        for (let k = 0; k < kernel.length; k++) {
          sum += kernel[k] * data[row + reflect(x + k - half, width)];
        }
      }
      horizontal[row + x] = sum;
    }
  }
  const output = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const inside = y >= half && y < height - half;
    for (let k = 0; k < kernel.length; k++) {
      const sourceRow = (inside ? y + k - half : reflect(y + k - half, height)) * width;
      const weight = kernel[k];
      const outputRow = y * width;
      for (let x = 0; x < width; x++) {
        output[outputRow + x] += weight * horizontal[sourceRow + x];
      }
    }
  }
  return makeImage(width, height, output);
}

// Bilinear 2x upsampling as cv::resize INTER_LINEAR: source coordinate (x + 0.5) / 2 - 0.5, edges clamped.
function upsampleTwice(image) {
  const { width, height, data } = image;
  const output = makeImage(width * 2, height * 2);
  const taps = (outputIndex, size) => {
    const source = (outputIndex + 0.5) / 2 - 0.5;
    const low = Math.floor(source);
    const fraction = source - low;
    return [Math.min(Math.max(low, 0), size - 1), Math.min(Math.max(low + 1, 0), size - 1), fraction];
  };
  const columnTaps = Array.from({ length: width * 2 }, (_, x) => taps(x, width));
  for (let y = 0; y < height * 2; y++) {
    const [top, bottom, rowFraction] = taps(y, height);
    for (let x = 0; x < width * 2; x++) {
      const [left, right, columnFraction] = columnTaps[x];
      const upper = data[top * width + left] * (1 - columnFraction) + data[top * width + right] * columnFraction;
      const lower = data[bottom * width + left] * (1 - columnFraction) + data[bottom * width + right] * columnFraction;
      output.data[y * width * 2 + x] = upper * (1 - rowFraction) + lower * rowFraction;
    }
  }
  return output;
}

// Every other pixel, as cv::resize INTER_NEAREST to half size.
function downsampleTwice(image) {
  const width = Math.floor(image.width / 2);
  const height = Math.floor(image.height / 2);
  const output = makeImage(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      output.data[y * width + x] = image.data[y * 2 * image.width + x * 2];
    }
  }
  return output;
}

function buildPyramids(base, octaves, layers, sigma) {
  const sigmas = [sigma];
  const step = 2 ** (1 / layers);
  for (let index = 1; index < layers + 3; index++) {
    const previous = step ** (index - 1) * sigma;
    const total = previous * step;
    sigmas.push(Math.sqrt(total * total - previous * previous));
  }
  const gaussians = [];
  const differences = [];
  for (let octave = 0; octave < octaves; octave++) {
    const row = [];
    for (let layer = 0; layer < layers + 3; layer++) {
      if (octave === 0 && layer === 0) {
        row.push(base);
      } else if (layer === 0) {
        row.push(downsampleTwice(gaussians[octave - 1][layers]));
      } else {
        row.push(gaussianBlur(row[layer - 1], sigmas[layer]));
      }
    }
    gaussians.push(row);
    differences.push(row.slice(1).map((image, layer) => {
      const below = row[layer];
      return makeImage(image.width, image.height, image.data.map((value, index) => value - below.data[index]));
    }));
  }
  return { gaussians, differences };
}

// Cramer's rule on the symmetric 3 x 3 Hessian, without allocation: this runs once per candidate extremum.
function solveSymmetric3(dxx, dxy, dxs, dyy, dys, dss, gradient) {
  const cofactorXX = dyy * dss - dys * dys;
  const cofactorXY = dxs * dys - dxy * dss;
  const cofactorXS = dxy * dys - dxs * dyy;
  const determinant = dxx * cofactorXX + dxy * cofactorXY + dxs * cofactorXS;
  if (Math.abs(determinant) < 1e-30) {
    return null;
  }
  const cofactorYY = dxx * dss - dxs * dxs;
  const cofactorYS = dxs * dxy - dxx * dys;
  const cofactorSS = dxx * dyy - dxy * dxy;
  const [gradientX, gradientY, gradientS] = gradient;
  return [
    (cofactorXX * gradientX + cofactorXY * gradientY + cofactorXS * gradientS) / determinant,
    (cofactorXY * gradientX + cofactorYY * gradientY + cofactorYS * gradientS) / determinant,
    (cofactorXS * gradientX + cofactorYS * gradientY + cofactorSS * gradientS) / determinant,
  ];
}

// Subpixel refinement of one extremum (adjustLocalExtrema). Returns null when it drifts out, is too faint or sits
// on an edge.
function refineExtremum(differences, octave, startLayer, startRow, startColumn, settings) {
  const { layers, contrastThreshold, edgeThreshold, sigma } = settings;
  const imageScale = 1 / 255;
  const derivativeScale = imageScale * 0.5;
  const secondScale = imageScale;
  const crossScale = imageScale * 0.25;
  let layer = startLayer;
  let row = startRow;
  let column = startColumn;
  let offset = [0, 0, 0];
  let gradient = [0, 0, 0];
  let step = 0;
  for (; step < MAXIMUM_INTERPOLATION_STEPS; step++) {
    const current = differences[octave][layer];
    const previous = differences[octave][layer - 1].data;
    const next = differences[octave][layer + 1].data;
    const image = current.data;
    const width = current.width;
    const at = (y, x) => y * width + x;
    const centre = image[at(row, column)];
    gradient = [
      (image[at(row, column + 1)] - image[at(row, column - 1)]) * derivativeScale,
      (image[at(row + 1, column)] - image[at(row - 1, column)]) * derivativeScale,
      (next[at(row, column)] - previous[at(row, column)]) * derivativeScale,
    ];
    const twice = centre * 2;
    const dxx = (image[at(row, column + 1)] + image[at(row, column - 1)] - twice) * secondScale;
    const dyy = (image[at(row + 1, column)] + image[at(row - 1, column)] - twice) * secondScale;
    const dss = (next[at(row, column)] + previous[at(row, column)] - twice) * secondScale;
    const dxy = (image[at(row + 1, column + 1)] - image[at(row + 1, column - 1)] - image[at(row - 1, column + 1)] + image[at(row - 1, column - 1)]) * crossScale;
    const dxs = (next[at(row, column + 1)] - next[at(row, column - 1)] - previous[at(row, column + 1)] + previous[at(row, column - 1)]) * crossScale;
    const dys = (next[at(row + 1, column)] - next[at(row - 1, column)] - previous[at(row + 1, column)] + previous[at(row - 1, column)]) * crossScale;
    const solution = solveSymmetric3(dxx, dxy, dxs, dyy, dys, dss, gradient);
    if (!solution) {
      return null;
    }
    offset = solution.map((value) => -value);
    if (Math.abs(offset[0]) < 0.5 && Math.abs(offset[1]) < 0.5 && Math.abs(offset[2]) < 0.5) {
      break;
    }
    if (offset.some((value) => Math.abs(value) > 1e9)) {
      return null;
    }
    column += Math.round(offset[0]);
    row += Math.round(offset[1]);
    layer += Math.round(offset[2]);
    if (layer < 1 || layer > layers || column < IMAGE_BORDER || column >= current.width - IMAGE_BORDER || row < IMAGE_BORDER || row >= current.height - IMAGE_BORDER) {
      return null;
    }
  }
  if (step >= MAXIMUM_INTERPOLATION_STEPS) {
    return null;
  }
  const current = differences[octave][layer];
  const previous = differences[octave][layer - 1].data;
  const next = differences[octave][layer + 1].data;
  const image = current.data;
  const width = current.width;
  const at = (y, x) => y * width + x;
  gradient = [
    (image[at(row, column + 1)] - image[at(row, column - 1)]) * derivativeScale,
    (image[at(row + 1, column)] - image[at(row - 1, column)]) * derivativeScale,
    (next[at(row, column)] - previous[at(row, column)]) * derivativeScale,
  ];
  const contrast = image[at(row, column)] * imageScale + 0.5 * (gradient[0] * offset[0] + gradient[1] * offset[1] + gradient[2] * offset[2]);
  if (Math.abs(contrast) * layers < contrastThreshold) {
    return null;
  }
  const twice = image[at(row, column)] * 2;
  const dxx = (image[at(row, column + 1)] + image[at(row, column - 1)] - twice) * secondScale;
  const dyy = (image[at(row + 1, column)] + image[at(row - 1, column)] - twice) * secondScale;
  const dxy = (image[at(row + 1, column + 1)] - image[at(row + 1, column - 1)] - image[at(row - 1, column + 1)] + image[at(row - 1, column - 1)]) * crossScale;
  const trace = dxx + dyy;
  const determinant = dxx * dyy - dxy * dxy;
  if (determinant <= 0 || trace * trace * edgeThreshold >= (edgeThreshold + 1) ** 2 * determinant) {
    return null;
  }
  return {
    x: (column + offset[0]) * 2 ** octave,
    y: (row + offset[1]) * 2 ** octave,
    octave,
    layer,
    row,
    column,
    size: sigma * 2 ** ((layer + offset[2]) / layers) * 2 ** octave * 2,
    response: Math.abs(contrast),
  };
}

function orientationHistogram(image, centreX, centreY, radius, sigma) {
  const { width, height, data } = image;
  const exponentScale = -1 / (2 * sigma * sigma);
  const raw = new Float64Array(ORIENTATION_BINS);
  for (let i = -radius; i <= radius; i++) {
    const y = centreY + i;
    if (y <= 0 || y >= height - 1) {
      continue;
    }
    for (let j = -radius; j <= radius; j++) {
      const x = centreX + j;
      if (x <= 0 || x >= width - 1) {
        continue;
      }
      const dx = data[y * width + x + 1] - data[y * width + x - 1];
      const dy = data[(y - 1) * width + x] - data[(y + 1) * width + x];
      const weight = Math.exp((i * i + j * j) * exponentScale);
      let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (angle < 0) {
        angle += 360;
      }
      let bin = Math.round((ORIENTATION_BINS / 360) * angle);
      if (bin >= ORIENTATION_BINS) {
        bin -= ORIENTATION_BINS;
      }
      raw[bin] += weight * Math.hypot(dx, dy);
    }
  }
  const histogram = new Float64Array(ORIENTATION_BINS);
  const wrap = (index) => (index + ORIENTATION_BINS) % ORIENTATION_BINS;
  for (let index = 0; index < ORIENTATION_BINS; index++) {
    histogram[index] = (raw[wrap(index - 2)] + raw[wrap(index + 2)]) / 16 + ((raw[wrap(index - 1)] + raw[wrap(index + 1)]) * 4) / 16 + (raw[index] * 6) / 16;
  }
  return histogram;
}

function isExtremum(differences, octave, layer, index, width, value) {
  const planes = [differences[octave][layer - 1].data, differences[octave][layer].data, differences[octave][layer + 1].data];
  for (const plane of planes) {
    for (const rowOffset of [-width, 0, width]) {
      for (const columnOffset of [-1, 0, 1]) {
        const neighbour = plane[index + rowOffset + columnOffset];
        if (value > 0 ? neighbour > value : neighbour < value) {
          return false;
        }
      }
    }
  }
  return true;
}

function findKeypoints(gaussians, differences, settings) {
  const { layers, contrastThreshold } = settings;
  const threshold = Math.floor((0.5 * contrastThreshold / layers) * 255);
  const keypoints = [];
  for (let octave = 0; octave < differences.length; octave++) {
    for (let layer = 1; layer <= layers; layer++) {
      const { width, height, data } = differences[octave][layer];
      for (let row = IMAGE_BORDER; row < height - IMAGE_BORDER; row++) {
        for (let column = IMAGE_BORDER; column < width - IMAGE_BORDER; column++) {
          const index = row * width + column;
          const value = data[index];
          if (!(Math.abs(value) > threshold) || !isExtremum(differences, octave, layer, index, width, value)) {
            continue;
          }
          const keypoint = refineExtremum(differences, octave, layer, row, column, settings);
          if (!keypoint) {
            continue;
          }
          const octaveScale = keypoint.size * 0.5 / 2 ** octave;
          const histogram = orientationHistogram(gaussians[octave][keypoint.layer], keypoint.column, keypoint.row, Math.round(ORIENTATION_RADIUS * octaveScale), ORIENTATION_SIGMA_FACTOR * octaveScale);
          const peak = Math.max(...histogram) * ORIENTATION_PEAK_RATIO;
          for (let bin = 0; bin < ORIENTATION_BINS; bin++) {
            const left = histogram[(bin + ORIENTATION_BINS - 1) % ORIENTATION_BINS];
            const right = histogram[(bin + 1) % ORIENTATION_BINS];
            if (!(histogram[bin] > left && histogram[bin] > right && histogram[bin] >= peak)) {
              continue;
            }
            let interpolated = bin + (0.5 * (left - right)) / (left - 2 * histogram[bin] + right);
            interpolated = interpolated < 0 ? ORIENTATION_BINS + interpolated : interpolated >= ORIENTATION_BINS ? interpolated - ORIENTATION_BINS : interpolated;
            let angle = 360 - (360 / ORIENTATION_BINS) * interpolated;
            if (Math.abs(angle - 360) < 1e-6) {
              angle = 0;
            }
            keypoints.push({ ...keypoint, angle });
          }
        }
      }
    }
  }
  return keypoints;
}

// Keep the strongest count keypoints, plus every keypoint tied with the last one kept (KeyPointsFilter::retainBest).
function retainBest(keypoints, count) {
  if (!(count > 0) || keypoints.length <= count) {
    return keypoints;
  }
  const responses = keypoints.map((keypoint) => keypoint.response).sort((first, second) => second - first);
  const cut = responses[count - 1];
  return keypoints.filter((keypoint) => keypoint.response >= cut);
}

function describe(image, x, y, orientation, scale, output, outputOffset) {
  const { width, height, data } = image;
  const pointX = Math.round(x);
  const pointY = Math.round(y);
  const histogramWidth = DESCRIPTOR_SCALE_FACTOR * scale;
  const radius = Math.min(Math.round(histogramWidth * Math.SQRT2 * (DESCRIPTOR_WIDTH + 1) * 0.5), Math.floor(Math.hypot(width, height)));
  const cosine = Math.cos((orientation * Math.PI) / 180) / histogramWidth;
  const sine = Math.sin((orientation * Math.PI) / 180) / histogramWidth;
  const binsPerDegree = DESCRIPTOR_BINS / 360;
  const exponentScale = -1 / (DESCRIPTOR_WIDTH * DESCRIPTOR_WIDTH * 0.5);
  const histogramRow = DESCRIPTOR_BINS + 2;
  const histogram = new Float64Array((DESCRIPTOR_WIDTH + 2) * (DESCRIPTOR_WIDTH + 2) * histogramRow);
  for (let i = -radius; i <= radius; i++) {
    for (let j = -radius; j <= radius; j++) {
      const rotatedColumn = j * cosine - i * sine;
      const rotatedRow = j * sine + i * cosine;
      const rowBin = rotatedRow + DESCRIPTOR_WIDTH / 2 - 0.5;
      const columnBin = rotatedColumn + DESCRIPTOR_WIDTH / 2 - 0.5;
      const sampleRow = pointY + i;
      const sampleColumn = pointX + j;
      if (!(rowBin > -1 && rowBin < DESCRIPTOR_WIDTH && columnBin > -1 && columnBin < DESCRIPTOR_WIDTH && sampleRow > 0 && sampleRow < height - 1 && sampleColumn > 0 && sampleColumn < width - 1)) {
        continue;
      }
      const dx = data[sampleRow * width + sampleColumn + 1] - data[sampleRow * width + sampleColumn - 1];
      const dy = data[(sampleRow - 1) * width + sampleColumn] - data[(sampleRow + 1) * width + sampleColumn];
      let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (angle < 0) {
        angle += 360;
      }
      const magnitude = Math.hypot(dx, dy) * Math.exp((rotatedColumn * rotatedColumn + rotatedRow * rotatedRow) * exponentScale);
      const orientationBin = (angle - orientation) * binsPerDegree;
      const row0 = Math.floor(rowBin);
      const column0 = Math.floor(columnBin);
      let orientation0 = Math.floor(orientationBin);
      const rowFraction = rowBin - row0;
      const columnFraction = columnBin - column0;
      const orientationFraction = orientationBin - orientation0;
      if (orientation0 < 0) {
        orientation0 += DESCRIPTOR_BINS;
      }
      if (orientation0 >= DESCRIPTOR_BINS) {
        orientation0 -= DESCRIPTOR_BINS;
      }
      const index = ((row0 + 1) * (DESCRIPTOR_WIDTH + 2) + column0 + 1) * histogramRow + orientation0;
      for (const [rowStep, rowWeight] of [[0, 1 - rowFraction], [1, rowFraction]]) {
        for (const [columnStep, columnWeight] of [[0, 1 - columnFraction], [1, columnFraction]]) {
          const base = index + (rowStep * (DESCRIPTOR_WIDTH + 2) + columnStep) * histogramRow;
          const weight = magnitude * rowWeight * columnWeight;
          histogram[base] += weight * (1 - orientationFraction);
          histogram[base + 1] += weight * orientationFraction;
        }
      }
    }
  }
  const descriptor = new Float64Array(DESCRIPTOR_LENGTH);
  for (let i = 0; i < DESCRIPTOR_WIDTH; i++) {
    for (let j = 0; j < DESCRIPTOR_WIDTH; j++) {
      const index = ((i + 1) * (DESCRIPTOR_WIDTH + 2) + j + 1) * histogramRow;
      histogram[index] += histogram[index + DESCRIPTOR_BINS];
      histogram[index + 1] += histogram[index + DESCRIPTOR_BINS + 1];
      for (let k = 0; k < DESCRIPTOR_BINS; k++) {
        descriptor[(i * DESCRIPTOR_WIDTH + j) * DESCRIPTOR_BINS + k] = histogram[index + k];
      }
    }
  }
  const clip = Math.sqrt(descriptor.reduce((sum, value) => sum + value * value, 0)) * DESCRIPTOR_MAGNITUDE_THRESHOLD;
  for (let index = 0; index < DESCRIPTOR_LENGTH; index++) {
    descriptor[index] = Math.min(descriptor[index], clip);
  }
  const scaleToBytes = DESCRIPTOR_INTEGER_FACTOR / Math.max(Math.sqrt(descriptor.reduce((sum, value) => sum + value * value, 0)), 1.1920929e-7);
  for (let index = 0; index < DESCRIPTOR_LENGTH; index++) {
    output[outputOffset + index] = Math.min(255, Math.round(descriptor[index] * scaleToBytes));
  }
}

// gray: { width, height, data } with 0..255 values. Returns keypoints in the input image's pixels and a Uint8Array of
// 128 bytes per keypoint.
export function detectAndDescribe(gray, { maximumFeatures = 0, contrastThreshold = 0.04, edgeThreshold = 10, sigma = 1.6, layers = 3 } = {}) {
  const settings = { layers, contrastThreshold, edgeThreshold, sigma };
  const floatImage = makeImage(gray.width, gray.height, Float32Array.from(gray.data));
  const initialBlur = Math.sqrt(Math.max(sigma * sigma - INITIAL_SIGMA * INITIAL_SIGMA * 4, 0.01));
  const base = gaussianBlur(upsampleTwice(floatImage), initialBlur);
  const octaves = Math.round(Math.log2(Math.min(base.width, base.height)) - 2);
  const { gaussians, differences } = buildPyramids(base, octaves, layers, sigma);
  const found = retainBest(findKeypoints(gaussians, differences, settings), maximumFeatures);
  const descriptors = new Uint8Array(found.length * DESCRIPTOR_LENGTH);
  found.forEach((keypoint, index) => {
    const octaveScale = 1 / 2 ** keypoint.octave;
    const angle = Math.abs(360 - keypoint.angle - 360) < 1e-6 ? 0 : 360 - keypoint.angle;
    describe(gaussians[keypoint.octave][keypoint.layer], keypoint.x * octaveScale, keypoint.y * octaveScale, angle, keypoint.size * octaveScale * 0.5, descriptors, index * DESCRIPTOR_LENGTH);
  });
  // The pyramid starts at the doubled image, so its pixels are half the input's.
  const keypoints = found.map((keypoint) => ({ x: keypoint.x / 2, y: keypoint.y / 2, size: keypoint.size / 2, angle: keypoint.angle, response: keypoint.response }));
  return { keypoints, descriptors };
}
