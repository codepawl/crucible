// The optional targets of the WebGPU post pass: the bloom pyramid, the depth of field and motion blur scene textures,
// occlusion target, built-in render passes, planar water reflection mirror and standing-water puddles. Each is created
// lazily so scenes without the effect pay nothing. Mixed onto `WebGPUGlazeRenderer.prototype` so the main renderer stays compact.
import { isBloomActive } from './effects.js';
import { isAmbientOcclusionActive, WebGpuAmbientOcclusion } from './glaze-webgpu-ambient-occlusion.js';
import { isAutoExposureActive } from './glaze-webgpu-auto-exposure.js';
import { isDepthOfFieldActive, WebGpuDepthOfField } from './glaze-webgpu-depth-of-field.js';
import {
  disposeWebGpuPostStages,
  ensureNonHdrPostStageSource,
  hasActiveWebGpuPostStages,
  installWebGpuInitialPasses,
  recordWebGpuPostStages,
  releaseWebGpuPostStageTargets,
  webGpuPostStagesNeedDepth,
} from './glaze-webgpu-installed-passes.js';
import { LOCAL_SHADOW_ATLAS_BINDING, LOCAL_SHADOW_UNIFORM_BINDING } from './glaze-webgpu-local-shadows.js';
import { createFallbackLookTexture, createWebGpuLookTexture, resolveWebGpuLook } from './glaze-webgpu-look.js';
import { isAnyMotionBlurActive, isObjectMotionBlurActive, previousViewProjectionOf, WebGpuMotionBlur } from './glaze-webgpu-motion-blur.js';
import { compositeWebGpuOverlay } from './glaze-webgpu-overlay.js';
import { ensureWebGpuPassSupport, validateWebGpuPassFrame, WEBGPU_RENDER_PASS_MODES } from './glaze-webgpu-passes.js';
import { getOrCreateWebGpuLitPipeline, getOrCreateWebGpuShadowPipeline } from './glaze-webgpu-pipelines.js';
import { WebGpuBloomChain, webGpuPostEffectsActive } from './glaze-webgpu-post.js';
import { PROBE_BINDING } from './glaze-webgpu-probe-wgsl.js';
import {
  PUDDLE_MASK_BINDING,
  PUDDLE_UNIFORM_BINDING,
  PUDDLE_UNIFORM_BYTES,
  WATER_MIRROR_SAMPLER_BINDING,
  WATER_MIRROR_TEXTURE_BINDING,
  WATER_MIRROR_UNIFORM_BINDING,
  WATER_MIRROR_UNIFORM_BYTES,
  WebGpuPuddles,
  createWaterMirrorFrameLayout,
  hasActivePuddles,
  hasPuddleMask,
  puddleShaderParts,
} from './glaze-webgpu-puddles.js';
import { gpuBufferUsageFlags } from './glaze-webgpu-resources.js';
import { WebGpuRain, prepareWebGpuRainFrame } from './glaze-webgpu-rain.js';
import { resolveRain, sampleRainIntensity } from './rain-config.js';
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

export function frameKindFor(renderer, batch, mirror) {
  if (batch.glass || batch.inLiquidPass) return { puddles: false, puddleMask: false, waterReflect: false, kind: 'base' };
  const waterVariant = batch.water?.variant ?? 0;
  const wet = renderer.lighting.wetness > 0;
  const puddles = wet && Boolean(renderer.activePuddles) && waterVariant !== 2;
  const puddleMask = puddles && Boolean(renderer.activePuddleMask);
  const waterReflect = !mirror && Boolean(batch.waterReflection && renderer.waterMirror);
  const kind = puddleMask ? 'pmask' : (mirror || puddles || waterReflect) ? 'wmir' : 'base';
  return { puddles, puddleMask, waterReflect, kind };
}

export const postTargetMethods = {
  initPostOptions(options, passModules = null) {
    this.depth = Boolean(options.depth && !this.benchmark);
    this.defaultLook = this.benchmark ? null : (options.look ?? options.environment?.look ?? null);
    this.look = null;
    this.lookSource = null;
    this.lookTexture = null;
    this.lookView = null;
    this.waterMirror = null;
    this.puddles = null;
    this.waterScene = null;
    this.rain = null;
    this.activePuddles = false;
    this.activePuddleMask = false;
    this.waterMirrorFrameBindGroup = null;
    this.waterMirrorProbeFrameBindGroups = new Map();
    this.puddleMaskFrameBindGroup = null;
    this.puddleMaskProbeFrameBindGroups = new Map();
    this.fallbackMirrorUniforms = null;
    this.fallbackMirrorSampler = null;
    this.fallbackPuddleUniforms = null;
    this.skyOpenness = options.skyOpenness ?? null;
    this.fogSkyVisibility = options.fogSkyVisibility ?? null;
    this.fogFieldOverride = null;
    this.fogFieldDirty = false;
    this.volumeFog = null;
    this.volumeShadowWanted = false;
    this.postStages = [];
    this.initialPasses = this.benchmark ? null : (options.passes ?? null);
    this.passModules = this.benchmark ? null : passModules;
    this.toonDefault = 0;
    this.webGpuPostStageState = null;
    this.webGpuPostStageCopy = null;
  },

  installInitialPasses() {
    installWebGpuInitialPasses(this, this.initialPasses);
  },

  installWebGpuMeshBlend() {
    if (!this.passModules?.meshBlend) {
      throw new TypeError('WebGPUGlazeRenderer: installMeshBlend needs the mesh blend module. Create the renderer with WebGPUGlazeRenderer.create({ passes: [installMeshBlend] }) or pass passModules.meshBlend.');
    }
    return this.passModules.meshBlend.installWebGpuMeshBlend(this);
  },

  installWebGpuPixelGrid() {
    if (!this.passModules?.pixelGrid) {
      throw new TypeError('WebGPUGlazeRenderer: installPixelGrid needs the pixel grid module. Create the renderer with WebGPUGlazeRenderer.create({ passes: [installPixelGrid] }) or pass passModules.pixelGrid.');
    }
    return this.passModules.pixelGrid.installWebGpuPixelGrid(this);
  },

  installWebGpuLineArt() {
    if (!this.passModules?.lineArt) {
      throw new TypeError('WebGPUGlazeRenderer: installLineArt needs the line art module. Create the renderer with WebGPUGlazeRenderer.create({ passes: [installRenderPasses, installLineArt] }) or pass passModules.lineArt.');
    }
    return this.passModules.lineArt.installWebGpuLineArt(this);
  },

  installWebGpuUserPasses() {
    if (!this.passModules?.userPass) {
      throw new TypeError('WebGPUGlazeRenderer: installUserPasses needs the user pass module. Create the renderer with WebGPUGlazeRenderer.create({ passes: [installUserPasses] }) or pass passModules.userPass.');
    }
    return this.passModules.userPass.installWebGpuUserPasses(this);
  },

  resolveNonHdrDestination(frame, width, height, swapView) {
    return hasActiveWebGpuPostStages(this, frame) ? ensureNonHdrPostStageSource(this, width, height).view : swapView;
  },

  recordPostStages(encoder, frame, effects, environment, width, height, pixelsPerUnit, swapView) {
    return recordWebGpuPostStages(this, encoder, frame, effects, environment, width, height, pixelsPerUnit, swapView);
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
    disposeWebGpuPostStages(this);
    this.webGpuPasses?.dispose?.();
    this.webGpuPasses = null;
    this.waterMirror?.dispose?.();
    this.waterMirror = null;
    this.puddles?.dispose?.();
    this.puddles = null;
    this.waterScene?.dispose?.();
    this.waterScene = null;
    this.rain?.dispose?.();
    this.rain = null;
    this.fallbackMirrorUniforms?.destroy?.();
    this.fallbackPuddleUniforms?.destroy?.();
    this.fallbackMirrorUniforms = null;
    this.fallbackPuddleUniforms = null;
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
    this.volumeFog?.dispose?.();
    this.volumeFog = null;
  },

  ensureExtendedFrameLayouts() {
    this.layouts.waterMirrorFrameLayout ??= createWaterMirrorFrameLayout(this.device, { hasPuddleMask: false });
    this.layouts.puddleMaskFrameLayout ??= createWaterMirrorFrameLayout(this.device, { hasPuddleMask: true });
    const usage = gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST;
    this.fallbackMirrorUniforms ??= this.device.createBuffer({ label: 'glaze-webgpu-mirror-fallback', size: WATER_MIRROR_UNIFORM_BYTES, usage });
    this.fallbackPuddleUniforms ??= this.device.createBuffer({ label: 'glaze-webgpu-puddle-fallback', size: PUDDLE_UNIFORM_BYTES, usage });
    this.fallbackMirrorSampler ??= this.device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  },

  ensureWaterMirror() {
    if (!this.waterReflectionModule) {
      throw new TypeError('WebGPUGlazeRenderer: waterReflection needs the water reflection module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    }
    this.ensureExtendedFrameLayouts();
    if (!this.waterMirror) {
      this.waterMirror = new this.waterReflectionModule.WebGpuWaterMirror(this);
      this.rebuildExtendedFrameBindGroups();
    }
    return this.waterMirror;
  },

  ensurePuddles() {
    this.ensureExtendedFrameLayouts();
    if (!this.puddles) {
      this.puddles = new WebGpuPuddles(this);
      this.rebuildExtendedFrameBindGroups();
    }
    return this.puddles;
  },

  syncWebGpuPuddles(environment) {
    const active = hasActivePuddles(environment, this.lighting.wetness);
    this.activePuddles = active;
    this.activePuddleMask = active && hasPuddleMask(environment, this.lighting.wetness);
    if (!active) return;
    const puddles = this.ensurePuddles();
    const maskChanged = puddles.update(environment);
    if (maskChanged || !this.waterMirrorFrameBindGroup) this.rebuildExtendedFrameBindGroups();
  },

  rebuildExtendedFrameBindGroups({ drawingMirror = Boolean(this.mirrorCulling) } = {}) {
    if (!this.waterMirror && !this.puddles) return;
    this.ensureExtendedFrameLayouts();
    const environment = this.activeEnvironment ?? this.fallbackEnvironment;
    const tintView = this.tintShadowTextureView ?? this.fallbackTintTextureView;
    const specularView = environment.specularView ?? environment.specularTexture.createView();
    const brdfView = environment.brdfView ?? environment.brdfTexture.createView();
    const mirrorView = !drawingMirror && this.waterMirror?.target ? this.waterMirror.sampleView : this.whiteTexture.createView();
    const mirrorSampler = this.waterMirror?.sampler ?? this.fallbackMirrorSampler;
    const mirrorBuffer = this.waterMirror?.uniformBuffer ?? this.fallbackMirrorUniforms;
    const puddleBuffer = this.puddles?.uniformBuffer ?? this.fallbackPuddleUniforms;
    const maskView = this.puddles ? this.puddles.maskView : this.whiteTexture.createView();
    const buildGroup = (layout, withMask, frameSpecularView, probeUniforms) => this.device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: this.shadowTextureView },
        { binding: 2, resource: this.shadowSampler },
        { binding: 3, resource: frameSpecularView },
        { binding: 4, resource: environment.repeatSampler },
        { binding: 5, resource: brdfView },
        { binding: 6, resource: environment.clampSampler },
        { binding: 7, resource: tintView },
        { binding: 8, resource: this.cascades?.arrayView ?? this.fallbackCascadeView },
        { binding: 9, resource: { buffer: this.cascades?.uniformBuffer ?? this.fallbackCascadeUniforms } },
        { binding: PROBE_BINDING, resource: { buffer: probeUniforms } },
        { binding: LOCAL_SHADOW_ATLAS_BINDING, resource: this.localShadows.atlasView },
        { binding: LOCAL_SHADOW_UNIFORM_BINDING, resource: { buffer: this.localShadows.uniformBuffer } },
        { binding: WATER_MIRROR_TEXTURE_BINDING, resource: mirrorView },
        { binding: WATER_MIRROR_SAMPLER_BINDING, resource: mirrorSampler },
        { binding: WATER_MIRROR_UNIFORM_BINDING, resource: { buffer: mirrorBuffer } },
        { binding: PUDDLE_UNIFORM_BINDING, resource: { buffer: puddleBuffer } },
        ...(withMask ? [{ binding: PUDDLE_MASK_BINDING, resource: maskView }] : []),
      ],
    });
    this.waterMirrorFrameBindGroup = buildGroup(this.layouts.waterMirrorFrameLayout, false, specularView, this.noProbeUniforms);
    this.puddleMaskFrameBindGroup = buildGroup(this.layouts.puddleMaskFrameLayout, true, specularView, this.noProbeUniforms);
    this.waterMirrorProbeFrameBindGroups.clear();
    this.puddleMaskProbeFrameBindGroups.clear();
    for (const entry of this.probes?.entries() ?? []) {
      this.waterMirrorProbeFrameBindGroups.set(entry.probeMap.data, buildGroup(this.layouts.waterMirrorFrameLayout, false, entry.specularView, entry.uniformBuffer));
      this.puddleMaskProbeFrameBindGroups.set(entry.probeMap.data, buildGroup(this.layouts.puddleMaskFrameLayout, true, entry.specularView, entry.uniformBuffer));
    }
  },

  frameBindGroupForBatch(batch, { mirror = false } = {}) {
    if (this.waterMirror || this.activePuddles) {
      const { kind } = frameKindFor(this, batch, mirror);
      if (kind === 'pmask') return batch.probeData ? this.puddleMaskProbeFrameBindGroups.get(batch.probeData) : this.puddleMaskFrameBindGroup;
      if (kind === 'wmir') return batch.probeData ? this.waterMirrorProbeFrameBindGroups.get(batch.probeData) : this.waterMirrorFrameBindGroup;
    }
    return batch.probeData ? this.probeFrameBindGroups.get(batch.probeData) : this.frameBindGroup;
  },

  ensureLitPipeline(batch, blendMode, { mirror = false, colorFormat = this.colorFormat, samples = this.samples } = {}) {
    const waterVariant = batch.water?.variant ?? 0;
    const waterRefract = !mirror && Boolean(batch.water?.refractive);
    const wet = this.lighting.wetness > 0;
    const { puddles, puddleMask, waterReflect, kind: frameLayoutKey } = frameKindFor(this, batch, mirror);
    const toonDefault = this.toonDefault ?? 0;
    const baseKey = blendMode === 'cutout' ? batch.cutoutPipelineKey : blendMode === 'opaque' ? batch.opaquePipelineKey : batch.blendPipelineKey;
    const sampleTag = mirror ? `:m${colorFormat}` : '';
    const key = `${baseKey}${waterRefract ? ':wrefr' : ''}${wet ? ':wet' : ''}${puddles ? (puddleMask ? ':pmask' : ':pud') : ''}${waterReflect ? ':wref' : ''}${mirror ? ':mclip' : ''}${batch.groundDetail ? ':ground' : ''}${toonDefault > 0 ? `:toon${toonDefault}` : ''}${sampleTag}`;
    const cached = this.pipelines.litPipelines.get(key);
    if (cached) return { key, pipeline: cached };
    const frameLayout = frameLayoutKey === 'pmask'
      ? this.layouts.puddleMaskFrameLayout
      : frameLayoutKey === 'wmir'
        ? this.layouts.waterMirrorFrameLayout
        : this.layouts.frameBindGroupLayout;
    const wetnessShader = puddles ? puddleShaderParts({ hasMask: puddleMask, hasWaterReflection: waterReflect }) : null;
    const waterMirror = (waterReflect || mirror)
      ? this.waterReflectionModule.waterMirrorShaderParts({ waterReflect, mirrorClip: mirror, lightShading: this.shading === 'light' })
      : null;
    const pipeline = getOrCreateWebGpuLitPipeline(this.device, this.pipelines, this.layouts, {
      lightShading: this.shading === 'light',
      frontFace: batch.frontFace,
      cullMode: batch.cullMode,
      blendMode,
      deformed: batch.deformed,
      hasBaseMap: batch.hasBaseMap,
      height: batch.hasHeight ? this.heightShader : null,
      groundDetail: batch.groundDetail,
      detail: batch.hasDetail,
      wetness: wet,
      puddles,
      puddleMask,
      wetnessShader,
      waterReflect,
      mirrorClip: mirror,
      waterMirror,
      tangents: batch.hasTangents,
      vertexColors: batch.hasVertexColors,
      groundVisibility: batch.groundVisibility,
      wear: Boolean(batch.wear),
      surfaceCover: batch.surfaceCover,
      layers: batch.layers,
      splat: batch.splat,
      splatModule: this.splatModule,
      irradianceGrid: batch.hasIrradianceGrid,
      litMaterialLayout: batch.litMaterialLayout,
      lightMap: batch.hasLightMap,
      retro: batch.retro,
      hair: batch.hair,
      canopy: batch.canopy,
      toonDefault,
      snippet: batch.snippet?.shaderParts ?? null,
      colorFormat,
      depthFormat: this.depthFormat,
      samples,
      viewTransform: this.viewTransform,
      cascades: this.cascadeShader,
      waterVariant,
      waterRefract,
      waterModule: this.waterModule,
      compositeMode: batch.compositeMode,
      clip: this.clip.enabled,
      reversedDepth: this.reversedDepth,
      frameLayout,
      frameLayoutKey,
      sampleTag,
    });
    return { key, pipeline };
  },

  ensureMirrorLitPipeline(batch, colorFormat) {
    return this.ensureLitPipeline(batch, 'opaque', { mirror: true, colorFormat, samples: 1 });
  },

  resolveShadowPipeline(batch, maskMode, deformedShadows) {
    if (batch.snippet?.hasMaterialHook) {
      return this.materialSnippetModule.getOrCreateSnippetShadowPipeline(this.device, this.pipelines, this.layouts, { snippet: batch.snippet, deformed: batch.deformed, canopy: batch.canopy, depthBias: this.depthBias, depthBiasSlopeScale: this.depthBiasSlopeScale, clip: this.clip.enabled });
    }
    return getOrCreateWebGpuShadowPipeline(this.device, this.pipelines, this.layouts, { maskMode, deformed: batch.deformed, canopy: batch.canopy, deformedShadows, depthBias: this.depthBias, depthBiasSlopeScale: this.depthBiasSlopeScale, clip: this.clip.enabled });
  },

  resolveTintShadowPipeline(batch, deformedShadows) {
    if (batch.snippet?.hasMaterialHook) {
      return this.materialSnippetModule.getOrCreateSnippetTintShadowPipeline(this.device, this.pipelines, this.layouts, { snippet: batch.snippet, deformed: batch.deformed, clip: this.clip.enabled });
    }
    return batch.deformed ? deformedShadows.tintShadowPipeline : this.tintShadowPipeline;
  },

  attachWebGpuWaterReflection(surface, options) {
    if (!this.waterReflectionModule) {
      throw new TypeError('WebGPUGlazeRenderer: attachWaterReflection needs the water reflection module. Build the renderer with applyWaterReflection/flagWetMirrorParts and WebGPUGlazeRenderer.create.');
    }
    return this.waterReflectionModule.attachWebGpuWaterReflection(this, surface, options);
  },

  recordWaterMirrorFrame(frame, environment) {
    return this.waterReflectionModule.recordWebGpuMirrorFrame(this, frame, environment);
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

  installWebGpuRain(support = { resolve: resolveRain, sampleIntensity: sampleRainIntensity }) {
    if (!this.rainSupport) this.rainSupport = support;
    return this;
  },

  prepareRainFrame(frame, environment) {
    return prepareWebGpuRainFrame(frame, environment);
  },

  recordWebGpuRain(pass, frame, rainFrame, blendState) {
    this.rain ??= new WebGpuRain(this);
    this.rain.record(pass, frame, rainFrame, blendState);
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
      if (postTarget?.present) totalDraws += postTarget.present(encoder);
    }
    this.device.queue.submit([encoder.finish()]);
    this.stats.drawCalls = totalDraws;
    this.stats.trianglesDrawn = trianglesDrawn;
  },

  setFogField(field) {
    if (field === null) {
      this.fogFieldOverride = null;
      this.fogFieldDirty = true;
      return;
    }
    this.fogFieldOverride = this.volumeFogModule ? this.volumeFogModule.validateFogField(field) : field;
    this.fogFieldDirty = true;
  },

  prepareWebGpuVolumes(frame, environment) {
    const requested = Boolean(
      frame.volumeExplosion
      || this.fogFieldOverride
      || (environment.volumeFog?.density ?? 0) > 0
      || (environment.volumeFog !== undefined && environment.volumeFog !== null && typeof environment.volumeFog !== 'object')
      || (environment.localVolumes !== undefined && (!Array.isArray(environment.localVolumes) || environment.localVolumes.length > 0)),
    );
    if (!requested) {
      if (this.volumeShadowWanted) {
        this.volumeShadowWanted = false;
        if (this.cascades) this.shadowsDirty = true;
      }
      return null;
    }
    if (!this.hdr || this.benchmark) {
      if ((environment.volumeFog?.density ?? 0) > 0 || this.fogFieldOverride) {
        throw new Error('Volume fog requires depth:true, active HDR and an opaque canvas');
      }
      if (Array.isArray(environment.localVolumes) && environment.localVolumes.length > 0) {
        throw new Error('Local volumes require depth:true, active HDR and an opaque canvas');
      }
      if (frame.volumeExplosion) {
        throw new Error('Volume explosion needs the WebGPU renderer opened with hdr: true. Pass hdr: true or draw this scene with WebGL2.');
      }
    }
    if (!this.volumeFogModule) {
      throw new TypeError('WebGPUGlazeRenderer: volumeFog, localVolumes and volumeExplosion need the volume fog module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    }
    this.volumeFog ??= new this.volumeFogModule.WebGpuVolumeFog(this);
    const volumeFrame = this.volumeFog.prepareFrame(frame, environment);
    if (volumeFrame.volumeShadowWanted !== this.volumeShadowWanted) {
      this.volumeShadowWanted = volumeFrame.volumeShadowWanted;
      if (this.cascades) this.shadowsDirty = true;
    }
    return volumeFrame;
  },

  recordWebGpuVolumeEmissionMask(encoder, frame, environment, pixelsPerUnit) {
    const passes = ensureWebGpuPassSupport(this);
    const { drawCalls } = passes.recordDraws(
      encoder,
      WEBGPU_RENDER_PASS_MODES.emission,
      'emission',
      { ...frame, pass: 'emission', passFloat: true, emissionMaskPass: true },
      environment,
      pixelsPerUnit,
    );
    this.volumeFog.localEmissionMaskReady = true;
    return drawCalls;
  },

  volumeDestinationView(postState) {
    if (postState?.preBloomVolumes && !this.postStages.length) {
      return this.volumeFog.ensurePreBloomSceneTarget(this.targetWidth, this.targetHeight);
    }
    return this.hdrResolveView;
  },

  recordWebGpuPreBloomVolumes(encoder, frame, environment, volumeFrame, postState, width, height) {
    let drawCalls = 0;
    if (volumeFrame.hasMeshVolumes) {
      drawCalls += this.volumeFog.recordMeshVolumes(encoder, frame, width, height);
    }
    if (postState.preBloomVolumes) {
      if (this.postStages.length) {
        drawCalls += this.volumeFog.blitToPreBloom(encoder, this.hdrResolveView, width, height);
      }
      drawCalls += this.volumeFog.recordPreBloom(encoder, frame, environment, width, height);
    }
    return drawCalls;
  },

  recordWebGpuPostVolumes(encoder, frame, effects, environment, volumeFrame, postState, width, height, postTarget) {
    let drawCalls = 0;
    let postBindGroup = null;
    if (postState.postVolumes) {
      const result = this.volumeFog.recordPostVolumes(encoder, frame, effects, environment, volumeFrame, postState, width, height);
      drawCalls += result.drawCalls;
      postBindGroup = result.postBindGroup;
    }
    let explosionPipeline = null;
    let explosionBindGroup = null;
    if (volumeFrame.hasExplosion) {
      const explosionFormat = postTarget?.format ?? (postTarget?.pipeline ? 'rgba16float' : this.backend.format);
      const explosion = this.volumeFog.explosionPassOptions(frame, explosionFormat);
      explosionPipeline = explosion.explosionPipeline;
      explosionBindGroup = explosion.explosionBindGroup;
    }
    const volumePost = postBindGroup || explosionPipeline
      ? { postBindGroup, explosionPipeline, explosionBindGroup }
      : null;
    return { drawCalls, volumePost };
  },

  recordWebGpuMotionBlur(encoder, frame, effects, environment, width, height, pixelsPerUnit, destinationView = this.hdrResolveView) {
    if (isObjectMotionBlurActive(effects, frame)) {
      const passes = ensureWebGpuPassSupport(this);
      const { view: objectIdsView, drawCalls } = passes.ensureObjectIdViewForMotionBlur(encoder, environment, pixelsPerUnit);
      const previousViewProjection = frame.previousCamera
        ? previousViewProjectionOf(frame, width / height, this.world)
        : this.viewProjection;
      return drawCalls + this.motionBlur.recordWithObjects(encoder, destinationView, {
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
    return this.motionBlur.record(encoder, destinationView, camera);
  },

  preparePostTargets(effects, frame, volumeFrame = null) {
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
    const preBloomVolumes = Boolean(volumeFrame?.emissiveLocal && bloomActive);
    const postVolumes = Boolean(volumeFrame && (volumeFrame.hasVolumeFog || (volumeFrame.hasLocalVolumes && !preBloomVolumes)));
    return {
      bloomActive,
      depthOfFieldActive,
      motionBlurActive,
      ambientOcclusionActive,
      preBloomVolumes,
      postVolumes,
      keepDepth: this.depth || depthOfFieldActive || motionBlurActive || ambientOcclusionActive || Boolean(volumeFrame?.needsDepth) || webGpuPostStagesNeedDepth(this, frame),
    };
  },

  releasePostTargets() {
    this.bloomChain?.dispose();
    this.depthOfField?.dispose();
    this.motionBlur?.dispose();
    this.ambientOcclusion?.dispose();
    this.floatOutput?.dispose?.();
    this.depthReadback?.dispose?.();
    this.webGpuPasses?.releaseTargets?.();
    this.volumeFog?.releaseTargets?.();
    releaseWebGpuPostStageTargets(this);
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
