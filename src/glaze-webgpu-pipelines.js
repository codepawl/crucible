import { CLIP_BINDING } from './glaze-webgpu-clip-planes.js';
import { litBlendState } from './glaze-webgpu-translucent.js';
import { createWebGpuDeformationBindGroupLayout } from './glaze-webgpu-deformation.js';
import { HEIGHT_MAP_SAMPLER_BINDING, HEIGHT_MAP_TEXTURE_BINDING } from './glaze-webgpu-height-map.js';
import { LIGHT_MAP_SAMPLER_BINDING, LIGHT_MAP_TEXTURE_BINDING, LIGHT_UV_VERTEX_LAYOUT } from './glaze-webgpu-light-map.js';
import { MATERIAL_MAP_COUNT, MATERIAL_MAP_PARAMETER_BINDING } from './glaze-webgpu-material-maps.js';
import { DETAIL_SAMPLER_BINDING, DETAIL_TEXTURE_BINDING } from './glaze-webgpu-detail-wgsl.js';
import { COLOR_VERTEX_LAYOUT } from './glaze-webgpu-vertex-colors.js';
import { layerPipelineKey } from './glaze-webgpu-layers.js';
import { TANGENT_VERTEX_LAYOUT } from './glaze-webgpu-tangents.js';
import { PROBE_BINDING } from './glaze-webgpu-probe-wgsl.js';
import { LOCAL_SHADOW_ATLAS_BINDING, LOCAL_SHADOW_UNIFORM_BINDING } from './glaze-webgpu-local-shadows.js';
import { alignBytes4, gpuBufferUsageFlags, gpuShaderStageFlags } from './glaze-webgpu-resources.js';
import { WEBGPU_WETNESS_SHADER } from './glaze-webgpu-wetness-wgsl.js';
import {
  createWebGpuEnvironmentBackgroundShader,
  createWebGpuOpaqueShader,
  createWebGpuPostShader,
  createWebGpuShadowShader,
  createWebGpuSkyShader,
  createWebGpuTintShadowShader,
} from './glaze-webgpu-shaders.js';

const POSITION_VERTEX_LAYOUT = {
  arrayStride: 12,
  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
};
const NORMAL_VERTEX_LAYOUT = {
  arrayStride: 12,
  attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }],
};
const UV_VERTEX_LAYOUT = {
  arrayStride: 8,
  attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }],
};

const SKY_VISIBILITY_VERTEX_LAYOUT = {
  arrayStride: 4,
  attributes: [{ shaderLocation: 6, offset: 0, format: 'float32' }],
};

const QUERY_RESOLVE_FLAG = 0x0200;
const COPY_SRC_FLAG = 0x0004;
const MAP_READ_FLAG = 0x0001;
const MAP_MODE_READ = 0x0001;

/** Creates shared WebGPU bind group layouts for Glaze passes. */
export function createWebGpuBindGroupLayouts(device, { hdr }) {
  const shaderStage = gpuShaderStageFlags();
  const frameBindGroupLayout = device.createBindGroupLayout({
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
      // Cascaded sun shadows (src/glaze-webgpu-cascades.js). A renderer without cascades binds a one-texel array here.
      { binding: 8, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
      { binding: 9, visibility: shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      // The reflection probe of the draw (src/glaze-webgpu-probes.js). A draw without a probe binds a block of zeros.
      { binding: PROBE_BINDING, visibility: shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      // Local light shadow atlas and tile transforms (src/glaze-webgpu-local-shadows.js).
      { binding: LOCAL_SHADOW_ATLAS_BINDING, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: LOCAL_SHADOW_UNIFORM_BINDING, visibility: shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
  const tintFrameBindGroupLayout = device.createBindGroupLayout({
    label: 'glaze-webgpu-tint-frame-layout',
    entries: [
      { binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 2, visibility: shaderStage.FRAGMENT, sampler: { type: 'comparison' } },
    ],
  });
  const shadowFrameBindGroupLayout = device.createBindGroupLayout({
    label: 'glaze-webgpu-shadow-frame-layout',
    entries: [{ binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const skyFrameBindGroupLayout = device.createBindGroupLayout({
    label: 'glaze-webgpu-sky-frame-layout',
    entries: [{ binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const envBackgroundBindGroupLayout = device.createBindGroupLayout({
    label: 'glaze-webgpu-env-bg-layout',
    entries: [
      { binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const instanceBindGroupLayout = device.createBindGroupLayout({
    label: 'glaze-webgpu-instance-layout',
    entries: [
      { binding: 0, visibility: shaderStage.VERTEX | shaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: shaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: CLIP_BINDING, visibility: shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
  // Glass samples the scene, two depths and an exit array. Binding the
  // unused height, detail and baked light maps here would need 17 textures.
  const baseMapEntries = [
    ...Array.from({ length: MATERIAL_MAP_COUNT }, (_, slot) => [
      { binding: slot * 2, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: slot * 2 + 1, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ]).flat(),
    { binding: MATERIAL_MAP_PARAMETER_BINDING, visibility: shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
  ];
  let glassMaterialLayout;
  const materialBindGroupLayout = device.createBindGroupLayout({
    label: 'glaze-webgpu-material-layout',
    entries: [
      ...baseMapEntries,
      // The height texture of a parallax relief (src/glaze-webgpu-height-map.js); a shader without a height map declares neither binding.
      { binding: HEIGHT_MAP_TEXTURE_BINDING, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: HEIGHT_MAP_SAMPLER_BINDING, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: DETAIL_TEXTURE_BINDING, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: DETAIL_SAMPLER_BINDING, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      // The light texture of a baked light map (src/glaze-webgpu-light-map.js), declared by a shader with a light map only.
      { binding: LIGHT_MAP_TEXTURE_BINDING, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: LIGHT_MAP_SAMPLER_BINDING, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const deformBindGroupLayout = createWebGpuDeformationBindGroupLayout(device);
  const postBindGroupLayout = hdr
    ? device.createBindGroupLayout({
        label: 'glaze-webgpu-post-layout',
        entries: [
          { binding: 0, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 2, visibility: shaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 3, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 4, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 5, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        ],
      })
    : null;
  return {
    frameBindGroupLayout,
    tintFrameBindGroupLayout,
    shadowFrameBindGroupLayout,
    skyFrameBindGroupLayout,
    envBackgroundBindGroupLayout,
    instanceBindGroupLayout,
    materialBindGroupLayout,
    get glassMaterialBindGroupLayout() {
      return glassMaterialLayout ??= device.createBindGroupLayout({ label: 'glaze-glass-maps', entries: baseMapEntries });
    },
    deformBindGroupLayout,
    postBindGroupLayout,
  };
}

function shadowPipelineEntries(device, layouts, { deformed, depthBias, depthBiasSlopeScale, clip = false, sway = false, impostor = false }) {
  const shadowLayoutGroups = [layouts.shadowFrameBindGroupLayout, layouts.instanceBindGroupLayout];
  const shadowBindGroups = deformed
    ? [...shadowLayoutGroups, layouts.materialBindGroupLayout, layouts.deformBindGroupLayout]
    : shadowLayoutGroups;
  const shadowMaskBindGroups = deformed
    ? [...shadowLayoutGroups, layouts.materialBindGroupLayout, layouts.deformBindGroupLayout]
    : [...shadowLayoutGroups, layouts.materialBindGroupLayout];
  const shadowModule = device.createShaderModule({
    label: deformed ? 'glaze-webgpu-deform-shadow' : 'glaze-webgpu-shadow',
    code: createWebGpuShadowShader({ alphaMask: false, deformed, clip, sway, impostor }),
  });
  const shadowMaskModule = device.createShaderModule({
    label: deformed ? 'glaze-webgpu-deform-shadow-mask' : 'glaze-webgpu-shadow-mask',
    code: createWebGpuShadowShader({ alphaMask: true, deformed, clip, sway, impostor }),
  });
  const depthStencil = {
    format: 'depth32float',
    depthWriteEnabled: true,
    depthCompare: 'less',
    depthBias,
    depthBiasSlopeScale,
  };
  const opaqueBuffers = sway || impostor ? [POSITION_VERTEX_LAYOUT, UV_VERTEX_LAYOUT] : [POSITION_VERTEX_LAYOUT];
  const shadowPipeline = device.createRenderPipeline({
    label: deformed ? 'glaze-webgpu-deform-shadow-pipeline' : 'glaze-webgpu-shadow-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: shadowBindGroups }),
    vertex: { module: shadowModule, entryPoint: 'vertexMain', buffers: opaqueBuffers },
    ...(clip ? { fragment: { module: shadowModule, entryPoint: 'fragmentClipMain', targets: [] } } : {}),
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil,
  });
  const shadowMaskPipeline = device.createRenderPipeline({
    label: deformed ? 'glaze-webgpu-deform-shadow-mask-pipeline' : 'glaze-webgpu-shadow-mask-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: shadowMaskBindGroups }),
    vertex: { module: shadowMaskModule, entryPoint: 'vertexMain', buffers: [POSITION_VERTEX_LAYOUT, UV_VERTEX_LAYOUT] },
    fragment: { module: shadowMaskModule, entryPoint: 'fragmentMaskMain', targets: [] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil,
  });
  return { shadowPipeline, shadowMaskPipeline };
}

/** Creates non-lit base WebGPU pipelines for opaque shadows, sky, environment background, and HDR post. */
export function createWebGpuBasePipelines(
  device,
  layouts,
  { colorFormat, swapFormat, depthFormat, samples, hdr, transparent, viewTransform, depthBias, depthBiasSlopeScale, clip = false, reversedDepth = false },
) {
  const { shadowPipeline, shadowMaskPipeline } = shadowPipelineEntries(device, layouts, {
    deformed: false,
    depthBias,
    depthBiasSlopeScale,
    clip,
  });
  const skyModule = device.createShaderModule({ label: 'glaze-webgpu-sky', code: createWebGpuSkyShader({ reversedDepth }) });
  const envBgModule = device.createShaderModule({
    label: 'glaze-webgpu-env-bg',
    code: createWebGpuEnvironmentBackgroundShader({ viewTransform, reversedDepth }),
  });
  const backgroundDepthCompare = reversedDepth ? 'greater-equal' : 'less-equal';
  const skyPipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-sky-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.skyFrameBindGroupLayout] }),
    vertex: { module: skyModule, entryPoint: 'vertexMain' },
    fragment: { module: skyModule, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: backgroundDepthCompare },
    multisample: { count: samples },
  });
  const envBackgroundPipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-env-bg-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.envBackgroundBindGroupLayout] }),
    vertex: { module: envBgModule, entryPoint: 'vertexMain' },
    fragment: { module: envBgModule, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: backgroundDepthCompare },
    multisample: { count: samples },
  });
  let postPipeline = null;
  if (hdr) {
    const postModule = device.createShaderModule({
      label: 'glaze-webgpu-post',
      code: createWebGpuPostShader({ viewTransform, transparent }),
    });
    postPipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-post-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.postBindGroupLayout] }),
      vertex: { module: postModule, entryPoint: 'vertexMain' },
      fragment: { module: postModule, entryPoint: 'fragmentMain', targets: [{ format: swapFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
  }
  return {
    shadowPipeline,
    shadowMaskPipeline,
    skyPipeline,
    envBackgroundPipeline,
    postPipeline,
    opaqueLayout: device.createPipelineLayout({
      bindGroupLayouts: [layouts.frameBindGroupLayout, layouts.instanceBindGroupLayout, layouts.materialBindGroupLayout],
    }),
    deformedOpaqueLayout: null,
    opaqueModules: new Map(),
    litPipelines: new Map(),
    benchmarkModules: new Map(),
    benchmarkPipelines: new Map(),
    deformedShadowPipelines: null,
    canopyShadowPipelines: new Map(),
  };
}

/** Looks up or lazily compiles the shadow pipeline for a batch, adding wind sway or impostor framing when canopy > 0. */
export function getOrCreateWebGpuShadowPipeline(
  device,
  pipelines,
  layouts,
  { maskMode, deformed, canopy = 0, deformedShadows, depthBias, depthBiasSlopeScale, clip = false },
) {
  if (!canopy) {
    return deformed
      ? (maskMode === 'mask' ? deformedShadows.shadowMaskPipeline : deformedShadows.shadowPipeline)
      : (maskMode === 'mask' ? pipelines.shadowMaskPipeline : pipelines.shadowPipeline);
  }
  const sway = canopy === 1 || canopy === 2;
  const impostor = canopy >= 3;
  const key = `${deformed ? 1 : 0}:${sway ? 1 : 0}:${impostor ? 1 : 0}`;
  let entry = pipelines.canopyShadowPipelines.get(key);
  if (!entry) {
    entry = shadowPipelineEntries(device, layouts, { deformed, depthBias, depthBiasSlopeScale, clip, sway, impostor });
    pipelines.canopyShadowPipelines.set(key, entry);
  }
  return maskMode === 'mask' ? entry.shadowMaskPipeline : entry.shadowPipeline;
}

/** Creates the WebGPU translucent tint-shadow pipeline for static or deformed casters. */
export function createWebGpuTintShadowPipeline(device, layouts, { deformed = false, clip = false } = {}) {
  const bindGroupLayouts = [layouts.tintFrameBindGroupLayout, layouts.instanceBindGroupLayout, layouts.materialBindGroupLayout];
  if (deformed) bindGroupLayouts.push(layouts.deformBindGroupLayout);
  const tintModule = device.createShaderModule({
    label: deformed ? 'glaze-webgpu-deform-tint-shadow' : 'glaze-webgpu-tint-shadow',
    code: createWebGpuTintShadowShader({ deformed, clip }),
  });
  return device.createRenderPipeline({
    label: deformed ? 'glaze-webgpu-deform-tint-shadow-pipeline' : 'glaze-webgpu-tint-shadow-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts }),
    vertex: { module: tintModule, entryPoint: 'vertexMain', buffers: [POSITION_VERTEX_LAYOUT, UV_VERTEX_LAYOUT] },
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

/** Lazily compiles deformed shadow and tint-shadow pipelines on demand. */
export function ensureWebGpuDeformedShadowPipelines(
  device,
  pipelines,
  layouts,
  { depthBias, depthBiasSlopeScale, needsTint, clip = false },
) {
  if (!pipelines.deformedShadowPipelines) {
    pipelines.deformedShadowPipelines = {
      ...shadowPipelineEntries(device, layouts, { deformed: true, depthBias, depthBiasSlopeScale, clip }),
      tintShadowPipeline: null,
    };
  }
  if (needsTint && !pipelines.deformedShadowPipelines.tintShadowPipeline) {
    pipelines.deformedShadowPipelines.tintShadowPipeline = createWebGpuTintShadowPipeline(device, layouts, { deformed: true, clip });
  }
  return pipelines.deformedShadowPipelines;
}

// The layer pass must bind the same vertex streams as the lit pass.
export function litVertexLayouts({ hasBaseMap, lightMap, tangents, vertexColors, groundVisibility, wear = false, waterVariant, canopy = 0 }) {
  const hasUv = hasBaseMap || canopy > 0;
  const buffers = hasUv
    ? [POSITION_VERTEX_LAYOUT, NORMAL_VERTEX_LAYOUT, UV_VERTEX_LAYOUT, ...(hasBaseMap && lightMap ? [LIGHT_UV_VERTEX_LAYOUT] : [])]
    : [POSITION_VERTEX_LAYOUT, NORMAL_VERTEX_LAYOUT];
  if (waterVariant === 2) buffers.push(SKY_VISIBILITY_VERTEX_LAYOUT);
  if (tangents) buffers.push(TANGENT_VERTEX_LAYOUT);
  if (vertexColors) buffers.push(COLOR_VERTEX_LAYOUT);
  if (groundVisibility || wear) buffers.push({ arrayStride: 4, attributes: [{ shaderLocation: 9, offset: 0, format: 'float32' }] });
  return buffers;
}

/** The key of a lit pipeline variant; the batches of the backend build theirs with it so the lookup and the creation agree. */
export function litPipelineKey({ frontFace, cullMode, blendMode, deformed = false, hasBaseMap = true, height = false, detail = false, lightMap = false, tangents = false, vertexColors = false, groundVisibility = false, wear = false, surfaceCover = false, layers = null, splat = false, irradianceGrid = false, compositeMode = 0, waterVariant = 0, waterRefract = false, groundDetail = false, wetness = false, puddles = false, puddleMask = false, waterReflect = false, mirrorClip = false, retro = 0, hair = false, canopy = 0, toonDefault = 0, snippetKey = '', sampleTag = '' }) {
  return `${frontFace}:${cullMode}:${blendMode}:${deformed ? 1 : 0}:${hasBaseMap ? 1 : 0}:${height ? 1 : 0}:${detail ? 1 : 0}:${lightMap ? 1 : 0}:${tangents ? 1 : 0}:${compositeMode}${vertexColors ? ':rgb' : ''}${groundVisibility ? ':sky' : ''}${wear ? ':wear' : ''}${surfaceCover ? ':cov' : ''}${layerPipelineKey(layers)}${splat ? ':splat' : ''}${irradianceGrid ? ':irr' : ''}${waterVariant > 0 ? `:w${waterVariant}` : ''}${waterRefract ? ':wrefr' : ''}${wetness ? ':wet' : ''}${puddles ? (puddleMask ? ':pmask' : ':pud') : ''}${waterReflect ? ':wref' : ''}${mirrorClip ? ':mclip' : ''}${groundDetail ? ':ground' : ''}${retro > 0 ? `:r${retro}` : ''}${hair ? ':hair' : ''}${canopy > 0 ? `:c${canopy}` : ''}${toonDefault > 0 ? `:toon${toonDefault}` : ''}${snippetKey ? `:sn[${snippetKey}]` : ''}${sampleTag}`;
}

/**
 * Looks up or compiles a cached lit PBR pipeline variant for the requested raster and deformation state. The view
 * transform and `cascades` are fixed for one renderer, and `pipelines` belongs to one renderer, so neither is in the key.
 * `wetness` is true while the frame is wet (lighting.wetness above 0): a wet frame draws with a `:wet` variant of the pipeline.
 */
export function getOrCreateWebGpuLitPipeline(
  device,
  pipelines,
  layouts,
  { frontFace, cullMode, blendMode, lightShading = false, deformed = false, hasBaseMap = true, height = null, detail = false, lightMap = false, tangents = false, vertexColors = false, groundVisibility = false, wear = false, surfaceCover = false, layers = null, splat = false, splatModule = null, irradianceGrid = false, litMaterialLayout = null, groundDetail = false, wetness = false, puddles = false, puddleMask = false, wetnessShader = null, waterReflect = false, mirrorClip = false, waterMirror = null, retro = 0, hair = false, canopy = 0, toonDefault = 0, snippet = null, colorFormat, depthFormat, samples, viewTransform, cascades = null, clip = false, compositeMode = 0, waterVariant = 0, waterRefract = false, waterModule = null, reversedDepth = false, frameLayout = null, frameLayoutKey = 'base', sampleTag = '' },
) {
  const snippetKey = snippet?.key ?? '';
  const pipelineKey = litPipelineKey({ frontFace, cullMode, blendMode, deformed, hasBaseMap, height: Boolean(height), detail, lightMap, tangents, vertexColors, groundVisibility, wear, surfaceCover, layers, splat, irradianceGrid, compositeMode, waterVariant, waterRefract, groundDetail, wetness, puddles, puddleMask, waterReflect, mirrorClip, retro, hair, canopy, toonDefault, snippetKey, sampleTag });
  const cached = pipelines.litPipelines.get(pipelineKey);
  if (cached) return cached;

  // A cutout draws the fully opaque texels of a blend batch with depth written (src/glaze-webgpu-blend-pass.js).
  const cutout = blendMode === 'cutout';
  const moduleKey = `${deformed ? 1 : 0}:${hasBaseMap ? 1 : 0}:${height ? 1 : 0}:${detail ? 1 : 0}:${lightMap ? 1 : 0}:${tangents ? 1 : 0}:${compositeMode}${vertexColors ? ':rgb' : ''}${groundVisibility ? ':sky' : ''}${wear ? ':wear' : ''}${surfaceCover ? ':cov' : ''}${layerPipelineKey(layers)}${splat ? ':splat' : ''}${irradianceGrid ? ':irr' : ''}${waterVariant > 0 ? `:w${waterVariant}` : ''}${waterRefract ? ':wrefr' : ''}${wetness ? ':wet' : ''}${puddles ? (puddleMask ? ':pmask' : ':pud') : ''}${waterReflect ? ':wref' : ''}${mirrorClip ? ':mclip' : ''}${groundDetail ? ':ground' : ''}${cutout ? ':cutout' : ''}${retro > 0 ? `:r${retro}` : ''}${hair ? ':hair' : ''}${canopy > 0 ? `:c${canopy}` : ''}${toonDefault > 0 ? `:toon${toonDefault}` : ''}${snippetKey ? `:sn[${snippetKey}]` : ''}`;
  let shaderModule = pipelines.opaqueModules.get(moduleKey);
  if (!shaderModule) {
    const activeWetness = wetnessShader ?? (wetness ? WEBGPU_WETNESS_SHADER : null);
    shaderModule = device.createShaderModule({
      label: `glaze-webgpu-lit-module-${moduleKey}`,
      code: createWebGpuOpaqueShader({
        viewTransform,
        lightShading,
        deformed,
        hasBaseMap,
        detail,
        lightMap,
        tangents,
        vertexColors,
        groundVisibility,
        wear,
        surfaceCover,
        layers,
        splat: splat ? splatModule.splatShaderParts(vertexColors) : null,
        irradianceGrid,
        cascades,
        height,
        clip,
        compositeMode,
        groundDetail,
        wetness: activeWetness,
        waterMirror,
        cutout,
        retro,
        hair,
        canopy,
        toonDefault,
        snippet,
        reversedDepth,
        water: waterVariant > 0 ? waterModule.waterShaderParts({ surface: waterVariant === 2, cascaded: Boolean(cascades), refractive: waterRefract, compositeMode }) : null,
      }),
    });
    pipelines.opaqueModules.set(moduleKey, shaderModule);
  }
  const activeFrameLayout = frameLayout ?? layouts.frameBindGroupLayout;
  const activeInstanceLayout = waterRefract
    ? layouts.waterSceneInstanceBindGroupLayout
    : waterVariant > 0
      ? layouts.waterInstanceBindGroupLayout
      : layouts.instanceBindGroupLayout;
  const activeMaterialLayout = litMaterialLayout ?? layouts.materialBindGroupLayout;
  let layout;
  if (activeFrameLayout === layouts.frameBindGroupLayout && !waterRefract && !litMaterialLayout) {
    if (deformed && !pipelines.deformedOpaqueLayout) {
      pipelines.deformedOpaqueLayout = device.createPipelineLayout({
        bindGroupLayouts: [
          layouts.frameBindGroupLayout,
          layouts.instanceBindGroupLayout,
          layouts.materialBindGroupLayout,
          layouts.deformBindGroupLayout,
        ],
      });
    }
    const waterLayoutKey = deformed ? 'deformedWaterLayout' : 'waterLayout';
    if (waterVariant > 0 && !pipelines[waterLayoutKey]) {
      pipelines[waterLayoutKey] = device.createPipelineLayout({
        bindGroupLayouts: [
          layouts.frameBindGroupLayout,
          layouts.waterInstanceBindGroupLayout,
          layouts.materialBindGroupLayout,
          ...(deformed ? [layouts.deformBindGroupLayout] : []),
        ],
      });
    }
    layout = waterVariant > 0
      ? pipelines[waterLayoutKey]
      : (deformed ? pipelines.deformedOpaqueLayout : pipelines.opaqueLayout);
  } else {
    const customLayouts = pipelines.customMaterialLayouts ??= new WeakMap();
    let perMaterial = customLayouts.get(activeMaterialLayout);
    if (!perMaterial) {
      perMaterial = new Map();
      customLayouts.set(activeMaterialLayout, perMaterial);
    }
    const layoutKey = `${frameLayoutKey}:${waterRefract ? 'ws' : waterVariant > 0 ? 'w' : 'i'}:${deformed ? 1 : 0}`;
    layout = perMaterial.get(layoutKey);
    if (!layout) {
      layout = device.createPipelineLayout({
        bindGroupLayouts: [
          activeFrameLayout,
          activeInstanceLayout,
          activeMaterialLayout,
          ...(deformed ? [layouts.deformBindGroupLayout] : []),
        ],
      });
      perMaterial.set(layoutKey, layout);
    }
  }
  const { blend, depthWriteEnabled, depthCompare } = litBlendState(blendMode, reversedDepth);
  const target = blend ? { format: colorFormat, blend } : { format: colorFormat };
  const buffers = litVertexLayouts({ hasBaseMap: hasBaseMap || Boolean(snippet?.hasMaterialHook), lightMap, tangents, vertexColors, groundVisibility, wear, waterVariant, canopy });
  const pipeline = device.createRenderPipeline({
    label: `glaze-webgpu-lit-${pipelineKey}`,
    layout,
    vertex: { module: shaderModule, entryPoint: 'vertexMain', buffers },
    fragment: { module: shaderModule, entryPoint: 'fragmentMain', targets: [target] },
    primitive: { topology: 'triangle-list', cullMode, frontFace },
    depthStencil: { format: depthFormat, depthWriteEnabled, depthCompare },
    multisample: { count: samples },
  });
  pipelines.litPipelines.set(pipelineKey, pipeline);
  return pipeline;
}

/** Hardware `timestamp-query` GPU frame timer that records whole-frame GPU durations across render passes. */
export function createWebGpuGpuTimer(device, maxFrames = 512) {
  if (!device.features?.has?.('timestamp-query') || typeof device.createQuerySet !== 'function') {
    return null;
  }
  const queryCount = maxFrames * 2;
  const byteLength = alignBytes4(queryCount * 8);
  const usageFlags = gpuBufferUsageFlags();
  const querySet = device.createQuerySet({ label: 'glaze-webgpu-timestamp-queries', type: 'timestamp', count: queryCount });
  const resolveBuffer = device.createBuffer({
    label: 'glaze-webgpu-timestamp-resolve',
    size: byteLength,
    usage: QUERY_RESOLVE_FLAG | COPY_SRC_FLAG,
  });
  const readbackBuffer = device.createBuffer({
    label: 'glaze-webgpu-timestamp-readback',
    size: byteLength,
    usage: MAP_READ_FLAG | (usageFlags.COPY_DST ?? 0x0008),
  });
  let recordedFrames = 0;
  let activeSlot = -1;

  return {
    reset() {
      recordedFrames = 0;
      activeSlot = -1;
    },
    beginFrame() {
      if (recordedFrames >= maxFrames) {
        activeSlot = -1;
        return null;
      }
      activeSlot = recordedFrames;
      recordedFrames += 1;
      return activeSlot;
    },
    timestampWrites(isFirstPass, isLastPass) {
      if (activeSlot < 0 || (!isFirstPass && !isLastPass)) return undefined;
      const writes = { querySet };
      if (isFirstPass) writes.beginningOfPassWriteIndex = activeSlot * 2;
      if (isLastPass) writes.endOfPassWriteIndex = activeSlot * 2 + 1;
      return writes;
    },
    async readTimesMs() {
      if (recordedFrames === 0) return [];
      const readBytes = recordedFrames * 16;
      const encoder = device.createCommandEncoder({ label: 'glaze-webgpu-timestamp-resolve-encoder' });
      encoder.resolveQuerySet(querySet, 0, recordedFrames * 2, resolveBuffer, 0);
      encoder.copyBufferToBuffer(resolveBuffer, 0, readbackBuffer, 0, readBytes);
      device.queue.submit([encoder.finish()]);
      const readMode = globalThis.GPUMapMode?.READ ?? MAP_MODE_READ;
      await readbackBuffer.mapAsync(readMode, 0, readBytes);
      const timestamps = new BigUint64Array(readbackBuffer.getMappedRange(0, readBytes));
      const durations = [];
      for (let frameIndex = 0; frameIndex < recordedFrames; frameIndex++) {
        const start = timestamps[frameIndex * 2];
        const end = timestamps[frameIndex * 2 + 1];
        if (end >= start) durations.push(Number(end - start) / 1e6);
      }
      readbackBuffer.unmap();
      recordedFrames = 0;
      activeSlot = -1;
      return durations;
    },
    dispose() {
      querySet.destroy?.();
      resolveBuffer.destroy?.();
      readbackBuffer.destroy?.();
    },
  };
}
