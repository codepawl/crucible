import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import {
  PUDDLE_MASK_BINDING,
  PUDDLE_UNIFORM_BINDING,
  PUDDLE_UNIFORM_BYTES,
  WATER_MIRROR_SAMPLER_BINDING,
  WATER_MIRROR_TEXTURE_BINDING,
  WATER_MIRROR_UNIFORM_BINDING,
  WATER_MIRROR_UNIFORM_BYTES,
  WebGpuPuddles,
  createWaterMirrorFrameLayout,
  hasActivePuddles,
  hasPuddleMask,
  puddleFillLevelFor,
  puddleShaderParts,
} from '../src/glaze-webgpu-puddles.js';
import {
  WATER_MIRROR_UNIFORM_FLOATS,
  WebGpuWaterMirror,
  attachWebGpuWaterReflection,
  waterMirrorShaderParts,
} from '../src/glaze-webgpu-water-reflection.js';
import { WebGpuWaterScene } from '../src/glaze-webgpu-water.js';
import { attachWaterReflection, attachWetMirror, createReflectionPacing, flagWetMirrorParts } from '../src/water-reflection.js';
import { registerPuddleMask } from '../src/wetness-puddles.js';

const IDENTITY = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function fakeGpuDevice() {
  const writes = [];
  const textures = [];
  const buffers = [];
  const bindGroupLayouts = [];
  const makeView = (owner, opts = {}) => ({ owner, ...opts });
  const device = {
    writes,
    textures,
    buffers,
    bindGroupLayouts,
    queue: {
      writeBuffer(buffer, offset, data) {
        writes.push({ buffer, offset, data: new Float32Array(data.buffer ?? data, data.byteOffset ?? 0, (data.byteLength ?? data.length * 4) / 4).slice() });
      },
      writeTexture() {},
      copyExternalImageToTexture() {},
      submit() {},
    },
    createBuffer(desc) {
      const buffer = { ...desc, destroyed: false, destroy() { this.destroyed = true; } };
      buffers.push(buffer);
      return buffer;
    },
    createSampler(desc) {
      return { kind: 'sampler', ...desc };
    },
    createTexture(desc) {
      const texture = {
        ...desc,
        destroyed: false,
        createView(opts) { return makeView(texture, opts); },
        destroy() { this.destroyed = true; },
      };
      textures.push(texture);
      return texture;
    },
    createBindGroupLayout(desc) {
      bindGroupLayouts.push(desc);
      return { kind: 'layout', ...desc };
    },
    createBindGroup(desc) {
      return { kind: 'bindGroup', ...desc };
    },
    createPipelineLayout(desc) {
      return { kind: 'pipelineLayout', ...desc };
    },
    createShaderModule(desc) {
      return { kind: 'shader', ...desc };
    },
    createRenderPipeline(desc) {
      return { kind: 'pipeline', ...desc, getBindGroupLayout: () => ({ kind: 'autoLayout' }) };
    },
    createCommandEncoder(desc) {
      const passes = [];
      return {
        desc,
        passes,
        beginRenderPass(passDesc) {
          const pass = { passDesc, draws: 0, setPipeline() {}, setBindGroup() {}, draw() { this.draws++; }, end() {} };
          passes.push(pass);
          return pass;
        },
        copyTextureToTexture() {},
        finish() { return { passes }; },
      };
    },
  };
  return device;
}

function groundPart({ y = 0.16, half = 3, material = {} } = {}) {
  const positions = new Float32Array([
    -half, y - 0.04, -half, half, y - 0.04, -half, half, y - 0.04, half, -half, y - 0.04, half,
    -half, y, -half, half, y, -half, half, y, half, -half, y, half,
  ]);
  return {
    name: 'road',
    geometry: { positions, normals: new Float32Array(24), indices: new Uint32Array([4, 5, 6, 4, 6, 7]) },
    matrix: IDENTITY.slice(),
    material: { color: [0.22, 0.24, 0.27], metallic: 0.05, roughness: 0.84, ...material },
  };
}

test('extended frame layouts stay within the 16 sampled texture stage limit and bind mirror + puddle slots', () => {
  const device = fakeGpuDevice();
  const mirrorLayout = createWaterMirrorFrameLayout(device, { hasPuddleMask: false });
  const maskLayout = createWaterMirrorFrameLayout(device, { hasPuddleMask: true });
  const textureEntries = layout => layout.entries.filter(entry => entry.texture);
  assert.equal(textureEntries(mirrorLayout).length, 7, '6 base textures + waterReflection (leaves 9 for waterScene + 8 material maps)');
  assert.equal(textureEntries(maskLayout).length, 8, '7 mirror textures + puddleMask (leaves 8 for material maps on non-water batches)');
  assert.ok(mirrorLayout.entries.some(entry => entry.binding === WATER_MIRROR_TEXTURE_BINDING));
  assert.ok(mirrorLayout.entries.some(entry => entry.binding === WATER_MIRROR_SAMPLER_BINDING));
  assert.ok(mirrorLayout.entries.some(entry => entry.binding === WATER_MIRROR_UNIFORM_BINDING));
  assert.ok(mirrorLayout.entries.some(entry => entry.binding === PUDDLE_UNIFORM_BINDING));
  assert.ok(!mirrorLayout.entries.some(entry => entry.binding === PUDDLE_MASK_BINDING));
  assert.ok(maskLayout.entries.some(entry => entry.binding === PUDDLE_MASK_BINDING));
  assert.equal(WATER_MIRROR_UNIFORM_BYTES, WATER_MIRROR_UNIFORM_FLOATS * 4);
});

test('puddle helpers and WGSL blocks splice mirror + standing water without undefined tokens', () => {
  assert.equal(hasActivePuddles({ wetness: 0.8, puddles: { coverage: 0.5 } }), true);
  assert.equal(hasActivePuddles({ wetness: 0, puddles: { coverage: 0.5 } }), false);
  assert.equal(hasActivePuddles({ wetness: 0.8, puddles: { coverage: 0 } }), false);
  assert.equal(hasPuddleMask({ wetness: 0.8, puddles: { coverage: 0.5, from: 'mask', mask: 'b'.repeat(64) } }), true);
  assert.equal(hasPuddleMask({ wetness: 0.8, puddles: { coverage: 0.5, from: 'cavity' } }), false);
  assert.equal(puddleFillLevelFor({ wetness: 0.5, puddles: { coverage: 0.8, from: 'height' } }, { wetnessState: [0.75, 0.71, 0, 0] }), 0.71);
  assert.equal(puddleFillLevelFor({ wetness: 1, puddles: { coverage: 0.5, from: 'mask' } }, { wetnessState: [1, 0.7, 0, 0] }), 0.95 - 0.8 * 0.5);

  assert.equal(waterMirrorShaderParts({}), null);
  const mirrorParts = waterMirrorShaderParts({ waterReflect: true, mirrorClip: true, lightShading: false });
  const puddlesWithMask = puddleShaderParts({ hasMask: true, hasWaterReflection: true });
  const shader = createWebGpuOpaqueShader({
    viewTransform: 'aces',
    deformed: false,
    hasBaseMap: false,
    cascades: null,
    wetness: puddlesWithMask,
    waterMirror: mirrorParts,
  });
  assert.match(shader, /struct WaterMirrorUniforms/);
  assert.match(shader, /struct WetPuddleUniforms/);
  assert.match(shader, /var puddleMaskTexture: texture_2d<f32>/);
  assert.match(shader, /fn waterMirrorColor\(/);
  assert.match(shader, /waterMirrorSharpness = select/);
  assert.match(shader, /input\.worldPosition\.y < waterMirror\.clipAndEnabled\.x \+ 0\.05/);
  assert.doesNotMatch(shader, /undefined/);
});

test('WebGpuPuddles packs keep-out boxes, ground height, mask bounds and uploads registered or raw mask images', () => {
  const device = fakeGpuDevice();
  const road = groundPart({ y: 0.16, half: 3 });
  const whiteTexture = device.createTexture({ label: 'white', size: [1, 1, 1], format: 'rgba8unorm' });
  const renderer = {
    device,
    sceneParts: [road],
    whiteTexture,
    lighting: { wetness: 0.99, wetnessState: [0.99, 0.65, 0, 0] },
  };
  const puddles = new WebGpuPuddles(renderer);
  assert.equal(puddles.uniformBuffer.size, PUDDLE_UNIFORM_BYTES);

  assert.equal(puddles.update({ wetness: 0.9, puddles: { coverage: 0.8, from: 'height' } }), false);
  let last = device.writes.at(-1).data;
  assert.equal(last[0], Math.fround(0.99));
  assert.equal(last[1], Math.fround(0.65));
  assert.equal(last[3], Math.fround(0.16));
  assert.deepEqual([...last.slice(4, 8)], [-3, -3, 3, 3]);
  assert.equal(last[8], 0, 'height source id');

  const maskId = 'c'.repeat(64);
  const maskData = new Uint8ClampedArray(4 * 4 * 4).fill(180);
  registerPuddleMask(maskId, { width: 4, height: 4, data: maskData });
  assert.equal(puddles.update({ wetness: 0.9, puddles: { coverage: 0.5, from: 'mask', mask: maskId } }), true, 'new mask triggers bind group rebuild');
  assert.equal(puddles.update({ wetness: 0.9, puddles: { coverage: 0.5, from: 'mask', mask: maskId } }), false, 'same mask reuses texture');
  last = device.writes.at(-1).data;
  assert.equal(last[8], 2, 'mask source id');
  assert.equal(last[9], 1, 'mask active flag');
  assert.equal(puddles.maskView.owner, puddles.maskTexture, 'maskView exposes the uploaded mask texture view, not whiteTexture');

  assert.equal(puddles.update({ wetness: 0.9, puddles: { coverage: 0.5, from: 'cavity' } }), true, 'leaving mask mode releases mask texture');
  assert.equal(puddles.maskTexture, null);
  assert.equal(puddles.maskView.owner, whiteTexture);
  puddles.invalidateParts();
  puddles.dispose();
  assert.equal(puddles.uniformBuffer, null);
});

test('attachWaterReflection and attachWetMirror dispatch to WebGPU, reuse cached mirror frames, respect pacing/invalidation and detach cleanly', () => {
  const device = fakeGpuDevice();
  const whiteTexture = device.createTexture({ label: 'white', size: [1, 1, 1], format: 'rgba8unorm' });
  const renderCalls = [];
  const mirrorCalls = [];
  let rebinds = 0;
  const mirrorOnlyGeom = { mirrorOnly: true };
  const batch = {
    levelGeometries: [{ mirrorOnly: false }, mirrorOnlyGeom],
    levelErrors: [0, 4],
  };
  const renderer = {
    device,
    hdr: true,
    viewTransform: 'aces',
    reversedDepth: false,
    depthFormat: 'depth32float',
    whiteTexture,
    canvas: { width: 400, height: 200 },
    viewProjection: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 3, 4, 1]),
    layouts: {
      skyFrameBindGroupLayout: device.createBindGroupLayout({ entries: [] }),
      envBackgroundBindGroupLayout: device.createBindGroupLayout({ entries: [] }),
    },
    batches: [batch],
    exactFrames: false,
    ensureWaterMirror() {
      this.waterMirror ??= new WebGpuWaterMirror(this);
      return this.waterMirror;
    },
    rebuildExtendedFrameBindGroups() {
      rebinds++;
    },
    render(frame) {
      if (frame.reflectionTarget) mirrorCalls.push(frame);
      else renderCalls.push(frame);
    },
    updateParts() {},
    updatePartVertices() {},
    dispose() {},
    attachWebGpuWaterReflection(surface, options) {
      return attachWebGpuWaterReflection(this, surface, options);
    },
  };

  const parts = flagWetMirrorParts([groundPart({ y: 0.2, half: 4 })]);
  const detach = attachWetMirror(renderer, parts);
  assert.deepEqual(batch.mirrorErrors, [0, 4], 'mirrorOnly levels remain available in mirrorErrors');
  assert.deepEqual(batch.levelErrors, [0, Infinity], 'mirrorOnly levels are hidden from main draws');

  const frame = { eye: [1, 2, 3], target: [0, 0.2, 0] };
  renderer.render(frame);
  assert.equal(mirrorCalls.length, 1, 'first looking-down frame draws the mirror');
  assert.equal(renderCalls.length, 1);
  assert.equal(mirrorCalls[0].eye[0], 1);
  assert.ok(Math.abs(mirrorCalls[0].eye[1] - (2 * 0.2 - 2)) < 1e-6, 'mirrored eye reflects across plane height');
  assert.equal(mirrorCalls[0].eye[2], 3);
  assert.deepEqual(mirrorCalls[0].up, [0, -1, 0], 'mirrored up flips vertically');
  assert.equal(renderer.waterMirror.target.width, 400, 'wet mirror uses full canvas resolution');

  // Same frame reuses cached mirror without redrawing.
  renderer.render(frame);
  assert.equal(mirrorCalls.length, 1, 'identical frame reuses cached mirror');
  assert.equal(renderCalls.length, 2);

  // updatePartVertices invalidates the mirror cache.
  renderer.updatePartVertices();
  renderer.render(frame);
  assert.equal(mirrorCalls.length, 2, 'updatePartVertices invalidates cached mirror');

  // Looking up disables the mirror pass.
  renderer.render({ eye: [1, 0.05, 3], target: [0, 0.2, 0] });
  assert.equal(mirrorCalls.length, 2, 'camera below plane skips mirror draw');
  assert.equal(renderer.waterMirror.ready, false);

  detach();
  assert.equal(renderer.waterMirror.target, null, 'detach releases mirror target');

  // attachWaterReflection honors pacing (updateEvery: 2 when frame times exceed budget, 1 when exactFrames is true).
  const pacing = createReflectionPacing({ targetFps: 60, windowSize: 2 });
  pacing.sample(40);
  pacing.sample(40);
  assert.equal(pacing.updateEvery, 2);
  const detachPaced = attachWaterReflection(renderer, { height: 0 }, { scale: 0.5, pacing });
  renderer.render({ eye: [0, 2, 4], target: [0, 0, 0] });
  renderer.render({ eye: [0.5, 2, 4], target: [0, 0, 0] });
  assert.equal(mirrorCalls.length, 3, 'paced updateEvery=2 skips second moving frame');
  renderer.exactFrames = true;
  renderer.render({ eye: [1, 2, 4], target: [0, 0, 0] });
  assert.equal(mirrorCalls.length, 4, 'exactFrames forces mirror redraw every frame');
  detachPaced();
  assert.ok(rebinds > 0);
});

test('WebGpuWaterScene configures opaque resolve and blended continuation for MSAA and single-sample targets', () => {
  const device = fakeGpuDevice();
  const encoder = device.createCommandEncoder({ label: 'water-scene' });
  const msaaRenderer = {
    device,
    colorFormat: 'rgba16float',
    samples: 4,
    msaaColorView: { kind: 'msaaColor' },
    msaaDepthView: { kind: 'msaaDepth' },
    layouts: {},
    batches: [],
  };
  const msaaScene = new WebGpuWaterScene(msaaRenderer);
  const colorAttachment = { view: msaaRenderer.msaaColorView, resolveTarget: { kind: 'hdrResolve' }, storeOp: 'discard' };
  msaaScene.prepareOpaquePass(colorAttachment, 160, 90, false);
  assert.equal(colorAttachment.resolveTarget, msaaScene.sceneView, 'MSAA resolves opaque scene directly into waterScene');
  assert.equal(colorAttachment.storeOp, 'store');
  let ended = false;
  const blendPass = msaaScene.follow({ end() { ended = true; } }, encoder, { resolveTarget: { kind: 'hdrResolve' }, keepDepth: false, frameBindGroup: { kind: 'frame' } });
  assert.equal(ended, true);
  assert.equal(blendPass.passDesc.colorAttachments[0].loadOp, 'load');
  assert.equal(blendPass.passDesc.depthStencilAttachment.depthLoadOp, 'load');
  msaaScene.dispose();

  const singleRenderer = { ...msaaRenderer, samples: 1 };
  const singleScene = new WebGpuWaterScene(singleRenderer);
  const singleAttachment = { view: { kind: 'hdrResolve' }, storeOp: 'store' };
  singleScene.prepareOpaquePass(singleAttachment, 160, 90, false);
  assert.equal(singleAttachment.view, singleScene.sceneView, 'single-sample draws opaque directly into waterScene');
  const singlePass = singleScene.follow({ end() {} }, encoder, { resolveTarget: { kind: 'hdrResolve' }, keepDepth: true });
  assert.equal(singlePass.passDesc.colorAttachments[0].loadOp, 'load');
  assert.equal(singlePass.passDesc.depthStencilAttachment.depthStoreOp, 'store');
  singleScene.dispose();
});

test('depth layers match water vertex streams and extended frame layouts, and glass exits bind the base frame group (#4645)', () => {
  const depthLayers = readFileSync(new URL('../src/glaze-webgpu-depth-layers.js', import.meta.url), 'utf8');
  assert.match(depthLayers, /waterVariant:\s*batch\.water\?\.variant \?\? 0/);
  assert.match(depthLayers, /frameKindFor\(renderer,\s*batch,\s*false\)/);
  assert.match(depthLayers, /layouts\.puddleMaskFrameLayout/);
  assert.match(depthLayers, /layouts\.waterMirrorFrameLayout/);
  const refraction = readFileSync(new URL('../src/glaze-webgpu-refraction.js', import.meta.url), 'utf8');
  assert.match(refraction, /batch\.probeData \? renderer\.probeFrameBindGroups\.get\(batch\.probeData\) : renderer\.frameBindGroup/);
});
