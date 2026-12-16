import test from 'node:test';
import assert from 'node:assert/strict';

import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { createAgentScene } from '../src/agent-scene.js';
import { DEFAULT_SCENE_OUTPUT, normalizeSceneOutput, sceneOutputOf } from '../src/scene-output.js';
import { normalizeJobSettings } from '../scripts/agent-render-jobs.mjs';

const EMPTY_RECIPE = Object.freeze({ format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [] });

test('an output record keeps its size, fills in 24 fps and refuses a size or rate outside the job limits', () => {
  assert.deepEqual(normalizeSceneOutput({ width: 1080, height: 1920 }), { width: 1080, height: 1920, fps: 24 });
  assert.deepEqual(normalizeSceneOutput({ width: 1280, height: 720, fps: 60 }), { width: 1280, height: 720, fps: 60 });
  assert.equal(normalizeSceneOutput(null), null);
  assert.throws(() => normalizeSceneOutput({ width: 32, height: 720 }), /output\.width must be a whole number from 64/);
  assert.throws(() => normalizeSceneOutput({ width: 1280.5, height: 720 }), /output\.width/);
  assert.throws(() => normalizeSceneOutput({ width: 3840, height: 3840 }), /pixel limit\. Fix: lower width or height/);
  assert.throws(() => normalizeSceneOutput({ width: 1280, height: 720, fps: 120 }), /output\.fps must be a whole number from 1 to 60/);
  assert.throws(() => normalizeSceneOutput({ width: 1280, height: 720, format: 'mp4' }), /no field "format"\. Fix: pass only width, height, fps, units and variants/);
  assert.throws(() => normalizeSceneOutput([1280, 720]), /output must be an object like/);
});

test('a scene without an output record reads the default frame', () => {
  assert.deepEqual(sceneOutputOf(EMPTY_RECIPE), DEFAULT_SCENE_OUTPUT);
  assert.deepEqual(sceneOutputOf({ ...EMPTY_RECIPE, output: { width: 800, height: 800, fps: 30 } }), { width: 800, height: 800, fps: 30 });
});

test('scene_apply set-output sets, replaces and clears the output, and a scene without one keeps its recipe as before', () => {
  assert.ok(AGENT_SCENE_CAPABILITIES.operations.includes('set-output'));
  const scene = createAgentScene({ ...EMPTY_RECIPE });
  assert.equal(scene.output, null);
  assert.equal(Object.hasOwn(scene.exportRecipe(), 'output'), false);
  scene.apply([{ type: 'set-output', output: { width: 1080, height: 1350 } }], { expectedRevision: scene.revision });
  assert.deepEqual(scene.exportRecipe().output, { width: 1080, height: 1350, fps: 24 });
  scene.apply([{ type: 'set-output', output: { width: 1920, height: 1080, fps: 30 } }], { expectedRevision: scene.revision });
  assert.deepEqual(scene.output, { width: 1920, height: 1080, fps: 30 });
  assert.throws(() => scene.apply([{ type: 'set-output', output: { width: 10, height: 1080 } }], { expectedRevision: scene.revision }), /output\.width/);
  assert.deepEqual(scene.output, { width: 1920, height: 1080, fps: 30 }, 'a refused op leaves the output as it was');
  scene.apply([{ type: 'set-output', output: null }], { expectedRevision: scene.revision });
  assert.equal(Object.hasOwn(scene.exportRecipe(), 'output'), false, 'cleared, the recipe reads as if it never had one');
});

test('a render job takes the scene output for any size or fps it leaves out, and its own values win', () => {
  const recipe = { ...EMPTY_RECIPE, output: { width: 1280, height: 720, fps: 30 } };
  const fromScene = normalizeJobSettings({ kind: 'video', duration: 1 }, [], recipe);
  assert.deepEqual([fromScene.width, fromScene.height, fromScene.fps], [1280, 720, 30]);
  const ownSize = normalizeJobSettings({ kind: 'image', width: 640, height: 640 }, [], recipe);
  assert.deepEqual([ownSize.width, ownSize.height], [640, 640]);
  assert.throws(() => normalizeJobSettings({ kind: 'image' }, [], EMPTY_RECIPE), /width must be within 64/);
});

test('the Output rows read the default frame, name a preset size and write a whole size from a preset', async () => {
  const { propertyFieldsFor } = await import('../src/studio-properties.js');
  const rows = Object.fromEntries(propertyFieldsFor('output').map(row => [row.id, row]));
  assert.deepEqual(Object.keys(rows), ['size', 'width', 'height', 'units', 'fps']);
  assert.equal(rows.size.read({}), '1920x1080', 'a scene without an output shows the default frame');
  assert.deepEqual([rows.width.read({}), rows.height.read({}), rows.fps.read({})], [1920, 1080, 24]);
  assert.equal(rows.size.read({ width: 1080, height: 1920, fps: 30 }), '1080x1920');
  assert.equal(rows.size.read({ width: 1000, height: 700, fps: 24 }), 'custom', 'a size no preset has reads as Custom');
  assert.deepEqual(rows.size.write('1080x1350'), { width: 1080, height: 1350 });
  assert.deepEqual(rows.size.write('custom'), {}, 'Custom changes nothing by itself');
  assert.deepEqual(rows.fps.write(60), { fps: 60 });
});

test('output.units accepts the five length units, stays absent when not given and names the values when refused', () => {
  for (const units of ['m', 'cm', 'mm', 'ft', 'in']) {
    assert.deepEqual(normalizeSceneOutput({ width: 1280, height: 720, units }), { width: 1280, height: 720, fps: 24, units });
  }
  assert.equal(Object.hasOwn(normalizeSceneOutput({ width: 1280, height: 720 }), 'units'), false);
  assert.throws(() => normalizeSceneOutput({ width: 1280, height: 720, units: 'km' }), /output\.units must be one of m, cm, mm, ft, in, got "km"/);
  assert.throws(() => normalizeSceneOutput({ width: 1280, height: 720, units: 5 }), /output\.units must be one of/);
  assert.throws(() => normalizeSceneOutput({ width: 1280, height: 720, unit: 'mm' }), /pass only width, height, fps, units and variants/);
});

test('scene_apply set-output round-trips units through exportRecipe and replaces them', () => {
  const scene = createAgentScene({ ...EMPTY_RECIPE });
  scene.apply([{ type: 'set-output', output: { width: 1920, height: 1080, units: 'mm' } }], { expectedRevision: scene.revision });
  assert.deepEqual(scene.exportRecipe().output, { width: 1920, height: 1080, fps: 24, units: 'mm' });
  scene.apply([{ type: 'set-output', output: { width: 1920, height: 1080 } }], { expectedRevision: scene.revision });
  assert.equal(Object.hasOwn(scene.exportRecipe().output, 'units'), false);
  assert.throws(() => scene.apply([{ type: 'set-output', output: { width: 1920, height: 1080, units: 'yd' } }], { expectedRevision: scene.revision }), /output\.units/);
  assert.deepEqual(createAgentScene(scene.exportRecipe()).exportRecipe().output, { width: 1920, height: 1080, fps: 24 });
});

test('an output that names only the unit keeps the default frame (#3844)', () => {
  assert.deepEqual(normalizeSceneOutput({ units: 'mm' }), { ...DEFAULT_SCENE_OUTPUT, units: 'mm' });
  assert.throws(() => normalizeSceneOutput({ units: 'mm', width: 800 }), /output\.height/);
  assert.throws(() => normalizeSceneOutput({}), /output\.width/);
});
