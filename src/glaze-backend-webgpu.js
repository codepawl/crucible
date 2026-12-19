import { mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';
import { clearColourFor, resolveBackground } from './clear-colour.js';
import { DEFAULT_SUN_ANGULAR_RADIUS } from './environment-shading.js';
import { fittedFogDensity } from './fog-fit.js';
import { WebGL2GlazeBackend } from './glaze-backend-webgl2.js';
import { createFallbackWebGpuEnvironment, createWebGpuEnvironmentResources } from './glaze-webgpu-environment.js';
import { isWebGpuGlass, webGpuGlassBatchKey } from './glaze-webgpu-glass.js';
import {
  createWebGpuBatchDeformation,
  createWebGpuDeformationDefaults,
  disposeWebGpuDeformationDefaults,
  updateWebGpuBatchDeformation,
} from './glaze-webgpu-deformation.js';
import {
  createWebGpuBasePipelines,
  createWebGpuBindGroupLayouts,
  createWebGpuGpuTimer,
  createWebGpuTintShadowPipeline,
  ensureWebGpuDeformedShadowPipelines,
  getOrCreateWebGpuLitPipeline,
} from './glaze-webgpu-pipelines.js';
import {
  WEBGPU_INSTANCE_FLOATS,
  alignBytes4,
  computeStudioFloorHeight,
  createBufferWithData,
  createSolidWhiteFloat16Texture,
  createSolidWhiteTexture,
  createStudioFloorPart,
  ensureFloat32Buffer,
  ensureUint32Indices,
  gpuBufferUsageFlags,
  gpuTextureUsageFlags,
  isMirroredMatrix,
  packWebGpuInstance,
  uploadBaseMapTexture,
} from './glaze-webgpu-resources.js';
import { MATERIAL_MAP_COUNT, MATERIAL_MAP_PARAMETER_FLOATS, hasMaterialMaps, materialMapDescriptors, uploadMaterialMapTexture } from './glaze-webgpu-material-maps.js';
import { createMaterialBindGroup, heightMapOf, heightShaderFor, loadHeightModule, packMaterialParameters, uploadHeightMap } from './glaze-webgpu-material-resources.js';
import { PROBE_BINDING, PROBE_UNIFORM_BYTES, probeMapOf } from './glaze-webgpu-probe-wgsl.js';
import { FRAME_UNIFORM_BYTES, FRAME_UNIFORM_FLOATS, FRAME_UNIFORM_OFFSETS } from './glaze-webgpu-shaders.js';
import { MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS, createLightingState, updateLightingState } from './lighting.js';
import { boundsGrownByParts, fittedNearPlane, sceneBoundsOfParts } from './near-plane-fit.js';
import { InstanceSelection, extractFrustumPlanes, geometryBoundingSphere, selectInstances } from './render-culling.js';
import { fitWorldShadowView, resolveShadowLight, shadowBiasPerSlope, sunShadowMapSize, writeShadowLightMatrix } from './shadow-light.js';
import { fitStudioShadowView } from './studio-shadow-fit.js';
import { TranslucentOrder } from './translucent-order.js';
import { VIEW_TRANSFORM_NAMES } from './view-transform-names.js';
import { acquireWebGpuDevice } from './webgpu-device.js';
import { isBloomActive, resolveEffects } from './effects.js';
import { WebGpuDepthOfField, isDepthOfFieldActive } from './glaze-webgpu-depth-of-field.js';
import { WebGpuBloomChain, packPostUniforms, POST_UNIFORM_BYTES, POST_UNIFORM_FLOATS, webGpuPostEffectsActive } from './glaze-webgpu-post.js';
import { probeDevices, resolveBackends, runWithBackends } from './device-policy.js';

const DEFAULT_MSAA_SAMPLES = 4;
const DEFAULT_SHADOW_DEPTH_BIAS = 1;
const DEFAULT_SHADOW_SLOPE_BIAS = 1;
const TINT_SHADOW_MAP_SIZE = 1024;
const DEFAULT_DEPTH_FORMAT = 'depth24plus';
export { supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from './glaze-webgpu-support.js';

/** WebGPU backend handle holding the shared GPUDevice and configured canvas context (#901). */
// The object ID pass loads on the first read, so scenes that never ask for ids do not carry its pipeline (#4364).
let objectIdModule = null;
function loadObjectIdModule() {
  objectIdModule ??= import('./glaze-webgpu-object-id.js');
  return objectIdModule;
}

export class WebGPUGlazeBackend {
  constructor({ adapter, device, gpu, context, format, canvas }) {
    this.name = 'webgpu';
    this.adapter = adapter;
    this.device = device;
    this.gpu = gpu;
    this.context = context;
    this.format = format;
    this.canvas = canvas;
    this.disposed = false;
  }

  /** Acquires the shared GPUDevice via `webgpu-device.js` and configures `canvas.getContext('webgpu')`. */
  static async create(canvas, { transparent = false, purpose = 'Glaze WebGPU backend', ...deviceOptions } = {}) {
    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new TypeError('WebGPUGlazeBackend.create: pass a canvas with getContext("webgpu").');
    }
    const session = await acquireWebGpuDevice({
      purpose,
      fallbackHint: 'Use backend "webgl2" instead.',
      ...deviceOptions,
    });
    const context = canvas.getContext('webgpu');
    if (!context) {
      throw new Error(`${purpose} could not open a WebGPU canvas context. Use backend "webgl2" instead.`);
    }
    const format = navigator.gpu?.getPreferredCanvasFormat?.() ?? 'bgra8unorm';
    context.configure({
      device: session.device,
      format,
      alphaMode: transparent ? 'premultiplied' : 'opaque',
    });
    return new WebGPUGlazeBackend({ ...session, context, format, canvas });
  }

  resize(width, height, { transparent = false } = {}) {
    if (width !== undefined) this.canvas.width = width;
    if (height !== undefined) this.canvas.height = height;
    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: transparent ? 'premultiplied' : 'opaque',
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    // Shared GPUDevice stays open for other Crucible callers (for example another renderer in the same page); unconfigure only our canvas.
    this.context.unconfigure?.();
  }
}

export async function createWebGpuGlazeBackend(canvas, options = {}) {
  return WebGPUGlazeBackend.create(canvas, options);
}

/**
 * Selects the requested Glaze graphics backend (`'auto'`, `'webgpu'`, or `'webgl2'`) through the device policy. Pass
 * `support` (the result of `supportsWebGpuGlazeScene`) to keep a scene that WebGPU cannot draw on WebGL2. The returned
 * backend carries `deviceReport`: `{ requested, backend, gpu, software, tried: [{ backend, reason }] }`.
 */
export async function createPreferredGlazeBackend(canvas, { backend = 'auto', transparent = false, support = null, ...rest } = {}) {
  const probe = { webgpu: (await probeDevices()).webgpu, webgl2: { available: true } };
  const blocked = support && support.supported === false
    ? { webgpu: (support.reasons ?? [support.reason]).join('; ') }
    : undefined;
  const plan = resolveBackends({ kind: 'render', requested: backend, probe, blocked, feature: 'Glaze' });
  const { value, device } = await runWithBackends(plan.candidates, {
    webgpu: () => WebGPUGlazeBackend.create(canvas, { transparent, ...rest }),
    webgl2: () => WebGL2GlazeBackend.create(canvas, { transparent }),
  }, { requested: plan.requested, probe, skipped: plan.skipped });
  value.deviceReport = device;
  return value;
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

// A part given as `ground` (the agent preview's fitted floor) is drawn as given, as on WebGL2. `true` draws the studio floor.
function groundPartFor(ground, world, parts) {
  if (ground && typeof ground === 'object') return ground;
  return ground && !world ? createStudioFloorPart(computeStudioFloorHeight(parts)) : null;
}

function drawIndexedGeometry(pass, geometry, instanceCount, firstInstance, { withNormal, withUv }) {
  pass.setVertexBuffer(0, geometry.positionBuffer);
  if (withNormal) {
    pass.setVertexBuffer(1, geometry.normalBuffer);
    if (withUv) pass.setVertexBuffer(2, geometry.uvBuffer);
  } else if (withUv) {
    pass.setVertexBuffer(1, geometry.uvBuffer);
  }
  pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
  pass.drawIndexed(geometry.indexCount, instanceCount, 0, 0, firstInstance);
}

/** WebGPU Glaze renderer supporting opaque/mask/blend PBR, HDRI IBL, compact HDR post, shadows, culling, LODs and deformation (#901). */
export class WebGPUGlazeRenderer {
  /**
   * Use WebGPUGlazeRenderer.create, which loads the cascade module when `options.shadowCascades` is set. A caller that
   * constructs the renderer itself with cascades passes that module, `await import('./glaze-webgpu-cascades.js')`.
   */
  constructor(backend, parts, options = {}, { cascadeModule = null, probeModule = null, heightModule = null, glassModule = null } = {}) {
    this.backend = backend;
    this.device = backend.device;
    this.gpu = backend.gpu;
    this.canvas = backend.canvas;
    this.world = Boolean(options.world);
    this.ground = options.ground ?? true;
    this.hdr = Boolean(options.hdr);
    this.compactColor = options.compactColor ?? true;
    this.culling = options.culling ?? true;
    this.samples = Math.max(1, options.samples ?? DEFAULT_MSAA_SAMPLES);
    this.environment = options.environment ?? {};
    this.shadowBounds = options.shadowBounds ?? {};
    this.shadowCascades = requireCascades(options.shadowCascades ?? null);
    if (this.shadowCascades && !cascadeModule) {
      throw new TypeError('WebGPUGlazeRenderer: shadowCascades needs the cascade module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    }
    this.cascadeModule = this.shadowCascades ? cascadeModule : null;
    this.cascadeShader = this.cascadeModule?.cascadeShaderSource() ?? null;
    if (parts.some(part => probeMapOf(part)) && !probeModule) {
      throw new TypeError('WebGPUGlazeRenderer: parts with an environmentProbe need the probe module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    }
    this.probeModule = probeModule;
    this.heightShader = heightShaderFor(parts, heightModule);
    if (parts.some(part => isWebGpuGlass(part?.material)) && !glassModule) {
      throw new TypeError('WebGPUGlazeRenderer: parts with transmission need the glass module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
    }
    this.glassModule = glassModule;
    this.glassPass = null;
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
    this.hdrColorFormat = this.hdr && !this.transparent && this.compactColor !== false && compactSupported
      ? 'rg11b10ufloat'
      : 'rgba16float';
    this.colorFormat = this.hdr ? this.hdrColorFormat : this.backend.format;
    this.depthFormat = DEFAULT_DEPTH_FORMAT;

    this.groundPart = groundPartFor(this.ground, this.world, parts);
    this.sceneParts = this.groundPart ? [...parts, this.groundPart] : [...parts];
    this.fitParts = [...parts];
    // A world scene that sets no fogDensity gets the density fitted to its size, as in the WebGL2 renderer.
    this.fittedFogDensity = this.world ? fittedFogDensity(parts) : undefined;
    this.fitBounds = undefined;
    this.lighting = createLightingState();
    this.view = mat4.create();
    this.projection = mat4.create();
    this.viewProjection = mat4.create();
    this.inverseViewProjection = mat4.create();
    this.lightProjection = mat4.create();
    this.frustumPlanes = new Float32Array(24);
    this.translucentOrder = new TranslucentOrder(WEBGPU_INSTANCE_FLOATS);
    this.blendBatches = [];
    this.blendBatchCursors = new Uint32Array(0);
    this.blendRunStarts = new Uint32Array(16);
    this.frameUniformFloats = new Float32Array(FRAME_UNIFORM_FLOATS);
    this.frameUniformUintView = new Uint32Array(this.frameUniformFloats.buffer);
    this.shadowsDirty = true;
    this.cachedShadowKey = null;
    this.cachedShadowBias = 0;
    this.gpuTimer = options.gpuTimestamps ? createWebGpuGpuTimer(this.device) : null;
    this.disposed = false;
    this.stats = {
      drawCalls: 0,
      trianglesDrawn: 0,
      geometryBytes: 0,
      textureBytes: 0,
      gpuTimeMs: null,
      backend: 'webgpu',
      gpu: backend.gpu,
    };

    this.initializeResources();
  }

  static async create(canvas, parts, options = {}) {
    // A scene without cascades never downloads the slice code and its WGSL.
    const cascadeModule = requireCascades(options.shadowCascades ?? null) ? await import('./glaze-webgpu-cascades.js') : null;
    // Likewise a scene without a reflection probe never downloads the prefilter code for one.
    const probeModule = parts.some(part => probeMapOf(part)) ? await import('./glaze-webgpu-probes.js') : null;
    const heightModule = await loadHeightModule(parts);
    // And a scene without glass never downloads the glass pass.
    const glassModule = parts.some(part => isWebGpuGlass(part?.material)) ? await import('./glaze-webgpu-glass-pass.js') : null;
    const backend = await WebGPUGlazeBackend.create(canvas, { transparent: Boolean(options.transparent) });
    return new WebGPUGlazeRenderer(backend, parts, options, { cascadeModule, probeModule, heightModule, glassModule });
  }

  initializeResources() {
    const device = this.device;
    const bufferUsage = gpuBufferUsageFlags();

    this.frameUniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-frame-uniforms',
      size: FRAME_UNIFORM_BYTES,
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
    this.createCascadeResources();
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
    this.pipelines = createWebGpuBasePipelines(device, this.layouts, {
      colorFormat: this.colorFormat,
      swapFormat: this.backend.format,
      depthFormat: this.depthFormat,
      samples: this.samples,
      hdr: this.hdr,
      viewTransform: this.viewTransform,
      depthBias: DEFAULT_SHADOW_DEPTH_BIAS,
      depthBiasSlopeScale: DEFAULT_SHADOW_SLOPE_BIAS,
    });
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

  /** The frame bind group a batch draws with: the probe's when the batch has one, else the scene's. */
  frameBindGroupFor(batch) {
    return batch.probeData ? this.probeFrameBindGroups.get(batch.probeData) : this.frameBindGroup;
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
  }

  ensureTintShadowResources() {
    const device = this.device;
    const usage = gpuTextureUsageFlags();
    let changed = false;
    if (!this.tintShadowTexture || this.tintShadowMapSize !== TINT_SHADOW_MAP_SIZE) {
      this.tintShadowTexture?.destroy?.();
      this.tintShadowTexture = device.createTexture({
        label: 'glaze-webgpu-tint-shadow-map',
        size: [TINT_SHADOW_MAP_SIZE, TINT_SHADOW_MAP_SIZE, 1],
        format: 'rgba16float',
        usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
      });
      this.tintShadowTextureView = this.tintShadowTexture.createView();
      this.tintShadowMapSize = TINT_SHADOW_MAP_SIZE;
      changed = true;
    }
    if (!this.tintShadowPipeline) {
      this.tintShadowPipeline = createWebGpuTintShadowPipeline(device, this.layouts, { deformed: false });
    }
    return changed;
  }

  createShadowResources(mapSize) {
    const device = this.device;
    const usage = gpuTextureUsageFlags();
    this.shadowTexture?.destroy?.();
    this.shadowTexture = device.createTexture({
      label: 'glaze-webgpu-shadow-map',
      size: [mapSize, mapSize, 1],
      format: 'depth32float',
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.shadowTextureView = this.shadowTexture.createView();
    this.shadowSampler ??= device.createSampler({
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });
  }

  createColorDepthTargets(width, height) {
    const device = this.device;
    const usage = gpuTextureUsageFlags();
    this.msaaColorTexture?.destroy?.();
    this.msaaDepthTexture?.destroy?.();
    this.hdrResolveTexture?.destroy?.();
    this.releaseBloomChain();
    this.releaseDepthOfField();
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
        usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
      });
      this.hdrResolveView = this.hdrResolveTexture.createView();
      device.queue.writeBuffer(this.postUniformBuffer, 0, new Float32Array([width, height, 0, 0]));
      this.postBindGroup = this.createPostBindGroup(this.fallbackBloomTexture.createView());
    } else {
      this.hdrResolveTexture = null;
      this.hdrResolveView = null;
      this.postBindGroup = null;
    }
  }

  createPostBindGroup(bloomView) {
    return this.device.createBindGroup({
      label: 'glaze-webgpu-post-bind-group',
      layout: this.layouts.postBindGroupLayout,
      entries: [
        { binding: 0, resource: this.hdrResolveView },
        { binding: 1, resource: this.postSampler },
        { binding: 2, resource: { buffer: this.postUniformBuffer } },
        { binding: 3, resource: bloomView },
      ],
    });
  }

  releaseBloomChain() {
    this.bloomChain?.dispose();
    this.bloomChain = null;
  }

  releaseDepthOfField() {
    this.depthOfField?.dispose();
    this.depthOfField = null;
  }

  // The depth of field scene texture and pipeline are made on the first frame that blurs, so a scene without it pays nothing.
  ensureDepthOfField() {
    this.depthOfField ??= new WebGpuDepthOfField(this.device, {
      sampler: this.postSampler,
      depthView: this.msaaDepthView,
      samples: this.samples,
      width: this.targetWidth,
      height: this.targetHeight,
      colorFormat: this.hdrColorFormat,
      bytesPerPixel: this.hdrColorFormat === 'rgba16float' ? 8 : 4,
    });
  }

  // The bloom targets are made on the first frame that blooms, so a scene without bloom pays nothing for them.
  ensureBloomChain() {
    if (this.bloomChain) return;
    this.bloomChain = new WebGpuBloomChain(this.device, { sampler: this.postSampler, sourceView: this.hdrResolveView, width: this.targetWidth, height: this.targetHeight });
    this.postBindGroup = this.createPostBindGroup(this.bloomChain.resultView);
  }

  buildBatches() {
    const device = this.device;
    const bufferUsage = gpuBufferUsageFlags();
    const groups = new Map();
    const geometryCache = new Map();
    const textureCache = new Map();
    this.gpuBuffers = [];
    this.gpuTextures = [];
    let geometryBytes = 0;
    let textureBytes = 0;

    const getGeometryGpu = (geometry) => {
      let cached = geometryCache.get(geometry);
      if (cached) return cached;
      const vertexCount = Math.floor(geometry.positions.length / 3);
      const positions = ensureFloat32Buffer(geometry.positions, vertexCount, 3);
      const normals = ensureFloat32Buffer(geometry.normals, vertexCount, 3);
      const uvs = ensureFloat32Buffer(geometry.uvs, vertexCount, 2);
      const indices = ensureUint32Indices(geometry);
      const positionBuffer = createBufferWithData(device, positions, bufferUsage.VERTEX, 'glaze-webgpu-pos');
      const normalBuffer = createBufferWithData(device, normals, bufferUsage.VERTEX, 'glaze-webgpu-norm');
      const uvBuffer = createBufferWithData(device, uvs, bufferUsage.VERTEX, 'glaze-webgpu-uv');
      const indexBuffer = createBufferWithData(device, indices, bufferUsage.INDEX, 'glaze-webgpu-idx');
      this.gpuBuffers.push(positionBuffer, normalBuffer, uvBuffer, indexBuffer);
      geometryBytes += positions.byteLength + normals.byteLength + uvs.byteLength + indices.byteLength;
      cached = { positionBuffer, normalBuffer, uvBuffer, indexBuffer, indexCount: indices.length };
      geometryCache.set(geometry, cached);
      return cached;
    };

    const uploadMap = (descriptor, isNormalMap) => {
      if (!descriptor) return null;
      if (!textureCache.has(descriptor)) {
        const uploaded = uploadMaterialMapTexture(device, descriptor, { isNormalMap });
        if (uploaded) {
          this.gpuTextures.push(uploaded.texture);
          textureBytes += uploaded.bytes;
        }
        textureCache.set(descriptor, uploaded);
      }
      return textureCache.get(descriptor);
    };

    const getMaterialBindGroup = (material) => {
      if (!hasMaterialMaps(material)) return { bindGroup: this.defaultMaterialBindGroup, hasMaterialMaps: false, hasColorMap: false, hasHeight: false };
      const descriptors = materialMapDescriptors(material);
      const uploads = descriptors.map((descriptor, slot) => uploadMap(descriptor, slot === 1));
      const parameters = packMaterialParameters(material);
      uploads.forEach((upload, slot) => {
        if (!upload && slot > 0) parameters[4 + slot - 1] = 0;
      });
      const heightUpload = uploadHeightMap(material, uploadMap, parameters);
      const parametersBuffer = createBufferWithData(device, parameters, bufferUsage.UNIFORM, 'glaze-webgpu-material-maps');
      this.gpuBuffers.push(parametersBuffer);
      return { bindGroup: createMaterialBindGroup(this, uploads, parametersBuffer, heightUpload), hasMaterialMaps: true, hasColorMap: Boolean(uploads[0]), hasHeight: Boolean(heightUpload) };
    };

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
      const castShadow = part.castShadow !== false && !floor;
      const doubleSided = Boolean(part.material?.doubleSided);
      const alphaMode = part.material?.alphaMode ?? 'opaque';
      const mapDescriptors = materialMapDescriptors(part.material);
      const mapKey = `${mapDescriptors.map(idFor).join(':')}:${idFor(heightMapOf(part.material))}:${packMaterialParameters(part.material).join(',')}`;
      const lodKey = part.lods?.map(level => `${idFor(level.geometry)}:${level.error ?? 0}`).join('|') ?? '';
      const deformKey = `${idFor(part.skin)},${idFor(part.morph)}`;
      const probeMap = probeMapOf(part);
      const glass = isWebGpuGlass(part.material);
      const key = `${idFor(part.geometry)},${lodKey},${mapKey},${deformKey},${idFor(probeMap?.data)},${alphaMode},${doubleSided ? 1 : 0},${mirrored ? 1 : 0},${castShadow ? 1 : 0},${floor ? 1 : 0},${webGpuGlassBatchKey(part.material)}`;
      let list = groups.get(key);
      if (!list) {
        list = {
          geometry: part.geometry,
          lods: part.lods ?? [],
          material: part.material,
          skin: part.skin ?? null,
          morph: part.morph ?? null,
          alphaMode,
          doubleSided,
          mirrored,
          castShadow,
          floor,
          glass,
          probeData: probeMap?.data ?? null,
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
      const levelZeroGpu = getGeometryGpu(group.geometry);
      const extraLods = group.lods.filter(level => level?.geometry && level.geometry !== group.geometry && level.level !== 0);
      const levels = [levelZeroGpu, ...extraLods.map(level => getGeometryGpu(level.geometry))];
      const levelErrors = [0, ...extraLods.map(level => level.error ?? 0)];
      const bounds = geometryBoundingSphere(group.geometry);
      const { bindGroup: materialBindGroup, hasMaterialMaps: hasBaseMap, hasColorMap, hasHeight } = getMaterialBindGroup(group.material);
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

      const identityInstanceBindGroup = device.createBindGroup({
        layout: this.layouts.instanceBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: instanceBuffer } },
          { binding: 1, resource: { buffer: identityIndicesBuffer } },
        ],
      });
      const visibleInstanceBindGroup = device.createBindGroup({
        layout: this.layouts.instanceBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: instanceBuffer } },
          { binding: 1, resource: { buffer: visibleIndicesBuffer } },
        ],
      });

      const frontFace = group.mirrored ? 'cw' : 'ccw';
      const cullMode = group.doubleSided ? 'none' : 'back';
      const deformFlag = deformed ? 1 : 0;
      const baseFlag = hasBaseMap ? 1 : 0;
      const heightFlag = hasHeight ? 1 : 0;
      if (group.alphaMode === 'blend') blendBatchCount += 1;

      this.batches.push({
        ...levelZeroGpu,
        levels,
        levelErrors,
        levelStarts: new Uint32Array(levels.length),
        bounds,
        sortCenter: bounds.center,
        selection: new InstanceSelection(instanceCount, levels.length),
        parts: group.parts,
        partIndices: group.partIndices,
        alphaMode: group.alphaMode,
        frontFace,
        cullMode,
        mirrored: group.mirrored,
        // Glass tints the light it lets through, as blended parts do (castsTintedShadow in src/renderer.js).
        castShadow: group.castShadow && group.alphaMode !== 'blend' && !group.glass,
        castsTintedShadow: group.castShadow && (group.alphaMode === 'blend' || group.glass),
        glass: group.glass,
        deformed,
        deform,
        floor: group.floor,
        probeData: group.probeData,
        hasBaseMap,
        hasColorMap,
        hasHeight,
        opaquePipelineKey: `${frontFace}:${cullMode}:opaque:${deformFlag}:${baseFlag}:${heightFlag}`,
        blendPipelineKey: `${frontFace}:${cullMode}:blend:${deformFlag}:${baseFlag}:${heightFlag}`,
        instanceCount,
        instanceData,
        instanceBuffer,
        visibleIndicesData,
        visibleIndicesBuffer,
        identityInstanceBindGroup,
        visibleInstanceBindGroup,
        materialBindGroup,
      });
    }

    this.blendBatchCursors = new Uint32Array(blendBatchCount);
    this.opaqueShadowBatches = this.batches.filter(batch => !batch.floor && batch.castShadow && !batch.castsTintedShadow);
    this.tintedShadowBatches = this.batches.filter(batch => !batch.floor && batch.castsTintedShadow);
    this.hasOpaqueCasters = this.opaqueShadowBatches.length > 0;
    this.hasTintedCasters = this.tintedShadowBatches.length > 0;
    this.glassBatches = this.batches.filter(batch => batch.glass);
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
    const uploadedSkins = new Map();
    let dirtyCaster = false;
    for (const batch of this.batches) {
      let instanceChanged = false;
      for (let slot = 0; slot < batch.instanceCount; slot++) {
        const part = this.sceneParts[batch.partIndices[slot]];
        if ((probeMapOf(part)?.data ?? null) !== batch.probeData) {
          throw new Error(`Reflection probe changes require a new renderer: ${part.name}. Fix: build a new WebGPUGlazeRenderer for the re-placed probes.`);
        }
        batch.parts[slot] = part;
        if (packWebGpuInstance(batch.instanceData, slot, part, batch.hasColorMap)) {
          instanceChanged = true;
        }
      }
      if (instanceChanged) {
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
      if ((instanceChanged || deformChanged) && !batch.floor && (batch.castShadow || batch.castsTintedShadow)) {
        dirtyCaster = true;
      }
    }
    this.fitBounds = undefined;
    if (this.receiverBox) this.receiverBox = boundsGrownByParts(this.receiverBox, parts, { includeMoving: true });
    if (dirtyCaster) {
      this.shadowsDirty = true;
      this.cachedShadowKey = null;
    }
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
    const colorBytesPerPixel = this.hdr && this.hdrColorFormat === 'rgba16float' ? 8 : 4;
    const msaaFactor = this.samples > 1 ? this.samples : 1;
    const colorTargetBytes = this.samples > 1
      ? this.targetWidth * this.targetHeight * colorBytesPerPixel * msaaFactor
      : 0;
    const hdrResolveBytes = this.hdr ? this.targetWidth * this.targetHeight * colorBytesPerPixel : 0;
    const depthTargetBytes = this.targetWidth * this.targetHeight * 4 * msaaFactor;
    const shadowBytes = this.shadowMapSize * this.shadowMapSize * 4;
    const tintShadowBytes = this.tintShadowTexture ? TINT_SHADOW_MAP_SIZE * TINT_SHADOW_MAP_SIZE * 8 : 0;
    const bloomBytes = (this.bloomChain?.byteLength() ?? 0) + (this.depthOfField?.byteLength() ?? 0);
    const cascadeBytes = this.cascades?.byteLength() ?? 0;
    const targetBytes = colorTargetBytes + hdrResolveBytes + bloomBytes + depthTargetBytes + shadowBytes + tintShadowBytes + cascadeBytes;
    const environmentBytes = (this.activeEnvironment?.bytes ?? 0) + (this.probes?.byteLength() ?? 0);
    return {
      geometryBytes: this.stats.geometryBytes,
      textureBytes: this.stats.textureBytes,
      targetBytes,
      environmentBytes,
      totalBytes: this.stats.geometryBytes + this.stats.textureBytes + targetBytes + environmentBytes,
    };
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
    // As on WebGL2, the cascades replace the opaque sun map; the one-texel map stays for the tint pass to test against.
    if (this.cascades) return 1;
    const resolvedLight = resolveShadowLight(this.world, lightDirection, this.shadowBounds, this.fittedShadowView(lightDirection));
    return sunShadowMapSize(resolvedLight.extent);
  }

  /** The box around every part where it rests, skinned parts included: where the sun's receivers end, which the cascades read. */
  receiverBounds() {
    if (this.receiverBox === undefined) this.receiverBox = sceneBoundsOfParts(this.fitParts, { includeMoving: true });
    return this.receiverBox;
  }

  withFittedNear(frame) {
    if (frame.near !== undefined || frame.projection === 'orthographic') return frame;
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

    floats.set(this.viewProjection, offsets.viewProjection);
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
    floats[offsets.ambientAndWorld + 3] = 0;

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

    uints[offsets.lightCounts] = lighting.pointCount;
    uints[offsets.lightCounts + 1] = lighting.spotCount;
    uints[offsets.lightCounts + 2] = lighting.areaCount;
    uints[offsets.lightCounts + 3] = shadowEnabled ? 1 : 0;

    if (lighting.pointCount > 0) {
      floats.set(lighting.positions.subarray(0, MAX_POINT_LIGHTS * 4), offsets.pointPositions);
      floats.set(lighting.colors.subarray(0, MAX_POINT_LIGHTS * 4), offsets.pointColors);
      floats.set(lighting.radii.subarray(0, MAX_POINT_LIGHTS), offsets.pointRadiiPacked);
    }
    if (lighting.spotCount > 0) {
      floats.set(lighting.spotPositions.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotPositions);
      floats.set(lighting.spotColors.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotColors);
      floats.set(lighting.spotDirections.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotDirections);
      floats.set(lighting.spotParameters.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotParameters);
    }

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
      if (bounced) {
        bounceX = bounced[0] - baseCoefficients[0];
        bounceY = bounced[1] - baseCoefficients[1];
        bounceZ = bounced[2] - baseCoefficients[2];
      }
    }
    floats[offsets.environmentBounce] = bounceX;
    floats[offsets.environmentBounce + 1] = bounceY;
    floats[offsets.environmentBounce + 2] = bounceZ;
    floats[offsets.environmentBounce + 3] = 0;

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
    });
  }

  /** Draws the opaque and masked sun casters into a depth pass whose group 0 is already set. Returns the draw calls. */
  drawOpaqueCasters(pass) {
    const deformedShadows = this.deformedShadowPipelines();
    let drawCalls = 0;
    let activeShadowKey = null;
    for (const batch of this.opaqueShadowBatches) {
      const maskMode = batch.alphaMode === 'mask' ? 'mask' : 'opaque';
      const shadowKey = `${maskMode}:${batch.deformed ? 1 : 0}`;
      if (shadowKey !== activeShadowKey) {
        const targetPipeline = batch.deformed
          ? (maskMode === 'mask' ? deformedShadows.shadowMaskPipeline : deformedShadows.shadowPipeline)
          : (maskMode === 'mask' ? this.pipelines.shadowMaskPipeline : this.pipelines.shadowPipeline);
        pass.setPipeline(targetPipeline);
        activeShadowKey = shadowKey;
      }
      pass.setBindGroup(1, batch.identityInstanceBindGroup);
      if (batch.deformed) {
        pass.setBindGroup(2, maskMode === 'mask' ? batch.materialBindGroup : this.defaultMaterialBindGroup);
        pass.setBindGroup(3, batch.deform.bindGroup);
      } else if (maskMode === 'mask') {
        pass.setBindGroup(2, batch.materialBindGroup);
      }
      drawIndexedGeometry(pass, batch, batch.instanceCount, 0, {
        withNormal: false,
        withUv: maskMode === 'mask',
      });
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
    // With cascades the sun map stays cleared, as on WebGL2: the slices hold the opaque casters.
    if (this.hasOpaqueCasters && !this.cascades) {
      shadowPass.setBindGroup(0, this.shadowFrameBindGroup);
      drawCalls += this.drawOpaqueCasters(shadowPass);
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
      let activeDeformed = null;
      for (const batch of this.tintedShadowBatches) {
        if (batch.deformed !== activeDeformed) {
          tintShadowPass.setPipeline(batch.deformed ? deformedShadows.tintShadowPipeline : this.tintShadowPipeline);
          activeDeformed = batch.deformed;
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

  ensureLitPipeline(batch, blendMode) {
    const key = blendMode === 'blend' ? batch.blendPipelineKey : batch.opaquePipelineKey;
    const cached = this.pipelines.litPipelines.get(key);
    if (cached) return { key, pipeline: cached };
    const pipeline = getOrCreateWebGpuLitPipeline(this.device, this.pipelines, this.layouts, {
      frontFace: batch.frontFace,
      cullMode: batch.cullMode,
      blendMode,
      deformed: batch.deformed,
      hasBaseMap: batch.hasBaseMap,
      height: batch.hasHeight ? this.heightShader : null,
      colorFormat: this.colorFormat,
      depthFormat: this.depthFormat,
      samples: this.samples,
      viewTransform: this.viewTransform,
      cascades: this.cascadeShader,
    });
    return { key, pipeline };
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

  render(frame) {
    if (this.disposed) return;
    if (frame.pass !== undefined) throw new Error('The WebGPU renderer draws no render pass into the canvas. Fix: await renderer.readObjectIds(frame) for the object ID image (#4364).');
    const width = Math.max(1, this.canvas.width || 300);
    const height = Math.max(1, this.canvas.height || 150);
    if (width !== this.targetWidth || height !== this.targetHeight) {
      this.createColorDepthTargets(width, height);
    }

    const environment = {
      lightDirection: [-3, 6, 4],
      fogColor: [0.35, 0.43, 0.43],
      fogDensity: 0.006,
      daylight: 1,
      ...this.environment,
      ...frame.environment,
    };
    environment.fogDensity ??= this.fittedFogDensity ?? 0.006;
    updateLightingState(this.lighting, environment, { world: this.world });

    let rebindFrame = this.ensureEnvironment(environment.map ?? null);
    if (this.hasTintedCasters && this.ensureTintShadowResources()) {
      rebindFrame = true;
    }
    const lightDirection = environment.lightDirection;
    const lightKey = `${lightDirection[0]},${lightDirection[1]},${lightDirection[2]}|${this.world ? 1 : 0}|${this.shadowBounds?.extent ?? ''}|${this.shadowBounds?.target?.join(',') ?? ''}`;
    const redrawShadows = this.shadowsDirty || this.cachedShadowKey !== lightKey;
    if (redrawShadows) {
      const fitted = this.fittedShadowView(lightDirection);
      const resolvedLight = resolveShadowLight(this.world, lightDirection, this.shadowBounds, fitted);
      const wantedShadowSize = this.cascades ? 1 : sunShadowMapSize(resolvedLight.extent);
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
    mat4.invert(this.inverseViewProjection, this.viewProjection);
    extractFrustumPlanes(this.viewProjection, this.frustumPlanes);
    const pixelsPerUnit = 0.5 * height * this.projection[5];
    const cascadeLayers = this.updateCascades(redrawShadows, height);

    this.writeFrameUniforms(frame, environment, this.cachedShadowBias, this.hasOpaqueCasters, this.hasTintedCasters);

    const effects = resolveEffects(frame.effects);
    const postEffects = webGpuPostEffectsActive(effects);
    if (postEffects && !this.hdr) {
      throw new Error('Post effects (depth of field, bloom, grade, vignette, grain, dither) need the WebGPU renderer opened with hdr: true. Pass hdr: true or draw this scene with WebGL2.');
    }
    const bloomActive = isBloomActive(effects);
    if (bloomActive) this.ensureBloomChain();
    const depthOfFieldActive = isDepthOfFieldActive(effects);
    if (depthOfFieldActive) this.ensureDepthOfField();

    const clearColor = clearColourFor(this.background, this.transparent);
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
        drawCasters: pass => (this.hasOpaqueCasters ? this.drawOpaqueCasters(pass) : 0),
        timestampWrites: this.gpuTimer ? first => this.gpuTimer.timestampWrites(first && !redrawShadows, false) : null,
      });
    }

    const swapView = this.backend.context.getCurrentTexture().createView();
    // A frame that blurs resolves into the depth of field texture, and the blur pass writes the frame bloom and the post pass read.
    const resolveDestination = this.hdr ? (depthOfFieldActive ? this.depthOfField.sceneView : this.hdrResolveView) : swapView;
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
    // Glass reads the opaque scene, so a frame with glass resolves it into the glass pass's texture and keeps colour and depth.
    const glassPass = this.glassBatches.length > 0 ? (this.glassPass ??= new this.glassModule.WebGpuGlassPass(this)) : null;
    if (glassPass) glassPass.prepareOpaquePass(colorAttachment, width, height);
    const depthStoreOp = depthOfFieldActive ? 'store' : 'discard';

    // With glass this variable moves on to the glass pass, which draws the blended parts after the glass, as on WebGL2.
    let opaquePass = encoder.beginRenderPass({
      label: 'glaze-webgpu-opaque-pass',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.msaaDepthView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: glassPass ? 'store' : depthStoreOp,
      },
      timestampWrites: this.gpuTimer?.timestampWrites(!redrawShadows && cascadeLayers.length === 0, !this.hdr && !glassPass),
    });
    const showEnvironmentBackground = Boolean(environment.map?.showBackground) && !this.activeEnvironment?.isFallback;
    if (showEnvironmentBackground) {
      opaquePass.setPipeline(this.pipelines.envBackgroundPipeline);
      opaquePass.setBindGroup(0, this.envBackgroundBindGroup);
      opaquePass.draw(3);
      drawCalls += 1;
    } else if (this.world) {
      opaquePass.setPipeline(this.pipelines.skyPipeline);
      opaquePass.setBindGroup(0, this.skyFrameBindGroup);
      opaquePass.draw(3);
      drawCalls += 1;
    }

    opaquePass.setBindGroup(0, this.frameBindGroup);
    let activeFrameBindGroup = this.frameBindGroup;
    let activePipelineKey = null;
    this.blendBatches.length = 0;

    for (const batch of this.batches) {
      if (batch.glass) continue;
      if (batch.alphaMode === 'blend') {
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
      opaquePass.setBindGroup(2, batch.materialBindGroup);
      if (batch.deformed) opaquePass.setBindGroup(3, batch.deform.bindGroup);

      if (!this.culling || batch.deformed) {
        opaquePass.setBindGroup(1, batch.identityInstanceBindGroup);
        drawIndexedGeometry(opaquePass, batch, batch.instanceCount, 0, { withNormal: true, withUv: batch.hasBaseMap });
        drawCalls += 1;
        trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
        continue;
      }

      const selection = batch.selection;
      selectInstances(selection, {
        instanceData: batch.instanceData,
        instanceCount: batch.instanceCount,
        stride: WEBGPU_INSTANCE_FLOATS,
        bounds: batch.bounds,
        levelErrors: batch.levelErrors,
        planes: this.frustumPlanes,
        viewProjection: this.viewProjection,
        pixelsPerUnit,
      });
      if (selection.visibleCount === 0) continue;
      if (selection.isEverything) {
        opaquePass.setBindGroup(1, batch.identityInstanceBindGroup);
        drawIndexedGeometry(opaquePass, batch, batch.instanceCount, 0, { withNormal: true, withUv: batch.hasBaseMap });
        drawCalls += 1;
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
      opaquePass.setBindGroup(1, batch.visibleInstanceBindGroup);
      for (let level = 0; level < batch.levels.length; level++) {
        const count = selection.counts[level];
        if (count === 0) continue;
        const levelGpu = batch.levels[level];
        drawIndexedGeometry(opaquePass, levelGpu, count, batch.levelStarts[level], { withNormal: true, withUv: batch.hasBaseMap });
        drawCalls += 1;
        trianglesDrawn += (levelGpu.indexCount / 3) * count;
      }
    }

    if (glassPass) {
      opaquePass.end();
      opaquePass = glassPass.record(encoder, this.glassBatches, {
        resolveTarget: resolveDestination,
        depthStoreOp,
        timestampWrites: this.gpuTimer?.timestampWrites(false, !this.hdr),
      });
      drawCalls += glassPass.drawCalls;
      trianglesDrawn += glassPass.trianglesDrawn;
      activePipelineKey = null;
      activeFrameBindGroup = null;
    }

    if (this.blendBatches.length > 0) {
      const runTotal = this.translucentOrder.sort(this.blendBatches, this.view);
      this.blendBatchCursors.fill(0);
      if (runTotal > this.blendRunStarts.length) {
        this.blendRunStarts = new Uint32Array(runTotal);
      }
      const sortedOrder = this.translucentOrder.order;
      const ownerInstanceIndices = this.translucentOrder.instances;
      let sortedOffset = 0;
      for (let run = 0; run < runTotal; run++) {
        const batchIndex = this.translucentOrder.runBatches[run];
        const count = this.translucentOrder.runCounts[run];
        const batch = this.blendBatches[batchIndex];
        this.blendRunStarts[run] = this.blendBatchCursors[batchIndex];
        for (let slot = 0; slot < count; slot++) {
          const orderedSlot = sortedOrder[sortedOffset + slot];
          batch.visibleIndicesData[this.blendBatchCursors[batchIndex]++] = ownerInstanceIndices[orderedSlot];
        }
        sortedOffset += count;
      }
      for (let batchIndex = 0; batchIndex < this.blendBatches.length; batchIndex++) {
        const written = this.blendBatchCursors[batchIndex];
        if (written > 0) {
          const batch = this.blendBatches[batchIndex];
          this.device.queue.writeBuffer(batch.visibleIndicesBuffer, 0, batch.visibleIndicesData.buffer, 0, written * 4);
        }
      }
      for (let run = 0; run < runTotal; run++) {
        const batchIndex = this.translucentOrder.runBatches[run];
        const count = this.translucentOrder.runCounts[run];
        const batch = this.blendBatches[batchIndex];
        const resolved = this.ensureLitPipeline(batch, 'blend');
        if (resolved.key !== activePipelineKey) {
          opaquePass.setPipeline(resolved.pipeline);
          activePipelineKey = resolved.key;
        }
        opaquePass.setBindGroup(1, batch.visibleInstanceBindGroup);
        const blendFrameBindGroup = this.frameBindGroupFor(batch);
        if (blendFrameBindGroup !== activeFrameBindGroup) {
          opaquePass.setBindGroup(0, blendFrameBindGroup);
          activeFrameBindGroup = blendFrameBindGroup;
        }
        opaquePass.setBindGroup(2, batch.materialBindGroup);
        if (batch.deformed) opaquePass.setBindGroup(3, batch.deform.bindGroup);
        drawIndexedGeometry(opaquePass, batch, count, this.blendRunStarts[run], { withNormal: true, withUv: batch.hasBaseMap });
        drawCalls += 1;
        trianglesDrawn += (batch.indexCount / 3) * count;
      }
    }
    opaquePass.end();

    if (depthOfFieldActive) {
      drawCalls += this.depthOfField.record(encoder, this.hdrResolveView, {
        inverseViewProjection: this.inverseViewProjection,
        eye: frame.eye,
        forward: [-this.view[2], -this.view[6], -this.view[10]],
        focusDistance: effects.depthOfField.focusDistance,
        blur: effects.depthOfField.blur,
      });
    }
    if (bloomActive) drawCalls += this.bloomChain.record(encoder, effects.bloom);

    if (this.hdr) {
      this.device.queue.writeBuffer(this.postUniformBuffer, 0, packPostUniforms(this.postUniformScratch, { width, height, effects, time: frame.time ?? 0 }));
      const postPass = encoder.beginRenderPass({
        label: 'glaze-webgpu-post-pass',
        colorAttachments: [{
          view: swapView,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
        timestampWrites: this.gpuTimer?.timestampWrites(false, true),
      });
      postPass.setPipeline(this.pipelines.postPipeline);
      postPass.setBindGroup(0, this.postBindGroup);
      postPass.draw(3);
      postPass.end();
      drawCalls += 1;
    }

    this.device.queue.submit([encoder.finish()]);
    this.stats.drawCalls = drawCalls;
    this.stats.trianglesDrawn = trianglesDrawn;
  }

  /**
   * Draws the object ID image for a camera frame and resolves to RGBA8 bytes laid out as `gl.readPixels` returns the WebGL2
   * object ID target (#4364). It is asynchronous because a GPU buffer maps asynchronously.
   */
  async readObjectIds(frame) {
    const { readWebGpuObjectIds } = await loadObjectIdModule();
    return readWebGpuObjectIds(this, frame);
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
    this.gpuTimer?.dispose?.();
    this.frameUniformBuffer?.destroy?.();
    this.postUniformBuffer?.destroy?.();
    this.shadowTexture?.destroy?.();
    this.tintShadowTexture?.destroy?.();
    this.fallbackTintTexture?.destroy?.();
    this.cascades?.dispose();
    this.probes?.dispose();
    this.glassPass?.dispose();
    this.noProbeUniforms?.destroy?.();
    this.fallbackCascadeTexture?.destroy?.();
    this.fallbackCascadeUniforms?.destroy?.();
    this.msaaColorTexture?.destroy?.();
    this.msaaDepthTexture?.destroy?.();
    this.hdrResolveTexture?.destroy?.();
    this.releaseBloomChain();
    this.releaseDepthOfField();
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

export async function createWebGpuGlazeRenderer(canvas, parts, options = {}) {
  return WebGPUGlazeRenderer.create(canvas, parts, options);
}
