import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, normalizeAgentLook } from '../src/agent-scene.js';
import { CLAY_LOOK_EFFECTS, CLAY_LOOK_MATERIAL, CLAY_LOOK_VIEW_TRANSFORM, clayEffectsFor, clayMaterialFor, clayPartsFor } from '../src/clay-look.js';
import { STUDIO_LOOK_PRESETS, activeLookPresetId, environmentUnderLook } from '../src/studio-look-gallery.js';
import { shadingPartsFor, shadingPartsKey } from '../src/studio-shading-parts.js';

function sampleRecipe(environment = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0.04 }],
    materials: [
      { id: 'metal', tag: 'surface', color: [0.9, 0.2, 0.1], roughness: 0.15, metallic: 0.9 },
      { id: 'glass', tag: 'surface', color: [0.6, 0.85, 0.95], roughness: 0.05, metallic: 0, alphaMode: 'blend', opacity: 0.3 },
    ],
    nodes: [
      { id: 'hero', geometry: 'cube', material: 'metal', translation: [0, 0.5, 0] },
      { id: 'pane', geometry: 'cube', material: 'glass', translation: [2, 0.5, 0] },
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', ...environment },
  };
}

test('clayPartsFor wraps surfaces non-destructively with stable stand-in identity and preserves glass/volumetrics', () => {
  const opaque = { name: 'hero', visible: true, matrix: new Float32Array(16), material: { color: [0.9, 0.1, 0.1], metallic: 0.9, roughness: 0.1, tag: 'surface' } };
  const sheet = { name: 'leaf', visible: true, matrix: new Float32Array(16), material: { color: [0.2, 0.6, 0.2], roughness: 0.6, doubleSided: true, tag: 'surface' } };
  const glass = { name: 'pane', visible: true, matrix: new Float32Array(16), material: { color: [0.4, 0.7, 0.9], alphaMode: 'blend', opacity: 0.25, tag: 'surface' } };
  const flame = { name: 'fire', visible: true, matrix: new Float32Array(16), material: { color: [1, 0.5, 0.1], tag: 'fire' } };
  const parts = [opaque, sheet, glass, flame];

  assert.equal(clayPartsFor(parts, false), parts, 'disabled clay returns parts unchanged');

  const first = clayPartsFor(parts, true);
  const second = clayPartsFor(parts, true);
  assert.deepEqual(first, second, 'stand-ins keep part identity across frames');
  assert.equal(first[0], second[0]);
  assert.deepEqual(first[0].material, CLAY_LOOK_MATERIAL);
  assert.equal(opaque.material.metallic, 0.9, 'authored material is never mutated');
  assert.equal(first[1].material.doubleSided, true, 'doubleSided is preserved');
  assert.deepEqual(first[1].material.color, CLAY_LOOK_MATERIAL.color);
  assert.equal(first[2].material.alphaMode, 'blend', 'blended glass stays translucent');
  assert.equal(first[2].material.opacity, 0.25);
  assert.equal(first[3].material, flame.material, 'volumetric fire passes through');

  opaque.visible = false;
  assert.equal(first[0].visible, false, 'stand-in reads live part properties');
  opaque.material = { color: [0.1, 0.2, 0.8], alphaMode: 'blend', opacity: 0.4, tag: 'surface' };
  assert.equal(first[0].material.alphaMode, 'blend', 'stand-in reacts when source material changes');
});

test('clayMaterialFor handles water and nullish materials and clayEffectsFor keeps stronger user AO', () => {
  assert.equal(clayMaterialFor(null), CLAY_LOOK_MATERIAL);
  const waterClay = clayMaterialFor({ tag: 'water', opacity: 1 });
  assert.equal(waterClay.alphaMode, 'blend');
  assert.equal(waterClay.opacity, 0.35);

  assert.deepEqual(clayEffectsFor({}), CLAY_LOOK_EFFECTS);
  assert.deepEqual(clayEffectsFor({ ambientOcclusion: 0.7, ambientOcclusionRadius: 1.2 }), { ambientOcclusion: 0.7, ambientOcclusionRadius: 1.2 });
});

test('environment.clay validates, omits when false, clears with null, and never mutates scene.parts', () => {
  const plain = normalizeAgentLook({});
  assert.equal('clay' in plain.environment, false);
  assert.equal(normalizeAgentLook({ environment: { clay: false } }).environment.clay, false);
  assert.equal(normalizeAgentLook({ environment: { clay: true } }).environment.clay, true);
  assert.throws(() => normalizeAgentLook({ environment: { clay: 'yes' } }), /environment\.clay/);

  const scene = createAgentScene(sampleRecipe({ clay: true }));
  assert.equal(scene.environment.clay, true);
  assert.equal(scene.parts[0].material.metallic, 0.9, 'scene.parts keeps authored materials for GLB export');

  scene.apply([{ type: 'set-environment', environment: { clay: null } }], { expectedRevision: scene.revision });
  assert.equal('clay' in scene.environment, false, 'null clears environment.clay');
});

test('Studio shadingPartsFor and Looks gallery integrate the Clay look preset', () => {
  const part = { name: 'hero', material: { color: [0.8, 0.2, 0.2], metallic: 0.8, roughness: 0.2, tag: 'surface' } };
  const drawn = shadingPartsFor([part], 'rendered', false, undefined, true);
  assert.deepEqual(drawn[0].material, CLAY_LOOK_MATERIAL);
  assert.equal(shadingPartsFor([part], 'rendered', false, undefined, false)[0], part);
  assert.notEqual(shadingPartsKey('rendered', false, undefined, true), shadingPartsKey('rendered', false, undefined, false));
  assert.equal(shadingPartsKey('solid', false, undefined, true), shadingPartsKey('solid', false, undefined, false));

  const clayPreset = STUDIO_LOOK_PRESETS.find(preset => preset.id === 'clay');
  assert.ok(clayPreset);
  assert.equal(clayPreset.viewTransform, CLAY_LOOK_VIEW_TRANSFORM);
  assert.equal(clayPreset.clay, true);
  assert.equal(activeLookPresetId({ viewTransform: 'agx', clay: true }), 'clay');
  assert.equal(activeLookPresetId({ viewTransform: 'aces', clay: true }), 'clay');
  assert.equal(activeLookPresetId({ viewTransform: 'agx', look: 'warm', clay: true }), null);
  assert.equal(environmentUnderLook({ setup: 'studio' }, clayPreset).clay, true);
  assert.equal(environmentUnderLook({ setup: 'studio', clay: true }, STUDIO_LOOK_PRESETS[0]).clay, undefined);
});
