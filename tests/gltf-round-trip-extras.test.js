// Issue 3752: a GLB round trip keeps a node's custom properties (extras.properties) and writes the sun as a directional light.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';
import { nodePropertiesFromExtras } from '../src/gltf-node-properties.js';
import { GLB_EXPORT_NOTES } from '../src/glb-export-omissions.js';
import { sunLight } from '../src/export-sun-light.js';

const TOLERANCE = 1e-6;

function sceneWith(properties) {
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'paint' }],
    nodes: [{ id: 'crate', geometry: 'box', material: 'paint', ...(properties ? { properties } : {}) },{ id: 'plain', geometry: 'box', material: 'paint', translation: [2, 0, 0] }],
  });
}

function jsonOf(binary) {
  const view = new DataView(binary);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(binary, 20, view.getUint32(12, true))));
}

function propertiesByName(binary) {
  return Object.fromEntries(jsonOf(binary).nodes.filter(node => node.extras?.properties).map(node => [node.name, node.extras.properties]));
}

const AUTHORED = { weight: 2.5, tag: 'hero', visibleInGame: true, offset: [1, 2, 3] };

test('custom properties survive export, import and export again', async () => {
  const first = exportGlb(sceneWith(AUTHORED).parts);
  assert.deepEqual(propertiesByName(first), { crate: AUTHORED });
  const asset = await parseGltf(first);
  assert.deepEqual(asset.nodes.find(node => node.label === 'crate').properties, AUTHORED);
  assert.equal(asset.nodes.find(node => node.label === 'plain').properties, undefined);
  const second = exportGlb(asset.parts, { nodes: asset.nodes });
  assert.deepEqual(propertiesByName(second), propertiesByName(first));
});

test('extras cannot set the lock fields or the prototype, and the rest is kept', () => {
  const extras = JSON.parse('{"properties":{"locked":true,"lockedAxes":["x"],"__proto__":{"polluted":1},"kept":3}}');
  const { properties } = nodePropertiesFromExtras(extras);
  assert.deepEqual(properties, { kept: 3 });
  assert.equal({}.polluted, undefined);
  assert.deepEqual(nodePropertiesFromExtras({ properties: { locked: true } }), {});
});

test('values that are not plain numbers, booleans, strings or short number lists are ignored', () => {
  const { properties } = nodePropertiesFromExtras({ properties: {
    nested: { a: 1 }, nothing: null, infinite: Infinity, mixed: [1, 'a'], long: 'x'.repeat(257), tooMany: new Array(17).fill(1), '': 1, [`k${'y'.repeat(64)}`]: 1,
    ok: 'x'.repeat(256), vector: new Array(16).fill(0.5),
  } });
  assert.deepEqual(Object.keys(properties), ['ok', 'vector']);
  assert.deepEqual(nodePropertiesFromExtras({ properties: [1, 2] }), {});
  assert.deepEqual(nodePropertiesFromExtras({ properties: 'text' }), {});
  assert.deepEqual(nodePropertiesFromExtras(undefined), {});
});

test('at most 32 properties are read, in file order', () => {
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`key${index}`, index]));
  const { properties } = nodePropertiesFromExtras({ properties: many });
  assert.equal(Object.keys(properties).length, 32);
  assert.equal(Object.keys(properties)[31], 'key31');
});

function sunLights(sun) {
  return { pointLights: [], spotLights: [], directionalLights: sun ? [sunLight(sun)] : [] };
}

function sunOf(binary) {
  const document = jsonOf(binary);
  const lights = document.extensions.KHR_lights_punctual.lights;
  const directional = lights.filter(light => light.type === 'directional');
  assert.equal(directional.length, 1);
  const index = lights.indexOf(directional[0]);
  const node = document.nodes.find(candidate => candidate.extensions?.KHR_lights_punctual?.light === index);
  return { light: directional[0], node, document };
}

test('the sun is written as one directional light that points away from the sun', async () => {
  const towardSun = [0.36, 0.8, 0.48];
  const binary = exportGlb(sceneWith().parts, { lights: sunLights({ direction: towardSun, color: [1, 0.5, 0.25], intensity: 3 }) });
  const { light, document } = sunOf(binary);
  assert.equal(light.intensity, 3);
  assert.deepEqual(light.color, [1, 0.5, 0.25]);
  assert.ok(document.extensionsUsed.includes('KHR_lights_punctual'));
  const asset = await parseGltf(binary);
  towardSun.forEach((value, axis) => assert.ok(Math.abs(asset.lights.lightDirection[axis] - value) < TOLERANCE));
  [3, 1.5, 0.75].forEach((value, channel) => assert.ok(Math.abs(asset.lights.keyColor[channel] - value) < TOLERANCE));
});

test('a sun brighter than 1 per channel keeps its colour and its size', async () => {
  const binary = exportGlb(sceneWith().parts, { lights: sunLights({ direction: [0, 1, 0], color: [4, 2, 1], intensity: 1, angularRadius: 0.01 }) });
  const { light } = sunOf(binary);
  assert.deepEqual(light.color, [1, 0.5, 0.25]);
  assert.equal(light.intensity, 4);
  assert.equal(light.extras.sunAngularRadius, 0.01);
  const asset = await parseGltf(binary);
  assert.deepEqual(asset.lights.keyColor.map(value => Math.round(value * 1e6) / 1e6), [4, 2, 1]);
  assert.equal(asset.lights.sunAngularRadius, 0.01);
});

test('a sun with no direction or a negative strength fails and says what to pass', () => {
  assert.throws(() => exportGlb(sceneWith().parts, { lights: sunLights({ direction: [0, 0, 0] }) }), /sun direction cannot be a zero vector/);
  assert.throws(() => exportGlb(sceneWith().parts, { lights: sunLights({ direction: [0, 1, 0], intensity: -1 }) }), /keyIntensity of 0 or more/);
});

test('the omissions list names area lights but no longer the sun', () => {
  assert.ok(GLB_EXPORT_NOTES.drops.some(line => /Area lights/.test(line)));
  assert.ok(!GLB_EXPORT_NOTES.drops.some(line => /\bsun\b/i.test(line)));
  assert.ok(GLB_EXPORT_NOTES.writes.some(line => /sun as a directional light/.test(line)));
});
