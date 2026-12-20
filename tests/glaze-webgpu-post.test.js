import assert from 'node:assert/strict';
import test from 'node:test';
import { createGlazeRenderer, supportsWebGpuGlazeScene } from '../src/glaze-webgpu.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';
import { resolveEffects } from '../src/effects.js';
import { bloomMipDimensions, bloomPyramidPlan } from '../src/bloom-pyramid-plan.js';
import { bloomMipDimensions as exportedMipDimensions, bloomPyramidPlan as exportedPlan } from '../src/bloom-pyramid.js';
import { createWebGpuBloomShader } from '../src/glaze-webgpu-bloom-shader.js';
import { AUTO_EXPOSURE_SCALE_OFFSET, POST_UNIFORM_FLOATS, WebGpuBloomChain, packBloomPassUniforms, packPostUniforms, webGpuDitherActive, webGpuPostEffectsActive } from '../src/glaze-webgpu-post.js';
import { packLookTextureBytes, resolveWebGpuLook } from '../src/glaze-webgpu-look.js';
import { createWebGpuOverlayShader } from '../src/glaze-webgpu-overlay.js';
import { float16ToFloat32, validateReadRegion } from '../src/glaze-webgpu-float-output.js';
import { createWebGpuDepthResolveShader } from '../src/glaze-webgpu-depth-readback.js';
import { createWebGpuPostShader } from '../src/glaze-webgpu-shaders.js';
import { registerCatalogLook } from '../src/look-catalog.js';
import { parseCube } from '../src/view-transform.js';

test('the WebGL2 bloom module re-exports the shared pyramid plan', () => {
  assert.equal(exportedMipDimensions, bloomMipDimensions);
  assert.equal(exportedPlan, bloomPyramidPlan);
});

test('post effects are active only when something besides the plain tone map is on', () => {
  assert.equal(webGpuPostEffectsActive(resolveEffects({})), false);
  assert.equal(webGpuPostEffectsActive(resolveEffects({ bloom: { strength: 0.12 } })), true);
  for (const effects of [{ saturation: 1.1 }, { contrast: 1.1 }, { temperature: 0.1 }, { vignette: 0.1 }, { grain: 0.01 }, { dither: true }]) {
    assert.equal(webGpuPostEffectsActive(resolveEffects(effects)), true, JSON.stringify(effects));
  }
});

test('a bloom wider than 1.5 switches the output dither on like the WebGL2 post pass', () => {
  assert.equal(webGpuDitherActive(resolveEffects({ bloom: { strength: 0.2, radius: 1.5 } })), false);
  assert.equal(webGpuDitherActive(resolveEffects({ bloom: { strength: 0.2, radius: 1.6 } })), true);
  assert.equal(webGpuDitherActive(resolveEffects({ bloom: { strength: 0, radius: 4 } })), false);
  assert.equal(webGpuDitherActive(resolveEffects({ dither: true })), true);
});

test('the post uniforms pack resolution, grade, grain, bloom strength, time and the dither switch in the order the shader reads', () => {
  const effects = resolveEffects({ saturation: 0.88, contrast: 1.08, temperature: 0.08, vignette: 0.16, grain: 0.012, bloom: { strength: 0.25, radius: 2 } });
  const packed = packPostUniforms(new Float32Array(POST_UNIFORM_FLOATS), { width: 960, height: 540, effects, time: 1.5 });
  const expected = [960, 540, 0, 0, 0.88, 1.08, 0.08, 0.16, 0.012, 0.25, 1.5, 1, 0, 1 / 480, 1 / 270, 0, 1];
  expected.forEach((value, index) => assert.ok(Math.abs(packed[index] - value) < 1e-6, `slot ${index}`));
  const plain = packPostUniforms(new Float32Array(POST_UNIFORM_FLOATS), { width: 4, height: 2, effects: resolveEffects({}) });
  assert.deepEqual([...plain], [4, 2, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, Math.fround(1 / 2), Math.fround(1), 0, 1, 0, 0, 0], 'the exposure scale slot is 1 until the auto exposure pass copies over it');
  assert.equal(AUTO_EXPOSURE_SCALE_OFFSET, 16 * 4);
});

test('the post uniforms carry the occlusion strength and the texel size of the half resolution occlusion target', () => {
  const effects = resolveEffects({ ambientOcclusion: 0.8 });
  assert.equal(webGpuPostEffectsActive(effects), true);
  const packed = packPostUniforms(new Float32Array(POST_UNIFORM_FLOATS), { width: 961, height: 540, effects });
  assert.ok(Math.abs(packed[12] - 0.8) < 1e-6);
  assert.ok(Math.abs(packed[13] - 1 / 481) < 1e-7, 'the target is ceil(width / 2) wide');
  assert.ok(Math.abs(packed[14] - 1 / 270) < 1e-7);
  const off = packPostUniforms(new Float32Array(POST_UNIFORM_FLOATS), { width: 960, height: 540, effects: resolveEffects({}) });
  assert.equal(off[12], 0, 'no occlusion packs a zero strength');
});

test('the post shader applies occlusion after the edge select and before bloom like the WebGL2 post pass', () => {
  const shader = createWebGpuPostShader({ viewTransform: 'aces' });
  assert.match(shader, /@binding\(4\) var occlusionTexture: texture_2d<f32>/);
  const order = ['occlusionTexture', 'directShare', 'bloomTexture, frameSampler'];
  let position = -1;
  for (const marker of order) {
    const found = shader.indexOf(marker, position + 1);
    assert.ok(found > position, `${marker} comes after the step before it`);
    position = found;
  }
  assert.match(shader, /1\.0 \/ \(1\.0 \+ 0\.4 \* /);
});

test('a bloom pass packs its texel size, threshold, mode and weight and clears the padding', () => {
  const target = new Float32Array(8).fill(9);
  packBloomPassUniforms(target, { texelWidth: 0.5, texelHeight: 0.25, threshold: 1, passMode: 2, mixWeight: 0.9 });
  assert.deepEqual([...target], [0.5, 0.25, 1, 2, Math.fround(0.9), 0, 0, 0]);
});

test('the post shader adds bloom before the view transform and grades after it in the WebGL2 order', () => {
  const shader = createWebGpuPostShader({ viewTransform: 'aces' });
  const order = ['bloomTexture, frameSampler', 'selectedViewTransform(color)', 'post.grade.x', 'post.grade.y', 'post.grade.z', 'post.grade.w * dot(centered', 'floor(post.finish.z * 24.0)', 'outputDither(glPixel'];
  let position = -1;
  for (const marker of order) {
    const found = shader.indexOf(marker, position + 1);
    assert.ok(found > position, `${marker} comes after the step before it`);
    position = found;
  }
  assert.match(shader, /post\.resolution\.y - input\.clipPosition\.y/, 'the grain row counts from the bottom like gl_FragCoord');
  assert.match(shader, /52\.9829189/);
});

test('the bloom shader keeps the WebGL2 taps, thresholds and weights', () => {
  const shader = createWebGpuBloomShader();
  for (const fragment of ['karisWeight', '0.2126, 0.7152, 0.0722', 'max(luma - 2.0, 0.0) * 0.25', '* 0.0625', 'weightCenter = 0.5', '* 0.125', 'bloomPass.mixWeight']) {
    assert.ok(shader.includes(fragment), fragment);
  }
  assert.doesNotMatch(shader, /undefined/);
});

function fakeDevice() {
  const record = { textures: [], buffers: [], passes: [], writes: [] };
  const device = {
    queue: { writeBuffer: (buffer, _offset, data) => record.writes.push({ label: buffer.label, data: [...data] }) },
    createBindGroupLayout: descriptor => descriptor,
    createShaderModule: descriptor => descriptor,
    createPipelineLayout: descriptor => descriptor,
    createRenderPipeline: descriptor => descriptor,
    createBindGroup: descriptor => descriptor,
    createBuffer: descriptor => { const buffer = { ...descriptor, destroy() {} }; record.buffers.push(buffer); return buffer; },
    createTexture: descriptor => {
      const texture = { ...descriptor, destroy() {}, createView: () => ({ of: descriptor.label }) };
      record.textures.push(texture);
      return texture;
    },
  };
  const encoder = {
    beginRenderPass: descriptor => {
      const pass = { label: descriptor.label, loadOp: descriptor.colorAttachments[0].loadOp, view: descriptor.colorAttachments[0].view.of, draws: 0 };
      record.passes.push(pass);
      return { setPipeline() {}, setBindGroup() {}, draw() { pass.draws += 1; }, end() {} };
    },
  };
  return { device, encoder, record };
}

test('the bloom chain builds the half-resolution mip pyramid and records extract, downsample and upsample passes', () => {
  const { device, encoder, record } = fakeDevice();
  const chain = new WebGpuBloomChain(device, { sampler: {}, sourceView: {}, width: 960, height: 540 });
  assert.deepEqual(record.textures.map(texture => texture.size.slice(0, 2)), bloomMipDimensions(480, 270).map(level => [level.width, level.height]));
  assert.ok(record.textures.every(texture => texture.format === 'rgba16float'));
  const recorded = chain.record(encoder, { threshold: 1, radius: 1 });
  const plan = bloomPyramidPlan(record.textures.length, 1);
  assert.equal(recorded, plan.activeLevels + plan.upsampleWeights.length);
  assert.equal(record.passes.length, recorded);
  assert.deepEqual(record.passes.slice(0, plan.activeLevels).map(pass => pass.loadOp), Array(plan.activeLevels).fill('clear'));
  assert.deepEqual(record.passes.slice(plan.activeLevels).map(pass => pass.loadOp), Array(plan.upsampleWeights.length).fill('load'));
  assert.equal(chain.resultView, chain.levels[0].view);
  const extract = record.writes[0].data;
  assert.deepEqual(extract.slice(0, 4), [1 / 960, 1 / 540, 1, 0].map(Math.fround));
  chain.dispose();
});

test('frame finishing uses spare slots and resets them for the next frame (#4361)', () => {
  const target = new Float32Array(POST_UNIFORM_FLOATS);
  const effects = resolveEffects({ vignette: 0.1, grain: 0.01, bloom: { strength: 1, keepHue: true } });
  const frame = { fade: 0.25, monochrome: 0.75, cinematic: true };
  for (const [field, value] of Object.entries(frame)) {
    assert.equal(webGpuPostEffectsActive(resolveEffects({}), { [field]: value }), true);
  }
  packPostUniforms(target, { width: 8, height: 8, effects, frame });
  assert.deepEqual([...target.slice(16)], [1, 0.75, 0.25, 1]);
  assert.equal(target[7], Math.fround(0.30));
  assert.equal(target[8], Math.fround(0.028));
  packPostUniforms(target, { width: 8, height: 8, effects: resolveEffects({}) });
  assert.deepEqual([...target.slice(16)], [1, 0, 0, 0]);
  assert.deepEqual([...target.slice(7, 9)], [0, 0]);
});

test('transparent HDR grades straight colour and restores coverage after finishing (#4361)', () => {
  const shader = createWebGpuPostShader({ transparent: true });
  const markers = [
    'let coverage = center.a',
    'center.rgb / max(coverage, 0.00001)',
    'selectedViewTransform(color)',
    'outputDither(glPixel',
    'color * coverage, coverage',
  ];
  let last = -1;
  for (const marker of markers) {
    const index = shader.indexOf(marker, last + 1);
    assert.ok(index > last, marker);
    last = index;
  }
  assert.ok(!shader.includes('northwestLuma'));
  const opaque = createWebGpuPostShader();
  assert.ok(opaque.includes('northwestLuma'));
  assert.ok(!opaque.includes('center.a'));
});

test('auto keeps transparent HDR frames on WebGPU and preserves alpha on resize (#4361)', async () => {
  const options = { transparent: true, hdr: true, ground: false };
  assert.equal(supportsWebGpuGlazeScene([], options).supported, true);
  assert.equal(supportsWebGpuGlazeScene([], { ...options, hdr: false }).supported, true);
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const renderer = await createGlazeRenderer(mock.canvas, [], options);
    assert.equal(renderer.device, mock.device);
    assert.equal(mock.webgpuContext.configured.alphaMode, 'premultiplied');
    assert.equal(renderer.hdrColorFormat, 'rgba16float');
    assert.ok(renderer.pipelines.postPipeline.fragment.module.code.includes('color * coverage, coverage'));
    renderer.resize(320, 240);
    assert.equal(mock.webgpuContext.configured.alphaMode, 'premultiplied');
    renderer.dispose();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('direct transparent rendering clears alpha with and without MSAA (#4361)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    for (const samples of [1, 4]) {
      const options = { transparent: true, world: false, ground: false, samples };
      const renderer = await createGlazeRenderer(mock.canvas, [], options);
      try {
        assert.equal(renderer.device, mock.device);
        assert.equal(renderer.hdr, false);
        renderer.resize(320, 240);
        assert.equal(mock.webgpuContext.configured.alphaMode, 'premultiplied');
        const frame = { eye: [0, 2, 6], target: [0, 0.5, 0], fov: 45 };
        const start = mock.created.renderPasses.length;
        renderer.render(frame);
        const passes = mock.created.renderPasses.slice(start);
        const opaque = passes.find(pass => pass.label === 'glaze-webgpu-opaque-pass');
        assert.equal(opaque.clearValue.a, 0);
        assert.equal(Boolean(opaque.resolveTarget), samples > 1);
        assert.throws(() => renderer.render({ ...frame, fade: 0.5 }), /hdr: true/);
      } finally {
        renderer.dispose();
      }
    }
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('post shader places linearOutput before tone mapping and look after grain before fade and dither (#4361)', () => {
  const shader = createWebGpuPostShader({ viewTransform: 'aces' });
  const order = [
    'bloomTexture, frameSampler',
    'post.resolution.w > 0.5',
    'post.exposure.x',
    'selectedViewTransform(color)',
    'floor(post.finish.z * 24.0)',
    'post.resolution.z > 0.5',
    'textureSampleLevel(lookTexture, frameSampler, lookCoordinate, 0.0)',
    '1.0 - post.exposure.z',
    'outputDither(glPixel',
  ];
  let previous = -1;
  for (const marker of order) {
    const position = shader.indexOf(marker, previous + 1);
    assert.ok(position > previous, marker);
    previous = position;
  }
  const uniforms = packPostUniforms(new Float32Array(POST_UNIFORM_FLOATS), {
    width: 16, height: 8, effects: resolveEffects({}), hasLook: true, linearOutput: true,
  });
  assert.deepEqual([...uniforms.slice(0, 4)], [16, 8, 1, 1]);
  assert.equal(webGpuPostEffectsActive(resolveEffects({}), { linearOutput: true }), true);
  assert.equal(webGpuPostEffectsActive(resolveEffects({}), {}, { hasLook: true }), true);
});

test('look LUT resolver supports named looks, catalog cubes and parsed tables and rejects invalid inputs (#4361)', () => {
  assert.equal(resolveWebGpuLook(null), null);
  const warm = resolveWebGpuLook('warm');
  assert.equal(warm.size, 17);
  const bytes = packLookTextureBytes(warm);
  assert.equal(bytes.length, 17 ** 3 * 4);
  assert.equal(bytes[3], 255);
  const identityText = 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
  const parsed = parseCube(identityText);
  assert.equal(resolveWebGpuLook(parsed), parsed);
  registerCatalogLook('noir', parsed);
  assert.equal(resolveWebGpuLook('noir'), parsed);
  assert.throws(() => resolveWebGpuLook({ size: 1, data: new Float32Array(3) }), /parseCube/);
  assert.throws(() => resolveWebGpuLook({}), /parseCube/);
});

test('float16 decoder and read region validation match IEEE 754 and float-output bounds (#4361)', () => {
  assert.equal(float16ToFloat32(0x0000), 0);
  assert.equal(float16ToFloat32(0x3c00), 1);
  assert.equal(float16ToFloat32(0x4000), 2);
  assert.equal(float16ToFloat32(0x3800), 0.5);
  assert.equal(float16ToFloat32(0xc000), -2);
  assert.equal(float16ToFloat32(0x7c00), Infinity);
  assert.ok(Number.isNaN(float16ToFloat32(0x7e00)));
  assert.ok(Math.abs(float16ToFloat32(0x0001) - 2 ** -24) < 1e-12);
  assert.deepEqual(validateReadRegion(16, 8), { x: 0, y: 0, width: 16, height: 8 });
  assert.throws(() => validateReadRegion(0, 8), /positive integers/);
  assert.throws(() => validateReadRegion(16, 8, { x: 0, y: 0, width: 1.5, height: 4 }), /integer/);
  assert.throws(() => validateReadRegion(16, 8, { x: 10, y: 0, width: 8, height: 4 }), /outside/);
});

test('WebGPU renderer syncs looks, composites overlays, reads float pixels and reads depth (#4361)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const renderer = await createGlazeRenderer(mock.canvas, [], { hdr: true, depth: true, look: 'warm', ground: false, samples: 4 });
    try {
      assert.equal(renderer.depth, true);
      assert.ok(renderer.depthTexture !== null);
      assert.equal(renderer.look?.size, 17);
      assert.ok(mock.created.writeTextures.some(write => write.label === 'glaze-webgpu-look'));

      const frame = { eye: [0, 2, 6], target: [0, 0.5, 0], fov: 45 };
      renderer.render(frame);
      const opaque = mock.created.renderPasses.find(pass => pass.label === 'glaze-webgpu-opaque-pass');
      assert.equal(opaque.depthStoreOp, 'store');

      // Dynamic per-frame look switching uploads the new LUT without rebuilding pipelines.
      renderer.render({ ...frame, environment: { look: 'cool' } });
      assert.equal(renderer.lookSource, 'cool');

      // 2D overlay compositing uploads premultiplied pixels and draws with loadOp load.
      const overlayCanvas = { width: 640, height: 360 };
      renderer.drawOverlayCanvas(overlayCanvas, { brightness: 0.75, dipColour: [0.2, 0.1, 0] });
      assert.equal(mock.created.externalImageCopies.length, 1);
      assert.equal(mock.created.externalImageCopies[0].premultipliedAlpha, true);
      assert.ok(createWebGpuOverlayShader().includes('overlay.rgb * alpha'));
      assert.ok(mock.created.renderPasses.some(pass => pass.label === 'glaze-webgpu-overlay-pass'));

      // Float output readback renders linearOutput into an rgba16float target and copies the requested region.
      const linearPixels = await renderer.readFloatPixels({ ...frame, linearOutput: true }, { x: 2, y: 4, width: 8, height: 6 });
      assert.ok(linearPixels instanceof Float32Array);
      assert.equal(linearPixels.length, 8 * 6 * 4);
      assert.ok(mock.created.textureToBufferCopies.some(copy => copy.label === 'glaze-webgpu-float-output' && copy.origin[0] === 2 && copy.origin[1] === 4));

      // Depth readback resolves sample 0 of the depth buffer into r32float and returns a Float32Array.
      assert.match(createWebGpuDepthResolveShader({ multisampled: true }), /texture_depth_multisampled_2d/);
      assert.match(createWebGpuDepthResolveShader({ multisampled: false }), /texture_depth_2d/);
      const depthValues = await renderer.readDepth({ x: 0, y: 0, width: 8, height: 6 });
      assert.ok(depthValues instanceof Float32Array);
      assert.equal(depthValues.length, 8 * 6);
      assert.ok(mock.created.textureToBufferCopies.some(copy => copy.label === 'glaze-webgpu-depth-resolve-texture'));
    } finally {
      renderer.dispose();
    }

    // Without depth or HDR, readDepth and readFloatPixels throw clear messages.
    const plain = await createGlazeRenderer(mock.canvas, [], { hdr: false, depth: false, ground: false });
    try {
      assert.equal(plain.depthTexture, null);
      await assert.rejects(() => plain.readDepth(), /depth: true/);
      await assert.rejects(() => plain.readFloatPixels({ eye: [0, 2, 6] }), /hdr: true/);
      assert.throws(() => plain.render({ eye: [0, 2, 6], linearOutput: true }), /hdr: true/);
      assert.throws(() => plain.render({ eye: [0, 2, 6], environment: { look: 'warm' } }), /hdr: true/);
    } finally {
      plain.dispose();
    }
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});
