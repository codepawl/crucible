// One WebGL2 session for the whole addon: it owns the context (or borrows the host renderer's), compiles the detector, matcher and
// depth sweep programs once, keeps recent uploads (photos, descriptor sets) on the GPU between calls and puts the host's GL state
// back after every call. The detector and the matcher come from camera-solve/, the sweep from depth-sweep-gl.mjs.
import { beginDetectorPrograms, createDetector } from "./camera-solve/gpu-detect.mjs";
import { assertWebGl2WithFloatTargets, beginMatcherProgram, createMatcher } from "./camera-solve/gpu-match.mjs";
import { createDepthSweepGl } from "./depth-sweep-gl.mjs";
import { whenProgramsCompiled } from "./gl-programs.mjs";

function isWebGl2Context(value) {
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

/**
 * Creates the GPU session on a WebGL2 context or a canvas. A host renderer passes its own context: every call saves the state it
 * touches (bindings, viewport, enables, pixel storage) and restores it, so the renderer carries on unchanged. The programs compile
 * in parallel while the session is created; `ready` resolves when they are done, and every method waits for it, so a page can
 * decode its photos while the shaders compile. Needs EXT_color_buffer_float.
 *
 *   detect(gray, options)                      same options and result as detectDog
 *   match(firstDescriptors, firstCount, secondDescriptors, secondCount)    same result as nearestBothWays
 *   depthSweep(options)                        same options and result as sweepDepthGl
 *   dispose()                                  frees programs and uploads; the context stays the host's
 *
 * Uploaded photos and descriptor arrays are remembered by the array object: do not change them in place between calls.
 *
 * @param {WebGL2RenderingContext | HTMLCanvasElement | OffscreenCanvas} glOrCanvas
 */
export function createReferenceFitGpu(glOrCanvas) {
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
      throw new Error("This GPU session was disposed and cannot run again; call createReferenceFitGpu(gl) for a new one.");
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
    ready,
    renderer: rendererName(gl),
    detect: (gray, options, timings) => use(({ detector }) => detector.detect(gray, options, timings)),
    match: (firstDescriptors, firstCount, secondDescriptors, secondCount) => use(({ matcher }) => matcher.nearest(firstDescriptors, firstCount, secondDescriptors, secondCount)),
    depthSweep: (options) => use(({ sweep }) => sweep.sweepDepth(options)),
    dispose,
    isSession: true,
  };
}

/** True for what createReferenceFitGpu returned (checked by shape, so a session from another copy of the addon works). */
export function isReferenceFitGpu(value) {
  return Boolean(value) && value.isSession === true && ["detect", "match", "depthSweep", "dispose"].every((name) => typeof value[name] === "function");
}

function rendererName(gl) {
  const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
  return debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}
