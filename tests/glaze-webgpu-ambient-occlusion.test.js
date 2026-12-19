import assert from 'node:assert/strict';
import test from 'node:test';
import { AMBIENT_OCCLUSION_SAMPLES, ambientOcclusionFragment } from '../src/ambient-occlusion.js';
import { resolveEffects } from '../src/effects.js';
import {
  AMBIENT_OCCLUSION_UNIFORM_FLOATS,
  WebGpuAmbientOcclusion,
  ambientOcclusionTargetSize,
  createWebGpuAmbientOcclusionShader,
  isAmbientOcclusionActive,
  packAmbientOcclusionUniforms,
} from '../src/glaze-webgpu-ambient-occlusion.js';

test('occlusion is active only for a strength above zero', () => {
  assert.equal(isAmbientOcclusionActive(resolveEffects({})), false);
  assert.equal(isAmbientOcclusionActive(resolveEffects({ ambientOcclusion: 0 })), false);
  assert.equal(isAmbientOcclusionActive(resolveEffects({ ambientOcclusion: 0.4 })), true);
});

test('the occlusion target is half the frame rounded up and never empty', () => {
  assert.deepEqual(ambientOcclusionTargetSize(960, 540), { width: 480, height: 270 });
  assert.deepEqual(ambientOcclusionTargetSize(961, 541), { width: 481, height: 271 });
  assert.deepEqual(ambientOcclusionTargetSize(1, 1), { width: 1, height: 1 });
});

test('the occlusion uniforms pack the inverse projection, the radius terms, the switch and the sizes in the order the shader reads', () => {
  const inverseProjection = Float32Array.from({ length: 16 }, (_, index) => index + 1);
  const packed = packAmbientOcclusionUniforms(new Float32Array(AMBIENT_OCCLUSION_UNIFORM_FLOATS).fill(9), {
    inverseProjection, radius: 0.5, projectionScale: 1.2, aspect: 1.5, orthographic: false, depthWidth: 961, depthHeight: 540,
  });
  assert.deepEqual([...packed.slice(0, 16)], [...inverseProjection]);
  assert.deepEqual([...packed.slice(16, 20)], [0.5, Math.fround(1.2), 1.5, 0]);
  assert.deepEqual([...packed.slice(20)], [961, 540, 481, 270]);
  const orthographic = packAmbientOcclusionUniforms(new Float32Array(AMBIENT_OCCLUSION_UNIFORM_FLOATS), {
    inverseProjection, radius: 1, projectionScale: 1, aspect: 1, orthographic: true, depthWidth: 4, depthHeight: 4,
  });
  assert.equal(orthographic[19], 1);
});

test('the WebGL2 shader and the WGSL twin share the tap count, the spiral, the falloff and the strength curve', () => {
  const shader = createWebGpuAmbientOcclusionShader({ multisampled: true });
  assert.match(shader, new RegExp(`index < ${AMBIENT_OCCLUSION_SAMPLES};`));
  assert.ok(ambientOcclusionFragment.includes('2.3999632'));
  for (const constant of ['2.3999632', '6.2831853', '52.9829189', '0.06711056, 0.00583715', 'radius * 1.5', '- 0.15', '1.0 - 2.5 * total', '0.0001']) {
    assert.ok(shader.includes(constant), `WGSL keeps ${constant}`);
  }
  for (const constant of ['radius * 1.5', '- 0.15', '2.5 * total']) {
    assert.ok(ambientOcclusionFragment.includes(constant), `GLSL has ${constant}`);
  }
  assert.doesNotMatch(shader, /undefined/);
});

test('the shader takes the screen derivatives before the sky test and flips the vertical one for WebGPU rows', () => {
  const shader = createWebGpuAmbientOcclusionShader({ multisampled: false });
  const derivative = shader.indexOf('dpdx(position)');
  const skyTest = shader.indexOf('if (center.w >= 1.0)');
  assert.ok(derivative > 0 && skyTest > derivative, 'derivatives sit in uniform control flow');
  assert.match(shader, /-dpdy\(position\)/);
  assert.match(shader, /size\.y - 1 - texel\.y/, 'the depth row counts from the top');
  assert.match(shader, /occlusion\.sizes\.w - input\.clipPosition\.y/, 'the noise row counts from the bottom like gl_FragCoord');
  assert.match(shader, /depth \* 2\.0 - 1\.0/);
});

test('a multisampled depth takes the nearest sample and a single sample reads sample 0', () => {
  const multisampled = createWebGpuAmbientOcclusionShader({ multisampled: true });
  assert.match(multisampled, /texture_depth_multisampled_2d/);
  assert.match(multisampled, /nearest = min\(nearest, textureLoad\(sceneDepth, pixel, i32\(index\)\)\)/);
  const single = createWebGpuAmbientOcclusionShader({ multisampled: false });
  assert.match(single, /sceneDepth: texture_depth_2d;/);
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

test('the occlusion pass reads the depth, writes a half resolution one channel target and frees it on dispose', () => {
  const { device, encoder, record } = fakeDevice();
  const depthView = { of: 'depth' };
  const pass = new WebGpuAmbientOcclusion(device, { depthView, samples: 4, width: 961, height: 540 });
  assert.equal(record.textures.length, 1);
  assert.equal(record.textures[0].format, 'r8unorm');
  assert.deepEqual(record.textures[0].size, [481, 270, 1]);
  assert.equal(pass.byteLength(), 481 * 270);
  assert.ok(Math.abs(pass.texelWidth - 1 / 481) < 1e-9);
  assert.deepEqual(record.layouts[0].entries[0].texture, { sampleType: 'depth', multisampled: true });
  assert.equal(record.bindGroups[0].entries[0].resource, depthView);
  assert.equal(record.pipelines[0].fragment.targets[0].format, 'r8unorm');

  const recorded = pass.record(encoder, { inverseProjection: new Float32Array(16), radius: 0.7, projectionScale: 1.1, aspect: 1.78, orthographic: false });
  assert.equal(recorded, 1);
  assert.equal(record.passes[0].label, 'glaze-webgpu-ambient-occlusion-pass');
  assert.equal(record.passes[0].attachment.view, pass.view);
  assert.equal(record.passes[0].attachment.loadOp, 'clear');
  assert.equal(record.passes[0].draws, 3);
  assert.equal(record.writes[0].data.length, AMBIENT_OCCLUSION_UNIFORM_FLOATS);
  assert.equal(record.writes[0].data[20], 961);
  assert.equal(record.writes[0].data[22], 481);

  pass.dispose();
  assert.equal(record.textures[0].destroyed, true);
  assert.equal(record.buffers[0].destroyed, true);
});

test('a single-sample renderer binds the depth as a plain depth texture', () => {
  const { device, record } = fakeDevice();
  new WebGpuAmbientOcclusion(device, { depthView: {}, samples: 1, width: 8, height: 8 });
  assert.deepEqual(record.layouts[0].entries[0].texture, { sampleType: 'depth', multisampled: false });
});
