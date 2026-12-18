// The WebGPU backend of the addon's GPU session: it takes a GPUDevice (the engine's shared one, so the addon never imports core) or
// asks the browser for its own, compiles the detector, matcher and depth sweep pipelines in parallel and keeps recent uploads
// on the GPU between calls. createReferenceFitGpu (gpu-session.mjs) picks between this backend and the WebGL2 one.
import { compileDetectorPipelines, createWebGpuDetector } from "./detect.mjs";
import { compileSweepPipelines, createWebGpuDepthSweep } from "./depth-sweep.mjs";
import { createComputeKit } from "./compute-kit.mjs";
import { compileMatcherPipeline, createWebGpuMatcher } from "./match.mjs";

const REQUESTED_BUFFER_BYTES = 2 ** 30;

function describeAdapter(info) {
  const text = [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(" ");
  return text || "WebGPU adapter";
}

/**
 * Asks the browser for a high-performance adapter and a device with large storage buffers. Resolves to
 * { device, renderer, isSoftware }; rejects with what to do when the browser has no WebGPU or no adapter.
 */
export async function requestOwnDevice() {
  const gpu = globalThis.navigator?.gpu;
  if (!gpu) {
    throw new Error("navigator.gpu is not available: WebGPU needs a secure context (https or localhost) and a browser that ships it. Use backend \"webgl2\" or \"auto\", or pass a GPUDevice.");
  }
  const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) {
    throw new Error("navigator.gpu.requestAdapter() returned no adapter, so this browser or machine has no usable WebGPU GPU. Use backend \"webgl2\" or \"auto\".");
  }
  const requiredLimits = {
    maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, REQUESTED_BUFFER_BYTES),
    maxBufferSize: Math.min(adapter.limits.maxBufferSize, REQUESTED_BUFFER_BYTES),
  };
  const device = await adapter.requestDevice({ requiredLimits });
  const info = adapter.info ?? (await adapter.requestAdapterInfo?.());
  const isSoftware = Boolean(adapter.isFallbackAdapter ?? info?.isFallbackAdapter);
  return { device, renderer: describeAdapter(info), isSoftware };
}

/**
 * The WebGPU session on a device. `ownsDevice` says that dispose() destroys the device (a device the page passed in stays alive).
 * Resolves when every pipeline has compiled.
 */
export async function createWebGpuSession({ device, renderer, ownsDevice }) {
  const kit = createComputeKit(device);
  const [detectorPipelines, matcherPipeline, sweepPipelines] = await Promise.all([compileDetectorPipelines(kit), compileMatcherPipeline(kit), compileSweepPipelines(kit)]);
  const detector = createWebGpuDetector(kit, detectorPipelines);
  const matcher = createWebGpuMatcher(kit, matcherPipeline);
  const sweep = createWebGpuDepthSweep(kit, sweepPipelines);
  let disposed = false;

  async function use(work) {
    if (disposed) {
      throw new Error("This GPU session was disposed and cannot run again; call createReferenceFitGpu() for a new one.");
    }
    kit.assertUsable();
    return work();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    detector.dispose();
    matcher.dispose();
    sweep.dispose();
    if (ownsDevice) {
      device.destroy();
    }
  }

  return {
    backend: "webgpu",
    ready: Promise.resolve(),
    renderer,
    detect: (gray, options, timings) => use(() => detector.detect(gray, options, timings)),
    match: (firstDescriptors, firstCount, secondDescriptors, secondCount) => use(() => matcher.nearest(firstDescriptors, firstCount, secondDescriptors, secondCount)),
    depthSweep: (options) => use(() => sweep.sweepDepth(options)),
    dispose,
    isSession: true,
  };
}
