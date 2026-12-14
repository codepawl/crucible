// Issue 3752: a GLB writes the sun on a clip export too, and each area light as one spot with the same total power.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';
import { addSceneLightsToGlb } from '../src/export-sun-light.js';
import { areaSpotIntensity } from '../src/export-area-lights.js';
import { omittedFromGlb } from '../src/glb-export-omissions.js';

const TOLERANCE = 1e-6;
const BINARY_CHUNK_TYPE = 0x004E4942;

function boxParts() {
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'paint' }],
    nodes: [{ id: 'crate', geometry: 'box', material: 'paint' }],
  }).parts;
}

function jsonOf(binary) {
  const view = new DataView(binary);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(binary, 20, view.getUint32(12, true))));
}

function lightNodes(document) {
  const lights = document.extensions.KHR_lights_punctual.lights;
  return document.nodes.filter(node => node.extensions?.KHR_lights_punctual).map(node => ({ node, light: lights[node.extensions.KHR_lights_punctual.light] }));
}

// The direction a node's -Z axis points along, from its rotation quaternion.
function shineDirection([x, y, z, w]) {
  return [-2 * (x * z + w * y), -2 * (y * z - w * x), -(1 - 2 * (x * x + y * y))];
}

const AREA = { position: [1, 3, -2], direction: [0, -1, 0], width: 2, height: 0.5, color: [1, 0.8, 0.6], intensity: 12 };
const SUN = { direction: [0.36, 0.8, 0.48], color: [1, 1, 1], intensity: 2 };

test('an area light becomes one spot with half the intensity, a hemisphere cone, its direction and its size in extras', () => {
  const binary = addSceneLightsToGlb(exportGlb(boxParts()), { areaLights: [AREA] });
  const found = lightNodes(jsonOf(binary));
  assert.equal(found.length, 1);
  const { node, light } = found[0];
  assert.equal(light.type, 'spot');
  assert.ok(Math.abs(light.intensity - 6) < TOLERANCE, 'flux pi * 12 equals 2 pi (1 - cos 90 degrees) * 6');
  assert.ok(Math.abs(light.spot.outerConeAngle - Math.PI / 2) < TOLERANCE);
  assert.deepEqual(light.color, AREA.color);
  assert.deepEqual(light.extras.areaLight, { width: 2, height: 0.5, shape: 'rect' });
  assert.deepEqual(node.translation, AREA.position);
  shineDirection(node.rotation).forEach((value, axis) => assert.ok(Math.abs(value - AREA.direction[axis]) < TOLERANCE));
});

test('equal flux holds for any cone: spot flux 2 pi (1 - cos a) S equals area flux pi I', () => {
  for (const angle of [Math.PI / 6, Math.PI / 3, Math.PI / 2]) {
    const spot = areaSpotIntensity(10, angle);
    assert.ok(Math.abs(2 * Math.PI * (1 - Math.cos(angle)) * spot - Math.PI * 10) < 1e-9);
  }
});

test('a scene with sun, point, spot and area lights writes each once and the file stays a valid GLB', async () => {
  const lights = {
    pointLights: [{ position: [0, 2, 0], color: [1, 1, 1], intensity: 5 }],
    spotLights: [{ position: [2, 2, 0], direction: [0, -1, 0], angle: 0.5, penumbra: 0.2, color: [1, 1, 1], intensity: 7 }],
  };
  const exported = exportGlb(boxParts(), { lights });
  const binary = addSceneLightsToGlb(exported, { sun: SUN, areaLights: [AREA, { ...AREA, portal: true }] });
  const found = lightNodes(jsonOf(binary));
  assert.deepEqual(found.map(({ light }) => light.type).sort(), ['directional', 'point', 'spot', 'spot']);
  assert.equal(new Set(found.map(({ node }) => node.extensions.KHR_lights_punctual.light)).size, 4, 'no light is shared or repeated');
  assert.equal(jsonOf(binary).extensionsUsed.filter(name => name === 'KHR_lights_punctual').length, 1);
  const view = new DataView(binary);
  const jsonLength = view.getUint32(12, true);
  assert.equal(jsonLength % 4, 0);
  assert.equal(view.getUint32(8, true), binary.byteLength);
  assert.equal(view.getUint32(20 + jsonLength + 4, true), BINARY_CHUNK_TYPE);
  const asset = await parseGltf(binary);
  assert.equal(asset.lights.pointLights.length, 1);
  assert.equal(asset.lights.spotLights.length, 1);
  assert.equal(asset.lights.areaLights.length, 1);
});

test('Crucible reads the sun and the area light back with the same directions, size and power', async () => {
  const binary = addSceneLightsToGlb(exportGlb(boxParts()), { sun: SUN, areaLights: [{ ...AREA, up: [0, 0, 1] }] });
  const { lights } = await parseGltf(binary);
  SUN.direction.forEach((value, axis) => assert.ok(Math.abs(lights.lightDirection[axis] - value) < TOLERANCE));
  const [area] = lights.areaLights;
  AREA.direction.forEach((value, axis) => assert.ok(Math.abs(area.direction[axis] - value) < TOLERANCE));
  AREA.position.forEach((value, axis) => assert.ok(Math.abs(area.position[axis] - value) < TOLERANCE));
  assert.ok(Math.abs(area.intensity - AREA.intensity) < 1e-5);
  assert.equal(area.width, 2);
  assert.equal(area.height, 0.5);
  assert.deepEqual(area.up, [0, 0, 1]);
  assert.equal(lights.spotLights, undefined, 'the area spot is not also a plain spot');
});

test('no sun is written at key intensity 0, and no lights leaves the file as it was', () => {
  const exported = exportGlb(boxParts());
  assert.equal(addSceneLightsToGlb(exported, {}), exported);
  assert.equal(lightNodes(jsonOf(addSceneLightsToGlb(exported, { areaLights: [AREA] }))).filter(({ light }) => light.type === 'directional').length, 0);
});

test('a plain spot with no area record stays a spot, and a broken record is ignored', async () => {
  const exported = addSceneLightsToGlb(exportGlb(boxParts()), { areaLights: [AREA] });
  const document = jsonOf(exported);
  document.extensions.KHR_lights_punctual.lights[0].extras.areaLight.width = -1;
  const text = new TextEncoder().encode(JSON.stringify(document));
  const padded = Math.ceil(text.length / 4) * 4;
  const oldLength = new DataView(exported).getUint32(12, true);
  const rest = new Uint8Array(exported, 20 + oldLength);
  const output = new Uint8Array(20 + padded + rest.length);
  output.set(new Uint8Array(exported, 0, 20));
  output.fill(0x20, 20, 20 + padded);
  output.set(text, 20);
  output.set(rest, 20 + padded);
  new DataView(output.buffer).setUint32(8, output.length, true);
  new DataView(output.buffer).setUint32(12, padded, true);
  const { lights } = await parseGltf(output.buffer);
  assert.equal(lights.areaLights, undefined);
  assert.equal(lights.spotLights.length, 1);
});

test('the omissions say area lights are approximated as spots and portals are left out', () => {
  const recipe = { environment: { areaLights: [AREA, AREA, { ...AREA, portal: true }] } };
  assert.deepEqual(omittedFromGlb(recipe, { areaLights: true }), ['area lights approximated as spot lights (2)', 'area light portals (1)']);
  assert.deepEqual(omittedFromGlb(recipe), ['area lights (3)']);
});
