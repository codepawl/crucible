// WebGPU plane sweep: the same algorithm as sweepDepthCpu and the WebGL2 sweep with the heavy part in compute shaders.
// Per photo and per offset, three passes run on storage buffers: warp the other two photos through the shifted model surface,
// sum the window horizontally (a tile of the warp in workgroup memory), then sum vertically, score and update the best offset
// with its two neighbouring scores in place. The CPU prepares the inputs before upload and applies the confidence rule after
// the read-back. All offsets of a photo are recorded without waiting; only the final states are read back.
import { GL_SWEEP_PHOTO_COUNT, MAXIMUM_GL_SWEEP_SIZE } from "../depth-sweep-gl.mjs";
import { FAR_DEPTH, finishSweep, MINIMUM_REFERENCE_VARIANCE, preparePhotos, resolveSweepOptions, UNMEASURED_SCORE } from "../depth-sweep-shared.mjs";

const UNUSABLE_PIXEL_DEPTH = 1;
const IMAGE_TILE = 8;
const ROW_TILE = 128;
const MAXIMUM_RADIUS = 15;
const OFFSETS_PER_SUBMISSION = 48;
const PASSES_PER_OFFSET = 3;
const FLOAT_BYTES = 4;
const VECTOR_BYTES = 16;

const COMMON = `
struct Params {
  size: u32, radius: u32, offsetIndex: u32, ownPhoto: u32,
  firstOther: u32, secondOther: u32, unused0: u32, unused1: u32,
  offsetUnits: f32, tangent: f32, tolerance: f32, firstTangent: f32,
  secondTangent: f32, unused2: f32, unused3: f32, unused4: f32,
  vectors: array<vec4<f32>, 12>,
}
@group(0) @binding(0) var<uniform> params: Params;
fn reflectIndex(index: i32) -> i32 {
  let size = i32(params.size);
  var reflected = index;
  if (reflected < 0) { reflected = -reflected - 1; }
  if (reflected >= size) { reflected = 2 * size - 1 - reflected; }
  return reflected;
}`;

const INITIALISE_SHADER = `${COMMON}
@group(0) @binding(1) var<storage, read_write> states: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> previousScores: array<f32>;
@compute @workgroup_size(${IMAGE_TILE}, ${IMAGE_TILE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.size || id.y >= params.size) { return; }
  let index = id.y * params.size + id.x;
  states[index] = vec4<f32>(-1.0e9, -5.0, ${UNMEASURED_SCORE.toFixed(1)}, ${UNMEASURED_SCORE.toFixed(1)});
  previousScores[index] = ${UNMEASURED_SCORE.toFixed(1)};
}`;

const WARP_SHADER = `${COMMON}
@group(0) @binding(1) var<storage, read> bases: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> grays: array<f32>;
@group(0) @binding(3) var<storage, read> seenDepths: array<f32>;
@group(0) @binding(4) var<storage, read_write> warps: array<vec4<f32>>;
fn tap(photo: u32, x: i32, y: i32) -> f32 {
  let size = i32(params.size);
  if (x < 0 || y < 0 || x >= size || y >= size) { return 0.0; }
  return grays[photo * params.size * params.size + u32(y * size + x)];
}
fn bilinear(photo: u32, column: f32, row: f32) -> f32 {
  let baseColumn = floor(column);
  let baseRow = floor(row);
  let fractionColumn = column - baseColumn;
  let fractionRow = row - baseRow;
  let x = i32(baseColumn);
  let y = i32(baseRow);
  let top = mix(tap(photo, x, y), tap(photo, x + 1, y), fractionColumn);
  let bottom = mix(tap(photo, x, y + 1), tap(photo, x + 1, y + 1), fractionColumn);
  return mix(top, bottom, fractionRow);
}
// Returns (the other photo's gray at the point, 1 when the point is visible there).
fn warpInto(photo: u32, firstVector: u32, tangent: f32, point: vec3<f32>) -> vec2<f32> {
  let relative = point - params.vectors[firstVector].xyz;
  let depth = dot(relative, params.vectors[firstVector + 1u].xyz);
  if (!(depth > 0.0)) { return vec2<f32>(0.0, 0.0); }
  let size = f32(params.size);
  let column = (dot(relative, params.vectors[firstVector + 2u].xyz) / (depth * tangent) + 1.0) * 0.5 * size - 0.5;
  let row = (1.0 - dot(relative, params.vectors[firstVector + 3u].xyz) / (depth * tangent)) * 0.5 * size - 0.5;
  if (!(column > -2.0 && column < size + 1.0 && row > -2.0 && row < size + 1.0)) { return vec2<f32>(0.0, 0.0); }
  let warped = bilinear(photo, column, row);
  let nearestColumn = i32(floor(column + 0.5));
  let nearestRow = i32(floor(row + 0.5));
  var seenDepth = ${FAR_DEPTH.toExponential()};
  if (nearestColumn >= 0 && nearestRow >= 0 && nearestColumn < i32(params.size) && nearestRow < i32(params.size)) {
    seenDepth = seenDepths[photo * params.size * params.size + u32(nearestRow) * params.size + u32(nearestColumn)];
  }
  let inside = column >= 0.0 && column < size - 1.0 && row >= 0.0 && row < size - 1.0;
  return vec2<f32>(warped, select(0.0, 1.0, depth <= seenDepth + params.tolerance && inside));
}
@compute @workgroup_size(${IMAGE_TILE}, ${IMAGE_TILE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.size || id.y >= params.size) { return; }
  let index = id.y * params.size + id.x;
  let baseData = bases[params.ownPhoto * params.size * params.size + index];
  let distanceAlongRay = select(${UNUSABLE_PIXEL_DEPTH.toFixed(1)}, baseData.x + params.offsetUnits, baseData.y > 0.5);
  let horizontal = (2.0 * ((f32(id.x) + 0.5) / f32(params.size)) - 1.0) * params.tangent;
  let vertical = (1.0 - 2.0 * ((f32(id.y) + 0.5) / f32(params.size))) * params.tangent;
  let point = params.vectors[0].xyz + (params.vectors[1].xyz + params.vectors[2].xyz * horizontal + params.vectors[3].xyz * vertical) * distanceAlongRay;
  let first = warpInto(params.firstOther, 4u, params.firstTangent, point);
  let second = warpInto(params.secondOther, 8u, params.secondTangent, point);
  warps[index] = vec4<f32>(first.x, second.x, first.y, second.y);
}`;

const HORIZONTAL_SHADER = `${COMMON}
@group(0) @binding(1) var<storage, read> warps: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> grays: array<f32>;
@group(0) @binding(3) var<storage, read_write> sumsA: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> sumsB: array<vec4<f32>>;
var<workgroup> warpTile: array<vec4<f32>, ${ROW_TILE + 2 * MAXIMUM_RADIUS}>;
var<workgroup> grayTile: array<f32, ${ROW_TILE + 2 * MAXIMUM_RADIUS}>;
@compute @workgroup_size(${ROW_TILE})
fn main(@builtin(local_invocation_id) localId: vec3<u32>, @builtin(workgroup_id) groupId: vec3<u32>) {
  let row = groupId.y;
  let startX = i32(groupId.x * ${ROW_TILE}u);
  let radius = i32(params.radius);
  let plane = params.size * params.size;
  for (var i = localId.x; i < ${ROW_TILE}u + 2u * params.radius; i += ${ROW_TILE}u) {
    let column = u32(reflectIndex(startX - radius + i32(i)));
    warpTile[i] = warps[row * params.size + column];
    grayTile[i] = grays[params.ownPhoto * plane + row * params.size + column];
  }
  workgroupBarrier();
  let x = groupId.x * ${ROW_TILE}u + localId.x;
  if (x >= params.size) { return; }
  var first = vec4<f32>(0.0);
  var second = vec4<f32>(0.0);
  for (var offset = 0u; offset <= 2u * params.radius; offset++) {
    let warp = warpTile[localId.x + offset];
    let reference = grayTile[localId.x + offset];
    first += vec4<f32>(warp.x, warp.x * warp.x, reference * warp.x, warp.y);
    second += vec4<f32>(warp.y * warp.y, reference * warp.y, 0.0, 0.0);
  }
  let centre = warps[row * params.size + x];
  second.z = centre.z;
  second.w = centre.w;
  sumsA[row * params.size + x] = first;
  sumsB[row * params.size + x] = second;
}`;

const VERTICAL_SHADER = `${COMMON}
@group(0) @binding(1) var<storage, read> sumsA: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> sumsB: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> statistics: array<vec2<f32>>;
@group(0) @binding(4) var<storage, read_write> states: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> previousScores: array<f32>;
fn scoreAgainst(sum: f32, squareSum: f32, crossSum: f32, meanReference: f32, varianceReference: f32, windowArea: f32) -> f32 {
  let mean = sum / windowArea;
  let variance = squareSum / windowArea - mean * mean;
  let covariance = crossSum / windowArea - meanReference * mean;
  return covariance / sqrt(max(varianceReference * variance, 1e-8));
}
@compute @workgroup_size(${IMAGE_TILE}, ${IMAGE_TILE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.size || id.y >= params.size) { return; }
  let index = id.y * params.size + id.x;
  let radius = i32(params.radius);
  var first = vec4<f32>(0.0);
  var second = vec2<f32>(0.0);
  for (var offset = -radius; offset <= radius; offset++) {
    let at = u32(reflectIndex(i32(id.y) + offset)) * params.size + id.x;
    first += sumsA[at];
    second += sumsB[at].xy;
  }
  let centre = sumsB[index];
  let stats = statistics[params.ownPhoto * params.size * params.size + index];
  let windowArea = f32((2 * radius + 1) * (2 * radius + 1));
  let score0 = scoreAgainst(first.x, first.y, first.z, stats.x, stats.y, windowArea);
  let score1 = scoreAgainst(first.w, second.x, second.y, stats.x, stats.y, windowArea);
  let referenceTextured = stats.y > ${MINIMUM_REFERENCE_VARIANCE.toExponential()};
  let valid0 = centre.z > 0.5 && referenceTextured;
  let valid1 = centre.w > 0.5 && referenceTextured;
  let total = select(0.0, score0, valid0) + select(0.0, score1, valid1);
  let weight = select(0.0, 1.0, valid0) + select(0.0, 1.0, valid1);
  let score = select(${UNMEASURED_SCORE.toFixed(1)}, total / weight, weight > 0.0);
  let comparable = select(-1.0, score, weight > 0.0);
  var state = states[index];
  let offsetIndex = f32(params.offsetIndex);
  if (state.y == offsetIndex - 1.0) { state.w = score; }
  if (comparable > state.x) {
    state = vec4<f32>(comparable, offsetIndex, previousScores[index], ${UNMEASURED_SCORE.toFixed(1)});
  }
  states[index] = state;
  previousScores[index] = score;
}`;

/** Compiles the depth sweep's pipelines; returns a promise of the object that createWebGpuDepthSweep takes. */
export async function compileSweepPipelines(kit) {
  const [initialise, warp, horizontal, vertical] = await Promise.all([
    kit.pipeline("depth sweep reset", INITIALISE_SHADER, "main", ["write", "write"]),
    kit.pipeline("depth sweep warp", WARP_SHADER, "main", ["read", "read", "read", "write"]),
    kit.pipeline("depth sweep horizontal sums", HORIZONTAL_SHADER, "main", ["read", "read", "write", "write"]),
    kit.pipeline("depth sweep vertical sums", VERTICAL_SHADER, "main", ["read", "read", "read", "write", "write"]),
  ]);
  return { initialise, warp, horizontal, vertical };
}

function concatenated(arrays, ArrayType, length) {
  const joined = new ArrayType(arrays.length * length);
  arrays.forEach((array, index) => joined.set(array, index * length));
  return joined;
}

function baseOf(photo, size) {
  const base = new Float32Array(size * size * 2);
  for (let index = 0; index < size * size; index++) {
    base[index * 2] = photo.usable[index] ? photo.prior[index] : UNUSABLE_PIXEL_DEPTH;
    base[index * 2 + 1] = photo.usable[index];
  }
  return base;
}

const withUnusedLane = (vector) => [...vector, 0];

// Eye, forward, right and up of the own camera, then of the two other photos: twelve vec4 of the parameter block.
function basisVectors(own, others) {
  return [own, ...others].flatMap((basis) => [basis.eye, basis.forward, basis.right, basis.up].flatMap(withUnusedLane));
}

/**
 * Creates the WebGPU depth sweep on a compute kit. `sweepDepth` takes the options of sweepDepthCpu with exactly 3 photos and up to
 * 2048 px, and resolves to the same `{ depths, summary }`.
 */
export function createWebGpuDepthSweep(kit, pipelines) {
  async function sweepDepth(options) {
    const resolved = resolveSweepOptions(options, { maximumSize: MAXIMUM_GL_SWEEP_SIZE, photoCount: GL_SWEEP_PHOTO_COUNT, label: "sweepDepth" });
    kit.assertUsable();
    const { size, offsetCount, searchUnits, stepUnits, window, visibilityToleranceUnits } = resolved;
    const pixelCount = size * size;
    kit.assertBindingFits(GL_SWEEP_PHOTO_COUNT * pixelCount * 2 * FLOAT_BYTES, `A ${size} px depth sweep`);
    const photos = preparePhotos(resolved);
    const owned = [];
    const track = (buffer) => {
      owned.push(buffer);
      return buffer;
    };
    try {
      const grays = track(kit.uploadStorage(concatenated(photos.map((photo) => photo.gray), Float32Array, pixelCount), "sweep grays"));
      const seenDepths = track(kit.uploadStorage(concatenated(photos.map((photo) => photo.seenDepth), Float32Array, pixelCount), "sweep seen depths"));
      const bases = track(kit.uploadStorage(concatenated(photos.map((photo) => baseOf(photo, size)), Float32Array, pixelCount * 2), "sweep bases"));
      const statistics = track(kit.uploadStorage(concatenated(photos.map((photo) => photo.statistics), Float32Array, pixelCount * 2), "sweep statistics"));
      const warps = track(kit.createStorage(pixelCount * VECTOR_BYTES, "sweep warps"));
      const sumsA = track(kit.createStorage(pixelCount * VECTOR_BYTES, "sweep sums A"));
      const sumsB = track(kit.createStorage(pixelCount * VECTOR_BYTES, "sweep sums B"));
      const previousScores = track(kit.createStorage(pixelCount * FLOAT_BYTES, "sweep previous scores"));
      const states = photos.map(() => track(kit.createStorage(pixelCount * VECTOR_BYTES, "sweep states")));
      const groups = Math.ceil(size / IMAGE_TILE);

      function parametersFor(batch, photoIndex, offsetIndex) {
        const others = [0, 1, 2].filter((index) => index !== photoIndex);
        const [first, second] = others.map((index) => photos[index].basis);
        const own = photos[photoIndex].basis;
        return batch.parameters()
          .u32(size).u32((window - 1) / 2).u32(offsetIndex).u32(photoIndex).u32(others[0]).u32(others[1]).u32(0).u32(0)
          .f32(-searchUnits + offsetIndex * stepUnits).f32(own.tangent).f32(visibilityToleranceUnits).f32(first.tangent).f32(second.tangent).f32(0).f32(0).f32(0)
          .floats(basisVectors(own, [first, second]));
      }

      function recordOffsets(photoIndex, firstOffset, lastOffset) {
        const slotCount = (lastOffset - firstOffset) * PASSES_PER_OFFSET + 2;
        return kit.record("the depth sweep", (batch) => {
          const warpBinding = batch.bind(pipelines.warp, [bases, grays, seenDepths, warps]);
          const horizontalBinding = batch.bind(pipelines.horizontal, [warps, grays, sumsA, sumsB]);
          const verticalBinding = batch.bind(pipelines.vertical, [sumsA, sumsB, statistics, states[photoIndex], previousScores]);
          if (firstOffset === 0) {
            batch.run(batch.bind(pipelines.initialise, [states[photoIndex], previousScores]), parametersFor(batch, photoIndex, 0), groups, groups);
          }
          for (let offsetIndex = firstOffset; offsetIndex < lastOffset; offsetIndex++) {
            batch.run(warpBinding, parametersFor(batch, photoIndex, offsetIndex), groups, groups);
            batch.run(horizontalBinding, parametersFor(batch, photoIndex, offsetIndex), Math.ceil(size / ROW_TILE), size);
            batch.run(verticalBinding, parametersFor(batch, photoIndex, offsetIndex), groups, groups);
          }
        }, slotCount);
      }

      const submissions = [];
      photos.forEach((_, photoIndex) => {
        for (let firstOffset = 0; firstOffset < offsetCount; firstOffset += OFFSETS_PER_SUBMISSION) {
          submissions.push(recordOffsets(photoIndex, firstOffset, Math.min(offsetCount, firstOffset + OFFSETS_PER_SUBMISSION)));
        }
      });
      const readBackRecording = kit.record("the depth sweep read-back", (batch) => states.map((state) => batch.copyOut(state, pixelCount * VECTOR_BYTES)));
      const stateArrays = await Promise.all(readBackRecording.result.map((staging) => kit.readBack(readBackRecording, staging, Float32Array)));
      await Promise.all(submissions.map((submission) => submission.completed));
      return finishSweep(stateArrays, photos, resolved);
    } finally {
      owned.forEach((buffer) => buffer.destroy());
    }
  }

  return { sweepDepth, dispose() {} };
}
