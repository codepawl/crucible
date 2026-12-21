import assert from 'node:assert/strict';
import test from 'node:test';

import { mat4 } from 'gl-matrix';
import { box } from '../src/geometry.js';
import { normalizeMaterialSnippet } from '../src/material-snippet.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { WebGPUGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';
import { createWebGpuOpaqueShader, createWebGpuShadowShader, createWebGpuTintShadowShader } from '../src/glaze-webgpu-shaders.js';
import * as materialSnippetModule from '../src/glaze-webgpu-material-snippet.js';
import * as waterModule from '../src/glaze-webgpu-water.js';
import { translateMaterialSnippet } from '../src/glaze-webgpu-snippet-support.js';

function createFakeWebGpuDevice() {
  const shaderModules = [];
  const writes = [];
  const device = {
    features: new Set(),
    limits: { maxStorageBuffersPerShaderStage: 16, maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 1 << 30 },
    queue: {
      writeBuffer(buffer, offset, data, dataOffset = 0, byteLength = data?.byteLength ?? 0) {
        writes.push({ label: buffer.label, offset, byteLength });
      },
      writeTexture() {},
      submit() {},
    },
    createBuffer: descriptor => ({ ...descriptor, destroy() {} }),
    createTexture: descriptor => ({ ...descriptor, createView: () => ({ label: descriptor.label }), destroy() {} }),
    createSampler: descriptor => ({ ...descriptor }),
    createBindGroupLayout: descriptor => ({ ...descriptor }),
    createBindGroup: descriptor => ({ ...descriptor }),
    createPipelineLayout: descriptor => ({ ...descriptor }),
    createShaderModule(descriptor) {
      shaderModules.push(descriptor);
      return descriptor;
    },
    createRenderPipeline: descriptor => ({ ...descriptor }),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        draw() {},
        drawIndexed() {},
        end() {},
      }),
      copyTextureToBuffer() {},
      copyTextureToTexture() {},
      finish: () => ({}),
    }),
    pushErrorScope() {},
    async popErrorScope() { return null; },
  };
  return { device, shaderModules, writes };
}

function makeBoxPart(name, material, translation = [0, 0, 0]) {
  const geometry = box(0);
  const matrix = mat4.fromTranslation(mat4.create(), translation);
  return { name, geometry, matrix, material };
}

function makeBackend(device) {
  const format = 'bgra8unorm';
  const canvas = { width: 320, height: 180 };
  const swapTexture = device.createTexture({ label: 'swap', size: [320, 180, 1], format, usage: 0x10 });
  return {
    device,
    gpu: 'fake',
    canvas,
    format,
    context: { getCurrentTexture: () => swapTexture },
    resize(width, height) {
      canvas.width = width;
      canvas.height = height;
    },
    dispose() {},
  };
}

const DISSOLVE_GLSL = `float hash(vec2 cell) {
  return fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
}
void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition, float seconds) {
  if (hash(floor(worldPosition.xz * 6.0 + seconds)) < threshold) discard;
  color *= tint;
  alpha *= float(band) * 0.25;
}`;

const WATER_HOOK_GLSL = `void waterHook(inout vec3 color, WaterInputs water) {
  float band = floor(clamp(water.lit, 0.0, 0.999) * 4.0) / 3.0;
  color = mix(deep, shallow, band);
  if (water.foam > 0.5) color = vec3(1.0);
}`;

test('supportsWebGpuGlazeScene accepts translatable snippets and fails closed with #4363 on unsupported ones', () => {
  const validSnippet = normalizeMaterialSnippet({
    fragment: DISSOLVE_GLSL,
    uniforms: { threshold: 0.35, tint: [1, 0.8, 0.5], band: { type: 'int', value: 4 } },
  });
  const waterSnippet = normalizeMaterialSnippet({
    fragment: WATER_HOOK_GLSL,
    uniforms: { deep: [0.02, 0.1, 0.3], shallow: [0.2, 0.6, 0.8] },
  });
  const maskSnippet = normalizeMaterialSnippet({
    fragment: 'void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition) { if (texture(snippetMask, uv).r < 0.5) discard; }',
    mask: 'map',
  }, { hasMap: true });

  assert.equal(supportsWebGpuGlazeScene([makeBoxPart('a', { color: [0.8, 0.8, 0.8], snippet: validSnippet })]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([makeBoxPart('w', { color: [0.1, 0.3, 0.5], tag: 'water', snippet: waterSnippet })]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([makeBoxPart('m', { color: [1, 1, 1], snippet: maskSnippet })]).supported, true);

  const emptyVerdict = supportsWebGpuGlazeScene([makeBoxPart('bad', { color: [1, 1, 1], snippet: {} })]);
  assert.equal(emptyVerdict.supported, false);
  assert.match(emptyVerdict.reason, /\(WebGPU limit\)$/);

  const glassVerdict = supportsWebGpuGlazeScene([makeBoxPart('g', { color: [1, 1, 1], transmission: 0.8, snippet: validSnippet })]);
  assert.equal(glassVerdict.supported, false);
  assert.match(glassVerdict.reason, /glass.*\(WebGPU limit\)$/);

  const unsupportedGlsl = {
    feature: 's00000001',
    fragment: 'void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition) { mat2 inv = inverse(mat2(1.0)); color.x = inv[0].x; }',
    uniforms: {},
  };
  const unsupportedVerdict = supportsWebGpuGlazeScene([makeBoxPart('u', { color: [1, 1, 1], snippet: unsupportedGlsl })]);
  assert.equal(unsupportedVerdict.supported, false);
  assert.match(unsupportedVerdict.reason, /cannot translate to WGSL.*\(WebGPU limit\)$/);
});

test('generates WGSL hooks across lit, shadow, tint-shadow, and object-ID shaders', () => {
  const snippet = normalizeMaterialSnippet({
    fragment: DISSOLVE_GLSL,
    uniforms: { threshold: 0.35, tint: [1, 0.8, 0.5], band: { type: 'int', value: 4 } },
  });
  const translated = translateMaterialSnippet(snippet);
  assert.equal(translated.ok, true);
  assert.equal(translated.hasMaterialHook, true);
  assert.equal(translated.takesTime, true);
  const parts = materialSnippetModule.buildSnippetShaderParts(translated, 4);

  const litWgsl = createWebGpuOpaqueShader({ hasBaseMap: true, snippet: parts });
  assert.match(litWgsl, /^diagnostic\(off, derivative_uniformity\);/);
  assert.match(litWgsl, /u67_u_band: vec4<i32>,/);
  assert.match(litWgsl, /u67_u_threshold: vec4<f32>,/);
  assert.match(litWgsl, /u67_u_tint: vec4<f32>,/);
  assert.match(litWgsl, /u67_materialHook\(&color, &textureAlpha, input\.textureUv, input\.worldPosition, frame\.skyTopAndTime\.w\);/);
  assert.ok(litWgsl.indexOf('u67_materialHook(') < litWgsl.indexOf('if (rawAlpha < alphaCutoff)'), 'materialHook runs before alpha cutoff');

  const shadowWgsl = createWebGpuShadowShader({ alphaMask: true, snippet: parts });
  assert.match(shadowWgsl, /u67_snipPad: array<vec4<f32>, 4>,/);
  assert.match(shadowWgsl, /u67_materialHook\(&hookColor, &hookAlpha, input\.textureUv, input\.worldPosition, frame\.skyTopAndTime\.w\);/);

  const tintWgsl = createWebGpuTintShadowShader({ snippet: parts });
  assert.match(tintWgsl, /u67_materialHook\(&hookColor, &hookAlpha, input\.textureUv, input\.worldPosition, frame\.skyTopAndTime\.w\);/);

  const idWgsl = createWebGpuObjectIdShader({ snippet: parts });
  assert.match(idWgsl, /u67_snipPad: array<vec4<f32>, 4>,/);
  assert.match(idWgsl, /u67_materialHook\(&hookColor, &hookAlpha, input\.textureUv, input\.worldPosition, frame\.skyTopAndTime\.w\);/);

  const waterSnippet = normalizeMaterialSnippet({
    fragment: WATER_HOOK_GLSL,
    uniforms: { deep: [0.02, 0.1, 0.3], shallow: [0.2, 0.6, 0.8] },
  });
  const waterParts = materialSnippetModule.buildSnippetShaderParts(translateMaterialSnippet(waterSnippet), 0);
  const waterWgsl = createWebGpuOpaqueShader({
    hasBaseMap: true,
    water: waterModule.waterShaderParts({ surface: true }),
    snippet: waterParts,
  });
  assert.match(waterWgsl, /struct WaterInputs \{/);
  assert.match(waterWgsl, /u67_waterHook\(&radiance, WaterInputs\(normal, viewDirection, waterFoam, 0\.0, frame\.skyTopAndTime\.w,/);
});

test('WebGPUGlazeRenderer batches per uniform values, updates uniforms in place, and dirties timed shadows', () => {
  const { device, shaderModules, writes } = createFakeWebGpuDevice();
  const fragment = 'void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition, float seconds) { if (worldPosition.y + seconds * 0.1 > cutoff) discard; color *= tint; }';
  const snippetA = normalizeMaterialSnippet({ fragment, uniforms: { cutoff: 0.5, tint: [1, 0.2, 0.2] } });
  const snippetB = normalizeMaterialSnippet({ fragment, uniforms: { cutoff: 0.9, tint: [0.2, 0.4, 1] } });
  assert.equal(snippetA.feature, snippetB.feature);

  const partA = makeBoxPart('box-a', { color: [1, 1, 1], snippet: snippetA }, [-1, 0, 0]);
  const partB = makeBoxPart('box-b', { color: [1, 1, 1], snippet: snippetB }, [1, 0, 0]);
  assert.throws(
    () => new WebGPUGlazeRenderer(makeBackend(device), [partA, partB], { ground: false }),
    /material snippets need the snippet module/,
  );

  const renderer = new WebGPUGlazeRenderer(makeBackend(device), [partA, partB], { ground: false, hdr: false }, { materialSnippetModule });
  assert.equal(renderer.batches.length, 2, 'distinct uniform values batch separately');
  assert.equal(renderer.batches[0].snippet.shaderKey, renderer.batches[1].snippet.shaderKey, 'identical fragment shares shader module key');

  renderer.render({ eye: [0, 1.5, 4], target: [0, 0, 0], time: 0.25 });
  assert.ok(shaderModules.some(entry => entry.code.includes('u67_materialHook(&color')), 'lit snippet shader compiled');
  assert.ok(shaderModules.some(entry => entry.code.includes('u67_materialHook(&hookColor')), 'shadow snippet shader compiled');

  // Changing frame time with a 5-arg materialHook marks shadows dirty on next frame.
  renderer.shadowsDirty = false;
  renderer.render({ eye: [0, 1.5, 4], target: [0, 0, 0], time: 1.5 });
  assert.equal(renderer.lastSnippetShadowTime, 1.5);

  // Updating uniform values in place writes to the batch clipBuffer without rebuilding renderer.
  const writeCountBefore = writes.length;
  partA.material.snippet = normalizeMaterialSnippet({ fragment, uniforms: { cutoff: 0.2, tint: [0.1, 0.9, 0.1] } });
  renderer.shadowsDirty = false;
  renderer.updateParts([partA, partB]);
  assert.ok(writes.length > writeCountBefore, 'updated snippet uniforms uploaded to GPU buffer');
  assert.equal(renderer.shadowsDirty, true, 'snippet uniform change marks shadows dirty');

  // Changing snippet fragment code throws and asks for a new renderer.
  partA.material.snippet = normalizeMaterialSnippet({ fragment: 'void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition) { color *= 0.5; }' });
  assert.throws(() => renderer.updateParts([partA, partB]), /Material snippet changes require a new renderer/);

  renderer.dispose();
});

test('WebGPUGlazeRenderer handles gl_FragCoord viewport uniform and built-in render passes with snippets', () => {
  const { device, shaderModules } = createFakeWebGpuDevice();
  const fragCoordSnippet = normalizeMaterialSnippet({
    fragment: 'void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition) { if (mod(floor(gl_FragCoord.x + gl_FragCoord.y), 2.0) < 0.5) discard; color *= gain; }',
    uniforms: { gain: 0.8 },
  });
  const part = makeBoxPart('dither', { color: [0.9, 0.6, 0.3], snippet: fragCoordSnippet });
  const renderer = new WebGPUGlazeRenderer(makeBackend(device), [part], { ground: false, hdr: false }, { materialSnippetModule });
  assert.equal(renderer.batches[0].snippet.usesFragCoord, true);

  renderer.render({ eye: [0, 1, 3], target: [0, 0, 0], time: 0 });
  renderer.render({ eye: [0, 1, 3], target: [0, 0, 0], pass: 'albedo' });
  renderer.render({ eye: [0, 1, 3], target: [0, 0, 0], pass: 'objectId' });
  assert.ok(shaderModules.some(entry => entry.label === 'glaze-webgpu-pass-raw' && entry.code.includes('u67_materialHook')), 'render pass shader includes materialHook');
  assert.ok(shaderModules.some(entry => entry.code.includes('u67_snipViewport')), 'gl_FragCoord viewport uniform declared');
  renderer.dispose();
});
