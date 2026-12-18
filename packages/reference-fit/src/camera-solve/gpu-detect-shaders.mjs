// The fragment shaders of the WebGL2 difference-of-Gaussians detector (gpu-detect.mjs). Each one is a pass of the CPU detector in
// dog-features.mjs, written from the same papers (Lowe 2004, IPOL "Anatomy of SIFT" 2014), with the same formulas in float32.
import { CELLS, DESCRIPTOR_WINDOW, ORIENTATION_BINS, ORIENTATION_CELLS, ORIENTATION_WINDOW } from "./dog-features.mjs";

export const MAXIMUM_KERNEL_TAPS = 32;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

const glFloat = (value) => value.toFixed(1);

// A&S 4.4.49, the same polynomial as fastAtan2 in dog-features.mjs, so the angle does not depend on the driver's atan.
const FAST_ATAN2 = `
float fastAtan2(float y, float x) {
  float absoluteX = abs(x);
  float absoluteY = abs(y);
  float largest = max(absoluteX, absoluteY);
  if (largest == 0.0) { return 0.0; }
  float ratio = min(absoluteX, absoluteY) / largest;
  float squared = ratio * ratio;
  float angle = ratio * (0.999866 + squared * (-0.3302995 + squared * (0.180141 + squared * (-0.085133 + squared * 0.0208351))));
  if (absoluteY > absoluteX) { angle = 1.5707963267948966 - angle; }
  if (x < 0.0) { angle = 3.141592653589793 - angle; }
  return y < 0.0 ? -angle : angle;
}`;

// The three Gaussian levels a keypoint can take its gradients from (image level 1 to 3).
const IMAGE_LEVELS = `
uniform sampler2D level1;
uniform sampler2D level2;
uniform sampler2D level3;
float imageAt(int level, ivec2 position) {
  if (level == 1) { return texelFetch(level1, position, 0).r; }
  if (level == 2) { return texelFetch(level2, position, 0).r; }
  return texelFetch(level3, position, 0).r;
}`;

const DIFFERENCE_LEVELS = `
uniform sampler2D difference0;
uniform sampler2D difference1;
uniform sampler2D difference2;
uniform sampler2D difference3;
uniform sampler2D difference4;
float differenceAt(int level, ivec2 position) {
  if (level == 0) { return texelFetch(difference0, position, 0).r; }
  if (level == 1) { return texelFetch(difference1, position, 0).r; }
  if (level == 2) { return texelFetch(difference2, position, 0).r; }
  if (level == 3) { return texelFetch(difference3, position, 0).r; }
  return texelFetch(difference4, position, 0).r;
}`;

// Stage 0: the photo as floats 0..1, or doubled bilinearly with sample (2i, 2j) equal to photo (i, j) (upsampleDouble).
export const SOURCE_SHADER = `${HEADER}
uniform sampler2D photo;
uniform ivec2 photoSize;
uniform int doubled;
out vec4 result;
float photoAt(ivec2 position) { return texelFetch(photo, position, 0).r; }
void main() {
  ivec2 position = ivec2(gl_FragCoord.xy);
  if (doubled == 0) { result = vec4(photoAt(position), 0.0, 0.0, 1.0); return; }
  ivec2 base = position >> 1;
  ivec2 next = min(base + 1, photoSize - 1);
  float topLeft = photoAt(base);
  float topRight = photoAt(ivec2(next.x, base.y));
  float bottomLeft = photoAt(ivec2(base.x, next.y));
  float bottomRight = photoAt(next);
  bool oddX = (position.x & 1) == 1;
  bool oddY = (position.y & 1) == 1;
  float value = topLeft;
  if (oddX && !oddY) { value = (topLeft + topRight) * 0.5; }
  else if (!oddX && oddY) { value = (topLeft + bottomLeft) * 0.5; }
  else if (oddX && oddY) { value = (topLeft + topRight + bottomLeft + bottomRight) * 0.25; }
  result = vec4(value, 0.0, 0.0, 1.0);
}`;

// Stage 1: one direction of the separable Gaussian blur with mirrored borders (reflectIndex).
export const BLUR_SHADER = `${HEADER}
uniform sampler2D source;
uniform ivec2 size;
uniform ivec2 axis;
uniform int radius;
uniform float weights[${MAXIMUM_KERNEL_TAPS + 1}];
out vec4 result;
int reflectIndex(int index, int count) {
  for (int attempt = 0; attempt < 4; attempt++) {
    if (index < 0) { index = -1 - index; }
    else if (index >= count) { index = 2 * count - 1 - index; }
  }
  return clamp(index, 0, count - 1);
}
float sampleAt(ivec2 position) {
  return texelFetch(source, ivec2(reflectIndex(position.x, size.x), reflectIndex(position.y, size.y)), 0).r;
}
void main() {
  ivec2 position = ivec2(gl_FragCoord.xy);
  float sum = weights[0] * sampleAt(position);
  for (int tap = 1; tap <= radius; tap++) {
    sum += weights[tap] * (sampleAt(position - axis * tap) + sampleAt(position + axis * tap));
  }
  result = vec4(sum, 0.0, 0.0, 1.0);
}`;

// Stage 2: DoG level = next Gaussian level minus this one.
export const DIFFERENCE_SHADER = `${HEADER}
uniform sampler2D upper;
uniform sampler2D lower;
out vec4 result;
void main() {
  ivec2 position = ivec2(gl_FragCoord.xy);
  result = vec4(texelFetch(upper, position, 0).r - texelFetch(lower, position, 0).r, 0.0, 0.0, 1.0);
}`;

// The first level of the next octave: every second sample of this octave's level 3.
export const SUBSAMPLE_SHADER = `${HEADER}
uniform sampler2D source;
out vec4 result;
void main() {
  result = vec4(texelFetch(source, ivec2(gl_FragCoord.xy) * 2, 0).r, 0.0, 0.0, 1.0);
}`;

// Stage 3: the 26-neighbour strict extremum above the pre-threshold. One texel of the RGBA8 target holds 8 neighbouring pixels of
// DoG levels 1, 2 and 3 as the bits of its red, green and blue byte, so the read-back is one byte per pixel and level.
export const FLAGS_SHADER = `${HEADER}
${DIFFERENCE_LEVELS}
uniform ivec2 size;
uniform float preThreshold;
out vec4 result;
bool isExtremum(int level, ivec2 position) {
  float value = differenceAt(level, position);
  if (value < preThreshold && value > -preThreshold) { return false; }
  bool isMaximum = value > 0.0;
  for (int levelOffset = -1; levelOffset <= 1; levelOffset++) {
    for (int rowOffset = -1; rowOffset <= 1; rowOffset++) {
      for (int columnOffset = -1; columnOffset <= 1; columnOffset++) {
        if (levelOffset == 0 && rowOffset == 0 && columnOffset == 0) { continue; }
        float neighbour = differenceAt(level + levelOffset, position + ivec2(columnOffset, rowOffset));
        if (isMaximum ? !(value > neighbour) : !(value < neighbour)) { return false; }
      }
    }
  }
  return true;
}
void main() {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  int bits[3] = int[3](0, 0, 0);
  for (int bit = 0; bit < 8; bit++) {
    ivec2 position = ivec2(texel.x * 8 + bit, texel.y);
    if (position.x < 1 || position.y < 1 || position.x > size.x - 2 || position.y > size.y - 2) { continue; }
    for (int level = 1; level <= 3; level++) {
      if (isExtremum(level, position)) { bits[level - 1] |= 1 << bit; }
    }
  }
  result = vec4(float(bits[0]) / 255.0, float(bits[1]) / 255.0, float(bits[2]) / 255.0, 0.0);
}`;

// Stage 4: refineExtremum of dog-features.mjs, one fragment per candidate. The target holds (x, y, level, value), level -1 when
// the candidate does not stay a strong extremum that is not an edge.
export const REFINE_SHADER = `${HEADER}
${DIFFERENCE_LEVELS}
uniform sampler2D candidates;
uniform ivec2 size;
uniform float contrastMinimum;
uniform float edgeLimit;
out vec4 result;
void main() {
  result = vec4(0.0, 0.0, -1.0, 0.0);
  vec4 candidate = texelFetch(candidates, ivec2(gl_FragCoord.xy), 0);
  if (candidate.z < 0.0) { return; }
  int x = int(candidate.x);
  int y = int(candidate.y);
  int level = int(candidate.z);
  float offsetX = 0.0;
  float offsetY = 0.0;
  float offsetLevel = 0.0;
  float value = 0.0;
  float hessianXX = 0.0;
  float hessianYY = 0.0;
  float hessianXY = 0.0;
  bool converged = false;
  for (int iteration = 0; iteration < 5; iteration++) {
    ivec2 position = ivec2(x, y);
    float centre = differenceAt(level, position);
    float right = differenceAt(level, position + ivec2(1, 0));
    float left = differenceAt(level, position - ivec2(1, 0));
    float below = differenceAt(level, position + ivec2(0, 1));
    float above = differenceAt(level, position - ivec2(0, 1));
    float upperCentre = differenceAt(level + 1, position);
    float lowerCentre = differenceAt(level - 1, position);
    float gradientX = (right - left) * 0.5;
    float gradientY = (below - above) * 0.5;
    float gradientLevel = (upperCentre - lowerCentre) * 0.5;
    hessianXX = right + left - 2.0 * centre;
    hessianYY = below + above - 2.0 * centre;
    float hessianLL = upperCentre + lowerCentre - 2.0 * centre;
    hessianXY = (differenceAt(level, position + ivec2(1, 1)) - differenceAt(level, position + ivec2(-1, 1)) - differenceAt(level, position + ivec2(1, -1)) + differenceAt(level, position + ivec2(-1, -1))) * 0.25;
    float hessianXL = (differenceAt(level + 1, position + ivec2(1, 0)) - differenceAt(level + 1, position - ivec2(1, 0)) - differenceAt(level - 1, position + ivec2(1, 0)) + differenceAt(level - 1, position - ivec2(1, 0))) * 0.25;
    float hessianYL = (differenceAt(level + 1, position + ivec2(0, 1)) - differenceAt(level + 1, position - ivec2(0, 1)) - differenceAt(level - 1, position + ivec2(0, 1)) + differenceAt(level - 1, position - ivec2(0, 1))) * 0.25;
    float cofactorXX = hessianYY * hessianLL - hessianYL * hessianYL;
    float cofactorXY = hessianXL * hessianYL - hessianXY * hessianLL;
    float cofactorXL = hessianXY * hessianYL - hessianYY * hessianXL;
    float determinantValue = hessianXX * cofactorXX + hessianXY * cofactorXY + hessianXL * cofactorXL;
    if (abs(determinantValue) < 1.0e-30) { return; }
    float cofactorYY = hessianXX * hessianLL - hessianXL * hessianXL;
    float cofactorYL = hessianXY * hessianXL - hessianXX * hessianYL;
    float cofactorLL = hessianXX * hessianYY - hessianXY * hessianXY;
    float reciprocal = 1.0 / determinantValue;
    offsetX = -(cofactorXX * gradientX + cofactorXY * gradientY + cofactorXL * gradientLevel) * reciprocal;
    offsetY = -(cofactorXY * gradientX + cofactorYY * gradientY + cofactorYL * gradientLevel) * reciprocal;
    offsetLevel = -(cofactorXL * gradientX + cofactorYL * gradientY + cofactorLL * gradientLevel) * reciprocal;
    value = centre + 0.5 * (gradientX * offsetX + gradientY * offsetY + gradientLevel * offsetLevel);
    if (abs(offsetX) < 0.5 && abs(offsetY) < 0.5 && abs(offsetLevel) < 0.5) { converged = true; break; }
    x += int(floor(offsetX + 0.5));
    y += int(floor(offsetY + 0.5));
    level += int(floor(offsetLevel + 0.5));
    if (x < 1 || y < 1 || x > size.x - 2 || y > size.y - 2 || level < 1 || level > 3) { return; }
  }
  if (!converged || abs(value) < contrastMinimum) { return; }
  float trace = hessianXX + hessianYY;
  float spatialDeterminant = hessianXX * hessianYY - hessianXY * hessianXY;
  if (spatialDeterminant <= 0.0 || trace * trace >= edgeLimit * spatialDeterminant) { return; }
  result = vec4(float(x) + offsetX, float(y) + offsetY, float(level) + offsetLevel, value);
}`;

// Stage 5, first half: the raw 36-bin gradient orientation histogram of one keypoint, 4 bins per fragment (bins 4g to 4g + 3 for
// the fragment in column g). The entry texture holds (x, y, sigma, image level) per row. The smoothing and the peaks stay on the CPU.
export const ORIENTATION_SHADER = `${HEADER}
${IMAGE_LEVELS}
${FAST_ATAN2}
uniform sampler2D entries;
out vec4 result;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 entry = texelFetch(entries, ivec2(0, at.y), 0);
  float keypointX = entry.x;
  float keypointY = entry.y;
  int level = int(entry.w);
  float windowSigma = ${glFloat(ORIENTATION_WINDOW)} * entry.z;
  int radius = int(ceil(3.0 * windowSigma));
  int centreX = int(floor(keypointX + 0.5));
  int centreY = int(floor(keypointY + 0.5));
  float denominator = 1.0 / (2.0 * windowSigma * windowSigma);
  float binScale = ${glFloat(ORIENTATION_BINS)} / 6.283185307179586;
  int firstBin = at.x * 4;
  vec4 histogram = vec4(0.0);
  for (int row = -radius; row <= radius; row++) {
    float deltaY = float(centreY + row) - keypointY;
    float rowWeight = exp(-deltaY * deltaY * denominator);
    for (int column = -radius; column <= radius; column++) {
      float deltaX = float(centreX + column) - keypointX;
      ivec2 position = ivec2(centreX + column, centreY + row);
      float gradientX = (imageAt(level, position + ivec2(1, 0)) - imageAt(level, position - ivec2(1, 0))) * 0.5;
      float gradientY = (imageAt(level, position + ivec2(0, 1)) - imageAt(level, position - ivec2(0, 1))) * 0.5;
      float magnitude = sqrt(gradientX * gradientX + gradientY * gradientY) * rowWeight * exp(-deltaX * deltaX * denominator);
      float bin = fastAtan2(gradientY, gradientX) * binScale;
      if (bin < 0.0) { bin += ${glFloat(ORIENTATION_BINS)}; }
      int lowBin = int(floor(bin));
      float fraction = bin - float(lowBin);
      if (lowBin >= ${ORIENTATION_BINS}) { lowBin = 0; }
      int highBin = lowBin + 1 == ${ORIENTATION_BINS} ? 0 : lowBin + 1;
      for (int offset = 0; offset < 4; offset++) {
        if (firstBin + offset == lowBin) { histogram[offset] += magnitude * (1.0 - fraction); }
        if (firstBin + offset == highBin) { histogram[offset] += magnitude * fraction; }
      }
    }
  }
  result = histogram;
}`;

// Stage 6, first half: the 4 x 4 x 8 histogram of one keypoint orientation, one fragment per cell (column = cell, row = entry) with
// the 8 orientation bins in two targets. Only the pixels that vote into the cell are visited. The entry texture holds (x, y, sigma,
// image level) in its first column and (angle, ...) in its second. Clipping, normalising and quantising stay on the CPU.
export const DESCRIPTOR_SHADER = `${HEADER}
${IMAGE_LEVELS}
${FAST_ATAN2}
uniform sampler2D entries;
layout(location = 0) out vec4 firstBins;
layout(location = 1) out vec4 secondBins;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 entry = texelFetch(entries, ivec2(0, at.y), 0);
  float angle = texelFetch(entries, ivec2(1, at.y), 0).x;
  float keypointX = entry.x;
  float keypointY = entry.y;
  float sigma = entry.z;
  int level = int(entry.w);
  int cellColumn = at.x & ${CELLS - 1};
  int cellRow = at.x >> 2;
  float cellSize = 2.0 * ${glFloat(DESCRIPTOR_WINDOW)} * sigma / ${glFloat(CELLS)};
  float inverseCell = 1.0 / cellSize;
  float cellOffset = ${glFloat((CELLS - 1) / 2)};
  float cosine = cos(angle);
  float sine = sin(angle);
  float cellU = (float(cellColumn) - cellOffset) * cellSize;
  float cellV = (float(cellRow) - cellOffset) * cellSize;
  float centreX = keypointX + cosine * cellU - sine * cellV;
  float centreY = keypointY + sine * cellU + cosine * cellV;
  float reach = cellSize * (abs(cosine) + abs(sine));
  float windowSigma = ${glFloat(DESCRIPTOR_WINDOW)} * sigma;
  float denominator = 1.0 / (2.0 * windowSigma * windowSigma);
  float binScale = ${glFloat(ORIENTATION_CELLS)} / 6.283185307179586;
  float histogram[${ORIENTATION_CELLS}];
  for (int bin = 0; bin < ${ORIENTATION_CELLS}; bin++) { histogram[bin] = 0.0; }
  for (int pixelY = int(floor(centreY - reach)); pixelY <= int(ceil(centreY + reach)); pixelY++) {
    for (int pixelX = int(floor(centreX - reach)); pixelX <= int(ceil(centreX + reach)); pixelX++) {
      float deltaX = float(pixelX) - keypointX;
      float deltaY = float(pixelY) - keypointY;
      float cellX = (cosine * deltaX + sine * deltaY) * inverseCell + cellOffset;
      float cellY = (-sine * deltaX + cosine * deltaY) * inverseCell + cellOffset;
      if (cellX <= -1.0 || cellX >= ${glFloat(CELLS)} || cellY <= -1.0 || cellY >= ${glFloat(CELLS)}) { continue; }
      float lowCellX = floor(cellX);
      float lowCellY = floor(cellY);
      float cellFractionX = cellX - lowCellX;
      float cellFractionY = cellY - lowCellY;
      float column = float(cellColumn);
      float row = float(cellRow);
      float weightX = column == lowCellX ? 1.0 - cellFractionX : (column == lowCellX + 1.0 ? cellFractionX : 0.0);
      float weightY = row == lowCellY ? 1.0 - cellFractionY : (row == lowCellY + 1.0 ? cellFractionY : 0.0);
      if (weightX * weightY <= 0.0) { continue; }
      ivec2 position = ivec2(pixelX, pixelY);
      float gradientX = (imageAt(level, position + ivec2(1, 0)) - imageAt(level, position - ivec2(1, 0))) * 0.5;
      float gradientY = (imageAt(level, position + ivec2(0, 1)) - imageAt(level, position - ivec2(0, 1))) * 0.5;
      float magnitude = sqrt(gradientX * gradientX + gradientY * gradientY) * exp(-deltaY * deltaY * denominator) * exp(-deltaX * deltaX * denominator);
      float orientation = (fastAtan2(gradientY, gradientX) - angle) * binScale;
      orientation -= ${glFloat(ORIENTATION_CELLS)} * floor(orientation / ${glFloat(ORIENTATION_CELLS)});
      if (orientation >= ${glFloat(ORIENTATION_CELLS)}) { orientation -= ${glFloat(ORIENTATION_CELLS)}; }
      int lowOrientation = int(floor(orientation));
      float orientationFraction = orientation - float(lowOrientation);
      int highOrientation = lowOrientation + 1 == ${ORIENTATION_CELLS} ? 0 : lowOrientation + 1;
      float weight = magnitude * weightX * weightY;
      histogram[lowOrientation] += weight * (1.0 - orientationFraction);
      histogram[highOrientation] += weight * orientationFraction;
    }
  }
  firstBins = vec4(histogram[0], histogram[1], histogram[2], histogram[3]);
  secondBins = vec4(histogram[4], histogram[5], histogram[6], histogram[7]);
}`;
