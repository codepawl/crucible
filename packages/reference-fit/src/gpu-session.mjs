// One GPU session for the whole addon, on WebGPU first, WebGL2 as the fallback and the CPU last. The detector, the matcher and the depth
// sweep run on whichever backend the session holds, with the same methods and results. webgpu/session.mjs and webgl2-session.mjs
// are the two backends; this file picks one.
import { isGpuDevice } from "./webgpu/compute-kit.mjs";
import { createWebGpuSession, requestOwnDevice } from "./webgpu/session.mjs";
import { createWebGl2Session, isWebGl2Context } from "./webgl2-session.mjs";

export const GPU_BACKENDS = ["auto", "webgpu", "webgl2", "cpu"];
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|software|basic render/i;

function describeValue(value) {
  if (value === null) return "null";
  if (typeof value === "object") return `an object (${value.constructor?.name ?? "no constructor"})`;
  return typeof value;
}

function classifyTarget(target) {
  if (target === undefined || target === null) return "none";
  if (isGpuDevice(target)) return "device";
  if (isWebGl2Context(target)) return "webgl2";
  if (typeof target.getContext === "function") return "canvas";
  throw new Error(`createReferenceFitGpu needs a GPUDevice, a WebGL2RenderingContext, a canvas or nothing (it then makes its own); got ${describeValue(target)}.`);
}

function resolveOptions(options) {
  if (options === null || typeof options !== "object") {
    throw new Error(`createReferenceFitGpu's second argument is an options object such as { backend: "auto" }; got ${describeValue(options)}.`);
  }
  const { backend = "auto", onFallback = undefined } = options;
  if (!GPU_BACKENDS.includes(backend)) {
    throw new Error(`backend must be one of ${GPU_BACKENDS.map((name) => JSON.stringify(name)).join(", ")}; got ${JSON.stringify(backend)}.`);
  }
  if (onFallback !== undefined && typeof onFallback !== "function") {
    throw new Error("onFallback must be a function (backend, error) => void; leave it out to fall back silently.");
  }
  return { backend, onFallback };
}

function freshCanvas() {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(1, 1);
  if (typeof document !== "undefined") return document.createElement("canvas");
  throw new Error("There is no OffscreenCanvas or document here to make a WebGL2 canvas from; pass a canvas or a WebGL2RenderingContext.");
}

async function createWebGpu(target, kind, { requireHardware }) {
  if (kind === "webgl2" || kind === "canvas") {
    throw new Error(`backend "webgpu" takes a GPUDevice or nothing (it asks the browser for its own device), but got a ${kind === "canvas" ? "canvas" : "WebGL2 context"}; pass the engine's GPUDevice, or use backend "webgl2" or "auto".`);
  }
  if (kind === "device") {
    const renderer = target.adapterInfo ? [target.adapterInfo.vendor, target.adapterInfo.architecture, target.adapterInfo.description].filter(Boolean).join(" ") : "WebGPU device";
    return createWebGpuSession({ device: target, renderer: renderer || "WebGPU device", ownsDevice: false });
  }
  const { device, renderer, isSoftware } = await requestOwnDevice();
  if (isSoftware && requireHardware) {
    device.destroy();
    throw new Error(`The only WebGPU adapter is a software one (${renderer}), which is slower than the CPU path.`);
  }
  try {
    return await createWebGpuSession({ device, renderer, ownsDevice: true });
  } catch (error) {
    device.destroy();
    throw error;
  }
}

async function createWebGl2(target, kind, { requireHardware }) {
  if (kind === "device") {
    throw new Error('backend "webgl2" takes a WebGL2RenderingContext, a canvas or nothing, but got a GPUDevice; pass the context of the renderer, or use backend "webgpu" or "auto".');
  }
  const session = createWebGl2Session(kind === "none" ? freshCanvas() : target);
  try {
    await session.ready;
  } catch (error) {
    session.dispose();
    throw error;
  }
  if (requireHardware && SOFTWARE_RENDERER.test(session.renderer)) {
    session.dispose();
    throw new Error(`WebGL2 runs on a software renderer (${session.renderer}), which is slower than the CPU path.`);
  }
  return session;
}

/**
 * Creates the addon's GPU session. It resolves (always asynchronously, because WebGPU needs an adapter and a device) to a session with
 *
 *   backend                                    "webgpu" or "webgl2"
 *   renderer                                   the GPU's name
 *   detect(gray, options, timings)             same options and result as detectDog
 *   match(firstDescriptors, firstCount, secondDescriptors, secondCount)    same result as nearestBothWays
 *   depthSweep(options)                        same options and result as sweepDepthCpu
 *   dispose()                                  frees the session's buffers or programs; a device or context you passed in stays yours
 *   ready                                      a promise that is already resolved (the pipelines are compiled before this function resolves)
 *
 * or, for backend "auto" when no GPU path works and for backend "cpu", to null, which means: run on the CPU.
 *
 * `target` is what to run on, and may be left out:
 *   an acquireDevice handle  keeps the selected WebGPU or WebGL2 backend. A CPU handle returns null.
 *   a GPUDevice               e.g. the engine's shared device. The session uses it as it is and never destroys it.
 *   a WebGL2RenderingContext  a host renderer's own context: every call saves the GL state it touches and puts it back.
 *   a canvas or OffscreenCanvas   a WebGL2 context is taken from it.
 *   nothing                   WebGPU asks the browser for a high-performance adapter and device, WebGL2 uses a new OffscreenCanvas.
 * `options.backend`:
 *   "auto" (default)  WebGPU first (the device you passed, else navigator.gpu), then WebGL2 (the context or canvas you passed, else
 *                     a new one), then null. Software adapters and software WebGL2 renderers count as unavailable, because they
 *                     are slower than the CPU.
 *   "webgpu", "webgl2"  use only that one and throw an error that says what is missing when it is not available.
 *   "cpu"             null, nothing is created.
 * `options.onFallback(backend, error)` is called in "auto" for every backend that could not be used, with the reason.
 *
 * A lost device or context makes the next call of the session throw an error that says to create a new session; nothing is recreated
 * for you. Uploaded photos and descriptor arrays are remembered by the array object: do not change them in place between calls.
 *
 * @param {{ backend: string, gpuDevice: ?GPUDevice, glContext: ?WebGL2RenderingContext } | GPUDevice | WebGL2RenderingContext | HTMLCanvasElement | OffscreenCanvas} [target]
 * @param {{ backend?: "auto" | "webgpu" | "webgl2" | "cpu", onFallback?: (backend: string, error: Error) => void }} [options]
 */
export async function createReferenceFitGpu(target, options = {}) {
  const { backend, onFallback } = resolveOptions(options);
  if (backend === "cpu") {
    return null;
  }
  // A handle has already selected a backend. Opening another device here would bypass that choice.
  if (target && typeof target === "object" && "backend" in target && ("gpuDevice" in target || "glContext" in target)) {
    if (backend !== "auto" && backend !== target.backend) {
      throw new Error("The requested backend differs from the acquired device. Pass the matching handle or omit backend.");
    }
    if (target.backend === "cpu") return null;
    if (target.backend === "webgpu" && isGpuDevice(target.gpuDevice)) {
      return createWebGpu(target.gpuDevice, "device", { requireHardware: false });
    }
    if (target.backend === "webgl2" && isWebGl2Context(target.glContext)) {
      return createWebGl2(target.glContext, "webgl2", { requireHardware: false });
    }
    throw new TypeError("Pass a WebGPU, WebGL2 or CPU handle returned by acquireDevice.");
  }
  const kind = classifyTarget(target);
  const isAuto = backend === "auto";
  for (const candidate of ["webgpu", "webgl2"]) {
    if (!isAuto && backend !== candidate) {
      continue;
    }
    const fits = candidate === "webgpu" ? kind === "device" : kind === "webgl2" || kind === "canvas";
    const kindToUse = isAuto && !fits ? "none" : kind;
    try {
      const create = candidate === "webgpu" ? createWebGpu : createWebGl2;
      return await create(target, kindToUse, { requireHardware: isAuto });
    } catch (error) {
      if (!isAuto) {
        throw error;
      }
      onFallback?.(candidate, error);
    }
  }
  return null;
}

/** True for what createReferenceFitGpu returned (checked by shape, so a session from another copy of the addon works). */
export function isReferenceFitGpu(value) {
  return Boolean(value) && value.isSession === true && ["detect", "match", "depthSweep", "dispose"].every((name) => typeof value[name] === "function");
}
