import { drawBlendCutouts, sortBlendRuns } from '../src/glaze-webgpu-blend-pass.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { WEBGPU_INSTANCE_FLOATS, packWebGpuInstance, webGpuInstanceOpacity } from '../src/glaze-webgpu-resources.js';
import { castsShadowByDefault } from '../src/glaze-webgpu-shadow-parts.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import {
  litBlendState,
  recordTranslucentDraws,
  translucentBlendMode,
  translucentPhases,
} from '../src/glaze-webgpu-translucent.js';
import { TranslucentOrder } from '../src/translucent-order.js';

const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const part = (material, extra = {}) => ({ geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }, matrix: identity, material, ...extra });
const OPACITY_SLOT = 40;

test('each blended or additive material picks the pipeline mode of its kind of draw', () => {
  assert.equal(translucentBlendMode(undefined), 'opaque');
  assert.equal(translucentBlendMode({ alphaMode: 'mask', depthTest: false }), 'opaque', 'WebGL2 reads depthTest only for blend and add parts');
  assert.equal(translucentBlendMode({ alphaMode: 'blend' }), 'blend');
  assert.equal(translucentBlendMode({ alphaMode: 'add', depthTest: true }), 'add');
  assert.equal(translucentBlendMode({ alphaMode: 'blend', depthTest: false }), 'blend-overlay');
  assert.equal(translucentBlendMode({ alphaMode: 'add', depthTest: false }), 'add-overlay');
});

test('additive pipelines add source colour times alpha and keep the frame alpha, and overlays skip the depth test', () => {
  assert.deepEqual(litBlendState('opaque'), { blend: undefined, depthWriteEnabled: true, depthCompare: 'less' });
  assert.deepEqual(litBlendState('cutout'), litBlendState('opaque'));
  const blend = litBlendState('blend');
  assert.deepEqual(blend.blend.color, { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }, 'premultiplied, as before');
  assert.equal(blend.depthWriteEnabled, false);
  assert.equal(blend.depthCompare, 'less');
  const add = litBlendState('add');
  assert.deepEqual(add.blend.color, { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' }, "WebGL2's srcAlphaOne: SRC_ALPHA, ONE");
  assert.deepEqual(add.blend.alpha, { srcFactor: 'zero', dstFactor: 'one', operation: 'add' }, "WebGL2's srcAlphaOne: ZERO, ONE");
  assert.equal(litBlendState('add-overlay').depthCompare, 'always');
  assert.equal(litBlendState('blend-overlay').depthCompare, 'always');
  assert.equal(litBlendState('blend-overlay').depthWriteEnabled, false);
  const webgl2 = readFileSync(new URL('../src/glaze-backend-webgl2.js', import.meta.url), 'utf8');
  assert.match(webgl2, /blendMode === 'srcAlphaOne'\) context\.blendFuncSeparate\(context\.SRC_ALPHA, context\.ONE, context\.ZERO, context\.ONE\)/);
});

test('translucent batches draw in WebGL2 order: sorted blends, adds, then both again with the depth test off', () => {
  const batches = ['add-overlay', 'blend', 'blend-overlay', 'add', 'blend', 'opaque'].map((blendMode, index) => ({ blendMode, index }));
  const phases = translucentPhases(batches);
  assert.deepEqual(phases.map(phase => [phase.blendMode, phase.sorted, phase.batches.map(batch => batch.index)]), [
    ['blend', true, [1, 4]],
    ['add', false, [3]],
    ['blend-overlay', true, [2]],
    ['add-overlay', false, [0]],
  ]);
  assert.deepEqual(translucentPhases([{ blendMode: 'add' }]).map(phase => phase.blendMode), ['add'], 'empty phases are left out');
  const renderer = readFileSync(new URL('../src/renderer.js', import.meta.url), 'utf8');
  const drawBlend = renderer.slice(renderer.indexOf('  drawBlendBatches(frame) {'));
  const additive = renderer.slice(renderer.indexOf('function drawAdditive(renderer, batches) {')).split('\n}')[0];
  assert.ok(additive.includes("blendMode: 'srcAlphaOne'"));
  assert.ok(additive.includes('for (const batch of batches) renderer.drawAlphaBatch(batch, true)'));
  const positions = [
    'drawBlendedBatchesInOrder(this, depthOrdered)', 'drawAdditive(this, depthAddBatches)',
    'drawBlendedBatchesInOrder(this, overlayOrdered)', 'drawAdditive(this, overlayAddBatches)',
  ].map(text => drawBlend.indexOf(text));
  assert.ok(positions.every((position, index) => position > 0 && (index === 0 || position > positions[index - 1])), 'the WebGL2 order the phases copy');
});

function fakeBatch(blendMode, instanceCount, depths) {
  const instanceData = new Float32Array(instanceCount * WEBGPU_INSTANCE_FLOATS);
  depths.forEach((depth, index) => {
    instanceData.set(identity, index * WEBGPU_INSTANCE_FLOATS);
    instanceData[index * WEBGPU_INSTANCE_FLOATS + 14] = depth;
  });
  return {
    blendMode,
    instanceCount,
    instanceData,
    sortCenter: [0, 0, 0],
    indexCount: 3,
    visibleIndicesData: new Uint32Array(instanceCount),
    visibleIndicesBuffer: `${blendMode}-visible-buffer`,
    visibleInstanceBindGroup: `${blendMode}-visible`,
    identityInstanceBindGroup: `${blendMode}-identity`,
    materialBindGroup: `${blendMode}-material`,
  };
}

test('sorted phases draw back to front and additive phases draw every instance once, each with its own pipeline', () => {
  const blend = fakeBatch('blend', 2, [-1, -5]);
  const add = fakeBatch('add', 3, [-2, -3, -4]);
  const overlayBlend = fakeBatch('blend-overlay', 2, [-6, -1]);
  const overlay = fakeBatch('add-overlay', 1, [-1]);
  const writes = [];
  const commands = [];
  const backend = {
    blendBatches: [overlay, add, overlayBlend, blend],
    translucentOrder: new TranslucentOrder(WEBGPU_INSTANCE_FLOATS),
    view: identity,
    blendBatchCursors: new Uint32Array(4),
    device: { queue: { writeBuffer: (buffer, offset, data, start, bytes) => writes.push([buffer, [...new Uint32Array(data, start, bytes / 4)]]) } },
    ensureLitPipeline: (batch, blendMode) => ({ key: blendMode, pipeline: `pipeline-${blendMode}` }),
    frameBindGroupFor: () => 'frame',
  };
  const pass = {
    setPipeline: pipeline => commands.push(pipeline),
    setBindGroup: (slot, group) => commands.push(`${slot}:${group}`),
    setVertexBuffer() {},
    setIndexBuffer() {},
    drawIndexed: (indexCount, count, firstIndex, baseVertex, first) => commands.push(`draw ${count} from ${first}`),
  };
  const state = { pipelineKey: null, frameBindGroup: 'frame', drawCalls: 0, trianglesDrawn: 0 };
  blend.parts = [{ material: { alphaMode: 'blend' } }];
  blend.instanceData[40] = 1;
  const runCount = sortBlendRuns(backend, [blend]);
  drawBlendCutouts(backend, pass, state, [blend]);
  recordTranslucentDraws(backend, pass, state, runCount);
  assert.deepEqual(writes, [
    ['blend-visible-buffer', [1, 0]],
    ['blend-overlay-visible-buffer', [0, 1]],
  ], 'each phase sorts its own instances once');
  assert.deepEqual(commands.filter(command => command.startsWith('pipeline') || command.startsWith('draw') || command.startsWith('1:')), [
    'pipeline-cutout', '1:blend-visible', 'draw 2 from 0',
    'pipeline-blend', '1:blend-visible', 'draw 2 from 0',
    'pipeline-add', '1:add-identity', 'draw 3 from 0',
    'pipeline-blend-overlay', '1:blend-overlay-visible', 'draw 2 from 0',
    'pipeline-add-overlay', '1:add-overlay-identity', 'draw 1 from 0',
  ]);
  assert.equal(state.drawCalls, 5);
  assert.equal(state.trianglesDrawn, 10);
});

test('instance opacity adds opacityBias and scales blended and additive parts only, as WebGL2 does', () => {
  const scaled = { opacityScale: { value: 0.5 } };
  assert.equal(webGpuInstanceOpacity({ alphaMode: 'blend', opacity: 0.4, opacityBias: 0.2 }, scaled), 0.30000000000000004);
  assert.equal(webGpuInstanceOpacity({ alphaMode: 'add', opacity: 0.6 }, scaled), 0.3);
  assert.equal(webGpuInstanceOpacity({ alphaMode: 'mask', opacity: 0.6, opacityBias: -0.1 }, scaled), 0.5, 'a mask part ignores opacityScale on WebGL2');
  assert.equal(webGpuInstanceOpacity({ opacity: 0.4, opacityBias: 0.1 }, scaled), 1, 'an opaque part draws at full opacity on WebGL2');
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS);
  packWebGpuInstance(target, 0, part({ alphaMode: 'add', opacity: 0.5, opacityBias: 0.25 }, scaled), false);
  assert.equal(target[OPACITY_SLOT], 0.375);
  const renderer = readFileSync(new URL('../src/renderer.js', import.meta.url), 'utf8');
  assert.match(renderer, /alphaMode === 'mask' \|\| \(alphaMode === 'blend' && material\.transmission > 0\) \? \(material\.opacity \?\? 1\) \+ \(material\.opacityBias \?\? 0\) : 1/, 'the mask opacity WebGL2 binds as a uniform');
  assert.match(renderer, /isTranslucentMode\(alphaMode\) \? \(\(material\.opacity \?\? 1\) \+ \(material\.opacityBias \?\? 0\)\) \* \(part\?\.opacityScale\?\.value \?\? 1\) : 1/);
});

test('additive parts cast no shadow unless they ask for one, as on WebGL2', () => {
  assert.equal(castsShadowByDefault(part({ alphaMode: 'add' })), false);
  assert.equal(castsShadowByDefault(part({ alphaMode: 'add' }, { castShadow: true })), true);
  assert.equal(castsShadowByDefault(part({ alphaMode: 'blend' })), true);
});

test('additive, overlay, biased and glass-adjacent materials draw on WebGPU', () => {
  const supported = parts => supportsWebGpuGlazeScene(parts, { hdr: true });
  assert.equal(supported([part({ alphaMode: 'add', opacity: 0.4 })]).supported, true);
  assert.equal(supported([part({ alphaMode: 'blend', depthTest: false, opacityBias: 0.1 })]).supported, true);
  assert.equal(supported([part({ alphaMode: 'mask', opacityBias: -0.2 })]).supported, true);
  assert.deepEqual(supported([part({ alphaMode: 'blend', depthTest: 'no' })]).reasons, ['depthTest must be true or false (WebGPU limit)']);
  assert.equal(supported([part({ alphaMode: 'add' }), part({ transmission: 1, roughness: 0.05 })]).supported, true, 'additive parts beside glass draw on WebGPU (#4363)');
  assert.equal(supported([part({ alphaMode: 'add', throughGlass: true }), part({ transmission: 1, roughness: 0.05 })]).supported, true, 'throughGlass additive parts draw on WebGPU (#4363)');
  assert.equal(supported([part({ transmission: 1, roughness: 0.05, depthTest: false })]).supported, true, 'glass ignores depthTest: false just like WebGL2 (#4363)');
  assert.equal(supported([part({ tag: 'water', alphaMode: 'add' })]).supported, true, 'additive water draws on WebGPU (#4364)');
  assert.equal(supported([part({ alphaMode: 'add', boxMapScale: 1 })]).supported, true, 'additive box mapping draws on WebGPU');
});
