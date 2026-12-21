// The WebGPU glass, liquid and foam pass (#4363), porting WebGL2's liquid pass (src/liquid-shader.js and
// src/liquid-renderer.js). The opaque pass resolves into a scene texture and keeps its colour and depth;
// this pass resolves opaque depth and closed-shell back faces when needed, draws glass, liquid and foam,
// and hands the open pass back so blended and additive parts follow in WebGL2 order.
// Loaded only for scenes with glass, liquid or foam, alongside the layered refraction helpers.

import { glassMipChain } from './glaze-webgpu-refraction.js';
export { runGlassWork, queuedGlass } from './glaze-webgpu-glass-work.js';
export { refractiveShader, WebGpuGlassExits } from './glaze-webgpu-refraction.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import {
  DYNAMIC_UNIFORM_FLOATS,
  DYNAMIC_UNIFORM_STRIDE,
  FOAM_ALPHA_BLEND,
  LIQUID_PREMULTIPLIED_BLEND,
  LIQUID_UNIFORM_BYTES,
  WebGpuGlassBackFaces,
  createDepthResolvePipeline,
  createSceneCopyPipeline,
  createWebGpuLiquidShader,
  glassBatchOpacity,
  liquidVertexLayouts,
  liquidVertexStreams,
  packLiquidUniforms,
  planGlassRefractionLayers,
  resolveClosedGlassMetadata,
  webGpuAdditiveBehindShells,
} from './glaze-webgpu-liquid.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { drawTranslucentRange } from './glaze-webgpu-translucent.js';
import { resolveLiquidOptics } from './liquid-optics.js';
import { MINIMUM_BLUR_LEVEL, mipLevelCount, transmissionBlurLevel } from './transmission-blur.js';

// WebGL2 clamps the attenuation distance to the frame's largest distance; at thickness 0 any finite value absorbs nothing.
const LARGEST_ATTENUATION_DISTANCE = 1e6;
const GLASS_UNIFORM_FLOATS = 12;

// Kept exported for WebGpuDepthLayers (src/glaze-webgpu-depth-layers.js + src/glaze-webgpu-refraction.js).
export const GLASS_WGSL = `
struct GlassUniforms {
  // x: transmission, y: index of refraction, z: thickness in metres, w: attenuation distance
  state: vec4<f32>,
  // rgb: attenuation colour, a: coverage
  tint: vec4<f32>,
  // x: first ray shell ID in compact mode, yzw: reserved
  extra: vec4<f32>,
};
@group(3) @binding(0) var<uniform> glass: GlassUniforms;
@group(3) @binding(1) var glassSceneColor: texture_2d<f32>;
@group(3) @binding(2) var glassSceneSampler: sampler;

fn glassEnvironmentColor(direction: vec3<f32>, roughness: f32) -> vec3<f32> {
  if (frame.hdrAndEnvironment.y > 0.5) {
    return environmentRadiance(direction, roughness * specularLevelMax());
  }
  if (frame.ambientAndWorld.y > 0.5) {
    let zenith = vec3<f32>(0.20, 0.38, 0.52) * max(frame.ambientAndWorld.z, 0.08);
    return mix(frame.fogAndFloor.xyz * 0.75, zenith, smoothstep(-0.15, 0.7, direction.y));
  }
  return studioEnvironment(direction, roughness);
}

fn glassSpecularLobe(normal: vec3<f32>, viewDirection: vec3<f32>, light: vec3<f32>, roughness: f32) -> f32 {
  let normalLight = max(dot(normal, light), 0.0);
  if (normalLight == 0.0) {
    return 0.0;
  }
  let halfway = normalize(viewDirection + light);
  let normalView = max(dot(normal, viewDirection), 0.001);
  let normalHalf = max(dot(normal, halfway), 0.0);
  let alpha = roughness * roughness;
  let denominator = normalHalf * normalHalf * (alpha * alpha - 1.0) + 1.0;
  let distribution = alpha * alpha / max(PI * denominator * denominator, 0.00001);
  let masking = pow(roughness + 1.0, 2.0) / 8.0;
  let geometry = normalView / (normalView * (1.0 - masking) + masking) * normalLight / (normalLight * (1.0 - masking) + masking);
  return distribution * geometry / max(4.0 * normalView * normalLight, 0.001) * normalLight;
}

fn glassAmbientLight(normal: vec3<f32>) -> vec3<f32> {
  let daylight = max(frame.ambientAndWorld.z, 0.08);
  let facingUp = 0.45 + 0.55 * max(normal.y, 0.0);
  let studioAmbient = vec3<f32>(0.16, 0.20, 0.22) * facingUp;
  let worldAmbient = vec3<f32>(0.19, 0.25, 0.30) * daylight * facingUp;
  return mix(studioAmbient, worldAmbient, frame.ambientAndWorld.y) * frame.ambientAndWorld.x;
}

fn glassToneMap(color: vec3<f32>) -> vec3<f32> {
  return clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn glassDisplayed(radiance: vec3<f32>) -> vec3<f32> {
  let scaled = radiance * frame.eyeAndExposure.w;
  if (frame.hdrAndEnvironment.x > 0.5) {
    return clamp(scaled, vec3<f32>(0.0), vec3<f32>(65504.0));
  }
  return pow(glassToneMap(scaled), vec3<f32>(1.0 / 2.2));
}

@fragment
fn glassFragmentMain(input: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  let instance = instances[input.instanceId];
  var normal = normalize(input.worldNormal);
  if (!frontFacing) {
    normal = -normal;
  }
  let eye = frame.eyeAndExposure.xyz;
  let viewDirection = normalize(eye - input.worldPosition);
  let facing = max(dot(normal, viewDirection), 0.0);
  let light = normalize(frame.lightDirectionAndBias.xyz);
  let keyColor = frame.keyColorAndFill.xyz;
  let color = instance.colorAndMetallic.rgb;
  let fog = (1.0 - exp(-max(length(input.worldPosition - eye) - frame.fillColor1.w, 0.0) * frame.fogAndFloor.w)) * frame.ambientAndWorld.y;
  let roughness = clamp(instance.surfaceAndFlags.x, 0.02, 1.0);
  // WebGL2 measures the screen from the bottom left, so the refracted point is found there and flipped to read the texture.
  let sceneSize = vec2<f32>(textureDimensions(glassSceneColor, 0));
  let screen = vec2<f32>(input.clipPosition.x / sceneSize.x, 1.0 - input.clipPosition.y / sceneSize.y);
  // A metal does not transmit: only the dielectric share of the surface lets light through (#2827).
  let metallic = instance.colorAndMetallic.w;
  let transmissionShare = glass.state.x * (1.0 - metallic);
  let indexOfRefraction = glass.state.y;
  let thickness = glass.state.z;
  let bent = refract(-viewDirection, normal, 1.0 / indexOfRefraction);
  let projected = frame.viewProjection * vec4<f32>(input.worldPosition + bent * thickness, 1.0);
  let refracted = clamp(select(screen, projected.xy / projected.w * 0.5 + 0.5, projected.w > 0.0), vec2<f32>(0.001), vec2<f32>(0.999));
  let behind = textureSampleLevel(glassSceneColor, glassSceneSampler, vec2<f32>(refracted.x, 1.0 - refracted.y), 0.0).rgb;
  let absorption = pow(clamp(glass.tint.rgb, vec3<f32>(0.001), vec3<f32>(1.0)), vec3<f32>(thickness / glass.state.w));
  let transmittance = color * absorption;
  let surfaceReflectance = pow((indexOfRefraction - 1.0) / (indexOfRefraction + 1.0), 2.0);
  // A metal reflects all of it, tinted by its colour.
  let reflectance = mix(surfaceReflectance + (1.0 - surfaceReflectance) * pow(1.0 - facing, 5.0), 1.0, metallic);
  let reflectionTint = mix(vec3<f32>(1.0), color, metallic);
  let coverage = glass.tint.a;
  // The share that does not transmit is lit like a diffuse surface, weighted by coverage.
  let diffuseShare = color * (1.0 - transmissionShare) * (1.0 - metallic) * coverage * (glassAmbientLight(normal) + keyColor * max(dot(normal, light), 0.0) / PI);
  let reflected = reflect(-viewDirection, normal);
  let reflection = select(glassEnvironmentColor(reflected, roughness), environmentRadiance(probeSampleDirection(reflected, input.worldPosition), roughness * specularLevelMax()), probeActive()) * frame.ambientAndWorld.x;
  let highlight = keyColor * glassSpecularLobe(normal, viewDirection, light, roughness);
  var surfaceLight = diffuseShare * (1.0 - reflectance) + reflection * reflectionTint * reflectance + highlight * reflectionTint;
  // Emission adds to the surface light, not to the refracted picture, so glass transmits and glows at once (#3279).
  surfaceLight += instance.emissiveAndBaseMap.rgb * instance.surfaceAndFlags.y;
  surfaceLight = mix(surfaceLight, frame.fogAndFloor.xyz, fog);
  let passed = behind * transmittance * transmissionShare * (1.0 - reflectance) * (1.0 - fog);
  return vec4<f32>(passed + glassDisplayed(surfaceLight), coverage + (1.0 - coverage) * transmissionShare);
}
`;

/** The uniform values one glass batch draws with for WebGpuDepthLayers: the glassState and glassTint uniforms. */
export function packGlassUniforms(target, material, partScale = 1) {
  const attenuationColor = material.attenuationColor ?? [1, 1, 1];
  target[0] = material.transmission ?? 0;
  target[1] = material.ior ?? 1.5;
  target[2] = (material.thickness ?? 0) * partScale;
  target[3] = Math.min(material.attenuationDistance ?? Infinity, LARGEST_ATTENUATION_DISTANCE);
  target[4] = attenuationColor[0];
  target[5] = attenuationColor[1];
  target[6] = attenuationColor[2];
  target[7] = glassBatchOpacity(material);
  if (target.length > 8) target.fill(0, 8);
  return target;
}

/** Back to front by the first part's view depth, as WebGL2 orders its glass and liquid batches. */
export function glassDrawOrder(batches, view) {
  const viewDepth = batch => {
    const matrix = batch.parts[0].matrix;
    return view[2] * matrix[12] + view[6] * matrix[13] + view[10] * matrix[14] + view[14];
  };
  return batches.length > 1 ? [...batches].sort((first, second) => viewDepth(first) - viewDepth(second)) : batches;
}

function createLiquidBindGroupLayout(device, deformed) {
  const stage = gpuShaderStageFlags();
  const entries = [
    { binding: 0, visibility: stage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
    { binding: 1, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
    { binding: 2, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    { binding: 3, visibility: stage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
    { binding: 4, visibility: stage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' } },
  ];
  if (deformed) {
    entries.push(
      { binding: 6, visibility: stage.VERTEX, buffer: { type: 'uniform' } },
      { binding: 7, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 8, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 9, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
    );
  }
  return device.createBindGroupLayout({
    label: deformed ? 'glaze-webgpu-liquid-deform-layout' : 'glaze-webgpu-liquid-layout',
    entries,
  });
}

function metallicRoughnessFlag(material) {
  const map = material?.metallicRoughnessMap;
  return map ? 1 + (map.uvChannel ?? 0) : 0;
}

/** Draws a renderer's glass, liquid and foam batches between its opaque and blended parts. One per WebGPUGlazeRenderer. */
export class WebGpuGlassPass {
  constructor(renderer) {
    const device = renderer.device;
    const usage = gpuTextureUsageFlags();
    this.renderer = renderer;
    this.device = device;
    this.rigidLayout = createLiquidBindGroupLayout(device, false);
    this.deformedLayout = createLiquidBindGroupLayout(device, true);
    this.rigidPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [renderer.layouts.frameBindGroupLayout, renderer.layouts.instanceBindGroupLayout, renderer.layouts.glassMaterialBindGroupLayout, this.rigidLayout],
    });
    this.deformedPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [renderer.layouts.frameBindGroupLayout, renderer.layouts.instanceBindGroupLayout, renderer.layouts.glassMaterialBindGroupLayout, this.deformedLayout],
    });
    this.sampler = device.createSampler({ mipmapFilter: 'linear', magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.modules = new Map();
    this.pipelines = new Map();
    this.uniformScratch = new Float32Array(GLASS_UNIFORM_FLOATS);
    this.batchStates = new Map();
    this.dynamicUniformCapacity = 0;
    this.dynamicUniformData = new Float32Array(0);
    this.dynamicUniformBuffer = null;
    this.nextUniformSlot = 0;
    this.frontBindGroups = new Map();
    this.exitBindGroups = new Map();
    this.sceneTexture = null;
    this.sceneView = null;
    this.sampleView = null;
    this.generateMips = null;
    this.workTexture = null;
    this.workView = null;
    this.copyPipeline = null;
    this.sceneDepthTexture = null;
    this.sceneDepthView = null;
    this.fallbackDepthTexture = device.createTexture({
      label: 'glaze-webgpu-liquid-depth-fallback',
      size: [1, 1, 1],
      format: 'r32float',
      usage: usage.TEXTURE_BINDING | usage.RENDER_ATTACHMENT,
    });
    this.fallbackDepthView = this.fallbackDepthTexture.createView();
    this.depthResolvePipeline = null;
    this.depthResolveSamples = 0;
    this.backFaces = new WebGpuGlassBackFaces(renderer);
    this.drawCalls = 0;
    this.trianglesDrawn = 0;
    this.batchSource = null;
    this.glassBatches = [];
    this.liquidBatches = [];
    this.foamBatches = [];
    this.skippedAdditive = null;
  }

  ensureSceneTexture(width, height) {
    const rough = this.liquidBatches.some(batch => batch.glass && batch.parts.some(({ material }) =>
      transmissionBlurLevel(material.roughness ?? 0.5, material.ior ?? 1.5, width, height) >= MINIMUM_BLUR_LEVEL));
    const expectedMips = rough ? mipLevelCount(width, height) : 1;
    if (this.sceneTexture && this.sceneTexture.width === width && this.sceneTexture.height === height && this.sceneTexture.mipLevelCount === expectedMips) {
      return;
    }
    this.sceneTexture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    this.sceneTexture = this.device.createTexture({
      mipLevelCount: expectedMips,
      label: 'glaze-webgpu-glass-scene',
      size: [width, height, 1],
      format: this.renderer.colorFormat,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.sceneView = this.sceneTexture.createView({ mipLevelCount: 1 });
    this.sampleView = rough ? this.sceneTexture.createView() : this.sceneView;
    this.generateMips = rough ? glassMipChain(this.device, this.sceneTexture, this.sampler) : null;
    this.frontBindGroups.clear();
  }

  ensureWorkTexture(width, height) {
    if (this.workTexture && this.workTexture.width === width && this.workTexture.height === height) return;
    this.workTexture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    this.workTexture = this.device.createTexture({
      label: 'glaze-webgpu-liquid-work',
      size: [width, height, 1],
      format: this.renderer.colorFormat,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.workView = this.workTexture.createView();
  }

  ensureSceneDepthTexture(width, height) {
    if (this.sceneDepthTexture && this.sceneDepthTexture.width === width && this.sceneDepthTexture.height === height) return;
    this.sceneDepthTexture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    this.sceneDepthTexture = this.device.createTexture({
      label: 'glaze-webgpu-liquid-scene-depth',
      size: [width, height, 1],
      format: 'r32float',
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.sceneDepthView = this.sceneDepthTexture.createView();
    this.frontBindGroups.clear();
  }

  ensureDynamicUniforms(slotCount) {
    const needed = Math.max(1, slotCount);
    if (needed <= this.dynamicUniformCapacity) return;
    this.dynamicUniformBuffer?.destroy?.();
    this.dynamicUniformCapacity = needed;
    this.dynamicUniformData = new Float32Array(needed * DYNAMIC_UNIFORM_FLOATS);
    this.dynamicUniformBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-liquid-uniforms',
      size: needed * DYNAMIC_UNIFORM_STRIDE,
      usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
    });
    this.frontBindGroups.clear();
    this.exitBindGroups.clear();
  }

  recordSceneCopy(encoder, sourceView, destinationView) {
    this.copyPipeline ??= createSceneCopyPipeline(this.device, this.renderer.colorFormat);
    const bindGroup = this.device.createBindGroup({
      label: 'glaze-webgpu-liquid-copy-bind-group',
      layout: this.copyPipeline.layout,
      entries: [
        { binding: 0, resource: sourceView },
        { binding: 1, resource: this.sampler },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-liquid-copy-pass',
      colorAttachments: [{ view: destinationView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.copyPipeline.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    this.drawCalls += 1;
  }

  recordDepthResolve(encoder) {
    const samples = this.renderer.samples;
    if (!this.depthResolvePipeline || this.depthResolveSamples !== samples) {
      this.depthResolvePipeline = createDepthResolvePipeline(this.device, samples);
      this.depthResolveSamples = samples;
    }
    const bindGroup = this.device.createBindGroup({
      label: 'glaze-webgpu-liquid-depth-resolve-bind-group',
      layout: this.depthResolvePipeline.layout,
      entries: [{ binding: 0, resource: this.renderer.msaaDepthView }],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-liquid-depth-resolve-pass',
      colorAttachments: [{ view: this.sceneDepthView, clearValue: { r: 1, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.depthResolvePipeline.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    this.drawCalls += 1;
  }

  /**
   * Points the opaque pass at the scene texture and keeps its colour, so this pass can load it. The
   * renderer keeps the opaque depth too. Returns this pass, or null when the renderer has no glass, liquid or foam batch.
   */
  prepareOpaquePass(colorAttachment, width, height, layered = false) {
    if (this.batchSource !== this.renderer.batches) {
      this.batchSource = this.renderer.batches;
      this.glassBatches = this.batchSource.filter(batch => !batch.shadowOnly && batch.glass);
      this.liquidBatches = this.batchSource.filter(batch => !batch.shadowOnly && (batch.glass || batch.liquid));
      this.foamBatches = this.batchSource.filter(batch => !batch.shadowOnly && batch.foam);
      this.frontBindGroups.clear();
      this.exitBindGroups.clear();
    }
    if (this.liquidBatches.length === 0 && this.foamBatches.length === 0) return null;
    this.ensureSceneTexture(width, height);
    if (this.renderer.samples > 1) {
      colorAttachment.resolveTarget = this.sceneView;
      colorAttachment.storeOp = 'store';
    } else if (!layered) {
      colorAttachment.view = this.sceneView;
      colorAttachment.storeOp = 'store';
    }
    return this;
  }

  pipelineFor(batch, { blendMode = 'opaque', depthWrite = true } = {}) {
    const renderer = this.renderer;
    const deformed = Boolean(batch.deformed);
    const hasBaseMap = Boolean(batch.hasBaseMap);
    const lightMap = Boolean(hasBaseMap && batch.hasLightMap);
    const vertexColors = Boolean(batch.hasVertexColors);
    const reversed = Boolean(renderer.reversedDepth);
    const key = `${renderer.samples}:${batch.frontFace}:${batch.cullMode}:${blendMode}:${depthWrite ? 1 : 0}:${deformed ? 1 : 0}:${hasBaseMap ? 1 : 0}:${lightMap ? 1 : 0}:${vertexColors ? 1 : 0}:${reversed ? 1 : 0}`;
    if (this.pipelines.has(key)) return this.pipelines.get(key);
    const moduleKey = `${deformed ? 1 : 0}:${hasBaseMap ? 1 : 0}:${lightMap ? 1 : 0}:${vertexColors ? 1 : 0}:${reversed ? 1 : 0}`;
    let shaderModule = this.modules.get(moduleKey);
    if (!shaderModule) {
      shaderModule = this.device.createShaderModule({
        label: `glaze-webgpu-liquid-module-${moduleKey}`,
        code: createWebGpuLiquidShader({
          viewTransform: renderer.viewTransform,
          lightShading: renderer.shading === 'light',
          deformed,
          hasBaseMap,
          lightMap,
          vertexColors,
          cascades: renderer.cascadeShader,
          clip: renderer.clip.enabled,
          reversedDepth: reversed,
        }),
      });
      this.modules.set(moduleKey, shaderModule);
    }
    const blend = blendMode === 'premultiplied' ? LIQUID_PREMULTIPLIED_BLEND : blendMode === 'alpha' ? FOAM_ALPHA_BLEND : undefined;
    const pipeline = this.device.createRenderPipeline({
      label: `glaze-webgpu-liquid-${key}`,
      layout: deformed ? this.deformedPipelineLayout : this.rigidPipelineLayout,
      vertex: { module: shaderModule, entryPoint: 'vertexMain', buffers: liquidVertexLayouts({ hasBaseMap, lightMap, vertexColors }) },
      fragment: { module: shaderModule, entryPoint: 'glassFragmentMain', targets: [{ format: renderer.colorFormat, blend }] },
      primitive: { topology: 'triangle-list', cullMode: batch.cullMode, frontFace: batch.frontFace },
      depthStencil: { format: renderer.depthFormat, depthWriteEnabled: depthWrite, depthCompare: reversed ? 'greater' : 'less' },
      multisample: { count: renderer.samples },
    });
    this.pipelines.set(key, pipeline);
    return pipeline;
  }

  /** Used by WebGpuDepthLayers to get a per-batch uniform buffer. */
  stateFor(batch) {
    let state = this.batchStates.get(batch);
    if (!state) {
      const buffer = this.device.createBuffer({
        label: 'glaze-webgpu-glass-uniforms',
        size: GLASS_UNIFORM_FLOATS * 4,
        usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
      });
      state = { buffer };
      this.batchStates.set(batch, state);
    }
    return state;
  }

  frontBindGroupFor(batch, depthView, backView) {
    const deformKey = batch.deformed ? batch.deform : null;
    let entry = this.frontBindGroups.get(deformKey);
    if (entry && entry.depthView === depthView && entry.backView === backView) return entry.group;
    const entries = [
      { binding: 0, resource: { buffer: this.dynamicUniformBuffer, size: LIQUID_UNIFORM_BYTES } },
      { binding: 1, resource: this.sampleView },
      { binding: 2, resource: this.sampler },
      { binding: 3, resource: depthView },
      { binding: 4, resource: backView },
    ];
    if (batch.deformed) {
      const [uniformBuffer, influenceBuffer, paletteBuffer, morphDeltaBuffer] = batch.deform.poseBuffers;
      entries.push(
        { binding: 6, resource: { buffer: uniformBuffer } },
        { binding: 7, resource: { buffer: influenceBuffer } },
        { binding: 8, resource: { buffer: paletteBuffer } },
        { binding: 9, resource: { buffer: morphDeltaBuffer } },
      );
    }
    const group = this.device.createBindGroup({
      label: 'glaze-webgpu-liquid-front-bind-group',
      layout: batch.deformed ? this.deformedLayout : this.rigidLayout,
      entries,
    });
    entry = { group, depthView, backView };
    this.frontBindGroups.set(deformKey, entry);
    return group;
  }

  exitBindGroupFor(batch) {
    const deformKey = batch.deformed ? batch.deform : null;
    let group = this.exitBindGroups.get(deformKey);
    if (group) return group;
    const entries = [{ binding: 0, resource: { buffer: this.dynamicUniformBuffer, size: LIQUID_UNIFORM_BYTES } }];
    if (batch.deformed) {
      const [uniformBuffer, influenceBuffer, paletteBuffer, morphDeltaBuffer] = batch.deform.poseBuffers;
      entries.push(
        { binding: 6, resource: { buffer: uniformBuffer } },
        { binding: 7, resource: { buffer: influenceBuffer } },
        { binding: 8, resource: { buffer: paletteBuffer } },
        { binding: 9, resource: { buffer: morphDeltaBuffer } },
      );
    }
    group = this.device.createBindGroup({
      label: 'glaze-webgpu-glass-exit-bind-group',
      layout: batch.deformed ? this.backFaces.deformedLayout : this.backFaces.rigidLayout,
      entries,
    });
    this.exitBindGroups.set(deformKey, group);
    return group;
  }

  claimUniformOffset(values) {
    const slot = this.nextUniformSlot++;
    packLiquidUniforms(this.dynamicUniformData, slot * DYNAMIC_UNIFORM_FLOATS, values);
    return slot * DYNAMIC_UNIFORM_STRIDE;
  }

  drawBatchFront(pass, batch, { optics, backEnabled, backFarEnabled, backFirst, depthView, backView, instanceIndex = null, skipDepthWrite = false }) {
    const renderer = this.renderer;
    const part = batch.parts[instanceIndex ?? 0];
    const material = part.material;
    const batchOpacity = batch.glass ? glassBatchOpacity(material) : 1;
    const covering = batch.glass && batchOpacity < 1;
    const offset = this.claimUniformOffset({
      material,
      partMatrix: part.matrix,
      coverage: covering ? batchOpacity : 1,
      backEnabled,
      backFarEnabled,
      backFirst,
      optics,
      hasMetallicRoughnessMap: batch.glass ? metallicRoughnessFlag(material) : 0,
    });
    const pipeline = this.pipelineFor(batch, {
      blendMode: covering ? 'premultiplied' : 'opaque',
      depthWrite: !skipDepthWrite,
    });
    const count = instanceIndex === null ? batch.instanceCount : 1;
    const first = instanceIndex ?? 0;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, renderer.frameBindGroupFor(batch));
    pass.setBindGroup(1, batch.identityInstanceBindGroup);
    pass.setBindGroup(2, batch.glassBindGroup ?? batch.materialBindGroup);
    pass.setBindGroup(3, this.frontBindGroupFor(batch, depthView, backView), [offset]);
    drawIndexedGeometry(pass, batch, count, first, liquidVertexStreams(batch));
    this.drawCalls += 1;
    this.trianglesDrawn += (batch.indexCount / 3) * count;
  }

  drawFoams(pass, optics, depthView, backView) {
    const renderer = this.renderer;
    for (const batch of this.foamBatches) {
      const part = batch.parts[0];
      const offset = this.claimUniformOffset({
        material: part.material,
        partMatrix: part.matrix,
        coverage: 1,
        backEnabled: false,
        backFarEnabled: false,
        backFirst: 0,
        optics,
        hasMetallicRoughnessMap: 0,
      });
      pass.setPipeline(this.pipelineFor(batch, { blendMode: 'alpha', depthWrite: false }));
      pass.setBindGroup(0, renderer.frameBindGroupFor(batch));
      pass.setBindGroup(1, batch.identityInstanceBindGroup);
      pass.setBindGroup(2, batch.glassBindGroup ?? batch.materialBindGroup);
      pass.setBindGroup(3, this.frontBindGroupFor(batch, depthView, backView), [offset]);
      drawIndexedGeometry(pass, batch, batch.instanceCount, 0, liquidVertexStreams(batch));
      this.drawCalls += 1;
      this.trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
    }
  }

  prepareRefractionSource(encoder, hasThickGlass) {
    if (this.generateMips) this.generateMips(encoder);
    if (hasThickGlass) this.recordDepthResolve(encoder);
  }

  /**
   * Draws behind-glass additive batches into the opaque pass, ends it, runs depth/back-face helpers,
   * draws glass, liquid and foam, and returns the open render pass for post-glass blended/additive draws.
   */
  follow(opaquePass, encoder, { resolveTarget, keepDepth, frameBindGroup, frame = null, environment = null, blendState = null, storeOp = 'discard' }) {
    const renderer = this.renderer;
    const width = renderer.targetWidth;
    const height = renderer.targetHeight;
    this.drawCalls = 0;
    this.trianglesDrawn = 0;
    this.skippedAdditive = null;

    // Draw additive batches wholly behind every glass shell into the opaque scene so glass refracts and attenuates them.
    if (this.glassBatches.length > 0 && renderer.blendBatches.length > 0 && blendState) {
      const depthAdditive = renderer.blendBatches.filter(batch => batch.blendMode === 'add');
      const behind = webGpuAdditiveBehindShells(renderer, depthAdditive, this.glassBatches);
      if (behind.length > 0) {
        this.skippedAdditive = new Set(behind);
        for (const batch of behind) {
          drawTranslucentRange(renderer, opaquePass, blendState, batch, {
            instances: batch.water?.identity ?? batch.identityInstanceBindGroup,
            count: batch.instanceCount,
            first: 0,
          });
        }
      }
    }

    opaquePass.end();

    const optics = resolveLiquidOptics({ ...environment?.liquid, ...frame?.liquid });
    const hasThickGlass = this.liquidBatches.some(batch => batch.glass && batch.parts[0].material.thickness > 0);
    const metadata = hasThickGlass ? resolveClosedGlassMetadata(this.liquidBatches) : null;
    const hasClosedGlass = Boolean(metadata && metadata.closedBatches.length > 0);
    const refractionLayers = hasClosedGlass
      ? planGlassRefractionLayers(metadata.shells, renderer.viewProjection, frame?.eye)
      : null;

    const hasThroughGlass = renderer.batches.some(batch => batch.alphaMode === 'add' && batch.throughGlass);
    const hasAdditiveAfter = hasThroughGlass || renderer.blendBatches.some(batch => batch.blendMode === 'add' && !this.skippedAdditive?.has(batch));
    const skipDepthWriteFor = batch => hasThroughGlass || (hasAdditiveAfter && batch.alphaMode === 'blend');

    if (hasThickGlass) this.ensureSceneDepthTexture(width, height);
    if (hasClosedGlass && this.backFaces.ensureTargets(width, height)) this.frontBindGroups.clear();
    if (refractionLayers) this.ensureWorkTexture(width, height);

    const shellSlots = metadata ? metadata.shells.length : 0;
    this.ensureDynamicUniforms(shellSlots * 2 + this.liquidBatches.length * 2 + this.foamBatches.length + 1);
    this.nextUniformSlot = 0;

    const depthView = hasThickGlass ? this.sceneDepthView : this.fallbackDepthView;
    const backView = hasClosedGlass ? this.backFaces.exitArrayView : this.backFaces.fallbackView;
    const claimBackOffset = (batch, instanceIndex) => {
      const part = batch.parts[instanceIndex ?? 0];
      return this.claimUniformOffset({
        material: part.material,
        partMatrix: part.matrix,
        coverage: 1,
        backEnabled: false,
        backFarEnabled: false,
        backFirst: metadata.firstInstances.get(batch) ?? 0,
        optics,
        hasMetallicRoughnessMap: 0,
      });
    };

    this.prepareRefractionSource(encoder, hasThickGlass);

    const openTargetPass = (finalPass, targetView, timestampWrites) => {
      const depthStoreOp = finalPass ? (keepDepth ? 'store' : 'discard') : 'store';
      const colorAttachment = renderer.samples > 1
        ? { view: renderer.msaaColorView, resolveTarget: targetView, loadOp: 'load', storeOp: finalPass ? storeOp : 'store' }
        : { view: targetView, loadOp: 'load', storeOp: 'store' };
      return encoder.beginRenderPass({
        label: finalPass ? 'glaze-webgpu-glass-pass' : 'glaze-webgpu-glass-layer-pass',
        colorAttachments: [colorAttachment],
        depthStencilAttachment: { view: renderer.msaaDepthView, depthLoadOp: 'load', depthStoreOp },
        timestampWrites,
      });
    };

    const timestampWrites = renderer.gpuTimer?.timestampWrites(false, !renderer.hdr);
    let finalPass;

    if (refractionLayers) {
      const closedSet = new Set(metadata.closedBatches);
      const otherLiquids = this.liquidBatches.filter(batch => !closedSet.has(batch));
      const needsTrailingPass = otherLiquids.length > 0;
      if (renderer.samples === 1) this.recordSceneCopy(encoder, this.sceneView, this.workView);

      for (let layerIndex = 0; layerIndex < refractionLayers.length; layerIndex++) {
        if (layerIndex > 0) {
          this.recordSceneCopy(encoder, this.workView, this.sceneView);
          this.prepareRefractionSource(encoder, true);
        }
        const backStats = this.backFaces.drawLayer(encoder, refractionLayers[layerIndex], false, batch => this.exitBindGroupFor(batch), claimBackOffset);
        this.drawCalls += backStats.drawCalls;
        this.trianglesDrawn += backStats.trianglesDrawn;

        const isLast = !needsTrailingPass && layerIndex === refractionLayers.length - 1;
        if (isLast && renderer.samples === 1) this.recordSceneCopy(encoder, this.workView, resolveTarget);
        const passTarget = isLast ? resolveTarget : this.workView;
        const pass = openTargetPass(isLast, passTarget, isLast ? timestampWrites : undefined);
        for (const shell of refractionLayers[layerIndex]) {
          this.drawBatchFront(pass, shell.batch, {
            optics,
            backEnabled: true,
            backFarEnabled: false,
            backFirst: metadata.firstInstances.get(shell.batch) ?? 0,
            depthView,
            backView,
            instanceIndex: shell.instanceIndex,
            skipDepthWrite: skipDepthWriteFor(shell.batch),
          });
        }
        if (isLast) {
          finalPass = pass;
        } else {
          pass.end();
        }
      }

      if (needsTrailingPass) {
        this.recordSceneCopy(encoder, this.workView, this.sceneView);
        if (renderer.samples === 1) this.recordSceneCopy(encoder, this.workView, resolveTarget);
        this.prepareRefractionSource(encoder, true);
        finalPass = openTargetPass(true, resolveTarget, timestampWrites);
        for (const batch of otherLiquids) {
          this.drawBatchFront(finalPass, batch, {
            optics,
            backEnabled: false,
            backFarEnabled: false,
            backFirst: 0,
            depthView,
            backView,
            skipDepthWrite: skipDepthWriteFor(batch),
          });
        }
      }
    } else {
      if (hasClosedGlass) {
        const nearStats = this.backFaces.drawLayer(encoder, metadata.closedBatches, false, batch => this.exitBindGroupFor(batch), claimBackOffset);
        this.drawCalls += nearStats.drawCalls;
        this.trianglesDrawn += nearStats.trianglesDrawn;
        if (metadata.farLayer) {
          const farStats = this.backFaces.drawLayer(encoder, metadata.closedBatches, true, batch => this.exitBindGroupFor(batch), claimBackOffset);
          this.drawCalls += farStats.drawCalls;
          this.trianglesDrawn += farStats.trianglesDrawn;
        }
      }
      if (renderer.samples === 1) this.recordSceneCopy(encoder, this.sceneView, resolveTarget);
      finalPass = openTargetPass(true, resolveTarget, timestampWrites);
      for (const batch of glassDrawOrder(this.liquidBatches, renderer.view)) {
        this.drawBatchFront(finalPass, batch, {
          optics,
          backEnabled: hasClosedGlass,
          backFarEnabled: Boolean(metadata?.farLayer),
          backFirst: metadata?.firstInstances?.get(batch) ?? 0,
          depthView,
          backView,
          skipDepthWrite: skipDepthWriteFor(batch),
        });
      }
    }

    if (this.foamBatches.length > 0) this.drawFoams(finalPass, optics, depthView, backView);
    if (this.nextUniformSlot > 0) {
      this.device.queue.writeBuffer(this.dynamicUniformBuffer, 0, this.dynamicUniformData.buffer, 0, this.nextUniformSlot * DYNAMIC_UNIFORM_STRIDE);
    }
    finalPass.setBindGroup(0, frameBindGroup);
    return finalPass;
  }

  dispose() {
    for (const state of this.batchStates.values()) state.buffer.destroy?.();
    this.batchStates.clear();
    this.dynamicUniformBuffer?.destroy?.();
    this.dynamicUniformBuffer = null;
    this.sceneTexture?.destroy?.();
    this.sceneTexture = null;
    this.workTexture?.destroy?.();
    this.workTexture = null;
    this.sceneDepthTexture?.destroy?.();
    this.sceneDepthTexture = null;
    this.fallbackDepthTexture?.destroy?.();
    this.fallbackDepthTexture = null;
    this.backFaces?.dispose?.();
    this.frontBindGroups.clear();
    this.exitBindGroups.clear();
  }
}
