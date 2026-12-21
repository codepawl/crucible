// Installed pass hook (`options.passes` and `renderer.postStages`) for WebGPUGlazeRenderer (#4364).
// Keeps pass lifecycle, validation, ping-pong scratch targets and non-HDR staging outside glaze-backend-webgpu.js.
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

const COPY_BLIT_WGSL = `@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let size = vec2<i32>(textureDimensions(sourceTexture));
  let pixel = clamp(vec2<i32>(input.clipPosition.xy), vec2<i32>(0), size - vec2<i32>(1));
  return textureLoad(sourceTexture, pixel, 0);
}`;

/** True when `pass` is an installer function or `{ install }` object that declares `'webgpu'` in `backends`. */
export function supportsWebGpuPass(pass) {
  const backends = pass?.backends;
  return (typeof pass === 'function' || typeof pass?.install === 'function')
    && Array.isArray(backends)
    && backends.includes('webgpu');
}

/** True when `options.passes` is empty or every entry declares WebGPU support. */
export function supportsWebGpuPasses(passes) {
  if (passes === undefined || passes === null) return true;
  if (!Array.isArray(passes)) return false;
  return passes.every(supportsWebGpuPass);
}

/** Runs `options.passes` installers on a WebGPU renderer during initialization. */
export function installWebGpuInitialPasses(renderer, passes) {
  renderer.postStages ??= [];
  if (!passes || passes.length === 0) return;
  if (!Array.isArray(passes)) {
    throw new TypeError('options.passes must be an array of pass installers.');
  }
  for (const pass of passes) {
    if (!supportsWebGpuPass(pass)) {
      throw new Error('Every pass in options.passes must declare backends including "webgpu" to run on WebGPU (WebGL2 only).');
    }
    if (typeof pass === 'function') pass(renderer);
    else pass.install(renderer);
  }
}

/** Runs `options.passes` installers on a WebGL2 fallback renderer created via createGlazeRenderer. */
export function installWebGl2InitialPasses(renderer, passes) {
  if (!Array.isArray(passes) || passes.length === 0) return renderer;
  for (const pass of passes) {
    if (typeof pass === 'function') pass(renderer);
    else if (typeof pass?.install === 'function') pass.install(renderer);
    else throw new TypeError('Each entry in options.passes must be a function or an object with an install(renderer) method.');
  }
  return renderer;
}

/** True when any installed WebGPU post stage will run on this frame. */
export function hasActiveWebGpuPostStages(renderer, frame) {
  for (const stage of renderer.postStages ?? []) {
    if (typeof stage?.record !== 'function') continue;
    if (typeof stage.isActive !== 'function' || stage.isActive(renderer, frame)) return true;
  }
  return false;
}

/** True when any installed WebGPU post stage reads the scene depth texture on this frame. */
export function webGpuPostStagesNeedDepth(renderer, frame) {
  for (const stage of renderer.postStages ?? []) {
    if (stage?.needsDepth?.(renderer, frame)) return true;
  }
  return false;
}

function createStageTexture(device, label, width, height, format) {
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label,
    size: [width, height, 1],
    format,
    usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING | (usage.COPY_SRC ?? 0x01) | (usage.COPY_DST ?? 0x02),
  });
  return { texture, view: texture.createView() };
}

function releaseScratchTextures(renderer) {
  const state = renderer.webGpuPostStageState;
  if (!state) return;
  state.scratch?.texture?.destroy?.();
  state.nonHdrBase?.texture?.destroy?.();
  renderer.webGpuPostStageState = null;
}

function ensureStageScratch(renderer, width, height, format) {
  const state = renderer.webGpuPostStageState;
  if (state?.width === width && state.height === height && state.format === format) return state;
  releaseScratchTextures(renderer);
  const scratch = createStageTexture(renderer.device, 'glaze-webgpu-post-stage-scratch', width, height, format);
  const next = { width, height, format, scratch, nonHdrBase: null };
  renderer.webGpuPostStageState = next;
  return next;
}

/** Ensures a non-HDR scene target when post stages run with `hdr: false`. */
export function ensureNonHdrPostStageSource(renderer, width, height) {
  const state = ensureStageScratch(renderer, width, height, renderer.colorFormat);
  state.nonHdrBase ??= createStageTexture(renderer.device, 'glaze-webgpu-post-stage-nonhdr', width, height, renderer.colorFormat);
  return state.nonHdrBase;
}

function ensureNonHdrCopyPipeline(renderer, format) {
  if (renderer.webGpuPostStageCopy?.format === format) return renderer.webGpuPostStageCopy;
  const device = renderer.device;
  const layout = device.createBindGroupLayout({
    label: 'glaze-webgpu-post-stage-copy-layout',
    entries: [{ binding: 0, visibility: gpuShaderStageFlags().FRAGMENT, texture: { sampleType: 'unfilterable-float' } }],
  });
  const module = device.createShaderModule({ label: 'glaze-webgpu-post-stage-copy', code: COPY_BLIT_WGSL });
  const pipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-post-stage-copy-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  renderer.webGpuPostStageCopy = { format, layout, pipeline };
  return renderer.webGpuPostStageCopy;
}

/** Runs all active WebGPU post stages in order, leaving the final image in `baseTexture` (or blitting to `swapView` when `!hdr`). */
export function recordWebGpuPostStages(renderer, encoder, frame, effects, environment, width, height, pixelsPerUnit, swapView) {
  if (!hasActiveWebGpuPostStages(renderer, frame)) return 0;
  const colorFormat = renderer.hdr ? renderer.hdrColorFormat : renderer.colorFormat;
  const state = ensureStageScratch(renderer, width, height, colorFormat);
  const base = renderer.hdr
    ? { texture: renderer.hdrResolveTexture, view: renderer.hdrResolveView }
    : ensureNonHdrPostStageSource(renderer, width, height);

  let current = base;
  let spare = state.scratch;
  let drawCalls = 0;

  for (const stage of renderer.postStages ?? []) {
    if (typeof stage?.record !== 'function') continue;
    if (typeof stage.isActive === 'function' && !stage.isActive(renderer, frame)) continue;
    const outcome = stage.record(renderer, {
      encoder,
      sourceTexture: current.texture,
      sourceView: current.view,
      targetTexture: spare.texture,
      targetView: spare.view,
      width,
      height,
      colorFormat,
      frame,
      effects,
      environment,
      pixelsPerUnit,
    });
    const applied = typeof outcome === 'number' ? outcome > 0 : Boolean(outcome?.applied);
    const stageDraws = typeof outcome === 'number' ? outcome : (outcome?.drawCalls ?? 0);
    drawCalls += stageDraws;
    if (applied) {
      const swap = current;
      current = spare;
      spare = swap;
    }
  }

  if (renderer.hdr) {
    if (current.texture !== base.texture) {
      encoder.copyTextureToTexture({ texture: current.texture }, { texture: base.texture }, [width, height, 1]);
    }
    return drawCalls;
  }

  const copy = ensureNonHdrCopyPipeline(renderer, renderer.backend.format);
  const bindGroup = renderer.device.createBindGroup({
    label: 'glaze-webgpu-post-stage-copy-bg',
    layout: copy.layout,
    entries: [{ binding: 0, resource: current.view }],
  });
  const pass = encoder.beginRenderPass({
    label: 'glaze-webgpu-post-stage-nonhdr-copy',
    colorAttachments: [{ view: swapView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
  });
  pass.setPipeline(copy.pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.draw(3);
  pass.end();
  return drawCalls + 1;
}

/** Releases GPU targets owned by post stages and scratch textures (called on resize / releasePostTargets). */
export function releaseWebGpuPostStageTargets(renderer) {
  releaseScratchTextures(renderer);
  for (const stage of renderer.postStages ?? []) {
    stage?.releaseTargets?.();
  }
}

/** Disposes all installed WebGPU post stages and scratch resources. */
export function disposeWebGpuPostStages(renderer) {
  releaseWebGpuPostStageTargets(renderer);
  for (const stage of renderer.postStages ?? []) {
    stage?.dispose?.();
  }
  renderer.webGpuPostStageCopy = null;
}

/** Lazily loads the WebGPU modules needed by `options.passes`, `part.blend` or `environment.lines`. */
export async function loadWebGpuPassModules(parts, options = {}) {
  const hasPasses = Array.isArray(options.passes) && options.passes.length > 0;
  const needMeshBlend = hasPasses || parts.some(part => Boolean(part?.blend));
  const needPixelGrid = hasPasses;
  const needLineArt = hasPasses || Boolean(options.environment?.lines);
  const needUserPass = hasPasses;
  if (!needMeshBlend && !needPixelGrid && !needLineArt && !needUserPass) return null;
  const [meshBlend, pixelGrid, lineArt, userPass] = await Promise.all([
    needMeshBlend ? import('./glaze-webgpu-mesh-blend.js') : null,
    needPixelGrid ? import('./glaze-webgpu-pixel-grid.js') : null,
    needLineArt ? import('./glaze-webgpu-line-art.js') : null,
    needUserPass ? import('./glaze-webgpu-user-pass.js') : null,
  ]);
  return { meshBlend, pixelGrid, lineArt, userPass };
}
