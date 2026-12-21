// Built-in render passes on WebGPU (#4364): all 21 direct RENDER_PASS_MODES plus the composed `wireframe` pass,
// `passDepthRange`, `passFloat`, `emissionMaskPass`, `material.aov`, `material.aovMap` and `material.transmissionMap`.
// Draws without multisampling into a dedicated pass target and copies byte-for-byte to the canvas unless suppressed
// by `emissionMaskPass` or a float readback. Created lazily on the first pass or object motion blur frame.
import { mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';
import { invalidField } from './field-error.js';
import { CLIP_BINDING } from './glaze-webgpu-clip-planes.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { LOCAL_SHADOW_ATLAS_BINDING, LOCAL_SHADOW_UNIFORM_BINDING } from './glaze-webgpu-local-shadows.js';
import { uploadMaterialMapTexture } from './glaze-webgpu-material-maps.js';
import { createMaterialBindGroup } from './glaze-webgpu-material-resources.js';
import { litVertexLayouts } from './glaze-webgpu-pipelines.js';
import { PROBE_BINDING } from './glaze-webgpu-probe-wgsl.js';
import {
  ASSEMBLY_INSTANCE_OFFSET,
  WEBGPU_INSTANCE_FLOATS,
  alignBytes4,
  gpuBufferUsageFlags,
  gpuShaderStageFlags,
  gpuTextureUsageFlags,
} from './glaze-webgpu-resources.js';
import { createWebGpuOpaqueShader } from './glaze-webgpu-shaders.js';
import { swayCullMargin } from './glaze-webgpu-foliage.js';
import { litVertexStreams } from './glaze-webgpu-tangents.js';
import { WEBGPU_WETNESS_SHADER } from './glaze-webgpu-wetness-wgsl.js';
import {
  PASS_BATCH_AOV_BINDING,
  PASS_BATCH_META_BINDING,
  PASS_COPY_WGSL,
  PASS_DELTAS_STORAGE_BINDING,
  PASS_FRAME_UNIFORM_BINDING,
  PASS_FRAME_UNIFORM_FLOATS,
  passShaderParts,
} from './glaze-webgpu-passes-wgsl.js';
import {
  cryptomatteManifestOf,
  materialTableOf,
  objectNamesOf,
  objectNodesOf,
  partTakesObjectId,
  syncObjectIdOrder,
} from './object-id-order.js';
import { selectInstances } from './render-culling.js';

export const WEBGPU_RENDER_PASS_MODES = Object.freeze({
  albedo: 1, normal: 2, emission: 3, depth: 4, objectId: 5,
  diffuse: 6, glossy: 7, shadow: 8, ao: 9, mist: 10,
  position: 11, velocity: 12, uv: 13, transmission: 14, volume: 15, environment: 16, cryptomatte: 17, aov: 18,
  roughness: 19, metallic: 20, lighting: 21,
});
export const WEBGPU_COMPOSED_PASSES = Object.freeze({ wireframe: 'diffuse' });
export const WEBGPU_PASS_BACKGROUNDS = Object.freeze({
  depth: [1, 1, 0, 1],
  shadow: [1, 1, 1, 1],
  ao: [1, 1, 1, 1],
  mist: [1, 1, 1, 1],
  wireframe: [0.82, 0.84, 0.86, 1],
});
const DEFAULT_BACKGROUND = Object.freeze([0, 0, 0, 1]);
const IDENTITY_MAT4 = mat4.create();
const LAST_RAW_PASS_MODE = 5;

function validateVelocityInputs(frame) {
  const eye = frame.previousCamera?.eye;
  if (frame.previousCamera && !(typeof eye?.length === 'number' && eye.length === 3 && Array.from(eye).every(Number.isFinite))) {
    throw invalidField('frame.previousCamera.eye', eye, '[x, y, z] as three finite numbers');
  }
  const viewProjection = frame.previousViewProjection;
  if (viewProjection && (typeof viewProjection.length !== 'number' || viewProjection.length !== 16 || !Array.from(viewProjection).every(Number.isFinite))) {
    throw invalidField('frame.previousViewProjection', viewProjection, 'sixteen finite numbers');
  }
  const matrices = frame.objectMotion?.matrices;
  if (matrices && !(matrices instanceof Float32Array)) {
    throw invalidField('frame.objectMotion.matrices', matrices, 'the Float32Array from packObjectMotion');
  }
}

/** Validates `frame.pass`, `passDepthRange` and velocity pass inputs with the same errors as `src/render-passes.js`. */
export function validateWebGpuPassFrame(frame, benchmark = false) {
  const mode = WEBGPU_RENDER_PASS_MODES[WEBGPU_COMPOSED_PASSES[frame.pass] ?? frame.pass];
  if (!mode) {
    throw new RangeError(`Unknown render pass: ${frame.pass}. Use ${[...Object.keys(WEBGPU_RENDER_PASS_MODES), ...Object.keys(WEBGPU_COMPOSED_PASSES)].join(', ')}.`);
  }
  if (benchmark) {
    throw new Error('Render passes are not available in benchmark mode. Create the renderer without benchmark: true.');
  }
  if (frame.passDepthRange !== undefined && !(typeof frame.passDepthRange === 'number' && Number.isFinite(frame.passDepthRange) && frame.passDepthRange > 0)) {
    throw invalidField('frame.passDepthRange', frame.passDepthRange, 'a positive finite number in metres (for example 100)');
  }
  if (mode === WEBGPU_RENDER_PASS_MODES.velocity) validateVelocityInputs(frame);
  return mode;
}

function previousVelocityViewProjection(renderer, frame) {
  if (frame.previousViewProjection) return frame.previousViewProjection;
  if (!frame.previousCamera) return renderer.viewProjection;
  const aspect = Math.max(1, renderer.canvas.width || 300) / Math.max(1, renderer.canvas.height || 150);
  const camera = frame.previousCamera;
  const view = mat4.lookAt(mat4.create(), camera.eye, camera.target ?? [0, 1.2, 0], camera.up ?? [0, 1, 0]);
  const projection = applyProjection(mat4.create(), camera, aspect);
  return mat4.multiply(mat4.create(), projection, view);
}

function matricesEqual(first, second) {
  if (!first || !second || first.length !== 16 || second.length !== 16) return false;
  for (let index = 0; index < 16; index++) {
    if (first[index] !== second[index]) return false;
  }
  return true;
}

/** Owns the non-MSAA pass target, pass pipelines, per-batch pass metadata and canvas copy for one WebGPUGlazeRenderer. */
export class WebGpuRenderPasses {
  constructor(renderer) {
    this.renderer = renderer;
    this.device = renderer.device;
    const stage = gpuShaderStageFlags();
    const bufferUsage = gpuBufferUsageFlags();

    this.frameLayout = this.device.createBindGroupLayout({
      label: 'glaze-webgpu-pass-frame-layout',
      entries: [
        { binding: 0, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: stage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 3, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 5, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 7, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 8, visibility: stage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        { binding: 9, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: PROBE_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: LOCAL_SHADOW_ATLAS_BINDING, visibility: stage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: LOCAL_SHADOW_UNIFORM_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: PASS_FRAME_UNIFORM_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: PASS_DELTAS_STORAGE_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });
    const baseInstanceEntries = [
      { binding: 0, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: CLIP_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: PASS_BATCH_META_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: PASS_BATCH_AOV_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'read-only-storage' } },
    ];
    this.instanceLayout = this.device.createBindGroupLayout({
      label: 'glaze-webgpu-pass-instance-layout',
      entries: baseInstanceEntries,
    });
    this.waterInstanceLayout = renderer.waterModule
      ? this.device.createBindGroupLayout({
          label: 'glaze-webgpu-pass-water-instance-layout',
          entries: [
            ...baseInstanceEntries.slice(0, 3),
            { binding: 3, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'uniform' } },
            ...baseInstanceEntries.slice(3),
          ],
        })
      : null;

    this.passFrameUniformBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-pass-frame-uniforms',
      size: PASS_FRAME_UNIFORM_FLOATS * 4,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    this.passFrameFloats = new Float32Array(PASS_FRAME_UNIFORM_FLOATS);
    this.deltaCapacity = 1;
    this.deltaData = new Float32Array(16);
    this.deltaData.set(IDENTITY_MAT4, 0);
    this.deltaBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-pass-deltas',
      size: 64,
      usage: bufferUsage.STORAGE | bufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.deltaBuffer, 0, this.deltaData);

    this.copyLayout = this.device.createBindGroupLayout({
      label: 'glaze-webgpu-pass-copy-layout',
      entries: [{ binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }],
    });
    const copyModule = this.device.createShaderModule({ label: 'glaze-webgpu-pass-copy', code: PASS_COPY_WGSL });
    this.copyPipeline = this.device.createRenderPipeline({
      label: 'glaze-webgpu-pass-copy-pipeline',
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.copyLayout] }),
      vertex: { module: copyModule, entryPoint: 'vertexMain' },
      fragment: { module: copyModule, entryPoint: 'fragmentMain', targets: [{ format: renderer.backend.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    this.colorTexture = null;
    this.colorView = null;
    this.depthTexture = null;
    this.depthView = null;
    this.copyBindGroup = null;
    this.width = 0;
    this.height = 0;
    this.float = false;
    this.lastObjectId = null;

    this.passModules = new Map();
    this.passPipelines = new Map();
    this.pipelineLayouts = new Map();
    this.batchResources = new WeakMap();
    this.auxTextureCache = new Map();
    this.auxTextures = [];
    this.ownedBuffers = [];
    this.rawModeBuffers = new Map();
    this.orderCache = null;
  }

  rawModeUniformBuffer(passMode) {
    let buffer = this.rawModeBuffers.get(passMode);
    if (buffer) return buffer;
    const floats = new Float32Array(PASS_FRAME_UNIFORM_FLOATS);
    floats[0] = passMode;
    floats[1] = 100;
    buffer = this.device.createBuffer({
      label: `glaze-webgpu-pass-raw-mode-${passMode}`,
      size: PASS_FRAME_UNIFORM_FLOATS * 4,
      usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
    });
    this.device.queue.writeBuffer(buffer, 0, floats);
    this.rawModeBuffers.set(passMode, buffer);
    return buffer;
  }

  ensureOrder() {
    const renderer = this.renderer;
    const batches = renderer.batches;
    const partCount = renderer.sceneParts.length;
    if (this.orderCache && this.orderCache.batches === batches && this.orderCache.partCount === partCount) {
      return this.orderCache;
    }
    const order = syncObjectIdOrder(renderer.sceneParts, renderer.batching !== false);
    const idByScene = new Map();
    const orderedParts = [];
    for (let index = 0; index < order.length; index++) {
      const sceneIndex = order[index];
      idByScene.set(sceneIndex, orderedParts.length + 1);
      orderedParts.push(renderer.sceneParts[sceneIndex]);
    }
    const materials = materialTableOf(orderedParts);
    this.orderCache = { batches, partCount, orderedParts, idByScene, materials };
    return this.orderCache;
  }

  objectParts() {
    return this.ensureOrder().orderedParts;
  }

  objectNames() {
    return objectNamesOf(this.objectParts());
  }

  objectNodes() {
    return objectNodesOf(this.objectParts());
  }

  cryptomatteManifest() {
    return cryptomatteManifestOf(this.objectParts());
  }

  invalidateObjectId() {
    this.lastObjectId = null;
  }

  ensureTarget(width, height, float = false) {
    if (this.colorTexture && this.width === width && this.height === height && this.float === float) {
      return;
    }
    this.releaseTargets();
    const usage = gpuTextureUsageFlags();
    const format = float ? 'rgba16float' : 'rgba8unorm';
    this.colorTexture = this.device.createTexture({
      label: 'glaze-webgpu-pass-color',
      size: [width, height, 1],
      format,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING | (usage.COPY_SRC ?? 0x01),
    });
    this.colorView = this.colorTexture.createView();
    this.depthTexture = this.device.createTexture({
      label: 'glaze-webgpu-pass-depth',
      size: [width, height, 1],
      format: 'depth32float',
      usage: usage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTexture.createView();
    this.copyBindGroup = this.device.createBindGroup({
      label: 'glaze-webgpu-pass-copy-bind-group',
      layout: this.copyLayout,
      entries: [{ binding: 0, resource: this.colorView }],
    });
    this.width = width;
    this.height = height;
    this.float = float;
    this.lastObjectId = null;
  }

  ensureDeltaCapacity(slotCount) {
    const needed = Math.max(1, slotCount);
    if (needed <= this.deltaCapacity) return;
    this.deltaBuffer?.destroy?.();
    this.deltaCapacity = needed;
    this.deltaData = new Float32Array(needed * 16);
    this.deltaBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-pass-deltas',
      size: alignBytes4(this.deltaData.byteLength),
      usage: gpuBufferUsageFlags().STORAGE | gpuBufferUsageFlags().COPY_DST,
    });
  }

  uploadVelocityDeltas(frame, orderedParts) {
    const count = orderedParts.length;
    this.ensureDeltaCapacity(count + 1);
    this.deltaData.set(IDENTITY_MAT4, 0);
    const inverse = mat4.create();
    const delta = mat4.create();
    const motionMatrices = frame.objectMotion?.matrices;
    for (let index = 0; index < count; index++) {
      const slot = this.deltaData.subarray((index + 1) * 16, (index + 2) * 16);
      if (motionMatrices && (index + 1) * 16 <= motionMatrices.length) {
        slot.set(motionMatrices.subarray(index * 16, (index + 1) * 16));
        continue;
      }
      if (frame.previousMatrices) {
        const part = orderedParts[index];
        const previous = frame.previousMatrices instanceof Map ? frame.previousMatrices.get(part.name) : frame.previousMatrices[part.name];
        if (previous && mat4.invert(inverse, part.matrix)) {
          mat4.multiply(delta, previous, inverse);
          slot.set(delta);
          continue;
        }
      }
      slot.set(IDENTITY_MAT4);
    }
    this.device.queue.writeBuffer(this.deltaBuffer, 0, this.deltaData, 0, (count + 1) * 16);
  }

  createFrameBindGroup(batch, passFrameUniformBuffer = this.passFrameUniformBuffer) {
    const renderer = this.renderer;
    const environment = renderer.activeEnvironment ?? renderer.fallbackEnvironment;
    const tintView = renderer.tintShadowTextureView ?? renderer.fallbackTintTextureView;
    const probeEntry = batch.probeData ? renderer.probes?.entries()?.find(entry => entry.probeMap.data === batch.probeData) : null;
    const specularView = probeEntry ? probeEntry.specularView : (environment.specularView ?? environment.specularTexture.createView());
    const brdfView = environment.brdfView ?? environment.brdfTexture.createView();
    return this.device.createBindGroup({
      label: 'glaze-webgpu-pass-frame-bind-group',
      layout: this.frameLayout,
      entries: [
        { binding: 0, resource: { buffer: renderer.frameUniformBuffer } },
        { binding: 1, resource: renderer.shadowTextureView },
        { binding: 2, resource: renderer.shadowSampler },
        { binding: 3, resource: specularView },
        { binding: 4, resource: environment.repeatSampler },
        { binding: 5, resource: brdfView },
        { binding: 6, resource: environment.clampSampler },
        { binding: 7, resource: tintView },
        { binding: 8, resource: renderer.cascades?.arrayView ?? renderer.fallbackCascadeView },
        { binding: 9, resource: { buffer: renderer.cascades?.uniformBuffer ?? renderer.fallbackCascadeUniforms } },
        { binding: PROBE_BINDING, resource: { buffer: probeEntry ? probeEntry.uniformBuffer : renderer.noProbeUniforms } },
        { binding: LOCAL_SHADOW_ATLAS_BINDING, resource: renderer.localShadows.atlasView },
        { binding: LOCAL_SHADOW_UNIFORM_BINDING, resource: { buffer: renderer.localShadows.uniformBuffer } },
        { binding: PASS_FRAME_UNIFORM_BINDING, resource: { buffer: passFrameUniformBuffer } },
        { binding: PASS_DELTAS_STORAGE_BINDING, resource: { buffer: this.deltaBuffer } },
      ],
    });
  }

  ensureBatchResources(batch) {
    const existing = this.batchResources.get(batch);
    if (existing) return existing;
    const { idByScene, materials } = this.ensureOrder();
    const count = batch.instanceCount;
    const meta = new Float32Array(count * 4);
    const aov = new Float32Array(count * 4);
    for (let slot = 0; slot < count; slot++) {
      const part = batch.parts[slot];
      const material = part.material ?? {};
      const key = material.id ?? material.name ?? material;
      meta[slot * 4] = idByScene.get(batch.partIndices[slot]) ?? 0;
      meta[slot * 4 + 1] = materials.get(key)?.id ?? 1;
      meta[slot * 4 + 2] = material.aovMap ? 1 : 0;
      meta[slot * 4 + 3] = material.transmission ?? 0;
      const aovColor = material.aov ?? (material.aovMap ? [1, 1, 1] : [0, 0, 0]);
      aov[slot * 4] = aovColor[0];
      aov[slot * 4 + 1] = aovColor[1];
      aov[slot * 4 + 2] = aovColor[2];
      aov[slot * 4 + 3] = material.transmissionMap ? 1 : 0;
    }
    const usage = gpuBufferUsageFlags();
    const metaBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-pass-meta',
      size: alignBytes4(meta.byteLength),
      usage: usage.STORAGE | usage.COPY_DST,
    });
    const aovBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-pass-aov',
      size: alignBytes4(aov.byteLength),
      usage: usage.STORAGE | usage.COPY_DST,
    });
    this.device.queue.writeBuffer(metaBuffer, 0, meta);
    this.device.queue.writeBuffer(aovBuffer, 0, aov);
    this.ownedBuffers.push(metaBuffer, aovBuffer);

    const hasWater = Boolean(batch.water);
    const layout = hasWater ? this.waterInstanceLayout : this.instanceLayout;
    const makeGroup = indicesBuffer => this.device.createBindGroup({
      label: 'glaze-webgpu-pass-instance-bind-group',
      layout,
      entries: [
        { binding: 0, resource: { buffer: batch.instanceBuffer } },
        { binding: 1, resource: { buffer: indicesBuffer } },
        { binding: CLIP_BINDING, resource: { buffer: batch.clipBuffer } },
        ...(hasWater ? [{ binding: 3, resource: { buffer: batch.water.uniformBuffer } }] : []),
        { binding: PASS_BATCH_META_BINDING, resource: { buffer: metaBuffer } },
        { binding: PASS_BATCH_AOV_BINDING, resource: { buffer: aovBuffer } },
      ],
    });
    const identityGroup = makeGroup(batch.identityIndicesBuffer);
    const visibleGroup = makeGroup(batch.visibleIndicesBuffer);
    const entry = { metaBuffer, aovBuffer, identityGroup, visibleGroup, auxGroups: new Map() };
    this.batchResources.set(batch, entry);
    return entry;
  }

  materialBindGroupFor(batch, passMode, resources) {
    const firstMaterial = batch.parts[0]?.material;
    const auxDescriptor = passMode === WEBGPU_RENDER_PASS_MODES.aov ? firstMaterial?.aovMap
      : passMode === WEBGPU_RENDER_PASS_MODES.transmission ? firstMaterial?.transmissionMap
      : null;
    if (!auxDescriptor) return batch.materialBindGroup;
    if (resources.auxGroups.has(auxDescriptor)) return resources.auxGroups.get(auxDescriptor);
    let upload = this.auxTextureCache.get(auxDescriptor);
    if (upload === undefined) {
      upload = uploadMaterialMapTexture(this.device, auxDescriptor, { isNormalMap: false, maxAnisotropy: this.renderer.maxAnisotropy });
      if (upload?.texture) this.auxTextures.push(upload.texture);
      this.auxTextureCache.set(auxDescriptor, upload);
    }
    const source = batch.auxSource;
    const uploads = source ? [...source.uploads] : [null, null, null, null, null];
    uploads[4] = upload;
    const parametersBuffer = source?.parametersBuffer ?? this.renderer.defaultMaterialParameters;
    const group = createMaterialBindGroup(
      this.renderer,
      uploads,
      parametersBuffer,
      source?.heightUpload ?? null,
      source?.detailUpload ?? null,
      source?.lightUpload ?? null,
    );
    resources.auxGroups.set(auxDescriptor, group);
    return group;
  }

  pipelineLayoutFor(batch) {
    const hasWater = Boolean(batch.water);
    const key = `${hasWater ? 1 : 0}:${batch.deformed ? 1 : 0}`;
    if (this.pipelineLayouts.has(key)) return this.pipelineLayouts.get(key);
    const layouts = this.renderer.layouts;
    const bindGroupLayouts = [
      this.frameLayout,
      hasWater ? this.waterInstanceLayout : this.instanceLayout,
      layouts.materialBindGroupLayout,
      ...(batch.deformed ? [layouts.deformBindGroupLayout] : []),
    ];
    const layout = this.device.createPipelineLayout({ bindGroupLayouts });
    this.pipelineLayouts.set(key, layout);
    return layout;
  }

  pipelineFor(batch, passKind, colorFormat) {
    const renderer = this.renderer;
    const waterVariant = batch.water?.variant ?? 0;
    const wetness = renderer.lighting.wetness > 0;
    // Lit passes need texture UVs and emissiveMap slot bound for `uv`, `aovMap` and `transmissionMap` even on untextured batches.
    const hasBaseMap = passKind === 'lit' || Boolean(batch.snippet?.hasMaterialHook) ? true : batch.hasBaseMap;
    const reversed = Boolean(renderer.reversedDepth);
    const retro = batch.retro ?? 0;
    const canopy = batch.canopy ?? 0;
    const snippetKey = batch.snippet?.shaderKey ?? '';
    const key = `${passKind}:${colorFormat}:${batch.frontFace}:${batch.cullMode}:${batch.deformed ? 1 : 0}:${hasBaseMap ? 1 : 0}:${batch.hasHeight ? 1 : 0}:${batch.hasDetail ? 1 : 0}:${batch.hasLightMap ? 1 : 0}:${batch.hasTangents ? 1 : 0}:${batch.hasVertexColors ? 1 : 0}:${batch.groundVisibility ? 1 : 0}:${batch.wear ? 1 : 0}:${waterVariant}:${wetness ? 1 : 0}:${batch.groundDetail ? 1 : 0}:${reversed ? 1 : 0}:${retro}:${canopy}:${snippetKey}`;
    if (this.passPipelines.has(key)) return { key, pipeline: this.passPipelines.get(key), hasBaseMap };

    const moduleKey = `${passKind}:${batch.deformed ? 1 : 0}:${hasBaseMap ? 1 : 0}:${batch.hasHeight ? 1 : 0}:${batch.hasDetail ? 1 : 0}:${batch.hasLightMap ? 1 : 0}:${batch.hasTangents ? 1 : 0}:${batch.hasVertexColors ? 1 : 0}:${batch.groundVisibility ? 1 : 0}:${batch.wear ? 1 : 0}:${waterVariant}:${wetness ? 1 : 0}:${batch.groundDetail ? 1 : 0}:${reversed ? 1 : 0}:${retro}:${canopy}:${snippetKey}`;
    let shaderModule = this.passModules.get(moduleKey);
    if (!shaderModule) {
      shaderModule = this.device.createShaderModule({
        label: `glaze-webgpu-pass-${passKind}`,
        code: createWebGpuOpaqueShader({
          viewTransform: renderer.viewTransform,
          lightShading: renderer.shading === 'light',
          deformed: batch.deformed,
          hasBaseMap,
          detail: batch.hasDetail,
          lightMap: batch.hasLightMap,
          tangents: batch.hasTangents,
          vertexColors: batch.hasVertexColors,
          groundVisibility: batch.groundVisibility,
          wear: Boolean(batch.wear),
          cascades: renderer.cascadeShader,
          height: batch.hasHeight ? renderer.heightShader : null,
          clip: renderer.clip.enabled,
          compositeMode: 0,
          groundDetail: batch.groundDetail,
          wetness: wetness ? WEBGPU_WETNESS_SHADER : null,
          cutout: false,
          reversedDepth: reversed,
          retro,
          canopy,
          snippet: batch.snippet?.shaderParts ?? null,
          water: waterVariant > 0 ? renderer.waterModule.waterShaderParts({ surface: waterVariant === 2, cascaded: Boolean(renderer.cascadeShader) }) : null,
          pass: passShaderParts(passKind),
        }),
      });
      this.passModules.set(moduleKey, shaderModule);
    }
    const buffers = litVertexLayouts({
      hasBaseMap,
      lightMap: batch.hasLightMap,
      tangents: batch.hasTangents,
      vertexColors: batch.hasVertexColors,
      groundVisibility: batch.groundVisibility,
      wear: Boolean(batch.wear),
      waterVariant,
      canopy,
    });
    const pipeline = this.device.createRenderPipeline({
      label: `glaze-webgpu-pass-pipeline-${passKind}`,
      layout: this.pipelineLayoutFor(batch),
      vertex: { module: shaderModule, entryPoint: 'vertexMain', buffers },
      fragment: { module: shaderModule, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
      primitive: { topology: 'triangle-list', cullMode: batch.cullMode, frontFace: batch.frontFace },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: reversed ? 'greater' : 'less' },
    });
    this.passPipelines.set(key, pipeline);
    return { key, pipeline, hasBaseMap };
  }

  drawsBatch(batch, passMode) {
    if (batch.shadowOnly) return false;
    const inLiquidPass = Boolean(batch.inLiquidPass ?? batch.glass);
    if (passMode === WEBGPU_RENDER_PASS_MODES.objectId || passMode === WEBGPU_RENDER_PASS_MODES.cryptomatte) {
      return !inLiquidPass && batch.alphaMode !== 'add' && batch.parts.some(partTakesObjectId);
    }
    if (passMode === WEBGPU_RENDER_PASS_MODES.transmission) {
      return batch.glass || (!inLiquidPass && batch.blendMode === 'opaque');
    }
    return !inLiquidPass && batch.blendMode === 'opaque';
  }

  writePassUniforms(passMode, frame, environment) {
    const renderer = this.renderer;
    const floats = this.passFrameFloats;
    floats.fill(0);
    floats[0] = passMode;
    floats[1] = frame.passDepthRange ?? 100;
    floats[2] = frame.passFloat ? 1 : 0;
    floats.set(renderer.viewProjection, 4);
    floats.set(passMode === WEBGPU_RENDER_PASS_MODES.velocity ? previousVelocityViewProjection(renderer, frame) : renderer.viewProjection, 20);
    const volume = environment.volumeFog ?? {};
    const hasVolume = volume.density > 0;
    floats[36] = hasVolume ? 0 : (environment.fogStart ?? 0);
    floats[37] = hasVolume ? volume.density : (environment.fogDensity ?? 0.006);
    const volumeColor = hasVolume ? (volume.color ?? [0.6, 0.7, 0.8]) : (environment.fogColor ?? [0.35, 0.43, 0.43]);
    floats[40] = volumeColor[0];
    floats[41] = volumeColor[1];
    floats[42] = volumeColor[2];
    this.device.queue.writeBuffer(this.passFrameUniformBuffer, 0, floats);
  }

  recordDraws(encoder, passMode, passName, frame, environment, pixelsPerUnit, { colorView = null, batchFilter = null, preserveLastObjectId = false } = {}) {
    const renderer = this.renderer;
    const width = renderer.targetWidth;
    const height = renderer.targetHeight;
    const isFloat = Boolean(frame.passFloat);
    this.ensureTarget(width, height, isFloat);
    const { orderedParts } = this.ensureOrder();
    if (passMode === WEBGPU_RENDER_PASS_MODES.velocity) {
      this.uploadVelocityDeltas(frame, orderedParts);
    }
    const useRawBuffer = Boolean(colorView) && passMode <= LAST_RAW_PASS_MODE && passMode !== WEBGPU_RENDER_PASS_MODES.depth;
    const passUniformBuffer = useRawBuffer ? this.rawModeUniformBuffer(passMode) : this.passFrameUniformBuffer;
    if (!useRawBuffer) this.writePassUniforms(passMode, frame, environment);

    const clear = WEBGPU_PASS_BACKGROUNDS[passName] ?? DEFAULT_BACKGROUND;
    const reversed = Boolean(renderer.reversedDepth);
    const passKind = passMode <= LAST_RAW_PASS_MODE ? 'raw' : 'lit';
    const colorFormat = isFloat ? 'rgba16float' : 'rgba8unorm';
    const isIdPass = passMode === WEBGPU_RENDER_PASS_MODES.objectId || passMode === WEBGPU_RENDER_PASS_MODES.cryptomatte;

    const pass = encoder.beginRenderPass({
      label: `glaze-webgpu-pass-${passName}`,
      colorAttachments: [{
        view: colorView ?? this.colorView,
        clearValue: { r: clear[0], g: clear[1], b: clear[2], a: clear[3] },
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: reversed ? 0.0 : 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: !colorView && renderer.passSupport?.overlay ? 'store' : 'discard',
      },
    });

    const frameBindGroups = new Map();
    let activeFrameKey;
    let activePipelineKey = null;
    let drawCalls = 0;
    let trianglesDrawn = 0;

    for (const batch of renderer.rankedBatches ?? renderer.batches) {
      if (!this.drawsBatch(batch, passMode)) continue;
      if (batchFilter && !batchFilter(batch)) continue;
      const resolved = this.pipelineFor(batch, passKind, colorFormat);
      if (resolved.key !== activePipelineKey) {
        pass.setPipeline(resolved.pipeline);
        activePipelineKey = resolved.key;
      }
      const probeKey = batch.probeData ?? null;
      if (probeKey !== activeFrameKey) {
        let frameGroup = frameBindGroups.get(probeKey);
        if (!frameGroup) {
          frameGroup = this.createFrameBindGroup(batch, passUniformBuffer);
          frameBindGroups.set(probeKey, frameGroup);
        }
        pass.setBindGroup(0, frameGroup);
        activeFrameKey = probeKey;
      }
      const resources = this.ensureBatchResources(batch);
      pass.setBindGroup(2, this.materialBindGroupFor(batch, passMode, resources));
      if (batch.deformed) pass.setBindGroup(3, batch.deform.bindGroup);
      const streams = resolved.hasBaseMap && !batch.hasBaseMap
        ? { ...litVertexStreams(batch), withUv: true }
        : litVertexStreams(batch);

      if (isIdPass || !renderer.culling || batch.deformed || batch.crowdPose || batch.liveGeometry || batch.deepSlot !== undefined || batch.canopy >= 3) {
        pass.setBindGroup(1, resources.identityGroup);
        drawCalls += drawIndexedGeometry(pass, batch, batch.instanceCount, 0, streams);
        trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
        continue;
      }
      const selection = batch.selection;
      selectInstances(selection, {
        instanceData: batch.instanceData,
        instanceCount: batch.instanceCount,
        stride: WEBGPU_INSTANCE_FLOATS,
        bounds: batch.bounds,
        margin: swayCullMargin(batch, renderer),
        levelErrors: batch.levelErrors,
        planes: renderer.frustumPlanes,
        viewProjection: renderer.viewProjection,
        pixelsPerUnit,
        pixelError: renderer.lodPixelError,
        assemblyAmount: renderer.assemblyAmount,
        assemblyOffsetSlot: ASSEMBLY_INSTANCE_OFFSET,
        assemblyDetailSlot: ASSEMBLY_INSTANCE_OFFSET + 4,
      });
      if (selection.visibleCount === 0) continue;
      if (selection.isEverything) {
        pass.setBindGroup(1, resources.identityGroup);
        drawCalls += drawIndexedGeometry(pass, batch, batch.instanceCount, 0, streams);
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
      pass.setBindGroup(1, resources.visibleGroup);
      for (let level = 0; level < batch.levels.length; level++) {
        const count = selection.counts[level];
        if (count === 0) continue;
        const levelGpu = level === 0 && batch.frameRanges ? { ...batch, instanceOrder: selection.indices[0] } : batch.levels[level];
        drawCalls += drawIndexedGeometry(pass, levelGpu, count, batch.levelStarts[level], streams);
        trianglesDrawn += (levelGpu.indexCount / 3) * count;
      }
    }
    pass.end();

    if (!preserveLastObjectId) {
      if (passMode === WEBGPU_RENDER_PASS_MODES.objectId && !isFloat && !colorView) {
        this.lastObjectId = { width, height, viewProjection: Float32Array.from(renderer.viewProjection), view: this.colorView };
      } else {
        this.lastObjectId = null;
      }
    }
    return { drawCalls, trianglesDrawn };
  }

  recordCopyToSwap(encoder, swapView) {
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-pass-copy',
      colorAttachments: [{ view: swapView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.copyPipeline);
    pass.setBindGroup(0, this.copyBindGroup);
    pass.draw(3);
    pass.end();
    return 1;
  }

  /** Returns a ready object-ID texture view for per-object motion blur, reusing the preceding objectId pass when it matches. */
  ensureObjectIdViewForMotionBlur(encoder, environment, pixelsPerUnit) {
    const renderer = this.renderer;
    const cached = this.lastObjectId;
    if (cached && cached.width === renderer.targetWidth && cached.height === renderer.targetHeight && matricesEqual(cached.viewProjection, renderer.viewProjection)) {
      return { view: cached.view, drawCalls: 0 };
    }
    const { drawCalls } = this.recordDraws(encoder, WEBGPU_RENDER_PASS_MODES.objectId, 'objectId', { pass: 'objectId' }, environment, pixelsPerUnit);
    return { view: this.colorView, drawCalls };
  }

  releaseTargets() {
    this.colorTexture?.destroy?.();
    this.depthTexture?.destroy?.();
    this.colorTexture = null;
    this.colorView = null;
    this.depthTexture = null;
    this.depthView = null;
    this.copyBindGroup = null;
    this.width = 0;
    this.height = 0;
    this.lastObjectId = null;
  }

  dispose() {
    this.releaseTargets();
    this.passFrameUniformBuffer?.destroy?.();
    this.deltaBuffer?.destroy?.();
    for (const buffer of this.rawModeBuffers.values()) buffer?.destroy?.();
    this.rawModeBuffers.clear();
    for (const buffer of this.ownedBuffers) buffer?.destroy?.();
    for (const texture of this.auxTextures) texture?.destroy?.();
    this.ownedBuffers = [];
    this.auxTextures = [];
    this.auxTextureCache.clear();
  }
}

/** Installs the WebGL2-compatible `passSupport` table on a `WebGPUGlazeRenderer`. */
export function ensureWebGpuPassSupport(renderer) {
  if (!renderer.webGpuPasses) renderer.webGpuPasses = new WebGpuRenderPasses(renderer);
  if (!renderer.passSupport) {
    renderer.passSupport = {
      overlay: null,
      get texture() { return renderer.webGpuPasses?.colorTexture ?? null; },
      background: pass => WEBGPU_PASS_BACKGROUNDS[pass] ?? DEFAULT_BACKGROUND,
      objectParts: () => renderer.webGpuPasses.objectParts(),
      objectNames: () => renderer.webGpuPasses.objectNames(),
      objectNodes: () => renderer.webGpuPasses.objectNodes(),
      cryptomatteManifest: () => renderer.webGpuPasses.cryptomatteManifest(),
      releaseTargets: () => renderer.webGpuPasses?.releaseTargets(),
      dispose: () => renderer.webGpuPasses?.dispose(),
    };
  }
  return renderer.webGpuPasses;
}
