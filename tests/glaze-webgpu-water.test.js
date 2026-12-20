import assert from 'node:assert/strict';
import test from 'node:test';

import { castsWebGpuShadow } from '../src/glaze-backend-webgpu.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { castsShadow } from '../src/renderer.js';
import {
  WATER_UNIFORM_BYTES,
  WATER_VARIANT,
  WATER_VOLUME_COUNT,
  findSceneWaterBody,
  hasBlendedWater,
  isWaterPart,
  packWaterUniforms,
  skyVisibilityOf,
  waterMaterialKey,
  waterShaderParts,
} from '../src/glaze-webgpu-water.js';
import { WATER_UNIFORM_VEC4S } from '../src/glaze-webgpu-water-wgsl.js';
import { WATER_VOLUME_LIMIT, waterRipplesUniform, worldMaterialSlots } from '../src/world-material-shader.js';
import { createVertexShader } from '../src/shaders.js';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function sheetPart({ level = 0.2, half = 3, material = {} } = {}) {
  const positions = new Float32Array([-half, level, -half, half, level, -half, half, level, half, -half, level, half]);
  return {
    geometry: { positions, normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) },
    matrix: Float32Array.from(IDENTITY),
    material: { color: [0.02, 0.05, 0.08], tag: 'water', ...material },
  };
}

const slot = (packed, index) => [...packed.slice(index * 4, index * 4 + 4)];

test('the WGSL keeps as many water volumes as the GLSL, and the uniform block is the size the JavaScript packs', () => {
  assert.equal(WATER_VOLUME_COUNT, WATER_VOLUME_LIMIT);
  assert.equal(WATER_UNIFORM_BYTES, WATER_UNIFORM_VEC4S * 16);
  const block = waterShaderParts({ surface: true }).bindings;
  const fields = [...block.matchAll(/^\s+\w+: (vec4<f32>|mat4x4<f32>|array<vec4<f32>, (\d+)>),$/gm)];
  const vec4Count = fields.reduce((total, match) => total + (match[1] === 'mat4x4<f32>' ? 4 : Number(match[2] ?? 1)), 0);
  assert.equal(vec4Count, WATER_UNIFORM_VEC4S);
});

test('a frame without a flat water body packs no body and the WebGL2 defaults for the ripples and the dropped ripple', () => {
  const packed = new Float32Array(WATER_UNIFORM_VEC4S * 4).fill(7);
  packWaterUniforms(packed, { body: null });
  assert.deepEqual(slot(packed, 0), [0, 0, 0, 0], 'no level, no turbidity, inactive, no volumes');
  assert.deepEqual(slot(packed, 12), waterRipplesUniform(undefined));
  assert.deepEqual(slot(packed, 27), [10000, 0, 10000, -1000], 'the renderer.js defaults put the dropped ripple far away and long ago');
});

test('caustics follow the water body and switch off when the next frame has no water', () => {
  const caustics = { scale: 0.5, speed: 1, intensity: 3, depthFade: 0.25 };
  const body = findSceneWaterBody([sheetPart({ material: { caustics } })]);
  const packed = new Float32Array(WATER_UNIFORM_VEC4S * 4);
  packWaterUniforms(packed, { body });
  assert.deepEqual(slot(packed, 28), [0.5, 1, 3, 0.25]);
  packWaterUniforms(packed, { body: null });
  assert.equal(slot(packed, 28)[2], 0);
});

test('the body of a flat water sheet packs its level, optics and footprint', () => {
  const body = findSceneWaterBody([sheetPart({ material: { waterPreset: 'river', turbidity: 0.5 } })]);
  const packed = new Float32Array(WATER_UNIFORM_VEC4S * 4);
  packWaterUniforms(packed, { body, frame: { waterRipple: [1, 0, 2], rippleTime: 1.5 } });
  assert.deepEqual(slot(packed, 0), [Math.fround(0.2), 0.5, 1, 1]);
  assert.deepEqual(slot(packed, 1).slice(0, 3), [0.8, 0.9, 1.6].map(Math.fround));
  assert.deepEqual(slot(packed, 2), [-3, -3, 3, 3]);
  assert.equal(packed[10 * 4], Math.fround(0.2), 'the first volume level');
  assert.deepEqual(slot(packed, 27), [1, 0, 2, 1.5]);
  // An explicit absorption beats the preset, as resolveWaterMaterial decides for WebGL2.
  packWaterUniforms(packed, { body: findSceneWaterBody([sheetPart({ material: { waterPreset: 'river', absorption: [0.1, 0.2, 0.3] } })]) });
  assert.deepEqual(slot(packed, 1).slice(0, 3), [0.1, 0.2, 0.3].map(Math.fround));
  assert.equal(packed[1], 0.75, 'the river preset turbidity');
  assert.equal(findSceneWaterBody([sheetPart({ material: { tag: 'surface' } })]), null);
});

test('a water material packs its ripples, foam, ramp and glint in the order the shader reads', () => {
  const material = {
    ripples: { strength: 0.4, speed: 0.5, windDirection: 90 },
    foamEdge: 'hard', foamWidth: 1.5, foamColor: [0.9, 0.95, 1], foamVeins: { amount: 0.3, scale: 2 },
    waterRamp: { colors: [[0, 0, 0], [0.5, 0.5, 0.5], [1, 1, 1]], drivers: { height: 1, facing: 0.5, sun: 0.25 }, heightRange: [-1, 2], steps: 'soft', crestTint: { color: [1, 1, 1], strength: 0.3 } },
    waterGlint: { edge: { threshold: 0.4, intensity: 2 }, sparkle: { density: 0.3, size: 0.2, threshold: 0.9, intensity: 1.5, shape: 'star', twinkle: 0.5 } },
  };
  const packed = new Float32Array(WATER_UNIFORM_VEC4S * 4);
  packWaterUniforms(packed, { body: null, material });
  assert.deepEqual(slot(packed, 12), waterRipplesUniform(material.ripples).map(Math.fround));
  assert.deepEqual(slot(packed, 13), [1, 1.5, 0.3, 2].map(Math.fround));
  assert.deepEqual(slot(packed, 14).slice(0, 3), [0.9, 0.95, 1].map(Math.fround));
  assert.deepEqual(slot(packed, 15).slice(0, 2), [3, 1]);
  assert.deepEqual(slot(packed, 16).slice(0, 3), [1, 0.5, 0.25]);
  assert.deepEqual(slot(packed, 17).slice(0, 2), [-1, 2]);
  assert.deepEqual(slot(packed, 18), [1, 1, 1, Math.fround(0.3)]);
  assert.deepEqual(slot(packed, 20).slice(0, 3), [0.5, 0.5, 0.5]);
  assert.deepEqual(slot(packed, 24).slice(0, 2), [Math.fround(0.4), 2]);
  assert.deepEqual(slot(packed, 25), [0.3, 0.2, 0.9, 1.5].map(Math.fround));
  assert.deepEqual(slot(packed, 26).slice(0, 2), [1, 0.5]);
  const softFoam = new Float32Array(WATER_UNIFORM_VEC4S * 4);
  packWaterUniforms(softFoam, { body: null, material: {} });
  assert.deepEqual(slot(softFoam, 13).slice(0, 3), [0, 1, 0], 'no foamVeins draws no veins, as in the GLSL');
});

test('water batches split only on the fields the water block reads', () => {
  assert.equal(isWaterPart(sheetPart()), true);
  assert.equal(isWaterPart({ material: { tag: 'surface' } }), false);
  assert.equal(waterMaterialKey({ ripples: { strength: 1 }, color: [1, 0, 0] }), waterMaterialKey({ ripples: { strength: 1 }, color: [0, 1, 0] }));
  assert.notEqual(waterMaterialKey({ foamWidth: 1 }), waterMaterialKey({ foamWidth: 2 }));
  assert.deepEqual(Object.values(WATER_VARIANT), [0, 1, 2]);
});

test('a water sheet casts no sun shadow unless asked, as on WebGL2', () => {
  const water = sheetPart();
  assert.equal(castsWebGpuShadow(water), castsShadow(water));
  assert.equal(castsWebGpuShadow(water), false);
  assert.equal(castsWebGpuShadow({ ...water, castShadow: true }), true);
  const stone = sheetPart({ material: { tag: 'surface' } });
  assert.equal(castsWebGpuShadow(stone), true);
  assert.equal(castsWebGpuShadow({ ...stone, castShadow: false }), false);
  assert.equal(castsWebGpuShadow(sheetPart({ material: { tag: 'floor' } })), false);
});

test('the foam reads the sky visibility of each vertex, and open sky with none', () => {
  assert.deepEqual([...skyVisibilityOf({}, 3)], [1, 1, 1]);
  const supplied = new Float32Array([0.2, 0.4, 1]);
  assert.equal(skyVisibilityOf({ skyVisibility: supplied }, 3), supplied);
  assert.deepEqual([...skyVisibilityOf({ skyVisibility: [0, 0.5, 1] }, 3)], [0, 0.5, 1]);
  assert.deepEqual([...skyVisibilityOf({ skyVisibility: [0] }, 3)], [1, 1, 1], 'a short channel is ignored');
});

test('the water surface moves its vertices with the same swell as the WebGL2 vertex shader', () => {
  const glslVertex = createVertexShader(['water']);
  const swell = 'sin(world.x * 1.4 + frame.skyTopAndTime.w * 0.8) * 0.025 + sin(world.z * 1.8 - frame.skyTopAndTime.w * 1.0) * 0.02';
  assert.ok(waterShaderParts({ surface: true }).vertexDisplace.includes(swell));
  assert.match(glslVertex, /sin\(world\.x \* 1\.4 \+ swellClock \* loopRate\(0\.8[^)]*\)\) \* 0\.025 \+ sin\(world\.z \* 1\.8 - swellClock \* loopRate\(1\.0[^)]*\)\) \* 0\.02/);
  assert.equal(waterShaderParts({ surface: false }).vertexDisplace, '', 'a part under the water keeps its shape');
});

test('the WGSL water blocks keep the constants of the GLSL slots they port', () => {
  const surface = waterShaderParts({ surface: true });
  const wgsl = `${surface.functions}${surface.surfaceBlock}${surface.afterEmission}`;
  const glsl = `${worldMaterialSlots.worldFunctions}${worldMaterialSlots.worldSurface}${worldMaterialSlots.worldAfterEmission}`;
  const constants = ['0.085 * pow(wavenumber / 2.1, -0.3)', '1.7320508', '2.399963', '0.618034', '1.0 / 500.0 + 0.35 *', '(0.5 + 40.0 * glintFresnel) * 6.0', 'mix(0.16, 0.8,', '0.28 + 0.38 *', 'smoothstep(0.01, 0.05,', '0.035 * swellVisibleX', '0.036 * swellVisibleZ'];
  for (const constant of constants) {
    assert.ok(wgsl.includes(constant), `WGSL keeps ${constant}`);
    assert.ok(glsl.includes(constant), `GLSL has ${constant}`);
  }
});

test('the lit shader splices the water blocks only into water batches', () => {
  const viewTransform = 'aces';
  const plain = createWebGpuOpaqueShader({ viewTransform, deformed: false, hasBaseMap: false, cascades: null });
  assert.doesNotMatch(plain, /WaterUniforms|skyVisibility|var world/);
  const surface = createWebGpuOpaqueShader({ viewTransform, deformed: false, hasBaseMap: false, cascades: null, water: waterShaderParts({ surface: true }) });
  assert.match(surface, /@group\(1\) @binding\(3\) var<uniform> water: WaterUniforms;/);
  assert.match(surface, /@location\(6\) skyVisibility: f32/);
  assert.match(surface, /var world = instance\.modelMatrix/);
  assert.match(surface, /^diagnostic\(off, derivative_uniformity\);/);
  const body = createWebGpuOpaqueShader({ viewTransform, deformed: false, hasBaseMap: false, cascades: null, water: waterShaderParts({ surface: false }) });
  assert.match(body, /fn waterLevelAt/);
  assert.doesNotMatch(body, /skyVisibility|fn waterDetailSlope/);
  const refractive = createWebGpuOpaqueShader({ viewTransform, deformed: false, hasBaseMap: false, cascades: null, water: waterShaderParts({ surface: true, refractive: true }) });
  assert.match(refractive, /@group\(1\) @binding\(6\) var waterSceneTexture: texture_2d<f32>;/);
  assert.match(refractive, /fn waterContactFoam\(/);
  for (const shader of [surface, body, refractive]) assert.doesNotMatch(shader, /undefined/);
});

test('blended water packs contact foam, refracts flag and viewProjection, and splits batch keys on contactFoam and blend mode', () => {
  const blended = sheetPart({ material: { alphaMode: 'blend', opacity: 0.4, contactFoam: { width: 10, hardness: 0.8, noise: 0.3, drift: 0.25, rim: true, color: [0.9, 0.95, 1] } } });
  assert.equal(hasBlendedWater([sheetPart()]), false);
  assert.equal(hasBlendedWater([blended]), true);
  assert.notEqual(waterMaterialKey(blended.material), waterMaterialKey(sheetPart().material));
  const packed = new Float32Array(WATER_UNIFORM_VEC4S * 4);
  const viewProjection = Float32Array.from({ length: 16 }, (_, index) => index + 1);
  packWaterUniforms(packed, { body: findSceneWaterBody([blended]), material: blended.material, refracts: true, viewProjection });
  assert.equal(slot(packed, 1)[3], 1, 'absorption.w carries the refracts flag');
  assert.deepEqual(slot(packed, 29), [10, 0.8, 0.3, 1].map(Math.fround), 'contact packs width, hardness, noise, rim');
  assert.deepEqual(slot(packed, 30), [0.9, 0.95, 1, 0.25].map(Math.fround), 'contactColor packs rgb + drift');
  assert.deepEqual([...packed.slice(31 * 4, 35 * 4)], [...viewProjection]);
});
