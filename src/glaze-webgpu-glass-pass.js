// The WebGPU glass pass (#4363), a port of the glass branch of WebGL2's liquid pass (src/liquid-shader.js and
// src/liquid-renderer.js). The opaque pass resolves into a scene texture and keeps its multisampled colour and depth;
// a second pass loads them, draws the glass, which reads that texture behind each pixel, and then the blended parts.
// The renderer loads this module only for a scene with glass, with the layered refraction helpers beside it.

import { glassMipChain } from './glaze-webgpu-refraction.js';
import { MINIMUM_BLUR_LEVEL, mipLevelCount, transmissionBlurLevel } from './transmission-blur.js';
export { runGlassWork, queuedGlass } from './glaze-webgpu-glass-work.js';
export { refractiveShader, WebGpuGlassExits } from './glaze-webgpu-refraction.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { createWebGpuOpaqueShader } from './glaze-webgpu-shaders.js';

// WebGL2 clamps the attenuation distance to the frame's largest distance; at thickness 0 any finite value absorbs nothing.
const LARGEST_ATTENUATION_DISTANCE = 1e6;
const GLASS_UNIFORM_FLOATS = 8;

const POSITION_LAYOUT = { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] };
const NORMAL_LAYOUT = { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] };

// The liquid shader keeps its own environment, highlight, ambient and display helpers, which differ from the lit
// shader's, so they are ported here as they are and not shared with the lit pass.
export const GLASS_WGSL = `
struct GlassUniforms {
  // x: transmission, y: index of refraction, z: thickness in metres, w: attenuation distance
  state: vec4<f32>,
  // rgb: attenuation colour, a: coverage
  tint: vec4<f32>,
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
  let fog = (1.0 - exp(-length(input.worldPosition - eye) * frame.fogAndFloor.w)) * frame.ambientAndWorld.y;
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
  let reflection = glassEnvironmentColor(reflect(-viewDirection, normal), roughness) * frame.ambientAndWorld.x;
  let highlight = keyColor * glassSpecularLobe(normal, viewDirection, light, roughness);
  var surfaceLight = diffuseShare * (1.0 - reflectance) + reflection * reflectionTint * reflectance + highlight * reflectionTint;
  // Emission adds to the surface light, not to the refracted picture, so glass transmits and glows at once (#3279).
  surfaceLight += instance.emissiveAndBaseMap.rgb * instance.surfaceAndFlags.y;
  surfaceLight = mix(surfaceLight, frame.fogAndFloor.xyz, fog);
  let passed = behind * transmittance * transmissionShare * (1.0 - reflectance) * (1.0 - fog);
  return vec4<f32>(passed + glassDisplayed(surfaceLight),coverage + (1.0 - coverage) * transmissionShare);
}
`;

/** The uniform values one glass batch draws with: the glassState and glassTint uniforms of WebGL2's drawGlassBatchFront. */
export function packGlassUniforms(target, material, partScale = 1) {
  const attenuationColor = material.attenuationColor ?? [1, 1, 1];
  target[0] = material.transmission ?? 0;
  target[1] = material.ior ?? 1.5;
  target[2] = (material.thickness ?? 0) * partScale;
  target[3] = Math.min(material.attenuationDistance ?? Infinity, LARGEST_ATTENUATION_DISTANCE);
  target[4] = attenuationColor[0];
  target[5] = attenuationColor[1];
  target[6] = attenuationColor[2];
  target[7] = 1;
  return target;
}

/** Back to front by the first part's view depth, as WebGL2 orders its glass batches (batchViewDepth in src/liquid-renderer.js). */
export function glassDrawOrder(batches, view) {
  const viewDepth = batch => {
    const matrix = batch.parts[0].matrix;
    return view[2] * matrix[12] + view[6] * matrix[13] + view[10] * matrix[14] + view[14];
  };
  return batches.length > 1 ? [...batches].sort((first, second) => viewDepth(first) - viewDepth(second)) : batches;
}

function createGlassBindGroupLayout(device) {
  const stage = gpuShaderStageFlags();
  return device.createBindGroupLayout({
    label: 'glaze-webgpu-glass-layout',
    entries: [
      { binding: 0, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
}

/** Draws a renderer's glass batches between its opaque and blended parts. One per WebGPUGlazeRenderer. */
export class WebGpuGlassPass {
  constructor(renderer) {
    const device = renderer.device;
    this.renderer = renderer;
    this.device = device;
    this.layout = createGlassBindGroupLayout(device);
    this.pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [renderer.layouts.frameBindGroupLayout, renderer.layouts.instanceBindGroupLayout, renderer.layouts.materialBindGroupLayout, this.layout],
    });
    this.shaderModule = device.createShaderModule({
      label: 'glaze-webgpu-glass-module',
      code: createWebGpuOpaqueShader({ viewTransform: renderer.viewTransform, deformed: false, hasBaseMap: false, cascades: renderer.cascadeShader, reversedDepth: renderer.reversedDepth })
        + (renderer.reversedDepth ? GLASS_WGSL.replace('input.worldPosition + bent * thickness, 1.0', 'input.worldPosition + bent * thickness - frame.eyeAndExposure.xyz, 1.0') : GLASS_WGSL),
    });
    this.sampler = device.createSampler({ mipmapFilter: 'linear', magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.pipelines = new Map();
    this.uniformScratch = new Float32Array(GLASS_UNIFORM_FLOATS);
    this.batchStates = new Map();
    this.sceneTexture = null;
    this.sceneView = null;
    this.drawCalls = 0;
    this.trianglesDrawn = 0;
    this.batchSource = null;
    this.glassBatches = [];
  }

  ensureSceneTexture(width, height) {
    if (this.sceneTexture && this.sceneTexture.width === width && this.sceneTexture.height === height) return;
    this.sceneTexture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    const rough = this.renderer.frameFlush?.mode && this.glassBatches.some(batch => batch.parts.some(({ material }) =>
      transmissionBlurLevel(material.roughness ?? 0.5, material.ior ?? 1.5, width, height) >= MINIMUM_BLUR_LEVEL));
    this.sceneTexture = this.device.createTexture({
      mipLevelCount: rough ? mipLevelCount(width, height) : 1,
      label: 'glaze-webgpu-glass-scene',
      size: [width, height, 1],
      format: this.renderer.colorFormat,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.sceneView = this.sceneTexture.createView({ mipLevelCount: 1 });
    this.sampleView = rough ? this.sceneTexture.createView() : this.sceneView;
    this.generateMips = rough ? glassMipChain(this.device, this.sceneTexture, this.sampler) : null;
    for (const state of this.batchStates.values()) state.bindGroup = null;
  }

  /**
   * Points the opaque pass at the scene texture and keeps its multisampled colour, so the glass pass can load it. The
   * renderer keeps the opaque depth too. Returns this pass, or null when the renderer has no glass batch.
   */
  prepareOpaquePass(colorAttachment, width, height) {
    if (this.batchSource !== this.renderer.batches) {
      this.batchSource = this.renderer.batches;
      this.glassBatches = this.batchSource.filter(batch => batch.glass);
    }
    if (this.glassBatches.length === 0) return null;
    this.ensureSceneTexture(width, height);
    colorAttachment.resolveTarget = this.sceneView;
    colorAttachment.storeOp = 'store';
    return this;
  }

  pipelineFor(batch) {
    const key = `${batch.frontFace}:${batch.cullMode}`;
    let pipeline = this.pipelines.get(key);
    if (pipeline) return pipeline;
    const renderer = this.renderer;
    pipeline = this.device.createRenderPipeline({
      label: `glaze-webgpu-glass-${key}`,
      layout: this.pipelineLayout,
      vertex: { module: this.shaderModule, entryPoint: 'vertexMain', buffers: [POSITION_LAYOUT, NORMAL_LAYOUT] },
      fragment: { module: this.shaderModule, entryPoint: 'glassFragmentMain', targets: [{ format: renderer.colorFormat }] },
      primitive: { topology: 'triangle-list', cullMode: batch.cullMode, frontFace: batch.frontFace },
      depthStencil: { format: renderer.depthFormat, depthWriteEnabled: true, depthCompare: renderer.reversedDepth ? 'greater' : 'less' },
      multisample: { count: renderer.samples },
    });
    this.pipelines.set(key, pipeline);
    return pipeline;
  }

  stateFor(batch) {
    let state = this.batchStates.get(batch);
    if (!state) {
      const buffer = this.device.createBuffer({
        label: 'glaze-webgpu-glass-uniforms',
        size: GLASS_UNIFORM_FLOATS * 4,
        usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
      });
      state = { buffer, bindGroup: null };
      this.batchStates.set(batch, state);
    }
    if (!state.bindGroup) {
      state.bindGroup = this.device.createBindGroup({
        layout: this.layout,
        entries: [
          { binding: 0, resource: { buffer: state.buffer } },
          { binding: 1, resource: this.sceneView },
          { binding: 2, resource: this.sampler },
        ],
      });
    }
    return state;
  }

  /**
   * Ends the opaque pass, begins the pass that draws the glass and returns it, so the renderer draws its blended parts after
   * the glass, as WebGL2 draws its liquid pass between them. The returned pass has `frameBindGroup` bound as group 0 again.
   */
  follow(opaquePass, encoder, { resolveTarget, keepDepth, frameBindGroup, storeOp = 'discard' }) {
    opaquePass.end();
    const renderer = this.renderer;
    const depthStoreOp = keepDepth ? 'store' : 'discard';
    const timestampWrites = renderer.gpuTimer?.timestampWrites(false, !renderer.hdr);
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-glass-pass',
      colorAttachments: [{ view: renderer.msaaColorView, resolveTarget, loadOp: 'load', storeOp }],
      depthStencilAttachment: { view: renderer.msaaDepthView, depthLoadOp: 'load', depthStoreOp },
      timestampWrites,
    });
    this.drawCalls = 0;
    this.trianglesDrawn = 0;
    for (const batch of glassDrawOrder(this.glassBatches, renderer.view)) {
      const state = this.stateFor(batch);
      this.device.queue.writeBuffer(state.buffer, 0, packGlassUniforms(this.uniformScratch, batch.parts[0].material));
      pass.setPipeline(this.pipelineFor(batch));
      pass.setBindGroup(0, renderer.frameBindGroupFor(batch));
      pass.setBindGroup(1, batch.identityInstanceBindGroup);
      pass.setBindGroup(2, batch.materialBindGroup);
      pass.setBindGroup(3, state.bindGroup);
      drawIndexedGeometry(pass, batch, batch.instanceCount, 0, { withNormal: true, withUv: false });
      this.drawCalls += 1;
      this.trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
    }
    pass.setBindGroup(0, frameBindGroup);
    return pass;
  }

  dispose() {
    for (const state of this.batchStates.values()) state.buffer.destroy?.();
    this.batchStates.clear();
    this.sceneTexture?.destroy?.();
    this.sceneTexture = null;
  }
}
