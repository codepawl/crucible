// Lazy WebGPU runtime for environment.volumeFog, environment.localVolumes and frame.volumeExplosion (#4363).
// Loaded on demand by WebGPUGlazeRenderer.create so eager bundles stay within budget and non-volume scenes pay nothing.
import { isBloomActive, resolveEffects } from './effects.js';
import { cloudLightDepth } from './cloud-light.js';
import {
  DEFAULT_FLOW_PERIOD,
  DEFAULT_FLOW_STRENGTH,
  createFogLightBuffers,
  fogUsesDetail,
  packFogLights,
  resolveFogDetail,
  volumeShadowAmbient,
} from './fog-field.js';
import { ambientOcclusionTargetSize, isAmbientOcclusionActive } from './glaze-webgpu-ambient-occlusion.js';
import { alignBytes4, createSolidWhiteFloat16Texture, gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { createWebGpuPostShader } from './glaze-webgpu-shaders.js';
import {
  EXPLOSION_POST_WGSL,
  EXPLOSION_UNIFORM_BYTES,
  EXPLOSION_UNIFORM_FLOATS,
  LOCAL_VOLUME_UNIFORM_BYTES,
  LOCAL_VOLUME_UNIFORM_FLOATS,
  MESH_VOLUME_UNIFORM_FLOATS,
  MIP_DOWNSAMPLE_WGSL,
  VOLUME_UNIFORM_BYTES,
  VOLUME_UNIFORM_FLOATS,
  createMeshVolumeShader,
  createWebGpuVolumeShader,
} from './glaze-webgpu-volume-fog-wgsl.js';
import { MAX_POINT_LIGHTS } from './light-limits.js';
import { fireLightsOf } from './local-volume-fire-light.js';
import { assertClosedMesh, bindLocalVolumeParts } from './local-volume-parts.js';
import {
  MAX_LOCAL_VOLUMES,
  createLocalVolumeBuffers,
  packLocalVolumes,
  resolveLocalVolumes,
} from './local-volumes.js';
import { loopSecondsOf, snapPeriod } from './seamless-loop.js';
import {
  BLACKBODY_HUE_TABLE,
  BLACKBODY_TABLE_COUNT,
  GRID_BORDER_VOXELS,
  floatToHalf,
  gridTemperature,
  gridUnitVelocity,
} from './volume-grid.js';
import { resolveVolumeFog, validateFogField } from './volumetric.js';

export { validateFogField };

const DEFAULT_SKY_TOP = [0.20, 0.38, 0.52];
const DEFAULT_SKY_BOTTOM = [0.62, 0.70, 0.67];
const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const COLOR_WRITE_RED = 0x1;
const COLOR_WRITE_GREEN = 0x2;

const BLACKBODY_TABLE_TEXELS = (() => {
  const texels = new Uint16Array(BLACKBODY_TABLE_COUNT * 4);
  for (let entry = 0; entry < BLACKBODY_TABLE_COUNT; entry++) {
    for (let channel = 0; channel < 3; channel++) {
      texels[entry * 4 + channel] = floatToHalf(BLACKBODY_HUE_TABLE[entry * 3 + channel]);
    }
    texels[entry * 4 + 3] = floatToHalf(1);
  }
  return texels;
})();

function fogIsLitByGrid(parts) {
  return parts.some(part => part.material?.irradianceGrid && !part.material.irradianceGrid.skyOnly);
}

function localSkyAmbient(renderer, environment) {
  const top = environment.skyTop ?? DEFAULT_SKY_TOP;
  const bottom = environment.skyBottom ?? DEFAULT_SKY_BOTTOM;
  return [0, 1, 2].map(channel => 0.5 * (top[channel] + bottom[channel]) * renderer.lighting.ambientIntensity);
}

function signedVolume(positions, indices) {
  let total = 0;
  for (let corner = 0; corner < indices.length; corner += 3) {
    const first = indices[corner] * 3;
    const second = indices[corner + 1] * 3;
    const third = indices[corner + 2] * 3;
    total += positions[first] * (positions[second + 1] * positions[third + 2] - positions[second + 2] * positions[third + 1])
      + positions[first + 1] * (positions[second + 2] * positions[third] - positions[second] * positions[third + 2])
      + positions[first + 2] * (positions[second] * positions[third + 1] - positions[second + 1] * positions[third]);
  }
  return total;
}

function matrixDeterminant(matrix) {
  return matrix[0] * (matrix[5] * matrix[10] - matrix[6] * matrix[9])
    - matrix[4] * (matrix[1] * matrix[10] - matrix[2] * matrix[9])
    + matrix[8] * (matrix[1] * matrix[6] - matrix[2] * matrix[5]);
}

function floatArrayToHalf(source, destination) {
  for (let index = 0; index < source.length; index++) {
    destination[index] = floatToHalf(source[index]);
  }
  return destination;
}

function createPlaceholderTexture3D(device, label) {
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label,
    size: [1, 1, 1],
    dimension: '3d',
    format: 'rgba16float',
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture({ texture }, new Uint16Array(4), { bytesPerRow: 8, rowsPerImage: 1 }, [1, 1, 1]);
  return texture;
}

function createPlaceholderTexture2D(device, label, format = 'rgba16float') {
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label,
    size: [1, 1, 1],
    format,
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  const data = format === 'rg32float' ? new Float32Array([0, 1e30]) : new Uint16Array(4);
  device.queue.writeTexture({ texture }, data, { bytesPerRow: 8, rowsPerImage: 1 }, [1, 1, 1]);
  return texture;
}

/** True when the frame requests any volume fog, local volume or volumetric explosion work. */
export function hasVolumeFrameWork(frame, environment, fogFieldOverride) {
  return Boolean(
    frame?.volumeExplosion
    || fogFieldOverride
    || (environment?.volumeFog?.density ?? 0) > 0
    || (environment?.volumeFog !== undefined && environment.volumeFog !== null && typeof environment.volumeFog !== 'object')
    || (environment?.localVolumes !== undefined && (!Array.isArray(environment.localVolumes) || environment.localVolumes.length > 0)),
  );
}

/** Owns the volume fog, local volume, closed mesh volume and explosion GPU resources for one WebGPUGlazeRenderer. */
export class WebGpuVolumeFog {
  constructor(renderer) {
    this.renderer = renderer;
    this.device = renderer.device;
    const bufferUsage = gpuBufferUsageFlags();
    const stage = gpuShaderStageFlags();

    this.volumeUniformBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-volume-uniforms',
      size: VOLUME_UNIFORM_BYTES,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    this.preBloomUniformBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-volume-prebloom-uniforms',
      size: VOLUME_UNIFORM_BYTES,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    this.localUniformBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-local-volume-uniforms',
      size: LOCAL_VOLUME_UNIFORM_BYTES,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    this.explosionUniformBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-explosion-uniforms',
      size: EXPLOSION_UNIFORM_BYTES,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    this.volumeUniformFloats = new Float32Array(VOLUME_UNIFORM_FLOATS);
    this.localUniformFloats = new Float32Array(LOCAL_VOLUME_UNIFORM_FLOATS);
    this.explosionUniformFloats = new Float32Array(EXPLOSION_UNIFORM_FLOATS);

    this.linearMipSampler = this.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.linearClampSampler = this.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      addressModeW: 'clamp-to-edge',
    });

    this.fallbackFieldTexture = createSolidWhiteFloat16Texture(this.device, 'glaze-webgpu-fog-field-fallback');
    this.fallbackFieldView = this.fallbackFieldTexture.createView();
    this.fallbackSkyTexture = createPlaceholderTexture3D(this.device, 'glaze-webgpu-fog-sky-fallback');
    this.fallbackSkyView = this.fallbackSkyTexture.createView();
    this.fallbackGridTexture = createPlaceholderTexture3D(this.device, 'glaze-webgpu-local-grid-fallback');
    this.fallbackGridView = this.fallbackGridTexture.createView();
    this.fallbackVelocityTexture = createPlaceholderTexture3D(this.device, 'glaze-webgpu-local-velocity-fallback');
    this.fallbackVelocityView = this.fallbackVelocityTexture.createView();
    this.fallbackEmissionTexture = createPlaceholderTexture2D(this.device, 'glaze-webgpu-local-emission-fallback', 'rgba16float');
    this.fallbackEmissionView = this.fallbackEmissionTexture.createView();

    this.meshFloat32 = Boolean(this.device.features?.has?.('float32-blendable'));
    this.meshFormat = this.meshFloat32 ? 'rg32float' : 'rgba16float';
    this.fallbackMeshTexture = createPlaceholderTexture2D(this.device, 'glaze-webgpu-local-mesh-fallback', this.meshFormat);
    this.fallbackMeshView = this.fallbackMeshTexture.createView();

    this.blackbodyTexture = this.device.createTexture({
      label: 'glaze-webgpu-local-blackbody',
      size: [BLACKBODY_TABLE_COUNT, 1, 1],
      format: 'rgba16float',
      usage: gpuTextureUsageFlags().TEXTURE_BINDING | gpuTextureUsageFlags().COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: this.blackbodyTexture },
      BLACKBODY_TABLE_TEXELS,
      { bytesPerRow: BLACKBODY_TABLE_COUNT * 8, rowsPerImage: 1 },
      [BLACKBODY_TABLE_COUNT, 1, 1],
    );
    this.blackbodyView = this.blackbodyTexture.createView();

    this.localGroupLayout = this.device.createBindGroupLayout({
      label: 'glaze-webgpu-local-volume-layout',
      entries: [
        { binding: 0, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility: stage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 3, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: stage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 5, visibility: stage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        { binding: 6, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.sceneGroupLayouts = new Map();
    this.volumePipelines = new Map();

    this.mipLayout = this.device.createBindGroupLayout({
      label: 'glaze-webgpu-volume-mip-layout',
      entries: [
        { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const mipModule = this.device.createShaderModule({ label: 'glaze-webgpu-volume-mip', code: MIP_DOWNSAMPLE_WGSL });
    this.mipPipeline = this.device.createRenderPipeline({
      label: 'glaze-webgpu-volume-mip-pipeline',
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.mipLayout] }),
      vertex: { module: mipModule, entryPoint: 'vertexMain' },
      fragment: { module: mipModule, entryPoint: 'fragmentMain', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    this.explosionLayout = this.device.createBindGroupLayout({
      label: 'glaze-webgpu-explosion-layout',
      entries: [{ binding: 0, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    this.explosionBindGroup = this.device.createBindGroup({
      label: 'glaze-webgpu-explosion-bind-group',
      layout: this.explosionLayout,
      entries: [{ binding: 0, resource: { buffer: this.explosionUniformBuffer } }],
    });
    this.explosionPipelines = new Map();

    this.meshUniformAlign = Math.max(256, this.device.limits?.minUniformBufferOffsetAlignment ?? 256);
    this.meshUniformBuffer = null;
    this.meshUniformScratch = new Float32Array(MESH_VOLUME_UNIFORM_FLOATS);
    this.meshLayouts = new Map();
    this.meshPipelines = new Map();
    this.meshGeometries = new Map();
    this.meshTarget = null;

    this.preBloomSceneTexture = null;
    this.preBloomSceneView = null;
    this.postOutputTexture = null;
    this.postOutputView = null;
    this.postOutputBindGroup = null;
    this.mipChain = null;
    this.targetWidth = 0;
    this.targetHeight = 0;

    this.fogLightBuffers = null;
    this.localVolumeBuffers = null;
    this.fogFieldCache = null;
    this.fogSkyCache = null;
    this.localGridCache = null;
    this.localVelocityCache = null;
    this.localEmissionMaskReady = false;
  }

  sceneGroupLayout(multisampled) {
    const key = multisampled ? 1 : 0;
    let layout = this.sceneGroupLayouts.get(key);
    if (layout) return layout;
    const stage = gpuShaderStageFlags();
    layout = this.device.createBindGroupLayout({
      label: `glaze-webgpu-volume-scene-layout-${key}`,
      entries: [
        { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: stage.FRAGMENT, texture: { sampleType: 'depth', multisampled } },
        { binding: 3, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: stage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 6, visibility: stage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 7, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 8, visibility: stage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 9, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.sceneGroupLayouts.set(key, layout);
    return layout;
  }

  volumePipeline(config) {
    const format = config.preBloom ? this.renderer.hdrColorFormat : 'rgba16float';
    const key = [
      format,
      config.multisampled ? 1 : 0,
      config.reversedDepth ? 1 : 0,
      config.hasVolumeFog ? 1 : 0,
      config.hasField ? 1 : 0,
      config.hasDetail ? 1 : 0,
      config.hasLights ? 1 : 0,
      config.hasSky ? 1 : 0,
      config.hasLocal ? 1 : 0,
      config.localKind,
      config.hasMotion ? 1 : 0,
      config.hasNoiseOctaves ? 1 : 0,
      config.hasGridDetail ? 1 : 0,
      config.isCloud ? 1 : 0,
      config.preBloom ? 1 : 0,
    ].join(':');
    let pipeline = this.volumePipelines.get(key);
    if (pipeline) return pipeline;
    const module = this.device.createShaderModule({
      label: `glaze-webgpu-volume-${key}`,
      code: createWebGpuVolumeShader(config),
    });
    pipeline = this.device.createRenderPipeline({
      label: `glaze-webgpu-volume-pipeline-${key}`,
      layout: this.device.createPipelineLayout({
        bindGroupLayouts: [this.sceneGroupLayout(config.multisampled), this.localGroupLayout],
      }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.volumePipelines.set(key, pipeline);
    return pipeline;
  }

  prepareFrame(frame, environment) {
    const renderer = this.renderer;
    const volume = resolveVolumeFog(environment.volumeFog);
    if (renderer.fogFieldOverride) volume.field = renderer.fogFieldOverride;
    const hasVolumeFog = volume.density > 0;
    if (hasVolumeFog) {
      if (!renderer.depth || !renderer.hdr || renderer.transparent || renderer.benchmark) {
        throw new Error('Volume fog requires depth:true, active HDR and an opaque canvas');
      }
      const frameTime = frame.time ?? 0;
      if (!Number.isFinite(frameTime) || Math.abs(frameTime) > 1e6) {
        throw new RangeError('Volume time must be finite and within ±1000000 seconds');
      }
      const direction = environment.lightDirection;
      const lightLength = direction?.length === 3 ? Math.hypot(...direction) : NaN;
      if (!Number.isFinite(lightLength) || lightLength < 1e-6 || !Array.from(direction).every(component => typeof component === 'number' && Math.abs(component) <= 1e6)) {
        throw new RangeError('Volume light direction must have a finite nonzero length and bounded components');
      }
    }

    let resolvedLocal = [];
    const rawLocal = environment.localVolumes;
    if (rawLocal !== undefined && !(Array.isArray(rawLocal) && rawLocal.length === 0)) {
      resolvedLocal = resolveLocalVolumes(rawLocal, 'environment.localVolumes');
    }
    const hasLocalVolumes = resolvedLocal.length > 0;
    if (hasLocalVolumes) {
      if (!renderer.depth || !renderer.hdr || renderer.transparent || renderer.benchmark) {
        throw new Error('Local volumes require depth:true, active HDR and an opaque canvas');
      }
      const effects = resolveEffects(frame.effects);
      const volumeTime = environment.volumeTime ?? frame.time ?? 0;
      const volumeShutter = environment.volumeShutter ?? effects.motionBlur.shutter;
      const boundLocal = bindLocalVolumeParts(resolvedLocal, renderer.sceneParts, { time: volumeTime, shutter: volumeShutter });
      if (resolvedLocal.some(localVolume => localVolume.lightsScene === true)) {
        const ownLights = environment.pointLights ?? [];
        const fireLights = fireLightsOf(boundLocal, MAX_POINT_LIGHTS - ownLights.length);
        if (fireLights.length > 0) environment.pointLights = [...ownLights, ...fireLights];
      }
      this.localVolumeBuffers ??= createLocalVolumeBuffers();
      packLocalVolumes(boundLocal, this.localVolumeBuffers);
      for (const { part, label } of this.localVolumeBuffers.meshParts) assertClosedMesh(part, label);
    } else if (this.localVolumeBuffers) {
      this.localVolumeBuffers.count = 0;
      this.localVolumeBuffers.meshParts = [];
      this.localVolumeBuffers.emissive = false;
      this.localVolumeBuffers.blurred = false;
    }

    const hasExplosion = Boolean(frame.volumeExplosion);
    if (hasExplosion && !renderer.hdr) {
      throw new Error('Volume explosion needs the WebGPU renderer opened with hdr: true. Pass hdr: true or draw this scene with WebGL2.');
    }

    const volumeShadowWanted = hasVolumeFog || (hasLocalVolumes && resolvedLocal.some(localVolume => localVolume.scatter > 0));
    const needsEmissionMask = hasLocalVolumes
      && !frame.reflectionTarget
      && (environment.keyIntensity ?? 1) > 0
      && resolvedLocal.some(localVolume => localVolume.shape !== 'mesh' && localVolume.castShadow === true && localVolume.density > 0)
      && renderer.sceneParts.some(part => (part.material?.emission ?? 0) > 0);
    this.localEmissionMaskReady = false;

    return {
      volume,
      hasVolumeFog,
      hasLocalVolumes,
      hasExplosion,
      volumeShadowWanted,
      needsEmissionMask,
      needsDepth: hasVolumeFog || hasLocalVolumes,
      hasMeshVolumes: hasLocalVolumes && this.localVolumeBuffers.meshParts.length > 0,
      emissiveLocal: hasLocalVolumes && this.localVolumeBuffers.emissive,
    };
  }

  ensurePreBloomSceneTarget(width, height) {
    if (this.preBloomSceneTexture && this.preBloomWidth === width && this.preBloomHeight === height) {
      return this.preBloomSceneView;
    }
    this.preBloomSceneTexture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    this.preBloomSceneTexture = this.device.createTexture({
      label: 'glaze-webgpu-volume-prebloom-scene',
      size: [width, height, 1],
      format: this.renderer.hdrColorFormat,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.preBloomSceneView = this.preBloomSceneTexture.createView();
    this.preBloomWidth = width;
    this.preBloomHeight = height;
    return this.preBloomSceneView;
  }

  blitToPreBloom(encoder, sourceView, width, height) {
    const destinationView = this.ensurePreBloomSceneTarget(width, height);
    const format = this.renderer.hdrColorFormat;
    if (!this.preBloomBlitPipeline || this.preBloomBlitFormat !== format) {
      const module = this.device.createShaderModule({ label: 'glaze-webgpu-volume-prebloom-blit', code: MIP_DOWNSAMPLE_WGSL });
      this.preBloomBlitPipeline = this.device.createRenderPipeline({
        label: 'glaze-webgpu-volume-prebloom-blit-pipeline',
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.mipLayout] }),
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      this.preBloomBlitFormat = format;
    }
    const bindGroup = this.device.createBindGroup({
      label: 'glaze-webgpu-volume-prebloom-blit-bg',
      layout: this.mipLayout,
      entries: [
        { binding: 0, resource: sourceView },
        { binding: 1, resource: this.linearClampSampler },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-volume-prebloom-blit',
      colorAttachments: [{
        view: destinationView,
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(this.preBloomBlitPipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    return 1;
  }

  ensurePostOutputTarget(width, height) {
    if (this.postOutputTexture && this.targetWidth === width && this.targetHeight === height) {
      return this.postOutputView;
    }
    this.postOutputTexture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    this.postOutputTexture = this.device.createTexture({
      label: 'glaze-webgpu-volume-post-output',
      size: [width, height, 1],
      format: 'rgba16float',
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.postOutputView = this.postOutputTexture.createView();
    this.postOutputBindGroup = null;
    this.targetWidth = width;
    this.targetHeight = height;
    return this.postOutputView;
  }

  ensurePostOutputBindGroup() {
    const renderer = this.renderer;
    const bloomView = renderer.bloomChain?.resultView ?? renderer.fallbackPostView;
    const occlusionView = renderer.ambientOcclusion?.view ?? renderer.fallbackPostView;
    const lookView = renderer.lookView ?? renderer.fallbackLookView;
    if (
      this.postOutputBindGroup
      && this.postOutputBindGroupKeys?.postOutputView === this.postOutputView
      && this.postOutputBindGroupKeys?.bloomView === bloomView
      && this.postOutputBindGroupKeys?.occlusionView === occlusionView
      && this.postOutputBindGroupKeys?.lookView === lookView
    ) {
      return this.postOutputBindGroup;
    }
    this.postOutputBindGroup = this.device.createBindGroup({
      label: 'glaze-webgpu-volume-post-bind-group',
      layout: renderer.layouts.postBindGroupLayout,
      entries: [
        { binding: 0, resource: this.postOutputView },
        { binding: 1, resource: renderer.postSampler },
        { binding: 2, resource: { buffer: renderer.postUniformBuffer } },
        { binding: 3, resource: bloomView },
        { binding: 4, resource: occlusionView },
        { binding: 5, resource: lookView },
      ],
    });
    this.postOutputBindGroupKeys = { postOutputView: this.postOutputView, bloomView, occlusionView, lookView };
    return this.postOutputBindGroup;
  }

  ensureMipChain(width, height) {
    if (this.mipChain && this.mipChain.width === width && this.mipChain.height === height) return this.mipChain;
    this.mipChain?.texture?.destroy?.();
    const mipLevelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const usage = gpuTextureUsageFlags();
    const texture = this.device.createTexture({
      label: 'glaze-webgpu-volume-mip-chain',
      size: [width, height, 1],
      mipLevelCount,
      format: 'rgba16float',
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    const levelViews = [];
    const downsampleBindGroups = [];
    for (let level = 0; level < mipLevelCount; level++) {
      levelViews.push(texture.createView({ baseMipLevel: level, mipLevelCount: 1 }));
    }
    for (let level = 1; level < mipLevelCount; level++) {
      downsampleBindGroups.push(this.device.createBindGroup({
        label: `glaze-webgpu-volume-mip-bg-${level}`,
        layout: this.mipLayout,
        entries: [
          { binding: 0, resource: levelViews[level - 1] },
          { binding: 1, resource: this.linearClampSampler },
        ],
      }));
    }
    this.mipChain = {
      width,
      height,
      mipLevelCount,
      texture,
      fullView: texture.createView(),
      levelViews,
      downsampleBindGroups,
      sourceBindGroups: new WeakMap(),
    };
    return this.mipChain;
  }

  recordMipChain(encoder, sourceView, width, height) {
    const chain = this.ensureMipChain(width, height);
    let firstBindGroup = chain.sourceBindGroups.get(sourceView);
    if (!firstBindGroup) {
      firstBindGroup = this.device.createBindGroup({
        label: 'glaze-webgpu-volume-mip-bg-0',
        layout: this.mipLayout,
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: this.linearClampSampler },
        ],
      });
      chain.sourceBindGroups.set(sourceView, firstBindGroup);
    }
    for (let level = 0; level < chain.mipLevelCount; level++) {
      const pass = encoder.beginRenderPass({
        label: `glaze-webgpu-volume-mip-${level}`,
        colorAttachments: [{
          view: chain.levelViews[level],
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      pass.setPipeline(this.mipPipeline);
      pass.setBindGroup(0, level === 0 ? firstBindGroup : chain.downsampleBindGroups[level - 1]);
      pass.draw(3);
      pass.end();
    }
    return { view: chain.fullView, drawCalls: chain.mipLevelCount };
  }

  uploadFogField(field) {
    if (!field) return this.fallbackFieldView;
    const renderer = this.renderer;
    const cached = this.fogFieldCache;
    if (cached && cached.field === field && !renderer.fogFieldDirty) return cached.view;
    const reuse = cached && cached.width === field.width && cached.height === field.height;
    const halfData = reuse ? cached.halfData : new Uint16Array(field.width * field.height * 4);
    floatArrayToHalf(field.data, halfData);
    let texture;
    let view;
    if (reuse) {
      texture = cached.texture;
      view = cached.view;
    } else {
      cached?.texture?.destroy?.();
      const usage = gpuTextureUsageFlags();
      texture = this.device.createTexture({
        label: 'glaze-webgpu-fog-field',
        size: [field.width, field.height, 1],
        format: 'rgba16float',
        usage: usage.TEXTURE_BINDING | usage.COPY_DST,
      });
      view = texture.createView();
    }
    this.device.queue.writeTexture(
      { texture },
      halfData,
      { bytesPerRow: field.width * 8, rowsPerImage: field.height },
      [field.width, field.height, 1],
    );
    this.fogFieldCache = { field, width: field.width, height: field.height, texture, view, halfData };
    renderer.fogFieldDirty = false;
    return view;
  }

  uploadFogSkyVisibility(volume, environment) {
    const renderer = this.renderer;
    const computeData = renderer.fogSkyVisibility?.computeData;
    if (!computeData || !(volume.density > 0) || volume.shadowAmbient !== undefined) {
      return { view: this.fallbackSkyView, active: false };
    }
    const key = `${volume.minimum}|${volume.maximum}`;
    const cached = this.fogSkyCache;
    if (cached && cached.parts === renderer.sceneParts && cached.key === key) {
      return { view: cached.view ?? this.fallbackSkyView, active: Boolean(cached.view) };
    }
    cached?.texture?.destroy?.();
    const computed = computeData(renderer.sceneParts, volume, environment);
    if (!computed) {
      this.fogSkyCache = { parts: renderer.sceneParts, key, texture: null, view: null };
      return { view: this.fallbackSkyView, active: false };
    }
    const [width, height, depth] = computed.size;
    const halfData = floatArrayToHalf(computed.cells, new Uint16Array(computed.cells.length));
    const usage = gpuTextureUsageFlags();
    const texture = this.device.createTexture({
      label: 'glaze-webgpu-fog-sky-visibility',
      size: [width, height, depth],
      dimension: '3d',
      format: 'rgba16float',
      usage: usage.TEXTURE_BINDING | usage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture },
      halfData,
      { bytesPerRow: width * 8, rowsPerImage: height },
      [width, height, depth],
    );
    const view = texture.createView();
    this.fogSkyCache = { parts: renderer.sceneParts, key, texture, view };
    return { view, active: true };
  }

  uploadGridTexture3D(cacheKey, label, grid, scale, writeVoxel) {
    const cached = this[cacheKey];
    if (cached && cached.grid === grid && cached.scale === scale) return cached.view;
    if (!grid || !writeVoxel) return cacheKey === 'localGridCache' ? this.fallbackGridView : this.fallbackVelocityView;
    const resolution = grid.resolution;
    const reuse = cached && cached.resolution.join('x') === resolution.join('x');
    const padded = resolution.map(count => count + 2 * GRID_BORDER_VOXELS);
    const texelCount = padded[0] * padded[1] * padded[2] * 4;
    const texels = reuse && cached.texels ? cached.texels : new Uint16Array(texelCount);
    for (let z = 0; z < resolution[2]; z++) {
      for (let y = 0; y < resolution[1]; y++) {
        for (let x = 0; x < resolution[0]; x++) {
          const voxel = x + resolution[0] * (y + resolution[1] * z);
          const texel = ((x + GRID_BORDER_VOXELS) + padded[0] * ((y + GRID_BORDER_VOXELS) + padded[1] * (z + GRID_BORDER_VOXELS))) * 4;
          writeVoxel(texels, voxel, texel);
        }
      }
    }
    let texture;
    let view;
    if (reuse) {
      texture = cached.texture;
      view = cached.view;
    } else {
      cached?.texture?.destroy?.();
      const usage = gpuTextureUsageFlags();
      texture = this.device.createTexture({
        label,
        size: [padded[0], padded[1], padded[2]],
        dimension: '3d',
        format: 'rgba16float',
        usage: usage.TEXTURE_BINDING | usage.COPY_DST,
      });
      view = texture.createView();
    }
    this.device.queue.writeTexture(
      { texture },
      texels,
      { bytesPerRow: padded[0] * 8, rowsPerImage: padded[1] },
      [padded[0], padded[1], padded[2]],
    );
    this[cacheKey] = { grid, scale, texture, view, resolution, texels };
    return view;
  }

  uploadLocalGridView(buffers, environment) {
    const volume = buffers?.gridVolume;
    if (!volume) return this.fallbackGridView;
    if (volume.cloud) {
      const sun = environment.lightDirection;
      const key = 'cloud/' + [...volume.size, ...sun].join('/');
      if (this.localGridCache?.grid === volume.gridData && this.localGridCache.scale === key) return this.localGridCache.view;
      const sunlight = cloudLightDepth(volume.gridData, volume.size, sun);
      const skylight = cloudLightDepth(volume.gridData, volume.size, [0, 1, 0]);
      return this.uploadGridTexture3D('localGridCache', 'glaze-webgpu-local-grid', volume.gridData, key, (texels, voxel, texel) => {
        texels[texel] = volume.gridData.channels.density[voxel];
        texels[texel + 1] = floatToHalf(skylight[voxel]);
        texels[texel + 2] = texels[texel];
        texels[texel + 3] = floatToHalf(sunlight[voxel]);
      });
    }
    const grid = volume.gridData;
    const { density, temperature, flame } = grid?.channels ?? {};
    const flameTemperature = volume.flameTemperature ?? null;
    const remapped = grid && flameTemperature ? gridTemperature(grid, flameTemperature) : null;
    const remapKey = flameTemperature ? `${flameTemperature.ignition}|${flameTemperature.maximum}` : null;
    return this.uploadGridTexture3D('localGridCache', 'glaze-webgpu-local-grid', grid, remapKey, (texels, voxel, texel) => {
      texels[texel] = density[voxel];
      texels[texel + 1] = temperature ? temperature[voxel] : 0;
      texels[texel + 2] = (flame ?? density)[voxel];
      texels[texel + 3] = remapped ? floatToHalf(remapped[voxel]) : (!flameTemperature && temperature ? temperature[voxel] : 0);
    });
  }

  uploadLocalVelocityView(buffers) {
    if (!buffers || !(buffers.gridShutter > 0)) return this.fallbackVelocityView;
    const volume = buffers.gridVolume;
    const grid = volume?.gridData ?? null;
    const velocity = grid ? gridUnitVelocity(grid, volume.size) : null;
    if (!velocity) return this.fallbackVelocityView;
    return this.uploadGridTexture3D('localVelocityCache', 'glaze-webgpu-local-velocity', grid, volume.size.join(','), (texels, voxel, texel) => {
      texels[texel] = floatToHalf(velocity.x[voxel]);
      texels[texel + 1] = floatToHalf(velocity.y[voxel]);
      texels[texel + 2] = floatToHalf(velocity.z[voxel]);
      texels[texel + 3] = 0;
    });
  }

  meshGroupLayout(multisampled) {
    const key = multisampled ? 1 : 0;
    let layout = this.meshLayouts.get(key);
    if (layout) return layout;
    const stage = gpuShaderStageFlags();
    layout = this.device.createBindGroupLayout({
      label: `glaze-webgpu-mesh-volume-layout-${key}`,
      entries: [
        { binding: 0, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
        { binding: 1, visibility: stage.FRAGMENT, texture: { sampleType: 'depth', multisampled } },
      ],
    });
    this.meshLayouts.set(key, layout);
    return layout;
  }

  meshPipeline(multisampled, reversedDepth, entryPass, clockwise) {
    const key = `${multisampled ? 1 : 0}:${reversedDepth ? 1 : 0}:${entryPass ? 1 : 0}:${clockwise ? 1 : 0}`;
    let pipeline = this.meshPipelines.get(key);
    if (pipeline) return pipeline;
    const moduleKey = `m:${multisampled ? 1 : 0}:${reversedDepth ? 1 : 0}`;
    let module = this.meshPipelines.get(moduleKey);
    if (!module) {
      module = this.device.createShaderModule({
        label: `glaze-webgpu-mesh-volume-${moduleKey}`,
        code: createMeshVolumeShader({ multisampled, reversedDepth }),
      });
      this.meshPipelines.set(moduleKey, module);
    }
    pipeline = this.device.createRenderPipeline({
      label: `glaze-webgpu-mesh-volume-pipeline-${key}`,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.meshGroupLayout(multisampled)] }),
      vertex: {
        module,
        entryPoint: 'vertexMain',
        buffers: [{
          arrayStride: 12,
          attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
        }],
      },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [{
          format: this.meshFormat,
          writeMask: entryPass ? COLOR_WRITE_GREEN : COLOR_WRITE_RED,
          blend: {
            color: entryPass
              ? { srcFactor: 'one', dstFactor: 'one', operation: 'min' }
              : { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: clockwise ? 'cw' : 'ccw' },
    });
    this.meshPipelines.set(key, pipeline);
    return pipeline;
  }

  ensureMeshTarget(width, height, layers) {
    const totalHeight = height * layers;
    if (this.meshTarget && this.meshTarget.width === width && this.meshTarget.height === totalHeight) {
      return this.meshTarget;
    }
    const limit = this.device.limits?.maxTextureDimension2D ?? 8192;
    if (width > limit || totalHeight > limit) {
      throw new RangeError(`${layers} mesh volumes at ${width}x${height} need a ${width}x${totalHeight} buffer, past this device's limit of ${limit}; use fewer volumes with fit "mesh", a smaller canvas or fit "bounds"`);
    }
    this.meshTarget?.texture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    const texture = this.device.createTexture({
      label: 'glaze-webgpu-local-mesh-volumes',
      size: [width, totalHeight, 1],
      format: this.meshFormat,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.meshTarget = { texture, view: texture.createView(), width, height: totalHeight };
    return this.meshTarget;
  }

  uploadMeshGeometry(geometry) {
    let gpu = this.meshGeometries.get(geometry);
    if (gpu) return gpu;
    const bufferUsage = gpuBufferUsageFlags();
    const positions = geometry.positions instanceof Float32Array ? geometry.positions : new Float32Array(geometry.positions);
    const shortIndices = geometry.indices instanceof Uint16Array;
    const indices = shortIndices || geometry.indices instanceof Uint32Array ? geometry.indices : new Uint32Array(geometry.indices);
    const positionBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-mesh-volume-positions',
      size: alignBytes4(positions.byteLength),
      usage: bufferUsage.VERTEX | bufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(positionBuffer, 0, positions);
    const indexBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-mesh-volume-indices',
      size: alignBytes4(indices.byteLength),
      usage: bufferUsage.INDEX | bufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(indexBuffer, 0, indices);
    gpu = {
      positionBuffer,
      indexBuffer,
      indexFormat: shortIndices ? 'uint16' : 'uint32',
      count: indices.length,
      insideOut: signedVolume(geometry.positions, geometry.indices) < 0,
    };
    this.meshGeometries.set(geometry, gpu);
    return gpu;
  }

  pruneMeshGeometries(meshParts) {
    const inUse = new Set(meshParts.map(({ part }) => part.geometry));
    for (const [geometry, gpu] of this.meshGeometries) {
      if (inUse.has(geometry)) continue;
      gpu.positionBuffer.destroy?.();
      gpu.indexBuffer.destroy?.();
      this.meshGeometries.delete(geometry);
    }
  }

  recordMeshVolumes(encoder, frame, width, height) {
    const meshParts = this.localVolumeBuffers?.meshParts ?? [];
    if (meshParts.length === 0) {
      if (this.meshGeometries.size > 0) this.pruneMeshGeometries(meshParts);
      return 0;
    }
    this.pruneMeshGeometries(meshParts);
    const target = this.ensureMeshTarget(width, height, meshParts.length);
    const renderer = this.renderer;
    const multisampled = renderer.samples > 1;
    const bufferUsage = gpuBufferUsageFlags();
    if (!this.meshUniformBuffer) {
      this.meshUniformBuffer = this.device.createBuffer({
        label: 'glaze-webgpu-mesh-volume-uniforms',
        size: this.meshUniformAlign * MAX_LOCAL_VOLUMES * 2,
        usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
      });
    }
    const bindGroup = this.device.createBindGroup({
      label: 'glaze-webgpu-mesh-volume-bg',
      layout: this.meshGroupLayout(multisampled),
      entries: [
        { binding: 0, resource: { buffer: this.meshUniformBuffer, size: MESH_VOLUME_UNIFORM_FLOATS * 4 } },
        { binding: 1, resource: renderer.msaaDepthView },
      ],
    });
    const scratch = this.meshUniformScratch;
    const orthographic = frame.projection === 'orthographic' ? 1 : 0;
    const entryFlag = this.meshFloat32 ? 1 : 2;
    const clearEntry = this.meshFloat32 ? 1e30 : 60000;
    const draws = [];
    for (let slice = 0; slice < meshParts.length; slice++) {
      const part = meshParts[slice].part;
      const gpu = this.uploadMeshGeometry(part.geometry);
      const matrix = part.matrix ?? IDENTITY_MATRIX;
      const clockwise = gpu.insideOut !== (matrixDeterminant(matrix) < 0);
      for (let passMode = 0; passMode < 2; passMode++) {
        scratch.set(renderer.viewProjection, 0);
        scratch.set(matrix, 16);
        scratch.set(renderer.inverseViewProjection, 32);
        scratch[48] = frame.eye[0];
        scratch[49] = frame.eye[1];
        scratch[50] = frame.eye[2];
        scratch[51] = orthographic;
        scratch[52] = width;
        scratch[53] = height;
        scratch[54] = slice * height;
        scratch[55] = passMode === 1 ? entryFlag : 0;
        const dynamicOffset = (slice * 2 + passMode) * this.meshUniformAlign;
        this.device.queue.writeBuffer(this.meshUniformBuffer, dynamicOffset, scratch);
      }
      draws.push({ slice, gpu, clockwise });
    }
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-mesh-volume-pass',
      colorAttachments: [{
        view: target.view,
        clearValue: { r: 0, g: clearEntry, b: 0, a: 0 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    let drawCalls = 0;
    for (const { slice, gpu, clockwise } of draws) {
      pass.setViewport(0, slice * height, width, height, 0, 1);
      pass.setScissorRect(0, slice * height, width, height);
      pass.setVertexBuffer(0, gpu.positionBuffer);
      pass.setIndexBuffer(gpu.indexBuffer, gpu.indexFormat);
      pass.setPipeline(this.meshPipeline(multisampled, renderer.reversedDepth, false, clockwise));
      pass.setBindGroup(0, bindGroup, [slice * 2 * this.meshUniformAlign]);
      pass.drawIndexed(gpu.count);
      pass.setPipeline(this.meshPipeline(multisampled, renderer.reversedDepth, true, clockwise));
      pass.setBindGroup(0, bindGroup, [(slice * 2 + 1) * this.meshUniformAlign]);
      pass.drawIndexed(gpu.count);
      drawCalls += 2;
    }
    pass.end();
    return drawCalls;
  }

  writeVolumeUniforms(buffer, { frame, effects, environment, volume, width, height, preBloom, hasField, hasSky, hasDetail, lightCount }) {
    const renderer = this.renderer;
    const floats = this.volumeUniformFloats;
    floats.fill(0);
    floats.set(renderer.inverseViewProjection, 0);
    floats.set(renderer.lightProjection, 16);
    floats[32] = frame.eye[0];
    floats[33] = frame.eye[1];
    floats[34] = frame.eye[2];
    floats[35] = frame.time ?? 0;
    floats[36] = width;
    floats[37] = height;
    floats[38] = frame.projection === 'orthographic' ? 1 : 0;
    floats[39] = preBloom ? 1 : 0;

    if (!preBloom && effects) {
      const occlusionTarget = ambientOcclusionTargetSize(width, height);
      floats[40] = isAmbientOcclusionActive(effects) ? effects.ambientOcclusion : 0;
      floats[41] = 1 / occlusionTarget.width;
      floats[42] = 1 / occlusionTarget.height;
      floats[43] = isBloomActive(effects) ? effects.bloom.strength : 0;
    }

    const lightDirection = environment.lightDirection;
    const keyColor = renderer.lighting.keyColor;
    floats[44] = lightDirection[0];
    floats[45] = lightDirection[1];
    floats[46] = lightDirection[2];
    floats[47] = volume ? volume.density : 0;
    floats[48] = keyColor[0];
    floats[49] = keyColor[1];
    floats[50] = keyColor[2];
    floats[51] = volume ? volume.steps : 16;

    if (volume && volume.density > 0) {
      const loopSeconds = loopSecondsOf(frame, 'fog');
      const detail = resolveFogDetail(volume);
      const flowPeriod = volume.flowPeriod ?? DEFAULT_FLOW_PERIOD;
      floats.set(volume.minimum, 52);
      floats[55] = volume.anisotropy;
      floats.set(volume.maximum, 56);
      floats[59] = volumeShadowAmbient(volume, renderer.sceneParts, renderer.skyOpenness);
      floats.set(volume.color, 60);
      floats[63] = fogIsLitByGrid(renderer.sceneParts) ? 1 : 0;
      floats.set(volume.ambient, 64);
      floats[67] = volume.noiseAmount;
      floats.set(volume.drift, 68);
      floats[71] = volume.noiseScale;
      floats[72] = volume.maxDistance;
      floats[73] = volume.heightFalloff;
      floats[74] = loopSeconds;
      floats[75] = volume.profile === 'smoothstep' ? 1 : 0;
      floats[76] = volume.flowStrength ?? DEFAULT_FLOW_STRENGTH;
      floats[77] = loopSeconds > 0 ? snapPeriod(flowPeriod, loopSeconds) : flowPeriod;
      floats[78] = detail.profileSoftness;
      floats[79] = detail.keyScattering;
      floats[80] = detail.detailOctaves;
      floats[81] = detail.detailAmount;
      floats[82] = detail.warp;
      floats[83] = detail.contrast;
      floats[84] = detail.glow;
      floats[85] = detail.scatterOctaves;
      floats[86] = detail.multiScatter;
      floats[87] = detail.multiExtinction;
      floats[88] = detail.multiAnisotropy;
      floats[89] = detail.keyTransmittance;
      floats[90] = detail.surfaceTransmittance;
      floats[91] = detail.beamRadius;
      floats[92] = lightCount;
      floats[93] = hasField ? 1 : 0;
      floats[94] = hasSky ? 1 : 0;
      floats[95] = hasDetail ? 1 : 0;
      if (lightCount > 0 && this.fogLightBuffers) {
        floats.set(this.fogLightBuffers.positions, 96);
        floats.set(this.fogLightBuffers.colors, 128);
        floats.set(this.fogLightBuffers.directions, 160);
        floats.set(this.fogLightBuffers.cones, 192);
      }
    }
    this.device.queue.writeBuffer(buffer, 0, floats);
  }

  writeLocalUniforms(environment, hasLocal) {
    const floats = this.localUniformFloats;
    floats.fill(0);
    const buffers = this.localVolumeBuffers;
    if (hasLocal && buffers && buffers.count > 0) {
      const skyAmbient = localSkyAmbient(this.renderer, environment);
      floats[0] = buffers.count;
      floats[1] = buffers.gridShutter;
      floats[2] = this.localEmissionMaskReady ? 1 : 0;
      floats[3] = this.meshFloat32 ? 1e29 : 59000;
      floats[4] = skyAmbient[0];
      floats[5] = skyAmbient[1];
      floats[6] = skyAmbient[2];
      floats[7] = 1;
      floats.set(buffers.centers, 8);
      floats.set(buffers.extents, 40);
      floats.set(buffers.absorption, 72);
      floats.set(buffers.emission, 104);
      floats.set(buffers.steps, 136);
      floats.set(buffers.axes, 168);
      floats.set(buffers.grid, 264);
      floats.set(buffers.rampSetup, 296);
      floats.set(buffers.rampColors, 328);
    }
    this.device.queue.writeBuffer(this.localUniformBuffer, 0, floats);
  }

  createLocalBindGroup(environment, hasLocal) {
    const buffers = hasLocal ? this.localVolumeBuffers : null;
    const meshView = buffers?.meshParts?.length > 0 && this.meshTarget ? this.meshTarget.view : this.fallbackMeshView;
    const gridView = this.uploadLocalGridView(buffers, environment);
    const velocityView = this.uploadLocalVelocityView(buffers);
    const emissionView = this.localEmissionMaskReady && this.renderer.webGpuPasses?.colorView
      ? this.renderer.webGpuPasses.colorView
      : this.fallbackEmissionView;
    return this.device.createBindGroup({
      label: 'glaze-webgpu-local-volume-bg',
      layout: this.localGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.localUniformBuffer } },
        { binding: 1, resource: meshView },
        { binding: 2, resource: gridView },
        { binding: 3, resource: this.blackbodyView },
        { binding: 4, resource: velocityView },
        { binding: 5, resource: emissionView },
        { binding: 6, resource: this.linearClampSampler },
      ],
    });
  }

  createSceneBindGroup({ multisampled, frameView, bloomView, occlusionView, fieldView, skyView, uniformBuffer }) {
    const renderer = this.renderer;
    return this.device.createBindGroup({
      label: 'glaze-webgpu-volume-scene-bg',
      layout: this.sceneGroupLayout(multisampled),
      entries: [
        { binding: 0, resource: frameView },
        { binding: 1, resource: this.linearMipSampler },
        { binding: 2, resource: renderer.msaaDepthView },
        { binding: 3, resource: bloomView },
        { binding: 4, resource: occlusionView },
        { binding: 5, resource: renderer.shadowTextureView },
        { binding: 6, resource: renderer.shadowSampler },
        { binding: 7, resource: fieldView },
        { binding: 8, resource: skyView },
        { binding: 9, resource: { buffer: uniformBuffer } },
      ],
    });
  }

  recordPreBloom(encoder, frame, environment, width, height) {
    const renderer = this.renderer;
    const buffers = this.localVolumeBuffers;
    let drawCalls = 0;
    let frameView = this.preBloomSceneView;
    if (buffers.blurred) {
      const mip = this.recordMipChain(encoder, this.preBloomSceneView, width, height);
      frameView = mip.view;
      drawCalls += mip.drawCalls;
    }
    this.writeVolumeUniforms(this.preBloomUniformBuffer, {
      frame,
      effects: null,
      environment,
      volume: null,
      width,
      height,
      preBloom: true,
      hasField: false,
      hasSky: false,
      hasDetail: false,
      lightCount: 0,
    });
    this.writeLocalUniforms(environment, true);
    const multisampled = renderer.samples > 1;
    const pipeline = this.volumePipeline({
      multisampled,
      reversedDepth: renderer.reversedDepth,
      hasVolumeFog: false,
      hasField: false,
      hasDetail: false,
      hasLights: false,
      hasSky: false,
      hasLocal: true,
      localKind: buffers.kind,
      hasMotion: buffers.gridShutter > 0,
      hasNoiseOctaves: buffers.noiseOctaves,
      hasGridDetail: buffers.gridDetail,
      isCloud: Boolean(buffers.gridVolume?.cloud),
      preBloom: true,
    });
    const sceneBindGroup = this.createSceneBindGroup({
      multisampled,
      frameView,
      bloomView: renderer.fallbackPostView,
      occlusionView: renderer.fallbackPostView,
      fieldView: this.fallbackFieldView,
      skyView: this.fallbackSkyView,
      uniformBuffer: this.preBloomUniformBuffer,
    });
    const localBindGroup = this.createLocalBindGroup(environment, true);
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-local-volumes-prebloom',
      colorAttachments: [{
        view: renderer.hdrResolveView,
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, sceneBindGroup);
    pass.setBindGroup(1, localBindGroup);
    pass.draw(3);
    pass.end();
    return drawCalls + 1;
  }

  recordPostVolumes(encoder, frame, effects, environment, volumeFrame, postState, width, height) {
    const renderer = this.renderer;
    const hasVolumeFog = volumeFrame.hasVolumeFog;
    const hasLocal = volumeFrame.hasLocalVolumes && !postState.preBloomVolumes;
    if (!hasVolumeFog && !hasLocal) return { drawCalls: 0, postBindGroup: null };

    let drawCalls = 0;
    const detail = hasVolumeFog ? resolveFogDetail(volumeFrame.volume) : null;
    const needsMipmaps = (hasVolumeFog && detail.glow > 0) || (hasLocal && this.localVolumeBuffers.blurred);
    let frameView = renderer.hdrResolveView;
    if (needsMipmaps) {
      const mip = this.recordMipChain(encoder, renderer.hdrResolveView, width, height);
      frameView = mip.view;
      drawCalls += mip.drawCalls;
    }

    let lightCount = 0;
    if (hasVolumeFog) {
      this.fogLightBuffers ??= createFogLightBuffers();
      packFogLights(renderer.lighting, this.fogLightBuffers);
      lightCount = this.fogLightBuffers.count;
    }
    const hasField = hasVolumeFog && Boolean(volumeFrame.volume.field);
    const hasDetail = hasVolumeFog && fogUsesDetail(volumeFrame.volume);
    const fieldView = hasField ? this.uploadFogField(volumeFrame.volume.field) : this.fallbackFieldView;
    const sky = hasVolumeFog ? this.uploadFogSkyVisibility(volumeFrame.volume, environment) : { view: this.fallbackSkyView, active: false };

    this.writeVolumeUniforms(this.volumeUniformBuffer, {
      frame,
      effects,
      environment,
      volume: volumeFrame.volume,
      width,
      height,
      preBloom: false,
      hasField,
      hasSky: sky.active,
      hasDetail,
      lightCount,
    });
    this.writeLocalUniforms(environment, hasLocal);

    const multisampled = renderer.samples > 1;
    const buffers = this.localVolumeBuffers;
    const pipeline = this.volumePipeline({
      multisampled,
      reversedDepth: renderer.reversedDepth,
      hasVolumeFog,
      hasField,
      hasDetail,
      hasLights: lightCount > 0,
      hasSky: sky.active,
      hasLocal,
      localKind: hasLocal ? buffers.kind : 'both',
      hasMotion: hasLocal && buffers.gridShutter > 0,
      hasNoiseOctaves: hasLocal && buffers.noiseOctaves,
      hasGridDetail: hasLocal && buffers.gridDetail,
      isCloud: hasLocal && Boolean(buffers.gridVolume?.cloud),
      preBloom: false,
    });
    const outputView = this.ensurePostOutputTarget(width, height);
    const sceneBindGroup = this.createSceneBindGroup({
      multisampled,
      frameView,
      bloomView: renderer.bloomChain?.resultView ?? renderer.fallbackPostView,
      occlusionView: renderer.ambientOcclusion?.view ?? renderer.fallbackPostView,
      fieldView,
      skyView: sky.view,
      uniformBuffer: this.volumeUniformBuffer,
    });
    const localBindGroup = this.createLocalBindGroup(environment, hasLocal);
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-volume-post-pass',
      colorAttachments: [{
        view: outputView,
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, sceneBindGroup);
    pass.setBindGroup(1, localBindGroup);
    pass.draw(3);
    pass.end();
    return { drawCalls: drawCalls + 1, postBindGroup: this.ensurePostOutputBindGroup() };
  }

  explosionPassOptions(frame, format) {
    const renderer = this.renderer;
    const floats = this.explosionUniformFloats;
    floats.fill(0);
    floats.set(renderer.inverseViewProjection, 0);
    floats[16] = frame.eye[0];
    floats[17] = frame.eye[1];
    floats[18] = frame.eye[2];
    floats[19] = frame.explosionProgress ?? 1;
    floats[20] = frame.time ?? 0;
    this.device.queue.writeBuffer(this.explosionUniformBuffer, 0, floats);

    const key = `${format}:${renderer.viewTransform}:${renderer.transparent ? 1 : 0}`;
    let pipeline = this.explosionPipelines.get(key);
    if (!pipeline) {
      const module = this.device.createShaderModule({
        label: `glaze-webgpu-post-explosion-${key}`,
        code: createWebGpuPostShader({
          viewTransform: renderer.viewTransform,
          transparent: renderer.transparent,
          explosionWgsl: EXPLOSION_POST_WGSL,
        }),
      });
      pipeline = this.device.createRenderPipeline({
        label: `glaze-webgpu-post-explosion-pipeline-${key}`,
        layout: this.device.createPipelineLayout({
          bindGroupLayouts: [renderer.layouts.postBindGroupLayout, this.explosionLayout],
        }),
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      this.explosionPipelines.set(key, pipeline);
    }
    return { explosionPipeline: pipeline, explosionBindGroup: this.explosionBindGroup };
  }

  releaseTargets() {
    this.preBloomSceneTexture?.destroy?.();
    this.preBloomSceneTexture = null;
    this.preBloomSceneView = null;
    this.preBloomWidth = 0;
    this.preBloomHeight = 0;
    this.postOutputTexture?.destroy?.();
    this.postOutputTexture = null;
    this.postOutputView = null;
    this.postOutputBindGroup = null;
    this.postOutputBindGroupKeys = null;
    this.mipChain?.texture?.destroy?.();
    this.mipChain = null;
    this.meshTarget?.texture?.destroy?.();
    this.meshTarget = null;
    this.targetWidth = 0;
    this.targetHeight = 0;
  }

  dispose() {
    this.releaseTargets();
    this.volumeUniformBuffer?.destroy?.();
    this.preBloomUniformBuffer?.destroy?.();
    this.localUniformBuffer?.destroy?.();
    this.explosionUniformBuffer?.destroy?.();
    this.meshUniformBuffer?.destroy?.();
    this.fallbackFieldTexture?.destroy?.();
    this.fallbackSkyTexture?.destroy?.();
    this.fallbackGridTexture?.destroy?.();
    this.fallbackVelocityTexture?.destroy?.();
    this.fallbackEmissionTexture?.destroy?.();
    this.fallbackMeshTexture?.destroy?.();
    this.blackbodyTexture?.destroy?.();
    this.fogFieldCache?.texture?.destroy?.();
    this.fogSkyCache?.texture?.destroy?.();
    this.localGridCache?.texture?.destroy?.();
    this.localVelocityCache?.texture?.destroy?.();
    for (const gpu of this.meshGeometries.values()) {
      gpu.positionBuffer?.destroy?.();
      gpu.indexBuffer?.destroy?.();
    }
    this.meshGeometries.clear();
  }
}
