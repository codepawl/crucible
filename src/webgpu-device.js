// Shared WebGPU adapter and device lifecycle (#901): one GPUDevice shared by every WebGPU user and
// Glaze's WebGPU backend so compute and rendering share GPU buffers without copies.

export const WEBGPU_MIN_STORAGE_BUFFERS = 10;
export const WEBGPU_MAX_BUFFER_BYTES = 1 << 30;
// The engine-wide ceiling: every WebGPU user opens the one shared device with these limits (clamped to the adapter),
// so a bake that opens first and a renderer that opens later never force a second device.
export const ENGINE_WEBGPU_STORAGE_BUFFERS = WEBGPU_MIN_STORAGE_BUFFERS;
export const ENGINE_WEBGPU_MAX_BUFFER_BYTES = WEBGPU_MAX_BUFFER_BYTES;
export const OPTIONAL_WEBGPU_FEATURES = Object.freeze([
  'rg11b10ufloat-renderable',
  'timestamp-query',
  'texture-compression-bc',
  'texture-compression-etc2',
  'texture-compression-astc',
]);

let cachedNavigatorGpu = null;
let pendingSession = null;
let resolvedSession = null;
const deviceLostListeners = new Set();
const SOFTWARE_ADAPTER_PATTERN = /swiftshader|llvmpipe|softpipe|software|lavapipe/i;

/** Calls `listener({ reason, message, gpu })` whenever a shared device is lost. Returns an unsubscribe function. */
export function onWebGpuDeviceLost(listener) {
  deviceLostListeners.add(listener);
  return () => deviceLostListeners.delete(listener);
}

/** Plain summary of an adapter: `{ gpu, vendor, architecture, description, software }`. */
export function summarizeWebGpuAdapter(adapter) {
  const info = adapter?.info ?? {};
  const text = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ');
  return {
    gpu: formatAdapterName(adapter ?? {}),
    vendor: info.vendor ?? '',
    architecture: info.architecture ?? '',
    description: info.description ?? '',
    software: Boolean(adapter?.isFallbackAdapter || info.isFallbackAdapter || SOFTWARE_ADAPTER_PATTERN.test(text)),
  };
}

/** True when this page exposes navigator.gpu. Adapter availability stays async via acquireWebGpuDevice(). */
export function isWebGpuAvailable() {
  return typeof navigator !== 'undefined' && Boolean(navigator.gpu);
}

/** Returns the active `{ adapter, device, gpu }` when already acquired on the current navigator.gpu, else null. */
export function sharedWebGpuDevice() {
  if (!resolvedSession || typeof navigator === 'undefined' || cachedNavigatorGpu !== navigator.gpu) {
    return null;
  }
  return resolvedSession;
}

/** Clears the cached WebGPU device so the next caller acquires a fresh adapter and device. */
export function resetSharedWebGpuDevice() {
  cachedNavigatorGpu = null;
  pendingSession = null;
  resolvedSession = null;
}

function formatAdapterName(adapter) {
  const info = adapter.info ?? {};
  const label = `${info.vendor ?? 'webgpu'} ${info.architecture ?? ''}`.trim();
  return label || 'webgpu';
}

function limitsFit(session, minStorageBuffers, maxBufferBytes) {
  const limits = session.device?.limits;
  if (!limits) {
    return true;
  }
  const adapterLimits = session.adapter?.limits ?? {};
  // The storage buffer count is a minimum: a device below it must be reopened, which throws the adapter error.
  const wantedStorage = minStorageBuffers;
  const wantedBinding = Math.min(maxBufferBytes, adapterLimits.maxStorageBufferBindingSize ?? maxBufferBytes);
  const wantedBuffer = Math.min(maxBufferBytes, adapterLimits.maxBufferSize ?? maxBufferBytes);
  return (limits.maxStorageBuffersPerShaderStage ?? adapterLimits.maxStorageBuffersPerShaderStage ?? wantedStorage) >= wantedStorage
    && (limits.maxStorageBufferBindingSize ?? wantedBinding) >= wantedBinding
    && (limits.maxBufferSize ?? wantedBuffer) >= wantedBuffer;
}

const NOT_LOST = Symbol('not lost');

// requestDevice can hand back a device that is already lost; both promises below are settled then, and race takes the first.
async function throwIfAlreadyLost(device, purpose, fallbackHint) {
  if (!device?.lost) {
    return;
  }
  const lost = await Promise.race([device.lost, Promise.resolve(NOT_LOST)]);
  if (lost !== NOT_LOST) {
    throw new Error(`${purpose} got a WebGPU device that was already lost (${lost?.message || lost?.reason || 'unknown'}). ${fallbackHint}`);
  }
}

// One listener that throws must not keep the loss from the others.
function notifyLossListener(listener, loss) {
  try {
    listener(loss);
  } catch (error) {
    console.error('A WebGPU device loss listener failed', error);
  }
}

async function openSharedDevice({ purpose, fallbackHint, minStorageBuffers, maxBufferBytes, powerPreference, navigatorGpu }) {
  const adapter = await navigatorGpu.requestAdapter({ powerPreference });
  if (!adapter) {
    throw new Error(`${purpose} found no WebGPU adapter. ${fallbackHint}`);
  }
  const availableStorageBuffers = adapter.limits.maxStorageBuffersPerShaderStage;
  if (availableStorageBuffers < minStorageBuffers) {
    throw new Error(
      `${purpose} needs ${minStorageBuffers} storage buffers per shader stage and this adapter allows ${availableStorageBuffers}. ${fallbackHint}`,
    );
  }
  const openStorageBuffers = Math.min(availableStorageBuffers, Math.max(minStorageBuffers, ENGINE_WEBGPU_STORAGE_BUFFERS));
  const openBufferBytes = Math.max(maxBufferBytes, ENGINE_WEBGPU_MAX_BUFFER_BYTES);
  const requiredFeatures = OPTIONAL_WEBGPU_FEATURES.filter(feature => adapter.features?.has?.(feature));
  const device = await adapter.requestDevice({
    ...(requiredFeatures.length ? { requiredFeatures } : {}),
    requiredLimits: {
      maxStorageBuffersPerShaderStage: openStorageBuffers,
      maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, openBufferBytes),
      maxBufferSize: Math.min(adapter.limits.maxBufferSize, openBufferBytes),
    },
  });
  await throwIfAlreadyLost(device, purpose, fallbackHint);
  const summary = summarizeWebGpuAdapter(adapter);
  const session = { adapter, device, gpu: summary.gpu, summary };
  resolvedSession = session;
  device.lost?.then?.((info) => {
    if (resolvedSession === session) {
      resetSharedWebGpuDevice();
    }
    for (const listener of [...deviceLostListeners]) {
      notifyLossListener(listener, { reason: info?.reason ?? 'unknown', message: info?.message ?? '', gpu: session.gpu });
    }
  });
  return session;
}

/**
 * Returns the shared WebGPU `{ adapter, device, gpu }`, opening it once on the first call and coalescing concurrent
 * callers. Invalidates itself automatically when `device.lost` resolves or when `navigator.gpu` changes.
 */
export async function acquireWebGpuDevice({
  purpose = 'WebGPU',
  fallbackHint = 'Use WebGL2 instead.',
  minStorageBuffers = WEBGPU_MIN_STORAGE_BUFFERS,
  maxBufferBytes = WEBGPU_MAX_BUFFER_BYTES,
  powerPreference = 'high-performance',
} = {}) {
  if (!isWebGpuAvailable()) {
    throw new Error(`${purpose} needs navigator.gpu, which this page does not have. ${fallbackHint}`);
  }
  const currentNavigatorGpu = navigator.gpu;
  if (cachedNavigatorGpu !== currentNavigatorGpu) {
    resetSharedWebGpuDevice();
  }
  if (resolvedSession && !limitsFit(resolvedSession, minStorageBuffers, maxBufferBytes)) {
    resetSharedWebGpuDevice();
  }
  if (!pendingSession) {
    cachedNavigatorGpu = currentNavigatorGpu;
    pendingSession = openSharedDevice({
      purpose,
      fallbackHint,
      minStorageBuffers,
      maxBufferBytes,
      powerPreference,
      navigatorGpu: currentNavigatorGpu,
    }).catch((error) => {
      if (cachedNavigatorGpu === currentNavigatorGpu) {
        resetSharedWebGpuDevice();
      }
      throw error;
    });
  }
  return pendingSession;
}
