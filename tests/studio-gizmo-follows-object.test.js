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
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0 }],
    nodes: [
      { id: 'lighthouse' },
      { id: 'tower', parent: 'lighthouse', geometry: 'cube', material: 'paint', translation: [8, 2, -3], scale: [1, 4, 1] },
      { id: 'lamp', parent: 'lighthouse', geometry: 'cube', material: 'paint', translation: [8, 5, -3] },
      { id: 'solo', geometry: 'cube', material: 'paint', translation: [-4, 1, 0] },
    ],
    camera: { eye: [0, 8, 24], target: [6, 2, -3], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function mount(testContext) {
  const controller = createStudioController({ scene: createAgentScene(makeRecipe()), viewportWidth: 1251, viewportHeight: 932 });
  testContext.after(() => controller.dispose());
  return controller;
}

function pixelsBetween(first, second) {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function drag(controller, tool, axis, amount) {
  controller.setTool(tool);
  const handles = controller.gizmoHandles();
  controller.beginGizmoDrag(axis, handles.origin.x + 40, handles.origin.y - 5);
  controller.setGizmoTypedAmount(amount);
  controller.endGizmoDrag();
}

function nodeOf(controller, id) {
  return controller.exportRecipe().nodes.find(node => node.id === id);
}

test('a group selected far from its own origin shows its handles where its contents are', t => {
  const controller = mount(t);
  controller.selectNode('lighthouse');
  controller.setTool('translate');
  const contents = controller.nodeBounds('lighthouse');
  const centre = controller.projectWorldPoint(contents.min.map((value, axis) => (value + contents.max[axis]) / 2));
  assert.ok(pixelsBetween(controller.gizmoHandles().origin, centre) < 2, 'the handle stands on the middle of the contents');
});

test('the handles follow a group that an external edit moved, without selecting it again', t => {
  const controller = mount(t);
  controller.selectNode('lighthouse');
  const recipe = controller.exportRecipe();
  recipe.nodes.find(node => node.id === 'lighthouse').translation = [-9, 0, 4];
  controller.loadRecipe(recipe);
  const contents = controller.nodeBounds('lighthouse');
  const centre = controller.projectWorldPoint(contents.min.map((value, axis) => (value + contents.max[axis]) / 2));
  assert.ok(pixelsBetween(controller.gizmoHandles().origin, centre) < 2);
});

test('an object with its own geometry keeps its handles on its origin', t => {
  const controller = mount(t);
  controller.selectNode('solo');
  const origin = controller.projectWorldPoint([-4, 1, 0]);
  assert.ok(pixelsBetween(controller.gizmoHandles().origin, origin) < 0.01);
});

test('a group drag stores the same transform change as before, and a turn keeps its handle in place', t => {
  const controller = mount(t);
  controller.selectNode('lighthouse');
  drag(controller, 'translate', 'x', 3);
  assert.deepEqual(nodeOf(controller, 'lighthouse').translation.map(value => Number(value.toFixed(4))), [3, 0, 0]);
  controller.setTool('rotate');
  const before = controller.gizmoHandles().origin;
  const handles = controller.gizmoHandles();
  controller.beginGizmoDrag('y', handles.axes.y.x + 10, handles.axes.y.y);
  controller.setGizmoTypedAmount(90);
  const during = controller.gizmoHandles().origin;
  assert.ok(pixelsBetween(before, during) < 0.01, 'the handle does not wander while the group turns');
  controller.endGizmoDrag();
  const turned = nodeOf(controller, 'lighthouse').rotation;
  assert.ok(Math.abs(Math.abs(turned[1]) - Math.SQRT1_2) < 1e-3, `a quarter turn about Y: ${turned}`);
});

test('an object with geometry stores the same move, turn and size change as before', t => {
  const controller = mount(t);
  controller.selectNode('solo');
  drag(controller, 'translate', 'x', 2);
  assert.deepEqual(nodeOf(controller, 'solo').translation.map(value => Number(value.toFixed(4))), [-2, 1, 0]);
  drag(controller, 'scale', 'y', 2);
  assert.ok(Math.abs(nodeOf(controller, 'solo').scale[1] - 2) < 1e-3, `${nodeOf(controller, 'solo').scale}`);
});
