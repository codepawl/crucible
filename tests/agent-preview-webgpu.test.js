import assert from 'node:assert/strict';
import test from 'node:test';
import { previewHarness } from './support/preview-harness.mjs';
import { webGpuMaterialMapKey, webGpuPreviewModules } from '../scripts/agent-preview-webgpu.js';
import * as probes from '../src/glaze-webgpu-probes.js';

test('probes and blended water keep higher precision on both backends', () => {
  const { previewColorOptions } = previewHarness();
  const previewCompactColor = parts => previewColorOptions(parts).compactColor;
  const plain = { material: { tag: 'surface' } };
  assert.equal(previewCompactColor([plain]), true);
  assert.equal(previewCompactColor([plain, { material: { environmentProbe: {} } }]), false);
  assert.equal(previewCompactColor([{ material: { tag: 'water', alphaMode: 'blend' } }]), false);
  assert.equal(previewCompactColor([{ material: { tag: 'water', alphaMode: 'opaque' } }]), true);
});

test('the shared preview supplies reflection resources only for probed parts, independently of cascades', () => {
  const modules = { cascades: {}, probes };
  const plain = { material: {} };
  const reflective = { material: { environmentProbe: { data: new Float32Array(3) } } };
  assert.deepEqual(webGpuPreviewModules([plain], {}, modules), { cascadeModule: null, probeModule: null });
  const active = webGpuPreviewModules([plain, reflective], {}, modules);
  assert.equal(active.probeModule.WebGpuProbes, probes.WebGpuProbes);
  assert.equal(active.cascadeModule, null);
  assert.equal(webGpuPreviewModules([reflective], { shadowCascades: {} }, modules).cascadeModule, modules.cascades);
  const water = { material: { tag: 'water', waterReflection: true } };
  const waterMod = { water: true };
  const reflMod = { mirror: true };
  const withWater = webGpuPreviewModules([plain, water], {}, { ...modules, waterModule: waterMod, waterReflectionModule: reflMod });
  assert.equal(withWater.waterModule, waterMod);
  assert.equal(withWater.waterReflectionModule, reflMod);
  const withoutWater = webGpuPreviewModules([plain], {}, { ...modules, waterModule: waterMod, waterReflectionModule: reflMod });
  assert.equal(withoutWater.waterModule, null);
  assert.equal(withoutWater.waterReflectionModule, null);
});

test('an added, replaced or removed probe rebuilds preview bindings even if the part layout is unchanged', () => {
  const material = {};
  const parts = [{ material }];
  const before = webGpuMaterialMapKey(parts);
  const data = new Float32Array(3);
  material.environmentProbe = { data };
  const active = webGpuMaterialMapKey(parts);
  assert.notEqual(active, before);
  material.environmentProbe = { data };
  assert.equal(webGpuMaterialMapKey(parts), active);
  material.environmentProbe.data = data.slice();
  assert.notEqual(webGpuMaterialMapKey(parts), active);
  delete material.environmentProbe;
  assert.equal(webGpuMaterialMapKey(parts), before);
});
