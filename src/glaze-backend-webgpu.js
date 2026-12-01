import { mat3, mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';
import { clearColourFor, resolveBackground } from './clear-colour.js';
import { DEFAULT_SUN_ANGULAR_RADIUS } from './environment-shading.js';
import { WebGL2GlazeBackend } from './glaze-backend-webgl2.js';
import { createFallbackWebGpuEnvironment, createWebGpuEnvironmentResources } from './glaze-webgpu-environment.js';
import {
  FRAME_UNIFORM_BYTES,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  WEBGPU_INSTANCE_BYTES,
  WEBGPU_INSTANCE_FLOATS,
  createWebGpuEnvironmentBackgroundShader,
  createWebGpuOpaqueShader,
  createWebGpuPostShader,
  createWebGpuShadowShader,
  createWebGpuSkyShader,
  createWebGpuTintShadowShader,
} from './glaze-webgpu-shaders.js';
import { MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS, createLightingState, updateLightingState } from './lighting.js';
import { fittedNearPlane, sceneBoundsOfParts } from './near-plane-fit.js';
import { InstanceSelection, extractFrustumPlanes, geometryBoundingSphere, selectInstances } from './render-culling.js';
import { materialTags } from './shader-registry.js';
import { fitWorldShadowView, resolveShadowLight, shadowBiasPerSlope, sunShadowMapSize, writeShadowLightMatrix } from './shadow-light.js';
import { fitStudioShadowView } from './studio-shadow-fit.js';
import { TranslucentOrder } from './translucent-order.js';
import { VIEW_TRANSFORM_NAMES } from './view-transform-names.js';
import { acquireWebGpuDevice, isWebGpuAvailable } from './webgpu-device.js';

const DEFAULT_MSAA_SAMPLES = 4;
const DEFAULT_SHADOW_DEPTH_BIAS = 1;
const DEFAULT_SHADOW_SLOPE_BIAS = 1;
const TINT_SHADOW_MAP_SIZE = 1024;
const SUPPORTED_TAGS = new Set([undefined, 'surface', 'floor', 'unlit']);
const SUPPORTED_ALPHA_MODES = new Set([undefined, 'opaque', 'mask', 'blend']);
const ALPHA_MODE_CODES = Object.freeze({ opaque: 0, mask: 1, blend: 2, add: 3 });

function gpuBufferUsageFlags() {
  return globalThis.GPUBufferUsage ?? {
    VERTEX: 0x0020,
    INDEX: 0x0010,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
    COPY_DST: 0x0008,
  };
}

function gpuTextureUsageFlags() {
  return globalThis.GPUTextureUsage ?? {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    RENDER_ATTACHMENT: 0x10,
  };
}

function gpuShaderStageFlags() {
  return globalThis.GPUShaderStage ?? {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
    COMPUTE: 0x4,
  };
}

function isMirroredMatrix(matrix) {
  const determinant = matrix[0] * (matrix[5] * matrix[10] - matrix[6] * matrix[9])
    - matrix[4] * (matrix[1] * matrix[10] - matrix[2] * matrix[9])
    + matrix[8] * (matrix[1] * matrix[6] - matrix[2] * matrix[5]);
  return determinant < 0;
}

function computeStudioFloorHeight(parts) {
  let bottom = Infinity;
  let top = -Infinity;
  for (const part of parts) {
    if (!part.geometry?.positions?.length || !part.matrix) continue;
    const { minimum, maximum } = geometryBoundingSphere(part.geometry);
    let low = part.matrix[13];
    let spread = 0;
    for (let axis = 0; axis < 3; axis++) {
      const scale = part.matrix[1 + axis * 4];
      low += Math.min(scale * minimum[axis], scale * maximum[axis]);
      spread += Math.abs(scale) * (maximum[axis] - minimum[axis]);
    }
    bottom = Math.min(bottom, low);
    top = Math.max(top, low + spread);
  }
  const height = top - bottom;
  return 0.019 - bottom > height * 0.1 ? bottom + height * 0.02 : 0.019;
}

function createStudioFloorPart(height) {
  return {
    name: 'Studio floor',
    geometry: {
      positions: new Float32Array([-100, height, -100, -100, height, 100, 100, height, 100, 100, height, -100]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    },
    matrix: mat4.create(),
    material: { color: [0.04, 0.05, 0.06], metallic: 0, roughness: 1, emission: 0, tag: 'floor' },
  };
}

/** Reports whether the WebGPU Slice 4 path (opaque + mask + blend, IBL, HDR post, LODs) supports `parts` and `options`. */
export function supportsWebGpuGlazeScene(parts, options = {}) {
  if (!Array.isArray(parts)) return { supported: false, reason: 'parts must be an array' };
  if (options.depth) return { supported: false, reason: 'depth target readback requires WebGL2' };
  if (options.transparent) return { supported: false, reason: 'transparent canvas grading requires WebGL2' };
  if ((options.environment?.volumeFog?.density ?? 0) > 0) return { supported: false, reason: 'volume fog requires WebGL2' };
  if ((options.environment?.areaLights?.length ?? 0) > 0) return { supported: false, reason: 'area lights require WebGL2' };
  for (const part of parts) {
    const material = part?.material ?? {};
    const alphaMode = material.alphaMode;
    if (!SUPPORTED_ALPHA_MODES.has(alphaMode)) return { supported: false, reason: `alphaMode "${alphaMode}" requires WebGL2` };
    if (!SUPPORTED_TAGS.has(material.tag)) return { supported: false, reason: `material tag "${material.tag}" requires WebGL2` };
    if (part.skin || part.morph || part.crowd) return { supported: false, reason: 'skin/morph/crowd deformation requires WebGL2' };
    if (material.normalMap || material.metallicRoughnessMap || material.occlusionMap || material.emissiveMap) {
      return { supported: false, reason: 'additional material texture maps require WebGL2' };
    }
    if ((material.transmission ?? 0) > 0 || (material.coat ?? 0) > 0 || material.sheen || material.snippet) {
      return { supported: false, reason: 'advanced material layers require WebGL2' };
    }
  }
  return { supported: true, reason: null };
}

/** WebGPU backend handle holding the shared GPUDevice and configured canvas context (#901). */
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
    // Shared GPUDevice stays open for other Crucible callers (e.g. Cook WebGPU path tracer); unconfigure only our canvas.
    this.context.unconfigure?.();
  }
}

export async function createWebGpuGlazeBackend(canvas, options = {}) {
  return WebGPUGlazeBackend.create(canvas, options);
}

/**
 * Selects the requested Glaze graphics backend (`'auto'`, `'webgpu'`, or `'webgl2'`). In `'auto'` mode, uses WebGPU
 * when available and falls back to WebGL2 cleanly when WebGPU or an adapter is missing.
 */
export async function createPreferredGlazeBackend(canvas, { backend = 'auto', transparent = false, ...rest } = {}) {
  if (backend === 'webgl2') return WebGL2GlazeBackend.create(canvas, { transparent });
  if (backend === 'webgpu') return WebGPUGlazeBackend.create(canvas, { transparent, ...rest });
  if (backend !== 'auto') {
    throw new RangeError(`Glaze backend "${backend}" is unsupported. Pass "auto", "webgpu", or "webgl2".`);
  }
  if (isWebGpuAvailable()) {
    try {
      return await WebGPUGlazeBackend.create(canvas, { transparent, ...rest });
    } catch {
      return WebGL2GlazeBackend.create(canvas, { transparent });
    }
  }
  return WebGL2GlazeBackend.create(canvas, { transparent });
}

function alignBytes4(byteLength) {
  return Math.max(4, Math.ceil(byteLength / 4) * 4);
}

function createBufferWithData(device, typedArray, usage, label) {
  const paddedByteLength = alignBytes4(typedArray.byteLength);
  const buffer = device.createBuffer({
    label,
    size: paddedByteLength,
    usage: usage | gpuBufferUsageFlags().COPY_DST,
  });
  device.queue.writeBuffer(buffer, 0, typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  return buffer;
}

function ensureFloat32Buffer(value, vertexCount, components) {
  if (value instanceof Float32Array && value.length >= vertexCount * components) return value;
  const filled = new Float32Array(vertexCount * components);
  if (value && value.length) filled.set(value.subarray ? value.subarray(0, filled.length) : value.slice(0, filled.length));
  return filled;
}

function ensureUint32Indices(geometry) {
  const indices = geometry.indices;
  if (indices instanceof Uint32Array) return indices;
  if (indices instanceof Uint16Array || Array.isArray(indices)) return Uint32Array.from(indices);
  const vertexCount = Math.floor((geometry.positions?.length ?? 0) / 3);
  const sequential = new Uint32Array(vertexCount);
  for (let index = 0; index < vertexCount; index++) sequential[index] = index;
  return sequential;
}

function packWebGpuInstance(target, instanceIndex, part, hasBaseMap) {
  const offset = instanceIndex * WEBGPU_INSTANCE_FLOATS;
  const visible = part.visible !== false && part.visibility?.visible !== false && part.opacityScale?.value !== 0;
  const material = part.material ?? {};
  if (!visible) {
    target.fill(0, offset, offset + 28);
  } else {
    target.set(part.matrix, offset);
    const normalMatrix = mat3.create();
    if (mat3.normalFromMat4(normalMatrix, part.matrix)) {
      target[offset + 16] = normalMatrix[0];
      target[offset + 17] = normalMatrix[1];
      target[offset + 18] = normalMatrix[2];
      target[offset + 19] = material.doubleSided ? 1 : 0;
      target[offset + 20] = normalMatrix[3];
      target[offset + 21] = normalMatrix[4];
      target[offset + 22] = normalMatrix[5];
      target[offset + 23] = 0;
      target[offset + 24] = normalMatrix[6];
      target[offset + 25] = normalMatrix[7];
      target[offset + 26] = normalMatrix[8];
      target[offset + 27] = 0;
    }
  }
  const color = material.color ?? [0.8, 0.8, 0.8];
  const emissiveColor = material.emissiveColor ?? color;
  target[offset + 28] = color[0];
  target[offset + 29] = color[1];
  target[offset + 30] = color[2];
  target[offset + 31] = material.metallic ?? 0;
  target[offset + 32] = material.roughness ?? 0.5;
  target[offset + 33] = material.emission ?? 0;
  target[offset + 34] = materialTags[material.tag] ?? 0;
  target[offset + 35] = part.receiveShadow === false ? 1 : 0;
  target[offset + 36] = emissiveColor[0];
  target[offset + 37] = emissiveColor[1];
  target[offset + 38] = emissiveColor[2];
  target[offset + 39] = hasBaseMap ? 1 : 0;
  const opacityScale = part.opacityScale?.value ?? 1;
  target[offset + 40] = (material.opacity ?? 1) * opacityScale;
  target[offset + 41] = material.alphaCutoff ?? 0.5;
  target[offset + 42] = ALPHA_MODE_CODES[material.alphaMode ?? 'opaque'] ?? 0;
  target[offset + 43] = Math.min(material.specular ?? 1, 1);
}

function createSolidWhiteFloat16Texture(device, label) {
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label,
    size: [1, 1, 1],
    format: 'rgba16float',
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    new Uint16Array([0x3c00, 0x3c00, 0x3c00, 0x3c00]),
    { bytesPerRow: 8, rowsPerImage: 1 },
    [1, 1, 1],
  );
  return texture;
}

function createSolidWhiteTexture(device) {
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label: 'glaze-webgpu-white',
    size: [1, 1, 1],
    format: 'rgba8unorm',
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    new Uint8Array([255, 255, 255, 255]),
    { bytesPerRow: 4, rowsPerImage: 1 },
    [1, 1, 1],
  );
  return texture;
}

function uploadBaseMapTexture(device, mapDescriptor) {
  if (!mapDescriptor?.data) return null;
  const width = mapDescriptor.width;
  const height = mapDescriptor.height;
  if (!(width > 0 && height > 0)) return null;
  const bytes = mapDescriptor.data instanceof Uint8Array ? mapDescriptor.data : new Uint8Array(mapDescriptor.data);
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label: 'glaze-webgpu-basemap',
    size: [width, height, 1],
    format: 'rgba8unorm',
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    bytes,
    { bytesPerRow: width * 4, rowsPerImage: height },
    [width, height, 1],
  );
  return { texture, bytes: bytes.byteLength };
}

/** WebGPU Glaze renderer supporting opaque/mask/blend PBR, HDRI IBL, HDR post, shadows, culling and LODs (#901). */
export class WebGPUGlazeRenderer {
  constructor(backend, parts, options = {}) {
    this.backend = backend;
    this.device = backend.device;
    this.gpu = backend.gpu;
    this.canvas = backend.canvas;
    this.world = Boolean(options.world);
    this.ground = options.ground ?? true;
    this.hdr = Boolean(options.hdr);
    this.culling = options.culling ?? true;
    this.samples = Math.max(1, options.samples ?? DEFAULT_MSAA_SAMPLES);
    this.environment = options.environment ?? {};
    this.shadowBounds = options.shadowBounds ?? {};
    this.background = options.background ? resolveBackground(options.background) : null;
    this.transparent = Boolean(options.transparent);
    this.viewTransform = options.viewTransform ?? 'aces';
    if (!VIEW_TRANSFORM_NAMES.includes(this.viewTransform)) {
      throw new RangeError(`viewTransform must be one of ${VIEW_TRANSFORM_NAMES.join(', ')}.`);
    }
    this.pixelRatio = options.pixelRatio ?? 1.5;

    this.sceneParts = this.ground && !this.world ? [...parts, createStudioFloorPart(computeStudioFloorHeight(parts))] : [...parts];
    this.fitParts = [...parts];
    this.fitBounds = undefined;
    this.lighting = createLightingState();
    this.view = mat4.create();
    this.projection = mat4.create();
    this.viewProjection = mat4.create();
    this.inverseViewProjection = mat4.create();
    this.lightProjection = mat4.create();
    this.frustumPlanes = new Float32Array(24);
    this.translucentOrder = new TranslucentOrder(WEBGPU_INSTANCE_FLOATS);
    this.frameUniformFloats = new Float32Array(FRAME_UNIFORM_FLOATS);
    this.frameUniformUintView = new Uint32Array(this.frameUniformFloats.buffer);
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
    const backend = await WebGPUGlazeBackend.create(canvas, { transparent: Boolean(options.transparent) });
    return new WebGPUGlazeRenderer(backend, parts, options);
  }

  initializeResources() {
    const device = this.device;
    const bufferUsage = gpuBufferUsageFlags();
    const shaderStage = gpuShaderStageFlags();

    this.frameUniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-frame-uniforms',
      size: FRAME_UNIFORM_BYTES,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    if (this.hdr) {
      this.postUniformBuffer = device.createBuffer({
        label: 'glaze-webgpu-post-uniforms',
        size: 16,
        usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
      });
    }

    this.frameBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-frame-layout',
      entries: [
        { binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: shaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 3, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 5, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 7, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    this.tintFrameBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-tint-frame-layout',
      entries: [
        { binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: shaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      ],
    });
    this.shadowFrameBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-shadow-frame-layout',
      entries: [
        { binding: 0, visibility: shaderStage.VERTEX, buffer: { type: 'uniform' } },
      ],
    });
    this.skyFrameBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-sky-frame-layout',
      entries: [
        { binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.envBackgroundBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-env-bg-layout',
      entries: [
        { binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.instanceBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-instance-layout',
      entries: [
        { binding: 0, visibility: shaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: shaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.materialBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-material-layout',
      entries: [
        { binding: 0, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    if (this.hdr) {
      this.postBindGroupLayout = device.createBindGroupLayout({
        label: 'glaze-webgpu-post-layout',
        entries: [
          { binding: 0, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 2, visibility: shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        ],
      });
    }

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
    this.defaultMaterialBindGroup = device.createBindGroup({
      layout: this.materialBindGroupLayout,
      entries: [
        { binding: 0, resource: this.whiteTexture.createView() },
        { binding: 1, resource: this.baseSampler },
      ],
    });

    this.fallbackEnvironment = createFallbackWebGpuEnvironment(device);
    this.activeEnvironment = this.fallbackEnvironment;
    this.environmentResources = null;
    this.fallbackTintTexture = createSolidWhiteFloat16Texture(device, 'glaze-webgpu-tint-fallback');
    this.tintShadowTexture = null;
    this.tintShadowPipeline = null;

    this.createColorDepthTargets(Math.max(1, this.canvas.width || 300), Math.max(1, this.canvas.height || 150));
    this.createPipelines();
    this.buildBatches();

    this.shadowMapSize = this.computeShadowMapSize();
    this.createShadowResources(this.shadowMapSize);
    if (this.batches.some(batch => !batch.floor && batch.castsTintedShadow)) {
      this.ensureTintShadowResources();
    }
    this.ensureEnvironment(this.environment.map ?? null);
    this.rebuildFrameBindGroups();
    this.shadowFrameBindGroup = device.createBindGroup({
      layout: this.shadowFrameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });
    this.skyFrameBindGroup = device.createBindGroup({
      layout: this.skyFrameBindGroupLayout,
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

  rebuildFrameBindGroups() {
    const environment = this.activeEnvironment ?? this.fallbackEnvironment;
    const tintTexture = this.tintShadowTexture ?? this.fallbackTintTexture;
    this.frameBindGroup = this.device.createBindGroup({
      layout: this.frameBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: this.shadowTexture.createView() },
        { binding: 2, resource: this.shadowSampler },
        { binding: 3, resource: environment.specularTexture.createView() },
        { binding: 4, resource: environment.repeatSampler },
        { binding: 5, resource: environment.brdfTexture.createView() },
        { binding: 6, resource: environment.clampSampler },
        { binding: 7, resource: tintTexture.createView() },
      ],
    });
    this.tintFrameBindGroup = this.device.createBindGroup({
      layout: this.tintFrameBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: this.shadowTexture.createView() },
        { binding: 2, resource: this.shadowSampler },
      ],
    });
    this.envBackgroundBindGroup = this.device.createBindGroup({
      layout: this.envBackgroundBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: environment.specularTexture.createView() },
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
      this.tintShadowMapSize = TINT_SHADOW_MAP_SIZE;
      changed = true;
    }
    if (!this.tintShadowPipeline) {
      const tintModule = device.createShaderModule({ label: 'glaze-webgpu-tint-shadow', code: createWebGpuTintShadowShader() });
      this.tintShadowPipeline = device.createRenderPipeline({
        label: 'glaze-webgpu-tint-shadow-pipeline',
        layout: device.createPipelineLayout({
          bindGroupLayouts: [this.tintFrameBindGroupLayout, this.instanceBindGroupLayout, this.materialBindGroupLayout],
        }),
        vertex: {
          module: tintModule,
          entryPoint: 'vertexMain',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
          ],
        },
        fragment: {
          module: tintModule,
          entryPoint: 'fragmentMain',
          targets: [{
            format: 'rgba16float',
            blend: {
              color: { srcFactor: 'zero', dstFactor: 'src', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'min' },
            },
          }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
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
    this.targetWidth = width;
    this.targetHeight = height;

    const colorFormat = this.hdr ? 'rgba16float' : this.backend.format;
    if (this.samples > 1) {
      this.msaaColorTexture = device.createTexture({
        label: 'glaze-webgpu-msaa-color',
        size: [width, height, 1],
        sampleCount: this.samples,
        format: colorFormat,
        usage: usage.RENDER_ATTACHMENT,
      });
    } else {
      this.msaaColorTexture = null;
    }
    this.msaaDepthTexture = device.createTexture({
      label: 'glaze-webgpu-msaa-depth',
      size: [width, height, 1],
      sampleCount: this.samples,
      format: 'depth32float',
      usage: usage.RENDER_ATTACHMENT,
    });

    if (this.hdr) {
      this.hdrResolveTexture = device.createTexture({
        label: 'glaze-webgpu-hdr-resolve',
        size: [width, height, 1],
        format: 'rgba16float',
        usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
      });
      device.queue.writeBuffer(this.postUniformBuffer, 0, new Float32Array([width, height, 0, 0]));
      this.postBindGroup = device.createBindGroup({
        label: 'glaze-webgpu-post-bind-group',
        layout: this.postBindGroupLayout,
        entries: [
          { binding: 0, resource: this.hdrResolveTexture.createView() },
          { binding: 1, resource: this.postSampler },
          { binding: 2, resource: { buffer: this.postUniformBuffer } },
        ],
      });
    } else {
      this.hdrResolveTexture = null;
      this.postBindGroup = null;
    }
  }

  createPipelines() {
    const device = this.device;
    const colorFormat = this.hdr ? 'rgba16float' : this.backend.format;
    const shadowModule = device.createShaderModule({ label: 'glaze-webgpu-shadow', code: createWebGpuShadowShader({ alphaMask: false }) });
    const shadowMaskModule = device.createShaderModule({ label: 'glaze-webgpu-shadow-mask', code: createWebGpuShadowShader({ alphaMask: true }) });
    this.opaqueModule = device.createShaderModule({
      label: 'glaze-webgpu-opaque',
      code: createWebGpuOpaqueShader({ viewTransform: this.viewTransform }),
    });
    const skyModule = device.createShaderModule({ label: 'glaze-webgpu-sky', code: createWebGpuSkyShader() });
    const envBgModule = device.createShaderModule({
      label: 'glaze-webgpu-env-bg',
      code: createWebGpuEnvironmentBackgroundShader({ viewTransform: this.viewTransform }),
    });

    this.shadowPipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-shadow-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.shadowFrameBindGroupLayout, this.instanceBindGroupLayout] }),
      vertex: {
        module: shadowModule,
        entryPoint: 'vertexMain',
        buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: DEFAULT_SHADOW_DEPTH_BIAS,
        depthBiasSlopeScale: DEFAULT_SHADOW_SLOPE_BIAS,
      },
    });

    this.shadowMaskPipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-shadow-mask-pipeline',
      layout: device.createPipelineLayout({
        bindGroupLayouts: [this.shadowFrameBindGroupLayout, this.instanceBindGroupLayout, this.materialBindGroupLayout],
      }),
      vertex: {
        module: shadowMaskModule,
        entryPoint: 'vertexMain',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
        ],
      },
      fragment: { module: shadowMaskModule, entryPoint: 'fragmentMaskMain', targets: [] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: DEFAULT_SHADOW_DEPTH_BIAS,
        depthBiasSlopeScale: DEFAULT_SHADOW_SLOPE_BIAS,
      },
    });

    this.opaqueLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.frameBindGroupLayout, this.instanceBindGroupLayout, this.materialBindGroupLayout],
    });
    this.litPipelines = new Map();

    this.skyPipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-sky-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.skyFrameBindGroupLayout] }),
      vertex: { module: skyModule, entryPoint: 'vertexMain' },
      fragment: { module: skyModule, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: this.samples },
    });

    this.envBackgroundPipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-env-bg-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.envBackgroundBindGroupLayout] }),
      vertex: { module: envBgModule, entryPoint: 'vertexMain' },
      fragment: { module: envBgModule, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: this.samples },
    });

    if (this.hdr) {
      const postModule = device.createShaderModule({
        label: 'glaze-webgpu-post',
        code: createWebGpuPostShader({ viewTransform: this.viewTransform }),
      });
      this.postPipeline = device.createRenderPipeline({
        label: 'glaze-webgpu-post-pipeline',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.postBindGroupLayout] }),
        vertex: { module: postModule, entryPoint: 'vertexMain' },
        fragment: { module: postModule, entryPoint: 'fragmentMain', targets: [{ format: this.backend.format }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
    }
  }

  pipelineFor(frontFace, cullMode, blendMode) {
    const key = `${frontFace}:${cullMode}:${blendMode}`;
    let pipeline = this.litPipelines.get(key);
    if (pipeline) return pipeline;
    const colorFormat = this.hdr ? 'rgba16float' : this.backend.format;
    const isBlended = blendMode === 'blend';
    const target = isBlended
      ? {
          format: colorFormat,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }
      : { format: colorFormat };

    pipeline = this.device.createRenderPipeline({
      label: `glaze-webgpu-lit-${key}`,
      layout: this.opaqueLayout,
      vertex: {
        module: this.opaqueModule,
        entryPoint: 'vertexMain',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
          { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
        ],
      },
      fragment: { module: this.opaqueModule, entryPoint: 'fragmentMain', targets: [target] },
      primitive: { topology: 'triangle-list', cullMode, frontFace },
      depthStencil: { format: 'depth32float', depthWriteEnabled: !isBlended, depthCompare: 'less' },
      multisample: { count: this.samples },
    });
    this.litPipelines.set(key, pipeline);
    return pipeline;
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

    const getMaterialBindGroup = (baseMap) => {
      if (!baseMap) return { bindGroup: this.defaultMaterialBindGroup, hasBaseMap: false };
      let cached = textureCache.get(baseMap);
      if (!cached) {
        const uploaded = uploadBaseMapTexture(device, baseMap);
        if (!uploaded) return { bindGroup: this.defaultMaterialBindGroup, hasBaseMap: false };
        this.gpuTextures.push(uploaded.texture);
        textureBytes += uploaded.bytes;
        const bindGroup = device.createBindGroup({
          layout: this.materialBindGroupLayout,
          entries: [
            { binding: 0, resource: uploaded.texture.createView() },
            { binding: 1, resource: this.baseSampler },
          ],
        });
        cached = { bindGroup, hasBaseMap: true };
        textureCache.set(baseMap, cached);
      }
      return cached;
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

    for (const part of this.sceneParts) {
      const mirrored = isMirroredMatrix(part.matrix);
      const floor = part.material?.tag === 'floor';
      const castShadow = part.castShadow !== false && !floor;
      const doubleSided = Boolean(part.material?.doubleSided);
      const alphaMode = part.material?.alphaMode ?? 'opaque';
      const baseMap = part.material?.baseMap ?? null;
      const lodKey = part.lods?.map(level => `${idFor(level.geometry)}:${level.error ?? 0}`).join('|') ?? '';
      const key = `${idFor(part.geometry)},${lodKey},${idFor(baseMap)},${alphaMode},${doubleSided ? 1 : 0},${mirrored ? 1 : 0},${castShadow ? 1 : 0},${floor ? 1 : 0}`;
      let list = groups.get(key);
      if (!list) {
        list = { geometry: part.geometry, lods: part.lods ?? [], baseMap, alphaMode, doubleSided, mirrored, castShadow, floor, parts: [] };
        groups.set(key, list);
      }
      list.parts.push(part);
    }

    this.batches = [];
    for (const group of groups.values()) {
      const levelZeroGpu = getGeometryGpu(group.geometry);
      const extraLods = group.lods.filter(level => level?.geometry && level.geometry !== group.geometry && level.level !== 0);
      const levels = [levelZeroGpu, ...extraLods.map(level => getGeometryGpu(level.geometry))];
      const levelErrors = [0, ...extraLods.map(level => level.error ?? 0)];
      const bounds = geometryBoundingSphere(group.geometry);
      const { bindGroup: materialBindGroup, hasBaseMap } = getMaterialBindGroup(group.baseMap);
      const instanceCount = group.parts.length;
      const instanceData = new Float32Array(instanceCount * WEBGPU_INSTANCE_FLOATS);
      const identityIndices = new Uint32Array(instanceCount);
      for (let index = 0; index < instanceCount; index++) {
        packWebGpuInstance(instanceData, index, group.parts[index], hasBaseMap);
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
        layout: this.instanceBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: instanceBuffer } },
          { binding: 1, resource: { buffer: identityIndicesBuffer } },
        ],
      });
      const visibleInstanceBindGroup = device.createBindGroup({
        layout: this.instanceBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: instanceBuffer } },
          { binding: 1, resource: { buffer: visibleIndicesBuffer } },
        ],
      });

      this.batches.push({
        ...levelZeroGpu,
        levels,
        levelErrors,
        bounds,
        sortCenter: bounds.center,
        selection: new InstanceSelection(instanceCount, levels.length),
        parts: group.parts,
        alphaMode: group.alphaMode,
        cullMode: group.doubleSided ? 'none' : 'back',
        mirrored: group.mirrored,
        castShadow: group.castShadow && group.alphaMode !== 'blend',
        castsTintedShadow: group.castShadow && group.alphaMode === 'blend',
        floor: group.floor,
        hasBaseMap,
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
    this.stats.geometryBytes = geometryBytes;
    this.stats.textureBytes = textureBytes;
  }

  /** Updates instance matrices/material scalars in place without rebuilding pipelines or buffers. */
  updateParts(parts) {
    if (Array.isArray(parts)) {
      const count = Math.min(parts.length, this.fitParts.length);
      for (let index = 0; index < count; index++) {
        this.sceneParts[index] = parts[index];
        this.fitParts[index] = parts[index];
      }
    }
    for (const batch of this.batches) {
      for (let index = 0; index < batch.instanceCount; index++) {
        packWebGpuInstance(batch.instanceData, index, batch.parts[index], batch.hasBaseMap);
      }
      this.device.queue.writeBuffer(
        batch.instanceBuffer,
        0,
        batch.instanceData.buffer,
        batch.instanceData.byteOffset,
        batch.instanceData.byteLength,
      );
    }
    this.fitBounds = undefined;
  }

  memoryReport() {
    const colorBytesPerPixel = this.hdr ? 8 : 4;
    const msaaFactor = this.samples > 1 ? this.samples : 1;
    const colorTargetBytes = this.targetWidth * this.targetHeight * colorBytesPerPixel * (this.samples > 1 ? msaaFactor : 0);
    const hdrResolveBytes = this.hdr ? this.targetWidth * this.targetHeight * 8 : 0;
    const depthTargetBytes = this.targetWidth * this.targetHeight * 4 * msaaFactor;
    const shadowBytes = this.shadowMapSize * this.shadowMapSize * 4;
    const tintShadowBytes = this.tintShadowTexture ? TINT_SHADOW_MAP_SIZE * TINT_SHADOW_MAP_SIZE * 8 : 0;
    const targetBytes = colorTargetBytes + hdrResolveBytes + depthTargetBytes + shadowBytes + tintShadowBytes;
    const environmentBytes = this.activeEnvironment?.bytes ?? 0;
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
    const casters = this.batches.filter(batch => !batch.floor && (batch.castShadow || batch.castsTintedShadow)).flatMap(batch => batch.parts);
    if (casters.length === 0) return null;
    if (this.world) return fitWorldShadowView(sceneBoundsOfParts(casters));
    const receivers = this.batches.filter(batch => !batch.floor).flatMap(batch => batch.parts);
    return fitStudioShadowView(casters, receivers, lightDirection);
  }

  computeShadowMapSize(lightDirection = this.environment.lightDirection) {
    const resolvedLight = resolveShadowLight(this.world, lightDirection, this.shadowBounds, this.fittedShadowView?.(lightDirection) ?? null);
    return sunShadowMapSize(resolvedLight.extent);
  }

  withFittedNear(frame) {
    if (frame.near !== undefined || frame.projection === 'orthographic') return frame;
    if (this.fitBounds === undefined) this.fitBounds = sceneBoundsOfParts(this.fitParts);
    if (!this.fitBounds) return frame;
    const far = frame.far ?? (this.world ? 600 : 100);
    const near = fittedNearPlane(this.fitBounds, this.view, far);
    return near === 0.1 ? frame : { ...frame, near };
  }

  writeFrameUniforms(frame, environment, shadowBias, shadowEnabled, tintedShadowEnabled = false) {
    const floats = this.frameUniformFloats;
    const uints = this.frameUniformUintView;
    const offsets = FRAME_UNIFORM_OFFSETS;
    const lighting = this.lighting;
    const environmentMap = environment.map ?? null;
    const envActive = Boolean(environmentMap) && !this.activeEnvironment?.isFallback;

    floats.fill(0);
    floats.set(this.viewProjection, offsets.viewProjection);
    floats.set(this.lightProjection, offsets.lightProjection);
    floats.set(this.inverseViewProjection, offsets.inverseViewProjection);
    floats.set([frame.eye[0], frame.eye[1], frame.eye[2], frame.exposure ?? 1], offsets.eyeAndExposure);
    floats.set([...environment.lightDirection, shadowBias], offsets.lightDirectionAndBias);
    floats.set([...lighting.keyColor, lighting.fillIntensity], offsets.keyColorAndFill);
    floats.set([lighting.ambientIntensity, this.world ? 1 : 0, environment.daylight, 0], offsets.ambientAndWorld);
    floats.set([...environment.fogColor, environment.fogDensity], offsets.fogAndFloor);
    const skyTop = environment.skyTop ?? [0.20, 0.38, 0.52];
    const skyBottom = environment.skyBottom ?? [0.62, 0.70, 0.67];
    floats.set([...skyTop, frame.time ?? 0], offsets.skyTopAndTime);
    floats.set([...skyBottom, environment.daylight], offsets.skyBottomAndDaylight);
    floats.set(lighting.fillColors.subarray(0, 4), offsets.fillColor0);
    floats.set(lighting.fillColors.subarray(4, 8), offsets.fillColor1);
    floats.set([...lighting.ambientColor, lighting.ambientMix], offsets.ambientSkyAndMix);
    floats.set([...lighting.ambientGroundDelta, lighting.specularAntiAliasing], offsets.ambientGroundDelta);

    uints[offsets.lightCounts] = lighting.pointCount;
    uints[offsets.lightCounts + 1] = lighting.spotCount;
    uints[offsets.lightCounts + 2] = lighting.areaCount;
    uints[offsets.lightCounts + 3] = shadowEnabled ? 1 : 0;

    floats.set(lighting.positions.subarray(0, MAX_POINT_LIGHTS * 4), offsets.pointPositions);
    floats.set(lighting.colors.subarray(0, MAX_POINT_LIGHTS * 4), offsets.pointColors);
    floats.set(lighting.radii.subarray(0, MAX_POINT_LIGHTS), offsets.pointRadiiPacked);
    floats.set(lighting.spotPositions.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotPositions);
    floats.set(lighting.spotColors.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotColors);
    floats.set(lighting.spotDirections.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotDirections);
    floats.set(lighting.spotParameters.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotParameters);

    floats.set([
      this.hdr ? 1 : 0,
      envActive ? 1 : 0,
      environmentMap?.intensity ?? 1,
      Math.max(0, (this.activeEnvironment?.levelCount ?? 1) - 1),
    ], offsets.hdrAndEnvironment);
    const rotation = environmentMap?.rotation ?? 0;
    const cosRotation = Math.cos(rotation);
    const sinRotation = Math.sin(rotation);
    const levelMax = Math.max(0, (this.activeEnvironment?.levelCount ?? 1) - 1);
    const sunDisc = environmentMap?.sunDisc ?? null;
    floats.set([
      cosRotation,
      sinRotation,
      (environmentMap?.backgroundBlur ?? 0) * levelMax,
      environment.sunAngularRadius ?? DEFAULT_SUN_ANGULAR_RADIUS,
    ], offsets.environmentRotationAndBg);
    floats.set([
      cosRotation,
      sinRotation,
      (environmentMap?.intensity ?? 1) * lighting.environmentDiffuseScale,
      tintedShadowEnabled ? 1 : 0,
    ], offsets.environmentDiffuseFrame);
    if (envActive) {
      const baseCoefficients = this.activeEnvironment.irradiance;
      const bounced = environmentMap.irradianceWithBounce?.(baseCoefficients);
      if (bounced) {
        floats.set([
          bounced[0] - baseCoefficients[0],
          bounced[1] - baseCoefficients[1],
          bounced[2] - baseCoefficients[2],
          0,
        ], offsets.environmentBounce);
      }
    }
    floats.set([...(sunDisc?.direction ?? [0, -1, 0]), TINT_SHADOW_MAP_SIZE], offsets.sunMapDirection);
    floats.set([...(sunDisc?.radiance ?? [0, 0, 0]), 0], offsets.sunDiscRadiance);

    this.device.queue.writeBuffer(this.frameUniformBuffer, 0, floats.buffer, 0, floats.byteLength);
  }

  resize(width = this.canvas.width, height = this.canvas.height) {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    this.backend.resize(safeWidth, safeHeight, { transparent: this.transparent });
    this.createColorDepthTargets(safeWidth, safeHeight);
  }

  render(frame) {
    if (this.disposed) return;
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
    updateLightingState(this.lighting, environment, { world: this.world });

    let rebindFrame = this.ensureEnvironment(environment.map ?? null);
    const fitted = this.fittedShadowView(environment.lightDirection);
    const resolvedLight = resolveShadowLight(this.world, environment.lightDirection, this.shadowBounds, fitted);
    const wantedShadowSize = sunShadowMapSize(resolvedLight.extent);
    if (wantedShadowSize !== this.shadowMapSize) {
      this.shadowMapSize = wantedShadowSize;
      this.createShadowResources(wantedShadowSize);
      rebindFrame = true;
    }
    if (rebindFrame) this.rebuildFrameBindGroups();

    writeShadowLightMatrix(this.lightProjection, resolvedLight);
    const shadowBias = shadowBiasPerSlope(resolvedLight, this.shadowMapSize);

    mat4.lookAt(this.view, frame.eye, frame.target ?? [0, 1.2, 0], frame.up ?? [0, 1, 0]);
    applyProjection(this.projection, this.withFittedNear({ projection: 'perspective', ...frame }), width / height, { world: this.world });
    mat4.multiply(this.viewProjection, this.projection, this.view);
    mat4.invert(this.inverseViewProjection, this.viewProjection);
    extractFrustumPlanes(this.viewProjection, this.frustumPlanes);
    const pixelsPerUnit = 0.5 * height * this.projection[5];

    const hasOpaqueCasters = this.batches.some(batch => !batch.floor && batch.castShadow && !batch.castsTintedShadow);
    const hasTintedCasters = this.batches.some(batch => !batch.floor && batch.castsTintedShadow);
    if (hasTintedCasters && this.ensureTintShadowResources()) {
      this.rebuildFrameBindGroups();
    }
    this.writeFrameUniforms(frame, environment, shadowBias, hasOpaqueCasters, hasTintedCasters);

    const clearColor = clearColourFor(this.background, this.transparent);
    const encoder = this.device.createCommandEncoder({ label: 'glaze-webgpu-frame' });
    let drawCalls = 0;
    let trianglesDrawn = 0;

    const shadowPass = encoder.beginRenderPass({
      label: 'glaze-webgpu-shadow-pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadowTexture.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    if (hasOpaqueCasters) {
      shadowPass.setBindGroup(0, this.shadowFrameBindGroup);
      let activeShadowMode = null;
      for (const batch of this.batches) {
        if (batch.floor || !batch.castShadow || batch.castsTintedShadow) continue;
        const maskMode = batch.alphaMode === 'mask' ? 'mask' : 'opaque';
        if (maskMode !== activeShadowMode) {
          shadowPass.setPipeline(maskMode === 'mask' ? this.shadowMaskPipeline : this.shadowPipeline);
          activeShadowMode = maskMode;
        }
        shadowPass.setBindGroup(1, batch.identityInstanceBindGroup);
        if (maskMode === 'mask') {
          shadowPass.setBindGroup(2, batch.materialBindGroup);
          shadowPass.setVertexBuffer(1, batch.uvBuffer);
        }
        shadowPass.setVertexBuffer(0, batch.positionBuffer);
        shadowPass.setIndexBuffer(batch.indexBuffer, 'uint32');
        shadowPass.drawIndexed(batch.indexCount, batch.instanceCount);
        drawCalls += 1;
      }
    }
    shadowPass.end();

    if (hasTintedCasters) {
      const tintShadowPass = encoder.beginRenderPass({
        label: 'glaze-webgpu-tint-shadow-pass',
        colorAttachments: [{
          view: this.tintShadowTexture.createView(),
          clearValue: { r: 1, g: 1, b: 1, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      tintShadowPass.setPipeline(this.tintShadowPipeline);
      tintShadowPass.setBindGroup(0, this.tintFrameBindGroup);
      for (const batch of this.batches) {
        if (batch.floor || !batch.castsTintedShadow) continue;
        tintShadowPass.setBindGroup(1, batch.identityInstanceBindGroup);
        tintShadowPass.setBindGroup(2, batch.materialBindGroup);
        tintShadowPass.setVertexBuffer(0, batch.positionBuffer);
        tintShadowPass.setVertexBuffer(1, batch.uvBuffer);
        tintShadowPass.setIndexBuffer(batch.indexBuffer, 'uint32');
        tintShadowPass.drawIndexed(batch.indexCount, batch.instanceCount);
        drawCalls += 1;
      }
      tintShadowPass.end();
    }

    const swapView = this.backend.context.getCurrentTexture().createView();
    const resolveDestination = this.hdr ? this.hdrResolveTexture.createView() : swapView;
    const colorAttachment = this.samples > 1
      ? {
          view: this.msaaColorTexture.createView(),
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

    const opaquePass = encoder.beginRenderPass({
      label: 'glaze-webgpu-opaque-pass',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.msaaDepthTexture.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    const showEnvironmentBackground = Boolean(environment.map?.showBackground) && !this.activeEnvironment?.isFallback;
    if (showEnvironmentBackground) {
      opaquePass.setPipeline(this.envBackgroundPipeline);
      opaquePass.setBindGroup(0, this.envBackgroundBindGroup);
      opaquePass.draw(3);
      drawCalls += 1;
    } else if (this.world) {
      opaquePass.setPipeline(this.skyPipeline);
      opaquePass.setBindGroup(0, this.skyFrameBindGroup);
      opaquePass.draw(3);
      drawCalls += 1;
    }

    opaquePass.setBindGroup(0, this.frameBindGroup);
    let activePipelineKey = null;
    const blendBatches = [];

    for (const batch of this.batches) {
      if (batch.alphaMode === 'blend') {
        blendBatches.push(batch);
        continue;
      }
      const frontFace = batch.mirrored ? 'cw' : 'ccw';
      const pipelineKey = `${frontFace}:${batch.cullMode}:opaque`;
      if (pipelineKey !== activePipelineKey) {
        opaquePass.setPipeline(this.pipelineFor(frontFace, batch.cullMode, 'opaque'));
        activePipelineKey = pipelineKey;
      }
      opaquePass.setBindGroup(2, batch.materialBindGroup);

      if (!this.culling) {
        opaquePass.setBindGroup(1, batch.identityInstanceBindGroup);
        opaquePass.setVertexBuffer(0, batch.positionBuffer);
        opaquePass.setVertexBuffer(1, batch.normalBuffer);
        opaquePass.setVertexBuffer(2, batch.uvBuffer);
        opaquePass.setIndexBuffer(batch.indexBuffer, 'uint32');
        opaquePass.drawIndexed(batch.indexCount, batch.instanceCount);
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
        opaquePass.setVertexBuffer(0, batch.positionBuffer);
        opaquePass.setVertexBuffer(1, batch.normalBuffer);
        opaquePass.setVertexBuffer(2, batch.uvBuffer);
        opaquePass.setIndexBuffer(batch.indexBuffer, 'uint32');
        opaquePass.drawIndexed(batch.indexCount, batch.instanceCount);
        drawCalls += 1;
        trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
        continue;
      }

      let writeCursor = 0;
      const levelStarts = new Uint32Array(batch.levels.length);
      for (let level = 0; level < batch.levels.length; level++) {
        const count = selection.counts[level];
        levelStarts[level] = writeCursor;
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
        opaquePass.setVertexBuffer(0, levelGpu.positionBuffer);
        opaquePass.setVertexBuffer(1, levelGpu.normalBuffer);
        opaquePass.setVertexBuffer(2, levelGpu.uvBuffer);
        opaquePass.setIndexBuffer(levelGpu.indexBuffer, 'uint32');
        opaquePass.drawIndexed(levelGpu.indexCount, count, 0, 0, levelStarts[level]);
        drawCalls += 1;
        trianglesDrawn += (levelGpu.indexCount / 3) * count;
      }
    }

    if (blendBatches.length > 0) {
      const runTotal = this.translucentOrder.sort(blendBatches, this.view);
      const batchCursors = new Uint32Array(blendBatches.length);
      const runStartsPerBatch = new Uint32Array(runTotal);
      const sortedOrder = this.translucentOrder.order;
      const instanceOwners = this.translucentOrder.owners;
      const ownerInstanceIndices = this.translucentOrder.instances;
      let sortedOffset = 0;
      for (let run = 0; run < runTotal; run++) {
        const batchIndex = this.translucentOrder.runBatches[run];
        const count = this.translucentOrder.runCounts[run];
        const batch = blendBatches[batchIndex];
        runStartsPerBatch[run] = batchCursors[batchIndex];
        for (let slot = 0; slot < count; slot++) {
          const orderedSlot = sortedOrder[sortedOffset + slot];
          batch.visibleIndicesData[batchCursors[batchIndex]++] = ownerInstanceIndices[orderedSlot];
        }
        sortedOffset += count;
      }
      void instanceOwners;
      for (let batchIndex = 0; batchIndex < blendBatches.length; batchIndex++) {
        const written = batchCursors[batchIndex];
        if (written > 0) {
          const batch = blendBatches[batchIndex];
          this.device.queue.writeBuffer(batch.visibleIndicesBuffer, 0, batch.visibleIndicesData.buffer, 0, written * 4);
        }
      }
      for (let run = 0; run < runTotal; run++) {
        const batchIndex = this.translucentOrder.runBatches[run];
        const count = this.translucentOrder.runCounts[run];
        const batch = blendBatches[batchIndex];
        const frontFace = batch.mirrored ? 'cw' : 'ccw';
        const pipelineKey = `${frontFace}:${batch.cullMode}:blend`;
        if (pipelineKey !== activePipelineKey) {
          opaquePass.setPipeline(this.pipelineFor(frontFace, batch.cullMode, 'blend'));
          activePipelineKey = pipelineKey;
        }
        opaquePass.setBindGroup(1, batch.visibleInstanceBindGroup);
        opaquePass.setBindGroup(2, batch.materialBindGroup);
        opaquePass.setVertexBuffer(0, batch.positionBuffer);
        opaquePass.setVertexBuffer(1, batch.normalBuffer);
        opaquePass.setVertexBuffer(2, batch.uvBuffer);
        opaquePass.setIndexBuffer(batch.indexBuffer, 'uint32');
        opaquePass.drawIndexed(batch.indexCount, count, 0, 0, runStartsPerBatch[run]);
        drawCalls += 1;
        trianglesDrawn += (batch.indexCount / 3) * count;
      }
    }
    opaquePass.end();

    if (this.hdr) {
      const postPass = encoder.beginRenderPass({
        label: 'glaze-webgpu-post-pass',
        colorAttachments: [{
          view: swapView,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      postPass.setPipeline(this.postPipeline);
      postPass.setBindGroup(0, this.postBindGroup);
      postPass.draw(3);
      postPass.end();
      drawCalls += 1;
    }

    this.device.queue.submit([encoder.finish()]);
    this.stats.drawCalls = drawCalls;
    this.stats.trianglesDrawn = trianglesDrawn;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.frameUniformBuffer?.destroy?.();
    this.postUniformBuffer?.destroy?.();
    this.shadowTexture?.destroy?.();
    this.tintShadowTexture?.destroy?.();
    this.fallbackTintTexture?.destroy?.();
    this.msaaColorTexture?.destroy?.();
    this.msaaDepthTexture?.destroy?.();
    this.hdrResolveTexture?.destroy?.();
    this.whiteTexture?.destroy?.();
    this.fallbackEnvironment?.dispose?.();
    this.environmentResources?.dispose?.();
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
