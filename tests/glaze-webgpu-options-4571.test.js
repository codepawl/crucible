import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4, vec4 } from 'gl-matrix';
import { createGlazeRenderer } from '../src/glaze-webgpu-renderer.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { createWebGpuBenchmarkShader } from '../src/glaze-webgpu-benchmark.js';
import { rankedPositionWgsl, writeReversedViewProjection } from '../src/glaze-webgpu-flush.js';
import { litBlendState } from '../src/glaze-webgpu-translucent.js';
import { createWebGpuAmbientOcclusionShader } from '../src/glaze-webgpu-ambient-occlusion.js';
import { createWebGpuDepthOfFieldShader } from '../src/glaze-webgpu-depth-of-field.js';
import { createWebGpuMotionBlurShader } from '../src/glaze-webgpu-motion-blur.js';
import { createWebGpuSkyShader, createWebGpuEnvironmentBackgroundShader } from '../src/glaze-webgpu-shaders.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';
import { gatherDepth } from '../src/glaze-webgpu-depth-block.js';
import { refractiveShader } from '../src/glaze-webgpu-refraction.js';
import { GLASS_WGSL } from '../src/glaze-webgpu-glass-pass.js';
import { reverseProjectionDepth } from '../src/reversed-depth.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

function samplePart(overrides = {}) {
  return {
    name: 'sample',
    geometry: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
    matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { color: [0.8, 0.3, 0.2], roughness: 0.4, metallic: 0.1 },
    ...overrides,
  };
}

const sampleFrame = { eye: [0, 1, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45 };

async function withMockRenderer(callback) {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    return await callback(mock);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
}

test('device selection covers benchmark, reversedDepth, sampling limits, maxAnisotropy, lodPixelError and specular (#4571)', () => {
  const part = samplePart({ material: { color: [0.7, 0.5, 0.4], roughness: 0.3, metallic: 0, specular: 1.5, specularColor: [0.9, 0.7, 0.5], ior: 1.6 } });
  for (const options of [
    { benchmark: true },
    { benchmark: true, hdr: true, reversedDepth: true },
    { reversedDepth: true },
    { reversedDepth: 'auto' },
    { reversedDepth: false },
    { samples: 1, denseSamples: 1, maxAnisotropy: 1, lodPixelError: 4, shading: 'full' },
    { samples: 4, denseSamples: 4, maxAnisotropy: 16, lodPixelError: 0, shading: 'light' },
  ]) {
    assert.equal(supportsWebGpuGlazeScene([part], options).supported, true, JSON.stringify(options));
  }
  for (const [label, options] of [
    ['samples=2', { samples: 2 }],
    ['samples=8', { samples: 8 }],
    ['denseSamples=2', { denseSamples: 2 }],
    ['maxAnisotropy=0', { maxAnisotropy: 0 }],
    ['maxAnisotropy=17', { maxAnisotropy: 17 }],
    ['maxAnisotropy=1.5', { maxAnisotropy: 1.5 }],
    ['shading=flat', { shading: 'flat' }],
  ]) {
    const verdict = supportsWebGpuGlazeScene([part], options);
    assert.equal(verdict.supported, false, label);
    assert.match(verdict.reason, /\(WebGPU limit\)$/, label);
  }
});

test('benchmark mode draws flat part colours without HDR, shadows or reversed depth (#4571)', async () => {
  await withMockRenderer(async mock => {
    let coplanarCalls = 0;
    const renderer = await createGlazeRenderer(mock.canvas, [samplePart()], {
      benchmark: true,
      hdr: true,
      reversedDepth: true,
      ground: false,
      resolveCoplanar: () => { coplanarCalls += 1; },
    });
    assert.equal(renderer.device, mock.device);
    assert.equal(renderer.benchmark, true);
    assert.equal(renderer.hdr, false);
    assert.equal(renderer.reversedDepth, false);
    assert.equal(coplanarCalls, 0);
    assert.equal(renderer.capabilities.hdr, false);
    assert.equal(renderer.capabilities.hdrRequested, true);
    assert.equal(renderer.capabilities.hdrFallbackReason, 'HDR is disabled in benchmark mode');
    assert.equal(renderer.capabilities.reversedDepth, false);
    const start = mock.created.renderPasses.length;
    renderer.render(sampleFrame);
    const passes = mock.created.renderPasses.slice(start);
    assert.equal(passes.length, 1);
    assert.equal(passes[0].label, 'glaze-webgpu-benchmark-pass');
    assert.equal(renderer.pipelines.benchmarkPipelines.size, 1);
    assert.match(createWebGpuBenchmarkShader({ deformed: false }), /instance\.colorAndMetallic\.rgb/);
    assert.match(createWebGpuBenchmarkShader({ deformed: true }), /skinTransform/);
    renderer.dispose();
  });
});

test('reversedDepth switches on for auto and true, opts out on false, and flips depth state (#4571)', async () => {
  await withMockRenderer(async mock => {
    const enabled = await createGlazeRenderer(mock.canvas, [samplePart()], { reversedDepth: true, ground: false, hdr: true });
    assert.equal(enabled.reversedDepth, true);
    assert.equal(enabled.capabilities.reversedDepth, true);
    const startReversed = mock.created.renderPasses.length;
    enabled.render(sampleFrame);
    const reversedOpaque = mock.created.renderPasses.slice(startReversed).find(pass => pass.label === 'glaze-webgpu-opaque-pass');
    assert.ok(reversedOpaque);
    assert.equal(enabled.pipelines.skyPipeline.depthStencil.depthCompare, 'greater-equal');
    assert.equal(enabled.pipelines.envBackgroundPipeline.depthStencil.depthCompare, 'greater-equal');
    const litReversed = enabled.pipelines.litPipelines.values().next().value;
    assert.equal(litReversed.depthStencil.depthCompare, 'greater');
    enabled.dispose();

    const automatic = await createGlazeRenderer(mock.canvas, [samplePart()], { reversedDepth: 'auto', ground: false });
    assert.equal(automatic.reversedDepth, true);
    automatic.dispose();

    const disabled = await createGlazeRenderer(mock.canvas, [samplePart()], { reversedDepth: false, ground: false });
    assert.equal(disabled.reversedDepth, false);
    assert.equal(disabled.capabilities.reversedDepth, false);
    disabled.render(sampleFrame);
    assert.equal(disabled.pipelines.skyPipeline.depthStencil.depthCompare, 'less-equal');
    const litStandard = disabled.pipelines.litPipelines.values().next().value;
    assert.equal(litStandard.depthStencil.depthCompare, 'less');
    disabled.dispose();
  });
});

test('camera-relative reversed-Z matrix and reversed depth shaders match WebGL2 math (#4571)', () => {
  const eye = [500, 12, -250];
  const target = [500, 12, -260];
  const view = mat4.lookAt(mat4.create(), eye, target, [0, 1, 0]);
  const projection = mat4.perspective(mat4.create(), Math.PI / 4, 16 / 9, 0.1, 600);
  const directReversed = mat4.multiply(mat4.create(), reverseProjectionDepth(mat4.create(), projection), view);
  const relative = writeReversedViewProjection(mat4.create(), mat4.create(), projection, view);

  const world = [501.5, 11.2, -280];
  const expected = vec4.transformMat4(vec4.create(), [...world, 1], directReversed);
  const actual = vec4.transformMat4(vec4.create(), [world[0] - eye[0], world[1] - eye[1], world[2] - eye[2], 1], relative);
  for (let axis = 0; axis < 4; axis++) {
    assert.ok(Math.abs(actual[axis] - expected[axis]) < 1e-4, `axis ${axis}: ${actual[axis]} vs ${expected[axis]}`);
  }

  assert.deepEqual(litBlendState('opaque', true), { blend: undefined, depthWriteEnabled: true, depthCompare: 'greater' });
  assert.equal(litBlendState('blend', true).depthCompare, 'greater');
  assert.equal(litBlendState('blend-overlay', true).depthCompare, 'always');
  assert.match(rankedPositionWgsl(true), /world\.xyz - frame\.eyeAndExposure\.xyz/);
  assert.match(createWebGpuSkyShader({ reversedDepth: true }), /0\.0/);
  assert.match(createWebGpuEnvironmentBackgroundShader({ reversedDepth: true }), /0\.0/);
  assert.match(createWebGpuAmbientOcclusionShader({ multisampled: true, reversedDepth: true }), /1\.0 - nearest/);
  assert.match(createWebGpuAmbientOcclusionShader({ multisampled: false, reversedDepth: true }), /1\.0 - textureLoad/);
  assert.match(createWebGpuDepthOfFieldShader({ multisampled: true, reversedDepth: true }), /1\.0 - nearest/);
  assert.match(createWebGpuMotionBlurShader({ multisampled: true, reversedDepth: true }), /1\.0 - nearest/);
  assert.match(createWebGpuObjectIdShader({ reversedDepth: true }), /eyeAndExposure/);
  assert.match(gatherDepth(8, true), /0x3f800001u - bitcast<u32>\(z\)/);
  const reversedRefraction = refractiveShader(GLASS_WGSL, true, false, false, false, false, true);
  assert.match(reversedRefraction, /point\.z < stored/);
  assert.match(reversedRefraction, /storedDepth > nearestDepth \+ tolerance/);
});
