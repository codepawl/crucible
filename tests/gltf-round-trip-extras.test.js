// Issue 3752: a GLB round trip keeps a node's custom properties (extras.properties) and writes the sun as a directional light.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createAgentAssetScene } from '../src/agent-asset.js';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';
import { nodePropertiesFromExtras } from '../src/gltf-node-properties.js';
import { GLB_EXPORT_NOTES } from '../src/glb-export-omissions.js';
import { addSunToGlb } from '../src/export-sun-light.js';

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

// Replaces the JSON chunk of a GLB, padded with spaces to a multiple of 4, and fixes both lengths.
function rebuildGlb(binary, document) {
  const oldLength = new DataView(binary).getUint32(12, true);
  const encoded = new TextEncoder().encode(JSON.stringify(document));
  const padded = Math.ceil(encoded.length / 4) * 4;
  const rest = new Uint8Array(binary, 20 + oldLength);
  const output = new Uint8Array(20 + padded + rest.length);
  output.set(new Uint8Array(binary, 0, 20));
  output.fill(0x20, 20, 20 + padded);
  output.set(encoded, 20);
  output.set(rest, 20 + padded);
  new DataView(output.buffer).setUint32(8, output.length, true);
  new DataView(output.buffer).setUint32(12, padded, true);
  return output.buffer;
}

const AUTHORED = { weight: 2.5, tag: 'hero', visibleInGame: true, offset: [1, 2, 3] };

function assetRecipe() {
  return { format: 'crucible.asset', schemaVersion: 1, assetId: 'ab'.repeat(32) };
}

test('custom properties survive export, import into an asset scene and export again', async () => {
  const first = exportGlb(sceneWith(AUTHORED).parts);
  assert.deepEqual(propertiesByName(first), { crate: AUTHORED });
  const asset = await parseGltf(first);
  assert.ok(asset.nodes.every(node => !('properties' in node)), 'the loader hands back raw extras, not properties');
  const scene = createAgentAssetScene(asset, assetRecipe());
  assert.deepEqual(scene.exportNodes().find(node => node.label === 'crate').properties, AUTHORED);
  assert.ok(scene.exportNodes().every(node => !('extras' in node)));
  const inspected = scene.inspect({ kind: 'hierarchy' }).nodes.find(node => node.label === 'crate');
  assert.deepEqual(inspected.properties, AUTHORED);
  assert.deepEqual(scene.inspect({}).nodes.find(node => node.properties).properties, AUTHORED);
  assert.deepEqual(scene.parts.find(part => part.properties).properties, AUTHORED);
  const posed = exportGlb(scene.parts);
  const clipPath = exportGlb(asset.parts, { nodes: scene.exportNodes() });
  assert.deepEqual(Object.values(propertiesByName(posed)), [AUTHORED]);
  assert.deepEqual(Object.values(propertiesByName(clipPath)), [AUTHORED]);
});

test('a tampered file gives an asset scene only the bounded properties', async () => {
  const tampered = JSON.parse('{"locked":true,"lockedAxes":["x"],"__proto__":{"polluted":1},"kept":3,"long":"' + 'x'.repeat(300) + '"}');
  for (let index = 0; index < 40; index++) tampered[`extra${index}`] = index;
  const binary = exportGlb(sceneWith(AUTHORED).parts);
  const document = jsonOf(binary);
  document.nodes.find(node => node.name === 'crate').extras = { properties: tampered };
  const asset = await parseGltf(rebuildGlb(binary, document));
  const scene = createAgentAssetScene(asset, assetRecipe());
  const { properties } = scene.exportNodes().find(node => node.label === 'crate');
  assert.equal(Object.keys(properties).length, 32);
  assert.equal(properties.kept, 3);
  for (const reserved of ['locked', 'lockedAxes', 'long']) assert.equal(reserved in properties, false);
  assert.equal({}.polluted, undefined);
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

function exportWithSun(sun) {
  return addSunToGlb(exportGlb(sceneWith().parts), sun);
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
  const binary = exportWithSun({ direction: towardSun, color: [1, 0.5, 0.25], intensity: 3 });
  const { light, document } = sunOf(binary);
  assert.equal(light.intensity, 3);
  assert.deepEqual(light.color, [1, 0.5, 0.25]);
  assert.ok(document.extensionsUsed.includes('KHR_lights_punctual'));
  const asset = await parseGltf(binary);
  towardSun.forEach((value, axis) => assert.ok(Math.abs(asset.lights.lightDirection[axis] - value) < TOLERANCE));
  [3, 1.5, 0.75].forEach((value, channel) => assert.ok(Math.abs(asset.lights.keyColor[channel] - value) < TOLERANCE));
});

test('a sun brighter than 1 per channel keeps its colour and its size', async () => {
  const binary = exportWithSun({ direction: [0, 1, 0], color: [4, 2, 1], intensity: 1, angularRadius: 0.01 });
  const { light } = sunOf(binary);
  assert.deepEqual(light.color, [1, 0.5, 0.25]);
  assert.equal(light.intensity, 4);
  assert.equal(light.extras.sunAngularRadius, 0.01);
  const asset = await parseGltf(binary);
  assert.deepEqual(asset.lights.keyColor.map(value => Math.round(value * 1e6) / 1e6), [4, 2, 1]);
  assert.equal(asset.lights.sunAngularRadius, 0.01);
});

test('a sun with no direction or a negative strength fails and says what to pass', () => {
  assert.throws(() => exportWithSun({ direction: [0, 0, 0] }), /sun direction cannot be a zero vector/);
  assert.throws(() => exportWithSun({ direction: [0, 1, 0], intensity: -1 }), /keyIntensity of 0 or more/);
});

test('the omissions list names area light portals but no longer the sun', () => {
  assert.ok(GLB_EXPORT_NOTES.drops.some(line => /Area light portals/.test(line)));
  assert.ok(!GLB_EXPORT_NOTES.drops.some(line => /\bsun\b/i.test(line)));
  assert.ok(GLB_EXPORT_NOTES.writes.some(line => /and the sun/.test(line)));
});

test('the sun patch pads the JSON chunk with spaces to a multiple of 4 and keeps the header lengths right', async () => {
  const base = exportGlb(sceneWith().parts);
  let padded = 0;
  for (const name of ['', 'a', 'bb', 'ccc']) {
    const document = jsonOf(base);
    document.asset.generator = `crucible${name}`;
    const binary = addSunToGlb(rebuildGlb(base, document), { direction: [0, 1, 0] });
    const view = new DataView(binary);
    const jsonLength = view.getUint32(12, true);
    const text = new TextDecoder().decode(new Uint8Array(binary, 20, jsonLength));
    assert.equal(jsonLength % 4, 0);
    assert.equal(view.getUint32(8, true), binary.byteLength);
    assert.equal(view.getUint32(20 + jsonLength + 4, true), 0x004E4942, 'the binary chunk follows the JSON chunk');
    if (text.endsWith(' ')) padded += 1;
    assert.equal(JSON.parse(text).nodes.at(-1).name, 'sun');
    assert.equal((await parseGltf(binary)).lights.keyIntensity, 1);
  }
  assert.ok(padded > 0, 'at least one length needed padding');
});
