import assert from 'node:assert/strict';
import test from 'node:test';

import { glassFaceTransmittance } from '../src/glass-shadow.js';
import {
  glassShadowTransmission,
  isWebGpuGlass,
  loadWebGpuGlassModule,
  requireWebGpuGlassModule,
  webGpuBatchShadowFlags,
  webGpuGlassBatchKey,
  webGpuGlassOptionRefusals,
  webGpuGlassRefusals,
} from '../src/glaze-webgpu-glass.js';
import { WebGpuDepthLayers } from '../src/glaze-webgpu-depth-layers.js';
import { GLASS_WGSL, WebGpuGlassPass, glassDrawOrder, packGlassUniforms } from '../src/glaze-webgpu-glass-pass.js';
import { refractiveShader } from '../src/glaze-webgpu-refraction.js';
import { WEBGPU_INSTANCE_FLOATS, packWebGpuInstance } from '../src/glaze-webgpu-resources.js';
import { createWebGpuBindGroupLayouts } from '../src/glaze-webgpu-pipelines.js';
import { materialBinding } from '../src/glaze-webgpu-material-resources.js';
import { createWebGpuOpaqueShader, createWebGpuTintShadowShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const geometry = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
const clearGlass = { color: [0.9, 0.96, 1], metallic: 0, roughness: 0.05, transmission: 1, ior: 1.5 };
const glassPart = (material = clearGlass, extra = {}) => ({ geometry, matrix: identity, material, ...extra });

test('thin clear glass on an hdr renderer is drawn by WebGPU', () => {
  assert.deepEqual(supportsWebGpuGlazeScene([glassPart()], { hdr: true }), { supported: true, reasons: [], reason: null });
  const attenuated = { ...clearGlass, thickness: 0, attenuationColor: [0.8, 0.9, 1], attenuationDistance: 0.5 };
  assert.equal(supportsWebGpuGlazeScene([glassPart(attenuated)], { hdr: true, samples: 4 }).supported, true);
});

test('glass keeps the four refraction textures within the default WebGPU limit', () => {
  const device = { createBindGroupLayout: descriptor => descriptor, createBindGroup: descriptor => descriptor };
  const layouts = createWebGpuBindGroupLayouts(device, { hdr: true });
  const textures = layout => layout.entries.filter(entry => entry.texture).length;
  assert.ok(textures(layouts.frameBindGroupLayout) + textures(layouts.glassMaterialBindGroupLayout) + 4 <= 16);
  const renderer = { device, layouts, frameFlush: { mode: 'accurate' }, whiteTexture: { createView: () => ({}) } };
  const group = materialBinding(renderer, clearGlass).glassBindGroup;
  assert.equal(group.layout, layouts.glassMaterialBindGroupLayout);
  assert.deepEqual(group.entries.map(entry => entry.binding), group.layout.entries.map(entry => entry.binding));
  assert.equal(materialBinding(renderer, clearGlass).glassBindGroup, group);
  assert.equal(materialBinding(renderer, {}).glassBindGroup, null);
});

test('the public WebGPU renderer accepts glass boundaries in either depth mode', () => {
  const pane = glassPart({ ...clearGlass, thickness: 0.1, glassBoundary: 'solidify', dielectricPriority: 3 });
  for (const mode of ['realtime', 'accurate']) {
    const resolveCoplanar = Object.assign(() => {}, { mode });
    const result = supportsWebGpuGlazeScene([pane], { hdr: true, samples: 4, resolveCoplanar });
    assert.equal(result.supported, true, result.reason);
  }
});

test('full glass, liquid and foam combinations draw on WebGPU while layered depth-mode limits stay on WebGL2', () => {
  const probe = { kind: 'environment-map', width: 4, height: 2, channels: 4, data: new Float32Array(32) };
  const supportedCases = [
    { thickness: 0.2 },
    { roughness: 0.3 },
    { alphaMode: 'blend', opacity: 0.5 },
    { alphaMode: 'mask', opacity: 0.6 },
    { map: { image: { width: 4, height: 4 } } },
    { metallicRoughnessMap: { image: { width: 4, height: 4 }, colorSpace: 'linear' } },
    { environmentProbe: probe },
    { mediumContinues: true },
    { dispersion: 0.3 },
    { throughGlass: true },
    { transmissionMap: {} },
  ];
  for (const fields of supportedCases) {
    const verdict = supportsWebGpuGlazeScene([glassPart({ ...clearGlass, ...fields })], { hdr: true });
    assert.equal(verdict.supported, true, `${JSON.stringify(fields)}: ${verdict.reasons.join('; ')}`);
  }
  assert.equal(supportsWebGpuGlazeScene([glassPart(clearGlass, { skin: {} })], { hdr: true }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart(clearGlass, { morph: {} })], { hdr: true }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart(clearGlass, { clipPlanes: [[0, 1, 0, 0]] })], { hdr: true }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart()], { hdr: true, clipPlanes: [[0, 1, 0, 0]] }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart({ color: [0.3, 0.7, 0.8], tag: 'liquid' })], { hdr: true, environment: { liquid: { thickness: 0.8 } } }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart({ color: [0.95, 0.97, 1], tag: 'foam' })], { hdr: true }).supported, true);
  assert.deepEqual(webGpuGlassRefusals(glassPart({ ...clearGlass, alphaMode: 'blend', opacity: 0.5 }), true), []);
  assert.deepEqual(webGpuGlassRefusals(glassPart({ ...clearGlass, alphaMode: 'mask', opacity: 0.6 }), true), []);
  assert.deepEqual(webGpuGlassRefusals(glassPart({ ...clearGlass, heightMap: { image: { width: 4, height: 4 }, colorSpace: 'linear' }, heightScale: 0.02 }), true), []);
  assert.deepEqual(webGpuGlassRefusals(glassPart({ ...clearGlass, detailNormalMap: { image: { width: 4, height: 4 }, colorSpace: 'linear' } }), true), []);
  const depthOptions = { hdr: true, samples: 4, resolveCoplanar: Object.assign(() => {}, { mode: 'accurate' }) };
  const tex = { image: { width: 4, height: 4 }, colorSpace: 'linear' };
  for (const fields of [
    { alphaMode: 'blend', opacity: 0.5 },
    { alphaMode: 'mask', opacity: 0.6 },
    { map: { image: { width: 4, height: 4 } }, heightMap: tex, heightScale: 0.02 },
    { detailNormalMap: tex, detailUvScale: 4 },
    { map: { image: { width: 4, height: 4 } }, normalMap: tex, heightMap: tex, heightScale: 0.02, detailNormalMap: tex },
  ]) {
    const verdict = supportsWebGpuGlazeScene([glassPart({ ...clearGlass, ...fields })], depthOptions);
    assert.equal(verdict.supported, true, `depth mode ${JSON.stringify(fields)}: ${verdict.reasons.join('; ')}`);
  }
});

test('only a scene with glass loads the glass pass, and a renderer without it refuses glass', async () => {
  assert.equal(loadWebGpuGlassModule([glassPart({ color: [1, 1, 1] })]), null);
  const glassModule = await loadWebGpuGlassModule([glassPart()]);
  assert.equal(typeof glassModule.WebGpuGlassPass, 'function');
  assert.equal(requireWebGpuGlassModule([glassPart()], glassModule), glassModule);
  assert.equal(requireWebGpuGlassModule([glassPart({ color: [1, 1, 1] })], glassModule), null);
  assert.throws(() => requireWebGpuGlassModule([glassPart()], null), /need the glass module/);
});

test('glass works without hdr, at samples 1, denseSamples 1 or light shading, and thickness without transmission stays ignored', () => {
  assert.equal(supportsWebGpuGlazeScene([glassPart()]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart()], { hdr: false }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart()], { hdr: true, denseSamples: 1 }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart()], { hdr: true, shading: 'light' }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart()], { hdr: true, samples: 1 }).supported, true);
  assert.deepEqual(webGpuGlassOptionRefusals([glassPart({ color: [1, 1, 1] })], {}), []);
  const plain = { color: [0.8, 0.2, 0.2], roughness: 0.4 };
  assert.equal(supportsWebGpuGlazeScene([glassPart({ ...plain, ior: 1.3 })]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart({ ...plain, thickness: 0.1 })]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glassPart({ ...plain, ior: 1.5, transmission: 0 })]).supported, true);
});

test('glass batches split by their glass values and the shadow passes what one face of the glass lets through', () => {
  assert.equal(isWebGpuGlass(clearGlass), true);
  assert.equal(isWebGpuGlass({ transmission: 0 }), false);
  assert.equal(webGpuGlassBatchKey({ color: [1, 1, 1] }), '');
  assert.notEqual(webGpuGlassBatchKey(clearGlass), webGpuGlassBatchKey({ ...clearGlass, ior: 1.33 }));
  assert.equal(glassShadowTransmission({ roughness: 0.5 }), 0);
  const halfGlass = { ...clearGlass, transmission: 0.5 };
  assert.ok(Math.abs(glassShadowTransmission(halfGlass) - 0.5 * glassFaceTransmittance(halfGlass)[0]) < 1e-9);

  const instance = new Float32Array(WEBGPU_INSTANCE_FLOATS);
  packWebGpuInstance(instance, 0, glassPart(halfGlass), false);
  assert.ok(Math.abs(instance[23] - glassShadowTransmission(halfGlass)) < 1e-6);
  packWebGpuInstance(instance, 0, glassPart({ color: [1, 1, 1] }), false);
  assert.equal(instance[23], 0);
});

test('glass and blend batches cast a tinted shadow and glass, liquid and foam batches go to the liquid pass', () => {
  const flags = (alphaMode, material, castShadow = true) => webGpuBatchShadowFlags({ castShadow, alphaMode, parts: [{ material }] });
  assert.deepEqual(flags('opaque', {}), { castShadow: true, castsTintedShadow: false, glass: false, liquid: false, foam: false, inLiquidPass: false });
  assert.deepEqual(flags('blend', { opacity: 0.5 }), { castShadow: false, castsTintedShadow: true, glass: false, liquid: false, foam: false, inLiquidPass: false });
  assert.deepEqual(flags('opaque', { transmission: 1 }), { castShadow: false, castsTintedShadow: true, glass: true, liquid: false, foam: false, inLiquidPass: true });
  assert.deepEqual(flags('opaque', { transmission: 1 }, false), { castShadow: false, castsTintedShadow: false, glass: true, liquid: false, foam: false, inLiquidPass: true });
  assert.deepEqual(flags('opaque', { tag: 'liquid' }), { castShadow: true, castsTintedShadow: false, glass: false, liquid: true, foam: false, inLiquidPass: true });
  assert.deepEqual(flags('opaque', { tag: 'foam' }), { castShadow: true, castsTintedShadow: false, glass: false, liquid: false, foam: true, inLiquidPass: true });
});

test('the glass uniforms and draw order follow WebGL2 drawGlassBatchFront', () => {
  const values = packGlassUniforms(new Float32Array(8), { ...clearGlass, attenuationColor: [0.5, 0.6, 0.7] });
  assert.deepEqual([...values.slice(0, 3)], [1, 1.5, 0]);
  assert.ok(values[3] > 1000, 'an endless attenuation distance is clamped to a finite one');
  assert.deepEqual([...values.slice(4)].map(value => Math.round(value * 10) / 10), [0.5, 0.6, 0.7, 1]);
  const blended = packGlassUniforms(new Float32Array(12), { ...clearGlass, alphaMode: 'blend', opacity: 0.45 });
  assert.equal(Math.round(blended[7] * 100) / 100, 0.45);
  assert.deepEqual([...blended.slice(8)], [0, 0, 0, 0]);
  const masked = packGlassUniforms(new Float32Array(12), { ...clearGlass, alphaMode: 'mask', opacity: 0.6 });
  assert.equal(Math.round(masked[7] * 100) / 100, 0.6);
  const at = z => ({ parts: [{ matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, z, 1] }] });
  const near = at(-1);
  const far = at(-9);
  assert.deepEqual(glassDrawOrder([near, far], identity), [far, near]);
});

test('the glass shader joins the lit module and the tint pass carries the colour glass lets through', () => {
  const module = createWebGpuOpaqueShader({ hasBaseMap: false, deformed: false }) + GLASS_WGSL;
  assert.match(module, /@fragment\s+fn glassFragmentMain\(input: VertexOutput/);
  assert.match(module, /@group\(3\) @binding\(1\) var glassSceneColor/);
  assert.equal((module.match(/fn studioEnvironment\(/g) ?? []).length, 1);
  const tint = createWebGpuTintShadowShader();
  assert.match(tint, /output\.passing = instance\.normalColumn1\.w \* instance\.colorAndMetallic\.rgb/);
  assert.match(tint, /mix\(vec3<f32>\(1\.0\), passing, coverage\)/);
});

test('depth-peel glass preserves coverage for blend/mask in compact mode and omits height/detail bindings within 16 textures (#4363)', () => {
  const compactSource = refractiveShader(GLASS_WGSL, true, true, false, true, false, false);
  assert.match(compactSource, /let coverage = glass\.tint\.a;/);
  assert.match(compactSource, /glass\.extra\.x/);
  assert.doesNotMatch(compactSource, /glass\.tint\.w/);

  const shaders = [];
  const pipelines = [];
  const written = [];
  const makeBuffer = descriptor => ({ ...descriptor, destroy() {} });
  const makeTexture = descriptor => ({ ...descriptor, createView: () => ({}), destroy() {} });
  const device = {
    limits: { maxTextureArrayLayers: 256, maxStorageBufferBindingSize: 1 << 27 },
    createBindGroupLayout: descriptor => descriptor,
    createPipelineLayout: descriptor => descriptor,
    createBindGroup: descriptor => descriptor,
    createShaderModule: descriptor => {
      shaders.push(descriptor.code);
      return descriptor;
    },
    createRenderPipeline: descriptor => {
      pipelines.push(descriptor);
      return descriptor;
    },
    createBuffer: makeBuffer,
    createTexture: makeTexture,
    createSampler: descriptor => descriptor,
    queue: {
      writeBuffer: (buffer, offset, data) => written.push({ buffer, offset, data: new Float32Array(data) }),
    },
  };
  const layouts = createWebGpuBindGroupLayouts(device, { hdr: true });
  const material = {
    ...clearGlass,
    alphaMode: 'blend',
    opacity: 0.45,
    thickness: 0.2,
    heightMap: { image: { width: 4, height: 4 }, colorSpace: 'linear' },
    heightScale: 0.03,
    detailNormalMap: { image: { width: 4, height: 4 }, colorSpace: 'linear' },
  };
  const batch = {
    parts: [glassPart(material)],
    glass: true,
    alphaMode: 'blend',
    blendPipelineKey: 'ccw:back:blend:0:1:1:1:0:0:0',
    frontFace: 'ccw',
    cullMode: 'back',
    hasBaseMap: true,
    hasHeight: true,
    hasDetail: true,
    hasLightMap: false,
    hasTangents: false,
    hasVertexColors: false,
    groundVisibility: false,
    groundDetail: false,
    wear: null,
    canopy: 0,
    surfaceCover: false,
    layers: null,
    hasIrradianceGrid: false,
    compositeMode: 0,
    retro: 0,
    hair: false,
    water: null,
    waterVariant: 0,
    instanceCount: 1,
    indexCount: 3,
    identityInstanceBindGroup: {},
    materialBindGroup: {},
    glassBindGroup: {},
  };
  const renderer = {
    device,
    layouts,
    samples: 4,
    canvas: { width: 64, height: 64 },
    colorFormat: 'rgba16float',
    depthFormat: 'depth24plus',
    viewTransform: 'aces',
    shading: 'full',
    reversedDepth: false,
    lighting: { wetness: 0 },
    clip: { enabled: false },
    cascadeShader: null,
    heightShader: { bindings: 'var heightMap;', functions: '', samples: '' },
    pipelines: { opaqueLayout: {} },
    msaaDepthView: {},
    batches: [batch],
    rayShells: new Map([[batch.parts[0], 3]]),
    glassModule: { GLASS_WGSL, packGlassUniforms, refractiveShader, WebGpuGlassExits: class { draw() { return {}; } dispose() {} } },
  };
  const depthLayers = new WebGpuDepthLayers(renderer);
  depthLayers.compact = true;
  depthLayers.views = [{}, {}];
  depthLayers.rays = { destroy() {} };
  depthLayers.bindings = new WeakMap();
  const glass = new WebGpuGlassPass(renderer);
  glass.sampleView = {};
  depthLayers.prepare(batch, glass, {});

  assert.equal(shaders.length, 1);
  assert.doesNotMatch(shaders[0], /var heightMap/);
  assert.doesNotMatch(shaders[0], /var detailNormalMap/);
  const replay = pipelines.find(pipeline => pipeline.fragment?.entryPoint === 'replayLayer');
  assert.deepEqual(replay.fragment.targets[0].blend, {
    color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  });
  const packed = written.at(-1).data;
  assert.equal(Math.round(packed[7] * 100) / 100, 0.45);
  assert.equal(packed[8], 3);
  const frameTextures = layouts.frameBindGroupLayout.entries.filter(entry => entry.texture).length;
  const materialTextures = layouts.glassMaterialBindGroupLayout.entries.filter(entry => entry.texture).length;
  const group3Textures = replay.layout.bindGroupLayouts[3].entries.filter(entry => entry.texture).length;
  assert.ok(frameTextures + materialTextures + group3Textures <= 16, `expected <= 16 fragment textures, got ${frameTextures + materialTextures + group3Textures}`);
  depthLayers.dispose();
  glass.dispose();
});
