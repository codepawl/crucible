// The WGSL compute shaders of the WebGPU difference-of-Gaussians detector (detect.mjs). Each one is a pass of the CPU detector in
// dog-features.mjs, written from the same papers (Lowe 2004, IPOL "Anatomy of SIFT" 2014), with the same formulas in float32.
// Binding 0 is always the parameter block (a uniform picked by a dynamic offset), the other bindings are storage buffers.
// Images are flat arrays of f32: an octave's Gaussian levels are 6 planes after each other, its differences 5 planes.
import { CELLS, DESCRIPTOR_WINDOW, ORIENTATION_BINS, ORIENTATION_CELLS, ORIENTATION_WINDOW } from "../camera-solve/dog-features.mjs";

export const MAXIMUM_KERNEL_TAPS = 32;
export const HORIZONTAL_TILE = 128;
export const VERTICAL_TILE_COLUMNS = 32;
export const VERTICAL_TILE_ROWS = 8;
export const SOURCE_TILE = 16;
export const FLAG_WORD_BITS = 32;
export const ORIENTATION_THREADS = 64;
export const DESCRIPTOR_THREADS = CELLS * CELLS * ORIENTATION_CELLS;
export const REFINE_THREADS = 64;

const wgslFloat = (value) => (Number.isInteger(value) ? value.toFixed(1) : String(value));

// A&S 4.4.49, the same polynomial as fastAtan2 in dog-features.mjs, so the angle does not depend on the driver's atan.
const FAST_ATAN2 = `
fn fastAtan2(y: f32, x: f32) -> f32 {
  let absoluteX = abs(x);
  let absoluteY = abs(y);
  let largest = max(absoluteX, absoluteY);
  if (largest == 0.0) { return 0.0; }
  let ratio = min(absoluteX, absoluteY) / largest;
  let squared = ratio * ratio;
  var angle = ratio * (0.999866 + squared * (-0.3302995 + squared * (0.180141 + squared * (-0.085133 + squared * 0.0208351))));
  if (absoluteY > absoluteX) { angle = 1.5707963267948966 - angle; }
  if (x < 0.0) { angle = 3.141592653589793 - angle; }
  return select(angle, -angle, y < 0.0);
}`;

const REFLECT_INDEX = `
fn reflectIndex(index: i32, count: i32) -> i32 {
  var reflected = index;
  for (var attempt = 0; attempt < 4; attempt++) {
    if (reflected < 0) { reflected = -1 - reflected; }
    else if (reflected >= count) { reflected = 2 * count - 1 - reflected; }
  }
  return clamp(reflected, 0, count - 1);
}`;

// Stage 0: the photo (one byte per pixel, packed four to a word) as floats 0..1, or doubled bilinearly with sample (2i, 2j) equal
// to photo (i, j) (upsampleDouble).
export const SOURCE_SHADER = `
struct Params { width: u32, height: u32, photoWidth: u32, photoHeight: u32, doubled: u32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> photo: array<u32>;
@group(0) @binding(2) var<storage, read_write> staged: array<f32>;
fn photoAt(x: u32, y: u32) -> f32 {
  let index = y * params.photoWidth + x;
  return f32((photo[index >> 2u] >> ((index & 3u) * 8u)) & 255u) / 255.0;
}
@compute @workgroup_size(${SOURCE_TILE}, ${SOURCE_TILE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.width || id.y >= params.height) { return; }
  var value = 0.0;
  if (params.doubled == 0u) {
    value = photoAt(id.x, id.y);
  } else {
    let baseX = id.x >> 1u;
    let baseY = id.y >> 1u;
    let nextX = min(baseX + 1u, params.photoWidth - 1u);
    let nextY = min(baseY + 1u, params.photoHeight - 1u);
    let topLeft = photoAt(baseX, baseY);
    let topRight = photoAt(nextX, baseY);
    let bottomLeft = photoAt(baseX, nextY);
    let bottomRight = photoAt(nextX, nextY);
    let oddX = (id.x & 1u) == 1u;
    let oddY = (id.y & 1u) == 1u;
    value = topLeft;
    if (oddX && !oddY) { value = (topLeft + topRight) * 0.5; }
    else if (!oddX && oddY) { value = (topLeft + bottomLeft) * 0.5; }
    else if (oddX && oddY) { value = (topLeft + topRight + bottomLeft + bottomRight) * 0.25; }
  }
  staged[id.y * params.width + id.x] = value;
}`;

// Stage 1: the separable Gaussian blur with mirrored borders. Each workgroup loads its tile and the kernel's reach into workgroup
// memory once and every thread sums from there. The kernel is a half kernel (taps 0..radius) in `weights` from weightsOffset.
const BLUR_COMMON = `
struct Params { width: u32, height: u32, radius: u32, sourceOffset: u32, destinationOffset: u32, weightsOffset: u32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> source: array<f32>;
@group(0) @binding(2) var<storage, read_write> destination: array<f32>;
@group(0) @binding(3) var<storage, read> weights: array<f32>;
${REFLECT_INDEX}`;

export const BLUR_SHADER = `${BLUR_COMMON}
var<workgroup> rowTile: array<f32, ${HORIZONTAL_TILE + 2 * MAXIMUM_KERNEL_TAPS}>;
var<workgroup> columnTile: array<f32, ${(VERTICAL_TILE_ROWS + 2 * MAXIMUM_KERNEL_TAPS) * VERTICAL_TILE_COLUMNS}>;

@compute @workgroup_size(${HORIZONTAL_TILE})
fn horizontal(@builtin(local_invocation_id) localId: vec3<u32>, @builtin(workgroup_id) groupId: vec3<u32>) {
  let row = groupId.y;
  let startX = i32(groupId.x * ${HORIZONTAL_TILE}u);
  let radius = i32(params.radius);
  let width = i32(params.width);
  for (var i = localId.x; i < ${HORIZONTAL_TILE}u + 2u * params.radius; i += ${HORIZONTAL_TILE}u) {
    let sampleX = reflectIndex(startX - radius + i32(i), width);
    rowTile[i] = source[params.sourceOffset + row * params.width + u32(sampleX)];
  }
  workgroupBarrier();
  let x = groupId.x * ${HORIZONTAL_TILE}u + localId.x;
  if (x >= params.width) { return; }
  let centre = localId.x + params.radius;
  var sum = weights[params.weightsOffset] * rowTile[centre];
  for (var tap = 1u; tap <= params.radius; tap++) {
    sum += weights[params.weightsOffset + tap] * (rowTile[centre - tap] + rowTile[centre + tap]);
  }
  destination[params.destinationOffset + row * params.width + x] = sum;
}

@compute @workgroup_size(${VERTICAL_TILE_COLUMNS}, ${VERTICAL_TILE_ROWS})
fn vertical(@builtin(local_invocation_id) localId: vec3<u32>, @builtin(workgroup_id) groupId: vec3<u32>) {
  let column = groupId.x * ${VERTICAL_TILE_COLUMNS}u + localId.x;
  let startY = i32(groupId.y * ${VERTICAL_TILE_ROWS}u);
  let radius = i32(params.radius);
  let height = i32(params.height);
  for (var i = localId.y; i < ${VERTICAL_TILE_ROWS}u + 2u * params.radius; i += ${VERTICAL_TILE_ROWS}u) {
    var value = 0.0;
    if (column < params.width) {
      let sampleY = reflectIndex(startY - radius + i32(i), height);
      value = source[params.sourceOffset + u32(sampleY) * params.width + column];
    }
    columnTile[i * ${VERTICAL_TILE_COLUMNS}u + localId.x] = value;
  }
  workgroupBarrier();
  let y = groupId.y * ${VERTICAL_TILE_ROWS}u + localId.y;
  if (column >= params.width || y >= params.height) { return; }
  let centre = localId.y + params.radius;
  var sum = weights[params.weightsOffset] * columnTile[centre * ${VERTICAL_TILE_COLUMNS}u + localId.x];
  for (var tap = 1u; tap <= params.radius; tap++) {
    sum += weights[params.weightsOffset + tap] * (columnTile[(centre - tap) * ${VERTICAL_TILE_COLUMNS}u + localId.x] + columnTile[(centre + tap) * ${VERTICAL_TILE_COLUMNS}u + localId.x]);
  }
  destination[params.destinationOffset + y * params.width + column] = sum;
}`;

// The first level of the next octave: every second sample of this octave's level 3 (sourceOffset points at that plane).
export const SUBSAMPLE_SHADER = `
struct Params { width: u32, height: u32, sourceWidth: u32, sourceOffset: u32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> source: array<f32>;
@group(0) @binding(2) var<storage, read_write> destination: array<f32>;
@compute @workgroup_size(${SOURCE_TILE}, ${SOURCE_TILE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.width || id.y >= params.height) { return; }
  destination[id.y * params.width + id.x] = source[params.sourceOffset + (id.y * 2u) * params.sourceWidth + id.x * 2u];
}`;

// Stage 2: DoG level = next Gaussian level minus this one, all 5 planes in one pass.
export const DIFFERENCE_SHADER = `
struct Params { width: u32, height: u32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> levels: array<f32>;
@group(0) @binding(2) var<storage, read_write> differences: array<f32>;
@compute @workgroup_size(${SOURCE_TILE}, ${SOURCE_TILE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.width || id.y >= params.height) { return; }
  let plane = params.width * params.height;
  let index = id.y * params.width + id.x;
  for (var level = 0u; level < 5u; level++) {
    differences[level * plane + index] = levels[(level + 1u) * plane + index] - levels[level * plane + index];
  }
}`;

// Stage 3: the 26-neighbour strict extremum above the pre-threshold. One bit per pixel and level (levels 1 to 3), 32 pixels of a row
// to a word, so the read-back is a bit per pixel and level. The words start at flagOffset: level, then row, then word.
export const FLAGS_SHADER = `
struct Params { width: u32, height: u32, wordsPerRow: u32, flagOffset: u32, preThreshold: f32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> differences: array<f32>;
@group(0) @binding(2) var<storage, read_write> flags: array<atomic<u32>>;
fn isExtremum(level: i32, x: i32, y: i32) -> bool {
  let width = i32(params.width);
  let plane = width * i32(params.height);
  let centreIndex = y * width + x;
  let value = differences[level * plane + centreIndex];
  if (value < params.preThreshold && value > -params.preThreshold) { return false; }
  let isMaximum = value > 0.0;
  for (var levelOffset = -1; levelOffset <= 1; levelOffset++) {
    let planeStart = (level + levelOffset) * plane + centreIndex;
    for (var rowOffset = -1; rowOffset <= 1; rowOffset++) {
      for (var columnOffset = -1; columnOffset <= 1; columnOffset++) {
        if (levelOffset == 0 && rowOffset == 0 && columnOffset == 0) { continue; }
        let neighbour = differences[planeStart + rowOffset * width + columnOffset];
        if (isMaximum) {
          if (!(value > neighbour)) { return false; }
        } else if (!(value < neighbour)) { return false; }
      }
    }
  }
  return true;
}
@compute @workgroup_size(${SOURCE_TILE}, ${SOURCE_TILE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let x = i32(id.x);
  let y = i32(id.y);
  if (x < 1 || y < 1 || x > i32(params.width) - 2 || y > i32(params.height) - 2) { return; }
  for (var level = 1; level <= 3; level++) {
    if (isExtremum(level, x, y)) {
      let word = params.flagOffset + (u32(level - 1) * params.height + id.y) * params.wordsPerRow + (id.x / ${FLAG_WORD_BITS}u);
      atomicOr(&flags[word], 1u << (id.x % ${FLAG_WORD_BITS}u));
    }
  }
}`;

// Stage 4: refineExtremum of dog-features.mjs, one thread per candidate. The target holds (x, y, level, value), level -1 when the
// candidate does not stay a strong extremum that is not an edge. Candidates are (x, y, level, 0) as unsigned integers.
export const REFINE_SHADER = `
struct Params { width: u32, height: u32, candidateStart: u32, candidateCount: u32, contrastMinimum: f32, edgeLimit: f32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> differences: array<f32>;
@group(0) @binding(2) var<storage, read> candidates: array<vec4<u32>>;
@group(0) @binding(3) var<storage, read_write> refined: array<vec4<f32>>;
fn differenceAt(level: i32, x: i32, y: i32) -> f32 {
  let width = i32(params.width);
  return differences[level * width * i32(params.height) + y * width + x];
}
@compute @workgroup_size(${REFINE_THREADS})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.candidateCount) { return; }
  let slot = params.candidateStart + id.x;
  refined[slot] = vec4<f32>(0.0, 0.0, -1.0, 0.0);
  let candidate = candidates[slot];
  var x = i32(candidate.x);
  var y = i32(candidate.y);
  var level = i32(candidate.z);
  var offsetX = 0.0;
  var offsetY = 0.0;
  var offsetLevel = 0.0;
  var value = 0.0;
  var hessianXX = 0.0;
  var hessianYY = 0.0;
  var hessianXY = 0.0;
  var converged = false;
  for (var iteration = 0; iteration < 5; iteration++) {
    let centre = differenceAt(level, x, y);
    let right = differenceAt(level, x + 1, y);
    let left = differenceAt(level, x - 1, y);
    let below = differenceAt(level, x, y + 1);
    let above = differenceAt(level, x, y - 1);
    let upperCentre = differenceAt(level + 1, x, y);
    let lowerCentre = differenceAt(level - 1, x, y);
    let gradientX = (right - left) * 0.5;
    let gradientY = (below - above) * 0.5;
    let gradientLevel = (upperCentre - lowerCentre) * 0.5;
    hessianXX = right + left - 2.0 * centre;
    hessianYY = below + above - 2.0 * centre;
    let hessianLL = upperCentre + lowerCentre - 2.0 * centre;
    hessianXY = (differenceAt(level, x + 1, y + 1) - differenceAt(level, x - 1, y + 1) - differenceAt(level, x + 1, y - 1) + differenceAt(level, x - 1, y - 1)) * 0.25;
    let hessianXL = (differenceAt(level + 1, x + 1, y) - differenceAt(level + 1, x - 1, y) - differenceAt(level - 1, x + 1, y) + differenceAt(level - 1, x - 1, y)) * 0.25;
    let hessianYL = (differenceAt(level + 1, x, y + 1) - differenceAt(level + 1, x, y - 1) - differenceAt(level - 1, x, y + 1) + differenceAt(level - 1, x, y - 1)) * 0.25;
    let cofactorXX = hessianYY * hessianLL - hessianYL * hessianYL;
    let cofactorXY = hessianXL * hessianYL - hessianXY * hessianLL;
    let cofactorXL = hessianXY * hessianYL - hessianYY * hessianXL;
    let determinantValue = hessianXX * cofactorXX + hessianXY * cofactorXY + hessianXL * cofactorXL;
    if (abs(determinantValue) < 1.0e-30) { return; }
    let cofactorYY = hessianXX * hessianLL - hessianXL * hessianXL;
    let cofactorYL = hessianXY * hessianXL - hessianXX * hessianYL;
    let cofactorLL = hessianXX * hessianYY - hessianXY * hessianXY;
    let reciprocal = 1.0 / determinantValue;
    offsetX = -(cofactorXX * gradientX + cofactorXY * gradientY + cofactorXL * gradientLevel) * reciprocal;
    offsetY = -(cofactorXY * gradientX + cofactorYY * gradientY + cofactorYL * gradientLevel) * reciprocal;
    offsetLevel = -(cofactorXL * gradientX + cofactorYL * gradientY + cofactorLL * gradientLevel) * reciprocal;
    value = centre + 0.5 * (gradientX * offsetX + gradientY * offsetY + gradientLevel * offsetLevel);
    if (abs(offsetX) < 0.5 && abs(offsetY) < 0.5 && abs(offsetLevel) < 0.5) { converged = true; break; }
    x += i32(floor(offsetX + 0.5));
    y += i32(floor(offsetY + 0.5));
    level += i32(floor(offsetLevel + 0.5));
    if (x < 1 || y < 1 || x > i32(params.width) - 2 || y > i32(params.height) - 2 || level < 1 || level > 3) { return; }
  }
  if (!converged || abs(value) < params.contrastMinimum) { return; }
  let trace = hessianXX + hessianYY;
  let spatialDeterminant = hessianXX * hessianYY - hessianXY * hessianXY;
  if (spatialDeterminant <= 0.0 || trace * trace >= params.edgeLimit * spatialDeterminant) { return; }
  refined[slot] = vec4<f32>(f32(x) + offsetX, f32(y) + offsetY, f32(level) + offsetLevel, value);
}`;

const IMAGE_LEVELS = `
fn gradientAt(plane: u32, x: i32, y: i32) -> vec2<f32> {
  let width = i32(params.width);
  let at = i32(plane) + y * width + x;
  return vec2<f32>((levels[at + 1] - levels[at - 1]) * 0.5, (levels[at + width] - levels[at - width]) * 0.5);
}`;

// Stage 5, first half: the raw 36-bin gradient orientation histogram of one keypoint. One workgroup per keypoint: every thread
// walks a share of the window into a histogram of its own in workgroup memory, then 36 threads add the 64 copies in a fixed
// order, so the result does not depend on scheduling. The smoothing and the peaks stay on the CPU.
// entries: (x, y, sigma, image level) per keypoint; the entry of this workgroup is entryStart + its index.
const ORIENTATION_STRIDE = ORIENTATION_BINS + 1;
export const ORIENTATION_SHADER = `
struct Params { width: u32, height: u32, entryStart: u32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> levels: array<f32>;
@group(0) @binding(2) var<storage, read> entries: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> histograms: array<f32>;
${IMAGE_LEVELS}
${FAST_ATAN2}
var<workgroup> partial: array<f32, ${ORIENTATION_THREADS * ORIENTATION_STRIDE}>;
@compute @workgroup_size(${ORIENTATION_THREADS})
fn main(@builtin(local_invocation_id) localId: vec3<u32>, @builtin(workgroup_id) groupId: vec3<u32>) {
  let entryIndex = params.entryStart + groupId.x;
  let entry = entries[entryIndex];
  for (var i = localId.x; i < ${ORIENTATION_THREADS * ORIENTATION_STRIDE}u; i += ${ORIENTATION_THREADS}u) { partial[i] = 0.0; }
  workgroupBarrier();
  let keypointX = entry.x;
  let keypointY = entry.y;
  let plane = u32(entry.w) * params.width * params.height;
  let windowSigma = ${wgslFloat(ORIENTATION_WINDOW)} * entry.z;
  let radius = i32(ceil(3.0 * windowSigma));
  let centreX = i32(floor(keypointX + 0.5));
  let centreY = i32(floor(keypointY + 0.5));
  let side = u32(2 * radius + 1);
  let denominator = 1.0 / (2.0 * windowSigma * windowSigma);
  let binScale = ${wgslFloat(ORIENTATION_BINS)} / 6.283185307179586;
  let own = localId.x * ${ORIENTATION_STRIDE}u;
  for (var pixel = localId.x; pixel < side * side; pixel += ${ORIENTATION_THREADS}u) {
    let row = i32(pixel / side) - radius;
    let column = i32(pixel % side) - radius;
    let deltaY = f32(centreY + row) - keypointY;
    let deltaX = f32(centreX + column) - keypointX;
    let gradient = gradientAt(plane, centreX + column, centreY + row);
    let magnitude = sqrt(gradient.x * gradient.x + gradient.y * gradient.y) * exp(-deltaY * deltaY * denominator) * exp(-deltaX * deltaX * denominator);
    var bin = fastAtan2(gradient.y, gradient.x) * binScale;
    if (bin < 0.0) { bin += ${wgslFloat(ORIENTATION_BINS)}; }
    var lowBin = u32(floor(bin));
    let fraction = bin - f32(lowBin);
    if (lowBin >= ${ORIENTATION_BINS}u) { lowBin = 0u; }
    let highBin = select(lowBin + 1u, 0u, lowBin + 1u == ${ORIENTATION_BINS}u);
    partial[own + lowBin] += magnitude * (1.0 - fraction);
    partial[own + highBin] += magnitude * fraction;
  }
  workgroupBarrier();
  if (localId.x < ${ORIENTATION_BINS}u) {
    var sum = 0.0;
    for (var thread = 0u; thread < ${ORIENTATION_THREADS}u; thread++) { sum += partial[thread * ${ORIENTATION_STRIDE}u + localId.x]; }
    histograms[entryIndex * ${ORIENTATION_BINS}u + localId.x] = sum;
  }
}`;

// Stage 6, first half: the 4 x 4 x 8 histogram of one keypoint orientation. One workgroup per orientation with a group of 8 threads
// per cell: the cell's pixels are shared among the 8 and the 8 partial histograms are added in a fixed order. Only the pixels that
// vote into the cell are visited. entries: (x, y, sigma, image level) then (angle, 0, 0, 0) per orientation. Clipping,
// normalising and quantising stay on the CPU.
const LANES = ORIENTATION_CELLS;
export const DESCRIPTOR_SHADER = `
struct Params { width: u32, height: u32, entryStart: u32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> levels: array<f32>;
@group(0) @binding(2) var<storage, read> entries: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> descriptors: array<f32>;
${IMAGE_LEVELS}
${FAST_ATAN2}
var<workgroup> partial: array<f32, ${DESCRIPTOR_THREADS * ORIENTATION_CELLS}>;
@compute @workgroup_size(${DESCRIPTOR_THREADS})
fn main(@builtin(local_invocation_id) localId: vec3<u32>, @builtin(workgroup_id) groupId: vec3<u32>) {
  let entryIndex = params.entryStart + groupId.x;
  let entry = entries[entryIndex * 2u];
  let angle = entries[entryIndex * 2u + 1u].x;
  let keypointX = entry.x;
  let keypointY = entry.y;
  let sigma = entry.z;
  let plane = u32(entry.w) * params.width * params.height;
  let cell = localId.x / ${LANES}u;
  let lane = localId.x % ${LANES}u;
  let cellColumn = cell & ${CELLS - 1}u;
  let cellRow = cell >> 2u;
  let cellSize = 2.0 * ${wgslFloat(DESCRIPTOR_WINDOW)} * sigma / ${wgslFloat(CELLS)};
  let inverseCell = 1.0 / cellSize;
  let cellOffset = ${wgslFloat((CELLS - 1) / 2)};
  let cosine = cos(angle);
  let sine = sin(angle);
  let cellU = (f32(cellColumn) - cellOffset) * cellSize;
  let cellV = (f32(cellRow) - cellOffset) * cellSize;
  let centreX = keypointX + cosine * cellU - sine * cellV;
  let centreY = keypointY + sine * cellU + cosine * cellV;
  let reach = cellSize * (abs(cosine) + abs(sine));
  let windowSigma = ${wgslFloat(DESCRIPTOR_WINDOW)} * sigma;
  let denominator = 1.0 / (2.0 * windowSigma * windowSigma);
  let binScale = ${wgslFloat(ORIENTATION_CELLS)} / 6.283185307179586;
  var histogram: array<f32, ${ORIENTATION_CELLS}>;
  for (var bin = 0u; bin < ${ORIENTATION_CELLS}u; bin++) { histogram[bin] = 0.0; }
  let firstX = i32(floor(centreX - reach));
  let firstY = i32(floor(centreY - reach));
  let columns = i32(ceil(centreX + reach)) - firstX + 1;
  let total = columns * (i32(ceil(centreY + reach)) - firstY + 1);
  for (var visit = i32(lane); visit < total; visit += ${LANES}) {
    let pixelX = firstX + visit % columns;
    let pixelY = firstY + visit / columns;
    let deltaX = f32(pixelX) - keypointX;
    let deltaY = f32(pixelY) - keypointY;
    let cellX = (cosine * deltaX + sine * deltaY) * inverseCell + cellOffset;
    let cellY = (-sine * deltaX + cosine * deltaY) * inverseCell + cellOffset;
    if (cellX <= -1.0 || cellX >= ${wgslFloat(CELLS)} || cellY <= -1.0 || cellY >= ${wgslFloat(CELLS)}) { continue; }
    let lowCellX = floor(cellX);
    let lowCellY = floor(cellY);
    let cellFractionX = cellX - lowCellX;
    let cellFractionY = cellY - lowCellY;
    let column = f32(cellColumn);
    let row = f32(cellRow);
    let weightX = select(select(0.0, cellFractionX, column == lowCellX + 1.0), 1.0 - cellFractionX, column == lowCellX);
    let weightY = select(select(0.0, cellFractionY, row == lowCellY + 1.0), 1.0 - cellFractionY, row == lowCellY);
    if (weightX * weightY <= 0.0) { continue; }
    let gradient = gradientAt(plane, pixelX, pixelY);
    let magnitude = sqrt(gradient.x * gradient.x + gradient.y * gradient.y) * exp(-deltaY * deltaY * denominator) * exp(-deltaX * deltaX * denominator);
    var orientation = (fastAtan2(gradient.y, gradient.x) - angle) * binScale;
    orientation -= ${wgslFloat(ORIENTATION_CELLS)} * floor(orientation / ${wgslFloat(ORIENTATION_CELLS)});
    if (orientation >= ${wgslFloat(ORIENTATION_CELLS)}) { orientation -= ${wgslFloat(ORIENTATION_CELLS)}; }
    let lowOrientation = u32(floor(orientation));
    let orientationFraction = orientation - f32(lowOrientation);
    let highOrientation = select(lowOrientation + 1u, 0u, lowOrientation + 1u == ${ORIENTATION_CELLS}u);
    let weight = magnitude * weightX * weightY;
    histogram[lowOrientation] += weight * (1.0 - orientationFraction);
    histogram[highOrientation] += weight * orientationFraction;
  }
  for (var bin = 0u; bin < ${ORIENTATION_CELLS}u; bin++) { partial[localId.x * ${ORIENTATION_CELLS}u + bin] = histogram[bin]; }
  workgroupBarrier();
  let outputCell = localId.x / ${ORIENTATION_CELLS}u;
  let outputBin = localId.x % ${ORIENTATION_CELLS}u;
  var sum = 0.0;
  for (var thread = 0u; thread < ${LANES}u; thread++) { sum += partial[(outputCell * ${LANES}u + thread) * ${ORIENTATION_CELLS}u + outputBin]; }
  descriptors[entryIndex * ${DESCRIPTOR_THREADS}u + localId.x] = sum;
}`;
