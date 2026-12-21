// The WebGPU side of bloom and the colour grade (#4361). The WebGL2 post pass lives in src/post.js and src/bloom-pyramid.js;
// these functions keep the same thresholds, mip chain, curves and order so both backends draw the same pixels.
import { isBloomActive, isDitherActive } from './effects.js';
import { ambientOcclusionTargetSize, isAmbientOcclusionActive } from './glaze-webgpu-ambient-occlusion.js';
import { isDepthOfFieldActive } from './glaze-webgpu-depth-of-field.js';
import { bloomMipDimensions, bloomPyramidPlan } from './bloom-pyramid-plan.js';
import { BLOOM_PASS_MODES, BLOOM_PASS_UNIFORM_FLOATS, createWebGpuBloomShader } from './glaze-webgpu-bloom-shader.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

// Floats 0 to 11 are written every frame. Floats 12 to 15 hold the occlusion strength and its texel size (#4361). Float 16 is the
// exposure scale: 1 unless the auto exposure pass copies its result over it. Floats 17 to 19 carry monochrome, fade and hue preservation.
export const POST_UNIFORM_FLOATS = 20;
export const POST_UNIFORM_BYTES = POST_UNIFORM_FLOATS * 4;
export const AUTO_EXPOSURE_SCALE_OFFSET = 16 * 4;
const BLOOM_FORMAT = 'rgba16float';
// WebGL2 turns the output dither on by itself for a wide bloom, because a wide soft glow bands on 8 bits (src/renderer.js postStepsOf).
const BLOOM_DITHER_RADIUS = 1.5;

/** True when the frame needs more than the plain tone map: depth of field, occlusion, bloom, a grade, a look, linear output, a vignette, grain or dither. All of them read the HDR frame. */
export function webGpuPostEffectsActive(effects, frame = {}, { hasLook = false } = {}) {
  return Boolean(frame.fade || frame.monochrome || frame.cinematic || frame.linearOutput || hasLook)
    || isDepthOfFieldActive(effects) || isAmbientOcclusionActive(effects) || isBloomActive(effects) || isDitherActive(effects)
    || effects.saturation !== 1 || effects.contrast !== 1 || effects.temperature !== 0 || effects.vignette !== 0 || effects.grain !== 0;
}

export function webGpuDitherActive(effects) {
  return isDitherActive(effects) || (isBloomActive(effects) && effects.bloom.radius > BLOOM_DITHER_RADIUS);
}

/** The post pass uniforms: resolution plus look and linear flags, then the grade (saturation, contrast, temperature, vignette), then grain, bloom strength, time and the dither switch, then the occlusion strength and its texel size. */
export function packPostUniforms(target, { width, height, effects, time = 0, frame = {}, hasLook = false, linearOutput = false, skipPreVolumeEffects = false }) {
  target[0] = width;
  target[1] = height;
  target[2] = hasLook ? 1 : 0;
  target[3] = linearOutput ? 1 : 0;
  target[4] = effects.saturation;
  target[5] = effects.contrast;
  target[6] = effects.temperature;
  target[7] = effects.vignette + (frame.cinematic ? 0.20 : 0);
  target[8] = effects.grain + (frame.cinematic ? 0.018 : 0);
  target[9] = isBloomActive(effects) ? effects.bloom.strength : 0;
  target[10] = time;
  target[11] = webGpuDitherActive(effects) ? 1 : 0;
  const occlusionTarget = ambientOcclusionTargetSize(width, height);
  target[12] = isAmbientOcclusionActive(effects) ? effects.ambientOcclusion : 0;
  target[13] = 1 / occlusionTarget.width;
  target[14] = 1 / occlusionTarget.height;
  target[15] = skipPreVolumeEffects ? 1 : 0;
  target[16] = 1;
  target[17] = frame.monochrome ?? 0;
  target[18] = frame.fade ?? 0;
  target[19] = isBloomActive(effects) && effects.bloom.keepHue ? 1 : 0;
  return target;
}

export function packBloomPassUniforms(target, { texelWidth, texelHeight, threshold, passMode, mixWeight }) {
  target.fill(0);
  target[0] = texelWidth;
  target[1] = texelHeight;
  target[2] = threshold;
  target[3] = passMode;
  target[4] = mixWeight;
  return target;
}

export function createBloomBindGroupLayout(device) {
  const stage = gpuShaderStageFlags();
  return device.createBindGroupLayout({
    label: 'glaze-webgpu-bloom-layout',
    entries: [
      { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
}

function createBloomPipeline(device, layout, module, blended) {
  return device.createRenderPipeline({
    label: blended ? 'glaze-webgpu-bloom-upsample' : 'glaze-webgpu-bloom-downsample',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: {
      module,
      entryPoint: 'fragmentMain',
      targets: [{
        format: BLOOM_FORMAT,
        ...(blended ? { blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        } } : {}),
      }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
}

/** The bloom mip chain of one renderer: half-resolution targets, one uniform buffer and bind group per pass. */
export class WebGpuBloomChain {
  constructor(device, { sampler, sourceView, width, height }) {
    this.device = device;
    this.sourceWidth = width;
    this.sourceHeight = height;
    const usage = gpuTextureUsageFlags();
    const bufferUsage = gpuBufferUsageFlags();
    const layout = createBloomBindGroupLayout(device);
    const module = device.createShaderModule({ label: 'glaze-webgpu-bloom', code: createWebGpuBloomShader() });
    this.downsamplePipeline = createBloomPipeline(device, layout, module, false);
    this.upsamplePipeline = createBloomPipeline(device, layout, module, true);
    this.levels = bloomMipDimensions(Math.ceil(width / 2), Math.ceil(height / 2)).map(({ width: levelWidth, height: levelHeight }, level) => {
      const texture = device.createTexture({
        label: `glaze-webgpu-bloom-${level}`,
        size: [levelWidth, levelHeight, 1],
        format: BLOOM_FORMAT,
        usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
      });
      return { texture, view: texture.createView(), width: levelWidth, height: levelHeight };
    });
    const makePass = (label, view) => {
      const buffer = device.createBuffer({ label, size: BLOOM_PASS_UNIFORM_FLOATS * 4, usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST });
      const bindGroup = device.createBindGroup({
        label,
        layout,
        entries: [{ binding: 0, resource: view }, { binding: 1, resource: sampler }, { binding: 2, resource: { buffer } }],
      });
      return { buffer, bindGroup };
    };
    this.downsamples = this.levels.map((_, level) => makePass(`glaze-webgpu-bloom-down-${level}`, level === 0 ? sourceView : this.levels[level - 1].view));
    this.upsamples = this.levels.slice(0, -1).map((_, level) => makePass(`glaze-webgpu-bloom-up-${level}`, this.levels[level + 1].view));
    this.uniformScratch = new Float32Array(BLOOM_PASS_UNIFORM_FLOATS);
  }

  /** The texture the post pass adds: the largest level, which holds the whole pyramid after `record`. */
  get resultView() {
    return this.levels[0].view;
  }

  runPass(encoder, level, pass, pipeline, loadOp) {
    const target = this.levels[level];
    const renderPass = encoder.beginRenderPass({
      label: `glaze-webgpu-bloom-pass-${level}`,
      colorAttachments: [{ view: target.view, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp, storeOp: 'store' }],
    });
    renderPass.setPipeline(pipeline);
    renderPass.setBindGroup(0, pass.bindGroup);
    renderPass.draw(3);
    renderPass.end();
  }

  /** Records the extract, downsample and upsample passes for `bloom` ({ threshold, radius }); returns how many passes it recorded. */
  record(encoder, bloom) {
    const { activeLevels, upsampleWeights } = bloomPyramidPlan(this.levels.length, bloom.radius);
    for (let level = 0; level < activeLevels; level++) {
      const input = level === 0 ? { width: this.sourceWidth, height: this.sourceHeight } : this.levels[level - 1];
      this.device.queue.writeBuffer(this.downsamples[level].buffer, 0, packBloomPassUniforms(this.uniformScratch, {
        texelWidth: 1 / input.width,
        texelHeight: 1 / input.height,
        threshold: bloom.threshold,
        passMode: level === 0 ? BLOOM_PASS_MODES.extract : BLOOM_PASS_MODES.downsample,
        mixWeight: 1,
      }));
      this.runPass(encoder, level, this.downsamples[level], this.downsamplePipeline, 'clear');
    }
    for (const { level, mixWeight } of upsampleWeights) {
      const source = this.levels[level + 1];
      this.device.queue.writeBuffer(this.upsamples[level].buffer, 0, packBloomPassUniforms(this.uniformScratch, {
        texelWidth: 1 / source.width,
        texelHeight: 1 / source.height,
        threshold: bloom.threshold,
        passMode: BLOOM_PASS_MODES.upsample,
        mixWeight,
      }));
      this.runPass(encoder, level, this.upsamples[level], this.upsamplePipeline, 'load');
    }
    return activeLevels + upsampleWeights.length;
  }

  byteLength() {
    return this.levels.reduce((total, level) => total + level.width * level.height * 8, 0);
  }

  dispose() {
    for (const level of this.levels) level.texture.destroy?.();
    for (const pass of [...this.downsamples, ...this.upsamples]) pass.buffer.destroy?.();
  }
}
