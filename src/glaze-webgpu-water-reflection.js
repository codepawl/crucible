// Planar water reflection mirror on WebGPU (#4364, #4363): ports src/water-reflection.js and src/water-mirror-glsl.js.
// Draws the scene from the mirrored camera into a non-MSAA mipmapped target and samples it on flagged surfaces
// (`material.waterReflection === true`, including lake/floor surfaces and wet-ground puddles).
import { mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';
import { clearColourFor } from './clear-colour.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { WEBGPU_INSTANCE_FLOATS, gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import {
  FULLSCREEN_TRIANGLE_WGSL,
  createWebGpuEnvironmentBackgroundShader,
  createWebGpuSkyShader,
} from './glaze-webgpu-shaders.js';
import { litVertexStreams } from './glaze-webgpu-tangents.js';
import { updateWaterRanks, writeReversedViewProjection } from './glaze-webgpu-flush.js';
import {
  WATER_MIRROR_SAMPLER_BINDING,
  WATER_MIRROR_TEXTURE_BINDING,
  WATER_MIRROR_UNIFORM_BINDING,
  WATER_MIRROR_UNIFORM_BYTES,
  createWaterMirrorFrameLayout,
  hasActivePuddles,
} from './glaze-webgpu-puddles.js';
import { updateLightingState } from './lighting.js';
import { extractFrustumPlanes, selectInstances } from './render-culling.js';
import { resolveShadowLight, shadowBiasPerSlope, sunShadowMapSize, writeShadowLightMatrix } from './shadow-light.js';
import {
  WATER_BLUR_LIMIT_ROUGHNESS,
  WATER_FADE_START_ROUGHNESS,
  WATER_MAXIMUM_BLUR_LEVEL,
  WATER_MAXIMUM_ROUGHNESS,
} from './water-mirror-glsl.js';

export {
  WATER_MIRROR_SAMPLER_BINDING,
  WATER_MIRROR_TEXTURE_BINDING,
  WATER_MIRROR_UNIFORM_BINDING,
  WATER_MIRROR_UNIFORM_BYTES,
  createWaterMirrorFrameLayout,
};
export const WATER_MIRROR_UNIFORM_FLOATS = WATER_MIRROR_UNIFORM_BYTES / 4;

const CLIP_MARGIN = 0.05;
const RIPPLE_SLOPE = '0.012';
const RIPPLE_REACH = '0.004';
const BLUR_TAPS = 8;
const BLUR_ACROSS = '0.0015';
const BLUR_DOWN = '0.0045';
const FRESNEL_BASE = '0.02';
const SNAPSHOT_DEPTH = 4;
const LARGE_ARRAY_LENGTH = 65536;

const MIRROR_MIP_WGSL = `${FULLSCREEN_TRIANGLE_WGSL}
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  return textureSampleLevel(sourceTexture, sourceSampler, input.textureCoordinate, 0.0);
}`;

const WATER_MIRROR_UNIFORM_WGSL = `struct WaterMirrorUniforms {
  matrix: mat4x4<f32>,
  clipAndEnabled: vec4<f32>,
};
@group(0) @binding(${WATER_MIRROR_UNIFORM_BINDING}) var<uniform> waterMirror: WaterMirrorUniforms;
`;

const WATER_MIRROR_BINDINGS_WGSL = `@group(0) @binding(${WATER_MIRROR_TEXTURE_BINDING}) var waterReflectionTexture: texture_2d<f32>;
@group(0) @binding(${WATER_MIRROR_SAMPLER_BINDING}) var waterReflectionSampler: sampler;
${WATER_MIRROR_UNIFORM_WGSL}`;

const WATER_MIRROR_FUNCTIONS_WGSL = `fn waterMirrorWeight(roughness: f32) -> f32 {
  return 1.0 - clamp((roughness - ${WATER_FADE_START_ROUGHNESS.toFixed(2)}) / ${(WATER_BLUR_LIMIT_ROUGHNESS - WATER_FADE_START_ROUGHNESS).toFixed(2)}, 0.0, 1.0);
}

fn waterMirrorColor(position: vec3<f32>, roughness: f32, eye: vec3<f32>, seconds: f32, exposure: f32, hdrEnabled: f32, sharpness: f32) -> vec3<f32> {
  let eyeDistance = length(position - eye);
  let slope = vec2<f32>(
    sin(position.x * 0.31 + position.z * 0.17 + seconds * 0.4) + 0.6 * sin(position.x * 0.83 - position.z * 0.5 - seconds * 0.7),
    sin(position.z * 0.27 - position.x * 0.11 + seconds * 0.5) + 0.6 * sin(position.z * 0.91 + position.x * 0.43 - seconds * 0.6),
  ) * ${RIPPLE_SLOPE};
  var shaken = position + vec3<f32>(slope.x, 0.0, slope.y) * (1.0 + eyeDistance * ${RIPPLE_REACH});
  if (sharpness > 0.5) {
    shaken = position;
  }
  let mirrorClip = waterMirror.matrix * vec4<f32>(shaken, 1.0);
  let safeW = select(mirrorClip.w, 1e-6, abs(mirrorClip.w) < 1e-6);
  let mirrorCentre = vec2<f32>(mirrorClip.x / safeW * 0.5 + 0.5, 0.5 - mirrorClip.y / safeW * 0.5);
  let mirrorLevel = ${WATER_MAXIMUM_BLUR_LEVEL.toFixed(1)} * clamp((roughness - ${WATER_MAXIMUM_ROUGHNESS.toFixed(2)}) / ${(WATER_BLUR_LIMIT_ROUGHNESS - WATER_MAXIMUM_ROUGHNESS).toFixed(2)}, 0.0, 1.0);
  var mirrored = vec3<f32>(0.0);
  if (sharpness > 0.5) {
    let pixel = vec2<f32>(1.0) / max(vec2<f32>(textureDimensions(waterReflectionTexture, 0)), vec2<f32>(1.0));
    mirrored += textureSampleLevel(waterReflectionTexture, waterReflectionSampler, mirrorCentre + pixel * vec2<f32>(-0.35, -0.15), mirrorLevel).rgb;
    mirrored += textureSampleLevel(waterReflectionTexture, waterReflectionSampler, mirrorCentre + pixel * vec2<f32>(0.15, -0.35), mirrorLevel).rgb;
    mirrored += textureSampleLevel(waterReflectionTexture, waterReflectionSampler, mirrorCentre + pixel * vec2<f32>(0.35, 0.15), mirrorLevel).rgb;
    mirrored += textureSampleLevel(waterReflectionTexture, waterReflectionSampler, mirrorCentre + pixel * vec2<f32>(-0.15, 0.35), mirrorLevel).rgb;
    mirrored *= 0.25;
    return select(pow(max(mirrored, vec3<f32>(0.0)), vec3<f32>(2.2)), mirrored, hdrEnabled > 0.5) / max(exposure, 1e-4);
  }
  for (var tap = 0; tap < ${BLUR_TAPS}; tap += 1) {
    let angle = f32(tap) * 2.39996;
    let offset = vec2<f32>(cos(angle), sin(angle)) * sqrt((f32(tap) + 0.5) / ${BLUR_TAPS}.0);
    mirrored += textureSampleLevel(waterReflectionTexture, waterReflectionSampler, mirrorCentre + offset * vec2<f32>(${BLUR_ACROSS}, ${BLUR_DOWN}), mirrorLevel).rgb;
  }
  mirrored /= ${BLUR_TAPS}.0;
  return select(pow(max(mirrored, vec3<f32>(0.0)), vec3<f32>(2.2)), mirrored, hdrEnabled > 0.5) / max(exposure, 1e-4);
}
`;

const WATER_MIRROR_STATE_WGSL = `  var waterMirrorSharpness = 0.0;
  var waterBedFresnelShare = 0.0;
  var waterEdgeCover = 0.0;
`;

function afterEmissionWgsl(lightShading) {
  const gainExpr = lightShading ? 'vec3<f32>(1.0)' : 'multipleScatterGain(mirrorBrdf, baseReflectance, grazingReflectance)';
  return `  if (!(tag > 2.5 && tag < 3.5) && waterMirror.clipAndEnabled.z > 0.5) {
    let mirrorWeight = waterMirrorWeight(roughness);
    let mirrored = waterMirrorColor(input.worldPosition, roughness, eye, frame.skyTopAndTime.w, exposure, hdrEnabled, waterMirrorSharpness);
    let fresnelWeight = (${FRESNEL_BASE} + (1.0 - ${FRESNEL_BASE}) * pow(1.0 - max(viewDirection.y, 0.0), 5.0)) * mirrorWeight;
    var skyLight = vec3<f32>(0.0);
    if (environmentEnabled) {
      let mirrorBrdf = environmentBrdfLookup(normalView, roughness);
      skyLight = environmentLighting(
        normal,
        baseReflectance,
        reflected,
        vec3<f32>(0.0),
        metallic,
        roughness,
        grazingReflectance,
        occlusion,
        ambientIntensity,
        mirrorBrdf,
        ${gainExpr},
      ).radiance;
    }
    radiance = select(
      mix(radiance, mirrored, fresnelWeight),
      max(radiance - skyLight * max(mirrorWeight, waterEdgeCover), vec3<f32>(0.0)) * (1.0 - fresnelWeight * waterBedFresnelShare) + mirrored * fresnelWeight,
      environmentEnabled,
    );
  }
`;
}

const WATER_MIRROR_HOOK_WGSL = `  if ((tag > 2.5 && tag < 3.5) && waterMirror.clipAndEnabled.z > 0.5) {
    let calmRoughness = clamp(roughness - 0.12, 0.02, 1.0);
    let mirrorWeight = waterMirrorWeight(calmRoughness) * (1.0 - smoothstep(0.28, 0.52, roughness));
    let mirrored = waterMirrorColor(input.worldPosition, calmRoughness, eye, frame.skyTopAndTime.w, exposure, hdrEnabled, 0.0);
    let cosine = max(dot(normal, viewDirection), 0.0);
    let fresnelWeight = (0.04 + 0.96 * pow(1.0 - cosine, 4.0)) * mirrorWeight;
    radiance = mix(radiance, mirrored, clamp(fresnelWeight * 0.9, 0.0, 0.9));
  }
`;

const WATER_MIRROR_CLIP_WGSL = `  if (waterMirror.clipAndEnabled.y > 0.5 && input.worldPosition.y < waterMirror.clipAndEnabled.x + ${CLIP_MARGIN.toFixed(2)}) {
    discard;
  }
`;

/** WGSL blocks spliced into createWebGpuOpaqueShader for mirror sampling and mirror-pass plane clipping. */
export function waterMirrorShaderParts({ waterReflect = false, mirrorClip = false, lightShading = false } = {}) {
  if (!waterReflect && !mirrorClip) return null;
  return {
    bindings: waterReflect ? WATER_MIRROR_BINDINGS_WGSL : WATER_MIRROR_UNIFORM_WGSL,
    functions: waterReflect ? WATER_MIRROR_FUNCTIONS_WGSL : '',
    clipDiscard: mirrorClip ? WATER_MIRROR_CLIP_WGSL : '',
    stateVars: waterReflect ? WATER_MIRROR_STATE_WGSL : '',
    afterEmission: waterReflect ? afterEmissionWgsl(lightShading) : '',
    waterHook: waterReflect ? WATER_MIRROR_HOOK_WGSL : '',
  };
}

function isTypedArray(value) {
  return ArrayBuffer.isView(value) && !(value instanceof DataView);
}

function sameTypedArray(first, second) {
  if (first.constructor !== second.constructor || first.length !== second.length || first.length > LARGE_ARRAY_LENGTH) return false;
  for (let index = 0; index < first.length; index++) {
    if (first[index] !== second[index]) return false;
  }
  return true;
}

function snapshotOf(value, depth = 0) {
  if (depth >= SNAPSHOT_DEPTH || value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value)) return isTypedArray(value) && value.length > LARGE_ARRAY_LENGTH ? value : value.slice();
  if (Array.isArray(value)) return value.map(item => snapshotOf(item, depth + 1));
  if (Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshotOf(item, depth + 1)]));
  }
  return value;
}

function sameValue(first, second, depth = 0) {
  if (first === second) return true;
  if (depth >= SNAPSHOT_DEPTH || first === null || second === null || typeof first !== 'object' || typeof second !== 'object') return false;
  if (isTypedArray(first) && isTypedArray(second)) return sameTypedArray(first, second);
  const firstKeys = Object.keys(first);
  if (Object.getPrototypeOf(first) !== Object.getPrototypeOf(second) || firstKeys.length !== Object.keys(second).length) return false;
  return firstKeys.every(key => sameValue(first[key], second[key], depth + 1));
}

function canReuseMirrorImage(state, frame) {
  if (!state.ready || !state.drawnFrame) return false;
  if (state.partsRevision === state.drawnRevision && sameValue(state.drawnFrame, frame)) return true;
  return state.framesSinceDraw < state.updateEvery - 1;
}

function mirroredFrameOf(frame, height, target) {
  const [eyeX, eyeY, eyeZ] = frame.eye;
  const [targetX, targetY, targetZ] = frame.target ?? [0, 1.2, 0];
  const [upX, upY, upZ] = frame.up ?? [0, 1, 0];
  return {
    ...frame,
    eye: [eyeX, 2 * height - eyeY, eyeZ],
    target: [targetX, 2 * height - targetY, targetZ],
    up: [upX, -upY, upZ],
    reflectionTarget: target,
  };
}

const hiddenMirrorBatches = new WeakSet();
function hideMirrorOnlyLevels(batch) {
  if (hiddenMirrorBatches.has(batch)) return;
  hiddenMirrorBatches.add(batch);
  const geometries = batch.levelGeometries ?? batch.levels?.map(level => level.geometry);
  if (geometries?.some(geometry => geometry?.mirrorOnly)) {
    batch.mirrorErrors = batch.levelErrors;
    batch.levelErrors = batch.levelErrors.map((error, level) => (geometries[level]?.mirrorOnly ? Infinity : error));
  }
}

/** Owns the mipmapped planar reflection target, mipmap generator, 1x sky/bg pipelines and uniform buffer for one WebGPUGlazeRenderer. */
export class WebGpuWaterMirror {
  constructor(renderer) {
    this.renderer = renderer;
    this.device = renderer.device;
    const bufferUsage = gpuBufferUsageFlags();
    this.uniformBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-water-mirror-uniforms',
      size: WATER_MIRROR_UNIFORM_BYTES,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    this.uniformFloats = new Float32Array(WATER_MIRROR_UNIFORM_FLOATS);
    this.sampler = this.device.createSampler({
      label: 'glaze-webgpu-water-mirror-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.format = renderer.hdr ? 'rgba16float' : 'rgba8unorm';
    this.mipLayout = this.device.createBindGroupLayout({
      label: 'glaze-webgpu-water-mirror-mip-layout',
      entries: [
        { binding: 0, visibility: gpuShaderStageFlags().FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: gpuShaderStageFlags().FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const mipModule = this.device.createShaderModule({ label: 'glaze-webgpu-water-mirror-mip', code: MIRROR_MIP_WGSL });
    this.mipPipeline = this.device.createRenderPipeline({
      label: 'glaze-webgpu-water-mirror-mip-pipeline',
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.mipLayout] }),
      vertex: { module: mipModule, entryPoint: 'vertexMain' },
      fragment: { module: mipModule, entryPoint: 'fragmentMain', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.skyPipeline = this.createBackgroundPipeline(
      'glaze-webgpu-water-mirror-sky',
      createWebGpuSkyShader({ reversedDepth: renderer.reversedDepth }),
      renderer.layouts.skyFrameBindGroupLayout,
    );
    this.envBackgroundPipeline = this.createBackgroundPipeline(
      'glaze-webgpu-water-mirror-env-bg',
      createWebGpuEnvironmentBackgroundShader({ viewTransform: renderer.viewTransform, reversedDepth: renderer.reversedDepth }),
      renderer.layouts.envBackgroundBindGroupLayout,
    );
    this.target = null;
    this.ready = false;
  }

  createBackgroundPipeline(label, code, layout) {
    const module = this.device.createShaderModule({ label, code });
    return this.device.createRenderPipeline({
      label: `${label}-pipeline`,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: this.renderer.depthFormat, depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: 1 },
    });
  }

  ensureTarget(width, height) {
    if (this.target && this.target.width === width && this.target.height === height) return false;
    this.releaseTarget();
    const usage = gpuTextureUsageFlags();
    const mipLevelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const colorTexture = this.device.createTexture({
      label: 'glaze-webgpu-water-mirror-color',
      size: [width, height, 1],
      mipLevelCount,
      format: this.format,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    const levelViews = Array.from({ length: mipLevelCount }, (_, baseMipLevel) => colorTexture.createView({ baseMipLevel, mipLevelCount: 1 }));
    const sampleView = colorTexture.createView();
    const mipBindGroups = levelViews.slice(0, -1).map(view => this.device.createBindGroup({
      layout: this.mipLayout,
      entries: [
        { binding: 0, resource: view },
        { binding: 1, resource: this.sampler },
      ],
    }));
    const depthTexture = this.device.createTexture({
      label: 'glaze-webgpu-water-mirror-depth',
      size: [width, height, 1],
      format: this.renderer.depthFormat,
      usage: usage.RENDER_ATTACHMENT,
    });
    this.target = {
      width,
      height,
      format: this.format,
      colorTexture,
      levelViews,
      sampleView,
      mipBindGroups,
      depthTexture,
      depthView: depthTexture.createView(),
    };
    return true;
  }

  writeUniforms({ matrix, height, drawing, enabled }) {
    const floats = this.uniformFloats;
    if (matrix) floats.set(matrix, 0);
    else floats.fill(0, 0, 16);
    floats[16] = height ?? 0;
    floats[17] = drawing ? 1 : 0;
    floats[18] = enabled ? 1 : 0;
    floats[19] = 0;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, floats);
  }

  generateMips(encoder) {
    const target = this.target;
    if (!target || target.levelViews.length <= 1) return;
    for (let level = 1; level < target.levelViews.length; level++) {
      const pass = encoder.beginRenderPass({
        label: `glaze-webgpu-water-mirror-mip-${level}`,
        colorAttachments: [{ view: target.levelViews[level], loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      pass.setPipeline(this.mipPipeline);
      pass.setBindGroup(0, target.mipBindGroups[level - 1]);
      pass.draw(3);
      pass.end();
    }
  }

  get sampleView() {
    return this.target?.sampleView ?? this.renderer.whiteTexture.createView();
  }

  releaseTarget() {
    this.target?.colorTexture?.destroy?.();
    this.target?.depthTexture?.destroy?.();
    this.target = null;
    this.ready = false;
  }

  dispose() {
    this.releaseTarget();
    this.uniformBuffer?.destroy?.();
    this.uniformBuffer = null;
  }
}

/** Draws the scene from the mirrored camera into `frame.reflectionTarget` (non-MSAA, no local lights, clipped above plane). */
export function recordWebGpuMirrorFrame(renderer, frame, environment) {
  const mirror = renderer.waterMirror;
  const target = frame.reflectionTarget;
  const mirrorEnvironment = { ...environment, pointLights: [], spotLights: [], areaLights: [] };
  updateLightingState(renderer.lighting, mirrorEnvironment, { world: renderer.world });
  let rebindFrame = renderer.ensureEnvironment(mirrorEnvironment.map ?? null);
  if (renderer.hasTintedCasters && renderer.ensureTintShadowResources()) rebindFrame = true;
  const lightDirection = mirrorEnvironment.lightDirection;
  const lightKey = `${lightDirection[0]},${lightDirection[1]},${lightDirection[2]}|${renderer.world ? 1 : 0}|${renderer.shadowBounds?.extent ?? ''}|${renderer.shadowBounds?.target?.join(',') ?? ''}`;
  if (renderer.clip.update(renderer.batches)) renderer.shadowsDirty = true;
  const redrawShadows = renderer.shadowsDirty || renderer.cachedShadowKey !== lightKey;
  if (redrawShadows) {
    const fitted = renderer.fittedShadowView(lightDirection);
    const resolvedLight = resolveShadowLight(renderer.world, lightDirection, renderer.shadowBounds, fitted);
    const wantedShadowSize = renderer.cascades && !renderer.hasSubsurface ? 1 : sunShadowMapSize(resolvedLight.extent);
    if (wantedShadowSize !== renderer.shadowMapSize) {
      renderer.shadowMapSize = wantedShadowSize;
      renderer.createShadowResources(wantedShadowSize);
      rebindFrame = true;
    }
    writeShadowLightMatrix(renderer.lightProjection, resolvedLight);
    renderer.cachedShadowBias = shadowBiasPerSlope(resolvedLight, renderer.shadowMapSize);
    renderer.tintView = { depthRange: resolvedLight.far - resolvedLight.near, uvPerMetre: 1 / (2 * resolvedLight.extent), biasPerSlope: shadowBiasPerSlope(resolvedLight, 1024) };
  }
  for (let axis = 0; axis < 3; axis++) renderer.activeLightDirection[axis] = lightDirection[axis];
  if (rebindFrame) renderer.rebuildFrameBindGroups();

  const canvasWidth = Math.max(1, renderer.canvas.width || 300);
  const canvasHeight = Math.max(1, renderer.canvas.height || 150);
  mat4.lookAt(renderer.view, frame.eye, frame.target ?? [0, 1.2, 0], frame.up ?? [0, 1, 0]);
  applyProjection(renderer.projection, renderer.withFittedNear({ projection: 'perspective', ...frame }), canvasWidth / canvasHeight, { world: renderer.world });
  mat4.multiply(renderer.viewProjection, renderer.projection, renderer.view);
  if (renderer.reversedDepth) writeReversedViewProjection(renderer.rasterProjection, renderer.rasterViewProjection, renderer.projection, renderer.view);
  mat4.invert(renderer.inverseViewProjection, renderer.viewProjection);
  extractFrustumPlanes(renderer.viewProjection, renderer.frustumPlanes);
  const pixelsPerUnit = 0.5 * target.height * renderer.projection[5];

  renderer.writeFrameUniforms(frame, mirrorEnvironment, renderer.cachedShadowBias, renderer.hasOpaqueCasters, renderer.hasTintedCasters);
  const activePuddles = hasActivePuddles(mirrorEnvironment, renderer.lighting.wetness);
  if (activePuddles) renderer.syncWebGpuPuddles(mirrorEnvironment);
  if (renderer.waterModule || renderer.frameFlush?.mode) updateWaterRanks(renderer, frame);
  if (renderer.waterModule) renderer.waterModule.writeWaterUniforms(renderer, frame, { mirror: true });

  const flatBackdrop = !renderer.transparent && frame.flatBackground;
  const clearColor = flatBackdrop ? [...flatBackdrop, 1] : clearColourFor(renderer.background, renderer.transparent);
  const encoder = renderer.device.createCommandEncoder({ label: 'glaze-webgpu-mirror-frame' });
  if (redrawShadows) {
    renderer.recordShadowPasses(encoder, { isFirstFramePass: true, isLastFramePass: false });
    renderer.shadowsDirty = false;
    renderer.cachedShadowKey = lightKey;
  }

  const pass = encoder.beginRenderPass({
    label: 'glaze-webgpu-water-mirror-pass',
    colorAttachments: [{
      view: target.levelViews[0],
      clearValue: { r: clearColor[0], g: clearColor[1], b: clearColor[2], a: clearColor[3] },
      loadOp: 'clear',
      storeOp: 'store',
    }],
    depthStencilAttachment: {
      view: target.depthView,
      depthClearValue: renderer.reversedDepth ? 0.0 : 1.0,
      depthLoadOp: 'clear',
      depthStoreOp: 'discard',
    },
  });

  const showEnvironmentBackground = !renderer.transparent && Boolean(mirrorEnvironment.map?.showBackground) && !renderer.activeEnvironment?.isFallback;
  if (!flatBackdrop && showEnvironmentBackground) {
    pass.setPipeline(mirror.envBackgroundPipeline);
    pass.setBindGroup(0, renderer.envBackgroundBindGroup);
    pass.draw(3);
  } else if (!flatBackdrop && renderer.world) {
    pass.setPipeline(mirror.skyPipeline);
    pass.setBindGroup(0, renderer.skyFrameBindGroup);
    pass.draw(3);
  }

  const culling = renderer.mirrorCulling;
  let activePipelineKey = null;
  let activeFrameBindGroup = null;
  for (const batch of renderer.rankedBatches ?? renderer.batches) {
    if (batch.shadowOnly || batch.glass || batch.inLiquidPass || batch.blendMode !== 'opaque' || batch.waterReflection) continue;
    const resolved = renderer.ensureMirrorLitPipeline(batch, target.format);
    if (resolved.key !== activePipelineKey) {
      pass.setPipeline(resolved.pipeline);
      activePipelineKey = resolved.key;
    }
    const frameGroup = renderer.frameBindGroupForBatch(batch, { mirror: true });
    if (frameGroup !== activeFrameBindGroup) {
      pass.setBindGroup(0, frameGroup);
      activeFrameBindGroup = frameGroup;
    }
    pass.setBindGroup(2, batch.materialBindGroup);
    if (batch.deformed) pass.setBindGroup(3, batch.deform.bindGroup);
    const levelErrors = batch.mirrorErrors ?? batch.levelErrors;
    if (!renderer.culling || batch.deformed || batch.crowdPose || batch.liveGeometry || batch.deepSlot !== undefined || batch.hasAssembly) {
      pass.setBindGroup(1, batch.water?.identity ?? batch.identityInstanceBindGroup);
      drawIndexedGeometry(pass, batch, batch.instanceCount, 0, litVertexStreams(batch));
      continue;
    }
    const selection = batch.selection;
    selectInstances(selection, {
      instanceData: batch.instanceData,
      instanceCount: batch.instanceCount,
      stride: WEBGPU_INSTANCE_FLOATS,
      bounds: batch.bounds,
      levelErrors,
      planes: renderer.frustumPlanes,
      viewProjection: renderer.viewProjection,
      pixelsPerUnit,
      pixelError: renderer.lodPixelError * (culling?.lodScale ?? 1),
      belowHeight: culling?.belowHeight ?? -Infinity,
      minimumPixelRadius: culling?.minimumPixelRadius ?? 0,
    });
    if (selection.visibleCount === 0) continue;
    if (selection.isEverything) {
      pass.setBindGroup(1, batch.water?.identity ?? batch.identityInstanceBindGroup);
      drawIndexedGeometry(pass, batch, batch.instanceCount, 0, litVertexStreams(batch));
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
    renderer.device.queue.writeBuffer(batch.visibleIndicesBuffer, 0, batch.visibleIndicesData.buffer, 0, writeCursor * 4);
    pass.setBindGroup(1, batch.water?.visible ?? batch.visibleInstanceBindGroup);
    for (let level = 0; level < batch.levels.length; level++) {
      const count = selection.counts[level];
      if (count === 0) continue;
      const levelGpu = level === 0 && batch.frameRanges ? { ...batch, instanceOrder: selection.indices[0] } : batch.levels[level];
      drawIndexedGeometry(pass, levelGpu, count, batch.levelStarts[level], litVertexStreams(batch));
    }
  }
  pass.end();
  mirror.generateMips(encoder);
  renderer.device.queue.submit([encoder.finish()]);
}

/** Attaches planar water reflection to a WebGPUGlazeRenderer, mirroring attachWaterReflection in src/water-reflection.js. */
export function attachWebGpuWaterReflection(renderer, surface, { scale, updateEvery, pacing, levelOfDetailScale, minimumPixelRadius }) {
  if (!surface) return () => {};
  const mirror = renderer.ensureWaterMirror();
  const state = {
    height: surface.height,
    scale,
    levelOfDetailScale,
    minimumPixelRadius,
    updateEvery: Math.max(1, Math.floor(updateEvery)),
    partsRevision: 0,
    drawnRevision: -1,
    drawnFrame: null,
    framesSinceDraw: 0,
    ready: false,
    drawing: false,
    matrix: new Float32Array(16),
  };
  renderer.batches?.forEach(hideMirrorOnlyLevels);
  const render = renderer.render;
  const dispose = renderer.dispose;
  const updateParts = renderer.updateParts;
  const updatePartVertices = renderer.updatePartVertices;
  const renderFrame = (frame, postTarget) => render.call(renderer, frame, postTarget);

  renderer.render = (frame, postTarget) => {
    renderer.batches?.forEach(hideMirrorOnlyLevels);
    if (!frame.reflectionTarget && frame.pass === undefined) {
      if (pacing) state.updateEvery = renderer.exactFrames || pacing.updateEvery !== 2 ? 1 : 2;
      const width = Math.max(1, Math.ceil((renderer.canvas.width || 300) * state.scale));
      const height = Math.max(1, Math.ceil((renderer.canvas.height || 150) * state.scale));
      const resized = mirror.ensureTarget(width, height);
      if (resized) {
        state.ready = false;
        renderer.rebuildExtendedFrameBindGroups();
      }
      const lookingDown = frame.eye[1] > state.height;
      if (!lookingDown) {
        state.ready = false;
        mirror.ready = false;
        mirror.writeUniforms({ matrix: state.matrix, height: state.height, drawing: false, enabled: false });
      } else if (canReuseMirrorImage(state, frame)) {
        state.framesSinceDraw++;
        mirror.ready = true;
        mirror.writeUniforms({ matrix: state.matrix, height: state.height, drawing: false, enabled: true });
      } else {
        state.ready = false;
        mirror.ready = false;
        state.drawing = true;
        // Rebuild bind group with fallback white texture before rendering into mirror target so target is never sampled and written at once.
        renderer.rebuildExtendedFrameBindGroups({ drawingMirror: true });
        mirror.writeUniforms({ matrix: state.matrix, height: state.height, drawing: true, enabled: false });
        renderer.mirrorCulling = { belowHeight: state.height + CLIP_MARGIN, lodScale: state.levelOfDetailScale, minimumPixelRadius: state.minimumPixelRadius };
        try {
          renderFrame(mirroredFrameOf(frame, state.height, mirror.target));
        } finally {
          renderer.mirrorCulling = null;
          state.drawing = false;
        }
        state.matrix.set(renderer.viewProjection);
        state.drawnFrame = snapshotOf(frame);
        state.drawnRevision = state.partsRevision;
        state.framesSinceDraw = 0;
        state.ready = true;
        mirror.ready = true;
        renderer.rebuildExtendedFrameBindGroups();
        mirror.writeUniforms({ matrix: state.matrix, height: state.height, drawing: false, enabled: true });
      }
    }
    return renderFrame(frame, postTarget);
  };

  if (updateParts) {
    renderer.updateParts = (...args) => {
      state.partsRevision++;
      return updateParts.apply(renderer, args);
    };
  }
  if (updatePartVertices) {
    renderer.updatePartVertices = (...args) => {
      state.partsRevision++;
      return updatePartVertices.apply(renderer, args);
    };
  }
  renderer.dispose = () => {
    mirror.releaseTarget();
    return dispose.call(renderer);
  };
  return () => {
    renderer.render = render;
    renderer.dispose = dispose;
    if (updateParts) renderer.updateParts = updateParts;
    if (updatePartVertices) renderer.updatePartVertices = updatePartVertices;
    mirror.releaseTarget();
    if (!renderer.disposed && mirror.uniformBuffer) {
      mirror.writeUniforms({ matrix: null, height: 0, drawing: false, enabled: false });
      renderer.rebuildExtendedFrameBindGroups();
    }
  };
}
