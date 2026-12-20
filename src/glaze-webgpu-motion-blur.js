// Camera motion blur on the WebGPU Glaze renderer (#4361). The WGSL twin of `motionBlurFragment` in src/camera-effects.js: every pixel
// finds its world point from the scene depth, projects it with the camera of an earlier instant (`frame.previousCamera`) and
// smears along the screen difference with the same 16 taps, the same per-pixel jitter and the same streak limit. The renderer
// resolves the scene (or the depth of field result) into a texture this module owns, and this pass writes the frame where
// ambient occlusion, bloom and the post pass read it.
import { mat4 } from 'gl-matrix';
import { applyProjection, requireNonDegenerateView } from './camera.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { MAXIMUM_STREAK, MOTION_BLUR_SAMPLES } from './motion-blur-constants.js';

// inverseViewProjection (16), previousViewProjection (16), resolution (4).
export const MOTION_BLUR_UNIFORM_FLOATS = 36;

/**
 * True when the frame smears: a shutter above zero and a camera to compare with. A frame without `previousCamera` has no known
 * motion and passes through, and a frame that carries `objectMotion` belongs to the object stage, so the two never stack (WebGL2 rule).
 */
export function isMotionBlurActive(effects, frame) {
  return effects.motionBlur.shutter > 0 && Boolean(frame.previousCamera) && !frame.objectMotion;
}

/** The view projection of `frame.previousCamera`. It only replaces what it names (eye, target, up, lens), so a partial camera works, as on WebGL2. */
export function previousViewProjectionOf(frame, aspect, world) {
  const previous = { ...frame, ...frame.previousCamera };
  const projection = applyProjection(mat4.create(), previous, aspect, { world });
  const lookView = { eye: previous.eye, target: previous.target ?? [0, 1.2, 0], up: previous.up ?? [0, 1, 0] };
  requireNonDegenerateView(lookView, 'previousCamera');
  const view = mat4.lookAt(mat4.create(), lookView.eye, lookView.target, lookView.up);
  return mat4.multiply(mat4.create(), projection, view);
}

/** The uniforms in the order the shader reads them. */
export function packMotionBlurUniforms(target, { inverseViewProjection, previousViewProjection, width, height }) {
  target.fill(0);
  target.set(inverseViewProjection, 0);
  target.set(previousViewProjection, 16);
  target[32] = width;
  target[33] = height;
  return target;
}

/**
 * The shader. Coordinates inside it follow WebGL2 (the origin at the bottom left, y up) so every line reads like the GLSL it
 * mirrors; only the texture reads convert to WebGPU's top-down rows. The depth read is the nearest sample of a multisampled
 * texture, as the depth of field pass reads it.
 */
export function createWebGpuMotionBlurShader({ multisampled, reversedDepth = false }) {
  return `struct Blur {
  inverseViewProjection: mat4x4<f32>,
  previousViewProjection: mat4x4<f32>,
  resolution: vec4<f32>,
};
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
@group(0) @binding(2) var<uniform> blur: Blur;
@group(0) @binding(3) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
${FULLSCREEN_TRIANGLE_WGSL}
fn pixelRotation(glPixel: vec2<f32>) -> f32 {
  return 6.2831853 * fract(52.9829189 * fract(dot(glPixel, vec2<f32>(0.06711056, 0.00583715))));
}

// WebGL2 reads the depth with a nearest filter and clamps to the edge texel.
fn depthAt(coordinate: vec2<f32>) -> f32 {
  let size = vec2<i32>(blur.resolution.xy);
  let texel = clamp(vec2<i32>(floor(coordinate * blur.resolution.xy)), vec2<i32>(0), size - vec2<i32>(1));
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
  let point = blur.inverseViewProjection * vec4<f32>(coordinate * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return point.xyz / point.w;
}

fn sourceAt(coordinate: vec2<f32>) -> vec4<f32> {
  return textureSampleLevel(sourceTexture, sourceSampler, vec2<f32>(coordinate.x, 1.0 - coordinate.y), 0.0);
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let coordinate = vec2<f32>(input.textureCoordinate.x, 1.0 - input.textureCoordinate.y);
  let glPixel = vec2<f32>(input.clipPosition.x, blur.resolution.y - input.clipPosition.y);
  let world = worldPointAt(coordinate);
  let previousClip = blur.previousViewProjection * vec4<f32>(world, 1.0);
  var velocity = vec2<f32>(0.0);
  if (previousClip.w > 0.0) {
    velocity = (previousClip.xy / previousClip.w * 0.5 + 0.5) - coordinate;
  }
  let streak = length(velocity);
  if (streak > ${MAXIMUM_STREAK}) {
    velocity *= ${MAXIMUM_STREAK} / streak;
  }
  if (length(velocity * blur.resolution.xy) < 0.5) {
    return sourceAt(coordinate);
  }
  let jitter = pixelRotation(glPixel) / 6.2831853;
  var sum = vec4<f32>(0.0);
  for (var index = 0; index < ${MOTION_BLUR_SAMPLES}; index++) {
    let along = (f32(index) + jitter) / ${MOTION_BLUR_SAMPLES}.0;
    sum += sourceAt(coordinate + velocity * along);
  }
  return sum / ${MOTION_BLUR_SAMPLES}.0;
}`;
}

/** The motion blur pass of one renderer. Made on the first frame that smears, so a scene without it pays nothing. */
export class WebGpuMotionBlur {
  constructor(device, { sampler, depthView, samples, width, height, colorFormat, bytesPerPixel, reversedDepth = false }) {
    this.device = device;
    this.bytesPerPixel = bytesPerPixel;
    this.width = width;
    this.height = height;
    const usage = gpuTextureUsageFlags();
    const stage = gpuShaderStageFlags();
    const multisampled = samples > 1;
    this.sceneTexture = device.createTexture({
      label: 'glaze-webgpu-motion-blur-scene',
      size: [width, height, 1],
      format: colorFormat,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.sceneView = this.sceneTexture.createView();
    this.uniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-motion-blur-uniforms',
      size: MOTION_BLUR_UNIFORM_FLOATS * 4,
      usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
    });
    const layout = device.createBindGroupLayout({
      label: 'glaze-webgpu-motion-blur-layout',
      entries: [
        { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 3, visibility: stage.FRAGMENT, texture: { sampleType: 'depth', multisampled } },
      ],
    });
    const module = device.createShaderModule({ label: 'glaze-webgpu-motion-blur', code: createWebGpuMotionBlurShader({ multisampled, reversedDepth }) });
    this.pipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-motion-blur-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-motion-blur-bind-group',
      layout,
      entries: [
        { binding: 0, resource: this.sceneView },
        { binding: 1, resource: sampler },
        { binding: 2, resource: { buffer: this.uniformBuffer } },
        { binding: 3, resource: depthView },
      ],
    });
    this.uniformScratch = new Float32Array(MOTION_BLUR_UNIFORM_FLOATS);
  }

  /** Smears the scene held in `sceneView` into `outputView`; `camera` is what `packMotionBlurUniforms` takes without the size. Returns the passes recorded. */
  record(encoder, outputView, camera) {
    this.device.queue.writeBuffer(this.uniformBuffer, 0, packMotionBlurUniforms(this.uniformScratch, { ...camera, width: this.width, height: this.height }));
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-motion-blur-pass',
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
