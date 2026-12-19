// The WebGPU canvas backend: the shared GPUDevice and the configured canvas context the Glaze renderer draws into, and the device
// policy choice between it and WebGL2. src/glaze-backend-webgpu.js re-exports all three.
import { WebGL2GlazeBackend } from './glaze-backend-webgl2.js';
import { probeDevices, resolveBackends, runWithBackends } from './device-policy.js';
import { acquireWebGpuDevice } from './webgpu-device.js';

/** WebGPU backend handle holding the shared GPUDevice and configured canvas context (#901). */
export class WebGPUGlazeBackend {
  constructor({ adapter, device, gpu, context, format, canvas }) {
    this.name = 'webgpu';
    this.adapter = adapter;
    this.device = device;
    this.gpu = gpu;
    this.context = context;
    this.format = format;
    this.canvas = canvas;
    this.disposed = false;
  }

  /** Acquires the shared GPUDevice via `webgpu-device.js` and configures `canvas.getContext('webgpu')`. */
  static async create(canvas, { transparent = false, purpose = 'Glaze WebGPU backend', ...deviceOptions } = {}) {
    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new TypeError('WebGPUGlazeBackend.create: pass a canvas with getContext("webgpu").');
    }
    const session = await acquireWebGpuDevice({
      purpose,
      fallbackHint: 'Use backend "webgl2" instead.',
      ...deviceOptions,
    });
    const context = canvas.getContext('webgpu');
    if (!context) {
      throw new Error(`${purpose} could not open a WebGPU canvas context. Use backend "webgl2" instead.`);
    }
    const format = navigator.gpu?.getPreferredCanvasFormat?.() ?? 'bgra8unorm';
    context.configure({
      device: session.device,
      format,
      alphaMode: transparent ? 'premultiplied' : 'opaque',
    });
    return new WebGPUGlazeBackend({ ...session, context, format, canvas });
  }

  resize(width, height, { transparent = false } = {}) {
    if (width !== undefined) this.canvas.width = width;
    if (height !== undefined) this.canvas.height = height;
    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: transparent ? 'premultiplied' : 'opaque',
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    // Shared GPUDevice stays open for other Crucible callers (for example another renderer in the same page); unconfigure only our canvas.
    this.context.unconfigure?.();
  }
}

export async function createWebGpuGlazeBackend(canvas, options = {}) {
  return WebGPUGlazeBackend.create(canvas, options);
}

/**
 * Selects the requested Glaze graphics backend (`'auto'`, `'webgpu'`, or `'webgl2'`) through the device policy. Pass
 * `support` (the result of `supportsWebGpuGlazeScene`) to keep a scene that WebGPU cannot draw on WebGL2. The returned
 * backend carries `deviceReport`: `{ requested, backend, gpu, software, tried: [{ backend, reason }] }`.
 */
export async function createPreferredGlazeBackend(canvas, { backend = 'auto', transparent = false, support = null, ...rest } = {}) {
  const probe = { webgpu: (await probeDevices()).webgpu, webgl2: { available: true } };
  const blocked = support && support.supported === false
    ? { webgpu: (support.reasons ?? [support.reason]).join('; ') }
    : undefined;
  const plan = resolveBackends({ kind: 'render', requested: backend, probe, blocked, feature: 'Glaze' });
  const { value, device } = await runWithBackends(plan.candidates, {
    webgpu: () => WebGPUGlazeBackend.create(canvas, { transparent, ...rest }),
    webgl2: () => WebGL2GlazeBackend.create(canvas, { transparent }),
  }, { requested: plan.requested, probe, skipped: plan.skipped });
  value.deviceReport = device;
  return value;
}
