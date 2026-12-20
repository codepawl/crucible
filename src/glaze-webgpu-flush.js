import { mat4 } from 'gl-matrix';
import { depthLayerOf, flushOrderOf, RANKS_PER_LAYER } from './depth-layer.js';

// All vertex streams advance per vertex. The high byte of firstInstance can therefore carry the draw rank
// without duplicating any vertices, instance records or pipelines. The low 24 bits index the visible list.
const INSTANCE_STRIDE = 2 ** 24;

export function rankedLevel(part, upload) {
  const order = flushOrderOf(part);
  const base = depthLayerOf(part) * RANKS_PER_LAYER;
  if (!order && !base) return upload(part.geometry);
  const geometry = order?.geometry ?? part.geometry;
  const gpu = upload(geometry, order);
  const ranges = order?.ranges ?? [{ start: 0, count: gpu.indexCount, rank: 0 }];
  return { ...gpu, draws: ranges.map(({ start, count, rank }) => ({ start, count, offset: (base + rank) * INSTANCE_STRIDE })) };
}

// The same runs the WebGL2 pass draws, in the current triangle order. A visible list can be
// shorter than the batch. Look up the source instance before putting the rank in the high byte.
export function updateWaterRanks(renderer, frame) {
  if (!renderer.frameFlush) return;
  const runs = renderer.frameFlush(renderer, frame, renderer.environment);
  renderer.rayTree = runs?.rayTree;
  renderer.rayShells = runs?.rayShells;
  for (const batch of renderer.batches) batch.frameRanges = runs?.get(batch.parts);
  renderer.rankedBatches = runs?.fronts?.length ? runs.fronts.concat(renderer.batches) : renderer.batches;
}

function drawFrameRanges(pass, geometry, count, first) {
  let calls = 0;
  for (let slot = 0; slot < count; slot++) {
    const index = geometry.instanceOrder?.[slot] ?? slot;
    const ranges = geometry.frameRanges[index];
    if (ranges) {
      for (const range of ranges) {
        const rank = geometry.depthLayer * RANKS_PER_LAYER + range.rank;
        pass.drawIndexed(range.count, 1, range.start, 0, first + slot + rank * INSTANCE_STRIDE);
        calls++;
      }
    } else {
      let end = slot + 1;
      while (end < count && !geometry.frameRanges[geometry.instanceOrder?.[end] ?? end]) end++;
      calls += drawRanked(pass, geometry.levels[0], end - slot, first + slot);
      slot = end - 1;
    }
  }
  return calls;
}

export function drawRanked(pass, geometry, count, first) {
  if (first + count > INSTANCE_STRIDE) throw new RangeError('Split the WebGPU batch into groups of at most 16777216 instances.');
  if (geometry.frameRanges) return drawFrameRanges(pass, geometry, count, geometry.deepSlot ?? first);
  if (!geometry.draws) {
    pass.drawIndexed(geometry.indexCount, count, 0, 0, first);
    return 1;
  }
  for (const draw of geometry.draws) pass.drawIndexed(draw.count, count, draw.start, 0, first + draw.offset);
  return geometry.draws.length;
}

// Camera-relative reversed-Z matrix: maps -1..1 depth to 1..0 (matching reverseProjectionDepth in src/reversed-depth.js),
// keeping linear columns 0..2 from P_r * V and translation column 3 from P_r.
export function writeReversedViewProjection(rasterProjection, rasterViewProjection, projection, view) {
  for (let column = 0; column < 4; column++) {
    const base = column * 4;
    const clipW = projection[base + 3];
    rasterProjection[base] = projection[base];
    rasterProjection[base + 1] = projection[base + 1];
    rasterProjection[base + 2] = (clipW - projection[base + 2]) * 0.5;
    rasterProjection[base + 3] = clipW;
  }
  mat4.multiply(rasterViewProjection, rasterProjection, view);
  rasterViewProjection[12] = rasterProjection[12];
  rasterViewProjection[13] = rasterProjection[13];
  rasterViewProjection[14] = rasterProjection[14];
  rasterViewProjection[15] = rasterProjection[15];
  return rasterViewProjection;
}

// Match applyDepthRank in the WebGL2 renderer. The lengths of the z and w rows of the camera's linear
// transform give the clip change per metre along the view direction for perspective and orthographic lenses.
export function rankedPositionWgsl(reversedDepth = false) {
  if (reversedDepth) {
    return `
  var clipPosition = frame.viewProjection * vec4<f32>(world.xyz - frame.eyeAndExposure.xyz, 1.0);
  let rank = f32(drawIndex >> 24u);
  if (rank > 0.0) {
    let rows = transpose(frame.viewProjection);
    let perMetre = vec2<f32>(length(rows[2].xyz), length(rows[3].xyz));
    let distance = max(clipPosition.w, 0.5);
    let step = rank * (0.0001 + 0.0000019073486328125 * distance);
    let lifted = vec2<f32>(clipPosition.z + step * perMetre.x, distance - step * perMetre.y);
    let metricLift = lifted.x / lifted.y - clipPosition.z / distance;
    clipPosition.z += metricLift * max(clipPosition.w, 0.0);
  }`;
  }
  return `
  var clipPosition = frame.viewProjection * world;
  let rank = f32(drawIndex >> 24u);
  if (rank > 0.0) {
    let rows = transpose(frame.viewProjection);
    let perMetre = vec2<f32>(length(rows[2].xyz), length(rows[3].xyz));
    let distance = max(clipPosition.w, 0.5);
    let lifted = vec2<f32>(clipPosition.z, distance) - rank * (0.0001 + 0.0000019073486328125 * distance) * perMetre;
    let metricLift = lifted.x / lifted.y - clipPosition.z / distance;
    clipPosition.z += metricLift * max(clipPosition.w, 0.0) - rank * 0.0000002384185791015625 * clipPosition.w;
  }
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);`;
}

export const RANKED_POSITION_WGSL = rankedPositionWgsl(false);
