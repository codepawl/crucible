// WebGPU rain renderer: camera-local falling streaks, ground splashes and paired wetness (#4363).
// Matches src/rain.js math, seed buffers, blend state, loop motion and light tinting.
import { createBufferWithData, gpuBufferUsageFlags, gpuShaderStageFlags } from './glaze-webgpu-resources.js';
import { createWebGpuRainSplashShader, createWebGpuRainStreakShader } from './glaze-webgpu-rain-wgsl.js';
import { generateRainSeedData, generateSplashSeedData, resolveRainConfig, sampleRainIntensity } from './rain-config.js';
import { RAIN_SPLASH_RATE, loopRainMotion, loopSecondsOf } from './seamless-loop.js';

const QUAD_CORNERS = new Float32Array([-0.5, 0, 0.5, 0, -0.5, 1, 0.5, 1]);
const SPLASH_CORNERS = new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]);
const QUAD_INDICES = new Uint16Array([0, 1, 2, 2, 1, 3]);

const STREAK_UNIFORM_FLOATS = 36;
const STREAK_UNIFORM_BYTES = STREAK_UNIFORM_FLOATS * 4;
const SPLASH_UNIFORM_FLOATS = 32;
const SPLASH_UNIFORM_BYTES = SPLASH_UNIFORM_FLOATS * 4;

// Straight alpha blend matching context.blendFuncSeparate(SRC_ALPHA, ONE_MINUS_SRC_ALPHA, ONE, ONE_MINUS_SRC_ALPHA).
const RAIN_BLEND = Object.freeze({
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
});

const CORNER_VERTEX_LAYOUT = Object.freeze({
  arrayStride: 8,
  stepMode: 'vertex',
  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
});

const STREAK_INSTANCE_LAYOUT = Object.freeze({
  arrayStride: 16,
  stepMode: 'instance',
  attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x4' }],
});

const SPLASH_INSTANCE_LAYOUT = Object.freeze({
  arrayStride: 12,
  stepMode: 'instance',
  attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }],
});

/**
 * Resolves the rain state for one frame and pairs `rain.wetness` onto `environment.wetness` when unset.
 * Returns `{ rain, intensity }` when streaks or splashes should draw, or null when dry or zero-intensity.
 */
export function prepareWebGpuRainFrame(frame, environment) {
  const rain = resolveRainConfig(frame?.rain ?? environment?.rain);
  if (!rain) return null;
  const intensity = sampleRainIntensity(rain, frame?.time ?? 0);
  if (rain.wetness !== null && environment.wetness === undefined) {
    environment.wetness = Math.max(0, Math.min(1, rain.wetness * intensity));
  }
  return intensity > 0 ? { rain, intensity } : null;
}

/** Lazily-allocated WebGPU pipelines and seed buffers for rain streaks and splashes. */
export class WebGpuRain {
  constructor(renderer) {
    this.renderer = renderer;
    this.device = renderer.device;
    this.uniformLayout = null;
    this.pipelineLayout = null;
    this.indexBuffer = null;

    this.streakQuadBuffer = null;
    this.streakUniformBuffer = null;
    this.streakBindGroup = null;
    this.streakInstanceBuffer = null;
    this.streakUniformData = new Float32Array(STREAK_UNIFORM_FLOATS);
    this.uploadedDensity = -1;
    this.uploadedSeed = null;
    this.streakPipelines = new Map();

    this.splashQuadBuffer = null;
    this.splashUniformBuffer = null;
    this.splashBindGroup = null;
    this.splashInstanceBuffer = null;
    this.splashUniformData = new Float32Array(SPLASH_UNIFORM_FLOATS);
    this.uploadedSplashCount = -1;
    this.uploadedSplashSeed = null;
    this.splashPipelines = new Map();
  }

  ensureSharedLayout() {
    if (this.uniformLayout) return;
    const stage = gpuShaderStageFlags();
    this.uniformLayout = this.device.createBindGroupLayout({
      label: 'glaze-webgpu-rain-uniform-layout',
      entries: [{ binding: 0, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    this.pipelineLayout = this.device.createPipelineLayout({
      label: 'glaze-webgpu-rain-pipeline-layout',
      bindGroupLayouts: [this.uniformLayout],
    });
    this.indexBuffer = createBufferWithData(this.device, QUAD_INDICES, gpuBufferUsageFlags().INDEX, 'glaze-webgpu-rain-indices');
  }

  ensureStreakResources(density, seed) {
    this.ensureSharedLayout();
    const usage = gpuBufferUsageFlags();
    if (!this.streakQuadBuffer) {
      this.streakQuadBuffer = createBufferWithData(this.device, QUAD_CORNERS, usage.VERTEX, 'glaze-webgpu-rain-streak-quad');
      this.streakUniformBuffer = this.device.createBuffer({
        label: 'glaze-webgpu-rain-streak-uniforms',
        size: STREAK_UNIFORM_BYTES,
        usage: usage.UNIFORM | usage.COPY_DST,
      });
      this.streakBindGroup = this.device.createBindGroup({
        label: 'glaze-webgpu-rain-streak-bind-group',
        layout: this.uniformLayout,
        entries: [{ binding: 0, resource: { buffer: this.streakUniformBuffer } }],
      });
    }
    if (this.uploadedDensity !== density || this.uploadedSeed !== seed) {
      this.streakInstanceBuffer?.destroy?.();
      this.streakInstanceBuffer = createBufferWithData(this.device, generateRainSeedData(density, seed), usage.VERTEX, 'glaze-webgpu-rain-streak-seeds');
      this.uploadedDensity = density;
      this.uploadedSeed = seed;
    }
  }

  ensureSplashResources(splashCount, seed) {
    this.ensureSharedLayout();
    const usage = gpuBufferUsageFlags();
    if (!this.splashQuadBuffer) {
      this.splashQuadBuffer = createBufferWithData(this.device, SPLASH_CORNERS, usage.VERTEX, 'glaze-webgpu-rain-splash-quad');
      this.splashUniformBuffer = this.device.createBuffer({
        label: 'glaze-webgpu-rain-splash-uniforms',
        size: SPLASH_UNIFORM_BYTES,
        usage: usage.UNIFORM | usage.COPY_DST,
      });
      this.splashBindGroup = this.device.createBindGroup({
        label: 'glaze-webgpu-rain-splash-bind-group',
        layout: this.uniformLayout,
        entries: [{ binding: 0, resource: { buffer: this.splashUniformBuffer } }],
      });
    }
    if (this.uploadedSplashCount !== splashCount || this.uploadedSplashSeed !== seed) {
      this.splashInstanceBuffer?.destroy?.();
      this.splashInstanceBuffer = createBufferWithData(this.device, generateSplashSeedData(splashCount, seed), usage.VERTEX, 'glaze-webgpu-rain-splash-seeds');
      this.uploadedSplashCount = splashCount;
      this.uploadedSplashSeed = seed;
    }
  }

  pipelineKey() {
    const renderer = this.renderer;
    return `${renderer.colorFormat}:${renderer.depthFormat}:${renderer.samples}:${renderer.reversedDepth ? 1 : 0}`;
  }

  createRainPipeline(label, code, instanceLayout) {
    const renderer = this.renderer;
    const module = this.device.createShaderModule({ label, code });
    return this.device.createRenderPipeline({
      label,
      layout: this.pipelineLayout,
      vertex: { module, entryPoint: 'vertexMain', buffers: [CORNER_VERTEX_LAYOUT, instanceLayout] },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: renderer.colorFormat, blend: RAIN_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: renderer.depthFormat,
        depthWriteEnabled: false,
        depthCompare: renderer.reversedDepth ? 'greater' : 'less',
      },
      multisample: { count: renderer.samples },
    });
  }

  streakPipeline() {
    const key = this.pipelineKey();
    let pipeline = this.streakPipelines.get(key);
    if (!pipeline) {
      pipeline = this.createRainPipeline('glaze-webgpu-rain-streaks', createWebGpuRainStreakShader({ reversedDepth: this.renderer.reversedDepth }), STREAK_INSTANCE_LAYOUT);
      this.streakPipelines.set(key, pipeline);
    }
    return pipeline;
  }

  splashPipeline() {
    const key = this.pipelineKey();
    let pipeline = this.splashPipelines.get(key);
    if (!pipeline) {
      pipeline = this.createRainPipeline('glaze-webgpu-rain-splashes', createWebGpuRainSplashShader({ reversedDepth: this.renderer.reversedDepth }), SPLASH_INSTANCE_LAYOUT);
      this.splashPipelines.set(key, pipeline);
    }
    return pipeline;
  }

  record(pass, frame, { rain, intensity }, blendState) {
    const renderer = this.renderer;
    const time = frame.time ?? 0;
    const loopSeconds = loopSecondsOf(frame, 'rain');
    const motion = loopSeconds > 0
      ? loopRainMotion(rain, loopSeconds)
      : { speed: rain.speed, wind: rain.wind, splashRate: RAIN_SPLASH_RATE, splashCycles: 0 };

    const eye = frame.eye ?? [0, 1.5, 5];
    const forward = [-renderer.view[2], -renderer.view[6], -renderer.view[10]];
    const anchorX = eye[0] + forward[0] * (rain.volume[2] * 0.42);
    const anchorY = eye[1] + forward[1] * (rain.volume[2] * 0.15);
    const anchorZ = eye[2] + forward[2] * (rain.volume[2] * 0.42);

    const lighting = renderer.lighting;
    const key = lighting?.keyColor ?? [1, 1, 1];
    const ambient = lighting?.ambientColor ?? [0.3, 0.35, 0.4];
    const rainRed = rain.color[0] * Math.min(1.5, 0.25 + (key[0] + ambient[0]) * 0.35);
    const rainGreen = rain.color[1] * Math.min(1.5, 0.25 + (key[1] + ambient[1]) * 0.35);
    const rainBlue = rain.color[2] * Math.min(1.5, 0.25 + (key[2] + ambient[2]) * 0.35);
    const matrix = renderer.reversedDepth ? renderer.rasterViewProjection : renderer.viewProjection;

    const streakCount = Math.round(rain.density * intensity);
    if (streakCount > 0) {
      this.ensureStreakResources(rain.density, rain.seed);
      const data = this.streakUniformData;
      data.set(matrix, 0);
      data[16] = eye[0];
      data[17] = eye[1];
      data[18] = eye[2];
      data[19] = time;
      data[20] = anchorX;
      data[21] = anchorY;
      data[22] = anchorZ;
      data[23] = motion.speed;
      data[24] = rain.volume[0];
      data[25] = rain.volume[1];
      data[26] = rain.volume[2];
      data[27] = rain.streakLength;
      data[28] = motion.wind[0];
      data[29] = motion.wind[1];
      data[30] = rain.streakWidth;
      data[31] = 0;
      data[32] = rainRed;
      data[33] = rainGreen;
      data[34] = rainBlue;
      data[35] = rain.opacity * Math.min(1, 0.35 + intensity * 0.65);
      this.device.queue.writeBuffer(this.streakUniformBuffer, 0, data.buffer, 0, data.byteLength);

      pass.setPipeline(this.streakPipeline());
      pass.setBindGroup(0, this.streakBindGroup);
      pass.setVertexBuffer(0, this.streakQuadBuffer);
      pass.setVertexBuffer(1, this.streakInstanceBuffer);
      pass.setIndexBuffer(this.indexBuffer, 'uint16');
      pass.drawIndexed(6, streakCount, 0, 0, 0);
      blendState.drawCalls += 1;
      blendState.trianglesDrawn += streakCount * 2;
    }

    const splashInstanceCount = rain.splashes ? Math.round(rain.splashCount * intensity) : 0;
    if (splashInstanceCount > 0) {
      this.ensureSplashResources(rain.splashCount, rain.seed);
      const data = this.splashUniformData;
      data.set(matrix, 0);
      data[16] = eye[0];
      data[17] = eye[1];
      data[18] = eye[2];
      data[19] = rain.groundHeight;
      data[20] = anchorX;
      data[21] = anchorZ;
      data[22] = rain.volume[0];
      data[23] = rain.volume[2];
      data[24] = time;
      data[25] = motion.splashRate;
      data[26] = motion.splashCycles;
      data[27] = 0;
      data[28] = rainRed;
      data[29] = rainGreen;
      data[30] = rainBlue;
      data[31] = rain.opacity;
      this.device.queue.writeBuffer(this.splashUniformBuffer, 0, data.buffer, 0, data.byteLength);

      pass.setPipeline(this.splashPipeline());
      pass.setBindGroup(0, this.splashBindGroup);
      pass.setVertexBuffer(0, this.splashQuadBuffer);
      pass.setVertexBuffer(1, this.splashInstanceBuffer);
      pass.setIndexBuffer(this.indexBuffer, 'uint16');
      pass.drawIndexed(6, splashInstanceCount, 0, 0, 0);
      blendState.drawCalls += 1;
      blendState.trianglesDrawn += splashInstanceCount * 2;
    }
  }

  dispose() {
    this.indexBuffer?.destroy?.();
    this.streakQuadBuffer?.destroy?.();
    this.streakUniformBuffer?.destroy?.();
    this.streakInstanceBuffer?.destroy?.();
    this.splashQuadBuffer?.destroy?.();
    this.splashUniformBuffer?.destroy?.();
    this.splashInstanceBuffer?.destroy?.();
    this.indexBuffer = null;
    this.streakQuadBuffer = null;
    this.streakUniformBuffer = null;
    this.streakInstanceBuffer = null;
    this.splashQuadBuffer = null;
    this.splashUniformBuffer = null;
    this.splashInstanceBuffer = null;
    this.streakBindGroup = null;
    this.splashBindGroup = null;
    this.streakPipelines.clear();
    this.splashPipelines.clear();
    this.uploadedDensity = -1;
    this.uploadedSeed = null;
    this.uploadedSplashCount = -1;
    this.uploadedSplashSeed = null;
  }
}
