import assert from 'node:assert/strict';
import test from 'node:test';
import { CENTRE_SPREAD, LUMA_WEIGHTS, METER_GRID, MINIMUM_LUMINANCE, SAMPLES_PER_CELL_SIDE, adaptExposure } from '../src/auto-exposure-math.js';
import {
  AUTO_EXPOSURE_UNIFORM_FLOATS,
  WebGpuAutoExposure,
  createWebGpuAutoExposureAdaptShader,
  createWebGpuAutoExposureMeterShader,
  isAutoExposureActive,
  packAutoExposureUniforms,
} from '../src/glaze-webgpu-auto-exposure.js';
import { resolveAutoExposure } from '../src/auto-exposure.js';

test('auto exposure is active for any value of the field, as WebGL2 reads it off the raw effects', () => {
  assert.equal(isAutoExposureActive(undefined), false);
  assert.equal(isAutoExposureActive({}), false);
  assert.equal(isAutoExposureActive({ bloom: { strength: 1 } }), false);
  assert.equal(isAutoExposureActive({ autoExposure: {} }), true);
  assert.equal(isAutoExposureActive({ autoExposure: { key: 0.3 } }), true);
});

test('the adapt uniforms carry the limits, the step that stays of the old exposure and the snap switch', () => {
  const settings = resolveAutoExposure({ key: 0.2, minimum: 0.5, maximum: 2, speed: 2, metering: 'centre-weighted' });
  const target = new Float32Array(AUTO_EXPOSURE_UNIFORM_FLOATS).fill(7);
  const first = [...packAutoExposureUniforms(target, { settings, frameExposure: 1.5, previousTime: null, time: 3 })];
  assert.deepEqual(first, [Math.fround(0.2), 0.5, 2, 0, 1.5, 1, 1, 0], 'the first frame snaps to its target');
  const stepped = [...packAutoExposureUniforms(target, { settings, frameExposure: 1, previousTime: 1, time: 1.25 })];
  assert.ok(Math.abs(stepped[3] - Math.exp(-2 * 0.25)) < 1e-6, 'the remaining step is exp(-speed * elapsed)');
  assert.equal(stepped[6], 0);
  assert.equal(stepped[5], 1);
  for (const time of [1, 0.5]) {
    const repeated = packAutoExposureUniforms(target, { settings, frameExposure: 1, previousTime: 1, time });
    assert.equal(repeated[6], 1, `time ${time} after 1 is a repeat or a seek back and snaps`);
  }
  assert.equal(packAutoExposureUniforms(target, { settings: resolveAutoExposure({}), frameExposure: 1, previousTime: null, time: 0 })[5], 0, 'average metering does not weigh the centre');
});

test('the WGSL step is the exponential in log exposure that adaptExposure computes', () => {
  const settings = resolveAutoExposure({ speed: 2 });
  const remaining = Math.exp(-settings.speed * 0.25);
  const previous = { exposure: 0.5, time: 1 };
  const expected = adaptExposure(previous, 2, 1.25, settings.speed);
  const fromRemaining = Math.exp(Math.log(2) + (Math.log(previous.exposure) - Math.log(2)) * remaining);
  assert.ok(Math.abs(expected - fromRemaining) < 1e-12);
  const shader = createWebGpuAutoExposureAdaptShader();
  assert.ok(shader.includes('exp(log(targetValue) + (log(before) - log(targetValue)) * adapt.limits.w)'));
});

test('the meter shader shares the grid, the taps, the clamp and the luma weights with the GLSL meter', () => {
  const shader = createWebGpuAutoExposureMeterShader();
  for (const constant of [
    `floor(input.textureCoordinate * ${METER_GRID}.0) / ${METER_GRID}.0`,
    `row < ${SAMPLES_PER_CELL_SIDE}`,
    `column < ${SAMPLES_PER_CELL_SIDE}`,
    `/ ${SAMPLES_PER_CELL_SIDE}.0 / ${METER_GRID}.0`,
    'vec3<f32>(65504.0)',
    `vec3<f32>(${LUMA_WEIGHTS})`,
    `${MINIMUM_LUMINANCE}`,
    `sum / ${SAMPLES_PER_CELL_SIDE * SAMPLES_PER_CELL_SIDE}.0`,
    'textureSampleLevel(frameTexture, frameSampler',
  ]) {
    assert.ok(shader.includes(constant), `the meter keeps ${constant}`);
  }
  assert.doesNotMatch(shader, /undefined|NaN/);
});

test('the adapt shader weighs the grid like meteredLuminance and clamps like targetExposure', () => {
  const shader = createWebGpuAutoExposureAdaptShader();
  for (const constant of [
    `row < ${METER_GRID}`,
    `column < ${METER_GRID}`,
    `(f32(column) + 0.5) / ${METER_GRID}.0 - 0.5`,
    `(2.0 * ${CENTRE_SPREAD} * ${CENTRE_SPREAD})`,
    'exp(weightedSum / totalWeight) / adapt.control.x',
    `adapt.limits.x / max(luminance, ${MINIMUM_LUMINANCE})`,
    'min(adapt.limits.z, max(adapt.limits.y, wanted))',
    'exposure / adapt.control.x',
    'textureLoad(meterGrid',
    'textureLoad(history',
  ]) {
    assert.ok(shader.includes(constant), `the adapt pass keeps ${constant}`);
  }
  assert.doesNotMatch(shader, /undefined|NaN/);
});

function fakeDevice() {
  const record = { textures: [], buffers: [], passes: [], writes: [], layouts: [], bindGroups: [], pipelines: [], copies: [], submits: 0 };
  const device = {
    queue: { writeBuffer: (buffer, _offset, data) => record.writes.push({ label: buffer.label, data: [...data] }), submit: () => { record.submits += 1; } },
    createBindGroupLayout: descriptor => { record.layouts.push(descriptor); return descriptor; },
    createShaderModule: descriptor => descriptor,
    createPipelineLayout: descriptor => descriptor,
    createRenderPipeline: descriptor => { record.pipelines.push(descriptor); return descriptor; },
    createBindGroup: descriptor => { record.bindGroups.push(descriptor); return descriptor; },
    createBuffer: descriptor => {
      const bytes = new ArrayBuffer(descriptor.size);
      new Float32Array(bytes).set([1.5, 2, 0.12]);
      const buffer = { ...descriptor, destroyed: false, destroy() { this.destroyed = true; }, async mapAsync() {}, getMappedRange: (offset, size) => bytes.slice(offset, offset + size), unmap() {} };
      record.buffers.push(buffer);
      return buffer;
    },
    createTexture: descriptor => {
      const texture = { ...descriptor, destroyed: false, destroy() { this.destroyed = true; }, createView: () => ({ of: descriptor.label }) };
      record.textures.push(texture);
      return texture;
    },
    createCommandEncoder: () => device.encoder,
  };
  device.encoder = {
    beginRenderPass: descriptor => {
      const pass = { label: descriptor.label, views: descriptor.colorAttachments.map(attachment => attachment.view), draws: 0 };
      record.passes.push(pass);
      return { setPipeline() {}, setBindGroup(_index, group) { pass.group = group; }, draw(count) { pass.draws += count; }, end() {} };
    },
    copyTextureToBuffer: (source, destination, size) => record.copies.push({ source, destination, size }),
    finish: () => ({}),
  };
  return { device, encoder: device.encoder, record };
}

test('the meter writes the grid, adapts into the texture the last frame did not write, and copies the scale into the post uniforms', () => {
  const { device, encoder, record } = fakeDevice();
  const meter = new WebGpuAutoExposure(device, { sampler: { of: 'sampler' } });
  const gridTexture = record.textures.find(texture => texture.label === 'glaze-webgpu-auto-exposure-grid');
  assert.deepEqual(gridTexture.size, [METER_GRID, METER_GRID, 1]);
  assert.equal(gridTexture.format, 'r32float');
  const states = record.textures.filter(texture => texture.label.startsWith('glaze-webgpu-auto-exposure-state'));
  assert.equal(states.length, 2);
  assert.ok(states.every(texture => texture.format === 'rgba32float' && texture.size[0] === 1));
  assert.deepEqual(record.layouts[1].entries.slice(0, 2).map(entry => entry.texture.sampleType), ['unfilterable-float', 'unfilterable-float'], '32-bit float textures are read with textureLoad');
  assert.deepEqual(record.pipelines[1].fragment.targets.map(target => target.format), ['rgba32float', 'r32float']);

  const destination = { buffer: { of: 'post-uniforms' }, offset: 64 };
  const sourceView = { of: 'hdr-frame' };
  const options = { sourceView, effects: { autoExposure: { speed: 2 } }, frameExposure: 1.2, time: 1, destination };
  assert.equal(meter.record(encoder, options), 2);
  assert.deepEqual(record.passes.map(pass => pass.label), ['glaze-webgpu-auto-exposure-meter-pass', 'glaze-webgpu-auto-exposure-adapt-pass']);
  assert.ok(record.passes.every(pass => pass.draws === 3));
  assert.equal(record.bindGroups.find(group => group.label === 'glaze-webgpu-auto-exposure-meter').entries[0].resource, sourceView);
  assert.equal(record.copies.length, 1);
  assert.equal(record.copies[0].destination.buffer, destination.buffer);
  assert.equal(record.copies[0].destination.offset, 64);
  assert.equal(record.copies[0].source.texture.label, 'glaze-webgpu-auto-exposure-scale');
  assert.equal(record.writes.at(-1).data[6], 1, 'the first frame snaps');
  const firstWrite = record.passes[1].views[0];
  assert.equal(firstWrite.of, 'glaze-webgpu-auto-exposure-state-1');
  assert.equal(record.passes[1].group.entries[1].resource.of, 'glaze-webgpu-auto-exposure-state-0', 'it reads the state the previous frame left');

  meter.record(encoder, { ...options, time: 1.5 });
  assert.equal(record.passes[3].views[0].of, 'glaze-webgpu-auto-exposure-state-0', 'the states swap each frame');
  assert.equal(record.passes[3].group.entries[1].resource.of, 'glaze-webgpu-auto-exposure-state-1');
  assert.equal(record.writes.at(-1).data[6], 0, 'the second frame steps');
  assert.equal(record.bindGroups.filter(group => group.label === 'glaze-webgpu-auto-exposure-meter').length, 1, 'the meter bind group is reused for the same frame texture');

  meter.record(encoder, { ...options, sourceView: { of: 'resized' }, time: 1.5 });
  assert.equal(record.bindGroups.filter(group => group.label === 'glaze-webgpu-auto-exposure-meter').length, 2, 'a new frame texture gets a new bind group');
  assert.equal(record.writes.at(-1).data[6], 1, 'a repeated time snaps');
});

test('a frame that leaves auto exposure off forgets the adapted exposure, so the next one snaps', () => {
  const { device, encoder, record } = fakeDevice();
  const meter = new WebGpuAutoExposure(device, { sampler: {} });
  const options = { sourceView: {}, effects: { autoExposure: {} }, time: 1, destination: { buffer: {}, offset: 64 } };
  meter.record(encoder, options);
  meter.record(encoder, { ...options, time: 2 });
  assert.equal(record.writes.at(-1).data[6], 0);
  meter.reset();
  meter.record(encoder, { ...options, time: 3 });
  assert.equal(record.writes.at(-1).data[6], 1);
});

test('the meter reads back the exposure, the target and the metered luminance of the last frame', async () => {
  const { device, encoder, record } = fakeDevice();
  const meter = new WebGpuAutoExposure(device, { sampler: {} });
  assert.equal(await meter.read(), null, 'nothing before the first metered frame');
  meter.record(encoder, { sourceView: {}, effects: { autoExposure: {} }, time: 2.5, destination: { buffer: {}, offset: 64 } });
  const chosen = await meter.read();
  assert.deepEqual(chosen, { exposure: 1.5, target: 2, luminance: Math.fround(0.12), time: 2.5 });
  assert.equal(record.copies.at(-1).source.texture.label, 'glaze-webgpu-auto-exposure-state-1', 'it copies the state the last frame wrote');
  assert.equal(record.copies.at(-1).destination.bytesPerRow, 256);
  meter.dispose();
  assert.ok(record.textures.every(texture => texture.destroyed));
  assert.ok(record.buffers.every(buffer => buffer.destroyed));
});
