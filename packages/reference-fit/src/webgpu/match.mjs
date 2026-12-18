// Exact nearest-neighbour search for SIFT descriptors in a WebGPU compute shader: one thread per query descriptor walks every train
// descriptor in tiles that the workgroup loads into workgroup memory once, and keeps the two smallest squared distances. The
// distances are sums of squared byte differences in 32-bit integers, so they equal the CPU matcher's exactly, and the trains are
// visited in order with a strict comparison, so ties pick the same index as the CPU.
import { assertDescriptors } from "../camera-solve/gpu-match.mjs";
import { DESCRIPTOR_LENGTH } from "../camera-solve/dog-features.mjs";

const WORDS_PER_DESCRIPTOR = DESCRIPTOR_LENGTH / 4;
const QUERIES_PER_WORKGROUP = 64;
const TRAINS_PER_TILE = 64;
const CACHED_DESCRIPTOR_SETS = 6;
const NONE = 0xffffffff;

const MATCH_SHADER = `
struct Params { queryCount: u32, trainCount: u32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> queries: array<u32>;
@group(0) @binding(2) var<storage, read> trains: array<u32>;
@group(0) @binding(3) var<storage, read_write> nearest: array<vec4<u32>>;
var<workgroup> tile: array<u32, ${TRAINS_PER_TILE * WORDS_PER_DESCRIPTOR}>;
fn squaredDifference(first: u32, second: u32) -> u32 {
  let d0 = i32(first & 255u) - i32(second & 255u);
  let d1 = i32((first >> 8u) & 255u) - i32((second >> 8u) & 255u);
  let d2 = i32((first >> 16u) & 255u) - i32((second >> 16u) & 255u);
  let d3 = i32(first >> 24u) - i32(second >> 24u);
  return u32(d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3);
}
@compute @workgroup_size(${QUERIES_PER_WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(local_invocation_id) localId: vec3<u32>) {
  let hasQuery = id.x < params.queryCount;
  var descriptor: array<u32, ${WORDS_PER_DESCRIPTOR}>;
  if (hasQuery) {
    for (var word = 0u; word < ${WORDS_PER_DESCRIPTOR}u; word++) { descriptor[word] = queries[id.x * ${WORDS_PER_DESCRIPTOR}u + word]; }
  }
  var best = ${NONE}u;
  var second = ${NONE}u;
  var bestIndex = ${NONE}u;
  for (var tileStart = 0u; tileStart < params.trainCount; tileStart += ${TRAINS_PER_TILE}u) {
    let inTile = min(${TRAINS_PER_TILE}u, params.trainCount - tileStart);
    for (var word = localId.x; word < inTile * ${WORDS_PER_DESCRIPTOR}u; word += ${QUERIES_PER_WORKGROUP}u) {
      tile[word] = trains[tileStart * ${WORDS_PER_DESCRIPTOR}u + word];
    }
    workgroupBarrier();
    if (hasQuery) {
      for (var train = 0u; train < inTile; train++) {
        var squaredDistance = 0u;
        for (var word = 0u; word < ${WORDS_PER_DESCRIPTOR}u; word++) {
          squaredDistance += squaredDifference(descriptor[word], tile[train * ${WORDS_PER_DESCRIPTOR}u + word]);
        }
        if (squaredDistance < best) {
          second = best;
          best = squaredDistance;
          bestIndex = tileStart + train;
        } else if (squaredDistance < second) {
          second = squaredDistance;
        }
      }
    }
    workgroupBarrier();
  }
  if (hasQuery) { nearest[id.x] = vec4<u32>(best, second, bestIndex, 0u); }
}`;

/** Compiles the matcher's pipeline; returns a promise of the object that createWebGpuMatcher takes. */
export async function compileMatcherPipeline(kit) {
  return kit.pipeline("descriptor matcher", MATCH_SHADER, "main", ["read", "read", "write"]);
}

function emptyBest(count) {
  return { first: new Float32Array(count).fill(Infinity), second: new Float32Array(count).fill(Infinity), index: new Int32Array(count).fill(-1) };
}

function bestFromWords(words, offset, count) {
  const best = emptyBest(count);
  for (let query = 0; query < count; query++) {
    const at = offset + query * 4;
    best.first[query] = words[at] === NONE ? Infinity : words[at];
    best.second[query] = words[at + 1] === NONE ? Infinity : words[at + 1];
    best.index[query] = words[at + 2] === NONE ? -1 : words[at + 2];
  }
  return best;
}

/**
 * The matcher on a compute kit: nearest(firstDescriptors, firstCount, secondDescriptors, secondCount) returns { forward, backward }
 * with the CPU matcher's shape. A descriptor array uploaded once stays on the GPU for the next calls (the last few arrays), so three
 * photos matched in three pairs upload three times, not six.
 */
export function createWebGpuMatcher(kit, pipeline) {
  const uploaded = new Map();

  function bufferFor(descriptors, count) {
    const cached = uploaded.get(descriptors);
    if (cached && cached.count === count) {
      return cached.buffer;
    }
    cached?.buffer.destroy();
    uploaded.delete(descriptors);
    if (uploaded.size >= CACHED_DESCRIPTOR_SETS) {
      const [oldest, entry] = uploaded.entries().next().value;
      entry.buffer.destroy();
      uploaded.delete(oldest);
    }
    const buffer = kit.uploadStorage(descriptors, "descriptors", count * DESCRIPTOR_LENGTH);
    uploaded.set(descriptors, { buffer, count });
    return buffer;
  }

  async function nearest(firstDescriptors, firstCount, secondDescriptors, secondCount) {
    assertDescriptors(firstDescriptors, firstCount, "firstDescriptors");
    assertDescriptors(secondDescriptors, secondCount, "secondDescriptors");
    kit.assertUsable();
    if (firstCount === 0 || secondCount === 0) {
      return { forward: emptyBest(firstCount), backward: emptyBest(secondCount) };
    }
    const firstBuffer = bufferFor(firstDescriptors, firstCount);
    const secondBuffer = bufferFor(secondDescriptors, secondCount);
    const forwardBuffer = kit.createStorage(firstCount * 16, "forward matches");
    const backwardBuffer = kit.createStorage(secondCount * 16, "backward matches");
    try {
      const recorded = kit.record("the descriptor matcher", (batch) => {
        const forwardParameters = batch.parameters().u32(firstCount).u32(secondCount);
        batch.run(batch.bind(pipeline, [firstBuffer, secondBuffer, forwardBuffer]), forwardParameters, Math.ceil(firstCount / QUERIES_PER_WORKGROUP));
        const backwardParameters = batch.parameters().u32(secondCount).u32(firstCount);
        batch.run(batch.bind(pipeline, [secondBuffer, firstBuffer, backwardBuffer]), backwardParameters, Math.ceil(secondCount / QUERIES_PER_WORKGROUP));
        return { forward: batch.copyOut(forwardBuffer, firstCount * 16), backward: batch.copyOut(backwardBuffer, secondCount * 16) };
      });
      const [forwardWords, backwardWords] = await Promise.all([
        kit.readBack(recorded, recorded.result.forward, Uint32Array),
        kit.readBack(recorded, recorded.result.backward, Uint32Array),
      ]);
      return { forward: bestFromWords(forwardWords, 0, firstCount), backward: bestFromWords(backwardWords, 0, secondCount) };
    } finally {
      forwardBuffer.destroy();
      backwardBuffer.destroy();
    }
  }

  function dispose() {
    uploaded.forEach(({ buffer }) => buffer.destroy());
    uploaded.clear();
  }

  return { nearest, dispose };
}
