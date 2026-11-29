import { mat3, mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';
import { clearColourFor, resolveBackground } from './clear-colour.js';
import { WebGL2GlazeBackend } from './glaze-backend-webgl2.js';
import {
  FRAME_UNIFORM_BYTES,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  WEBGPU_INSTANCE_BYTES,
  WEBGPU_INSTANCE_FLOATS,
  createWebGpuOpaqueShader,
  createWebGpuShadowShader,
  createWebGpuSkyShader,
} from './glaze-webgpu-shaders.js';
import { MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS, createLightingState, updateLightingState } from './lighting.js';
import { sceneBoundsOfParts } from './near-plane-fit.js';
import { geometryBoundingSphere } from './render-culling.js';
import { materialTags } from './shader-registry.js';
import { fitWorldShadowView, resolveShadowLight, shadowBiasPerSlope, sunShadowMapSize, writeShadowLightMatrix } from './shadow-light.js';
import { fitStudioShadowView } from './studio-shadow-fit.js';
import { VIEW_TRANSFORM_NAMES } from './view-transform-names.js';
import { acquireWebGpuDevice, isWebGpuAvailable } from './webgpu-device.js';

const DEFAULT_MSAA_SAMPLES = 4;
const DEFAULT_SHADOW_DEPTH_BIAS = 1;
const DEFAULT_SHADOW_SLOPE_BIAS = 1;
const SUPPORTED_TAGS = new Set([undefined, 'surface', 'floor', 'unlit']);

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
    COPY_DST: 0x0002,
    TEXTURE_BINDING: 0x0004,
    RENDER_ATTACHMENT: 0x0010,
  };
}

function gpuShaderStageFlags() {
  return globalThis.GPUShaderStage ?? {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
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

/** Reports whether the Opaque+Shadow WebGPU Slice 3 path supports every feature of `parts` and `options`. */
export function supportsWebGpuGlazeScene(parts, options = {}) {
  if (!Array.isArray(parts)) return { supported: false, reason: 'parts must be an array' };
  if (options.hdr) return { supported: false, reason: 'HDR float pipeline requires WebGL2' };
  if (options.depth) return { supported: false, reason: 'depth target readback requires WebGL2' };
  if (options.transparent) return { supported: false, reason: 'transparent canvas grading requires WebGL2' };
  if (options.environment?.map) return { supported: false, reason: 'HDRI environment maps require WebGL2' };
  if ((options.environment?.volumeFog?.density ?? 0) > 0) return { supported: false, reason: 'volume fog requires WebGL2' };
  if ((options.environment?.areaLights?.length ?? 0) > 0) return { supported: false, reason: 'area lights require WebGL2' };
  for (const part of parts) {
    const material = part?.material ?? {};
    const alphaMode = material.alphaMode ?? 'opaque';
    if (alphaMode !== 'opaque') return { supported: false, reason: `alphaMode "${alphaMode}" requires WebGL2` };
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
  if (!visible) {
    target.fill(0, offset, offset + 28);
  } else {
    target.set(part.matrix, offset);
    const normalMatrix = mat3.create();
    if (mat3.normalFromMat4(normalMatrix, part.matrix)) {
      target[offset + 16] = normalMatrix[0];
      target[offset + 17] = normalMatrix[1];
      target[offset + 18] = normalMatrix[2];
      target[offset + 19] = 0;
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
  const material = part.material ?? {};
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
  return texture;
}

/** Opaque PBR + directional shadow + 4x MSAA WebGPU renderer sharing WebGPUDevice with the path tracer. */
export class WebGPUGlazeRenderer {
  constructor(backend, parts, options = {}) {
    this.backend = backend;
    this.device = backend.device;
    this.gpu = backend.gpu;
    this.canvas = backend.canvas;
    this.world = Boolean(options.world);
    this.ground = options.ground ?? true;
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
    this.lighting = createLightingState();
    this.view = mat4.create();
    this.projection = mat4.create();
    this.viewProjection = mat4.create();
    this.inverseViewProjection = mat4.create();
    this.lightProjection = mat4.create();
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

    this.createColorDepthTargets(Math.max(1, this.canvas.width || 300), Math.max(1, this.canvas.height || 150));

    this.frameBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-frame-layout',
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
    this.instanceBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-instance-layout',
      entries: [
        { binding: 0, visibility: shaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.materialBindGroupLayout = device.createBindGroupLayout({
      label: 'glaze-webgpu-material-layout',
      entries: [
        { binding: 0, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    this.baseSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
    this.whiteTexture = createSolidWhiteTexture(device);
    this.defaultMaterialBindGroup = device.createBindGroup({
      layout: this.materialBindGroupLayout,
      entries: [
        { binding: 0, resource: this.whiteTexture.createView() },
        { binding: 1, resource: this.baseSampler },
      ],
    });

    this.createPipelines();
    this.buildBatches();

    this.shadowMapSize = this.computeShadowMapSize();
    this.createShadowResources(this.shadowMapSize);
    this.frameBindGroup = this.createMainFrameBindGroup();
    this.shadowFrameBindGroup = device.createBindGroup({
      layout: this.shadowFrameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });
    this.skyFrameBindGroup = device.createBindGroup({
      layout: this.skyFrameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuffer } }],
    });
  }

  createMainFrameBindGroup() {
    return this.device.createBindGroup({
      layout: this.frameBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: this.shadowTexture.createView() },
        { binding: 2, resource: this.shadowSampler },
      ],
    });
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
    this.targetWidth = width;
    this.targetHeight = height;
    if (this.samples > 1) {
      this.msaaColorTexture = device.createTexture({
        label: 'glaze-webgpu-msaa-color',
        size: [width, height, 1],
        sampleCount: this.samples,
        format: this.backend.format,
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
  }

  createPipelines() {
    const device = this.device;
    const shadowModule = device.createShaderModule({ label: 'glaze-webgpu-shadow', code: createWebGpuShadowShader() });
    const opaqueModule = device.createShaderModule({
      label: 'glaze-webgpu-opaque',
      code: createWebGpuOpaqueShader({ viewTransform: this.viewTransform }),
    });
    const skyModule = device.createShaderModule({ label: 'glaze-webgpu-sky', code: createWebGpuSkyShader() });

    const vertexBufferLayouts = [
      { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
      { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
      { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
    ];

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

    const opaqueLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.frameBindGroupLayout, this.instanceBindGroupLayout, this.materialBindGroupLayout],
    });
    this.opaquePipelines = {};
    for (const frontFace of ['ccw', 'cw']) {
      this.opaquePipelines[frontFace] = device.createRenderPipeline({
        label: `glaze-webgpu-opaque-${frontFace}`,
        layout: opaqueLayout,
        vertex: { module: opaqueModule, entryPoint: 'vertexMain', buffers: vertexBufferLayouts },
        fragment: {
          module: opaqueModule,
          entryPoint: 'fragmentMain',
          targets: [{ format: this.backend.format }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
        multisample: { count: this.samples },
      });
    }

    this.skyPipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-sky-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.skyFrameBindGroupLayout] }),
      vertex: { module: skyModule, entryPoint: 'vertexMain' },
      fragment: { module: skyModule, entryPoint: 'fragmentMain', targets: [{ format: this.backend.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: this.samples },
    });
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
        const texture = uploadBaseMapTexture(device, baseMap);
        if (!texture) return { bindGroup: this.defaultMaterialBindGroup, hasBaseMap: false };
        this.gpuTextures.push(texture);
        const bindGroup = device.createBindGroup({
          layout: this.materialBindGroupLayout,
          entries: [
            { binding: 0, resource: texture.createView() },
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
      const baseMap = part.material?.baseMap ?? null;
      const key = `${idFor(part.geometry)},${idFor(baseMap)},${mirrored ? 1 : 0},${castShadow ? 1 : 0},${floor ? 1 : 0}`;
      let list = groups.get(key);
      if (!list) {
        list = { geometry: part.geometry, baseMap, mirrored, castShadow, floor, parts: [] };
        groups.set(key, list);
      }
      list.parts.push(part);
    }

    this.batches = [];
    for (const group of groups.values()) {
      const gpuGeometry = getGeometryGpu(group.geometry);
      const { bindGroup: materialBindGroup, hasBaseMap } = getMaterialBindGroup(group.baseMap);
      const instanceData = new Float32Array(group.parts.length * WEBGPU_INSTANCE_FLOATS);
      for (let index = 0; index < group.parts.length; index++) {
        packWebGpuInstance(instanceData, index, group.parts[index], hasBaseMap);
      }
      const instanceBuffer = createBufferWithData(device, instanceData, bufferUsage.STORAGE, 'glaze-webgpu-instances');
      this.gpuBuffers.push(instanceBuffer);
      const instanceBindGroup = device.createBindGroup({
        layout: this.instanceBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer: instanceBuffer } }],
      });
      this.batches.push({
        ...gpuGeometry,
        parts: group.parts,
        mirrored: group.mirrored,
        castShadow: group.castShadow,
        floor: group.floor,
        hasBaseMap,
        instanceCount: group.parts.length,
        instanceData,
        instanceBuffer,
        instanceBindGroup,
        materialBindGroup,
      });
    }
    this.stats.geometryBytes = geometryBytes;
  }

  fittedShadowView(lightDirection) {
    if (this.shadowBounds?.target !== undefined || this.shadowBounds?.extent !== undefined) return null;
    const casters = this.batches.filter(batch => !batch.floor && batch.castShadow).flatMap(batch => batch.parts);
    if (casters.length === 0) return null;
    if (this.world) return fitWorldShadowView(sceneBoundsOfParts(casters));
    const receivers = this.batches.filter(batch => !batch.floor).flatMap(batch => batch.parts);
    return fitStudioShadowView(casters, receivers, lightDirection);
  }

  computeShadowMapSize(lightDirection = this.environment.lightDirection) {
    const resolvedLight = resolveShadowLight(this.world, lightDirection, this.shadowBounds, this.fittedShadowView?.(lightDirection) ?? null);
    return sunShadowMapSize(resolvedLight.extent);
  }

  writeFrameUniforms(frame, environment, shadowBias, shadowEnabled) {
    const floats = this.frameUniformFloats;
    const uints = this.frameUniformUintView;
    const offsets = FRAME_UNIFORM_OFFSETS;
    const lighting = this.lighting;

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
    floats.set([...lighting.ambientGroundDelta, 0], offsets.ambientGroundDelta);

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

    const fitted = this.fittedShadowView(environment.lightDirection);
    const resolvedLight = resolveShadowLight(this.world, environment.lightDirection, this.shadowBounds, fitted);
    const wantedShadowSize = sunShadowMapSize(resolvedLight.extent);
    if (wantedShadowSize !== this.shadowMapSize) {
      this.shadowMapSize = wantedShadowSize;
      this.createShadowResources(wantedShadowSize);
      this.frameBindGroup = this.createMainFrameBindGroup();
    }
    writeShadowLightMatrix(this.lightProjection, resolvedLight);
    const shadowBias = shadowBiasPerSlope(resolvedLight, this.shadowMapSize);

    mat4.lookAt(this.view, frame.eye, frame.target ?? [0, 1.2, 0], frame.up ?? [0, 1, 0]);
    applyProjection(this.projection, { projection: 'perspective', ...frame }, width / height, { world: this.world });
    mat4.multiply(this.viewProjection, this.projection, this.view);
    mat4.invert(this.inverseViewProjection, this.viewProjection);

    const hasCasters = this.batches.some(batch => !batch.floor && batch.castShadow);
    this.writeFrameUniforms(frame, environment, shadowBias, hasCasters);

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
    if (hasCasters) {
      shadowPass.setPipeline(this.shadowPipeline);
      shadowPass.setBindGroup(0, this.shadowFrameBindGroup);
      for (const batch of this.batches) {
        if (batch.floor || !batch.castShadow) continue;
        shadowPass.setBindGroup(1, batch.instanceBindGroup);
        shadowPass.setVertexBuffer(0, batch.positionBuffer);
        shadowPass.setIndexBuffer(batch.indexBuffer, 'uint32');
        shadowPass.drawIndexed(batch.indexCount, batch.instanceCount);
        drawCalls += 1;
      }
    }
    shadowPass.end();

    const swapView = this.backend.context.getCurrentTexture().createView();
    const colorAttachment = this.samples > 1
      ? {
          view: this.msaaColorTexture.createView(),
          resolveTarget: swapView,
          clearValue: { r: clearColor[0], g: clearColor[1], b: clearColor[2], a: clearColor[3] },
          loadOp: 'clear',
          storeOp: 'discard',
        }
      : {
          view: swapView,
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
    if (this.world) {
      opaquePass.setPipeline(this.skyPipeline);
      opaquePass.setBindGroup(0, this.skyFrameBindGroup);
      opaquePass.draw(3);
      drawCalls += 1;
    }
    opaquePass.setBindGroup(0, this.frameBindGroup);
    let activeFrontFace = null;
    for (const batch of this.batches) {
      const frontFace = batch.mirrored ? 'cw' : 'ccw';
      if (frontFace !== activeFrontFace) {
        opaquePass.setPipeline(this.opaquePipelines[frontFace]);
        activeFrontFace = frontFace;
      }
      opaquePass.setBindGroup(1, batch.instanceBindGroup);
      opaquePass.setBindGroup(2, batch.materialBindGroup);
      opaquePass.setVertexBuffer(0, batch.positionBuffer);
      opaquePass.setVertexBuffer(1, batch.normalBuffer);
      opaquePass.setVertexBuffer(2, batch.uvBuffer);
      opaquePass.setIndexBuffer(batch.indexBuffer, 'uint32');
      opaquePass.drawIndexed(batch.indexCount, batch.instanceCount);
      drawCalls += 1;
      trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
    }
    opaquePass.end();

    this.device.queue.submit([encoder.finish()]);
    this.stats.drawCalls = drawCalls;
    this.stats.trianglesDrawn = trianglesDrawn;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.frameUniformBuffer?.destroy?.();
    this.shadowTexture?.destroy?.();
    this.msaaColorTexture?.destroy?.();
    this.msaaDepthTexture?.destroy?.();
    this.whiteTexture?.destroy?.();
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
