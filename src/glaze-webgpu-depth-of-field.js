// Depth of field on the WebGPU Glaze renderer (#4361). The WGSL twin of `depthOfFieldFragment` in src/camera-effects.js: the same
// thin-lens blur circle, the same 32-tap golden-angle spiral with the same per-pixel rotation, the same reach test and the same
// focus fields, so a scene blurs the same on both backends. The renderer resolves the scene into a texture this module owns,
// then this pass reads that texture and the scene depth and writes the blurred frame where bloom and the post pass read it.
import { DEPTH_OF_FIELD_SAMPLES, MAXIMUM_BLUR_HEIGHT_FRACTION } from './depth-of-field-constants.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

// inverseViewProjection (16), eye and focus distance (4), forward and blur radius in pixels (4), resolution (4).
export const DEPTH_OF_FIELD_UNIFORM_FLOATS = 28;

/** True when the frame blurs: `effects` is the resolved effects of the frame, whose `depthOfField.blur` is 0 when the lens is off. */
export function isDepthOfFieldActive(effects) {
  return effects.depthOfField.blur > 0;
}

/**
 * The lens uniforms in the order the shader reads them. `blurPixels` is the largest circle in pixels: the blur setting times
 * MAXIMUM_BLUR_HEIGHT_FRACTION of the image height, as the WebGL2 stage computes it.
 */
export function packDepthOfFieldUniforms(target, { inverseViewProjection, eye, forward, focusDistance, blur, width, height }) {
  target.fill(0);
  target.set(inverseViewProjection, 0);
  target.set(eye, 16);
  target[19] = focusDistance;
  target.set(forward, 20);
  target[23] = blur * MAXIMUM_BLUR_HEIGHT_FRACTION * height;
  target[24] = width;
  target[25] = height;
  return target;
}

/**
 * The shader. Coordinates inside it follow WebGL2 (the origin at the bottom left, y up) so every line reads like the GLSL it
 * mirrors; only the two texture reads convert to WebGPU's top-down rows. `multisampled` picks the depth texture type that
 * matches the renderer's sample count.
 */
export function createWebGpuDepthOfFieldShader({ multisampled, reversedDepth = false }) {
  return `struct Lens {
  inverseViewProjection: mat4x4<f32>,
  eyeAndFocus: vec4<f32>,
  forwardAndBlur: vec4<f32>,
  resolution: vec4<f32>,
};
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
@group(0) @binding(2) var<uniform> lens: Lens;
@group(0) @binding(3) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
${FULLSCREEN_TRIANGLE_WGSL}
fn pixelRotation(glPixel: vec2<f32>) -> f32 {
  return 6.2831853 * fract(52.9829189 * fract(dot(glPixel, vec2<f32>(0.06711056, 0.00583715))));
}

// WebGL2 reads the depth with a nearest filter and clamps to the edge texel.
fn depthAt(coordinate: vec2<f32>) -> f32 {
  let size = vec2<i32>(lens.resolution.xy);
  let texel = clamp(vec2<i32>(floor(coordinate * lens.resolution.xy)), vec2<i32>(0), size - vec2<i32>(1));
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

fn worldPointAt(coordinate: vec2<f32>) -> vec3<f32> {
  let depth = depthAt(coordinate);
  let point = lens.inverseViewProjection * vec4<f32>(coordinate * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return point.xyz / point.w;
}

fn sourceAt(coordinate: vec2<f32>) -> vec4<f32> {
  return textureSampleLevel(sourceTexture, sourceSampler, vec2<f32>(coordinate.x, 1.0 - coordinate.y), 0.0);
}

fn blurRadius(coordinate: vec2<f32>) -> f32 {
  let distanceAlongView = max(dot(worldPointAt(coordinate) - lens.eyeAndFocus.xyz, lens.forwardAndBlur.xyz), 0.001);
  // Thin-lens shape: zero at the focus plane, rising toward one for very near and very far surfaces.
  return lens.forwardAndBlur.w * clamp(abs(distanceAlongView - lens.eyeAndFocus.w) / distanceAlongView, 0.0, 1.0);
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let coordinate = vec2<f32>(input.textureCoordinate.x, 1.0 - input.textureCoordinate.y);
  let glPixel = vec2<f32>(input.clipPosition.x, lens.resolution.y - input.clipPosition.y);
  let centerRadius = blurRadius(coordinate);
  let center = sourceAt(coordinate);
  if (centerRadius < 0.5) {
    return center;
  }
  let rotation = pixelRotation(glPixel);
  var sum = center;
  var weightSum = 1.0;
  for (var index = 0; index < ${DEPTH_OF_FIELD_SAMPLES}; index++) {
    let ring = sqrt((f32(index) + 0.5) / ${DEPTH_OF_FIELD_SAMPLES}.0);
    let angle = f32(index) * 2.3999632 + rotation;
    let offsetPixels = vec2<f32>(cos(angle), sin(angle)) * ring * centerRadius;
    let sampleCoordinate = coordinate + offsetPixels / lens.resolution.xy;
    // A sample only spreads onto this pixel when its own circle reaches it, so sharp foreground does not bleed.
    let reach = clamp(blurRadius(sampleCoordinate) - length(offsetPixels) + 1.0, 0.0, 1.0);
    sum += sourceAt(sampleCoordinate) * reach;
    weightSum += reach;
  }
  return sum / weightSum;
}`;
}

/** The depth of field pass of one renderer. Made on the first frame that blurs, so a scene without it pays nothing. */
export class WebGpuDepthOfField {
  constructor(device, { sampler, depthView, samples, width, height, colorFormat, bytesPerPixel, reversedDepth = false }) {
    this.device = device;
    this.bytesPerPixel = bytesPerPixel;
    this.width = width;
    this.height = height;
    const usage = gpuTextureUsageFlags();
    const stage = gpuShaderStageFlags();
    const multisampled = samples > 1;
    this.sceneTexture = device.createTexture({
      label: 'glaze-webgpu-depth-of-field-scene',
      size: [width, height, 1],
      format: colorFormat,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.sceneView = this.sceneTexture.createView();
    this.uniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-depth-of-field-uniforms',
      size: DEPTH_OF_FIELD_UNIFORM_FLOATS * 4,
      usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
    });
    const layout = device.createBindGroupLayout({
      label: 'glaze-webgpu-depth-of-field-layout',
      entries: [
        { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 3, visibility: stage.FRAGMENT, texture: { sampleType: 'depth', multisampled } },
      ],
    });
    const module = device.createShaderModule({ label: 'glaze-webgpu-depth-of-field', code: createWebGpuDepthOfFieldShader({ multisampled, reversedDepth }) });
    this.pipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-depth-of-field-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-depth-of-field-bind-group',
      layout,
      entries: [
        { binding: 0, resource: this.sceneView },
        { binding: 1, resource: sampler },
        { binding: 2, resource: { buffer: this.uniformBuffer } },
        { binding: 3, resource: depthView },
      ],
    });
    this.uniformScratch = new Float32Array(DEPTH_OF_FIELD_UNIFORM_FLOATS);
  }

  /** Blurs the resolved scene into `outputView`; `lens` is what `packDepthOfFieldUniforms` takes without the size. Returns the passes recorded. */
  record(encoder, outputView, lens) {
    this.device.queue.writeBuffer(this.uniformBuffer, 0, packDepthOfFieldUniforms(this.uniformScratch, { ...lens, width: this.width, height: this.height }));
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-depth-of-field-pass',
      colorAttachments: [{ view: outputView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    return 1;
  }

  byteLength() {
    return this.width * this.height * this.bytesPerPixel;
  }

  dispose() {
    this.sceneTexture.destroy?.();
    this.uniformBuffer.destroy?.();
  }
}
