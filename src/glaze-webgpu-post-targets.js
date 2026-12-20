// The optional targets of the WebGPU post pass: the bloom pyramid, the depth of field and motion blur scene textures and the occlusion target. Each is made
// on the first frame that needs it, so a scene without the effect pays nothing, and all are released when the frame size changes. The
// methods are installed on `WebGPUGlazeRenderer` so the renderer file stays at its size (#3381); they read the renderer's own fields.
import { isBloomActive } from './effects.js';
import { isAmbientOcclusionActive, WebGpuAmbientOcclusion } from './glaze-webgpu-ambient-occlusion.js';
import { isAutoExposureActive } from './glaze-webgpu-auto-exposure.js';
import { isDepthOfFieldActive, WebGpuDepthOfField } from './glaze-webgpu-depth-of-field.js';
import { createFallbackLookTexture, createWebGpuLookTexture, resolveWebGpuLook } from './glaze-webgpu-look.js';
import { isAnyMotionBlurActive, isObjectMotionBlurActive, previousViewProjectionOf, WebGpuMotionBlur } from './glaze-webgpu-motion-blur.js';
import { compositeWebGpuOverlay } from './glaze-webgpu-overlay.js';
import { ensureWebGpuPassSupport, validateWebGpuPassFrame } from './glaze-webgpu-passes.js';
import { WebGpuBloomChain, webGpuPostEffectsActive } from './glaze-webgpu-post.js';
import { partTakesObjectId } from './object-id-order.js';

let floatOutputModulePromise = null;
let depthReadbackModulePromise = null;

function loadFloatOutputModule() {
  floatOutputModulePromise ??= import('./glaze-webgpu-float-output.js');
  return floatOutputModulePromise;
}

function loadDepthReadbackModule() {
  depthReadbackModulePromise ??= import('./glaze-webgpu-depth-readback.js');
  return depthReadbackModulePromise;
}

export const postTargetMethods = {
  initPostOptions(options) {
    this.depth = Boolean(options.depth && !this.benchmark);
    this.defaultLook = this.benchmark ? null : (options.look ?? options.environment?.look ?? null);
    this.look = null;
    this.lookSource = null;
    this.lookTexture = null;
    this.lookView = null;
  },

  get depthTexture() {
    return this.depth ? this.msaaDepthTexture : null;
  },

  // The post pass reads the bloom pyramid, occlusion target and look 3D LUT when a frame made them, and placeholders when it did not.
  createPostBindGroup() {
    this.fallbackPostView ??= this.fallbackBloomTexture.createView();
    if (!this.fallbackLookView) {
      this.fallbackLookTexture = createFallbackLookTexture(this.device);
      this.fallbackLookView = this.fallbackLookTexture.createView();
    }
    return this.device.createBindGroup({
      label: 'glaze-webgpu-post-bind-group',
      layout: this.layouts.postBindGroupLayout,
      entries: [
        { binding: 0, resource: this.hdrResolveView },
        { binding: 1, resource: this.postSampler },
        { binding: 2, resource: { buffer: this.postUniformBuffer } },
        { binding: 3, resource: this.bloomChain?.resultView ?? this.fallbackPostView },
        { binding: 4, resource: this.ambientOcclusion?.view ?? this.fallbackPostView },
        { binding: 5, resource: this.lookView ?? this.fallbackLookView },
      ],
    });
  },

  syncLook(lookSource) {
    if (this.benchmark) return;
    const requested = lookSource ?? null;
    if (requested === this.lookSource && (requested === null || this.lookTexture !== null)) return;
    if (requested !== null && !this.hdr) {
      throw new Error('look needs the WebGPU renderer opened with hdr: true. Pass hdr: true or draw this scene with WebGL2.');
    }
    const resolved = resolveWebGpuLook(requested);
    this.lookTexture?.destroy?.();
    this.lookTexture = null;
    this.lookView = null;
    this.lookSource = requested;
    this.look = resolved;
    if (resolved) {
      this.lookTexture = createWebGpuLookTexture(this.device, resolved);
      this.lookView = this.lookTexture.createView();
    }
    if (this.hdr && this.hdrResolveView) {
      this.postBindGroup = this.createPostBindGroup();
    }
  },

  disposePostTargets() {
    this.releasePostTargets();
    this.webGpuPasses?.dispose?.();
    this.webGpuPasses = null;
    this.lookTexture?.destroy?.();
    this.fallbackLookTexture?.destroy?.();
    this.overlayCompositor?.dispose?.();
    this.lookTexture = null;
    this.lookView = null;
    this.fallbackLookTexture = null;
    this.fallbackLookView = null;
    this.overlayCompositor = null;
    this.look = null;
    this.lookSource = null;
  },

  drawOverlayCanvas(overlayCanvas, options) {
    compositeWebGpuOverlay(this, overlayCanvas, options);
  },

  async readFloatPixels(frame, region) {
    const { readWebGpuFloatPixels } = await loadFloatOutputModule();
    return readWebGpuFloatPixels(this, frame, region);
  },

  async readDepth(region) {
    const { readWebGpuDepth } = await loadDepthReadbackModule();
    return readWebGpuDepth(this, region);
  },

  installWebGpuRenderPasses() {
    ensureWebGpuPassSupport(this);
    return this;
  },

  drawsInOpaqueLoop(batch) {
    return !batch.shadowOnly && !(batch.inLiquidPass ?? batch.glass) && batch.blendMode === 'opaque';
  },

  takesObjectIds(batch) {
    return !batch.shadowOnly && !(batch.inLiquidPass ?? batch.glass) && batch.alphaMode !== 'add' && batch.parts.some(partTakesObjectId);
  },

  validatePass(frame) {
    return validateWebGpuPassFrame(frame, this.benchmark);
  },

  finishPassFrame(encoder, frame, environment, postTarget, priorDrawCalls, pixelsPerUnit) {
    const passMode = validateWebGpuPassFrame(frame, this.benchmark);
    const passes = ensureWebGpuPassSupport(this);
    const { drawCalls, trianglesDrawn } = passes.recordDraws(encoder, passMode, frame.pass, frame, environment, pixelsPerUnit);
    let totalDraws = priorDrawCalls + drawCalls;
    if (this.passSupport?.overlay) {
      this.passSupport.overlay(encoder, passes);
    }
    if (!frame.emissionMaskPass && !postTarget?.skipCopy) {
      const swapView = postTarget?.view ?? this.backend.context.getCurrentTexture().createView();
      totalDraws += passes.recordCopyToSwap(encoder, swapView);
    }
    this.device.queue.submit([encoder.finish()]);
    this.stats.drawCalls = totalDraws;
    this.stats.trianglesDrawn = trianglesDrawn;
  },

  recordWebGpuMotionBlur(encoder, frame, effects, environment, width, height, pixelsPerUnit) {
    if (isObjectMotionBlurActive(effects, frame)) {
      const passes = ensureWebGpuPassSupport(this);
      const { view: objectIdsView, drawCalls } = passes.ensureObjectIdViewForMotionBlur(encoder, environment, pixelsPerUnit);
      const previousViewProjection = frame.previousCamera
        ? previousViewProjectionOf(frame, width / height, this.world)
        : this.viewProjection;
      return drawCalls + this.motionBlur.recordWithObjects(encoder, this.hdrResolveView, {
        inverseViewProjection: this.inverseViewProjection,
        previousViewProjection,
        objectIdsView,
        objectMotion: frame.objectMotion,
        objectAmount: effects.motionBlur.objects,
      });
    }
    const camera = {
      inverseViewProjection: this.inverseViewProjection,
      previousViewProjection: previousViewProjectionOf(frame, width / height, this.world),
    };
    return this.motionBlur.record(encoder, this.hdrResolveView, camera);
  },

  preparePostTargets(effects, frame) {
    const motionBlurActive = isAnyMotionBlurActive(effects, frame);
    const postEffects = webGpuPostEffectsActive(effects, frame, { hasLook: Boolean(this.look) }) || isAutoExposureActive(frame.effects) || motionBlurActive;
    if (postEffects && !this.hdr) throw new Error('Post effects (depth of field, motion blur, ambient occlusion, bloom, grade, look, linearOutput, vignette, grain, dither, auto exposure) need the WebGPU renderer opened with hdr: true. Pass hdr: true or draw this scene with WebGL2.');
    const bloomActive = isBloomActive(effects);
    const depthOfFieldActive = isDepthOfFieldActive(effects);
    const ambientOcclusionActive = isAmbientOcclusionActive(effects);
    if (bloomActive) this.ensureBloomChain();
    if (depthOfFieldActive) this.ensureDepthOfField();
    if (motionBlurActive) this.ensureMotionBlur();
    if (ambientOcclusionActive) this.ensureAmbientOcclusion();
    return { bloomActive, depthOfFieldActive, motionBlurActive, ambientOcclusionActive, keepDepth: this.depth || depthOfFieldActive || motionBlurActive || ambientOcclusionActive };
  },

  releasePostTargets() {
    this.bloomChain?.dispose();
    this.depthOfField?.dispose();
    this.motionBlur?.dispose();
    this.ambientOcclusion?.dispose();
    this.floatOutput?.dispose?.();
    this.depthReadback?.dispose?.();
    this.webGpuPasses?.releaseTargets?.();
    this.bloomChain = null;
    this.depthOfField = null;
    this.motionBlur = null;
    this.ambientOcclusion = null;
    this.floatOutput = null;
    this.depthReadback = null;
  },

  ensureAmbientOcclusion() {
    if (this.ambientOcclusion) return;
    this.ambientOcclusion = new WebGpuAmbientOcclusion(this.device, { depthView: this.msaaDepthView, samples: this.samples, width: this.targetWidth, height: this.targetHeight, reversedDepth: this.reversedDepth });
    this.postBindGroup = this.createPostBindGroup();
  },

  ensureDepthOfField() {
    this.depthOfField ??= new WebGpuDepthOfField(this.device, {
      sampler: this.postSampler,
      depthView: this.msaaDepthView,
      samples: this.samples,
      width: this.targetWidth,
      height: this.targetHeight,
      colorFormat: this.hdrColorFormat,
      bytesPerPixel: this.hdrColorFormat === 'rgba16float' ? 8 : 4,
      reversedDepth: this.reversedDepth,
    });
  },

  ensureMotionBlur() {
    this.motionBlur ??= new WebGpuMotionBlur(this.device, {
      sampler: this.postSampler,
      depthView: this.msaaDepthView,
      samples: this.samples,
      width: this.targetWidth,
      height: this.targetHeight,
      colorFormat: this.hdrColorFormat,
      bytesPerPixel: this.hdrColorFormat === 'rgba16float' ? 8 : 4,
      reversedDepth: this.reversedDepth,
    });
  },

  ensureBloomChain() {
    if (this.bloomChain) return;
    this.bloomChain = new WebGpuBloomChain(this.device, { sampler: this.postSampler, sourceView: this.hdrResolveView, width: this.targetWidth, height: this.targetHeight });
    this.postBindGroup = this.createPostBindGroup();
  },
};
