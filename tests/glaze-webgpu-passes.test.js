import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { RENDER_PASS_NAMES } from '../src/agent-scene-capabilities.js';
import { resolveEffects } from '../src/effects.js';
import { box } from '../src/geometry.js';
import { WebGPUGlazeBackend, WebGPUGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import {
  createWebGpuMotionBlurShader,
  isAnyMotionBlurActive,
  isMotionBlurActive,
  isObjectMotionBlurActive,
  packMotionBlurUniforms,
} from '../src/glaze-webgpu-motion-blur.js';
import { WEBGPU_RENDER_PASS_MODES, validateWebGpuPassFrame } from '../src/glaze-webgpu-passes.js';
import { passShaderParts } from '../src/glaze-webgpu-passes-wgsl.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { installObjectMotionBlur, packObjectMotion, sampleWorldMatrices } from '../src/object-motion-blur.js';
import { cryptomatteHashHex, cryptomatteValue, installRenderPasses } from '../src/render-passes.js';
import { withWireframe } from '../src/wireframe-pass.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';

function makePart(name, overrides = {}) {
  const { material, ...rest } = overrides;
  return {
    name,
    geometry: box(0),
    matrix: mat4.create(),
    material: { id: `${name}-mat`, color: [0.6, 0.4, 0.3], metallic: 0.1, roughness: 0.4, ...material },
    ...rest,
  };
}

async function withMockRenderer(parts, options, run) {
  const mock = createMockWebGpuEnvironment();
  mock.canvas.width = 64;
  mock.canvas.height = 48;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  installMockNavigator(mock);
  resetSharedWebGpuDevice();
  const renderer = await WebGPUGlazeRenderer.create(mock.canvas, parts, options);
  try {
    return await run(renderer, mock);
  } finally {
    renderer.dispose();
    resetSharedWebGpuDevice();
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
  }
}

test('pass shader splices keep beauty shaders untouched and emit raw and lit pass branches (#4364)', () => {
  const beauty = createWebGpuOpaqueShader({ hasBaseMap: true });
  assert.doesNotMatch(beauty, /passFrame|passBatchMeta|cryptoHash/);
  const raw = createWebGpuOpaqueShader({ hasBaseMap: true, pass: passShaderParts('raw') });
  assert.match(raw, /passFrame\.modeAndParams\.x/);
  assert.match(raw, /passBatchMeta\[input\.instanceId\]\.x/);
  const lit = createWebGpuOpaqueShader({ hasBaseMap: true, pass: passShaderParts('lit') });
  assert.match(lit, /fn cryptoHash/);
  assert.match(lit, /environmentLight/);
  assert.match(lit, /passDeltas\[deltaSlot\]/);
  assert.match(lit, /passAov\.xyz \* auxSample\.rgb/);
});

test('validateWebGpuPassFrame enforces pass names, benchmark mode, depth range and velocity inputs (#4364)', () => {
  for (const name of RENDER_PASS_NAMES) {
    assert.ok(validateWebGpuPassFrame({ pass: name }) >= 1, name);
  }
  assert.throws(() => validateWebGpuPassFrame({ pass: 'unknown' }), /Unknown render pass/);
  assert.throws(() => validateWebGpuPassFrame({ pass: 'albedo' }, true), /benchmark mode/);
  assert.throws(() => validateWebGpuPassFrame({ pass: 'depth', passDepthRange: 0 }), /passDepthRange/);
  assert.throws(() => validateWebGpuPassFrame({ pass: 'depth', passDepthRange: -5 }), /passDepthRange/);
  assert.throws(() => validateWebGpuPassFrame({ pass: 'velocity', previousCamera: { eye: [NaN, 0, 0] } }), /previousCamera\.eye/);
  assert.throws(() => validateWebGpuPassFrame({ pass: 'velocity', previousViewProjection: [1, 2, 3] }), /previousViewProjection/);
  assert.throws(() => validateWebGpuPassFrame({ pass: 'velocity', objectMotion: { matrices: [1] } }), /objectMotion\.matrices/);
});

test('WebGPUGlazeRenderer draws all 22 built-in render passes, emissionMaskPass, aovMap and transmissionMap (#4364)', async () => {
  const texData = new Uint8Array([255, 128, 64, 255, 64, 255, 128, 255, 128, 64, 255, 255, 255, 255, 255, 255]);
  const auxMap = { image: { width: 2, height: 2, data: texData }, colorSpace: 'linear', minFilter: 9729 };
  const parts = [
    makePart('box-a', { material: { aov: [0.9, 0.3, 0.1], aovMap: auxMap } }),
    makePart('box-b', { group: 'prop', matrix: mat4.fromTranslation(mat4.create(), [2, 0, 0]), material: { alphaMode: 'blend', opacity: 0.7 } }),
    makePart('glass-c', { matrix: mat4.fromTranslation(mat4.create(), [-2, 0, 0]), material: { transmission: 0.9, ior: 1.5, transmissionMap: auxMap } }),
  ];
  await withMockRenderer(parts, { hdr: true, ground: false }, async (renderer, mock) => {
    installRenderPasses(renderer);
    assert.ok(renderer.passSupport, 'installRenderPasses attaches passSupport on WebGPU');
    assert.deepEqual(renderer.passSupport.objectNames(), ['box-a', 'box-b']);
    assert.deepEqual({ ...renderer.passSupport.objectNodes() }, { 'box-a': [1], prop: [2] });
    const manifest = renderer.passSupport.cryptomatteManifest();
    assert.equal(manifest.objects['box-a'].id, 1);
    assert.equal(manifest.objects['box-a'].hash, cryptomatteHashHex('box-a'));
    assert.equal(manifest.objects['box-a'].value, cryptomatteValue(1));
    assert.equal(manifest.materials['box-a-mat'].id, 1);

    const baseFrame = {
      eye: [0, 1, 5],
      target: [0, 0, 0],
      previousCamera: { eye: [0.3, 1, 5], target: [0, 0, 0] },
      passDepthRange: 50,
    };
    for (const pass of RENDER_PASS_NAMES) {
      mock.created.renderPasses.length = 0;
      renderer.render({ ...baseFrame, pass });
      const labels = mock.created.renderPasses.map(entry => entry.label);
      assert.ok(labels.includes(`glaze-webgpu-pass-${pass}`), `draws pass ${pass}`);
      assert.ok(labels.includes('glaze-webgpu-pass-copy'), `copies pass ${pass} to swap chain`);
    }

    // emissionMaskPass suppresses the copy to canvas while keeping the pass target texture populated.
    mock.created.renderPasses.length = 0;
    renderer.render({ ...baseFrame, pass: 'emission', emissionMaskPass: true });
    assert.ok(mock.created.renderPasses.some(entry => entry.label === 'glaze-webgpu-pass-emission'));
    assert.equal(mock.created.renderPasses.some(entry => entry.label === 'glaze-webgpu-pass-copy'), false);
    assert.ok(renderer.passSupport.texture);

    // readFloatPixels supports passFloat readback on WebGPU.
    const floatPixels = await renderer.readFloatPixels({ ...baseFrame, pass: 'position', passFloat: true });
    assert.equal(floatPixels.length, 64 * 48 * 4);
  });
});

test('withWireframe draws polygon edges into the WebGPU diffuse pass and returns the fault report (#4364)', async () => {
  const parts = [makePart('cube')];
  await withMockRenderer(parts, { hdr: true, ground: false }, (renderer, mock) => {
    installRenderPasses(renderer);
    mock.created.renderPasses.length = 0;
    const report = withWireframe(renderer, () => {
      renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], pass: 'wireframe' });
    });
    assert.ok(report.edges.regular > 0, 'counts regular edges on WebGPU');
    assert.equal(report.partsSkipped, 0);
    const labels = mock.created.renderPasses.map(entry => entry.label);
    const diffuseIndex = labels.indexOf('glaze-webgpu-pass-wireframe');
    const wireIndex = labels.indexOf('glaze-webgpu-wireframe-pass');
    const copyIndex = labels.indexOf('glaze-webgpu-pass-copy');
    assert.ok(diffuseIndex >= 0 && wireIndex > diffuseIndex && copyIndex > wireIndex, 'wireframe draws after diffuse and before copy');
  });
});

test('per-object motion blur packs WebGPU object deltas, reuses preceding objectId pass or records one automatically (#4364)', async () => {
  const effects = resolveEffects({ motionBlur: { shutter: 0.2, objects: 1 } });
  const cameraOnly = resolveEffects({ motionBlur: { shutter: 0.2, objects: 0 } });
  const dummyMotion = { matrices: new Float32Array(16), rows: 1, count: 1 };
  assert.equal(isObjectMotionBlurActive(effects, { objectMotion: dummyMotion }), true);
  assert.equal(isObjectMotionBlurActive(cameraOnly, { objectMotion: dummyMotion }), false);
  assert.equal(isMotionBlurActive(effects, { previousCamera: { eye: [0, 1, 4] }, objectMotion: dummyMotion }), false);
  assert.equal(isAnyMotionBlurActive(effects, { objectMotion: dummyMotion }), true);

  const objectShader = createWebGpuMotionBlurShader({ multisampled: true, reversedDepth: true, withObjects: true });
  assert.match(objectShader, /var objectIds: texture_2d<f32>/);
  assert.match(objectShader, /var<storage, read> objectDeltas: array<mat4x4<f32>>/);
  assert.match(objectShader, /objectVelocity - velocity/);
  const packed = packMotionBlurUniforms(new Float32Array(36), {
    inverseViewProjection: new Float32Array(16),
    previousViewProjection: new Float32Array(16),
    width: 64,
    height: 48,
    objectAmount: 0.75,
    objectCount: 3,
  });
  assert.deepEqual([...packed.slice(32)], [64, 48, 0.75, 3]);

  const moving = makePart('runner');
  const still = makePart('ground-box', { matrix: mat4.fromTranslation(mat4.create(), [0, -1, 0]) });
  const parts = [moving, still];
  await withMockRenderer(parts, { hdr: true, ground: false }, (renderer, mock) => {
    installRenderPasses(renderer);
    installObjectMotionBlur(renderer);
    const previous = sampleWorldMatrices(parts);
    mat4.fromTranslation(moving.matrix, [0.5, 0, 0]);
    renderer.updateParts(parts);
    const current = sampleWorldMatrices(parts);
    const objectMotion = packObjectMotion(renderer, current, previous);
    assert.equal(objectMotion.count, 2);

    // Preceding objectId pass is reused without recording a second objectId pass on the lit frame.
    const frame = {
      eye: [0, 1, 5],
      target: [0, 0, 0],
      objectMotion,
      effects: { motionBlur: { shutter: 0.25, objects: 1 } },
    };
    renderer.render({ ...frame, pass: 'objectId', previousCamera: undefined });
    mock.created.renderPasses.length = 0;
    renderer.render(frame);
    const reusedLabels = mock.created.renderPasses.map(entry => entry.label);
    assert.ok(reusedLabels.includes('glaze-webgpu-object-motion-blur-pass'), 'runs object motion blur pass');
    assert.equal(reusedLabels.includes('glaze-webgpu-pass-objectId'), false, 'reuses cached objectId pass for same camera');

    // Moving the camera without a fresh objectId pass records objectId automatically on the same encoder.
    mock.created.renderPasses.length = 0;
    renderer.render({ ...frame, eye: [0.4, 1, 5], previousCamera: { eye: [0, 1, 5], target: [0, 0, 0] } });
    const autoLabels = mock.created.renderPasses.map(entry => entry.label);
    assert.ok(autoLabels.includes('glaze-webgpu-pass-objectId'), 'auto-records objectId when camera moved');
    assert.ok(autoLabels.includes('glaze-webgpu-object-motion-blur-pass'), 'runs object motion blur pass after auto objectId');
  });

  // Object motion blur requires hdr: true just like camera motion blur.
  await withMockRenderer(parts, { hdr: false, ground: false }, renderer => {
    assert.throws(
      () => renderer.render({ eye: [0, 1, 5], target: [0, 0, 0], objectMotion: dummyMotion, effects: { motionBlur: { shutter: 0.2, objects: 1 } } }),
      /hdr: true/,
    );
  });
});

test('WEBGPU_RENDER_PASS_MODES matches every direct WebGL2 pass mode number (#4364)', () => {
  assert.equal(Object.keys(WEBGPU_RENDER_PASS_MODES).length, 21);
  assert.equal(WEBGPU_RENDER_PASS_MODES.albedo, 1);
  assert.equal(WEBGPU_RENDER_PASS_MODES.objectId, 5);
  assert.equal(WEBGPU_RENDER_PASS_MODES.diffuse, 6);
  assert.equal(WEBGPU_RENDER_PASS_MODES.cryptomatte, 17);
  assert.equal(WEBGPU_RENDER_PASS_MODES.aov, 18);
  assert.equal(WEBGPU_RENDER_PASS_MODES.lighting, 21);
});
