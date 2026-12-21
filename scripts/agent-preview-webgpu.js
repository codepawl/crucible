// The preview's WebGPU renderer (#4364). With `renderer: 'auto'` the preview draws a scene on WebGPU when the WebGPU support
// check (src/glaze-webgpu-support.js) passes it, and on WebGL2 otherwise, with the reason in the look metadata. The WebGPU code
// loads on the first `auto` scene, so a page that only draws on WebGL2 never downloads it.
import { frameFlushes } from '../src/depth-layer.js';
import { frameDiagnostics } from '../src/frame-diagnostics.js';
import { planRenderSize } from '../src/budget.js';

// The support check reads `hdr` to judge the post effects of a frame; the preview always draws HDR.
const FRAME_SUPPORT_OPTIONS = Object.freeze({ hdr: true });

let runtime = null;
let pendingRuntime = null;

/** Opens the shared WebGPU device and loads the renderer once. Resolves to the runtime, or `{ unavailable: reason }`. */
export function prepareWebGpuPreview() {
  if (runtime) return Promise.resolve(runtime);
  pendingRuntime ??= openRuntime().then(opened => {
    runtime = opened;
    pendingRuntime = null;
    return opened;
  });
  return pendingRuntime;
}

async function openRuntime() {
  if (typeof navigator === 'undefined' || !navigator.gpu) return { unavailable: 'this browser has no WebGPU (navigator.gpu)' };
  try {
    const deviceModule = await import('../src/webgpu-device.js');
    const session = await deviceModule.acquireWebGpuDevice({ purpose: 'The preview WebGPU renderer', fallbackHint: 'The preview draws on WebGL2.' });
    if (session.summary.software) return { unavailable: `the WebGPU adapter is a software renderer (${session.gpu})` };
    const [glaze, support, cascades, probes, glassModule, waterModule, waterReflectionModule, splatModule, volumeFogModule, crowdFeedbackModule, materialSnippetModule, meshBlend, pixelGrid, lineArt, userPass] = await Promise.all([
      import('../src/glaze-backend-webgpu.js'),
      import('../src/glaze-webgpu-support.js'),
      import('../src/glaze-webgpu-cascades.js'),
      import('../src/glaze-webgpu-probes.js'),
      import('../src/glaze-webgpu-glass-pass.js'),
      import('../src/glaze-webgpu-water.js'),
      import('../src/glaze-webgpu-water-reflection.js'),
      import('../src/glaze-webgpu-splat.js'),
      import('../src/glaze-webgpu-volume-fog.js'),
      import('../src/flush-crowd-feedback.js'),
      import('../src/glaze-webgpu-material-snippet.js'),
      import('../src/glaze-webgpu-mesh-blend.js'),
      import('../src/glaze-webgpu-pixel-grid.js'),
      import('../src/glaze-webgpu-line-art.js'),
      import('../src/glaze-webgpu-user-pass.js'),
    ]);
    const passModules = { meshBlend, pixelGrid, lineArt, userPass };
    const opened = { session, glaze, support, cascades, probes, glassModule, waterModule, waterReflectionModule, splatModule, volumeFogModule, crowdFeedbackModule, materialSnippetModule, passModules, PreviewRenderer: previewRendererClass(glaze.WebGPUGlazeRenderer) };
    // A lost device ends this runtime: the next scene opens a new one, and a renderer on the old device reports itself lost.
    deviceModule.onWebGpuDeviceLost(() => {
      if (runtime === opened) runtime = null;
    });
    return opened;
  } catch (error) {
    return { unavailable: error.message };
  }
}

/** True once prepareWebGpuPreview has settled, so a scene can choose its renderer without waiting. */
export function webGpuPreviewPrepared() {
  return runtime !== null;
}

/** Why a scene with these parts and renderer options cannot draw on WebGPU now, or null when it can. */
export function webGpuSceneRefusal(parts, options) {
  if (!runtime) {
    // After a lost device the page opens a fresh one in the background; the first check after it opens can pass.
    prepareWebGpuPreview();
    return 'WebGPU is reopening on this page after a lost device';
  }
  if (runtime.unavailable) return runtime.unavailable;
  return runtime.support.supportsWebGpuGlazeScene(parts, options).reason;
}

/** Why WebGPU cannot translate the scene's user postPasses, or null when all passes translate cleanly. */
export function webGpuUserPassRefusal(passes) {
  if (!Array.isArray(passes) || passes.length === 0) return null;
  if (!runtime || runtime.unavailable) return 'WebGPU is not open on this page';
  return runtime.passModules.userPass.webGpuUserPassesRefusal(passes);
}

/** Why WebGPU cannot draw this frame, or null when it can. */
export function webGpuFrameRefusal(frame, renderer) {
  if (!runtime || runtime.unavailable) return 'WebGPU is not open on this page';
  const reason = runtime.support.supportsWebGpuGlazeFrame(frame, FRAME_SUPPORT_OPTIONS).reason;
  return reason ?? (renderer?.frameFlush?.mode ? runtime.glaze.layerPlan(renderer, frame).reason ?? null : null);
}

/** True when the device the renderer draws with is gone. */
export function webGpuRendererLost(renderer) {
  return !runtime || runtime.unavailable !== undefined || runtime.session.device !== renderer.device;
}

const MAP_FIELDS = Object.freeze(['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap']);
const mapIds = new WeakMap();
let nextMapId = 1;

function mapId(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') return 0;
  if (!mapIds.has(descriptor)) mapIds.set(descriptor, nextMapId++);
  return mapIds.get(descriptor);
}

/**
 * The view transform and the texture maps and box mapping every part draws with, as one string. The WebGPU renderer takes the view transform and uploads maps when it is built, and
 * updateParts only rewrites instance data, so a new view transform or a pattern edit that bakes new maps needs a new renderer (see prepareDraw).
 */
export function webGpuMaterialMapKey(parts, viewTransform) {
  return `${viewTransform ?? 'aces'}|${frameFlushes.get(parts)?.mode ?? ''}` + parts.map(part => {
    const material = part.material ?? {};
    const key = `${mapId(material.environmentProbe?.data)}:${MAP_FIELDS.map(field => mapId(material[field])).join(',')}:${mapId(material.layerMaps)}:${mapId(material.layers)}:${mapId(material.splat)}:${mapId(material.surfaceCover)}:${mapId(material.irradianceGrid)}:${material.snippet?.feature ?? ''}:${material.snippet?.mask ?? ''}:${material.boxMapScale ?? 0}:${material.boxMapAxis ?? 1}`;
    const glass = [material.transmission, material.thickness, material.roughness, material.ior, material.attenuationColor, material.attenuationDistance, material.glassBoundary, material.dielectricPriority, material.mediumContinues];
    const liquidTag = material.tag === 'liquid' || material.tag === 'foam' ? material.tag : '';
    return [key, material.alphaMode, material.throughGlass, liquidTag, material.transmission ? glass.join(':') : ''].join(':');
  }).join(';');
}

// The preview builds synchronously on a shared device, bypassing WebGPUGlazeRenderer.create.
export function webGpuPreviewModules(parts, options, { cascades, probes, glassModule, waterModule, waterReflectionModule, splatModule, volumeFogModule, crowdFeedbackModule, materialSnippetModule, passModules }) {
  return {
    cascadeModule: options.shadowCascades ? cascades : null,
    probeModule: parts.some(part => part.material?.environmentProbe) ? probes : null,
    ...(waterModule ? { waterModule: parts.some(part => part.material?.tag === 'water') ? waterModule : null } : {}),
    ...(waterReflectionModule ? { waterReflectionModule: parts.some(part => part.material?.waterReflection === true) ? waterReflectionModule : null } : {}),
    ...(parts.some(part => part.material?.layers) && splatModule ? { splatModule } : {}),
    ...(parts.some(part => Boolean(part?.crowd)) && crowdFeedbackModule ? { crowdFeedbackModule } : {}),
    ...(parts.some(part => Boolean(part.material?.snippet)) && materialSnippetModule ? { materialSnippetModule } : {}),
    ...(glassModule ? { glassModule } : {}),
    ...(volumeFogModule ? { volumeFogModule } : {}),
    ...(passModules ? { passModules } : {}),
  };
}

/** A WebGPU renderer on the canvas, sharing the page's one device. Call only when webGpuSceneRefusal returned null. */
export function createWebGpuPreviewRenderer(canvas, parts, options) {
  const { session, glaze, PreviewRenderer } = runtime;
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('the preview canvas gave no WebGPU context');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device: session.device, format, alphaMode: 'opaque' });
  const backend = new glaze.WebGPUGlazeBackend({ ...session, context, format, canvas });
  const renderer = new PreviewRenderer(backend, parts, options, webGpuPreviewModules(parts, options, runtime));
  renderer.graphics = `WebGPU ${session.summary.description || session.gpu}`;
  renderer.materialMapKey = webGpuMaterialMapKey(parts, options.viewTransform);
  return renderer;
}

// The members the preview reads from its renderer that the engine's WebGPU renderer has no reason to carry.
function previewRendererClass(WebGPUGlazeRenderer) {
  return class WebGpuPreviewRenderer extends WebGPUGlazeRenderer {
    constructor(backend, parts, options, modules) {
      super(backend, parts, options, modules);
      this.previewBackend = 'webgpu';
      this.lastFrame = null;
      this.memoryBudgetMiB = options.memoryBudgetMiB;
      this.maximumMemoryBudgetMiB = options.maximumMemoryBudgetMiB;
      // The preview uploads sequence frames into renderer.textures; a WebGPU scene has none (sequences draw on WebGL2).
      this.textures = new Map();
      this.memoryPlan = null;
    }

    get capabilities() {
      return { samples: this.samples, hdr: this.hdr };
    }

    // With no size, the canvas takes the page's size of it through the same memory plan as the WebGL2 renderer's resize(), so
    // both renderers draw a look at the same size and a budget too small for it fails with the same message.
    resize(width, height) {
      if (width !== undefined) {
        super.resize(width, height);
        return;
      }
      this.memoryPlan = planRenderSize({
        width: Math.max(1, this.canvas.clientWidth),
        height: Math.max(1, this.canvas.clientHeight),
        pixelRatio: this.pixelRatio,
        samples: this.samples,
        memoryBudgetMiB: this.memoryBudgetMiB,
        geometryBytes: this.stats.geometryBytes,
        textureBytes: this.stats.textureBytes,
        hdr: this.hdr,
        bloom: true,
        depth: false,
        maximumSize: this.device.limits?.maxTextureDimension2D ?? 8192,
        maximumMemoryBudgetMiB: this.maximumMemoryBudgetMiB,
      });
      const { width: planWidth, height: planHeight } = this.memoryPlan;
      if (this.canvas.width !== planWidth) this.canvas.width = planWidth;
      if (this.canvas.height !== planHeight) this.canvas.height = planHeight;
    }

    render(frame, postTarget = null) {
      super.render(frame, postTarget);
      this.lastFrame = frame;
    }

    /** Warnings about the last frame drawn, as the WebGL2 renderer gives them. */
    get diagnostics() {
      const frame = this.lastFrame;
      if (!frame) return [];
      return frameDiagnostics({
        world: this.world,
        depth: false,
        effects: frame.effects ?? {},
        requestedEffects: frame.effects,
        requestedExposure: frame.exposure,
        lightDirection: this.activeLightDirection,
        shadowBounds: this.shadowBounds,
        coplanarProblems: this.coplanarDiagnostics?.(this.batches) ?? null,
      });
    }
  };
}
