// The WebGL2 backend of the addon's GPU session: it owns the context (or borrows the host renderer's), compiles the detector, matcher
// and depth sweep programs once, keeps recent uploads (photos, descriptor sets) on the GPU between calls and puts the host's GL state
// back after every call. The detector and the matcher come from camera-solve/, the sweep from depth-sweep-gl.mjs. createReferenceFitGpu
// (gpu-session.mjs) picks between this backend and the WebGPU one.
import { beginDetectorPrograms, createDetector } from "./camera-solve/gpu-detect.mjs";
import { assertWebGl2WithFloatTargets, beginMatcherProgram, createMatcher } from "./camera-solve/gpu-match.mjs";
import { createDepthSweepGl } from "./depth-sweep-gl.mjs";
import { whenProgramsCompiled } from "./gl-programs.mjs";

export function isWebGl2Context(value) {
  return typeof WebGL2RenderingContext !== "undefined" && value instanceof WebGL2RenderingContext;
}

function resolveContext(glOrCanvas) {
  if (isWebGl2Context(glOrCanvas)) {
    return glOrCanvas;
  }
  if (glOrCanvas && typeof glOrCanvas.getContext === "function") {
    const context = glOrCanvas.getContext("webgl2");
    if (isWebGl2Context(context)) {
      return context;
    }
    throw new Error("createReferenceFitGpu got a canvas that gives no WebGL2 context (it may already hold a 2d or webgl context); pass the renderer's WebGL2RenderingContext or a fresh canvas.");
  }
  throw new Error(`createReferenceFitGpu needs a WebGL2RenderingContext or a canvas to make one from (canvas.getContext("webgl2")); got ${glOrCanvas === null ? "null" : typeof glOrCanvas}.`);
}

function rendererName(gl) {
  const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
  return debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

/**
 * Creates the WebGL2 session on a context or a canvas (see createReferenceFitGpu for what it does). The programs compile in parallel
 * while the session is created; `ready` resolves when they are done, and every method waits for it. Needs EXT_color_buffer_float.
 */
export function createWebGl2Session(glOrCanvas) {
  const gl = resolveContext(glOrCanvas);
  assertWebGl2WithFloatTargets(gl, "createReferenceFitGpu");
  const begunDetector = beginDetectorPrograms(gl);
  const begunMatcher = beginMatcherProgram(gl);
  const parts = {};
  let disposed = false;

  const ready = whenProgramsCompiled(gl, [...Object.values(begunDetector), begunMatcher]).then(() => {
    parts.detector = createDetector(gl, begunDetector);
    parts.matcher = createMatcher(gl, begunMatcher);
    parts.sweep = createDepthSweepGl(gl);
  });
  ready.catch(() => {});

  async function use(work) {
    await ready;
    if (disposed) {
      throw new Error("This GPU session was disposed and cannot run again; call createReferenceFitGpu() for a new one.");
    }
    if (gl.isContextLost()) {
      throw new Error("The WebGL2 context was lost; create a new session with createReferenceFitGpu().");
    }
    return work(parts);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    ready.then(() => {
      parts.detector.dispose();
      parts.matcher.dispose();
      parts.sweep.dispose();
    }).catch(() => {});
  }

  return {
    backend: "webgl2",
    ready,
    renderer: rendererName(gl),
    detect: (gray, options, timings) => use(({ detector }) => detector.detect(gray, options, timings)),
    match: (firstDescriptors, firstCount, secondDescriptors, secondCount) => use(({ matcher }) => matcher.nearest(firstDescriptors, firstCount, secondDescriptors, secondCount)),
    depthSweep: (options) => use(({ sweep }) => sweep.sweepDepth(options)),
    dispose,
    isSession: true,
  };
}
