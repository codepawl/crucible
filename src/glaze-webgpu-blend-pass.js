import { litVertexStreams } from './glaze-webgpu-tangents.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { WEBGPU_INSTANCE_FLOATS } from './glaze-webgpu-resources.js';

// The blended part of the WebGPU frame, drawn as src/renderer.js does (drawBlendBatches, drawBlendedBatchesInOrder).
// Fully opaque texels of a blend batch draw first as a cutout that writes depth, so they hide whatever lies behind them in
// any draw order. The blend runs then shade only the translucent texels, back to front, without writing depth (#4363).

const FULLY_OPAQUE_OPACITY = 0.999;
const OPACITY_SLOT = 40;

/** Whether a blend batch first draws as a cutout of its fully opaque texels: some instance has opacity 0.999 or more. */
export function blendBatchDrawsCutoutFirst(batch) {
  const material = batch.parts[0].material;
  // Contact foam reads the opaque scene, which resolves after the cutout, so such a batch stays in the blend runs.
  if (material?.tag === 'water' && material.contactFoam !== undefined) return false;
  for (let index = 0; index < batch.instanceCount; index++) {
    if (batch.instanceData[index * WEBGPU_INSTANCE_FLOATS + OPACITY_SLOT] >= FULLY_OPAQUE_OPACITY) return true;
  }
  return false;
}

/** Most runs of one back to front blended order that draw as they are; more than this and each batch draws whole, as in src/renderer.js (#3236). */
export const MAXIMUM_BLEND_RUNS = 48;

function appendSortedRuns(renderer, group, runCount) {
  const { translucentOrder: order, blendRuns: runs, blendBatchCursors: cursors } = renderer;
  let sortedOffset = 0;
  for (let run = 0; run < runCount; run++) {
    const batch = group[order.runBatches[run]];
    const count = order.runCounts[run];
    runs.batches.push(batch);
    runs.starts.push(cursors[batch.blendSlot]);
    runs.counts.push(count);
    for (let slot = 0; slot < count; slot++) {
      batch.visibleIndicesData[cursors[batch.blendSlot]++] = order.instances[order.order[sortedOffset + slot]];
    }
    sortedOffset += count;
  }
}

// Past the run budget each batch of the group draws whole in its own order, farthest mean depth first.
function appendWholeBatches(renderer, group) {
  const order = renderer.translucentOrder;
  const single = renderer.blendSingle ??= [null];
  for (const batch of group) {
    single[0] = batch;
    order.sort(single, renderer.view);
    batch.sortMeanDepth = order.meanDepth(batch.instanceCount);
  }
  group.sort((first, second) => first.sortMeanDepth - second.sortMeanDepth);
  for (const batch of group) {
    single[0] = batch;
    appendSortedRuns(renderer, single, order.sort(single, renderer.view));
  }
}

/**
 * Orders every blend batch as src/renderer.js does: batches whose depth ranges overlap form a group, and the groups draw farthest
 * first. A group of several batches interleaves its instances back to front, in runs of one batch, unless that takes more than
 * MAXIMUM_BLEND_RUNS runs. Writes each batch's visible indices in draw order and returns the runs in `renderer.blendRuns`.
 */
export function sortBlendRuns(renderer, blendBatches = renderer.blendBatches) {
  const { translucentOrder: order, blendBatchCursors, view } = renderer;
  const runs = renderer.blendRuns ??= { batches: [], starts: [], counts: [] };
  runs.batches.length = 0;
  runs.starts.length = 0;
  runs.counts.length = 0;
  blendBatchCursors.fill(0);
  const range = renderer.blendDepthRange ??= [0, 0];
  const sortable = renderer.blendSortable ??= [];
  sortable.length = 0;
  for (let index = 0; index < blendBatches.length; index++) {
    const batch = blendBatches[index];
    batch.blendSlot = index;
    order.depthRange(batch, view, range);
    batch.sortFarthest = range[0];
    batch.sortNearest = range[1];
    sortable.push(batch);
  }
  sortable.sort((first, second) => first.sortFarthest - second.sortFarthest);
  const group = renderer.blendGroup ??= [];
  let start = 0;
  while (start < sortable.length) {
    let end = start + 1;
    let nearest = sortable[start].sortNearest;
    while (end < sortable.length && sortable[end].sortFarthest <= nearest) {
      nearest = Math.max(nearest, sortable[end].sortNearest);
      end++;
    }
    group.length = 0;
    for (let index = start; index < end; index++) group.push(sortable[index]);
    const runCount = order.sort(group, view);
    if (group.length > 1 && runCount > MAXIMUM_BLEND_RUNS) appendWholeBatches(renderer, group);
    else appendSortedRuns(renderer, group, runCount);
    start = end;
  }
  for (let batchIndex = 0; batchIndex < blendBatches.length; batchIndex++) {
    const written = blendBatchCursors[batchIndex];
    if (written === 0) continue;
    const batch = blendBatches[batchIndex];
    renderer.device.queue.writeBuffer(batch.visibleIndicesBuffer, 0, batch.visibleIndicesData.buffer, 0, written * 4);
  }
  return runs.batches.length;
}

function bindBlendBatch(renderer, pass, state, batch, pipelineMode) {
  const resolved = renderer.ensureLitPipeline(batch, pipelineMode);
  if (resolved.key !== state.pipelineKey) {
    pass.setPipeline(resolved.pipeline);
    state.pipelineKey = resolved.key;
  }
  pass.setBindGroup(1, batch.water?.visible ?? batch.visibleInstanceBindGroup);
  const frameBindGroup = renderer.frameBindGroupFor(batch);
  if (frameBindGroup !== state.frameBindGroup) {
    pass.setBindGroup(0, frameBindGroup);
    state.frameBindGroup = frameBindGroup;
  }
  pass.setBindGroup(2, batch.litMaterialBindGroup ?? batch.materialBindGroup);
  if (batch.deformed) pass.setBindGroup(3, batch.deform.bindGroup);
}

function drawBlendBatch(pass, batch, instanceCount, firstInstance, state) {
  drawIndexedGeometry(pass, batch, instanceCount, firstInstance, litVertexStreams(batch));
  state.drawCalls += 1;
  state.trianglesDrawn += (batch.indexCount / 3) * instanceCount;
}

/** Draws the fully opaque texels of the blend batches that have any, with depth written. Run after sortBlendRuns. */
export function drawBlendCutouts(renderer, pass, state, blendBatches = renderer.blendBatches) {
  const { blendBatchCursors } = renderer;
  for (let batchIndex = 0; batchIndex < blendBatches.length; batchIndex++) {
    const batch = blendBatches[batchIndex];
    const visibleCount = blendBatchCursors[batchIndex];
    if (visibleCount === 0 || !blendBatchDrawsCutoutFirst(batch)) continue;
    bindBlendBatch(renderer, pass, state, batch, 'cutout');
    drawBlendBatch(pass, batch, visibleCount, 0, state);
  }
}

/** Draws the sorted blend runs, farthest first. */
export function drawBlendRuns(renderer, pass, state, runTotal) {
  const { batches, starts, counts } = renderer.blendRuns ?? { batches: [] };
  for (let run = 0; run < runTotal; run++) {
    bindBlendBatch(renderer, pass, state, batches[run], batches[run].blendMode ?? 'blend');
    drawBlendBatch(pass, batches[run], counts[run], starts[run], state);
  }
}
