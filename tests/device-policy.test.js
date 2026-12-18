import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BACKENDS,
  acquireDevice,
  backendPreference,
  normalizeBackend,
  probeDevices,
  resetProbeCache,
  resolveBackends,
  runWithBackends,
  setBackendPreference,
} from '../src/device-policy.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';

const GIB = 1 << 30;

function restoreNavigator(descriptor) {
  resetSharedWebGpuDevice();
  resetProbeCache();
  setBackendPreference('auto');
  if (descriptor) {
    Object.defineProperty(globalThis, 'navigator', descriptor);
  } else {
    delete globalThis.navigator;
  }
}

function installGpu(testContext, gpu) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  testContext.after(() => restoreNavigator(previous));
  resetSharedWebGpuDevice();
  resetProbeCache();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: gpu ? { gpu } : {} });
}

function makeFakeGpu({ info = { vendor: 'nvidia', architecture: 'ampere' }, isFallbackAdapter = false, storageBuffers = 10 } = {}) {
  const counts = { adapterCalls: 0, deviceCalls: 0, requestedLimits: [] };
  const losers = [];
  const limits = { maxStorageBuffersPerShaderStage: storageBuffers, maxStorageBufferBindingSize: GIB, maxBufferSize: GIB };
  const gpu = {
    async requestAdapter() {
      counts.adapterCalls += 1;
      return {
        info,
        isFallbackAdapter,
        features: new Set(['timestamp-query']),
        limits,
        async requestDevice(descriptor) {
          counts.deviceCalls += 1;
          counts.requestedLimits.push(descriptor.requiredLimits);
          let lose;
          const lost = new Promise((resolve) => {
            lose = resolve;
          });
          losers.push(() => lose({ reason: 'unknown', message: 'gone' }));
          return { limits: { ...descriptor.requiredLimits }, lost };
        },
      };
    },
  };
  return { gpu, counts, losers };
}

const WEBGPU_OK = { webgpu: { available: true, gpu: 'nvidia ampere', software: false }, webgl2: { available: true, gpu: 'angle', software: false }, wasm: { available: true } };

test('normalizeBackend accepts the vocabulary and the gpu and webgl aliases', () => {
  assert.deepEqual([...BACKENDS], ['webgpu', 'webgl2', 'wasm', 'cpu']);
  assert.equal(normalizeBackend(undefined), 'auto');
  assert.equal(normalizeBackend(' WebGPU '), 'webgpu');
  assert.equal(normalizeBackend('webgl'), 'webgl2');
  assert.equal(normalizeBackend('gpu'), 'auto');
  assert.equal(normalizeBackend('cpu'), 'cpu');
});

test('normalizeBackend errors say what to pass instead', () => {
  assert.throws(() => normalizeBackend('vulkan', { feature: 'The bake' }), /The bake backend "vulkan" is unsupported\. Pass one of auto, webgpu, webgl2, wasm, cpu\./);
  assert.throws(() => normalizeBackend('wasm', { feature: 'The bake', supports: ['webgpu', 'cpu'] }), /Pass one of auto, webgpu, cpu\./);
  assert.throws(() => normalizeBackend('native'), /pass auto|Pass auto/i);
  assert.throws(() => normalizeBackend('native'), /cpu/);
  assert.throws(() => normalizeBackend(3), /must be a string/);
  assert.throws(() => normalizeBackend('gpu', { supports: ['cpu'] }), /no GPU path/);
});

test('resolveBackends orders render and compute and keeps cpu out of render', () => {
  const render = resolveBackends({ kind: 'render', requested: 'auto', probe: WEBGPU_OK });
  assert.deepEqual(render.candidates, ['webgpu', 'webgl2']);
  const compute = resolveBackends({ kind: 'compute', requested: 'auto', probe: WEBGPU_OK });
  assert.deepEqual(compute.candidates, ['webgpu', 'webgl2', 'wasm', 'cpu']);
  const featureOnly = resolveBackends({ kind: 'compute', requested: 'auto', supports: ['webgpu', 'cpu'], probe: WEBGPU_OK });
  assert.deepEqual(featureOnly.candidates, ['webgpu', 'cpu']);
  assert.throws(() => resolveBackends({ kind: 'render', requested: 'cpu', probe: WEBGPU_OK }), /Pass one of auto, webgpu, webgl2\./);
  assert.throws(() => resolveBackends({ kind: 'sound' }), /Pass render or compute/);
});

test('the gpu alias limits auto to the two GPU backends', () => {
  const plan = resolveBackends({ kind: 'compute', requested: 'gpu', probe: WEBGPU_OK });
  assert.deepEqual(plan.candidates, ['webgpu', 'webgl2']);
});

test('auto skips a software WebGPU adapter but an explicit request keeps it', () => {
  const probe = { ...WEBGPU_OK, webgpu: { available: true, gpu: 'google swiftshader', software: true } };
  const auto = resolveBackends({ kind: 'render', requested: 'auto', probe });
  assert.deepEqual(auto.candidates, ['webgl2']);
  assert.match(auto.skipped[0].reason, /software adapter/);
  assert.deepEqual(resolveBackends({ kind: 'render', requested: 'webgpu', probe }).candidates, ['webgpu']);
});

test('an explicit backend never falls back and blocked reasons are reported', async () => {
  const probe = { ...WEBGPU_OK, webgpu: { available: false, reason: 'navigator.gpu is missing on this page' } };
  const plan = resolveBackends({ kind: 'render', requested: 'webgpu', probe });
  assert.deepEqual(plan.candidates, []);
  await assert.rejects(
    runWithBackends(plan.candidates, {}, { requested: plan.requested, probe, skipped: plan.skipped }),
    /backend "webgpu".*navigator\.gpu is missing.*Pass backend "auto"/,
  );
  const blocked = resolveBackends({ kind: 'compute', requested: 'auto', probe: WEBGPU_OK, blocked: { webgpu: 'mesh has 5 million triangles' } });
  assert.deepEqual(blocked.candidates, ['webgl2', 'wasm', 'cpu']);
  assert.deepEqual(blocked.skipped, [{ backend: 'webgpu', reason: 'mesh has 5 million triangles' }]);
});

test('runWithBackends falls through on failure in auto and reports what was tried', async () => {
  const probe = WEBGPU_OK;
  const { value, device } = await runWithBackends(['webgpu', 'webgl2'], {
    webgpu: async () => {
      throw new Error('pipeline failed');
    },
    webgl2: async backend => `ran on ${backend}`,
  }, { requested: 'auto', probe });
  assert.equal(value, 'ran on webgl2');
  assert.deepEqual(device, {
    requested: 'auto',
    backend: 'webgl2',
    gpu: 'angle',
    software: false,
    tried: [{ backend: 'webgpu', reason: 'pipeline failed' }],
  });
  await assert.rejects(
    runWithBackends(['webgpu'], { webgpu: async () => { throw new Error('boom'); }, webgl2: async () => 1 }, { requested: 'webgpu', probe }),
    /webgpu: boom/,
  );
});

test('backend preference is validated and used when a call passes none', async (testContext) => {
  const fake = makeFakeGpu();
  installGpu(testContext, fake.gpu);
  assert.equal(backendPreference(), 'auto');
  assert.throws(() => setBackendPreference('nope'), /The backend preference backend "nope" is unsupported/);
  assert.equal(setBackendPreference('webgl'), 'webgl2');
  assert.equal(setBackendPreference('gpu'), 'gpu');
  setBackendPreference('cpu');
  const handle = await acquireDevice({ purpose: 'Test bake', kind: 'compute' });
  assert.equal(handle.backend, 'cpu');
  assert.equal(handle.device.requested, 'cpu');
  assert.equal(fake.counts.deviceCalls, 0);
});

test('probeDevices is remembered per navigator.gpu', async (testContext) => {
  const fake = makeFakeGpu();
  installGpu(testContext, fake.gpu);
  const first = await probeDevices();
  const second = await probeDevices();
  assert.equal(first, second);
  assert.equal(fake.counts.adapterCalls, 1);
  assert.equal(first.webgpu.available, true);
  assert.equal(first.webgpu.gpu, 'nvidia ampere');
  assert.equal(first.webgpu.software, false);
  assert.equal(first.webgpu.limits.maxStorageBuffersPerShaderStage, 10);
  assert.deepEqual(first.webgpu.features, ['timestamp-query']);
  assert.equal(first.wasm.available, true);
  assert.equal(first.webgl2.available, false);
  const other = makeFakeGpu();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: other.gpu } });
  await probeDevices();
  assert.equal(other.counts.adapterCalls, 1);
});

test('probeDevices explains a missing navigator.gpu and flags software adapters', async (testContext) => {
  installGpu(testContext, null);
  const missing = await probeDevices();
  assert.equal(missing.webgpu.available, false);
  assert.match(missing.webgpu.reason, /navigator\.gpu is missing/);
  const soft = makeFakeGpu({ info: { vendor: 'google', architecture: 'swiftshader' } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: soft.gpu } });
  resetProbeCache();
  assert.equal((await probeDevices()).webgpu.software, true);
  const fallback = makeFakeGpu({ isFallbackAdapter: true });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: fallback.gpu } });
  assert.equal((await probeDevices()).webgpu.software, true);
});

test('acquireDevice opens webgpu in auto, reports it and clears the probe memo and calls listeners on loss', async (testContext) => {
  const fake = makeFakeGpu();
  installGpu(testContext, fake.gpu);
  const handle = await acquireDevice({ purpose: 'Test renderer', kind: 'render' });
  assert.equal(handle.backend, 'webgpu');
  assert.ok(handle.gpuDevice);
  assert.equal(handle.glContext, null);
  assert.equal(handle.device.gpu, 'nvidia ampere');
  assert.equal(handle.device.requested, 'auto');
  assert.equal(handle.device.software, false);
  const losses = [];
  handle.onLost(info => losses.push(info));
  const stopped = [];
  handle.onLost(info => stopped.push(info))();
  assert.equal(fake.counts.adapterCalls, 2);
  fake.losers[0]();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(losses, [{ reason: 'unknown', message: 'gone' }]);
  assert.deepEqual(stopped, []);
  await probeDevices();
  assert.equal(fake.counts.adapterCalls, 3);
});

test('auto on a software WebGPU adapter without WebGL2 says what to pass', async (testContext) => {
  const soft = makeFakeGpu({ info: { vendor: 'google', architecture: 'swiftshader' } });
  installGpu(testContext, soft.gpu);
  await assert.rejects(acquireDevice({ purpose: 'Test renderer', kind: 'render' }), /software adapter.*webgl2/s);
  assert.equal(soft.counts.deviceCalls, 0);
});

test('an explicit webgpu request fails loudly when the page has no navigator.gpu', async (testContext) => {
  installGpu(testContext, null);
  await assert.rejects(
    acquireDevice({ purpose: 'Test renderer', kind: 'render', backend: 'webgpu' }),
    /backend "webgpu".*navigator\.gpu is missing/,
  );
});

test('a bake opened first and a renderer opened later share one device', async (testContext) => {
  const fake = makeFakeGpu();
  installGpu(testContext, fake.gpu);
  const bake = await acquireDevice({
    purpose: 'Test bake',
    kind: 'compute',
    backend: 'webgpu',
    minStorageBuffers: 6,
    maxBufferBytes: 1 << 28,
  });
  const renderer = await acquireDevice({ purpose: 'Test renderer', kind: 'render', backend: 'webgpu' });
  assert.equal(bake.gpuDevice, renderer.gpuDevice);
  assert.equal(fake.counts.deviceCalls, 1);
  assert.equal(fake.counts.requestedLimits[0].maxStorageBuffersPerShaderStage, 10);
  assert.equal(fake.counts.requestedLimits[0].maxBufferSize, GIB);
});

test('the shared device is opened with the engine ceiling clamped to a smaller adapter', async (testContext) => {
  const fake = makeFakeGpu({ storageBuffers: 8 });
  installGpu(testContext, fake.gpu);
  const bake = await acquireDevice({ purpose: 'Test bake', kind: 'compute', backend: 'webgpu', minStorageBuffers: 6 });
  assert.equal(bake.backend, 'webgpu');
  assert.equal(fake.counts.requestedLimits[0].maxStorageBuffersPerShaderStage, 8);
});
