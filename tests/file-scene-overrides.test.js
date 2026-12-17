import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as worldMaterials from '../src/world-material-shader.js';
import { normalizeMaterialSnippet } from '../src/material-snippet.js';
import {
  applyFileSceneMaterialOverrides,
  logGltfWarnings,
  needsLightShapesForEnvironment,
  needsMaterialSnippetsForOverrides,
  needsWorldMaterialsForOverrides,
} from '../src/file-scene-overrides.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('needsWorldMaterialsForOverrides checks entries and validates type', () => {
  assert.equal(needsWorldMaterialsForOverrides(undefined), false);
  assert.equal(needsWorldMaterialsForOverrides({ Glass: { opacity: 0.5 } }), false);
  assert.equal(needsWorldMaterialsForOverrides({ Pool: { tag: 'water', waterPreset: 'lake' } }), true);
  assert.throws(() => needsWorldMaterialsForOverrides(['water']), TypeError);
});

test('applyFileSceneMaterialOverrides leaves parts untouched when overrides are absent or empty', () => {
  const parts = Object.freeze([{ material: { name: 'Brick', color: [1, 1, 1] } }]);
  assert.equal(applyFileSceneMaterialOverrides(parts, undefined), parts);
  assert.equal(applyFileSceneMaterialOverrides(parts, {}), parts);
  assert.throws(() => applyFileSceneMaterialOverrides(parts, 'invalid'), TypeError);
});

test('applyFileSceneMaterialOverrides applies water overrides via worldMaterials and leaves others by reference', () => {
  const wall = Object.freeze({ material: Object.freeze({ name: 'Brick', color: [0.8, 0.5, 0.4] }) });
  const fakeMap = { image: {} };
  const pool = Object.freeze({
    material: Object.freeze({
      name: 'BasinWater',
      tag: 'gltf',
      color: [0.3, 0.7, 0.9],
      normalMap: fakeMap,
      metallicRoughnessMap: fakeMap,
      occlusionMap: fakeMap,
      emissiveMap: fakeMap,
    }),
  });
  const result = applyFileSceneMaterialOverrides(
    [wall, pool],
    {
      BasinWater: {
        tag: 'water',
        waterPreset: 'lake',
        alphaMode: 'blend',
        opacity: 0.62,
        roughness: 0.08,
        ripples: { strength: 0.85, speed: 1.2 },
      },
    },
    worldMaterials,
  );
  assert.equal(result[0], wall);
  const waterMaterial = result[1].material;
  assert.equal(waterMaterial.tag, 'water');
  assert.equal(waterMaterial.alphaMode, 'blend');
  assert.equal(waterMaterial.opacity, 0.62);
  assert.equal(waterMaterial.roughness, 0.08);
  assert.equal(waterMaterial.waterPreset, 'lake');
  assert.deepEqual(waterMaterial.ripples, { strength: 0.85, speed: 1.2 });
  assert.equal(waterMaterial.normalMap, undefined);
  assert.equal(waterMaterial.metallicRoughnessMap, undefined);
  assert.equal(waterMaterial.occlusionMap, undefined);
  assert.equal(waterMaterial.emissiveMap, undefined);
  assert.throws(() => applyFileSceneMaterialOverrides([pool], { BasinWater: { tag: 'water' } }), Error);
});

test('logGltfWarnings logs every decoded glTF warning once', () => {
  const seen = [];
  logGltfWarnings(undefined, text => seen.push(text));
  assert.deepEqual(seen, []);
  logGltfWarnings(['Downscaled 6 texture image(s) to fit maxTexturePixels'], text => seen.push(text));
  assert.deepEqual(seen, ['glTF: Downscaled 6 texture image(s) to fit maxTexturePixels']);
});

test('needsLightShapesForEnvironment detects shadowed area lights and IES profiles', () => {
  assert.equal(needsLightShapesForEnvironment(undefined), false);
  assert.equal(needsLightShapesForEnvironment({ areaLights: [{ position: [0, 2, 0], direction: [0, -1, 0], width: 1, height: 1 }] }), false);
  assert.equal(needsLightShapesForEnvironment({ areaLights: [{ castShadow: true }] }), true);
  assert.equal(needsLightShapesForEnvironment({ areaLights: [{ ies: 'wide-flood' }] }), true);
  assert.equal(needsLightShapesForEnvironment({ spotLights: [{ ies: 'downlight' }] }), true);
  assert.equal(needsLightShapesForEnvironment({ pointLights: [{ ies: 'batwing' }] }), true);
});

test('applyFileSceneMaterialOverrides falls back to part.name when glTF materials are unnamed', () => {
  const sharedUnnamed = Object.freeze({ tag: 'gltf', color: [0.2, 0.4, 0.6], opacity: 1 });
  const tailrace = Object.freeze({ name: 'tailrace_water', material: sharedUnnamed });
  const reservoir = Object.freeze({ name: 'reservoir_water', material: sharedUnnamed });
  const secondTailrace = Object.freeze({ name: 'tailrace_water', material: sharedUnnamed });
  const result = applyFileSceneMaterialOverrides(
    [tailrace, reservoir, secondTailrace],
    {
      tailrace_water: { tag: 'water', opacity: 0.24, ripples: { strength: 0.6, speed: 1, windDirection: 90 } },
      reservoir_water: { tag: 'water', opacity: 0.34, ripples: { strength: 0.3, speed: 0.5, windDirection: 90 } },
    },
    worldMaterials,
  );
  assert.equal(result[0].material.tag, 'water');
  assert.equal(result[0].material.opacity, 0.24);
  assert.equal(result[1].material.tag, 'water');
  assert.equal(result[1].material.opacity, 0.34);
  assert.notEqual(result[0].material, result[1].material);
  assert.equal(result[0].material, result[2].material);
});

test('applyFileSceneMaterialOverrides normalizes material snippets and matches hydro scene.json', () => {
  const hydroConfig = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/showcase/hydro/scene.json'), 'utf8'));
  assert.equal(needsWorldMaterialsForOverrides(hydroConfig.materials), true);
  assert.equal(needsMaterialSnippetsForOverrides(hydroConfig.materials), true);
  const parts = [
    Object.freeze({ name: 'tailrace_water', material: Object.freeze({ tag: 'gltf', color: [0.02, 0.06, 0.09], alphaMode: 'blend', opacity: 0.24 }) }),
    Object.freeze({ name: 'reservoir_water', material: Object.freeze({ tag: 'gltf', color: [0.01, 0.05, 0.08], alphaMode: 'blend', opacity: 0.34 }) }),
    Object.freeze({ name: 'spillway_water', material: Object.freeze({ tag: 'gltf', color: [1, 1, 1], alphaMode: 'opaque', opacity: 1 }) }),
    Object.freeze({ name: 'plunge_foam', material: Object.freeze({ tag: 'gltf', color: [0.9, 0.95, 0.98], alphaMode: 'blend', opacity: 0.92 }) }),
  ];
  assert.throws(() => applyFileSceneMaterialOverrides(parts, hydroConfig.materials, worldMaterials), /material-snippet\.js/);
  const updated = applyFileSceneMaterialOverrides(parts, hydroConfig.materials, worldMaterials, normalizeMaterialSnippet);
  assert.equal(updated[0].material.tag, 'water');
  assert.equal(updated[0].material.ripples.windDirection, 90);
  assert.equal(updated[1].material.tag, 'water');
  assert.equal(updated[1].material.ripples.windDirection, 90);
  assert.equal(typeof updated[2].material.snippet?.feature, 'string');
  assert.equal(typeof updated[3].material.snippet?.feature, 'string');
  assert.notEqual(updated[2].material.snippet.feature, updated[3].material.snippet.feature);
});
