import assert from 'node:assert/strict';
import test from 'node:test';
import { depthOfFieldFragment } from '../src/camera-effects.js';
import { DEPTH_OF_FIELD_SAMPLES, MAXIMUM_BLUR_HEIGHT_FRACTION } from '../src/depth-of-field-constants.js';
import { resolveEffects } from '../src/effects.js';
import {
  DEPTH_OF_FIELD_UNIFORM_FLOATS,
  WebGpuDepthOfField,
  createWebGpuDepthOfFieldShader,
  isDepthOfFieldActive,
  packDepthOfFieldUniforms,
} from '../src/glaze-webgpu-depth-of-field.js';

test('the lens is active only for a blur above zero', () => {
  assert.equal(isDepthOfFieldActive(resolveEffects({})), false);
  assert.equal(isDepthOfFieldActive(resolveEffects({ depthOfField: { blur: 0, focusDistance: 2 } })), false);
  assert.equal(isDepthOfFieldActive(resolveEffects({ depthOfField: { blur: 0.2 } })), true);
});

test('the lens uniforms pack the matrix, eye, focus, forward, blur circle in pixels and size in the order the shader reads', () => {
  const inverseViewProjection = Float32Array.from({ length: 16 }, (_, index) => index + 1);
  const packed = packDepthOfFieldUniforms(new Float32Array(DEPTH_OF_FIELD_UNIFORM_FLOATS).fill(9), {
    inverseViewProjection, eye: [1, 2, 3], forward: [0, 0, -1], focusDistance: 4.5, blur: 0.5, width: 960, height: 540,
  });
  assert.deepEqual([...packed.slice(0, 16)], [...inverseViewProjection]);
  assert.deepEqual([...packed.slice(16, 20)], [1, 2, 3, 4.5]);
  assert.deepEqual([...packed.slice(20, 24)], [0, 0, -1, Math.fround(0.5 * MAXIMUM_BLUR_HEIGHT_FRACTION * 540)]);
  assert.deepEqual([...packed.slice(24)], [960, 540, 0, 0]);
});

test('the WebGL2 stage and the WGSL shader share the sample count, the spiral and the thin-lens curve', () => {
  assert.match(depthOfFieldFragment, new RegExp(`index < ${DEPTH_OF_FIELD_SAMPLES};`));
  const shader = createWebGpuDepthOfFieldShader({ multisampled: true });
  assert.match(shader, new RegExp(`index < ${DEPTH_OF_FIELD_SAMPLES};`));
  assert.ok(shader.includes(`/ ${DEPTH_OF_FIELD_SAMPLES}.0`));
  for (const constant of ['2.3999632', '6.2831853', '52.9829189', '0.06711056, 0.00583715', 'centerRadius < 0.5', '- length(offsetPixels) + 1.0', 'max(dot(', '0.001', 'abs(distanceAlongView - lens.eyeAndFocus.w) / distanceAlongView']) {
    assert.ok(shader.includes(constant), `WGSL keeps ${constant}`);
  }
  for (const constant of ['2.3999632', '6.2831853', '52.9829189', '0.06711056, 0.00583715', 'centerRadius < 0.5', '- length(offsetPixels) + 1.0', '0.001']) {
    assert.ok(depthOfFieldFragment.includes(constant), `GLSL has ${constant}`);
  }
});

test('the shader converts WebGPU rows to the bottom-up coordinates the blur is written in, and reads depth without a filter', () => {
  const shader = createWebGpuDepthOfFieldShader({ multisampled: false });
  assert.match(shader, /size\.y - 1 - texel\.y/, 'the depth row counts from the top');
  assert.match(shader, /1\.0 - coordinate\.y/, 'the colour row counts from the top');
  assert.match(shader, /lens\.resolution\.y - input\.clipPosition\.y/, 'the per-pixel rotation counts from the bottom like gl_FragCoord');
  assert.match(shader, /textureLoad\(sceneDepth/);
  assert.match(shader, /depth \* 2\.0 - 1\.0/, 'depth is remapped to clip space for the GL inverse view projection');
  assert.doesNotMatch(shader, /undefined/);
});

test('the depth texture type follows the sample count', () => {
  assert.match(createWebGpuDepthOfFieldShader({ multisampled: true }), /texture_depth_multisampled_2d/);
  const single = createWebGpuDepthOfFieldShader({ multisampled: false });
  assert.match(single, /sceneDepth: texture_depth_2d;/);
  assert.doesNotMatch(single, /multisampled/);
});

test('a multisampled depth takes the nearest sample, so an edge pixel keeps the depth of the object in front', () => {
  const multisampled = createWebGpuDepthOfFieldShader({ multisampled: true });
  assert.match(multisampled, /index < textureNumSamples\(sceneDepth\)/);
  assert.match(multisampled, /nearest = min\(nearest, textureLoad\(sceneDepth, pixel, i32\(index\)\)\)/);
  const single = createWebGpuDepthOfFieldShader({ multisampled: false });
  assert.doesNotMatch(single, /textureNumSamples/);
  assert.match(single, /return textureLoad\(sceneDepth, pixel, 0\);/);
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

test('the depth of field pass reads its own scene texture and the depth, and writes the target it is given', () => {
  const { device, encoder, record } = fakeDevice();
  const depthView = { of: 'depth' };
  const sampler = { of: 'sampler' };
  const pass = new WebGpuDepthOfField(device, { sampler, depthView, samples: 4, width: 960, height: 540, colorFormat: 'rgba16float', bytesPerPixel: 8 });
  assert.equal(record.textures.length, 1);
  assert.equal(record.textures[0].format, 'rgba16float');
  assert.deepEqual(record.textures[0].size, [960, 540, 1]);
  assert.equal(pass.byteLength(), 960 * 540 * 8);
  assert.deepEqual(record.layouts[0].entries.at(-1).texture, { sampleType: 'depth', multisampled: true });
  assert.equal(record.bindGroups[0].entries[0].resource, pass.sceneView);
  assert.equal(record.bindGroups[0].entries[1].resource, sampler);
  assert.equal(record.bindGroups[0].entries[3].resource, depthView);
  assert.equal(record.pipelines[0].fragment.targets[0].format, 'rgba16float');

  const target = { of: 'output' };
  const recorded = pass.record(encoder, target, { inverseViewProjection: new Float32Array(16), eye: [0, 1, 4], forward: [0, 0, -1], focusDistance: 3, blur: 1 });
  assert.equal(recorded, 1);
  assert.equal(record.passes[0].attachment.view, target);
  assert.equal(record.passes[0].draws, 3);
  assert.equal(record.writes[0].data.length, DEPTH_OF_FIELD_UNIFORM_FLOATS);
  assert.equal(record.writes[0].data[19], 3);
  assert.equal(record.writes[0].data[23], Math.fround(MAXIMUM_BLUR_HEIGHT_FRACTION * 540));

  pass.dispose();
  assert.equal(record.textures[0].destroyed, true);
  assert.equal(record.buffers[0].destroyed, true);
});

test('a single-sample renderer binds the depth as a plain depth texture', () => {
  const { device, record } = fakeDevice();
  new WebGpuDepthOfField(device, { sampler: {}, depthView: {}, samples: 1, width: 8, height: 8, colorFormat: 'rgba8unorm', bytesPerPixel: 4 });
  assert.deepEqual(record.layouts[0].entries.at(-1).texture, { sampleType: 'depth', multisampled: false });
});
