import test from 'node:test';
import assert from 'node:assert/strict';
import { installRenderPasses } from '../src/render-passes.js';
import { previewHarness } from './support/preview-harness.mjs';

function fakeWebGl2Renderer(parts) {
  const calls = [];
  const context = {
    FRAMEBUFFER: 0x8d40, RGBA: 0x1908, UNSIGNED_BYTE: 0x1401,
    bindFramebuffer: (target, framebuffer) => calls.push({ bind: framebuffer }),
    readPixels: (x, y, width, height, format, type, pixels) => {
      calls.push({ read: [x, y, width, height] });
      pixels.fill(7);
    },
  };
  const renderer = {
    batches: [{ parts }],
    canvas: { width: 3, height: 2 },
    context,
    drawsInOpaqueLoop: () => true,
    takesObjectIds: () => true,
    render: frame => calls.push({ render: frame }),
  };
  installRenderPasses(renderer);
  return { renderer, calls };
}

test('the WebGL2 renderer reads object ids through the same async API as the WebGPU renderer (#4364)', async () => {
  const parts = [{ name: 'floor' }, { name: 'lamp/shade', group: 'lamp' }, { name: 'lamp/stem', group: 'lamp' }];
  const { renderer, calls } = fakeWebGl2Renderer(parts);
  const pixels = await renderer.readObjectIds({ eye: [1, 2, 3], target: [0, 0, 0], previousCamera: { eye: [0, 0, 1] } });
  assert.equal(pixels.length, 3 * 2 * 4);
  assert.ok(pixels.every(value => value === 7));
  assert.equal(calls[0].render.pass, 'objectId');
  assert.equal(calls[0].render.previousCamera, undefined, 'the id pass draws no motion vectors');
  assert.deepEqual(calls[0].render.eye, [1, 2, 3]);
  assert.deepEqual(calls.at(-2).read, [0, 0, 3, 2]);
  assert.equal(calls.at(-1).bind, null, 'the canvas framebuffer is bound again after the read');
  const table = await renderer.objectIdTable();
  assert.deepEqual(table.names, ['floor', 'lamp/shade', 'lamp/stem']);
  assert.deepEqual({ ...table.nodes }, { floor: [1], lamp: [2, 3] });
  assert.deepEqual(table.parts, parts);
});

const twoBoxes = {
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', color: [0.4, 0.5, 0.6] }],
  nodes: [
    { id: 'front', geometry: 'cube', material: 'paint', translation: [0, 0, 1] },
    { id: 'back', geometry: 'cube', material: 'paint', translation: [0, 0, -1] },
  ],
};

// A renderer whose ids arrive later, as a WebGPU readback does: every pixel shows the first part.
function idsArriveLater(harness) {
  const renderer = harness.renderer();
  const moments = [];
  renderer.readObjectIds = async () => {
    moments.push({ asked: harness.renders.length });
    await new Promise(resolve => setTimeout(resolve, 5));
    moments.push({ answered: harness.renders.length });
    const pixels = new Uint8Array(harness.canvas.width * harness.canvas.height * 4);
    for (let offset = 0; offset < pixels.length; offset += 4) pixels[offset] = 1;
    return pixels;
  };
  renderer.objectIdTable = async () => ({ parts: [harness.scene().parts.find(part => part.name === 'front')] });
  return moments;
}

test('scene_look labels wait for object ids that arrive later and draw the frame after them (#4364)', async () => {
  const harness = previewHarness();
  const sessionId = 'ids-later';
  await harness.preview.create({ recipe: twoBoxes, sessionId, backend: 'cpu', memoryBudgetMiB: 64 });
  const moments = idsArriveLater(harness);
  const { metadata } = await harness.preview.look({ sessionId, labels: true });
  assert.deepEqual(moments.map(moment => Object.keys(moment)[0]), ['asked', 'answered']);
  assert.equal(moments[1].answered, moments[0].asked, 'the beauty frame is not drawn while the ids are pending');
  const front = metadata.labels.find(label => label.id === 'front');
  const back = metadata.labels.find(label => label.id === 'back');
  assert.equal(front.visible, true);
  assert.equal(front.visiblePixels, harness.canvas.width * harness.canvas.height);
  assert.equal(back.visible, false, 'the ids show only the front box, so the back one is hidden');
});

test('a review shot with labels waits for object ids that arrive later (#4364)', async () => {
  const harness = previewHarness();
  const sessionId = 'review-ids-later';
  await harness.preview.create({ recipe: twoBoxes, sessionId, backend: 'cpu', memoryBudgetMiB: 64 });
  harness.preview.reviewBegin({ sessionId, width: 768, height: 408 });
  const moments = idsArriveLater(harness);
  const shot = await harness.preview.reviewShot({ sessionId, index: 0, width: 384, height: 384, columns: 2, labels: true,
    shot: { label: 'Front', motionTime: null, rendererTime: 0 } });
  assert.equal(moments[1].answered, moments[0].asked);
  assert.equal(shot.label, 'Front');
});

test('a WebGPU frame with any render pass goes to WebGL2, objectId included, and says how to read ids (#4364)', async () => {
  const { supportsWebGpuGlazeFrame } = await import('../src/glaze-webgpu-support.js');
  const verdict = supportsWebGpuGlazeFrame({ eye: [0, 1, 4], target: [0, 0, 0], pass: 'objectId' });
  assert.equal(verdict.supported, false);
  assert.match(verdict.reasons.join(' '), /readObjectIds/);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 4], target: [0, 0, 0] }).reasons.some(reason => /pass/.test(reason)), false);
});
