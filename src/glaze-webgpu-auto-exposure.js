// Automatic exposure on the WebGPU Glaze renderer (#4361). The WGSL twin of src/auto-exposure.js: the same 16 x 16 grid of
// 4 x 4 log-luminance taps, the same weights, key, limits and exponential step toward the target, all on frame.time. WebGL2 reads
// the grid back with `readPixels` and adapts on the CPU. WebGPU cannot wait on a readback inside a frame, so the whole meter
// stays on the GPU: a meter pass writes the grid, a one-pixel adapt pass turns it into the exposure, and a copy puts the scale
// into the post pass uniforms. The adapted exposure lives in two one-pixel textures that swap each frame; the CPU keeps only
// the time of the previous frame, which it needs to say how far to step.
import {
  CENTRE_SPREAD,
  LUMA_WEIGHTS,
  METER_GRID,
  MINIMUM_LUMINANCE,
  SAMPLES_PER_CELL_SIDE,
  resolveAutoExposure,
} from './auto-exposure-math.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

export const AUTO_EXPOSURE_UNIFORM_FLOATS = 8;
const GRID_FORMAT = 'r32float';
const STATE_FORMAT = 'rgba32float';
const MAP_MODE_READ = 0x0001;
const MAP_READ_USAGE = 0x0001;
const READBACK_BYTES_PER_ROW = 256;

/** True when the frame asks for automatic exposure. WebGL2 keys on the raw field too, because `resolveEffects` does not carry it. */
export function isAutoExposureActive(effects) {
  return effects?.autoExposure !== undefined;
}

/**
 * The uniforms of the adapt pass: key, minimum, maximum and the step fraction that stays of the old exposure, then the frame's own
 * exposure, the centre weighting switch and the snap switch. A first frame, a repeated time or a seek back snaps to the target.
 */
export function packAutoExposureUniforms(target, { settings, frameExposure, previousTime, time }) {
  const elapsed = previousTime === null ? 0 : time - previousTime;
  const snap = previousTime === null || !(elapsed > 0);
  target.fill(0);
  target[0] = settings.key;
  target[1] = settings.minimum;
  target[2] = settings.maximum;
  target[3] = snap ? 0 : Math.exp(-settings.speed * elapsed);
  target[4] = frameExposure;
  target[5] = settings.metering === 'centre-weighted' ? 1 : 0;
  target[6] = snap ? 1 : 0;
  return target;
}

/** The meter pass: one pixel of the grid is the mean log luminance of its 4 x 4 taps of the HDR frame. */
export function createWebGpuAutoExposureMeterShader() {
  return `@group(0) @binding(0) var frameTexture: texture_2d<f32>;
@group(0) @binding(1) var frameSampler: sampler;
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let cell = floor(input.textureCoordinate * ${METER_GRID}.0) / ${METER_GRID}.0;
  var sum = 0.0;
  for (var row = 0; row < ${SAMPLES_PER_CELL_SIDE}; row++) {
    for (var column = 0; column < ${SAMPLES_PER_CELL_SIDE}; column++) {
      let offset = (vec2<f32>(f32(column), f32(row)) + 0.5) / ${SAMPLES_PER_CELL_SIDE}.0 / ${METER_GRID}.0;
      let color = min(textureSampleLevel(frameTexture, frameSampler, cell + offset, 0.0).rgb, vec3<f32>(65504.0));
      sum += log(max(dot(color, vec3<f32>(${LUMA_WEIGHTS})), ${MINIMUM_LUMINANCE}));
    }
  }
  return vec4<f32>(sum / ${SAMPLES_PER_CELL_SIDE * SAMPLES_PER_CELL_SIDE}.0, 0.0, 0.0, 1.0);
}`;
}

/**
 * The adapt pass: weighs the grid (meteredLuminance), picks the target (targetExposure) and steps from the exposure of the last
 * frame (adaptExposure). It writes the state (exposure, target, metered luminance at unit exposure) and the scale the post pass applies.
 */
export function createWebGpuAutoExposureAdaptShader() {
  return `struct Adapt {
  limits: vec4<f32>,
  control: vec4<f32>,
};
@group(0) @binding(0) var meterGrid: texture_2d<f32>;
@group(0) @binding(1) var history: texture_2d<f32>;
@group(0) @binding(2) var<uniform> adapt: Adapt;
${FULLSCREEN_TRIANGLE_WGSL}
struct AdaptOutput {
  @location(0) state: vec4<f32>,
  @location(1) scale: vec4<f32>,
};
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> AdaptOutput {
  var weightedSum = 0.0;
  var totalWeight = 0.0;
  for (var row = 0; row < ${METER_GRID}; row++) {
    for (var column = 0; column < ${METER_GRID}; column++) {
      var weight = 1.0;
      if (adapt.control.y > 0.5) {
        let offsetX = (f32(column) + 0.5) / ${METER_GRID}.0 - 0.5;
        let offsetY = (f32(row) + 0.5) / ${METER_GRID}.0 - 0.5;
        weight = exp(-(offsetX * offsetX + offsetY * offsetY) / (2.0 * ${CENTRE_SPREAD} * ${CENTRE_SPREAD}));
      }
      weightedSum += weight * textureLoad(meterGrid, vec2<i32>(column, row), 0).x;
      totalWeight += weight;
    }
  }
  let luminance = exp(weightedSum / totalWeight) / adapt.control.x;
  let wanted = adapt.limits.x / max(luminance, ${MINIMUM_LUMINANCE});
  let targetValue = min(adapt.limits.z, max(adapt.limits.y, wanted));
  var exposure = targetValue;
  if (adapt.control.z < 0.5) {
    let before = max(textureLoad(history, vec2<i32>(0, 0), 0).x, ${MINIMUM_LUMINANCE});
    exposure = exp(log(targetValue) + (log(before) - log(targetValue)) * adapt.limits.w);
  }
  var output: AdaptOutput;
  output.state = vec4<f32>(exposure, targetValue, luminance, 1.0);
  output.scale = vec4<f32>(exposure / adapt.control.x, 0.0, 0.0, 1.0);
  return output;
}`;
}

function createMeterPipeline(device, module) {
  const stage = gpuShaderStageFlags();
  const layout = device.createBindGroupLayout({
    label: 'glaze-webgpu-auto-exposure-meter-layout',
    entries: [
      { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const pipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-auto-exposure-meter',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: GRID_FORMAT }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  return { layout, pipeline };
}

function createAdaptPipeline(device, module) {
  const stage = gpuShaderStageFlags();
  const layout = device.createBindGroupLayout({
    label: 'glaze-webgpu-auto-exposure-adapt-layout',
    entries: [
      { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 1, visibility: stage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
  const pipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-auto-exposure-adapt',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: STATE_FORMAT }, { format: GRID_FORMAT }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  return { layout, pipeline };
}

/** The meter of one renderer: the grid, the two adapted exposure textures, the scale texture and the passes that fill them. */
export class WebGpuAutoExposure {
  constructor(device, { sampler }) {
    this.device = device;
    this.sampler = sampler;
    const usage = gpuTextureUsageFlags();
    const bufferUsage = gpuBufferUsageFlags();
    this.meter = createMeterPipeline(device, device.createShaderModule({ label: 'glaze-webgpu-auto-exposure-meter', code: createWebGpuAutoExposureMeterShader() }));
    this.adapt = createAdaptPipeline(device, device.createShaderModule({ label: 'glaze-webgpu-auto-exposure-adapt', code: createWebGpuAutoExposureAdaptShader() }));
    const makeTexture = (label, format, size, extra) => device.createTexture({
      label, size: [size, size, 1], format, usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING | extra,
    });
    this.grid = makeTexture('glaze-webgpu-auto-exposure-grid', GRID_FORMAT, METER_GRID, 0);
    this.gridView = this.grid.createView();
    this.states = [0, 1].map(index => makeTexture(`glaze-webgpu-auto-exposure-state-${index}`, STATE_FORMAT, 1, usage.COPY_SRC));
    this.stateViews = this.states.map(texture => texture.createView());
    this.scale = makeTexture('glaze-webgpu-auto-exposure-scale', GRID_FORMAT, 1, usage.COPY_SRC);
    this.scaleView = this.scale.createView();
    this.uniformBuffer = device.createBuffer({ label: 'glaze-webgpu-auto-exposure-uniforms', size: AUTO_EXPOSURE_UNIFORM_FLOATS * 4, usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST });
    this.uniformScratch = new Float32Array(AUTO_EXPOSURE_UNIFORM_FLOATS);
    // adaptGroups[index] reads the state in texture `index` and the pass writes the other one.
    this.adaptGroups = [0, 1].map(index => device.createBindGroup({
      label: `glaze-webgpu-auto-exposure-adapt-${index}`,
      layout: this.adapt.layout,
      entries: [{ binding: 0, resource: this.gridView }, { binding: 1, resource: this.stateViews[index] }, { binding: 2, resource: { buffer: this.uniformBuffer } }],
    }));
    this.latest = 0;
    this.previousTime = null;
    this.meterGroup = null;
    this.meterSourceView = null;
  }

  /** Forgets the adapted exposure, as WebGL2 does when a frame leaves autoExposure off: the next frame that turns it on snaps to its target. */
  reset() {
    this.previousTime = null;
  }

  /**
   * Records the meter and adapt passes for `frame` and copies the scale to `destination` ({ buffer, offset }) in the post uniforms.
   * `sourceView` is the HDR frame after depth of field and before bloom, the texture the WebGL2 meter reads. Returns the pass count.
   */
  record(encoder, { sourceView, effects, frameExposure = 1, time = 0, destination }) {
    const settings = resolveAutoExposure(effects.autoExposure);
    if (sourceView !== this.meterSourceView) {
      this.meterSourceView = sourceView;
      this.meterGroup = this.device.createBindGroup({
        label: 'glaze-webgpu-auto-exposure-meter',
        layout: this.meter.layout,
        entries: [{ binding: 0, resource: sourceView }, { binding: 1, resource: this.sampler }],
      });
    }
    this.device.queue.writeBuffer(this.uniformBuffer, 0, packAutoExposureUniforms(this.uniformScratch, { settings, frameExposure, previousTime: this.previousTime, time }));
    this.runPass(encoder, 'glaze-webgpu-auto-exposure-meter-pass', [this.gridView], this.meter.pipeline, this.meterGroup);
    const written = 1 - this.latest;
    this.runPass(encoder, 'glaze-webgpu-auto-exposure-adapt-pass', [this.stateViews[written], this.scaleView], this.adapt.pipeline, this.adaptGroups[this.latest]);
    encoder.copyTextureToBuffer({ texture: this.scale }, { buffer: destination.buffer, offset: destination.offset }, { width: 1, height: 1 });
    this.latest = written;
    this.previousTime = time;
    return 2;
  }

  runPass(encoder, label, views, pipeline, bindGroup) {
    const pass = encoder.beginRenderPass({
      label,
      colorAttachments: views.map(view => ({ view, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' })),
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
  }

  /**
   * What WebGL2 leaves on `renderer.autoExposure`: the exposure the last frame chose, its target and the metered luminance at unit
   * exposure, with the frame time. Asynchronous because a GPU buffer maps asynchronously; null before the first metered frame.
   */
  async read() {
    if (this.previousTime === null) return null;
    this.readback ??= this.device.createBuffer({ label: 'glaze-webgpu-auto-exposure-readback', size: READBACK_BYTES_PER_ROW, usage: MAP_READ_USAGE | gpuBufferUsageFlags().COPY_DST });
    const encoder = this.device.createCommandEncoder({ label: 'glaze-webgpu-auto-exposure-read' });
    encoder.copyTextureToBuffer({ texture: this.states[this.latest] }, { buffer: this.readback, bytesPerRow: READBACK_BYTES_PER_ROW }, { width: 1, height: 1 });
    this.device.queue.submit([encoder.finish()]);
    await this.readback.mapAsync(globalThis.GPUMapMode?.READ ?? MAP_MODE_READ);
    const values = new Float32Array(this.readback.getMappedRange(0, 16).slice(0));
    this.readback.unmap();
    return { exposure: values[0], target: values[1], luminance: values[2], time: this.previousTime };
  }

  dispose() {
    for (const texture of [this.grid, this.scale, ...this.states]) texture.destroy?.();
    this.uniformBuffer.destroy?.();
    this.readback?.destroy?.();
  }
}
