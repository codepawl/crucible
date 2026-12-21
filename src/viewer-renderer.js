// Shared device-policy loader and recovery handle for Crucible page viewers (#4350).
// Picks WebGPU first under `auto` when the page and scene support it, falls back to WebGL2 otherwise,
// and loads each backend only when needed so WebGL2-only pages never download WebGPU code.
import { planRenderSize } from './budget.js';

const DEFAULT_PIXEL_RATIO = 1.5;
const DEFAULT_MAXIMUM_TEXTURE_SIZE = 8192;
const DEFAULT_STUDIO_FOV_DEGREES = 180 / 5.5;
const DEFAULT_WORLD_FOV_DEGREES = 45;

// Tracks which context type was requested on a DOM canvas so switching backends replaces it cleanly.
const canvasContextKinds = new WeakMap();

const defaultModules = Object.freeze({
  loadPolicy: () => import('./device-policy.js'),
  loadSupport: () => import('./glaze-webgpu-support.js'),
  loadWebGpuRenderer: () => import('./glaze-webgpu-renderer.js'),
  loadWebGl2Renderer: () => import('./renderer.js'),
});

function countPartTriangles(parts) {
  let total = 0;
  for (const part of parts) {
    total += (part?.geometry?.indices?.length ?? 0) / 3;
  }
  return total;
}

function installWebGl2Passes(renderer, passes) {
  if (!Array.isArray(passes) || passes.length === 0) return renderer;
  for (const pass of passes) {
    if (typeof pass === 'function') pass(renderer);
    else if (typeof pass?.install === 'function') pass.install(renderer);
    else throw new TypeError('Each entry in options.passes must be a function or an object with an install(renderer) method.');
  }
  return renderer;
}

function disposeQuietly(renderer) {
  try {
    renderer?.dispose();
  } catch {
    // A renderer on a lost device may fail to free resources the device already dropped.
  }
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
 * Replaces a DOM canvas with a fresh clone carrying the same attributes so a new graphics context type
 * (WebGPU or WebGL2) can open in the same slot.
 */
export function replaceDomCanvas(canvas) {
  if (!canvas || typeof canvas.cloneNode !== 'function') return canvas;
  const fresh = canvas.cloneNode(false);
  if (typeof canvas.replaceWith === 'function') canvas.replaceWith(fresh);
  return fresh;
}

function computeWebGpuPlan(raw, canvas, pixelRatio, options) {
  return planRenderSize({
    width: Math.max(1, canvas.clientWidth || canvas.width || 300),
    height: Math.max(1, canvas.clientHeight || canvas.height || 150),
    pixelRatio,
    samples: raw.samples ?? raw.baseSamples ?? 4,
    memoryBudgetMiB: options.memoryBudgetMiB,
    geometryBytes: raw.stats?.geometryBytes ?? 0,
    textureBytes: raw.stats?.textureBytes ?? 0,
    hdr: Boolean(raw.hdr),
    bloom: !raw.benchmark,
    depth: Boolean(options.depth),
    maximumSize: raw.device?.limits?.maxTextureDimension2D ?? DEFAULT_MAXIMUM_TEXTURE_SIZE,
  });
}

function normalizeWebGpuFrame(raw, frame) {
  if (!frame || frame.projection !== undefined || frame.fov !== undefined || frame.focalLength !== undefined) {
    return frame;
  }
  return { ...frame, fov: raw.world ? DEFAULT_WORLD_FOV_DEGREES : DEFAULT_STUDIO_FOV_DEGREES };
}

/**
 * Wraps `WebGPUGlazeRenderer` with the zero-arg `resize()`, `memoryPlan`, `triangles`, `partCount`,
 * `cpuMilliseconds`, `programsReady()` and `prepareFrame()` surface that page viewers read on `CrucibleRenderer`.
 */
export function wrapWebGpuViewerRenderer(raw, canvas, parts, options = {}, deviceReport = null) {
  let currentPixelRatio = options.pixelRatio ?? raw.pixelRatio ?? DEFAULT_PIXEL_RATIO;
  let currentMemoryBudgetMiB = options.memoryBudgetMiB;
  let cpuMilliseconds = 0;
  const planOptions = () => ({ ...options, memoryBudgetMiB: currentMemoryBudgetMiB });
  let memoryPlan = computeWebGpuPlan(raw, canvas, currentPixelRatio, planOptions());
  const triangles = countPartTriangles(parts);
  const partCount = parts.length;

  function resize(width, height) {
    if (width !== undefined && height !== undefined) {
      raw.resize(width, height);
      memoryPlan = { ...computeWebGpuPlan(raw, canvas, currentPixelRatio, planOptions()), width, height };
      return memoryPlan;
    }
    memoryPlan = computeWebGpuPlan(raw, canvas, currentPixelRatio, planOptions());
    if (memoryPlan.width !== canvas.width || memoryPlan.height !== canvas.height) {
      raw.resize(memoryPlan.width, memoryPlan.height);
    }
    return memoryPlan;
  }

  function render(frame, postTarget = null) {
    const start = performance.now();
    const result = raw.render(normalizeWebGpuFrame(raw, frame), postTarget);
    cpuMilliseconds = performance.now() - start;
    return result;
  }

  resize();

  const wrapper = {
    raw,
    deviceReport,
    resize,
    render,
    updateParts: (nextParts, updateOptions) => raw.updateParts(nextParts, updateOptions),
    updatePartVertices: (...args) => raw.updatePartVertices(...args),
    programsReady: () => Promise.resolve(),
    prepareFrame: frame => {
      render(frame);
      return Promise.resolve(true);
    },
    dispose: () => raw.dispose(),
    setClipPlanes: planes => raw.setClipPlanes(planes),
    readObjectIds: frame => raw.readObjectIds(frame),
    readAutoExposure: () => raw.readAutoExposure(),
    objectIdTable: () => raw.objectIdTable(),
    memoryReport: () => raw.memoryReport(),
    readDepth: region => raw.readDepth(region),
    readFloatPixels: (frame, region) => raw.readFloatPixels(frame, region),
    drawOverlayCanvas: (overlayCanvas, drawOptions) => raw.drawOverlayCanvas(overlayCanvas, drawOptions),
    setFogField: field => raw.setFogField(field),
    attachWebGpuWaterReflection: (...args) => raw.attachWebGpuWaterReflection(...args),
    installWebGpuMeshBlend: (...args) => raw.installWebGpuMeshBlend(...args),
    installWebGpuRain: (...args) => raw.installWebGpuRain(...args),
    installWebGpuRenderPasses: (...args) => raw.installWebGpuRenderPasses(...args),
    get pixelRatio() {
      return currentPixelRatio;
    },
    set pixelRatio(value) {
      currentPixelRatio = value;
      raw.pixelRatio = value;
    },
    get memoryBudgetMiB() {
      return currentMemoryBudgetMiB;
    },
    set memoryBudgetMiB(value) {
      currentMemoryBudgetMiB = value;
    },
    get canvas() {
      return raw.canvas;
    },
    get backend() {
      return raw.backend;
    },
    get device() {
      return raw.device;
    },
    get disposed() {
      return raw.disposed;
    },
    get batches() {
      return raw.batches;
    },
    get triangles() {
      return triangles;
    },
    get partCount() {
      return partCount;
    },
    get memoryPlan() {
      return memoryPlan;
    },
    get cpuMilliseconds() {
      return cpuMilliseconds;
    },
    get gpuMilliseconds() {
      return raw.stats?.gpuTimeMs ?? null;
    },
    get stats() {
      return raw.stats;
    },
    get assemblyAmount() {
      return raw.assemblyAmount;
    },
    get shadowTexture() {
      return raw.shadowTexture;
    },
    get projection() {
      return raw.projection;
    },
    get view() {
      return raw.view;
    },
    get viewProjection() {
      return raw.viewProjection;
    },
    get inverseViewProjection() {
      return raw.inverseViewProjection;
    },
    get hdr() {
      return raw.hdr;
    },
    get world() {
      return raw.world;
    },
    get samples() {
      return raw.samples;
    },
    get postStages() {
      return raw.postStages;
    },
    get meshBlend() {
      return raw.meshBlend;
    },
    get userPasses() {
      return raw.userPasses;
    },
    get passSupport() {
      return raw.passSupport;
    },
  };
  return wrapper;
}

function shouldInspectWebGpuSupport(requested, probe, avoid, blocked) {
  if (avoid || blocked?.webgpu) return false;
  if (requested === 'webgl2' || requested === 'webgl') return false;
  if (!probe?.webgpu?.available) return false;
  if ((requested === 'auto' || requested === 'gpu') && probe.webgpu.software) return false;
  return true;
}

/**
 * Opens one viewer renderer through Crucible's device policy. WebGPU modules load only when the policy
 * can select WebGPU, and WebGL2 modules load only when WebGL2 runs.
 *
 * Returns `{ renderer, canvas, device, onLost }`.
 */
export async function openViewerRenderer({
  canvas,
  parts,
  rendererOptions = {},
  frame = null,
  backend,
  avoid = null,
  blocked = null,
  feature = 'Crucible viewer',
  forceFreshCanvas = false,
  createCanvas = null,
  discardCanvas = null,
  onCanvasChange = null,
  modules = defaultModules,
}) {
  const policy = await modules.loadPolicy();
  const requested = backend ?? policy.backendPreference();
  const probe = await policy.probeDevices();
  let blockedReason = avoid ?? blocked?.webgpu ?? null;
  if (!blockedReason && shouldInspectWebGpuSupport(requested, probe, avoid, blocked)) {
    const support = await modules.loadSupport();
    const sceneVerdict = support.supportsWebGpuGlazeScene(parts, rendererOptions);
    const frameVerdict = frame
      ? support.supportsWebGpuGlazeFrame(frame, { hdr: Boolean(rendererOptions.hdr) })
      : { supported: true, reason: null };
    blockedReason = sceneVerdict.reason ?? frameVerdict.reason ?? null;
  }

  const plan = policy.resolveBackends({
    kind: 'render',
    requested,
    probe,
    blocked: blockedReason ? { webgpu: blockedReason } : undefined,
    feature,
  });

  let activeCanvas = canvas;
  let canvasReplaced = false;

  const prepareCanvasFor = targetBackend => {
    if (createCanvas) {
      return createCanvas(targetBackend);
    }
    const previousKind = activeCanvas ? canvasContextKinds.get(activeCanvas) : null;
    const needsFresh = forceFreshCanvas || canvasReplaced || (previousKind && previousKind !== targetBackend);
    if (!needsFresh) return activeCanvas;
    const previous = activeCanvas;
    const next = replaceDomCanvas(previous);
    activeCanvas = next;
    canvasReplaced = false;
    onCanvasChange?.(next, previous);
    return next;
  };

  const attempt = async (targetBackend, open) => {
    const attemptCanvas = prepareCanvasFor(targetBackend);
    canvasContextKinds.set(attemptCanvas, targetBackend);
    try {
      const opened = await open(attemptCanvas);
      return { canvas: attemptCanvas, ...opened };
    } catch (error) {
      if (discardCanvas) {
        discardCanvas(attemptCanvas);
      } else {
        canvasReplaced = true;
      }
      throw error;
    }
  };

  const runners = {
    webgpu: () => attempt('webgpu', async targetCanvas => {
      const { createGlazeRenderer } = await modules.loadWebGpuRenderer();
      const raw = await createGlazeRenderer(targetCanvas, parts, { ...rendererOptions, backend: 'webgpu' });
      const wrapped = wrapWebGpuViewerRenderer(raw, targetCanvas, parts, rendererOptions);
      return { renderer: wrapped, onLost: watchDeviceLoss(raw.device) };
    }),
    webgl2: () => attempt('webgl2', async targetCanvas => {
      const { CrucibleRenderer } = await modules.loadWebGl2Renderer();
      const { passes, ...webGl2Options } = rendererOptions;
      const renderer = new CrucibleRenderer(targetCanvas, parts, webGl2Options);
      installWebGl2Passes(renderer, passes);
      return { renderer, onLost: () => () => {} };
    }),
  };

  const { value, device } = await policy.runWithBackends(plan.candidates, runners, {
    requested: plan.requested,
    probe,
    skipped: plan.skipped,
  });
  value.renderer.deviceReport = device;
  return { renderer: value.renderer, canvas: value.canvas, onLost: value.onLost, device };
}

/**
 * Opens a managed viewer renderer with WebGPU device-loss and frame-failure recovery.
 * First device loss retries WebGPU on a fresh canvas; a second loss or a failed WebGPU draw moves to WebGL2.
 */
export async function createViewerRenderer({
  onRebuilt = () => {},
  onFailed = () => {},
  onCanvasChange = () => {},
  ...config
}) {
  let current = await openViewerRenderer({ ...config, onCanvasChange });
  let failures = 0;
  let recovering = false;
  let disposed = false;
  let failed = false;
  let stopWatching = () => {};

  const watch = () => {
    stopWatching = current.onLost(info => {
      recover(`the WebGPU device was lost (${info.reason})`, failures === 0);
    });
  };

  async function recover(reason, retryWebGpu) {
    if (disposed || recovering) return false;
    recovering = true;
    failures += 1;
    stopWatching();
    disposeQuietly(current.renderer);
    const previousCanvas = current.canvas;
    try {
      const next = await openViewerRenderer({
        ...config,
        canvas: previousCanvas,
        forceFreshCanvas: true,
        avoid: retryWebGpu ? null : reason,
        onCanvasChange,
      });
      if (disposed) {
        disposeQuietly(next.renderer);
        config.discardCanvas?.(next.canvas);
        return false;
      }
      if (config.discardCanvas && previousCanvas !== next.canvas) {
        config.discardCanvas(previousCanvas);
      }
      current = next;
      watch();
      await onRebuilt({ device: current.device, renderer: current.renderer, canvas: current.canvas, reason });
      if (disposed) {
        disposeQuietly(current.renderer);
        if (config.discardCanvas) config.discardCanvas(current.canvas);
        return false;
      }
      recovering = false;
      return true;
    } catch (error) {
      recovering = false;
      failed = true;
      if (!disposed) onFailed(error);
      return false;
    }
  }

  watch();

  return {
    get canvas() {
      return current.canvas;
    },
    get renderer() {
      return current.renderer;
    },
    get device() {
      return current.device;
    },
    get recovering() {
      return recovering;
    },
    draw(frame) {
      if (recovering || disposed || failed) return false;
      try {
        current.renderer.render(frame);
        return true;
      } catch (error) {
        if (current.device.backend !== 'webgpu') throw error;
        recover(`drawing on WebGPU failed: ${error.message}`, false);
        return false;
      }
    },
    fallbackToWebGl2(reason) {
      return recover(reason, false);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopWatching();
      disposeQuietly(current.renderer);
      if (config.discardCanvas) config.discardCanvas(current.canvas);
    },
  };
}
