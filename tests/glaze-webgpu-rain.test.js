import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { prepareWebGpuRainFrame } from '../src/glaze-webgpu-rain.js';
import { createWebGpuRainSplashShader, createWebGpuRainStreakShader } from '../src/glaze-webgpu-rain-wgsl.js';
import { supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { installRain, resolveRain } from '../src/rain.js';
import { RAIN_SPLASH_RATE, loopRainMotion } from '../src/seamless-loop.js';
import { wetnessResponse } from '../src/wetness.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';
import { previewHarness } from './support/preview-harness.mjs';

const quadGeometry = {
  positions: new Float32Array([-1, 0, -1, 1, 0, -1, -1, 0, 1, 1, 0, 1]),
  normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
  uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
  indices: new Uint32Array([0, 2, 1, 1, 2, 3]),
};
const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const groundPart = {
  name: 'ground',
  geometry: quadGeometry,
  matrix: identity,
  material: { color: [0.4, 0.42, 0.45], roughness: 0.8 },
};
const baseCamera = { eye: [0, 1.8, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45 };

async function withMockRenderer(callback, options = {}) {
  const originalNavigator = globalThis.navigator;
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [groundPart], { hdr: true, ground: false, ...options });
    try {
      await callback(renderer, mock);
    } finally {
      renderer.dispose();
    }
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true, writable: true });
  }
}

test('rain WGSL shaders avoid undefined smoothstep/pow/mod constructs and handle reversedDepth (#4363)', () => {
  for (const reversedDepth of [false, true]) {
    const streak = createWebGpuRainStreakShader({ reversedDepth });
    const splash = createWebGpuRainSplashShader({ reversedDepth });
    assert.doesNotMatch(streak, /smoothstep\(1\.0,\s*0\.35/);
    assert.match(streak, /1\.0 - smoothstep\(0\.35, 1\.0, input\.quadUv\.y\)/);
    assert.doesNotMatch(splash, /pow\(/);
    assert.match(splash, /ringDelta \* ringDelta/);
    assert.match(splash, /cycle - splashCycles \* floor\(cycle \/ splashCycles\)/);
    if (reversedDepth) {
      assert.match(streak, /worldPosition - eye/);
      assert.match(splash, /worldPosition - rain\.eyeAndGround\.xyz/);
    } else {
      assert.match(streak, /clipPosition\.z = 0\.5 \* \(clipPosition\.z \+ clipPosition\.w\)/);
      assert.match(splash, /clipPosition\.z = 0\.5 \* \(clipPosition\.z \+ clipPosition\.w\)/);
    }
  }
});

test('prepareWebGpuRainFrame resolves rain, samples curves and pairs wetness only when unset (#4363)', () => {
  const dryEnvironment = {};
  assert.equal(prepareWebGpuRainFrame({}, dryEnvironment), null);
  assert.equal(dryEnvironment.wetness, undefined);

  const pairedEnvironment = { rain: { intensity: 0.5, wetness: 0.8 } };
  const paired = prepareWebGpuRainFrame({ time: 1 }, pairedEnvironment);
  assert.ok(paired && Math.abs(paired.intensity - 0.5) < 1e-6);
  assert.ok(Math.abs(pairedEnvironment.wetness - 0.4) < 1e-6);

  const overriddenEnvironment = { wetness: 0.9, rain: { intensity: 0.5, wetness: 0.2 } };
  prepareWebGpuRainFrame({ time: 1 }, overriddenEnvironment);
  assert.equal(overriddenEnvironment.wetness, 0.9);

  const zeroEnvironment = { rain: { intensity: 0, wetness: 0.8 } };
  assert.equal(prepareWebGpuRainFrame({ time: 1 }, zeroEnvironment), null);
  assert.equal(zeroEnvironment.wetness, 0);
});

test('installRain works on WebGPUGlazeRenderer, scales instances, honours loops and cleans up on dispose (#4363)', async () => {
  await withMockRenderer((renderer, mock) => {
    assert.equal(installRain(renderer), renderer);
    assert.equal(installRain(renderer), renderer);
    assert.equal(typeof renderer.rainSupport?.resolve, 'function');
    assert.equal(typeof renderer.rainSupport?.sampleIntensity, 'function');

    // Dry frame allocates no rain resources.
    renderer.render({ ...baseCamera, time: 0 });
    assert.equal(renderer.rain, null);

    // Zero-intensity rain pairs wetness to 0 and skips rain GPU allocations.
    renderer.render({ ...baseCamera, time: 0.5, rain: { intensity: 0, wetness: 0.8 } });
    assert.equal(renderer.rain, null);
    assert.equal(renderer.lighting.wetness, 0);

    const indexedDrawsSince = startPass => mock.created.renderPasses
      .slice(startPass)
      .flatMap(pass => pass.drawRecords)
      .filter(record => record.kind === 'drawIndexed');

    // Active rain draws streaks + splashes with expected instance counts and paired wetness.
    const passesBefore = mock.created.renderPasses.length;
    renderer.render({
      ...baseCamera,
      time: 1.2,
      rain: { intensity: 0.5, density: 1000, splashes: true, splashCount: 200, wetness: 0.8, seed: 3 },
    });
    const firstDraws = indexedDrawsSince(passesBefore);
    assert.ok(renderer.rain !== null);
    assert.ok(Math.abs(renderer.lighting.wetness - wetnessResponse(0.4)) < 1e-6);
    assert.ok(firstDraws.some(call => call.indexCount === 6 && call.instanceCount === 500));
    assert.ok(firstDraws.some(call => call.indexCount === 6 && call.instanceCount === 100));

    // Splashes disabled draws only streaks; explicit environment.wetness overrides rain.wetness.
    const passesSecond = mock.created.renderPasses.length;
    renderer.render({
      ...baseCamera,
      time: 2.0,
      environment: { wetness: 0.9 },
      rain: { intensity: 0.5, density: 1000, splashes: false, wetness: 0.2, seed: 3 },
    });
    const secondDraws = indexedDrawsSince(passesSecond);
    assert.ok(Math.abs(renderer.lighting.wetness - wetnessResponse(0.9)) < 1e-6);
    assert.ok(secondDraws.some(call => call.indexCount === 6 && call.instanceCount === 500));
    assert.equal(secondDraws.some(call => call.indexCount === 6 && call.instanceCount === 100), false);

    // Intensity curve seeks cleanly forward and backward, and frame.loop snaps rain motion.
    const animated = resolveRain({
      density: 800,
      splashes: true,
      splashCount: 100,
      intensityCurve: [
        { time: 0, value: 0.25 },
        { time: 2, value: 1.0 },
      ],
    });
    const loopMotion = loopRainMotion(animated, 2);
    const passesThird = mock.created.renderPasses.length;
    renderer.render({ ...baseCamera, time: 0, rain: animated, loop: { seconds: 2, effects: ['rain'] } });
    renderer.render({ ...baseCamera, time: 2, rain: animated, loop: { seconds: 2, effects: ['rain'] } });
    renderer.render({ ...baseCamera, time: 0, rain: animated, loop: { seconds: 2, effects: ['rain'] } });
    const curveDraws = indexedDrawsSince(passesThird).filter(call => call.indexCount === 6 && call.instanceCount > 1);
    assert.deepEqual(curveDraws.map(call => call.instanceCount), [200, 25, 800, 100, 200, 25]);
    assert.ok(Math.abs(renderer.rain.streakUniformData[23] - loopMotion.speed) < 1e-5);
    assert.ok(Math.abs(renderer.rain.splashUniformData[25] - loopMotion.splashRate) < 1e-5);
    assert.equal(renderer.rain.splashUniformData[26], loopMotion.splashCycles);
    assert.notEqual(loopMotion.splashRate, RAIN_SPLASH_RATE - 1);

    // Built-in render passes skip rain draws.
    const passesDepth = mock.created.renderPasses.length;
    renderer.render({ ...baseCamera, time: 1.0, pass: 'depth', rain: { intensity: 1, density: 400, splashCount: 80 } });
    const passRainDraws = indexedDrawsSince(passesDepth).filter(call => call.indexCount === 6 && (call.instanceCount === 400 || call.instanceCount === 80));
    assert.equal(passRainDraws.length, 0);

    const rain = renderer.rain;
    const buffers = [
      rain.indexBuffer,
      rain.streakQuadBuffer,
      rain.streakUniformBuffer,
      rain.streakInstanceBuffer,
      rain.splashQuadBuffer,
      rain.splashUniformBuffer,
      rain.splashInstanceBuffer,
    ];
    renderer.dispose();
    assert.equal(renderer.rain, null);
    assert.ok(buffers.every(buffer => buffer.destroyed === true));
  });
});

test('preview and support checks route scenes with environment.rain to WebGPU (#4363)', () => {
  const rain = { intensity: 0.7, wetness: 0.6 };
  assert.deepEqual(supportsWebGpuGlazeScene([groundPart], { environment: { rain } }), { supported: true, reasons: [], reason: null });
  assert.deepEqual(supportsWebGpuGlazeFrame({ ...baseCamera, environment: { rain } }), { supported: true, reasons: [], reason: null });
  const { webGl2OnlyPreviewFeature } = previewHarness();
  assert.equal(webGl2OnlyPreviewFeature({ environment: { rain } }, {}), null);
});
