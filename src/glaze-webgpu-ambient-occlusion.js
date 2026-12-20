// Ambient occlusion on the WebGPU Glaze renderer (#4361). The WGSL twin of `ambientOcclusionFragment` in src/ambient-occlusion.js: the
// same 12 golden-angle taps, the same view-space position from the depth, the same derivative normal and the same falloff, written
// to the same half-resolution one-channel target. The post pass reads that target (src/glaze-webgpu-shaders.js) and applies it the
// way the WebGL2 post pass does, so a scene shades alike on both backends.
import { AMBIENT_OCCLUSION_SAMPLES } from './ambient-occlusion.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

// inverse projection (16), then radius, projection scale, aspect and the orthographic switch (4), then the depth size and the target size (4).
export const AMBIENT_OCCLUSION_UNIFORM_FLOATS = 24;
export const AMBIENT_OCCLUSION_FORMAT = 'r8unorm';

/** True when the frame draws occlusion: `effects` is the resolved effects of the frame. */
export function isAmbientOcclusionActive(effects) {
  return effects.ambientOcclusion > 0;
}

/** The size of the occlusion target: half the frame, rounded up, as the WebGL2 target is. */
export function ambientOcclusionTargetSize(width, height) {
  return { width: Math.max(1, Math.ceil(width / 2)), height: Math.max(1, Math.ceil(height / 2)) };
}

/**
 * The uniforms in the order the shader reads them. `inverseProjection` is the inverse of the projection alone, so the positions
 * the shader rebuilds are in view space, as WebGL2 builds them.
 */
export function packAmbientOcclusionUniforms(target, { inverseProjection, radius, projectionScale, aspect, orthographic, depthWidth, depthHeight }) {
  const size = ambientOcclusionTargetSize(depthWidth, depthHeight);
  target.fill(0);
  target.set(inverseProjection, 0);
  target[16] = radius;
  target[17] = projectionScale;
  target[18] = aspect;
  target[19] = orthographic ? 1 : 0;
  target[20] = depthWidth;
  target[21] = depthHeight;
  target[22] = size.width;
  target[23] = size.height;
  return target;
}

/**
 * The shader. Coordinates follow WebGL2 (the origin at the bottom left, y up) so each line reads like the GLSL it mirrors; the depth
 * read and the derivative convert to WebGPU's top-down rows. `multisampled` picks the depth texture type that matches the renderer's samples.
 */
export function createWebGpuAmbientOcclusionShader({ multisampled, reversedDepth = false }) {
  return `struct Occlusion {
  inverseProjection: mat4x4<f32>,
  parameters: vec4<f32>,
  sizes: vec4<f32>,
};
@group(0) @binding(0) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(0) @binding(1) var<uniform> occlusion: Occlusion;
${FULLSCREEN_TRIANGLE_WGSL}
// WebGL2 reads the resolved depth, one value per pixel; a multisampled depth keeps the nearest sample so a silhouette does not speckle.
fn depthAt(texel: vec2<i32>, size: vec2<i32>) -> f32 {
  let pixel = vec2<i32>(texel.x, size.y - 1 - texel.y);
${multisampled
  ? (reversedDepth
    ? `  var nearest = 0.0;
  for (var index = 0u; index < textureNumSamples(sceneDepth); index++) {
    nearest = max(nearest, textureLoad(sceneDepth, pixel, i32(index)));
  }
  return 1.0 - nearest;`
    : `  var nearest = 1.0;
  for (var index = 0u; index < textureNumSamples(sceneDepth); index++) {
    nearest = min(nearest, textureLoad(sceneDepth, pixel, i32(index)));
  }
  return nearest;`)
  : (reversedDepth ? '  return 1.0 - textureLoad(sceneDepth, pixel, 0);' : '  return textureLoad(sceneDepth, pixel, 0);')}
}

// The view-space position at the centre of the texel the depth was read from, and that depth in w.
fn texelPosition(uv: vec2<f32>) -> vec4<f32> {
  let size = occlusion.sizes.xy;
  let texel = vec2<i32>(clamp(uv, vec2<f32>(0.0), vec2<f32>(0.9999)) * size);
  let depth = depthAt(texel, vec2<i32>(size));
  let point = occlusion.inverseProjection * vec4<f32>((vec2<f32>(texel) + 0.5) / size * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return vec4<f32>(point.xyz / point.w, depth);
}

fn interleavedNoise(pixel: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(pixel, vec2<f32>(0.06711056, 0.00583715))));
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let radius = occlusion.parameters.x;
  let projectionScale = occlusion.parameters.y;
  let aspect = occlusion.parameters.z;
  let orthographic = occlusion.parameters.w;
  let textureCoordinate = vec2<f32>(input.textureCoordinate.x, 1.0 - input.textureCoordinate.y);
  let center = texelPosition(textureCoordinate);
  let position = center.xyz;
  // The derivatives are taken before the sky test so every pixel reaches them; WebGPU rows run down, so the y derivative changes sign.
  let slope = cross(dpdx(position), -dpdy(position));
  if (center.w >= 1.0) {
    return vec4<f32>(1.0);
  }
  var normal = normalize(slope);
  if (orthographic < 0.5 && dot(normal, position) > 0.0) {
    normal = -normal;
  }
  let screenRadius = min(radius * projectionScale / select(length(position), 1.0, orthographic > 0.5), 0.25);
  let glPixel = vec2<f32>(input.clipPosition.x, occlusion.sizes.w - input.clipPosition.y);
  let rotation = interleavedNoise(glPixel) * 6.2831853;
  var total = 0.0;
  for (var index = 0; index < ${AMBIENT_OCCLUSION_SAMPLES}; index++) {
    let fraction = (f32(index) + 0.5) / ${AMBIENT_OCCLUSION_SAMPLES}.0;
    let angle = rotation + f32(index) * 2.3999632;
    let offset = vec2<f32>(cos(angle), sin(angle)) * sqrt(fraction) * screenRadius;
    let sampleUv = textureCoordinate + vec2<f32>(offset.x / aspect, offset.y);
    let neighbour = texelPosition(sampleUv);
    if (neighbour.w >= 1.0) {
      continue;
    }
    let toSample = neighbour.xyz - position;
    let sampleDistance = length(toSample);
    let falloff = 1.0 - clamp(sampleDistance / (radius * 1.5), 0.0, 1.0);
    total += max(dot(normal, toSample) / max(sampleDistance, 0.0001) - 0.15, 0.0) * falloff;
  }
  let visibility = clamp(1.0 - 2.5 * total / ${AMBIENT_OCCLUSION_SAMPLES}.0, 0.0, 1.0);
  return vec4<f32>(vec3<f32>(visibility), 1.0);
}`;
}

/** The occlusion pass of one renderer. Made on the first frame that asks for occlusion, so a scene without it pays nothing. */
export class WebGpuAmbientOcclusion {
  constructor(device, { depthView, samples, width, height, reversedDepth = false }) {
    this.device = device;
    this.depthWidth = width;
    this.depthHeight = height;
    const size = ambientOcclusionTargetSize(width, height);
    const usage = gpuTextureUsageFlags();
    const stage = gpuShaderStageFlags();
    const multisampled = samples > 1;
    this.texelWidth = 1 / size.width;
    this.texelHeight = 1 / size.height;
    this.targetWidth = size.width;
    this.targetHeight = size.height;
    this.texture = device.createTexture({
      label: 'glaze-webgpu-ambient-occlusion',
      size: [size.width, size.height, 1],
      format: AMBIENT_OCCLUSION_FORMAT,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.view = this.texture.createView();
    this.uniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-ambient-occlusion-uniforms',
      size: AMBIENT_OCCLUSION_UNIFORM_FLOATS * 4,
      usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
    });
    const layout = device.createBindGroupLayout({
      label: 'glaze-webgpu-ambient-occlusion-layout',
      entries: [
        { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'depth', multisampled } },
        { binding: 1, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const module = device.createShaderModule({ label: 'glaze-webgpu-ambient-occlusion', code: createWebGpuAmbientOcclusionShader({ multisampled, reversedDepth }) });
    this.pipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-ambient-occlusion-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: AMBIENT_OCCLUSION_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-ambient-occlusion-bind-group',
      layout,
      entries: [{ binding: 0, resource: depthView }, { binding: 1, resource: { buffer: this.uniformBuffer } }],
    });
    this.uniformScratch = new Float32Array(AMBIENT_OCCLUSION_UNIFORM_FLOATS);
  }

  /** Writes the visibility of every half-resolution pixel; `scene` is what `packAmbientOcclusionUniforms` takes without the size. Returns the passes recorded. */
  record(encoder, scene) {
    this.device.queue.writeBuffer(this.uniformBuffer, 0, packAmbientOcclusionUniforms(this.uniformScratch, { ...scene, depthWidth: this.depthWidth, depthHeight: this.depthHeight }));
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-ambient-occlusion-pass',
      colorAttachments: [{ view: this.view, clearValue: { r: 1, g: 1, b: 1, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    return 1;
  }

  byteLength() {
    return this.targetWidth * this.targetHeight;
  }

  dispose() {
    this.texture.destroy?.();
    this.uniformBuffer.destroy?.();
  }
}
