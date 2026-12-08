import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function makeController(events = []) {
  return createStudioController({
    scene: createAgentScene(makeRecipe()),
    viewportWidth: 800,
    viewportHeight: 600,
    onChange: detail => events.push(detail.kind),
  });
}

const roughnessOf = controller => controller.exportRecipe().materials[0].roughness;

test('a trial change shows on the scene, adds no history and ends back on the scene it started from', () => {
  const controller = makeController();
  const before = controller.exportRecipe();
  controller.tryChange(() => controller.updateMaterial('paint', { roughness: 0.95 }));
  assert.equal(roughnessOf(controller), 0.95);
  assert.equal(controller.trying, true);
  assert.equal(controller.history.labels.length, 0);
  assert.equal(controller.endTrial(), true);
  assert.deepEqual(controller.exportRecipe(), before);
  assert.equal(controller.trying, false);
  assert.equal(controller.history.labels.length, 0);
});

test('a real edit during a trial drops the trial first, so only the real edit stays and enters history', () => {
  const controller = makeController();
  controller.tryChange(() => controller.updateMaterial('paint', { roughness: 0.95 }));
  controller.updateMaterial('paint', { metallic: 0.8 });
  const material = controller.exportRecipe().materials[0];
  assert.equal(material.roughness, 0.4);
  assert.equal(material.metallic, 0.8);
  assert.equal(controller.trying, false);
  assert.equal(controller.history.labels.length, 1);
});

test('a change made as a step is one named history step that undo takes back whole', () => {
  const controller = makeController();
  const before = controller.exportRecipe();
  controller.changeAsStep('Clay with soft light', () => {
    controller.updateMaterial('paint', { roughness: 0.9 });
    controller.updateLook({ environment: { setup: 'overcast' } });
  });
  assert.deepEqual(controller.history.labels, ['Clay with soft light']);
  assert.equal(controller.exportRecipe().environment.setup, 'overcast');
  controller.undo();
  assert.deepEqual(controller.exportRecipe(), before);
  controller.updateMaterial('paint', { roughness: 0.2 });
  assert.notEqual(controller.history.labels.at(-1), 'Clay with soft light', 'the label must not stick to later edits');
});

test('reading the scene after a change leaves no edit, no history and no change event', () => {
  const events = [];
  const controller = makeController(events);
  const before = controller.exportRecipe();
  const roughness = controller.readSceneAfterChange(
    () => controller.updateMaterial('paint', { roughness: 0.7 }),
    scene => scene.exportRecipe().materials[0].roughness,
  );
  assert.equal(roughness, 0.7);
  assert.deepEqual(controller.exportRecipe(), before);
  assert.equal(controller.history.labels.length, 0);
  assert.deepEqual(events, []);
});

test('a step without a label is refused with the name to pass', () => {
  const controller = makeController();
  assert.throws(() => controller.changeAsStep('', () => {}), /needs a label/);
});
