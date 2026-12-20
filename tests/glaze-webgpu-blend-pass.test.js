import test from 'node:test';
import assert from 'node:assert/strict';
import { mat4 } from 'gl-matrix';

import { MAXIMUM_BLEND_RUNS, blendBatchDrawsCutoutFirst, drawBlendCutouts, drawBlendRuns, sortBlendRuns } from '../src/glaze-webgpu-blend-pass.js';
import { getOrCreateWebGpuLitPipeline, litPipelineKey } from '../src/glaze-webgpu-pipelines.js';
import { WEBGPU_INSTANCE_FLOATS } from '../src/glaze-webgpu-resources.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { TranslucentOrder } from '../src/translucent-order.js';

const OPACITY_SLOT = 40;

function blendBatch(name, depths, { opacity = 0.5, material = {} } = {}) {
  const instanceData = new Float32Array(depths.length * WEBGPU_INSTANCE_FLOATS);
  depths.forEach((z, index) => {
    const matrix = mat4.translate(mat4.create(), mat4.create(), [0, 0, z]);
    instanceData.set(matrix, index * WEBGPU_INSTANCE_FLOATS);
    instanceData[index * WEBGPU_INSTANCE_FLOATS + OPACITY_SLOT] = opacity;
  });
  return {
    name,
    instanceData,
    instanceCount: depths.length,
    sortCenter: [0, 0, 0],
    parts: [{ material }],
    visibleIndicesData: new Uint32Array(depths.length),
    visibleIndicesBuffer: name,
    indexCount: 6,
    hasBaseMap: false,
  };
}

function fakeRenderer(batches) {
  const writes = [];
  return {
    writes,
    view: mat4.create(),
    translucentOrder: new TranslucentOrder(WEBGPU_INSTANCE_FLOATS),
    blendBatches: batches,
    blendBatchCursors: new Uint32Array(batches.length),
    device: { queue: { writeBuffer: (buffer, offset, data, dataOffset, size) => writes.push([buffer, size / 4]) } },
    ensureLitPipeline: (batch, mode) => ({ key: `${batch.name}:${mode}`, pipeline: { mode } }),
    frameBindGroupFor: () => 'frame',
  };
}

// The (batch, first instance, count) of every run, in drawing order.
function runList(renderer) {
  const { batches, starts, counts } = renderer.blendRuns;
  return batches.map((batch, run) => [batch.name, starts[run], counts[run]]);
}

// The z of each instance drawn, in drawing order, given the z of every instance of every batch.
function drawnDepths(renderer, depthsByBatch) {
  const drawn = [];
  const { batches, starts, counts } = renderer.blendRuns;
  batches.forEach((batch, run) => {
    for (let slot = 0; slot < counts[run]; slot++) drawn.push(depthsByBatch[batch.name][batch.visibleIndicesData[starts[run] + slot]]);
  });
  return drawn;
}

test('a blend batch draws as a cutout first when any instance has opacity 0.999 or more', () => {
  assert.equal(blendBatchDrawsCutoutFirst(blendBatch('a', [0], { opacity: 1 })), true);
  assert.equal(blendBatchDrawsCutoutFirst(blendBatch('a', [0], { opacity: 0.999 })), true);
  assert.equal(blendBatchDrawsCutoutFirst(blendBatch('a', [0], { opacity: 0.9 })), false);
  const mixed = blendBatch('a', [0, 1], { opacity: 0.5 });
  mixed.instanceData[WEBGPU_INSTANCE_FLOATS + OPACITY_SLOT] = 1;
  assert.equal(blendBatchDrawsCutoutFirst(mixed), true);
});

test('a water batch that reads the opaque scene stays out of the cutout', () => {
  assert.equal(blendBatchDrawsCutoutFirst(blendBatch('water', [0], { opacity: 1, material: { tag: 'water', contactFoam: 0.5 } })), false);
  assert.equal(blendBatchDrawsCutoutFirst(blendBatch('water', [0], { opacity: 1, material: { tag: 'water' } })), true);
});

test('batches whose depths overlap interleave back to front in runs of one batch', () => {
  const near = blendBatch('even', [-8, -6, -4, -2]);
  const far = blendBatch('odd', [-7, -5, -3, -1]);
  const renderer = fakeRenderer([near, far]);
  const runTotal = sortBlendRuns(renderer);
  assert.equal(runTotal, 8);
  assert.deepEqual(drawnDepths(renderer, { even: [-8, -6, -4, -2], odd: [-7, -5, -3, -1] }), [-8, -7, -6, -5, -4, -3, -2, -1]);
  assert.deepEqual(runList(renderer).map(([name]) => name), ['even', 'odd', 'even', 'odd', 'even', 'odd', 'even', 'odd']);
  assert.deepEqual(renderer.writes, [['even', 4], ['odd', 4]]);
});

test('batches whose depths do not overlap draw whole, the farthest group first', () => {
  const front = blendBatch('front', [-2, -1]);
  const back = blendBatch('back', [-20, -19]);
  const renderer = fakeRenderer([front, back]);
  sortBlendRuns(renderer);
  assert.deepEqual(runList(renderer), [['back', 0, 2], ['front', 0, 2]]);
});

test('a group that needs more runs than the budget draws each batch whole, the farthest mean depth first', () => {
  const count = MAXIMUM_BLEND_RUNS + 4;
  const nearer = blendBatch('nearer', Array.from({ length: count }, (_, index) => -2 * index - 1));
  const farther = blendBatch('farther', Array.from({ length: count }, (_, index) => -2 * index - 2));
  const renderer = fakeRenderer([nearer, farther]);
  const runTotal = sortBlendRuns(renderer);
  assert.equal(runTotal, 2);
  assert.deepEqual(runList(renderer), [['farther', 0, count], ['nearer', 0, count]]);
  assert.deepEqual(Array.from(farther.visibleIndicesData.subarray(0, 3)), [count - 1, count - 2, count - 3]);
});

test('a group of exactly the budget keeps its interleaved runs', () => {
  const half = MAXIMUM_BLEND_RUNS / 2;
  const first = blendBatch('first', Array.from({ length: half }, (_, index) => -2 * index - 1));
  const second = blendBatch('second', Array.from({ length: half }, (_, index) => -2 * index - 2));
  const renderer = fakeRenderer([first, second]);
  assert.equal(sortBlendRuns(renderer), MAXIMUM_BLEND_RUNS);
});

test('a lone batch draws whole however many runs the sort finds', () => {
  const lone = blendBatch('lone', [-3, -2, -1]);
  const renderer = fakeRenderer([lone]);
  assert.equal(sortBlendRuns(renderer), 1);
  assert.deepEqual(runList(renderer), [['lone', 0, 3]]);
});

function recordingPass() {
  const calls = [];
  return {
    calls,
    setPipeline: pipeline => calls.push(['pipeline', pipeline.mode]),
    setBindGroup: (slot, group) => calls.push(['bind', slot, group]),
    setVertexBuffer: () => {},
    setIndexBuffer: () => {},
    drawIndexed: (indexCount, instanceCount, firstIndex, baseVertex, firstInstance) => calls.push(['draw', instanceCount, firstInstance]),
  };
}

function withGpuBuffers(batch) {
  return Object.assign(batch, { positionBuffer: 'p', normalBuffer: 'n', uvBuffer: 'u', indexBuffer: 'i', materialBindGroup: 'material', visibleInstanceBindGroup: `visible-${batch.name}` });
}

test('the cutout draws every instance of the batches with opaque texels, before the runs', () => {
  const opaque = withGpuBuffers(blendBatch('opaque', [-3, -1], { opacity: 1 }));
  const glassy = withGpuBuffers(blendBatch('glassy', [-2], { opacity: 0.5 }));
  const renderer = fakeRenderer([opaque, glassy]);
  const runTotal = sortBlendRuns(renderer);
  const pass = recordingPass();
  const state = { pipelineKey: null, frameBindGroup: null, drawCalls: 0, trianglesDrawn: 0 };
  drawBlendCutouts(renderer, pass, state);
  assert.deepEqual(pass.calls.filter(([kind]) => kind !== 'bind'), [['pipeline', 'cutout'], ['draw', 2, 0]]);
  assert.equal(state.drawCalls, 1);
  drawBlendRuns(renderer, pass, state, runTotal);
  const modes = pass.calls.filter(([kind]) => kind === 'pipeline').map(([, mode]) => mode);
  assert.deepEqual(modes, ['cutout', 'blend', 'blend', 'blend']);
  assert.equal(state.drawCalls, 1 + runTotal);
});

test('the cutout shader fixes the alpha mode to a mask with a cutoff of 0.999', () => {
  const cutout = createWebGpuOpaqueShader({ cutout: true });
  const blend = createWebGpuOpaqueShader();
  assert.match(cutout, /let alphaMode = 1\.0;/);
  assert.match(cutout, /let alphaCutoff = 0\.999;/);
  assert.match(blend, /let alphaMode = instance\.alphaAndMaterial\.z;/);
  assert.match(blend, /let alphaCutoff = instance\.alphaAndMaterial\.y;/);
});

test('the cutout pipeline writes depth without blending, the blend pipeline blends without writing depth', () => {
  const created = [];
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createPipelineLayout: () => ({}),
    createRenderPipeline: descriptor => {
      created.push(descriptor);
      return {};
    },
  };
  const pipelines = { litPipelines: new Map(), opaqueModules: new Map() };
  const layouts = { frameBindGroupLayout: {}, instanceBindGroupLayout: {}, materialBindGroupLayout: {} };
  const base = { frontFace: 'ccw', cullMode: 'back', colorFormat: 'rgba16float', depthFormat: 'depth24plus', samples: 1, viewTransform: 'aces' };
  for (const blendMode of ['blend', 'cutout', 'opaque']) getOrCreateWebGpuLitPipeline(device, pipelines, layouts, { ...base, blendMode });
  const [blend, cutout, opaque] = created;
  assert.equal(blend.depthStencil.depthWriteEnabled, false);
  assert.ok(blend.fragment.targets[0].blend);
  assert.equal(cutout.depthStencil.depthWriteEnabled, true);
  assert.equal(cutout.fragment.targets[0].blend, undefined);
  assert.notEqual(cutout.fragment.module, opaque.fragment.module);
  assert.match(cutout.fragment.module.code, /let alphaCutoff = 0\.999;/);
  assert.equal(opaque.fragment.module, pipelines.opaqueModules.get('0:1:0:0:0:0:0'));
  assert.equal(new Set([litPipelineKey({ ...base, blendMode: 'blend' }), litPipelineKey({ ...base, blendMode: 'cutout' }), litPipelineKey({ ...base, blendMode: 'opaque' })]).size, 3);
});
