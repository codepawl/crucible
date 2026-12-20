// The renderer of a <crucible-scene>, opened through the device policy (#4350): WebGPU when the page has it and the support check
// passes the packed scene, WebGL2 otherwise, with the reason kept in `device.tried`. crucible-scene.js loads this file after the
// poster is on screen, and it loads each renderer only when it runs, so a page on WebGL2 never downloads the WebGPU code and a
// page on WebGPU never downloads the WebGL2 renderer unless it falls back.
import { planRenderSize } from './budget.js';

// The packed scene always draws HDR, and the support check judges its post effects by that.
const FRAME_SUPPORT_OPTIONS = Object.freeze({ hdr: true });
const DEFAULT_PIXEL_RATIO = 1.5;
const DEFAULT_MAXIMUM_TEXTURE_SIZE = 8192;

const defaultModules = Object.freeze({
  loadPolicy: () => import('./device-policy.js'),
  loadSupport: () => import('./glaze-webgpu-support.js'),
  loadWebGpuRenderer: () => import('./glaze-webgpu-renderer.js'),
  loadWebGl2Renderer: () => import('./renderer.js'),
});

// The WebGPU renderer reads depth through no target, so the depth readback the WebGL2 renderer keeps for volume fog is not asked of it.
// A scene with volume fog fails the frame check and draws on WebGL2 with the option intact.
function webGpuOptions(options) {
  const { depth, ...rest } = options;
  return rest;
}

// The WebGPU renderer takes an explicit size. This keeps the size the WebGL2 renderer gives the same element: the element's own size
// times the pixel ratio, cut down to the texture limit and the memory plan.
function wrapWebGpuRenderer(renderer, canvas, pixelRatio) {
  return {
    resize() {
      const plan = planRenderSize({
        width: Math.max(1, canvas.clientWidth),
        height: Math.max(1, canvas.clientHeight),
        pixelRatio,
        samples: renderer.samples,
        geometryBytes: renderer.stats?.geometryBytes ?? 0,
        textureBytes: renderer.stats?.textureBytes ?? 0,
        hdr: renderer.hdr,
        bloom: true,
        depth: false,
        maximumSize: renderer.device?.limits?.maxTextureDimension2D ?? DEFAULT_MAXIMUM_TEXTURE_SIZE,
      });
      if (plan.width !== canvas.width || plan.height !== canvas.height) renderer.resize(plan.width, plan.height);
    },
    render: frame => renderer.render(frame),
    dispose: () => renderer.dispose(),
    device: renderer.device,
  };
}

function watchDeviceLoss(gpuDevice) {
  return listener => {
    let active = true;
    gpuDevice?.lost?.then?.(info => {
      if (active) listener({ reason: info?.reason ?? 'unknown', message: info?.message ?? '' });
    });
    return () => {
      active = false;
    };
  };
}

/**
 * Opens the renderer for a decoded pack. `createCanvas()` returns a fresh canvas in the page (a canvas keeps the context type it was
 * first asked for, so each attempt gets its own); `discardCanvas(canvas)` removes one that did not win. Returns
 * `{ renderer, canvas, device, onLost(listener) }`: `renderer` has `resize()`, `render(frame)` and `dispose()`; `device` is
 * `{ requested, backend, gpu, software, tried }` from the device policy; `onLost` hears a lost WebGPU device and returns a stop function.
 *
 * `backend` is `auto`, `webgpu` or `webgl2`; leave it out for the page preference. `avoid: 'webgpu'` draws on WebGL2 and says why in `device.tried`.
 * An explicit `webgpu` that cannot run throws and does not fall back.
 */
export async function openPackRenderer({ parts, rendererOptions, frame, backend, avoid = null, createCanvas, discardCanvas, pixelRatio = DEFAULT_PIXEL_RATIO, modules = defaultModules }) {
  const [policy, support] = await Promise.all([modules.loadPolicy(), modules.loadSupport()]);
  const requested = backend ?? policy.backendPreference();
  const probe = await policy.probeDevices();
  const blockedReason = avoid
    ?? support.supportsWebGpuGlazeScene(parts, webGpuOptions(rendererOptions)).reason
    ?? support.supportsWebGpuGlazeFrame(frame, FRAME_SUPPORT_OPTIONS).reason;
  const plan = policy.resolveBackends({
    kind: 'render',
    requested,
    probe,
    blocked: blockedReason ? { webgpu: blockedReason } : undefined,
    feature: '<crucible-scene>',
  });
  const attempt = async open => {
    const canvas = createCanvas();
    try {
      return { canvas, ...await open(canvas) };
    } catch (error) {
      discardCanvas(canvas);
      throw error;
    }
  };
  const runners = {
    webgpu: () => attempt(async canvas => {
      const { createGlazeRenderer } = await modules.loadWebGpuRenderer();
      const renderer = await createGlazeRenderer(canvas, parts, { ...webGpuOptions(rendererOptions), backend: 'webgpu' });
      return { renderer: wrapWebGpuRenderer(renderer, canvas, pixelRatio), onLost: watchDeviceLoss(renderer.device) };
    }),
    webgl2: () => attempt(async canvas => {
      const { CrucibleRenderer } = await modules.loadWebGl2Renderer();
      return { renderer: new CrucibleRenderer(canvas, parts, { pixelRatio, ...rendererOptions }), onLost: () => () => {} };
    }),
  };
  const { value, device } = await policy.runWithBackends(plan.candidates, runners, { requested: plan.requested, probe, skipped: plan.skipped });
  return { renderer: value.renderer, canvas: value.canvas, onLost: value.onLost, device };
}

function disposeQuietly(renderer) {
  try {
    renderer?.dispose();
  } catch {
    // A renderer on a lost device may fail to free what the device already dropped.
  }
}

/**
 * Opens the renderer and keeps it alive: the handle draws with `draw(frame)` (false while it rebuilds) and rebuilds itself from the
 * decoded scene when the WebGPU device is lost or a WebGPU frame fails to draw. The first loss may open a fresh WebGPU device. A second
 * one, or a frame that failed, stays on WebGL2 for the life of the handle. The old canvas stays up until the new renderer is ready.
 * `onRebuilt({ device, reason })` runs after each rebuild and `onFailed(error)` when no device could rebuild it (an explicit
 * `backend: 'webgpu'` never moves to WebGL2, so a loss that a fresh device cannot answer ends there).
 * Takes the options of `openPackRenderer` plus those two hooks.
 */
export async function createPackRenderer({ onRebuilt = () => {}, onFailed = () => {}, ...config }) {
  let current = await openPackRenderer(config);
  let failures = 0;
  let recovering = false;
  let disposed = false;
  let failed = false;
  let stopWatching = () => {};

  const watch = () => {
    stopWatching = current.onLost(info => recover(`the WebGPU device was lost (${info.reason})`, failures === 0));
  };

  async function recover(reason, retryWebGpu) {
    if (disposed || recovering) return;
    recovering = true;
    failures += 1;
    stopWatching();
    disposeQuietly(current.renderer);
    const previous = current;
    try {
      const next = await openPackRenderer({ ...config, avoid: retryWebGpu ? null : reason });
      if (disposed) {
        disposeQuietly(next.renderer);
        config.discardCanvas(next.canvas);
        return;
      }
      current = next;
      config.discardCanvas(previous.canvas);
      watch();
      recovering = false;
      onRebuilt({ device: current.device, reason });
    } catch (error) {
      recovering = false;
      failed = true;
      if (!disposed) onFailed(error);
    }
  }

  watch();
  return {
    get canvas() {
      return current.canvas;
    },
    get device() {
      return current.device;
    },
    draw(frame) {
      if (recovering || disposed || failed) return false;
      try {
        current.renderer.resize();
        current.renderer.render(frame);
        return true;
      } catch (error) {
        if (current.device.backend !== 'webgpu') throw error;
        recover(`drawing on WebGPU failed: ${error.message}`, false);
        return false;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopWatching();
      disposeQuietly(current.renderer);
      config.discardCanvas(current.canvas);
    },
  };
}
