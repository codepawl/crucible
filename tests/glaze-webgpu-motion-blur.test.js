import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { motionBlurFragment } from '../src/camera-effects.js';
import { resolveEffects } from '../src/effects.js';
import { MAXIMUM_STREAK, MOTION_BLUR_SAMPLES } from '../src/motion-blur-constants.js';
import {
  MOTION_BLUR_UNIFORM_FLOATS,
  WebGpuMotionBlur,
  createWebGpuMotionBlurShader,
  isMotionBlurActive,
  packMotionBlurUniforms,
  previousViewProjectionOf,
} from '../src/glaze-webgpu-motion-blur.js';

test('the blur is active for a shutter, an earlier camera and no object motion', () => {
  const effects = resolveEffects({ motionBlur: { shutter: 0.2 } });
  assert.equal(isMotionBlurActive(effects, {}), false, 'no earlier camera means no known motion');
  assert.equal(isMotionBlurActive(effects, { previousCamera: { eye: [0, 1, 4] } }), true);
  assert.equal(isMotionBlurActive(effects, { previousCamera: { eye: [0, 1, 4] }, objectMotion: {} }), false, 'the object stage owns a frame with object motion');
  assert.equal(isMotionBlurActive(resolveEffects({ motionBlur: { shutter: 0 } }), { previousCamera: { eye: [0, 1, 4] } }), false);
  assert.equal(isMotionBlurActive(resolveEffects({}), { previousCamera: { eye: [0, 1, 4] } }), false);
});

test('the earlier camera only replaces what it names, and a degenerate one throws', () => {
  const frame = { eye: [0, 1, 4], target: [0, 1, 0], fov: 45 };
  const same = previousViewProjectionOf({ ...frame, previousCamera: {} }, 16 / 9, false);
  const moved = previousViewProjectionOf({ ...frame, previousCamera: { eye: [1, 1, 4] } }, 16 / 9, false);
  assert.equal(same.length, 16);
  assert.notDeepEqual([...same], [...moved]);
  assert.throws(() => previousViewProjectionOf({ ...frame, previousCamera: { eye: [0, 1, 0], target: [0, 1, 0] } }, 16 / 9, false), /previousCamera/);
  assert.ok(mat4.invert(mat4.create(), same), 'the matrix inverts');
});

test('the uniforms pack both matrices and the size in the order the shader reads', () => {
  const inverseViewProjection = Float32Array.from({ length: 16 }, (_, index) => index + 1);
  const previousViewProjection = Float32Array.from({ length: 16 }, (_, index) => 100 + index);
  const packed = packMotionBlurUniforms(new Float32Array(MOTION_BLUR_UNIFORM_FLOATS).fill(9), { inverseViewProjection, previousViewProjection, width: 960, height: 540 });
  assert.deepEqual([...packed.slice(0, 16)], [...inverseViewProjection]);
  assert.deepEqual([...packed.slice(16, 32)], [...previousViewProjection]);
  assert.deepEqual([...packed.slice(32)], [960, 540, 0, 0]);
});

test('the WebGL2 stage and the WGSL shader share the taps, the streak limit and the jitter', () => {
  const shader = createWebGpuMotionBlurShader({ multisampled: true });
  assert.ok(shader.includes(`index < ${MOTION_BLUR_SAMPLES};`));
  assert.ok(shader.includes(`> ${MAXIMUM_STREAK}`));
  assert.match(motionBlurFragment, new RegExp(`${MOTION_BLUR_SAMPLES}`));
  for (const constant of ['6.2831853', '52.9829189', '0.06711056, 0.00583715', '< 0.5', 'previousClip.w > 0.0']) {
    assert.ok(shader.includes(constant), `WGSL keeps ${constant}`);
  }
  assert.match(shader, /size\.y - 1 - texel\.y/, 'the depth row counts from the top');
  assert.match(shader, /nearest = min\(nearest, textureLoad\(sceneDepth, pixel, i32\(index\)\)\)/);
  assert.doesNotMatch(shader, /undefined/);
  assert.match(createWebGpuMotionBlurShader({ multisampled: false }), /sceneDepth: texture_depth_2d;/);
});

function fakeDevice() {
  const record = { textures: [], buffers: [], passes: [], writes: [], layouts: [], bindGroups: [], pipelines: [] };
  const device = {
    queue: { writeBuffer: (buffer, _offset, data) => record.writes.push({ label: buffer.label, data: [...data] }) },
    createBindGroupLayout: descriptor => { record.layouts.push(descriptor); return descriptor; },
    createShaderModule: descriptor => descriptor,
    createPipelineLayout: descriptor => descriptor,
    createRenderPipeline: descriptor => { record.pipelines.push(descriptor); return descriptor; },
    createBindGroup: descriptor => { record.bindGroups.push(descriptor); return descriptor; },
    createBuffer: descriptor => { const buffer = { ...descriptor, destroyed: false, destroy() { this.destroyed = true; } }; record.buffers.push(buffer); return buffer; },
    createTexture: descriptor => {
      const texture = { ...descriptor, destroyed: false, destroy() { this.destroyed = true; }, createView: () => ({ of: descriptor.label }) };
      record.textures.push(texture);
      return texture;
    },
  };
  const encoder = {
    beginRenderPass: descriptor => {
      const pass = { label: descriptor.label, attachment: descriptor.colorAttachments[0], draws: 0 };
      record.passes.push(pass);
      return { setPipeline() {}, setBindGroup() {}, draw(count) { pass.draws += count; }, end() {} };
    },
  };
  return { device, encoder, record };
}

test('the blur pass reads its own scene texture and the depth, and writes the target it is given', () => {
  const { device, encoder, record } = fakeDevice();
  const depthView = { of: 'depth' };
  const sampler = { of: 'sampler' };
  const pass = new WebGpuMotionBlur(device, { sampler, depthView, samples: 4, width: 960, height: 540, colorFormat: 'rgba16float', bytesPerPixel: 8 });
  assert.equal(record.textures[0].format, 'rgba16float');
  assert.deepEqual(record.textures[0].size, [960, 540, 1]);
  assert.equal(pass.byteLength(), 960 * 540 * 8);
  assert.deepEqual(record.layouts[0].entries.at(-1).texture, { sampleType: 'depth', multisampled: true });
  assert.equal(record.bindGroups[0].entries[0].resource, pass.sceneView);
  assert.equal(record.bindGroups[0].entries[3].resource, depthView);

  const target = { of: 'output' };
  const recorded = pass.record(encoder, target, { inverseViewProjection: new Float32Array(16), previousViewProjection: new Float32Array(16) });
  assert.equal(recorded, 1);
  assert.equal(record.passes[0].attachment.view, target);
  assert.equal(record.passes[0].draws, 3);
  assert.equal(record.writes[0].data.length, MOTION_BLUR_UNIFORM_FLOATS);
  assert.deepEqual(record.writes[0].data.slice(32, 34), [960, 540]);

  pass.dispose();
  assert.equal(record.textures[0].destroyed, true);
  assert.equal(record.buffers[0].destroyed, true);
});

test('a single-sample renderer binds the depth as a plain depth texture', () => {
  const { device, record } = fakeDevice();
  new WebGpuMotionBlur(device, { sampler: {}, depthView: {}, samples: 1, width: 8, height: 8, colorFormat: 'rgba8unorm', bytesPerPixel: 4 });
  assert.deepEqual(record.layouts[0].entries.at(-1).texture, { sampleType: 'depth', multisampled: false });
});
