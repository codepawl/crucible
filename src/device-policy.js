// Device policy (#4351): one backend vocabulary, one probe, one ordered fallback and one run report for the whole
// engine. Nothing in the core imports this file; features call it through `@codepawlhq/crucible/addons/device-policy`.

import { acquireWebGpuDevice, onWebGpuDeviceLost, summarizeWebGpuAdapter } from './webgpu-device.js';

export const BACKENDS = Object.freeze(['webgpu', 'webgl2', 'wasm', 'cpu']);

const KIND_ORDER = Object.freeze({
  render: Object.freeze(['webgpu', 'webgl2']),
  compute: Object.freeze(['webgpu', 'webgl2', 'wasm', 'cpu']),
});
const GPU_BACKENDS = Object.freeze(['webgpu', 'webgl2']);
const SOFTWARE_PATTERN = /swiftshader|llvmpipe|softpipe|software|lavapipe/i;
const REPORTED_LIMITS = Object.freeze([
  'maxStorageBuffersPerShaderStage',
  'maxStorageBufferBindingSize',
  'maxBufferSize',
  'maxTextureDimension2D',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
]);

let preference = null;
let probeCache = null;

function listChoices(allowed) {
  return ['auto', ...allowed].join(', ');
}

/**
 * Validates one backend value and returns `{ backend, allowed, value }`: the canonical backend, the backends `auto`
 * may use (narrowed by the `gpu` alias) and the value to store. Throws an error that says what to pass instead.
 */
export function normalizeBackendRequest(value, { feature = 'This feature', supports = BACKENDS } = {}) {
  const allowedByFeature = BACKENDS.filter(backend => supports.includes(backend));
  if (value === undefined || value === null || value === '') {
    return { backend: 'auto', allowed: allowedByFeature, value: 'auto' };
  }
  if (typeof value !== 'string') {
    throw new Error(`${feature} backend must be a string. Pass one of ${listChoices(allowedByFeature)}.`);
  }
  const text = value.trim().toLowerCase();
  if (text === 'native') {
    throw new Error(`${feature} backend "native" no longer exists. Pass auto to pick the best device, or cpu to run on the CPU.`);
  }
  if (text === 'gpu') {
    const allowed = allowedByFeature.filter(backend => GPU_BACKENDS.includes(backend));
    if (allowed.length === 0) {
      throw new Error(`${feature} backend "gpu" is unsupported because it has no GPU path. Pass one of ${listChoices(allowedByFeature)}.`);
    }
    return { backend: 'auto', allowed, value: 'gpu' };
  }
  const canonical = text === 'webgl' ? 'webgl2' : text;
  if (canonical === 'auto') {
    return { backend: 'auto', allowed: allowedByFeature, value: 'auto' };
  }
  if (!allowedByFeature.includes(canonical)) {
    throw new Error(`${feature} backend "${value}" is unsupported. Pass one of ${listChoices(allowedByFeature)}.`);
  }
  return { backend: canonical, allowed: [canonical], value: canonical };
}

/** Returns `auto`, `webgpu`, `webgl2`, `wasm` or `cpu`; aliases `gpu` (as auto) and `webgl` (as webgl2) are accepted. */
export function normalizeBackend(value, options) {
  return normalizeBackendRequest(value, options).backend;
}

// The page default starts from a `?backend=` query; a missing or unknown value means auto, so an import never throws.
function queryBackendPreference() {
  const raw = typeof location === 'undefined' ? null : new URLSearchParams(location.search ?? '').get('backend');
  if (raw === null) {
    return 'auto';
  }
  try {
    return normalizeBackendRequest(raw, { feature: 'The ?backend= query' }).value;
  } catch {
    return 'auto';
  }
}

/**
 * Sets the page-wide default used when a call passes no `backend`. It starts from the `?backend=` query, else auto;
 * `null` goes back to that start.
 */
export function setBackendPreference(value) {
  if (value === null) {
    preference = null;
    return backendPreference();
  }
  preference = normalizeBackendRequest(value, { feature: 'The backend preference' }).value;
  return preference;
}

export function backendPreference() {
  preference ??= queryBackendPreference();
  return preference;
}

function isSoftwareText(text) {
  return SOFTWARE_PATTERN.test(text ?? '');
}

function pickLimits(limits) {
  const picked = {};
  for (const name of REPORTED_LIMITS) {
    if (limits && typeof limits[name] === 'number') {
      picked[name] = limits[name];
    }
  }
  return picked;
}

async function probeWebGpu() {
  const gpu = typeof navigator === 'undefined' ? null : navigator.gpu;
  const empty = { available: false, gpu: null, software: false, limits: {}, features: [], reason: '' };
  if (!gpu) {
    return { ...empty, reason: 'navigator.gpu is missing on this page' };
  }
  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      return { ...empty, reason: 'the browser returned no WebGPU adapter' };
    }
    const summary = summarizeWebGpuAdapter(adapter);
    return {
      available: true,
      gpu: summary.gpu,
      software: summary.software,
      limits: pickLimits(adapter.limits),
      features: [...(adapter.features ?? [])].sort(),
      reason: '',
    };
  } catch (error) {
    return { ...empty, reason: `requesting a WebGPU adapter failed: ${error?.message ?? error}` };
  }
}

function createProbeCanvas() {
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(1, 1);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    return document.createElement('canvas');
  }
  return null;
}

function probeWebGl2() {
  const empty = { available: false, gpu: null, software: false };
  try {
    const context = createProbeCanvas()?.getContext?.('webgl2');
    if (!context) {
      return empty;
    }
    const debugInfo = context.getExtension?.('WEBGL_debug_renderer_info');
    const renderer = debugInfo ? String(context.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? '') : '';
    context.getExtension?.('WEBGL_lose_context')?.loseContext?.();
    return { available: true, gpu: renderer || 'webgl2', software: isSoftwareText(renderer) };
  } catch {
    return empty;
  }
}

/**
 * Reports what this page can run: `{ webgpu, webgl2, wasm }`. The answer is remembered for the current
 * `navigator.gpu` and forgotten when the shared WebGPU device is lost.
 */
export async function probeDevices() {
  clearProbeOnDeviceLoss();
  const navigatorGpu = typeof navigator === 'undefined' ? null : navigator.gpu ?? null;
  if (probeCache && probeCache.navigatorGpu === navigatorGpu) {
    return probeCache.promise;
  }
  const promise = (async () => ({
    webgpu: await probeWebGpu(),
    webgl2: probeWebGl2(),
    wasm: { available: typeof WebAssembly === 'object' },
  }))();
  probeCache = { navigatorGpu, promise };
  return promise;
}

/** Forgets the remembered probe so the next call asks the browser again. */
export function resetProbeCache() {
  probeCache = null;
}

let lostSubscription = null;
function clearProbeOnDeviceLoss() {
  lostSubscription ??= onWebGpuDeviceLost(() => resetProbeCache());
}

function blockedReason(blocked, backend) {
  if (!blocked) {
    return null;
  }
  const reason = Array.isArray(blocked) ? (blocked.includes(backend) ? 'blocked by this feature' : null) : blocked[backend];
  return reason ? String(reason) : null;
}

function unavailableReason(backend, probe) {
  if (backend === 'cpu') {
    return null;
  }
  const entry = probe?.[backend];
  if (entry?.available) {
    return null;
  }
  return entry?.reason || `${backend} is not available on this page`;
}

/**
 * Pure: decides which backends to try, in order. `blocked` is `{ backend: reason }` or a list of backends the
 * feature cannot use for this input. An explicit backend yields at most that one candidate and never falls back.
 * Returns `{ requested, kind, candidates, skipped: [{ backend, reason }] }`.
 */
export function resolveBackends({ kind = 'compute', requested, supports, probe, blocked, feature } = {}) {
  const order = KIND_ORDER[kind];
  if (!order) {
    throw new Error(`Device kind "${kind}" is unsupported. Pass render or compute.`);
  }
  const featureSupports = (supports ?? order).filter(backend => order.includes(backend));
  const request = normalizeBackendRequest(requested ?? 'auto', { feature: feature ?? `The ${kind} device`, supports: featureSupports });
  const candidates = [];
  const skipped = [];
  for (const backend of order.filter(name => request.allowed.includes(name))) {
    const reason = blockedReason(blocked, backend) ?? unavailableReason(backend, probe);
    if (reason) {
      skipped.push({ backend, reason });
    } else if (request.backend === 'auto' && backend === 'webgpu' && probe?.webgpu?.software) {
      skipped.push({ backend, reason: 'webgpu runs on a software adapter, which auto skips (pass webgpu to force it)' });
    } else {
      candidates.push(backend);
    }
  }
  return { requested: request.value, kind, candidates, skipped };
}

function buildReport({ requested, backend, probe, tried }) {
  const entry = probe?.[backend];
  return {
    requested,
    backend,
    gpu: entry?.gpu ?? null,
    software: Boolean(entry?.software),
    tried,
  };
}

function describeFailure(requested, tried) {
  const lines = tried.map(item => `${item.backend}: ${item.reason}`).join('; ');
  const advice = requested === 'auto' || requested === 'gpu'
    ? 'Pass backend "cpu" or fix the first reason.'
    : 'Pass backend "auto" to let the engine pick another device.';
  return `No device could run backend "${requested}" (${lines || 'no candidates'}). ${advice}`;
}

/**
 * Tries each candidate in order. `runners` maps a backend to an async function. Returns `{ value, device }` where
 * `device` is `{ requested, backend, gpu, software, tried }`. An explicit request does not fall back: it throws.
 */
export async function runWithBackends(candidates, runners, { requested = 'auto', probe, skipped = [] } = {}) {
  const tried = [...skipped];
  for (const backend of candidates) {
    const runner = runners?.[backend];
    if (typeof runner !== 'function') {
      tried.push({ backend, reason: 'this feature has no runner for the backend' });
      if (requested !== 'auto' && requested !== 'gpu') {
        break;
      }
      continue;
    }
    try {
      const value = await runner(backend);
      return { value, device: buildReport({ requested, backend, probe, tried }) };
    } catch (error) {
      tried.push({ backend, reason: error?.message ?? String(error) });
      if (requested !== 'auto' && requested !== 'gpu') {
        break;
      }
    }
  }
  throw new Error(describeFailure(requested, tried));
}

function openWebGl2Context() {
  const context = createProbeCanvas()?.getContext?.('webgl2');
  if (!context) {
    throw new Error('this page could not create a WebGL2 context');
  }
  return context;
}

function watchLoss(gpuDevice, listener) {
  let active = true;
  gpuDevice?.lost?.then?.((info) => {
    if (active) {
      listener({ reason: info?.reason ?? 'unknown', message: info?.message ?? '' });
    }
  });
  return () => {
    active = false;
  };
}

/**
 * Opens the device for one feature and returns `{ backend, gpuDevice, glContext, device, onLost(listener) }`.
 * Every WebGPU caller shares one `GPUDevice`. Omit `backend` to use the page preference (default auto).
 */
export async function acquireDevice({
  purpose = 'This feature',
  kind = 'compute',
  backend,
  supports,
  blocked,
  minStorageBuffers,
  maxBufferBytes,
} = {}) {
  clearProbeOnDeviceLoss();
  const probe = await probeDevices();
  const plan = resolveBackends({ kind, requested: backend ?? backendPreference(), supports, probe, blocked, feature: purpose });
  const runners = {
    webgpu: async () => {
      const session = await acquireWebGpuDevice({
        purpose,
        fallbackHint: 'Pass backend "auto" to pick another device.',
        ...(minStorageBuffers === undefined ? {} : { minStorageBuffers }),
        ...(maxBufferBytes === undefined ? {} : { maxBufferBytes }),
      });
      return { gpuDevice: session.device, glContext: null };
    },
    webgl2: async () => ({ gpuDevice: null, glContext: openWebGl2Context() }),
    wasm: async () => ({ gpuDevice: null, glContext: null }),
    cpu: async () => ({ gpuDevice: null, glContext: null }),
  };
  const { value, device } = await runWithBackends(plan.candidates, runners, {
    requested: plan.requested,
    probe,
    skipped: plan.skipped,
  });
  return {
    backend: device.backend,
    gpuDevice: value.gpuDevice,
    glContext: value.glContext,
    device,
    onLost: listener => watchLoss(value.gpuDevice, listener),
  };
}
