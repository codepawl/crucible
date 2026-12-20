import assert from 'node:assert/strict';
import test from 'node:test';

import { applyLightLinks } from '../src/light-linking.js';
import { ALL_LIGHTS_MASK } from '../src/material-layers.js';
import { MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS } from '../src/light-limits.js';
import { ALL_LIGHTS, AREA_FIRST_BIT, LIGHT_LINK_INSTANCE_OFFSET, LIGHT_LINK_WGSL, POINT_FIRST_BIT, SPOT_FIRST_BIT, lightLinkValues } from '../src/glaze-webgpu-light-links.js';
import { WEBGPU_INSTANCE_FLOATS, packWebGpuInstance } from '../src/glaze-webgpu-resources.js';
import { INSTANCE_STRUCT_WGSL, createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const part = (material, name = 'part') => ({ name, geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }, matrix: identity, material });

// What the lit shader does with the two floats of an instance record.
function linkedInShader([low, high], bit) {
  const mask = (low | (high << 16)) >>> 0;
  return ((mask >>> bit) & 1) !== 0;
}

test('the default mask equals the WebGL2 one and links every light', () => {
  assert.equal(ALL_LIGHTS, ALL_LIGHTS_MASK);
  assert.deepEqual(lightLinkValues({}), [0xffff, 0xffff]);
  assert.deepEqual(lightLinkValues(undefined), [0xffff, 0xffff]);
});

test('a mask splits into two 16 bit halves that rebuild every bit, the sign bit included', () => {
  for (const mask of [0, 1, 0b10110, 1 << 20, -2147483648, 0x7fffffff, -1, 0x12345678]) {
    const halves = lightLinkValues({ lightMask: mask });
    assert.ok(halves.every(half => Number.isInteger(half) && half >= 0 && half <= 0xffff));
    for (let bit = 0; bit < 32; bit++) {
      assert.equal(linkedInShader(halves, bit), ((mask >>> bit) & 1) === 1, `mask ${mask} bit ${bit}`);
    }
  }
});

test('the light bits are the ones the WebGL2 shader tests', () => {
  assert.equal(POINT_FIRST_BIT, 1);
  assert.equal(SPOT_FIRST_BIT, 1 + MAX_POINT_LIGHTS);
});

test('each part carries its own mask in its instance record, so parts of one batch can differ', () => {
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS * 2);
  packWebGpuInstance(target, 0, part({ lightMask: 0b101 }), false);
  packWebGpuInstance(target, 1, part({}), false);
  assert.deepEqual([...target.slice(LIGHT_LINK_INSTANCE_OFFSET, LIGHT_LINK_INSTANCE_OFFSET + 2)], [5, 0]);
  const second = WEBGPU_INSTANCE_FLOATS + LIGHT_LINK_INSTANCE_OFFSET;
  assert.deepEqual([...target.slice(second, second + 2)], [0xffff, 0xffff]);
});

test('changing only the mask reports the record as changed, and the same mask does not', () => {
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS);
  assert.equal(packWebGpuInstance(target, 0, part({ lightMask: 3 }), false), true);
  assert.equal(packWebGpuInstance(target, 0, part({ lightMask: 3 }), false), false);
  assert.equal(packWebGpuInstance(target, 0, part({ lightMask: 1 << 20 }), false), true);
  assert.equal(packWebGpuInstance(target, 0, part({}), false), true);
  assert.deepEqual([...target.slice(LIGHT_LINK_INSTANCE_OFFSET, LIGHT_LINK_INSTANCE_OFFSET + 2)], [0xffff, 0xffff]);
});

test('the agent scene masks reach the instance record: the sun and the named lights light only their parts', () => {
  const environment = { keyAffects: ['left'], pointLights: [{ affects: ['right'] }, {}], spotLights: [{ affects: ['left'] }] };
  const [left, right] = applyLightLinks([part({}, 'left'), part({}, 'right')], environment);
  const leftBits = lightLinkValues(left.material);
  const rightBits = lightLinkValues(right.material);
  assert.equal(linkedInShader(leftBits, 0), true);
  assert.equal(linkedInShader(rightBits, 0), false, 'the sun skips the right part');
  assert.equal(linkedInShader(leftBits, POINT_FIRST_BIT), false);
  assert.equal(linkedInShader(rightBits, POINT_FIRST_BIT), true);
  assert.equal(linkedInShader(leftBits, POINT_FIRST_BIT + 1), true, 'an unlinked point light reaches every part');
  assert.equal(linkedInShader(rightBits, SPOT_FIRST_BIT), false);
  assert.equal(linkedInShader(leftBits, SPOT_FIRST_BIT), true);
  assert.equal(MAX_SPOT_LIGHTS, 8);
});

test('the lit shader skips the sun, each point light, spot light and area light whose bit is clear', () => {
  assert.match(INSTANCE_STRUCT_WGSL, /lightLinkingSlot: vec4<f32>/);
  assert.match(createWebGpuObjectIdShader(), /lightLinkingSlot: vec4<f32>/, 'the object id shader reads the same record layout');
  assert.match(LIGHT_LINK_WGSL, /u32\(link\.x\) \| \(u32\(link\.y\) << 16u\)/);
  for (const hasBaseMap of [true, false]) {
    const shader = createWebGpuOpaqueShader({ hasBaseMap });
    assert.match(shader, /let linkMask = lightLinkMask\(instance\.lightLinkingSlot\);/);
    assert.match(shader, /keyColor \* visibility \* shadowTint \* f32\(lightLinked\(linkMask, 0u\)\)/, 'the sun colour is scaled by its bit');
    assert.match(shader, new RegExp(`index < pointCount; index \\+= 1u\\) \\{\\n    if \\(!lightLinked\\(linkMask, ${POINT_FIRST_BIT}u \\+ index\\)\\) \\{\\n      continue;`));
    assert.match(shader, new RegExp(`index < areaCount; index \\+= 1u\\) \\{\\n    if \\(!lightLinked\\(linkMask, ${AREA_FIRST_BIT}u \\+ index\\)\\) \\{\\n      continue;`));
    assert.match(shader, new RegExp(`index < spotCount; index \\+= 1u\\) \\{\\n    if \\(!lightLinked\\(linkMask, ${SPOT_FIRST_BIT}u \\+ index\\)\\) \\{\\n      continue;`));
  }
});

test('support: masks and keyAffects are drawn, with or without area lights', () => {
  const panel = { position: [0, 2, 0], direction: [0, -1, 0], width: 1, height: 1 };
  assert.equal(supportsWebGpuGlazeScene([part({ lightMask: 5 })], { environment: { keyAffects: ['part'] } }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part({ lightMask: 5 })], { environment: { areaLights: [{ ...panel, affects: ['part'] }] } }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part({ lightMask: 5 })], { environment: { areaLights: [{ ...panel, castShadow: true }] } }).supported, true, 'a shadow casting area light draws on WebGPU');
  assert.equal(supportsWebGpuGlazeScene([part({ lightMask: 5 })], { environment: { areaLights: [{ ...panel, ies: 'missing' }] } }).supported, false, 'an invalid IES profile stays on WebGL2');
});
