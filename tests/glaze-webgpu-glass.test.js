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
import { GLASS_WGSL, glassDrawOrder, packGlassUniforms } from '../src/glaze-webgpu-glass-pass.js';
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

test('glass the thin glass pass does not draw keeps the scene on WebGL2 with its reason', () => {
  const cases = [
    [{ thickness: 0.2 }, /thick body/],
    [{ roughness: 0.3 }, /rough transmission/],
    [{ alphaMode: 'blend', opacity: 0.5 }, /alphaMode mask or blend/],
    [{ map: { image: { width: 4, height: 4 } } }, /texture maps/],
    [{ environmentProbe: {} }, /reflection probe/],
    [{ mediumContinues: true }, /mediumContinues/],
    [{ dispersion: 0.3 }, /dispersion/],
    [{ throughGlass: true }, /throughGlass/],
  ];
  for (const [fields, reason] of cases) {
    const verdict = supportsWebGpuGlazeScene([glassPart({ ...clearGlass, ...fields })], { hdr: true });
    assert.equal(verdict.supported, false, JSON.stringify(fields));
    assert.ok(verdict.reasons.some(text => reason.test(text) && /\(#43\d\d\)$/.test(text)), verdict.reasons.join('; '));
  }
  assert.equal(supportsWebGpuGlazeScene([glassPart({ ...clearGlass, transmissionMap: {} })], { hdr: true }).supported, true);
  assert.match(webGpuGlassRefusals(glassPart(clearGlass, { skin: {} }))[0], /skinned or morphed/);
  assert.match(webGpuGlassRefusals(glassPart(clearGlass, { clipPlanes: [[0, 1, 0, 0]] }))[0], /clip planes/);
  assert.match(supportsWebGpuGlazeScene([glassPart()], { hdr: true, clipPlanes: [[0, 1, 0, 0]] }).reason, /transmission with clip planes/);
});

test('only a scene with glass loads the glass pass, and a renderer without it refuses glass', async () => {
  assert.equal(loadWebGpuGlassModule([glassPart({ color: [1, 1, 1] })]), null);
  const glassModule = await loadWebGpuGlassModule([glassPart()]);
  assert.equal(typeof glassModule.WebGpuGlassPass, 'function');
  assert.equal(requireWebGpuGlassModule([glassPart()], glassModule), glassModule);
  assert.equal(requireWebGpuGlassModule([glassPart({ color: [1, 1, 1] })], glassModule), null);
  assert.throws(() => requireWebGpuGlassModule([glassPart()], null), /need the glass module/);
});

test('glass needs hdr and multisampling, and other materials accept a custom ior but no thickness', () => {
  assert.match(supportsWebGpuGlazeScene([glassPart()]).reason, /hdr: true/);
  assert.match(supportsWebGpuGlazeScene([glassPart()], { hdr: true, denseSamples: 1 }).reason, /denseSamples: 1/);
  assert.match(supportsWebGpuGlazeScene([glassPart()], { hdr: true, shading: 'light' }).reason, /#4363/);
  assert.match(supportsWebGpuGlazeScene([glassPart()], { hdr: true, samples: 1 }).reason, /samples: 1/);
  assert.deepEqual(webGpuGlassOptionRefusals([glassPart({ color: [1, 1, 1] })], {}), []);
  const plain = { color: [0.8, 0.2, 0.2], roughness: 0.4 };
  assert.equal(supportsWebGpuGlazeScene([glassPart({ ...plain, ior: 1.3 })]).supported, true);
  assert.match(supportsWebGpuGlazeScene([glassPart({ ...plain, thickness: 0.1 })]).reason, /thickness without transmission/);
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

test('glass and blend batches cast a tinted shadow and only glass batches go to the glass pass', () => {
  const flags = (alphaMode, material, castShadow = true) => webGpuBatchShadowFlags({ castShadow, alphaMode, parts: [{ material }] });
  assert.deepEqual(flags('opaque', {}), { castShadow: true, castsTintedShadow: false, glass: false });
  assert.deepEqual(flags('blend', { opacity: 0.5 }), { castShadow: false, castsTintedShadow: true, glass: false });
  assert.deepEqual(flags('opaque', { transmission: 1 }), { castShadow: false, castsTintedShadow: true, glass: true });
  assert.deepEqual(flags('opaque', { transmission: 1 }, false), { castShadow: false, castsTintedShadow: false, glass: true });
});

test('the glass uniforms and draw order follow WebGL2 drawGlassBatchFront', () => {
  const values = packGlassUniforms(new Float32Array(8), { ...clearGlass, attenuationColor: [0.5, 0.6, 0.7] });
  assert.deepEqual([...values.slice(0, 3)], [1, 1.5, 0]);
  assert.ok(values[3] > 1000, 'an endless attenuation distance is clamped to a finite one');
  assert.deepEqual([...values.slice(4)].map(value => Math.round(value * 10) / 10), [0.5, 0.6, 0.7, 1]);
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
