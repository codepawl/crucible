import assert from 'node:assert/strict';
import test from 'node:test';

import { WebGPUGlazeRenderer, supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from '../src/glaze-backend-webgpu.js';
import {
  USER_PASS_ANTIALIAS_WGSL,
  USER_PASS_BLOCK_ENLARGE_WGSL,
  USER_PASS_COPY_WGSL,
  buildWebGpuUserPassWgsl,
  createUserPassDepthResolveShader,
  flipLutRows,
  formatWebGpuUserPassError,
  installWebGpuUserPasses,
  packUserPassUniforms,
  webGpuUserPassesRefusal,
} from '../src/glaze-webgpu-user-pass.js';
import { installWebGpuPixelGrid } from '../src/glaze-webgpu-pixel-grid.js';
import { installPixelGrid } from '../src/pixel-grid.js';
import { installRenderPasses } from '../src/render-passes.js';
import { installUserPasses, normalizeUserPasses } from '../src/user-pass.js';
import { previewHarness } from './support/preview-harness.mjs';

function createMockGpu() {
  const calls = [];
  const writtenBuffers = [];
  const writtenTextures = [];
  let textureId = 0;
  const createPassRecorder = label => ({
    label,
    setPipeline(pipeline) { calls.push(['setPipeline', label, pipeline.label]); },
    setBindGroup(index, group) { calls.push(['setBindGroup', label, index, group.label]); },
    setVertexBuffer() {},
    setIndexBuffer() {},
    draw(vertices, instances) { calls.push(['draw', label, vertices, instances]); },
    drawIndexed(indices, instances) { calls.push(['drawIndexed', label, indices, instances]); },
    end() { calls.push(['endPass', label]); },
  });
  const device = {
    features: new Set(['rg11b10ufloat-renderable']),
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeBuffer(buffer, offset, data) {
        writtenBuffers.push({ label: buffer.label, offset, byteLength: data?.byteLength ?? 0 });
      },
      writeTexture(destination, data, layout, size) {
        writtenTextures.push({ label: destination.texture.label, bytes: new Uint8Array(data.buffer ?? data), layout, size });
      },
      submit(commands) { calls.push(['submit', commands.length]); },
    },
    createBuffer(descriptor) {
      return {
        label: descriptor?.label,
        size: descriptor?.size ?? 0,
        destroy() { calls.push(['destroyBuffer', descriptor?.label]); },
      };
    },
    createTexture(descriptor) {
      const id = ++textureId;
      return {
        id,
        label: descriptor?.label,
        size: descriptor?.size,
        format: descriptor?.format,
        createView() { return { id, label: `${descriptor?.label}-view` }; },
        destroy() { calls.push(['destroyTexture', descriptor?.label, id]); },
      };
    },
    createSampler(descriptor) { return { label: descriptor?.label, descriptor }; },
    createBindGroupLayout(descriptor) { return { label: descriptor?.label, entries: descriptor?.entries }; },
    createBindGroup(descriptor) {
      calls.push(['bindGroup', descriptor?.label, descriptor?.entries?.length]);
      return { label: descriptor?.label, entries: descriptor?.entries };
    },
    createPipelineLayout(descriptor) { return { label: descriptor?.label }; },
    createShaderModule(descriptor) {
      calls.push(['shaderModule', descriptor?.label]);
      return { label: descriptor?.label, code: descriptor?.code };
    },
    createRenderPipeline(descriptor) {
      calls.push(['renderPipeline', descriptor?.label]);
      return { label: descriptor?.label };
    },
    createCommandEncoder(descriptor) {
      return {
        beginRenderPass(passDescriptor) {
          calls.push(['beginPass', passDescriptor?.label, passDescriptor?.colorAttachments?.[0]?.view?.label ?? null]);
          return createPassRecorder(passDescriptor?.label);
        },
        copyTextureToTexture(source, destination, size) {
          calls.push(['copyTextureToTexture', source?.texture?.label, destination?.texture?.label, size]);
        },
        finish() { return { label: descriptor?.label }; },
      };
    },
  };
  const canvas = { width: 320, height: 180, clientWidth: 320, clientHeight: 180 };
  const backend = {
    device,
    gpu: 'mock-gpu',
    format: 'bgra8unorm',
    canvas,
    context: {
      getCurrentTexture() {
        return { createView() { return { label: 'swap-view' }; } };
      },
    },
    resize(width, height) {
      if (width !== undefined) canvas.width = width;
      if (height !== undefined) canvas.height = height;
    },
    dispose() {},
  };
  return { backend, calls, canvas, writtenBuffers, writtenTextures };
}

const samplePart = {
  name: 'cube',
  geometry: {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  },
  matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  material: { color: [0.7, 0.3, 0.2], roughness: 0.4, metallic: 0.1 },
};

const passModules = {
  pixelGrid: { installWebGpuPixelGrid },
  userPass: { installWebGpuUserPasses },
};

test('buildWebGpuUserPassWgsl translates all user-pass inputs, needs, luts, const arrays and uniforms', () => {
  const [pass] = normalizeUserPasses([{
    name: 'full-probe',
    needs: ['normal', 'objectId', 'albedo', 'emission'],
    objects: ['cube'],
    luts: {
      palette: { colors: [['#102030', '#405060'], ['#708090', '#ff00ff']] },
    },
    uniforms: {
      gain: 1.5,
      tint: [0.9, 0.8, 0.7],
      pair: [1, 2],
      rgba: [0.1, 0.2, 0.3, 1.0],
      mode: { type: 'int', value: 2 },
    },
    fragment: `const float bayer[4] = float[4](0.0, 2.0, 3.0, 1.0);
      vec4 userPass(vec2 uv) {
        vec3 base = texture(sceneColor, uv).rgb;
        float d = depthAt(uv);
        vec3 wp = worldPointAt(uv);
        vec3 wn = worldNormalAt(uv);
        vec2 pfp = pixelFootprintAt(uv);
        float wfp = worldFootprintAt(uv, vec3(0.0, 1.0, 0.0));
        float line = bandLimitedLine(wp.y, 0.12, 1.5 * wfp, wfp);
        int slot = objectSlotAt(uv);
        int rawId = objectIdAt(uv);
        vec3 n = normalAt(uv);
        vec3 a = albedoAt(uv);
        vec3 e = emissionAt(uv);
        ivec2 cell = ivec2(gl_FragCoord.xy) & 1;
        float b = bayer[cell.y * 2 + cell.x];
        vec3 lutColor = texelFetch(palette, ivec2(0, 1), 0).rgb;
        vec3 outColor = (base + wn + n + a + e + lutColor + tint + vec3(d + line + b + time + pfp.x + pair.x + rgba.w + length(cameraEye) + resolution.x)) * gain;
        if (slot >= 0 && rawId > 0 && mode == 2) return vec4(outColor, 1.0);
        return vec4(base, 1.0);
      }`,
  }]);

  const built = buildWebGpuUserPassWgsl(pass);
  assert.equal(built.ok, true, built.reason);
  assert.equal(built.usesDepth, true);
  assert.deepEqual(built.capturedNeeds, ['normal', 'albedo', 'emission']);
  assert.deepEqual(built.lutNames, ['palette']);
  assert.deepEqual(built.uniformNames, ['gain', 'mode', 'pair', 'rgba', 'tint']);
  for (const snippet of [
    'var u67_sceneColor: texture_2d<f32>;',
    'var u67_sceneDepth: texture_2d<f32>;',
    'var u67_sceneObjectIds: texture_2d<f32>;',
    'var u67_sceneNormal: texture_2d<f32>;',
    'var u67_sceneAlbedo: texture_2d<f32>;',
    'var u67_sceneEmission: texture_2d<f32>;',
    'var u67_lut0: texture_2d<f32>;',
    'fn u67_depthAt(',
    'fn u67_worldPointAt(',
    'fn u67_worldNormalAt(',
    'fn u67_pixelFootprintAt(',
    'fn u67_worldFootprintAt(',
    'fn u67_bandLimitedLine(',
    'fn u67_objectSlotAt(',
    'fn u67_normalAt(',
    'fn u67_objectIdAt(',
    'fn u67_albedoAt(',
    'fn u67_emissionAt(',
    'fn u67_userPass(',
    'u67_glFragCoord',
  ]) {
    assert.ok(built.code.includes(snippet), `expected WGSL to include ${snippet}`);
  }
  assert.equal(webGpuUserPassesRefusal([pass]), null);
});

test('buildWebGpuUserPassWgsl marks usesDepth false when snippet only samples sceneColor', () => {
  const [pass] = normalizeUserPasses([{
    name: 'plain-tint',
    fragment: 'vec4 userPass(vec2 uv) { return texture(sceneColor, uv) * 0.5; }',
  }]);
  const built = buildWebGpuUserPassWgsl(pass);
  assert.equal(built.ok, true);
  assert.equal(built.usesDepth, false);
});

test('auxiliary shaders and helpers match expected WebGPU formats and row flipping', () => {
  assert.ok(createUserPassDepthResolveShader({ multisampled: true, reversedDepth: true }).includes('1.0 - textureLoad(sceneDepth, pixel, 0)'));
  assert.ok(createUserPassDepthResolveShader({ multisampled: false, reversedDepth: false }).includes('texture_depth_2d'));
  assert.ok(USER_PASS_COPY_WGSL.includes('textureSampleLevel(sourceTexture, nearestSampler'));
  assert.ok(USER_PASS_BLOCK_ENLARGE_WGSL.includes('textureLoad(sourceTexture'));
  assert.ok(USER_PASS_ANTIALIAS_WGSL.includes('fn lumaOf('));

  const singleRow = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(flipLutRows(singleRow, 2, 1), singleRow);
  const twoRows = new Uint8Array([1, 2, 3, 4, 9, 10, 11, 12]);
  assert.deepEqual(flipLutRows(twoRows, 1, 2), new Uint8Array([9, 10, 11, 12, 1, 2, 3, 4]));

  const packed = new ArrayBuffer(224 * 4);
  packUserPassUniforms(packed, {
    inverseViewProjection: Float32Array.from({ length: 16 }, (_, index) => index + 1),
    resolution: [320, 180],
    time: 2.5,
    cameraEye: [1, 2, 3],
    uvScale: [1, 1],
    uvOffset: [0, 0],
    targetWidth: 320,
    targetHeight: 180,
    identifiers: [7, 11],
    slots: [0, 1],
    uniformNames: ['flag', 'gain', 'tint'],
    uniforms: {
      flag: { type: 'int', value: 3 },
      gain: { type: 'float', value: 0.75 },
      tint: { type: 'vec3', value: [0.2, 0.4, 0.6] },
    },
  });
  const floats = new Float32Array(packed);
  const ints = new Int32Array(packed);
  assert.equal(floats[0], 1);
  assert.equal(floats[16], 320);
  assert.equal(floats[17], 180);
  assert.equal(floats[18], 2.5);
  assert.equal(floats[23], 2);
  assert.equal(ints[32], 7);
  assert.equal(ints[33], 11);
  assert.equal(ints[96], 0);
  assert.equal(ints[97], 1);
  assert.equal(ints[160], 3);
  assert.equal(floats[164], 0.75);
  assert.deepEqual(Array.from(floats.slice(168, 171)).map(v => Number(v.toFixed(2))), [0.2, 0.4, 0.6]);

  const formatted = formatWebGpuUserPassError('broken', {
    reason: 'unsupported syntax',
    line: 2,
    column: 5,
    snippet: 'vec4 userPass(vec2 uv) {\n  return texture(sceneColor, uv);\n}',
  });
  assert.match(formatted.message, /Post pass "broken" failed to translate to WGSL/);
  assert.match(formatted.message, /snippet line 2, column 5: unsupported syntax/);
  assert.match(formatted.message, /return texture\(sceneColor, uv\);/);
});

test('installUserPasses runs on WebGPUGlazeRenderer with target pooling, FXAA, scale/offset and cleanup', () => {
  const { backend, calls } = createMockGpu();
  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: true, ground: false, passes: [installUserPasses] }, { passModules });
  assert.ok(renderer.userPasses);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 4], passTime: 1.5 }).supported, true);

  const eightPasses = Array.from({ length: 8 }, (_, index) => ({
    name: `pass${index}`,
    fragment: 'vec4 userPass(vec2 uv) { return texture(sceneColor, uv); }',
  }));
  renderer.userPasses.set(eightPasses);
  assert.equal(renderer.userPasses.passes.length, 8);
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], passTime: 1.5 });

  // 8 passes + 1 FXAA smoothing pass = 9 user-pass render passes, using at most 2 pool targets (8 full-size passes ping-pong).
  const passDraws = calls.filter(entry => entry[0] === 'beginPass' && entry[1].startsWith('glaze-webgpu-user-pass-pass'));
  assert.equal(passDraws.length, 8);
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-user-pass-fxaa'));
  assert.equal(renderer.stats.textureBytes, 2 * 320 * 180 * 4);

  // Switch to antialias off + scale < 1 + offset -> runs copy pass, prunes unused pool targets.
  calls.length = 0;
  renderer.userPasses.setAntialias('off');
  renderer.userPasses.set([
    { name: 'small', scale: 0.25, offset: [0.5, -0.25], fragment: 'vec4 userPass(vec2 uv) { return texture(sceneColor, uv); }' },
    { name: 'finish', scale: 1, fragment: 'vec4 userPass(vec2 uv) { return texture(sceneColor, uv); }' },
  ]);
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0] });
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-user-pass-small'));
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-user-pass-copy'));
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-user-pass-finish'));
  assert.ok(!calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-user-pass-fxaa'));

  renderer.releasePostTargets();
  assert.equal(renderer.stats.textureBytes, 0);
  renderer.dispose();
  assert.ok(calls.some(entry => entry[0] === 'destroyBuffer' && entry[1] === 'glaze-webgpu-user-pass-uniforms'));
});

test('installUserPasses draws G-buffer needs, reuses host objectId pass, uploads LUTs and resolves depth when read', () => {
  const { backend, calls, writtenTextures } = createMockGpu();
  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: true, ground: false, passes: [installRenderPasses, installUserPasses] }, { passModules });
  renderer.userPasses.setAntialias('off');
  renderer.userPasses.set([{
    name: 'gbuf',
    objects: ['cube'],
    needs: ['normal', 'objectId', 'albedo', 'emission'],
    luts: { palette: { colors: [['#000000', '#ffffff'], ['#102030', '#ff00ff']] } },
    fragment: `vec4 userPass(vec2 uv) {
      int slot = objectSlotAt(uv);
      int id = objectIdAt(uv);
      vec3 c = normalAt(uv) + albedoAt(uv) + emissionAt(uv) + vec3(depthAt(uv));
      vec3 lut = texelFetch(palette, ivec2(1, 1), 0).rgb;
      return vec4(slot >= 0 && id > 0 ? lut : c, 1.0);
    }`,
  }]);

  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0] });
  for (const passLabel of [
    'glaze-webgpu-pass-normal',
    'glaze-webgpu-pass-albedo',
    'glaze-webgpu-pass-emission',
    'glaze-webgpu-pass-objectId',
    'glaze-webgpu-user-pass-depth-resolve',
    'glaze-webgpu-user-pass-gbuf',
  ]) {
    assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === passLabel), `expected pass ${passLabel}`);
  }
  const lutUpload = writtenTextures.find(entry => entry.label === 'glaze-webgpu-user-pass-lut-gbuf:palette');
  assert.ok(lutUpload, 'expected LUT texture upload');
  // Row 1 (#102030, #ff00ff) was flipped to WebGPU row 0.
  assert.deepEqual(Array.from(lutUpload.bytes.slice(0, 8)), [0x10, 0x20, 0x30, 0xff, 0xff, 0x00, 0xff, 0xff]);

  // Host-drawn objectId right before render(frame) for an objects-only pass is not drawn twice.
  renderer.userPasses.set([{
    name: 'mask-only',
    objects: ['cube'],
    fragment: 'vec4 userPass(vec2 uv) { return vec4(vec3(objectSlotAt(uv) >= 0 ? 1.0 : 0.0), 1.0); }',
  }]);
  calls.length = 0;
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], pass: 'objectId' });
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0] });
  const objectIdPasses = calls.filter(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-pass-objectId');
  assert.equal(objectIdPasses.length, 1, 'host-drawn objectId pass should be reused');
  renderer.dispose();
});

test('installUserPasses throws actionable error when objects or needs lack installRenderPasses', () => {
  const { backend } = createMockGpu();
  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: true, ground: false, passes: [installUserPasses] }, { passModules });
  renderer.userPasses.set([{
    name: 'needs-normal',
    needs: ['normal'],
    fragment: 'vec4 userPass(vec2 uv) { return vec4(normalAt(uv), 1.0); }',
  }]);
  assert.throws(() => renderer.render({ eye: [0, 1, 4], target: [0, 0, 0] }), /installRenderPasses/);
  renderer.dispose();
});

test('installUserPasses chains cleanly with installPixelGrid block enlargement and non-HDR renderers', () => {
  const { backend, calls } = createMockGpu();
  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: false, ground: false, samples: 1, pixelRatio: 1, passes: [installUserPasses, installPixelGrid] }, { passModules });
  renderer.pixelGrid.set({ width: 120, height: 68, pad: 2 });
  renderer.userPasses.set([{
    name: 'blocks',
    scale: 0.5,
    offset: [0.5, 0],
    fragment: 'vec4 userPass(vec2 uv) { return texture(sceneColor, uv); }',
  }]);
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], projection: 'orthographic', orthographicHeight: 4 });
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-user-pass-blocks'));
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-user-pass-enlarge'));
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-pixel-grid-present'));
  renderer.dispose();
});

test('agent preview no longer unconditionally pins postPasses to WebGL2', () => {
  const { webGl2OnlyPreviewFeature } = previewHarness();
  assert.equal(webGl2OnlyPreviewFeature({
    environment: {},
    postPasses: [{ name: 'tint', fragment: 'vec4 userPass(vec2 uv) { return texture(sceneColor, uv); }' }],
  }, {}), null);
});

test('untranslatable user passes fail closed with snippet line numbers and missing passModules.userPass throws clearly', () => {
  const badPass = normalizeUserPasses([{
    name: 'bad-syntax',
    fragment: 'vec4 userPass(vec2 uv) {\n  vec3 x = switch;\n  return vec4(x, 1.0);\n}',
  }])[0];
  const built = buildWebGpuUserPassWgsl(badPass);
  assert.equal(built.ok, false);
  assert.match(webGpuUserPassesRefusal([badPass]), /user pass "bad-syntax" requires WebGL2/);

  const { backend } = createMockGpu();
  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: true, ground: false, passes: [installUserPasses] }, { passModules });
  renderer.userPasses.set([badPass]);
  assert.throws(() => renderer.render({ eye: [0, 1, 4], target: [0, 0, 0] }), /Post pass "bad-syntax" failed to translate to WGSL/);
  renderer.dispose();

  const noModule = createMockGpu();
  assert.throws(
    () => new WebGPUGlazeRenderer(noModule.backend, [samplePart], { hdr: true, ground: false, passes: [installUserPasses] }, { passModules: {} }),
    /installUserPasses needs the user pass module/,
  );
});
