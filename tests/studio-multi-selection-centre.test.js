import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController, selectionFrameRect } from '../src/studio.js';
import { createPivotSource } from '../src/studio-pivot.js';

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0 }],
    nodes: [
      { id: 'left', geometry: 'cube', material: 'paint', translation: [-6, 0, 0] },
      { id: 'middle', geometry: 'cube', material: 'paint', translation: [0, 0, 2] },
      { id: 'right', geometry: 'cube', material: 'paint', translation: [8, 4, 0] },
      { id: 'parent', geometry: 'cube', material: 'paint', translation: [0, 0, -8] },
      { id: 'child', parent: 'parent', geometry: 'cube', material: 'paint', translation: [3, 0, 0] },
      { id: 'group' },
      { id: 'inside', parent: 'group', geometry: 'cube', material: 'paint', translation: [10, 0, -10] },
      { id: 'inside-two', parent: 'group', geometry: 'cube', material: 'paint', translation: [14, 0, -10] },
    ],
    camera: { eye: [4, 14, 30], target: [4, 0, -2], up: [0, 1, 0], fov: 45, near: 0.1, far: 200 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function mount(testContext, mode = 'bounds-center') {
  const controller = createStudioController({ scene: createAgentScene(makeRecipe()), viewportWidth: 1251, viewportHeight: 932 });
  testContext.after(() => controller.dispose());
  const choice = { mode };
  controller.pivotHook.source = createPivotSource({ controller, readMode: () => choice.mode });
  return { controller, choice };
}

const near = (actual, expected, message) => assert.ok(actual.every((value, axis) => Math.abs(value - expected[axis]) < 1e-3), `${message}: ${actual} vs ${expected}`);
const nodeOf = (controller, id) => controller.exportRecipe().nodes.find(node => node.id === id);
const pixels = (first, second) => Math.hypot(first.x - second.x, first.y - second.y);

function drag(controller, tool, axis, amount) {
  controller.setTool(tool);
  const handles = controller.gizmoHandles();
  controller.beginGizmoDrag(axis, handles.origin.x + 40, handles.origin.y - 5);
  controller.setGizmoTypedAmount(amount);
  controller.endGizmoDrag();
}

test('the handles of three separated objects stand at the middle of their combined box, not on the last one picked', t => {
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right'], { active: 'right' });
  controller.setTool('translate');
  // The boxes span x -6.5 to 8.5, y -0.5 to 4.5, z -0.5 to 2.5.
  assert.ok(pixels(controller.gizmoHandles().origin, controller.projectWorldPoint([1, 2, 1])) < 0.5);
  assert.ok(pixels(controller.gizmoHandles().origin, controller.projectWorldPoint([8, 4, 0])) > 20);
});

test('choosing the active part, or the average of origins, keeps those places', t => {
  const { controller, choice } = mount(t);
  controller.selectNodes(['left', 'middle', 'right'], { active: 'right' });
  choice.mode = 'active';
  assert.ok(pixels(controller.gizmoHandles().origin, controller.projectWorldPoint([8, 4, 0])) < 0.5);
  choice.mode = 'median';
  assert.ok(pixels(controller.gizmoHandles().origin, controller.projectWorldPoint([2 / 3, 4 / 3, 2 / 3])) < 0.5);
});

test('a move, turn and size change of three objects act about the shared centre and store ordinary transforms', t => {
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right'], { active: 'right' });
  drag(controller, 'translate', 'x', 3);
  near(nodeOf(controller, 'left').translation, [-3, 0, 0], 'left moved');
  near(nodeOf(controller, 'middle').translation, [3, 0, 2], 'middle moved');
  near(nodeOf(controller, 'right').translation, [11, 4, 0], 'right moved');
  controller.undo();
  drag(controller, 'rotate', 'y', 90);
  const turned = ['left', 'middle', 'right'].map(id => nodeOf(controller, id).translation);
  // Every part keeps its distance from the centre (1, ., 1) and the three stay apart: the turn is about one point.
  const distances = [[-6, 0], [0, 2], [8, 0]].map(([x, z], index) => [Math.hypot(x - 1, z - 1), Math.hypot(turned[index][0] - 1, turned[index][2] - 1)]);
  for (const [before, after] of distances) assert.ok(Math.abs(before - after) < 1e-3, `${before} vs ${after}`);
  assert.ok(Math.abs(turned[0][0] - 1) > 0 || Math.abs(turned[0][2] - 0) > 1, 'the left one moved around the centre');
  controller.undo();
  drag(controller, 'scale', 'x', 2);
  assert.ok(Math.abs(nodeOf(controller, 'left').translation[0] - (1 + (-6 - 1) * 2)) < 1e-3, `${nodeOf(controller, 'left').translation}`);
  assert.ok(Math.abs(nodeOf(controller, 'right').translation[0] - (1 + (8 - 1) * 2)) < 1e-3);
});

test('with each part\'s origin chosen, a turn leaves the positions alone', t => {
  const { controller } = mount(t, 'individual');
  controller.selectNodes(['left', 'middle', 'right']);
  drag(controller, 'rotate', 'y', 90);
  near(nodeOf(controller, 'left').translation, [-6, 0, 0], 'left stays');
  near(nodeOf(controller, 'right').translation, [8, 4, 0], 'right stays');
});

test('a parent and its child selected together move once, not twice', t => {
  const { controller } = mount(t);
  controller.selectNodes(['parent', 'child'], { active: 'child' });
  drag(controller, 'translate', 'x', 3);
  near(nodeOf(controller, 'parent').translation, [3, 0, -8], 'parent moved');
  near(nodeOf(controller, 'child').translation, [3, 0, 0], 'child kept its place in the parent');
});

test('the box shows for two or more objects and for a group with no geometry, and for no ordinary object', t => {
  const { controller } = mount(t);
  controller.selectNode('left');
  assert.equal(controller.selectionBoundsBox(), null);
  controller.selectNodes(['left', 'middle', 'right']);
  const box = controller.selectionBoundsBox();
  near(box.minimum, [-6.5, -0.5, -0.5], 'box minimum');
  near(box.maximum, [8.5, 4.5, 2.5], 'box maximum');
  assert.equal(box.corners.length, 8);
  const farCorner = controller.projectWorldPoint([8.5, 4.5, 2.5]);
  near([box.corners[7].x, box.corners[7].y], [farCorner.x, farCorner.y], 'far corner on the screen');
  controller.selectNode('group');
  const groupBox = controller.selectionBoundsBox();
  near(groupBox.minimum, [9.5, -0.5, -10.5], 'group minimum');
  near(groupBox.maximum, [14.5, 0.5, -9.5], 'group maximum');
});

test('the box follows the objects while they are dragged', t => {
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right']);
  controller.setTool('translate');
  const handles = controller.gizmoHandles();
  controller.beginGizmoDrag('x', handles.origin.x + 40, handles.origin.y - 5);
  controller.setGizmoTypedAmount(5);
  near(controller.selectionBoundsBox().minimum, [-1.5, -0.5, -0.5], 'box moved with the drag');
  controller.endGizmoDrag();
});

test('the frame is the projected bounds of three nodes and of a group, padded by 8 px', t => {
  const { controller } = mount(t);
  const expected = (minimum, maximum) => {
    const points = [0, 1, 2, 3, 4, 5, 6, 7].map(mask => controller.projectWorldPoint([mask & 1 ? maximum[0] : minimum[0], mask & 2 ? maximum[1] : minimum[1], mask & 4 ? maximum[2] : minimum[2]]));
    return { left: Math.min(...points.map(point => point.x)) - 8, right: Math.max(...points.map(point => point.x)) + 8, top: Math.min(...points.map(point => point.y)) - 8, bottom: Math.max(...points.map(point => point.y)) + 8 };
  };
  const check = (box, bounds) => {
    const frame = selectionFrameRect(box.corners, 1251, 932);
    assert.ok(Math.abs(frame.x - Math.max(0, bounds.left)) < 1e-6 && Math.abs(frame.y - Math.max(0, bounds.top)) < 1e-6);
    assert.ok(Math.abs(frame.x + frame.width - Math.min(1251, bounds.right)) < 1e-6 && Math.abs(frame.y + frame.height - Math.min(932, bounds.bottom)) < 1e-6);
  };
  controller.selectNodes(['left', 'middle', 'right']);
  check(controller.selectionBoundsBox(), expected([-6.5, -0.5, -0.5], [8.5, 4.5, 2.5]));
  controller.selectNode('group');
  check(controller.selectionBoundsBox(), expected([9.5, -0.5, -10.5], [14.5, 0.5, -9.5]));
});

test('the frame is clamped to the viewport, and skipped when a corner is behind the camera', t => {
  const frame = selectionFrameRect([{ x: -50, y: 10 }, { x: 2000, y: 2000 }], 1251, 932);
  assert.deepEqual(frame, { x: 0, y: 2, width: 1251, height: 930 });
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right']);
  const recipe = controller.exportRecipe();
  recipe.camera.eye = [1, 2, -3];
  recipe.camera.target = [1, 2, -10];
  controller.loadRecipe(recipe);
  assert.equal(controller.selectionBoundsBox(), null);
});
