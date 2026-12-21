import { attachWearMasks } from './glaze-webgpu-wear.js';
import { batchExtraUniforms, batchSnippetOffsetFloats, layerFeatureFlags } from './glaze-webgpu-layers.js';
import { depthLayerOf, flushOrderOf, frameFlushes } from './depth-layer.js';
import { uploadCrowdPoses } from './glaze-webgpu-crowd-pose.js';
import { WebGpuDepthLayers } from './glaze-webgpu-depth-layers.js';
import { webGpuDepthRefusal, withDepthMode } from './glaze-webgpu-support.js';
import { rankedLevel, updateWaterRanks, writeReversedViewProjection } from './glaze-webgpu-flush.js';
import { writeLightProfiles } from './glaze-webgpu-light-profiles.js';
import { usesGroundDetail } from './glaze-webgpu-ground-detail.js';
import { mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';
import { clearColourFor, resolveBackground } from './clear-colour.js';
import { DEFAULT_SUN_ANGULAR_RADIUS } from './environment-shading.js';
import { fittedFogDensity } from './fog-fit.js';
import { CLIP_BINDING, WebGpuClipPlanes } from './glaze-webgpu-clip-planes.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { drawBlendCutouts, sortBlendRuns } from './glaze-webgpu-blend-pass.js';
import { webGpuMemoryReport } from './glaze-webgpu-memory.js';
import { WebGpuShadowLevels, castsShadowByDefault, compositeModeOf, createSunShadowResources, ensureTintShadowTargets, shadowPartKey, shadowStateOf } from './glaze-webgpu-shadow-parts.js';
import { createFallbackWebGpuEnvironment, createWebGpuEnvironmentResources } from './glaze-webgpu-environment.js';
import { loadWebGpuGlassModule, requireWebGpuGlassModule, webGpuBatchShadowFlags, webGpuGlassBatchKey } from './glaze-webgpu-glass.js';
import { recordTranslucentDraws, translucentBlendMode } from './glaze-webgpu-translucent.js';
import { createWebGpuBatchDeformation, createWebGpuDeformationDefaults, disposeWebGpuDeformationDefaults, updateWebGpuBatchDeformation } from './glaze-webgpu-deformation.js';
import { createWebGpuBasePipelines, createWebGpuBindGroupLayouts, createWebGpuGpuTimer, ensureWebGpuDeformedShadowPipelines, litPipelineKey } from './glaze-webgpu-pipelines.js';
import { ASSEMBLY_INSTANCE_OFFSET, WEBGPU_INSTANCE_FLOATS, alignBytes4, groundPartFor, createBufferWithData, createSolidWhiteFloat16Texture, createSolidWhiteTexture, ensureFloat32Buffer, ensureUint32Indices, gpuBufferUsageFlags, gpuTextureUsageFlags, isMirroredMatrix, packWebGpuInstance, uploadBaseMapTexture } from './glaze-webgpu-resources.js';
import { MATERIAL_MAP_COUNT, MATERIAL_MAP_PARAMETER_FLOATS, uploadMaterialMapTexture } from './glaze-webgpu-material-maps.js';
import { attachLightUvs } from './glaze-webgpu-light-map.js';
import { createMaterialBindGroup, heightShaderFor, loadHeightModule, materialBatchKey, materialBinding } from './glaze-webgpu-material-resources.js';
import { attachSkyVisibility } from './glaze-webgpu-sky-visibility.js';
import { attachVertexColors, hasVertexAlphaChannel, hasVertexColorStream } from './glaze-webgpu-vertex-colors.js';
import { updateWebGpuPartVertices, uploadLiveGeometry } from './glaze-webgpu-live-geometry.js';
import { isLiveGeometry } from './live-geometry.js';
import { attachTangentCodes, drawsSuppliedTangents, litVertexStreams } from './glaze-webgpu-tangents.js';
import { PROBE_BINDING, PROBE_UNIFORM_BYTES, probeMapOf } from './glaze-webgpu-probe-wgsl.js';
import { LOCAL_SHADOW_ATLAS_BINDING, LOCAL_SHADOW_UNIFORM_BINDING, WebGpuLocalShadows, prepareLocalShadows, recordLocalShadows, syncAreaLightShadowCasters } from './glaze-webgpu-local-shadows.js';
import { retroKeyOf, retroModeOf, writeTagAndDeformUniforms } from './glaze-webgpu-tags.js';
import { canopyBatchState, canopyModeOf, swayCullMargin, syncWindState } from './glaze-webgpu-foliage.js';
import { writeLocalLights } from './glaze-webgpu-area-lights.js';
import { FRAME_UNIFORM_BYTES, FRAME_UNIFORM_FLOATS, FRAME_UNIFORM_OFFSETS } from './glaze-webgpu-shaders.js';
import { createLightingState, updateLightingState } from './lighting.js';
import { boundsGrownByParts, fittedNearPlane, sceneBoundsOfParts } from './near-plane-fit.js';
import { DEFAULT_LOD_PIXEL_ERROR, InstanceSelection, extractFrustumPlanes, geometryBoundingSphere, samplesForDensity, selectInstances } from './render-culling.js';
import { fitWorldShadowView, resolveShadowLight, shadowBiasPerSlope, sunShadowMapSize, writeShadowLightMatrix } from './shadow-light.js';
import { fitStudioShadowView } from './studio-shadow-fit.js';
import { TranslucentOrder } from './translucent-order.js';
import { VIEW_TRANSFORM_NAMES } from './view-transform-names.js';
import { resolveEffects } from './effects.js';
import { postTargetMethods } from './glaze-webgpu-post-targets.js';
import { loadWebGpuPassModules } from './glaze-webgpu-installed-passes.js';
import { recordWebGpuPostPass } from './glaze-webgpu-post-pass.js';
import { POST_UNIFORM_BYTES, POST_UNIFORM_FLOATS } from './glaze-webgpu-post.js';

const DEFAULT_MSAA_SAMPLES = 4;
const DEFAULT_SHADOW_DEPTH_BIAS = 1;
const DEFAULT_SHADOW_SLOPE_BIAS = 1;
const TINT_SHADOW_MAP_SIZE = 1024;
const DEFAULT_DEPTH_FORMAT = 'depth24plus';
export { layerPlan } from './glaze-webgpu-layer-plan.js';
export { supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from './glaze-webgpu-support.js';
import { WebGPUGlazeBackend } from './glaze-webgpu-canvas-backend.js';
export { WebGPUGlazeBackend, createPreferredGlazeBackend, createWebGpuGlazeBackend } from './glaze-webgpu-canvas-backend.js';

// The object ID pass loads on the first read, so scenes that never ask for ids do not carry its pipeline (#4364).
let objectIdModule = null;
function loadObjectIdModule() {
  objectIdModule ??= import('./glaze-webgpu-object-id.js');
  return objectIdModule;
}

// The byte size of the cascade uniform block (CASCADE_UNIFORM_FLOATS in src/glaze-webgpu-cascades.js), which a renderer
// without cascades still binds, empty, so it never loads that module.
export const CASCADE_UNIFORM_BYTES = 352;

/** `shadowCascades` is the object createCascadedShadows returns: the WebGPU renderer reuses its slice fit. */
function requireCascades(cascades) {
  if (cascades === null) return null;
  if (typeof cascades?.fitToCamera !== 'function' || !(cascades.matrices instanceof Float32Array)) {
    throw new TypeError('shadowCascades must be the object createCascadedShadows({ count }) returns, or null for the single sun map.');
  }
  return cascades;
}

const isWaterTagged = part => part?.material?.tag === 'water';
const waterKeyOf = (waterModule, part) => waterModule?.waterBatchKey(part) ?? (isWaterTagged(part) ? 'water' : 0);
// The floor casts no sun shadow, and water only when asked: it dims the sun beneath itself (castsShadow, src/renderer.js).
export const castsWebGpuShadow = part => part.material?.tag !== 'floor' && (isWaterTagged(part) ? part.castShadow === true : castsShadowByDefault(part));

/** WebGPU Glaze renderer supporting opaque/mask/blend PBR, HDRI IBL, compact HDR post, shadows, culling, LODs and deformation (#901). */
export class WebGPUGlazeRenderer {
  /**
   * Use WebGPUGlazeRenderer.create, which loads the cascade module when `options.shadowCascades` is set. A caller that
   * constructs the renderer itself with cascades passes that module, `await import('./glaze-webgpu-cascades.js')`.
   */
  constructor(backend, parts, options = {}, { cascadeModule = null, probeModule = null, heightModule = null, waterModule = null, waterReflectionModule = null, splatModule = null, glassModule = null, volumeFogModule = null, benchmarkModule = null, crowdFeedbackModule = null, materialSnippetModule = null, passModules = null } = {}) {
    this.backend = backend;
    this.device = backend.device;
    this.gpu = backend.gpu;
    this.canvas = backend.canvas;
    this.benchmark = Boolean(options.benchmark);
    if (this.benchmark && !benchmarkModule) throw new TypeError('WebGPUGlazeRenderer: benchmark mode needs the benchmark module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    this.benchmarkModule = this.benchmark ? benchmarkModule : null;
    if (options.resolveCoplanar && typeof options.resolveCoplanar !== 'function') throw new TypeError('resolveCoplanar is resolveFlushParts from crucible/addons/coplanar-overlap.');
    if (options.resolveCoplanar && !this.benchmark) options.resolveCoplanar(parts);
    const depthReason = this.benchmark ? null : webGpuDepthRefusal(parts, frameFlushes.get(parts)?.mode);
    if (depthReason) throw new Error(depthReason);
    this.maxAnisotropy = options.maxAnisotropy;
    this.world = Boolean(options.world);
    this.ground = options.ground ?? true;
    this.hdr = Boolean(options.hdr && !this.benchmark);
    this.reversedDepth = Boolean(!this.benchmark && options.reversedDepth !== false);
    this.initPostOptions(options, passModules);
    this.compactColor = options.compactColor ?? true;
    this.culling = options.culling ?? true;
    const { lodPixelError = DEFAULT_LOD_PIXEL_ERROR } = options;
    if (typeof lodPixelError !== 'number' || !(lodPixelError >= 0)) throw new TypeError(`lodPixelError must be a number of 0 or more pixels, got ${lodPixelError}.`);
    this.lodPixelError = lodPixelError;
    this.shading = options.shading ?? 'full';
    if (!['full', 'light'].includes(this.shading)) throw new RangeError('shading must be one of full, light.');
    // Light caps samples at two. WebGPU exposes only one and four, so only one fits.
    this.baseSamples = this.shading === 'light' ? 1 : Math.max(1, options.samples ?? DEFAULT_MSAA_SAMPLES);
    this.denseSamples = options.denseSamples;
    if (this.denseSamples != null && ![1, 4].includes(this.denseSamples)) throw new RangeError('WebGPU denseSamples must be 1, 4 or null.');
    this.capabilities = { hdr: this.hdr, hdrRequested: Boolean(options.hdr), hdrFallbackReason: options.hdr && !this.hdr && this.benchmark ? 'HDR is disabled in benchmark mode' : null, samples: this.baseSamples, reversedDepth: this.reversedDepth };
    this.environment = options.environment ?? {};
    this.shadowBounds = options.shadowBounds ?? {};
    this.shadowCascades = this.benchmark ? null : requireCascades(options.shadowCascades ?? null);
    if (this.shadowCascades && !cascadeModule) throw new TypeError('WebGPUGlazeRenderer: shadowCascades needs the cascade module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    this.cascadeModule = this.shadowCascades ? cascadeModule : null;
    this.cascadeShader = this.cascadeModule?.cascadeShaderSource() ?? null;
    if (!this.benchmark && parts.some(part => probeMapOf(part)) && !probeModule) throw new TypeError('WebGPUGlazeRenderer: parts with an environmentProbe need the probe module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    this.probeModule = this.benchmark ? null : probeModule;
    if (!this.benchmark && parts.some(isWaterTagged) && !waterModule) throw new TypeError('WebGPUGlazeRenderer: water parts need the water module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    this.waterModule = this.benchmark ? null : waterModule;
    this.waterReflectionModule = this.benchmark ? null : waterReflectionModule;
    this.hasBlendedWater = Boolean(this.waterModule?.hasBlendedWater?.(parts));
    if (!this.benchmark && parts.some(part => part.material?.layers) && !splatModule) throw new TypeError('WebGPUGlazeRenderer: splat parts need the splat module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    this.splatModule = this.benchmark ? null : splatModule;
    this.crowdFeedbackFactory = crowdFeedbackModule?.crowdFeedback ?? null;
    this.hasCrowd = parts.some(part => Boolean(part?.crowd));
    this.heightShader = this.benchmark ? null : heightShaderFor(parts, heightModule);
    this.glassModule = this.benchmark ? null : requireWebGpuGlassModule(parts, glassModule);
    if (!this.benchmark && parts.some(part => part.material?.snippet) && !materialSnippetModule) throw new TypeError('WebGPUGlazeRenderer: material snippets need the snippet module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    this.materialSnippetModule = this.benchmark ? null : materialSnippetModule;
    this.volumeFogModule = this.benchmark ? null : volumeFogModule;
    // The cascade fit reads these WebGL2 renderer fields: the sun it follows, the camera's forward axis and the receivers' box.
    this.activeLightDirection = [...(this.environment.lightDirection ?? [-3, 6, 4])];
    this.viewForward = [0, 0, -1];
    this.receiverBox = undefined;
    this.tintView = null;
    this.background = options.background ? resolveBackground(options.background) : null;
    this.transparent = Boolean(options.transparent);
    this.viewTransform = options.viewTransform ?? 'aces';
    if (!VIEW_TRANSFORM_NAMES.includes(this.viewTransform)) {
      throw new RangeError(`viewTransform must be one of ${VIEW_TRANSFORM_NAMES.join(', ')}.`);
    }
    this.pixelRatio = options.pixelRatio ?? 1.5;
    this.batching = options.batching !== false;

    const compactSupported = Boolean(this.device.features?.has?.('rg11b10ufloat-renderable'));
    this.hdrColorFormat = this.hdr && !this.transparent && !this.hasBlendedWater && this.compactColor !== false && compactSupported
      ? 'rg11b10ufloat'
      : 'rgba16float';
    this.colorFormat = this.hdr ? this.hdrColorFormat : this.backend.format;
    this.depthFormat = DEFAULT_DEPTH_FORMAT;

    this.groundPart = groundPartFor(this.ground, this.world, parts);
    this.frameFlush = frameFlushes.get(parts);
    this.memoryBudgetMiB = options.memoryBudgetMiB;
    this.sceneParts = this.groundPart ? [...parts, this.groundPart] : [...parts];
    this.fitParts = [...parts];
    // A world scene that sets no fogDensity gets the density fitted to its size, as in the WebGL2 renderer.
    this.fittedFogDensity = this.world ? fittedFogDensity(parts) : undefined;
    this.fitBounds = undefined;
    this.lighting = createLightingState();
    this.view = mat4.create();
    this.projection = mat4.create();
    this.viewProjection = mat4.create();
    this.rasterProjection = mat4.create();
    this.rasterViewProjection = mat4.create();
    this.inverseViewProjection = mat4.create();
    this.inverseProjectionScratch = mat4.create();
    this.lightProjection = mat4.create();
    this.frustumPlanes = new Float32Array(24);
    this.translucentOrder = new TranslucentOrder(WEBGPU_INSTANCE_FLOATS);
    this.blendBatches = [];
    this.blendBatchCursors = new Uint32Array(0);
    this.frameUniformFloats = new Float32Array(FRAME_UNIFORM_FLOATS + (this.shading === 'light' ? 16 : 0));
    this.frameUniformUintView = new Uint32Array(this.frameUniformFloats.buffer);
    this.clip = new WebGpuClipPlanes(this.device, options, parts);
    this.shadowsDirty = true;
    this.assemblyAmount = 0;
    this.cachedShadowKey = null;
    this.cachedShadowBias = 0;
    this.gpuTimer = options.gpuTimestamps ? createWebGpuGpuTimer(this.device) : null;
    this.disposed = false;
    this.stats = { drawCalls: 0, trianglesDrawn: 0, geometryBytes: 0, textureBytes: 0, gpuTimeMs: null, backend: 'webgpu', gpu: backend.gpu };

    this.initializeResources();
  }

  static async create(canvas, parts, options = {}) {
    const benchmark = Boolean(options.benchmark);
    if (!benchmark) options = await withDepthMode(parts, options);
    const benchmarkModule = benchmark ? await import('./glaze-webgpu-benchmark.js') : null;
    const cascadeModule = !benchmark && requireCascades(options.shadowCascades ?? null) ? await import('./glaze-webgpu-cascades.js') : null;
    const probeModule = !benchmark && parts.some(part => probeMapOf(part)) ? await import('./glaze-webgpu-probes.js') : null;
    const heightModule = benchmark ? null : await loadHeightModule(parts);
    const waterModule = !benchmark && parts.some(isWaterTagged) ? await import('./glaze-webgpu-water.js') : null;
    const waterReflectionModule = !benchmark && parts.some(part => part?.material?.waterReflection === true) ? await import('./glaze-webgpu-water-reflection.js') : null;
    const splatModule = !benchmark && parts.some(part => part.material?.layers) ? await import('./glaze-webgpu-splat.js') : null;
    const volumeFogModule = !benchmark && options.hdr ? await import('./glaze-webgpu-volume-fog.js') : null;
    const crowdFeedbackModule = !benchmark && parts.some(part => Boolean(part?.crowd)) && !options.resolveCoplanar ? await import('./flush-crowd-feedback.js') : null;
    const materialSnippetModule = !benchmark && parts.some(part => part.material?.snippet) ? await import('./glaze-webgpu-material-snippet.js') : null;
    const passModules = benchmark ? null : await loadWebGpuPassModules(parts, options);
    const backend = await WebGPUGlazeBackend.create(canvas, { transparent: Boolean(options.transparent) });
    return new WebGPUGlazeRenderer(backend, parts, options, { cascadeModule, probeModule, heightModule, waterModule, waterReflectionModule, splatModule, glassModule: benchmark ? null : await loadWebGpuGlassModule(parts), volumeFogModule, benchmarkModule, crowdFeedbackModule, materialSnippetModule, passModules });
  }

  initializeResources() {
    const device = this.device;
    const bufferUsage = gpuBufferUsageFlags();

    this.frameUniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-frame-uniforms',
      size: this.frameUniformFloats.byteLength,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    if (this.hdr) {
      this.postUniformBuffer = device.createBuffer({
        label: 'glaze-webgpu-post-uniforms',
        size: POST_UNIFORM_BYTES,
        usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
      });
      this.postUniformScratch = new Float32Array(POST_UNIFORM_FLOATS);
      this.fallbackBloomTexture = createSolidWhiteFloat16Texture(device, 'glaze-webgpu-bloom-fallback');
      this.bloomChain = null;
    }

    this.layouts = createWebGpuBindGroupLayouts(device, { hdr: this.hdr });
    if (this.waterModule) this.layouts.waterInstanceBindGroupLayout = this.waterModule.createWaterInstanceLayout(device);
    this.createCascadeResources();
    this.localShadows = new WebGpuLocalShadows(device, { frameUniformBytes: this.frameUniformFloats.byteLength, shadowFrameBindGroupLayout: this.layouts.shadowFrameBindGroupLayout });
    this.deformDefaults = createWebGpuDeformationDefaults(device);

    this.baseSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
    this.postSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.whiteTexture = createSolidWhiteTexture(device);
    this.defaultMaterialParameters = createBufferWithData(device, new Float32Array(MATERIAL_MAP_PARAMETER_FLOATS), gpuBufferUsageFlags().UNIFORM, 'glaze-webgpu-default-material-maps');
    this.defaultMaterialBindGroup = createMaterialBindGroup(this, Array(MATERIAL_MAP_COUNT).fill(null), this.defaultMaterialParameters);

    this.fallbackEnvironment = createFallbackWebGpuEnvironment(device);
    this.activeEnvironment = this.fallbackEnvironment;
    this.environmentResources = null;
    this.fallbackTintTexture = createSolidWhiteFloat16Texture(device, 'glaze-webgpu-tint-fallback');
    this.fallbackTintTextureView = this.fallbackTintTexture.createView();
    this.tintShadowTexture = null;
    this.tintShadowTextureView = null;
    this.tintShadowPipeline = null;

    this.createColorDepthTargets(Math.max(1, this.canvas.width || 300), Math.max(1, this.canvas.height || 150));
    if (this.defaultLook !== null) this.syncLook(this.defaultLook);
    this.buildBatches();
    this.createProbeResources();

    this.shadowMapSize = this.computeShadowMapSize();
    this.createShadowResources(this.shadowMapSize);
    if (this.hasTintedCasters) this.ensureTintShadowResources();
    this.ensureEnvironment(this.environment.map ?? null);
    this.rebuildFrameBindGroups();
    this.shadowFrameBindGroup = device.createBindGroup({
      layout: this.layouts.shadowFrameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });
    this.skyFrameBindGroup = device.createBindGroup({
      layout: this.layouts.skyFrameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });
    this.installInitialPasses();
  }

  ensureEnvironment(map) {
    if (!map) {
      this.activeEnvironment = this.fallbackEnvironment;
      return false;
    }
    if (
      this.environmentResources
      && this.environmentResources.data === map.data
      && this.environmentResources.irradianceSource === map.irradianceSource
    ) {
      if (this.activeEnvironment !== this.environmentResources) {
        this.activeEnvironment = this.environmentResources;
        return true;
      }
      return false;
    }
    this.environmentResources?.dispose();
    this.environmentResources = createWebGpuEnvironmentResources(this.device, map);
    this.activeEnvironment = this.environmentResources;
    return true;
  }

  /** The slice array of `shadowCascades`, or a one-texel array and an empty block that fill frame bindings 8 and 9 without them. */
  createCascadeResources() {
    if (this.shadowCascades) {
      this.cascades = new this.cascadeModule.WebGpuCascades(this.device, this.shadowCascades, {
        frameUniformBytes: FRAME_UNIFORM_BYTES,
        shadowFrameBindGroupLayout: this.layouts.shadowFrameBindGroupLayout,
      });
      return;
    }
    this.cascades = null;
    const usage = gpuTextureUsageFlags();
    this.fallbackCascadeTexture = this.device.createTexture({
      label: 'glaze-webgpu-cascade-fallback',
      size: [1, 1, 1],
      format: 'depth32float',
      usage: usage.TEXTURE_BINDING | usage.RENDER_ATTACHMENT,
    });
    this.fallbackCascadeView = this.fallbackCascadeTexture.createView({ dimension: '2d-array', arrayLayerCount: 1 });
    this.fallbackCascadeUniforms = this.device.createBuffer({
      label: 'glaze-webgpu-cascade-fallback-uniforms',
      size: CASCADE_UNIFORM_BYTES,
      usage: gpuBufferUsageFlags().UNIFORM,
    });
  }

  /**
   * A block of zeros for the draws that have no reflection probe, and the prefiltered probes of the parts that have one. A probe
   * lights the specular term only, so its draws bind a frame bind group of their own (see rebuildFrameBindGroups).
   */
  createProbeResources() {
    this.noProbeUniforms = createBufferWithData(this.device, new Float32Array(PROBE_UNIFORM_BYTES / 4), gpuBufferUsageFlags().UNIFORM, 'glaze-webgpu-no-probe-uniforms', PROBE_UNIFORM_BYTES);
    this.probes = this.probeModule ? new this.probeModule.WebGpuProbes(this.device, this.sceneParts) : null;
    this.probeFrameBindGroups = new Map();
  }

  /** The frame bind group a batch draws with: extended when water reflection or puddles are active, probe's when present. */
  frameBindGroupFor(batch) {
    return this.frameBindGroupForBatch(batch);
  }

  rebuildFrameBindGroups() {
    const environment = this.activeEnvironment ?? this.fallbackEnvironment;
    const tintView = this.tintShadowTextureView ?? this.fallbackTintTextureView;
    const specularView = environment.specularView ?? environment.specularTexture.createView();
    const brdfView = environment.brdfView ?? environment.brdfTexture.createView();
    const frameBindGroupFor = (frameSpecularView, probeUniforms) => this.device.createBindGroup({
      layout: this.layouts.frameBindGroupLayout,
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
      ],
    });
    this.frameBindGroup = frameBindGroupFor(specularView, this.noProbeUniforms);
    // A probe replaces the specular texture of its batches; the lookup table and the irradiance grid stay the scene's.
    this.probeFrameBindGroups.clear();
    for (const entry of this.probes?.entries() ?? []) {
      this.probeFrameBindGroups.set(entry.probeMap.data, frameBindGroupFor(entry.specularView, entry.uniformBuffer));
    }
    this.tintFrameBindGroup = this.device.createBindGroup({
      layout: this.layouts.tintFrameBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: this.shadowTextureView },
        { binding: 2, resource: this.shadowSampler },
      ],
    });
    this.envBackgroundBindGroup = this.device.createBindGroup({
      layout: this.layouts.envBackgroundBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: specularView },
        { binding: 2, resource: environment.repeatSampler },
      ],
    });
    this.rebuildExtendedFrameBindGroups();
  }

  ensureTintShadowResources() {
    return ensureTintShadowTargets(this, TINT_SHADOW_MAP_SIZE);
  }

  createShadowResources(mapSize) {
    createSunShadowResources(this, mapSize);
  }

  // The attachment sample count is part of a WebGPU pipeline. A resize can cross the density threshold.
  configureSampleCount() {
    const samples = this.denseSamples == null ? this.baseSamples
      : samplesForDensity(this.fitParts, this.canvas, this.pixelRatio, this.baseSamples, this.denseSamples);
    if (samples === this.samples) return;
    this.samples = samples;
    this.capabilities.samples = samples;
    this.pipelines = createWebGpuBasePipelines(this.device, this.layouts, {
      colorFormat: this.colorFormat, swapFormat: this.backend.format, depthFormat: this.depthFormat, samples: this.samples,
      hdr: this.hdr, transparent: this.transparent, viewTransform: this.viewTransform, reversedDepth: this.reversedDepth,
      depthBias: DEFAULT_SHADOW_DEPTH_BIAS, depthBiasSlopeScale: DEFAULT_SHADOW_SLOPE_BIAS, clip: this.clip.enabled,
    });
  }

  createColorDepthTargets(width, height) {
    this.configureSampleCount();
    const device = this.device;
    const usage = gpuTextureUsageFlags();
    this.msaaColorTexture?.destroy?.();
    this.msaaDepthTexture?.destroy?.();
    this.hdrResolveTexture?.destroy?.();
    this.releasePostTargets();
    this.targetWidth = width;
    this.targetHeight = height;

    if (this.samples > 1) {
      this.msaaColorTexture = device.createTexture({
        label: 'glaze-webgpu-msaa-color',
        size: [width, height, 1],
        sampleCount: this.samples,
        format: this.colorFormat,
        usage: usage.RENDER_ATTACHMENT,
      });
      this.msaaColorView = this.msaaColorTexture.createView();
    } else {
      this.msaaColorTexture = null;
      this.msaaColorView = null;
    }
    this.msaaDepthTexture = device.createTexture({
      label: 'glaze-webgpu-msaa-depth',
      size: [width, height, 1],
      sampleCount: this.samples,
      format: this.depthFormat,
      // The depth of field pass reads this depth (#4361).
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.msaaDepthView = this.msaaDepthTexture.createView();

    if (this.hdr) {
      this.hdrResolveTexture = device.createTexture({
        label: 'glaze-webgpu-hdr-resolve',
        size: [width, height, 1],
        format: this.hdrColorFormat,
        usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING | (usage.COPY_SRC ?? 0x01) | (usage.COPY_DST ?? 0x02),
      });
      this.hdrResolveView = this.hdrResolveTexture.createView();
      device.queue.writeBuffer(this.postUniformBuffer, 0, new Float32Array([width, height, 0, 0]));
      this.postBindGroup = this.createPostBindGroup();
    } else {
      this.hdrResolveTexture = null;
      this.hdrResolveView = null;
      this.postBindGroup = null;
    }
  }

  buildBatches() {
    const device = this.device;
    const bufferUsage = gpuBufferUsageFlags();
    const groups = new Map();
    const geometryCache = new Map();
    const textureCache = new Map();
    this.gpuBuffers = [];
    this.gpuTextures = [];
    this.waterBodyUniformBuffer = null;
    let geometryBytes = 0;
    let textureBytes = 0;

    const getGeometryGpu = (geometry, order) => {
      let cached = geometryCache.get(order ?? geometry);
      if (cached) return cached;
      const vertexCount = Math.floor(geometry.positions.length / 3);
      const positions = ensureFloat32Buffer(geometry.positions, vertexCount, 3);
      const normals = ensureFloat32Buffer(geometry.normals, vertexCount, 3);
      const uvs = ensureFloat32Buffer(geometry.uvs, vertexCount, 2);
      const indices = ensureUint32Indices(order ?? geometry);
      const streamUsage = bufferUsage.VERTEX | (this.frameFlush?.mode || this.hasCrowd ? bufferUsage.STORAGE : 0);
      const positionBuffer = createBufferWithData(device, positions, streamUsage, 'glaze-webgpu-pos');
      const normalBuffer = createBufferWithData(device, normals, streamUsage, 'glaze-webgpu-norm');
      const uvBuffer = createBufferWithData(device, uvs, bufferUsage.VERTEX, 'glaze-webgpu-uv');
      const lightUvBuffer = geometry.lightUvs ? createBufferWithData(device, ensureFloat32Buffer(geometry.lightUvs, vertexCount, 2), bufferUsage.VERTEX, 'glaze-webgpu-light-uv') : null;
      const indexBuffer = createBufferWithData(device, indices, bufferUsage.INDEX, 'glaze-webgpu-idx');
      this.gpuBuffers.push(positionBuffer, normalBuffer, uvBuffer, indexBuffer, ...(lightUvBuffer ? [lightUvBuffer] : []));
      geometryBytes += positions.byteLength + normals.byteLength + uvs.byteLength + indices.byteLength;
      cached = { positionBuffer, normalBuffer, uvBuffer, lightUvBuffer, indexBuffer, indexCount: indices.length };
      geometryCache.set(order ?? geometry, cached);
      return cached;
    };

    const uploadMap = (descriptor, isNormalMap) => {
      if (!descriptor) return null;
      if (!textureCache.has(descriptor)) {
        const uploaded = uploadMaterialMapTexture(device, descriptor, { isNormalMap, maxAnisotropy: this.maxAnisotropy });
        if (uploaded) {
          this.gpuTextures.push(uploaded.texture);
          textureBytes += uploaded.bytes;
        }
        textureCache.set(descriptor, uploaded);
      }
      return textureCache.get(descriptor);
    };

    const getMaterialBindGroup = material => materialBinding(this, material, uploadMap, bufferUsage.UNIFORM);

    const ids = new Map();
    const idFor = (value) => {
      if (!value) return -1;
      let assigned = ids.get(value);
      if (assigned === undefined) {
        assigned = ids.size;
        ids.set(value, assigned);
      }
      return assigned;
    };

    for (let sceneIndex = 0; sceneIndex < this.sceneParts.length; sceneIndex++) {
      const part = this.sceneParts[sceneIndex];
      const mirrored = isMirroredMatrix(part.matrix);
      const floor = part.material?.tag === 'floor';
      const castShadow = castsWebGpuShadow(part);
      const doubleSided = Boolean(part.material?.doubleSided);
      const alphaMode = part.material?.alphaMode ?? 'opaque';
      const blendMode = translucentBlendMode(part.material);
      const mapKey = materialBatchKey(part.material, idFor);
      const lodKey = part.lods?.map(level => `${idFor(level.geometry)}:${level.error ?? 0}`).join('|') ?? '';
      const deformKey = `${part.crowd ? idFor(part) : 0},${idFor(part.skin)},${idFor(part.morph)}`;
      const probeMap = probeMapOf(part);
      // Water parts draw with their own look and uniforms, and every other part may lie under the water (src/glaze-webgpu-water.js).
      const key = `${idFor(part.geometry)},${idFor(flushOrderOf(part))},${depthLayerOf(part)},${lodKey},${mapKey},${deformKey},${idFor(probeMap?.data)},${alphaMode},${blendMode},${doubleSided ? 1 : 0},${mirrored ? 1 : 0},${castShadow ? 1 : 0},${floor ? 1 : 0},${shadowPartKey(part, idFor)},${idFor(part.clipPlanes)},${waterKeyOf(this.waterModule, part)},${webGpuGlassBatchKey(part.material)},${part.material?.throughGlass === true},${retroKeyOf(part.material)},${part.material?.tag === 'hair' ? 1 : 0},${canopyModeOf(part.material)},${part.material?.waterReflection ? 1 : 0},${idFor(part.material?.aovMap)},${idFor(part.material?.transmissionMap)}`;
      let list = groups.get(key);
      if (!list) {
        list = {
          geometry: part.geometry,
          lods: part.lods ?? [],
          material: part.material,
          skin: part.skin ?? null,
          morph: part.morph ?? null,
          alphaMode,
          blendMode,
          doubleSided,
          mirrored,
          castShadow,
          floor,
          probeData: probeMap?.data ?? null,
          waterVariant: this.waterModule?.waterVariantOf(part) ?? 0,
          waterKey: waterKeyOf(this.waterModule, part),
          parts: [],
          partIndices: [],
        };
        groups.set(key, list);
      }
      list.parts.push(part);
      list.partIndices.push(sceneIndex);
    }

    const deformCache = { influences: new Map(), palettes: new Map(), morphs: new Map(), buffers: this.gpuBuffers };
    this.batches = [];
    let blendBatchCount = 0;
    for (const group of groups.values()) {
      const levelZeroGpu = group.parts[0].crowd
        ? getGeometryGpu({ ...group.geometry })
        : rankedLevel(group.parts[0], getGeometryGpu);
      const extraLods = group.lods.filter(level => level?.geometry && level.geometry !== group.geometry && level.level !== 0);
      const levels = [levelZeroGpu, ...extraLods.map(level => getGeometryGpu(level.geometry))];
      const geometries = [group.geometry, ...extraLods.map(level => level.geometry)];
      const wear = group.material.wear ?? null;
      if (wear) geometryBytes += attachWearMasks(this, geometries, levels);
      const hasVertexColors = !group.parts[0].crowd && geometries.some(hasVertexColorStream);
      const hasVertexAlpha = !group.parts[0].crowd && geometries.some(hasVertexAlphaChannel);
      if (hasVertexColors) geometryBytes += attachVertexColors(this, geometries, levels, createBufferWithData, bufferUsage.VERTEX);
      const waterSurface = group.waterVariant === this.waterModule?.WATER_VARIANT.surface;
      const groundVisibility = !waterSurface && !wear && geometries.some(geometry => geometry.skyVisibility && !geometry.vertexOpacity);
      if (waterSurface || groundVisibility) geometryBytes += attachSkyVisibility(this, geometries, levels, createBufferWithData);
      const levelErrors = [0, ...extraLods.map(level => level.error ?? 0)];
      const bounds = geometryBoundingSphere(group.geometry);
      const { bindGroup: materialBindGroup, litMaterialBindGroup = null, litMaterialLayout = null, glassBindGroup, auxSource = null, hasMaterialMaps: hasBaseMap, hasColorMap, hasHeight, hasDetail = false, hasLightMap = false, hasIrradianceGrid = false, splat = false, splatBytes = 0 } = getMaterialBindGroup(group.material);
      textureBytes += splatBytes;
      if (hasLightMap) geometryBytes += attachLightUvs(this, geometries, levels, createBufferWithData, bufferUsage.VERTEX);
      const hasTangents = hasBaseMap && drawsSuppliedTangents(group);
      if (hasTangents) geometryBytes += attachTangentCodes(this, geometries, levels, createBufferWithData, bufferUsage.VERTEX);
      const deformed = Boolean(group.skin || group.morph);
      let deform = null;
      if (deformed) {
        const builtDeform = createWebGpuBatchDeformation(
          device,
          group.geometry,
          group.parts[0],
          this.deformDefaults,
          this.layouts.deformBindGroupLayout,
          deformCache,
        );
        geometryBytes += builtDeform.bytesAdded;
        deform = builtDeform.state;
      }
      const instanceCount = group.parts.length;
      const instanceData = new Float32Array(instanceCount * WEBGPU_INSTANCE_FLOATS);
      const identityIndices = new Uint32Array(instanceCount);
      for (let index = 0; index < instanceCount; index++) {
        packWebGpuInstance(instanceData, index, group.parts[index], hasColorMap);
        identityIndices[index] = index;
      }
      const instanceBuffer = createBufferWithData(device, instanceData, bufferUsage.STORAGE, 'glaze-webgpu-instances');
      const identityIndicesBuffer = createBufferWithData(device, identityIndices, bufferUsage.STORAGE, 'glaze-webgpu-identity-idx');
      const visibleIndicesData = new Uint32Array(instanceCount);
      const visibleIndicesBuffer = device.createBuffer({
        label: 'glaze-webgpu-visible-idx',
        size: alignBytes4(visibleIndicesData.byteLength),
        usage: bufferUsage.STORAGE | bufferUsage.COPY_DST,
      });
      geometryBytes += instanceData.byteLength + identityIndices.byteLength + visibleIndicesData.byteLength;
      this.gpuBuffers.push(instanceBuffer, identityIndicesBuffer, visibleIndicesBuffer);

      const clipBuffer = this.clip.createBatchBuffer(batchExtraUniforms(group.material));
      const snippet = this.materialSnippetModule?.createBatchSnippet(this, group.material, clipBuffer, batchSnippetOffsetFloats(group.material)) ?? null;
      const identityInstanceBindGroup = device.createBindGroup({
        layout: this.layouts.instanceBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: instanceBuffer } },
          { binding: 1, resource: { buffer: identityIndicesBuffer } },
          { binding: CLIP_BINDING, resource: { buffer: clipBuffer } },
        ],
      });
      const visibleInstanceBindGroup = device.createBindGroup({
        layout: this.layouts.instanceBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: instanceBuffer } },
          { binding: 1, resource: { buffer: visibleIndicesBuffer } },
          { binding: CLIP_BINDING, resource: { buffer: clipBuffer } },
        ],
      });

      const frontFace = group.mirrored ? 'cw' : 'ccw';
      const cullMode = group.doubleSided ? 'none' : 'back';
      if (group.blendMode !== 'opaque') blendBatchCount += 1;
      const first = group.parts[0];
      const shadowLevels = first.shadowLods
        ? new WebGpuShadowLevels(device, { part: first, deformed, alphaMode: group.alphaMode, instanceCount, instanceBuffer, clipBuffer, layout: this.layouts.instanceBindGroupLayout, getGeometryGpu, gpuBuffers: this.gpuBuffers })
        : null;
      geometryBytes += shadowLevels?.bytes ?? 0;
      const compositeMode = compositeModeOf(first);
      const retro = retroModeOf(group.material);
      const hair = group.material?.tag === 'hair';
      const surfaceCover = Boolean(group.material?.surfaceCover);
      const layers = layerFeatureFlags(group.material);
      const canopyState = canopyBatchState(this, group.material, geometries, levels, createBufferWithData, bufferUsage.VERTEX);
      geometryBytes += canopyState.bytes;
      const { canopy, swayReach } = canopyState;

      this.batches.push({
        ...levelZeroGpu,
        ...(canopyState.uvBuffer ? { uvBuffer: canopyState.uvBuffer } : {}),
        geometry: group.geometry,
        order: flushOrderOf(first),
        depthLayer: depthLayerOf(first),
        levels: canopyState.levels,
        levelGeometries: geometries,
        levelErrors,
        levelStarts: new Uint32Array(levels.length),
        bounds,
        sortCenter: bounds.center,
        selection: new InstanceSelection(instanceCount, levels.length),
        parts: group.parts,
        groundDetail: group.parts.some(usesGroundDetail),
        partIndices: group.partIndices,
        alphaMode: group.alphaMode,
        throughGlass: group.alphaMode === 'add' && first.material?.throughGlass === true,
        blendMode: group.blendMode,
        frontFace,
        cullMode,
        mirrored: group.mirrored,
        ...webGpuBatchShadowFlags(group),
        deformed,
        deform,
        floor: group.floor,
        shadowOnly: first.shadowOnly === true,
        shadowState: shadowStateOf(first),
        shadowLevels,
        compositeMode,
        clipBuffer,
        clipPlanes: group.parts[0].clipPlanes,
        probeData: group.probeData,
        hasBaseMap,
        hasColorMap,
        secondBaseUv: group.material?.map?.uvChannel === 1,
        hasHeight,
        waterKey: group.waterKey,
        waterReflection: Boolean(first.material?.waterReflection),
        water: group.waterVariant > 0 ? this.waterModule.createBatchWater(this, group.waterVariant, { instanceBuffer, identityIndicesBuffer, visibleIndicesBuffer, clipBuffer, refractive: group.waterVariant === 2 && group.blendMode === 'blend' && !this.transparent && !this.frameFlush?.mode }) : null,
        hasDetail,
        hasTangents,
        hasVertexColors,
        hasVertexAlpha,
        liveGeometry: isLiveGeometry(group.geometry),
        wear, snippet,
        surfaceCover, layers, splat, hasIrradianceGrid, litMaterialBindGroup, litMaterialLayout,
        groundVisibility,
        hasLightMap,
        retro, retroKey: retroKeyOf(group.material), hair, canopy, swayReach,
        hasAssembly: group.parts.some(entry => Boolean(entry.assembly)),
        opaquePipelineKey: litPipelineKey({ frontFace, cullMode, blendMode: 'opaque', deformed, hasBaseMap, height: hasHeight, detail: hasDetail, lightMap: hasLightMap, tangents: hasTangents, vertexColors: hasVertexColors, groundVisibility, wear: Boolean(wear), surfaceCover, layers, splat, irradianceGrid: hasIrradianceGrid, compositeMode, waterVariant: group.waterVariant, retro, hair, canopy, snippetKey: snippet?.shaderKey ?? '' }),
        blendPipelineKey: litPipelineKey({ frontFace, cullMode, blendMode: group.blendMode, deformed, hasBaseMap, height: hasHeight, detail: hasDetail, lightMap: hasLightMap, tangents: hasTangents, vertexColors: hasVertexColors, groundVisibility, wear: Boolean(wear), surfaceCover, layers, splat, irradianceGrid: hasIrradianceGrid, compositeMode, waterVariant: group.waterVariant, retro, hair, canopy, snippetKey: snippet?.shaderKey ?? '' }),
        cutoutPipelineKey: litPipelineKey({ frontFace, cullMode, blendMode: 'cutout', deformed, hasBaseMap, height: hasHeight, detail: hasDetail, lightMap: hasLightMap, tangents: hasTangents, vertexColors: hasVertexColors, groundVisibility, wear: Boolean(wear), surfaceCover, layers, splat, irradianceGrid: hasIrradianceGrid, compositeMode, waterVariant: group.waterVariant, retro, hair, canopy, snippetKey: snippet?.shaderKey ?? '' }),
        instanceCount,
        instanceData,
        instanceBuffer,
        identityIndicesBuffer,
        visibleIndicesData,
        visibleIndicesBuffer,
        identityInstanceBindGroup,
        visibleInstanceBindGroup,
        materialBindGroup,
        glassBindGroup,
        auxSource,
      });
    }

    this.blendBatchCursors = new Uint32Array(blendBatchCount);
    this.opaqueShadowBatches = this.batches.filter(batch => !batch.floor && batch.castShadow && !batch.castsTintedShadow);
    this.tintedShadowBatches = this.batches.filter(batch => !batch.floor && batch.castsTintedShadow);
    this.localShadowBatches = this.batches.filter(batch => !batch.floor && (batch.castShadow || (batch.castsTintedShadow && (batch.glass || batch.parts[0].castShadow === true))));
    this.hasOpaqueCasters = this.opaqueShadowBatches.length > 0;
    this.hasTintedCasters = this.tintedShadowBatches.length > 0;
    this.hasSubsurface = this.batches.some(batch => batch.parts.some(part => part?.material?.subsurface?.weight > 0));
    this.hasDeformedShadow = this.batches.some(batch => batch.deformed && !batch.floor && (batch.castShadow || batch.castsTintedShadow));
    this.stats.geometryBytes = geometryBytes;
    this.stats.textureBytes = textureBytes;
  }

  /** Updates instance matrices, material scalars, and skin/morph deformation in place. */
  updateParts(parts) {
    if (Array.isArray(parts)) {
      const count = Math.min(parts.length, this.fitParts.length);
      for (let index = 0; index < count; index++) {
        this.sceneParts[index] = parts[index];
        this.fitParts[index] = parts[index];
      }
    }
    this.webGpuPasses?.invalidateObjectId?.();
    this.puddles?.invalidateParts?.();
    const uploadedSkins = new Map();
    let dirtyCaster = false;
    for (const batch of this.batches) {
      let instanceChanged = false;
      for (let slot = 0; slot < batch.instanceCount; slot++) {
        const part = this.sceneParts[batch.partIndices[slot]];
        if ((probeMapOf(part)?.data ?? null) !== batch.probeData) {
          throw new Error(`Reflection probe changes require a new renderer: ${part.name}. Fix: build a new WebGPUGlazeRenderer for the re-placed probes.`);
        }
        // A batch bakes in whether its parts are water, as it bakes in a probe. A lone water part may change its look, since its
        // uniform block is packed from it each frame, but water parts sharing a batch share one look.
        const waterKey = waterKeyOf(this.waterModule, part);
        if (waterKey !== batch.waterKey) {
          if (batch.instanceCount === 1 && batch.water?.surface && isWaterTagged(part)) batch.waterKey = waterKey;
          else throw new Error(`Water changes require a new renderer: ${part.name}. Fix: build a new WebGPUGlazeRenderer when a part becomes or stops being water, or changes its ripples, foam, ramp or glint.`);
        }
        if (shadowStateOf(part) !== batch.shadowState) {
          throw new Error(`holdout, shadowCatcher and shadowOnly changes require a new renderer: ${part.name}. Fix: build a new WebGPUGlazeRenderer for the changed parts.`);
        }
        if ((part.material.wear ?? null) !== batch.wear) {
          throw new Error(`Wear changes require a new renderer for ${part.name}. Build a new WebGPUGlazeRenderer for the changed material.`);
        }
        if (flushOrderOf(part) !== batch.order || depthLayerOf(part) !== batch.depthLayer) throw new Error('Changed face ranks or depth layers require a new WebGPUGlazeRenderer.');
        if (retroKeyOf(part.material) !== batch.retroKey) throw new Error(`Retro changes require a new renderer: ${part.name}.`);
        this.clip.checkSameArray(part, batch);
        batch.parts[slot] = part;
        if (packWebGpuInstance(batch.instanceData, slot, part, batch.hasColorMap)) {
          instanceChanged = true;
        }
      }
      if (instanceChanged) {
        batch.groundDetail = batch.parts.some(usesGroundDetail);
        this.device.queue.writeBuffer(
          batch.instanceBuffer,
          0,
          batch.instanceData.buffer,
          batch.instanceData.byteOffset,
          batch.instanceData.byteLength,
        );
      }
      const deformChanged = batch.deformed
        ? updateWebGpuBatchDeformation(this.device, batch.deform, uploadedSkins)
        : false;
      const liveUpdated = uploadLiveGeometry(this, batch);
      if (liveUpdated) batch.liveGeometry = true;
      if (this.materialSnippetModule?.updateBatchSnippet(this, batch)) dirtyCaster = true;
      if ((instanceChanged || deformChanged || liveUpdated) && !batch.floor && (batch.castShadow || batch.castsTintedShadow)) {
        dirtyCaster = true;
      }
    }
    this.fitBounds = undefined;
    if (this.receiverBox) this.receiverBox = boundsGrownByParts(this.receiverBox, parts, { includeMoving: true });
    if (dirtyCaster) {
      this.shadowsDirty = true;
    this.assemblyAmount = 0;
      this.cachedShadowKey = null;
    }
  }

  /** Rewrites one rigid part's live vertex buffers in place (src/glaze-webgpu-live-geometry.js). */
  updatePartVertices(part, positions, normals, options) {
    this.webGpuPasses?.invalidateObjectId?.();
    this.puddles?.invalidateParts?.();
    return updateWebGpuPartVertices(this, part, positions, normals, options);
  }

  /** Resets the optional hardware GPU timestamp timer prior to a measured frame range. */
  resetGpuTimer() {
    this.gpuTimer?.reset();
  }

  /** Reads back elapsed whole-frame hardware GPU times in milliseconds when `gpuTimestamps` is enabled. */
  async readGpuTimesMs() {
    return this.gpuTimer ? this.gpuTimer.readTimesMs() : [];
  }

  memoryReport() {
    return webGpuMemoryReport(this, TINT_SHADOW_MAP_SIZE);
  }

  fittedShadowView(lightDirection) {
    if (this.shadowBounds?.target !== undefined || this.shadowBounds?.extent !== undefined) return null;
    if (!this.hasOpaqueCasters && !this.hasTintedCasters) return null;
    const casters = [...this.opaqueShadowBatches, ...this.tintedShadowBatches].flatMap(batch => batch.parts);
    if (this.world) return fitWorldShadowView(sceneBoundsOfParts(casters));
    const receivers = this.batches.filter(batch => !batch.floor).flatMap(batch => batch.parts);
    return fitStudioShadowView(casters, receivers, lightDirection);
  }

  computeShadowMapSize(lightDirection = this.environment.lightDirection) {
    // As on WebGL2, cascades replace the single sun map unless subsurface thickness still reads it.
    if (this.cascades && !this.hasSubsurface) return 1;
    const resolvedLight = resolveShadowLight(this.world, lightDirection, this.shadowBounds, this.fittedShadowView(lightDirection));
    return sunShadowMapSize(resolvedLight.extent);
  }

  /** The box around every part where it rests, skinned parts included: where the sun's receivers end, which the cascades read. */
  receiverBounds() {
    if (this.receiverBox === undefined) this.receiverBox = sceneBoundsOfParts(this.fitParts, { includeMoving: true });
    return this.receiverBox;
  }

  withFittedNear(frame) {
    if (this.reversedDepth || frame.near !== undefined || frame.projection === 'orthographic') return frame;
    if (this.fitBounds === undefined) this.fitBounds = sceneBoundsOfParts(this.fitParts);
    if (!this.fitBounds) return frame;
    const far = frame.far ?? (this.world ? 600 : 100);
    const near = fittedNearPlane(this.fitBounds, this.view, far);
    return near === 0.1 ? frame : { ...frame, near };
  }

  writeFrameUniforms(frame, environment, shadowBias, shadowEnabled, tintedShadowEnabled) {
    const floats = this.frameUniformFloats;
    const uints = this.frameUniformUintView;
    const offsets = FRAME_UNIFORM_OFFSETS;
    const lighting = this.lighting;
    const environmentMap = environment.map ?? null;
    const envActive = Boolean(environmentMap) && !this.activeEnvironment?.isFallback;
    const lightDirection = environment.lightDirection;
    const keyColor = lighting.keyColor;
    const fogColor = environment.fogColor;
    const skyTop = environment.skyTop ?? [0.20, 0.38, 0.52];
    const skyBottom = environment.skyBottom ?? [0.62, 0.70, 0.67];
    const levelMax = Math.max(0, (this.activeEnvironment?.levelCount ?? 1) - 1);
    const envIntensity = environmentMap?.intensity ?? 1;
    const envDiffuseScale = envIntensity * lighting.environmentDiffuseScale;

    floats.set(this.reversedDepth ? this.rasterViewProjection : this.viewProjection, offsets.viewProjection);
    floats.set(this.lightProjection, offsets.lightProjection);
    floats.set(this.inverseViewProjection, offsets.inverseViewProjection);

    floats[offsets.eyeAndExposure] = frame.eye[0];
    floats[offsets.eyeAndExposure + 1] = frame.eye[1];
    floats[offsets.eyeAndExposure + 2] = frame.eye[2];
    floats[offsets.eyeAndExposure + 3] = frame.exposure ?? 1;

    floats[offsets.lightDirectionAndBias] = lightDirection[0];
    floats[offsets.lightDirectionAndBias + 1] = lightDirection[1];
    floats[offsets.lightDirectionAndBias + 2] = lightDirection[2];
    floats[offsets.lightDirectionAndBias + 3] = shadowBias;

    floats[offsets.keyColorAndFill] = keyColor[0];
    floats[offsets.keyColorAndFill + 1] = keyColor[1];
    floats[offsets.keyColorAndFill + 2] = keyColor[2];
    floats[offsets.keyColorAndFill + 3] = lighting.fillIntensity;

    floats[offsets.ambientAndWorld] = lighting.ambientIntensity;
    floats[offsets.ambientAndWorld + 1] = this.world ? 1 : 0;
    floats[offsets.ambientAndWorld + 2] = environment.daylight;
    floats[offsets.ambientAndWorld + 3] = environment.localVolumes?.some?.(localVolume => localVolume?.cloud?.layout === 'field') ? (environment.sunAngularRadius ?? DEFAULT_SUN_ANGULAR_RADIUS) : 0;

    floats[offsets.fogAndFloor] = fogColor[0];
    floats[offsets.fogAndFloor + 1] = fogColor[1];
    floats[offsets.fogAndFloor + 2] = fogColor[2];
    floats[offsets.fogAndFloor + 3] = environment.fogDensity;

    floats[offsets.skyTopAndTime] = skyTop[0];
    floats[offsets.skyTopAndTime + 1] = skyTop[1];
    floats[offsets.skyTopAndTime + 2] = skyTop[2];
    floats[offsets.skyTopAndTime + 3] = frame.time ?? 0;

    floats[offsets.skyBottomAndDaylight] = skyBottom[0];
    floats[offsets.skyBottomAndDaylight + 1] = skyBottom[1];
    floats[offsets.skyBottomAndDaylight + 2] = skyBottom[2];
    floats[offsets.skyBottomAndDaylight + 3] = environment.daylight;

    floats.set(lighting.fillColors.subarray(0, 4), offsets.fillColor0);
    floats.set(lighting.fillColors.subarray(4, 8), offsets.fillColor1);

    floats[offsets.ambientSkyAndMix] = lighting.ambientColor[0];
    floats[offsets.ambientSkyAndMix + 1] = lighting.ambientColor[1];
    floats[offsets.ambientSkyAndMix + 2] = lighting.ambientColor[2];
    floats[offsets.ambientSkyAndMix + 3] = lighting.ambientMix;

    floats[offsets.ambientGroundDelta] = lighting.ambientGroundDelta[0];
    floats[offsets.ambientGroundDelta + 1] = lighting.ambientGroundDelta[1];
    floats[offsets.ambientGroundDelta + 2] = lighting.ambientGroundDelta[2];
    floats[offsets.ambientGroundDelta + 3] = lighting.specularAntiAliasing;

    writeLocalLights(floats, uints, offsets, lighting, shadowEnabled);
    writeLightProfiles(floats, offsets.profiles, environment);
    writeTagAndDeformUniforms(floats, offsets, frame, environment, this.assemblyAmount, this);

    floats[offsets.hdrAndEnvironment] = this.hdr ? 1 : 0;
    // 2 means the environment map is also the background, which fog blends toward (WebGL2 environmentEnabled).
    floats[offsets.hdrAndEnvironment + 1] = envActive ? (environmentMap.showBackground && !this.transparent ? 2 : 1) : 0;
    floats[offsets.hdrAndEnvironment + 2] = envIntensity;
    floats[offsets.hdrAndEnvironment + 3] = levelMax;

    const rotation = environmentMap?.rotation ?? 0;
    const cosRotation = Math.cos(rotation);
    const sinRotation = Math.sin(rotation);
    const sunDisc = environmentMap?.sunDisc ?? null;

    floats[offsets.environmentRotationAndBg] = cosRotation;
    floats[offsets.environmentRotationAndBg + 1] = sinRotation;
    floats[offsets.environmentRotationAndBg + 2] = (environmentMap?.backgroundBlur ?? 0) * levelMax;
    floats[offsets.environmentRotationAndBg + 3] = environment.sunAngularRadius ?? DEFAULT_SUN_ANGULAR_RADIUS;

    floats[offsets.environmentDiffuseFrame] = cosRotation;
    floats[offsets.environmentDiffuseFrame + 1] = sinRotation;
    floats[offsets.environmentDiffuseFrame + 2] = envDiffuseScale;
    floats[offsets.environmentDiffuseFrame + 3] = tintedShadowEnabled ? 1 : 0;

    let bounceX = 0;
    let bounceY = 0;
    let bounceZ = 0;
    if (envActive) {
      const baseCoefficients = this.activeEnvironment.irradiance;
      const bounced = environmentMap.irradianceWithBounce?.(baseCoefficients);
      if (this.shading === 'light') {
        // Match the first four RGB coefficients used by environment-shading.js, padded to WGSL vec4 strides.
        const coefficients = bounced ?? baseCoefficients;
        for (let index = 0; index < 12; index++) {
          floats[FRAME_UNIFORM_FLOATS + index + Math.floor(index / 3)] = coefficients[index];
        }
      }
      if (bounced) {
        bounceX = bounced[0] - baseCoefficients[0];
        bounceY = bounced[1] - baseCoefficients[1];
        bounceZ = bounced[2] - baseCoefficients[2];
      }
    }
    floats[offsets.environmentBounce] = bounceX;
    floats[offsets.environmentBounce + 1] = bounceY;
    floats[offsets.environmentBounce + 2] = bounceZ;
    floats[offsets.environmentBounce + 3] = lighting.wetness; // the wet surface response (src/glaze-webgpu-wetness-wgsl.js)
    // These two RGB vectors have spare fourth components in the shared frame layout.
    floats[offsets.fillColor1 + 3] = environment.fogStart ?? 0;
    floats[offsets.fillColor0 + 3] = environment.fogUnlit ? 1 : 0;

    let room = 0;
    if (envActive) {
      const zenith = this.activeEnvironment?.zenithIrradiance ?? [0, 0, 0];
      const zenithDiffuseSum = (zenith[0] + bounceX + zenith[1] + bounceY + zenith[2] + bounceZ) * envDiffuseScale;
      const keySum = Math.max(keyColor[0] + keyColor[1] + keyColor[2], 0.003);
      const ratio = Math.min(Math.max((zenithDiffuseSum / keySum - 0.01) / (0.06 - 0.01), 0), 1);
      room = 1 - ratio * ratio * (3 - 2 * ratio);
    }

    const sunDirection = sunDisc?.direction ?? [0, -1, 0];
    const sunRadiance = sunDisc?.radiance ?? [0, 0, 0];
    floats[offsets.sunMapDirection] = sunDirection[0];
    floats[offsets.sunMapDirection + 1] = sunDirection[1];
    floats[offsets.sunMapDirection + 2] = sunDirection[2];
    floats[offsets.sunMapDirection + 3] = TINT_SHADOW_MAP_SIZE;

    floats[offsets.sunDiscRadiance] = sunRadiance[0];
    floats[offsets.sunDiscRadiance + 1] = sunRadiance[1];
    floats[offsets.sunDiscRadiance + 2] = sunRadiance[2];
    floats[offsets.sunDiscRadiance + 3] = room;

    this.device.queue.writeBuffer(this.frameUniformBuffer, 0, floats.buffer, 0, floats.byteLength);
  }

  resize(width = this.canvas.width, height = this.canvas.height) {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    this.backend.resize(safeWidth, safeHeight, { transparent: this.transparent });
    this.createColorDepthTargets(safeWidth, safeHeight);
  }

  deformedShadowPipelines() {
    if (!this.hasDeformedShadow) return null;
    return ensureWebGpuDeformedShadowPipelines(this.device, this.pipelines, this.layouts, {
      depthBias: DEFAULT_SHADOW_DEPTH_BIAS,
      depthBiasSlopeScale: DEFAULT_SHADOW_SLOPE_BIAS,
      needsTint: this.hasTintedCasters,
      clip: this.clip.enabled,
    });
  }

  /**
   * Draws the opaque and masked sun casters into a depth pass whose group 0 is already set. `view` is `{ lightMatrix, resolution, slot }`
   * of that pass: batches with shadowLods pick their levels from it. Returns the draw calls.
   */
  drawOpaqueCasters(pass, view, batches = this.opaqueShadowBatches) {
    const deformedShadows = this.deformedShadowPipelines();
    let drawCalls = 0;
    let activeShadowKey = null;
    for (const batch of batches) {
      const maskMode = batch.alphaMode === 'mask' || batch.snippet?.hasMaterialHook ? 'mask' : 'opaque';
      const shadowKey = `${maskMode}:${batch.deformed ? 1 : 0}:${batch.canopy ?? 0}:${batch.snippet?.hasMaterialHook ? batch.snippet.shaderKey : ''}`;
      if (shadowKey !== activeShadowKey) {
        pass.setPipeline(this.resolveShadowPipeline(batch, maskMode, deformedShadows));
        activeShadowKey = shadowKey;
      }
      pass.setBindGroup(1, batch.identityInstanceBindGroup);
      if (batch.deformed) {
        pass.setBindGroup(2, maskMode === 'mask' ? batch.materialBindGroup : this.defaultMaterialBindGroup);
        pass.setBindGroup(3, batch.deform.bindGroup);
      } else if (maskMode === 'mask') {
        pass.setBindGroup(2, batch.materialBindGroup);
      }
      const withUv = maskMode === 'mask' || batch.canopy > 0;
      if (batch.shadowLevels) {
        drawCalls += batch.shadowLevels.draw(pass, batch, { ...view, culling: this.culling, pixelError: this.lodPixelError, withUv, assemblyAmount: this.assemblyAmount });
        continue;
      }
      drawIndexedGeometry(pass, batch, batch.instanceCount, 0, { withNormal: false, withUv });
      drawCalls += 1;
    }
    return drawCalls;
  }

  recordShadowPasses(encoder, { isFirstFramePass, isLastFramePass }) {
    const deformedShadows = this.deformedShadowPipelines();
    let drawCalls = 0;

    const shadowPass = encoder.beginRenderPass({
      label: 'glaze-webgpu-shadow-pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadowTextureView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      timestampWrites: this.gpuTimer?.timestampWrites(isFirstFramePass, isLastFramePass && !this.hasTintedCasters),
    });
    // With cascades the sun map stays cleared unless subsurface thickness or volume scattering reads it, matching WebGL2 replacesSingleMap.
    if (this.hasOpaqueCasters && (!this.cascades || this.hasSubsurface || this.volumeShadowWanted)) {
      shadowPass.setBindGroup(0, this.shadowFrameBindGroup);
      drawCalls += this.drawOpaqueCasters(shadowPass, { lightMatrix: this.lightProjection, resolution: this.shadowMapSize, slot: 0 });
    }
    shadowPass.end();

    if (this.hasTintedCasters) {
      const tintShadowPass = encoder.beginRenderPass({
        label: 'glaze-webgpu-tint-shadow-pass',
        colorAttachments: [{
          view: this.tintShadowTextureView,
          clearValue: { r: 1, g: 1, b: 1, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
        timestampWrites: this.gpuTimer?.timestampWrites(false, isLastFramePass),
      });
      tintShadowPass.setBindGroup(0, this.tintFrameBindGroup);
      let activeTintKey = null;
      for (const batch of this.tintedShadowBatches) {
        const tintKey = `${batch.deformed ? 1 : 0}:${batch.snippet?.hasMaterialHook ? batch.snippet.shaderKey : ''}`;
        if (tintKey !== activeTintKey) {
          tintShadowPass.setPipeline(this.resolveTintShadowPipeline(batch, deformedShadows));
          activeTintKey = tintKey;
        }
        tintShadowPass.setBindGroup(1, batch.identityInstanceBindGroup);
        tintShadowPass.setBindGroup(2, batch.materialBindGroup);
        if (batch.deformed) tintShadowPass.setBindGroup(3, batch.deform.bindGroup);
        drawIndexedGeometry(tintShadowPass, batch, batch.instanceCount, 0, { withNormal: false, withUv: true });
        drawCalls += 1;
      }
      tintShadowPass.end();
    }
    return drawCalls;
  }

  /** Fits the slices to this frame's camera and uploads them. Returns the layers whose casters must be drawn again. */
  updateCascades(castersChanged, viewportHeight) {
    if (!this.cascades) return [];
    this.viewForward = [-this.view[2], -this.view[6], -this.view[10]];
    const { layers, reallocated } = this.cascades.update(this, castersChanged);
    if (reallocated) this.rebuildFrameBindGroups();
    this.cascades.writeUniforms({ sunAngularRadius: this.environment.sunAngularRadius, tintView: this.tintView, viewportHeight });
    return layers;
  }

  render(frame, postTarget = null) {
    if (this.disposed) return;
    const isPassFrame = frame.pass !== undefined;
    if (isPassFrame) this.validatePass(frame);
    const width = Math.max(1, this.canvas.width || 300);
    const height = Math.max(1, this.canvas.height || 150);
    if (width !== this.targetWidth || height !== this.targetHeight) {
      this.createColorDepthTargets(width, height);
    }
    if (this.benchmark) return this.benchmarkModule.recordWebGpuBenchmarkFrame(this, frame, width, height);

    const environment = {
      lightDirection: [-3, 6, 4],
      fogColor: [0.35, 0.43, 0.43],
      fogDensity: 0.006,
      daylight: 1,
      ...this.environment,
      ...frame.environment,
    };
    environment.fogDensity ??= this.fittedFogDensity ?? 0.006;
    const rainFrame = this.prepareRainFrame(frame, environment);
    if (frame.reflectionTarget) return this.recordWaterMirrorFrame(frame, environment);
    const volumeFrame = isPassFrame ? null : this.prepareWebGpuVolumes(frame, environment);
    if (!isPassFrame) this.syncLook(environment.look ?? this.defaultLook);
    updateLightingState(this.lighting, environment, { world: this.world });
    this.syncWebGpuPuddles(environment);
    syncAreaLightShadowCasters(this.lighting, environment);

    let rebindFrame = this.ensureEnvironment(environment.map ?? null);
    if (this.hasTintedCasters && this.ensureTintShadowResources()) {
      rebindFrame = true;
    }
    const lightDirection = environment.lightDirection;
    const lightKey = `${lightDirection[0]},${lightDirection[1]},${lightDirection[2]}|${this.world ? 1 : 0}|${this.shadowBounds?.extent ?? ''}|${this.shadowBounds?.target?.join(',') ?? ''}`;
    const assemblyAmount = Math.max(0, Math.min(1, frame.assemblyAmount ?? 0));
    if (assemblyAmount !== this.assemblyAmount) {
      this.assemblyAmount = assemblyAmount;
      this.shadowsDirty = true;
    }
    if (this.clip.update(this.batches)) this.shadowsDirty = true;
    syncWindState(this, frame);
    this.materialSnippetModule?.syncSnippetFrame(this, frame, width, height);
    uploadCrowdPoses(this, frame);
    const redrawShadows = this.shadowsDirty || this.cachedShadowKey !== lightKey;
    if (redrawShadows) {
      const fitted = this.fittedShadowView(lightDirection);
      const resolvedLight = resolveShadowLight(this.world, lightDirection, this.shadowBounds, fitted);
      const wantedShadowSize = this.cascades && !this.hasSubsurface && !this.volumeShadowWanted ? 1 : sunShadowMapSize(resolvedLight.extent);
      if (wantedShadowSize !== this.shadowMapSize) {
        this.shadowMapSize = wantedShadowSize;
        this.createShadowResources(wantedShadowSize);
        rebindFrame = true;
      }
      writeShadowLightMatrix(this.lightProjection, resolvedLight);
      this.cachedShadowBias = shadowBiasPerSlope(resolvedLight, this.shadowMapSize);
      // The soft cascade filter widens the tint penumbra with the gap to the caster, in metres, as on WebGL2.
      this.tintView = { depthRange: resolvedLight.far - resolvedLight.near, uvPerMetre: 1 / (2 * resolvedLight.extent), biasPerSlope: shadowBiasPerSlope(resolvedLight, TINT_SHADOW_MAP_SIZE) };
    }
    for (let axis = 0; axis < 3; axis++) this.activeLightDirection[axis] = lightDirection[axis];
    if (rebindFrame) this.rebuildFrameBindGroups();

    mat4.lookAt(this.view, frame.eye, frame.target ?? [0, 1.2, 0], frame.up ?? [0, 1, 0]);
    applyProjection(this.projection, this.withFittedNear({ projection: 'perspective', ...frame }), width / height, { world: this.world });
    mat4.multiply(this.viewProjection, this.projection, this.view);
    if (this.reversedDepth) writeReversedViewProjection(this.rasterProjection, this.rasterViewProjection, this.projection, this.view);
    mat4.invert(this.inverseViewProjection, this.viewProjection);
    extractFrustumPlanes(this.viewProjection, this.frustumPlanes);
    const pixelsPerUnit = 0.5 * height * this.projection[5];
    const cascadeLayers = this.updateCascades(redrawShadows, height);
    const redrawLocalShadows = prepareLocalShadows(this, height);

    this.writeFrameUniforms(frame, environment, this.cachedShadowBias, this.hasOpaqueCasters, this.hasTintedCasters);
    if (this.waterModule || this.frameFlush?.mode) updateWaterRanks(this, frame);
    if (this.waterModule) this.waterModule.writeWaterUniforms(this, frame);

    const effects = isPassFrame ? null : resolveEffects(frame.effects);
    const postState = isPassFrame ? null : this.preparePostTargets(effects, frame, volumeFrame);
    const { bloomActive, depthOfFieldActive, motionBlurActive, ambientOcclusionActive, keepDepth } = postState ?? {};

    const flatBackdrop = !this.transparent && frame.flatBackground;
    const clearColor = flatBackdrop ? [...flatBackdrop, 1] : clearColourFor(this.background, this.transparent);
    const encoder = this.device.createCommandEncoder({ label: 'glaze-webgpu-frame' });
    this.gpuTimer?.beginFrame();
    let drawCalls = 0;
    let trianglesDrawn = 0;

    if (redrawShadows) {
      drawCalls += this.recordShadowPasses(encoder, { isFirstFramePass: true, isLastFramePass: false });
      this.shadowsDirty = false;
      this.cachedShadowKey = lightKey;
    }
    if (cascadeLayers.length > 0) {
      drawCalls += this.cascades.record(encoder, cascadeLayers, {
        frameFloats: this.frameUniformFloats,
        lightProjectionOffset: FRAME_UNIFORM_OFFSETS.lightProjection,
        drawCasters: (pass, view) => (this.hasOpaqueCasters ? this.drawOpaqueCasters(pass, view) : 0),
        timestampWrites: this.gpuTimer ? first => this.gpuTimer.timestampWrites(first && !redrawShadows, false) : null,
      });
    }

    if (redrawLocalShadows) drawCalls += recordLocalShadows(this, encoder, FRAME_UNIFORM_OFFSETS.lightProjection, !redrawShadows && cascadeLayers.length === 0);
    if (isPassFrame) return this.finishPassFrame(encoder, frame, environment, postTarget, drawCalls, pixelsPerUnit);
    if (volumeFrame?.needsEmissionMask) drawCalls += this.recordWebGpuVolumeEmissionMask(encoder, frame, environment, pixelsPerUnit);

    const swapView = postTarget ? postTarget.view : this.backend.context.getCurrentTexture().createView();
    // A frame that blurs resolves into the depth of field texture (or the motion blur one), and the blur passes write the frame bloom and the post pass read.
    const sceneDestination = this.volumeDestinationView(postState);
    const blurSource = depthOfFieldActive ? this.depthOfField.sceneView : (motionBlurActive ? this.motionBlur.sceneView : sceneDestination);
    const resolveDestination = this.hdr ? blurSource : this.resolveNonHdrDestination(frame, width, height, swapView);
    const colorAttachment = this.samples > 1
      ? {
          view: this.msaaColorView,
          resolveTarget: resolveDestination,
          clearValue: { r: clearColor[0], g: clearColor[1], b: clearColor[2], a: clearColor[3] },
          loadOp: 'clear',
          storeOp: 'discard',
        }
      : {
          view: resolveDestination,
          clearValue: { r: clearColor[0], g: clearColor[1], b: clearColor[2], a: clearColor[3] },
          loadOp: 'clear',
          storeOp: 'store',
        };
    const layers = this.frameFlush?.mode && this.batches.some(batch => !batch.shadowOnly && (batch.glass || batch.blendMode === 'blend' || batch.blendMode === 'add'))
      ? (this.depthLayers ??= new WebGpuDepthLayers(this)) : null;
    if (layers && this.samples > 1) colorAttachment.storeOp = 'store';
    const glassPass = this.glassModule ? (this.glassPass ??= new this.glassModule.WebGpuGlassPass(this)).prepareOpaquePass(colorAttachment, width, height, Boolean(layers)) : null;
    const waterScenePass = this.hasBlendedWater && !this.transparent && !layers
      ? (this.waterScene ??= new this.waterModule.WebGpuWaterScene(this)).prepareOpaquePass(colorAttachment, width, height, Boolean(glassPass))
      : null;

    let opaquePass = encoder.beginRenderPass({
      label: 'glaze-webgpu-opaque-pass',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.msaaDepthView,
        depthClearValue: this.reversedDepth ? 0.0 : 1.0,
        depthLoadOp: 'clear',
        // Depth of field, motion blur, occlusion, water refraction and the glass pass read the scene depth after the pass.
        depthStoreOp: keepDepth || glassPass || waterScenePass || layers ? 'store' : 'discard',
      },
      timestampWrites: this.gpuTimer?.timestampWrites(!redrawShadows && cascadeLayers.length === 0 && !redrawLocalShadows, !this.hdr && !glassPass && !waterScenePass && !layers),
    });
    const showEnvironmentBackground = !this.transparent && Boolean(environment.map?.showBackground) && !this.activeEnvironment?.isFallback;
    if (!flatBackdrop && showEnvironmentBackground) {
      opaquePass.setPipeline(this.pipelines.envBackgroundPipeline);
      opaquePass.setBindGroup(0, this.envBackgroundBindGroup);
      opaquePass.draw(3);
      drawCalls += 1;
    } else if (!flatBackdrop && this.world) {
      opaquePass.setPipeline(this.pipelines.skyPipeline);
      opaquePass.setBindGroup(0, this.skyFrameBindGroup);
      opaquePass.draw(3);
      drawCalls += 1;
    }

    opaquePass.setBindGroup(0, this.frameBindGroup);
    let activeFrameBindGroup = this.frameBindGroup;
    let activePipelineKey = null;
    this.blendBatches.length = 0;

    for (const batch of this.rankedBatches ?? this.batches) {
      if (batch.shadowOnly || batch.inLiquidPass || (layers && (batch.blendMode === 'add' || batch.blendMode === 'blend'))) continue;
      if (batch.blendMode !== 'opaque') {
        this.blendBatches.push(batch);
        continue;
      }
      const resolved = this.ensureLitPipeline(batch, 'opaque');
      if (resolved.key !== activePipelineKey) {
        opaquePass.setPipeline(resolved.pipeline);
        activePipelineKey = resolved.key;
      }
      const batchFrameBindGroup = this.frameBindGroupFor(batch);
      if (batchFrameBindGroup !== activeFrameBindGroup) {
        opaquePass.setBindGroup(0, batchFrameBindGroup);
        activeFrameBindGroup = batchFrameBindGroup;
      }
      opaquePass.setBindGroup(2, batch.litMaterialBindGroup ?? batch.materialBindGroup);
      if (batch.deformed) opaquePass.setBindGroup(3, batch.deform.bindGroup);

      if (!this.culling || batch.deformed || batch.crowdPose || batch.liveGeometry || batch.deepSlot !== undefined || batch.canopy >= 3) {
        opaquePass.setBindGroup(1, batch.water?.identity ?? batch.identityInstanceBindGroup);
        drawCalls += drawIndexedGeometry(opaquePass, batch, batch.instanceCount, 0, litVertexStreams(batch));
        trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
        continue;
      }

      const selection = batch.selection;
      selectInstances(selection, {
        instanceData: batch.instanceData,
        instanceCount: batch.instanceCount,
        stride: WEBGPU_INSTANCE_FLOATS,
        bounds: batch.bounds, margin: swayCullMargin(batch, this), assemblyAmount: this.assemblyAmount, assemblyOffsetSlot: ASSEMBLY_INSTANCE_OFFSET, assemblyDetailSlot: ASSEMBLY_INSTANCE_OFFSET + 4,
        levelErrors: batch.levelErrors,
        planes: this.frustumPlanes,
        viewProjection: this.viewProjection,
        pixelsPerUnit,
        pixelError: this.lodPixelError,
      });
      if (selection.visibleCount === 0) continue;
      if (selection.isEverything) {
        opaquePass.setBindGroup(1, batch.water?.identity ?? batch.identityInstanceBindGroup);
        drawCalls += drawIndexedGeometry(opaquePass, batch, batch.instanceCount, 0, litVertexStreams(batch));
        trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
        continue;
      }

      let writeCursor = 0;
      for (let level = 0; level < batch.levels.length; level++) {
        const count = selection.counts[level];
        batch.levelStarts[level] = writeCursor;
        if (count > 0) {
          batch.visibleIndicesData.set(selection.indices[level].subarray(0, count), writeCursor);
          writeCursor += count;
        }
      }
      this.device.queue.writeBuffer(batch.visibleIndicesBuffer, 0, batch.visibleIndicesData.buffer, 0, writeCursor * 4);
      opaquePass.setBindGroup(1, batch.water?.visible ?? batch.visibleInstanceBindGroup);
      for (let level = 0; level < batch.levels.length; level++) {
        const count = selection.counts[level];
        if (count === 0) continue;
        const levelGpu = level === 0 && batch.frameRanges ? { ...batch, instanceOrder: selection.indices[0] } : batch.levels[level];
        drawCalls += drawIndexedGeometry(opaquePass, levelGpu, count, batch.levelStarts[level], litVertexStreams(batch));
        trianglesDrawn += (levelGpu.indexCount / 3) * count;
      }
    }

    const blendState = { pipelineKey: activePipelineKey, frameBindGroup: activeFrameBindGroup, drawCalls: 0, trianglesDrawn: 0 };
    let blendRunTotal;
    if (layers) {
      opaquePass.end();
      opaquePass = layers.record(encoder, resolveDestination, glassPass);
      drawCalls += layers.drawCalls;
      trianglesDrawn += layers.triangles;
      blendState.pipelineKey = null;
      blendState.frameBindGroup = null;
    } else {
      // Fully opaque texels of blend batches draw before the glass pass reads the scene, as the cutout of renderer.js drawBlendBatches does.
      const depthBlends = this.blendBatches.filter(batch => batch.blendMode === 'blend');
      blendRunTotal = depthBlends.length > 0 ? sortBlendRuns(this, depthBlends) : 0;
      if (blendRunTotal > 0) drawBlendCutouts(this, opaquePass, blendState, depthBlends);
      if (glassPass) {
        opaquePass = glassPass.follow(opaquePass, encoder, { resolveTarget: waterScenePass ? waterScenePass.sceneView : resolveDestination, keepDepth: keepDepth || Boolean(waterScenePass), frameBindGroup: blendState.frameBindGroup, frame, environment, blendState, storeOp: waterScenePass ? 'store' : 'discard' });
        blendState.pipelineKey = null;
      }
      if (waterScenePass) {
        opaquePass = waterScenePass.follow(opaquePass, encoder, { resolveTarget: resolveDestination, keepDepth, frameBindGroup: blendState.frameBindGroup });
        blendState.pipelineKey = null;
      }
    }
    if (this.blendBatches.length) recordTranslucentDraws(this, opaquePass, blendState, blendRunTotal, glassPass?.skippedAdditive);
    if (rainFrame) this.recordWebGpuRain(opaquePass, frame, rainFrame, blendState);
    drawCalls += blendState.drawCalls;
    trianglesDrawn += blendState.trianglesDrawn;
    opaquePass.end();

    if (depthOfFieldActive) {
      drawCalls += this.depthOfField.record(encoder, motionBlurActive ? this.motionBlur.sceneView : sceneDestination, {
        inverseViewProjection: this.inverseViewProjection,
        eye: frame.eye,
        forward: [-this.view[2], -this.view[6], -this.view[10]],
        focusDistance: effects.depthOfField.focusDistance,
        blur: effects.depthOfField.blur,
      });
    }
    if (motionBlurActive) {
      drawCalls += this.recordWebGpuMotionBlur(encoder, frame, effects, environment, width, height, pixelsPerUnit, sceneDestination);
    }
    if (this.postStages.length) drawCalls += this.recordPostStages(encoder, frame, effects, environment, width, height, pixelsPerUnit, swapView);
    if (volumeFrame) drawCalls += this.recordWebGpuPreBloomVolumes(encoder, frame, environment, volumeFrame, postState, width, height);
    if (ambientOcclusionActive) {
      drawCalls += this.ambientOcclusion.record(encoder, {
        inverseProjection: mat4.invert(this.inverseProjectionScratch, this.projection),
        radius: effects.ambientOcclusionRadius,
        projectionScale: 0.5 * this.projection[5],
        aspect: width / height,
        orthographic: frame.projection === 'orthographic',
      });
    }
    if (bloomActive) drawCalls += this.bloomChain.record(encoder, effects.bloom);
    const postVolumesResult = volumeFrame ? this.recordWebGpuPostVolumes(encoder, frame, effects, environment, volumeFrame, postState, width, height, postTarget) : null;
    if (postVolumesResult) drawCalls += postVolumesResult.drawCalls;

    if (this.hdr) drawCalls += recordWebGpuPostPass(this, encoder, swapView, { width, height, effects, frame, volumePost: postVolumesResult?.volumePost ?? null, ...(postTarget ? { pipeline: postTarget.pipeline } : {}) });
    if (postTarget?.present) drawCalls += postTarget.present(encoder);

    this.device.queue.submit([encoder.finish()]);
    this.stats.drawCalls = drawCalls + (glassPass?.drawCalls ?? 0);
    this.stats.trianglesDrawn = trianglesDrawn + (glassPass?.trianglesDrawn ?? 0);
  }

  /**
   * Draws the object ID image for a camera frame and resolves to RGBA8 bytes laid out as `gl.readPixels` returns the WebGL2
   * object ID target (#4364). It is asynchronous because a GPU buffer maps asynchronously.
   */
  async readObjectIds(frame) {
    const { readWebGpuObjectIds } = await loadObjectIdModule();
    return readWebGpuObjectIds(this, frame);
  }

  /** What WebGL2 leaves on `renderer.autoExposure` after a frame: `{ exposure, target, luminance, time }`, or null. Read asynchronously (#4361). */
  async readAutoExposure() {
    this.autoExposure = (await this.autoExposureMeter?.read()) ?? null;
    return this.autoExposure;
  }

  setClipPlanes(planes) {
    this.clip.setPlanes(planes);
  }

  /** `{ names, nodes, parts }` by object ID minus one, as `passSupport.objectNames()` and `objectNodes()` give on WebGL2. */
  async objectIdTable() {
    const { webGpuObjectIdTable } = await loadObjectIdModule();
    return webGpuObjectIdTable(this);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const batch of this.batches ?? []) batch.objectIdBuffer?.destroy?.();
    this.crowdFeedback?.dispose();
    this.clip?.dispose();
    this.gpuTimer?.dispose?.();
    this.frameUniformBuffer?.destroy?.();
    this.postUniformBuffer?.destroy?.();
    this.autoExposureMeter?.dispose();
    this.shadowTexture?.destroy?.();
    this.tintShadowTexture?.destroy?.();
    this.fallbackTintTexture?.destroy?.();
    this.cascades?.dispose();
    this.localShadows?.dispose();
    this.probes?.dispose();
    this.depthLayers?.dispose();
    this.glassPass?.dispose();
    this.noProbeUniforms?.destroy?.();
    this.fallbackCascadeTexture?.destroy?.();
    this.fallbackCascadeUniforms?.destroy?.();
    this.msaaColorTexture?.destroy?.();
    this.msaaDepthTexture?.destroy?.();
    this.hdrResolveTexture?.destroy?.();
    this.disposePostTargets();
    this.fallbackBloomTexture?.destroy?.();
    this.whiteTexture?.destroy?.();
    this.defaultMaterialParameters?.destroy?.();
    this.fallbackEnvironment?.dispose?.();
    this.environmentResources?.dispose?.();
    disposeWebGpuDeformationDefaults(this.deformDefaults);
    for (const buffer of this.gpuBuffers ?? []) buffer?.destroy?.();
    for (const texture of this.gpuTextures ?? []) texture?.destroy?.();
    this.batches = [];
    this.gpuBuffers = [];
    this.gpuTextures = [];
    this.backend.dispose();
  }
}

Object.defineProperties(WebGPUGlazeRenderer.prototype, Object.getOwnPropertyDescriptors(postTargetMethods));

export async function createWebGpuGlazeRenderer(canvas, parts, options = {}) {
  return WebGPUGlazeRenderer.create(canvas, parts, options);
}
