import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { markLiveGeometry } from '../src/live-geometry.js';
import { partsWorldBox, selectionBoxBackFaces, selectionBoxEdges } from '../src/studio-selection-box.js';
import { createPivotSource } from '../src/studio-pivot.js';
import { STUDIO_PREFERENCES_KEY, STUDIO_PREFERENCES_VERSION, loadStudioPreferences, saveStudioPreferences } from '../src/studio-preferences.js';

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }, { id: 'cone', type: 'cone', radiusTop: 0, radiusBottom: 0.5, segments: 16 }],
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
      { id: 'turned-group' },
      { id: 'turned-cone', parent: 'turned-group', geometry: 'cone', material: 'paint', rotation: [0, 0, 0.3826834, 0.9238795] },
      { id: 'hidden-group' },
      { id: 'shown', parent: 'hidden-group', geometry: 'cube', material: 'paint', translation: [0, 0, 20] },
      { id: 'hidden', parent: 'hidden-group', geometry: 'cube', material: 'paint', translation: [100, 0, 20], visible: false },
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
  // The corners stand 4 percent of the longest edge (15) outside the objects, so no edge lies on an outline.
  const farCorner = controller.projectWorldPoint([9.1, 5.1, 3.1]);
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

function lookFrom(controller, camera) {
  const recipe = controller.exportRecipe();
  recipe.camera = { ...recipe.camera, ...camera };
  controller.loadRecipe(recipe);
}

test('the 8 corners make 12 edges, drawn solid where a face turns to the camera and dashed on the far faces', t => {
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right']);
  const box = controller.selectionBoundsBox();
  const edges = selectionBoxEdges(box.corners);
  assert.equal(edges.length, 12);
  // The camera stands above and in front: the top and the near faces turn to it, so 7 edges are front and 5 are back.
  assert.equal(edges.filter(edge => edge.front).length, 7);
  const between = (first, second) => edges.find(edge => (edge.from === box.corners[first] && edge.to === box.corners[second]) || (edge.from === box.corners[second] && edge.to === box.corners[first]));
  assert.equal(between(6, 7).front, true, 'top near edge');
  assert.equal(between(0, 1).front, false, 'bottom far edge');
  assert.equal(between(0, 4).front, false, 'bottom left edge on the far side');
});

test('the handles stand at the middle of the combined box of three objects of unequal size', t => {
  const { controller } = mount(t);
  const recipe = controller.exportRecipe();
  recipe.nodes.find(node => node.id === 'left').scale = [4, 1, 1];
  recipe.nodes.find(node => node.id === 'middle').scale = [1, 5, 1];
  recipe.nodes.find(node => node.id === 'right').scale = [1, 1, 3];
  controller.loadRecipe(recipe);
  controller.selectNodes(['left', 'middle', 'right'], { active: 'right' });
  controller.setTool('translate');
  const { minimum, maximum } = controller.selectionBoundsBox();
  near(minimum, [-8, -2.5, -1.5], 'minimum');
  near(maximum, [8.5, 4.5, 2.5], 'maximum');
  const middle = controller.projectWorldPoint(minimum.map((value, axis) => (value + maximum[axis]) / 2));
  assert.ok(pixels(controller.gizmoHandles().origin, middle) < 0.5);
});

test('looking straight down an axis in an orthographic view, the box is one clean rectangle of 4 edges', t => {
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right']);
  lookFrom(controller, { projection: 'orthographic', orthoScale: 30, eye: [1, 40, 1], target: [1, 0, 1], up: [0, 0, -1] });
  const box = controller.selectionBoundsBox();
  assert.ok(box);
  const edges = selectionBoxEdges(box.corners);
  assert.equal(edges.length, 4);
  assert.ok(edges.every(edge => edge.front));
  assert.ok(edges.every(edge => (Math.abs(edge.from.x - edge.to.x) < 1e-6) !== (Math.abs(edge.from.y - edge.to.y) < 1e-6)), 'each edge is horizontal or vertical');
  const xs = edges.flatMap(edge => [edge.from.x, edge.to.x]);
  const ys = edges.flatMap(edge => [edge.from.y, edge.to.y]);
  controller.setTool('translate');
  const { origin } = controller.gizmoHandles();
  assert.ok(Math.abs(origin.x - (Math.min(...xs) + Math.max(...xs)) / 2) < 0.5);
  assert.ok(Math.abs(origin.y - (Math.min(...ys) + Math.max(...ys)) / 2) < 0.5);
});

test('a part under a mirrored parent (negative scale, as an imported file can carry) gives the same world box', () => {
  // The recipe refuses a negative scale, so the matrix is the one an imported mirrored parent leaves: x flipped about x = 30.
  const mirrored = Float32Array.from([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 30, 0, 0, 1]);
  const positions = Float32Array.from([-0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 5.5, 1.5, 0.5]);
  const parts = [{ name: 'a', matrix: mirrored, geometry: { positions } }];
  const box = partsWorldBox(parts, () => true);
  near(box.minimum, [24.5, -0.5, -0.5], 'minimum');
  near(box.maximum, [30.5, 1.5, 0.5], 'maximum');
  const flat = [0, 1, 2, 3, 4, 5, 6, 7].map(mask => ({ x: mask & 1 ? 40 : 10, y: mask & 2 ? 10 : 40, z: 0, visible: true }));
  assert.equal(selectionBoxEdges(flat).length, 4);
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(mask => ({ x: 100 + (mask & 1 ? 40 : 0) + (mask & 4 ? 10 : 0), y: 100 + (mask & 2 ? 40 : 0) - (mask & 4 ? 10 : 0), visible: true }));
  assert.equal(selectionBoxEdges(corners).length, 12);
});

test('the box is the tight world bounds of turned geometry, and leaves hidden parts out', t => {
  const { controller } = mount(t);
  controller.selectNode('turned-group');
  const bounds = controller.nodeBounds('turned-cone');
  const box = controller.selectionBoundsBox();
  near(box.minimum, bounds.min, 'minimum of the turned cone');
  near(box.maximum, bounds.max, 'maximum of the turned cone');
  controller.selectNode('hidden-group');
  near(controller.selectionBoundsBox().maximum, [0.5, 0.5, 20.5], 'the hidden cube does not stretch it');
});

test('the box is skipped when a corner is behind the camera', t => {
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right']);
  lookFrom(controller, { eye: [1, 2, -3], target: [1, 2, -10] });
  assert.equal(controller.selectionBoundsBox(), null);
});

test('a box is remembered for ordinary geometry but read again for live geometry such as cloth', () => {
  const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const live = { positions: Float32Array.from([0, 0, 0, 1, 1, 1]) };
  const still = { positions: Float32Array.from([0, 0, 0, 1, 1, 1]) };
  markLiveGeometry(live);
  const parts = [{ name: 'cloth', matrix: identity, geometry: live }, { name: 'rock', matrix: identity, geometry: still }];
  partsWorldBox(parts, () => true);
  live.positions[3] = 5;
  still.positions[3] = 5;
  const box = partsWorldBox(parts, () => true);
  assert.equal(box.maximum[0], 5, 'the cloth moved the box');
  assert.equal(partsWorldBox([parts[1]], () => true).maximum[0], 1, 'the still geometry keeps its remembered box');
});

test('faces turned away get the fill: four here, three from a low front view, one real rectangle straight down', t => {
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right']);
  // Above and in front, the top and near faces turn to the camera and the other four are turned away.
  assert.equal(selectionBoxBackFaces(controller.selectionBoundsBox().corners).length, 4);
  lookFrom(controller, { eye: [1, 3, 30], target: [1, 0, 0] });
  const lowBox = controller.selectionBoundsBox();
  const edges = selectionBoxEdges(lowBox.corners);
  assert.equal(edges.length, 12);
  assert.ok(selectionBoxBackFaces(lowBox.corners).length >= 3);
  lookFrom(controller, { projection: 'orthographic', orthoScale: 30, eye: [1, 40, 1], target: [1, 0, 1], up: [0, 0, -1] });
  const withArea = selectionBoxBackFaces(controller.selectionBoundsBox().corners).filter(loop => Math.abs(loop[0].x - loop[2].x) > 1 && Math.abs(loop[0].y - loop[2].y) > 1);
  assert.equal(withArea.length, 1, 'one faint rectangle');
});

test('the margin is 4 percent of the longest edge and at least 2 cm', t => {
  const { controller } = mount(t);
  controller.selectNodes(['left', 'middle', 'right']);
  const box = controller.selectionBoundsBox();
  const grown = controller.projectWorldPoint([-6.5 - 0.6, -0.5 - 0.6, -0.5 - 0.6]);
  near([box.corners[0].x, box.corners[0].y], [grown.x, grown.y], 'minimum corner grown by 0.6 of 15');
  const floor = controller.projectWorldPoint([-6.5 - 0.02, -0.5 - 0.02, -0.5 - 0.02]);
  assert.ok(pixels(box.corners[0], floor) > 1, 'more than the 2 cm floor');
});

function memoryStorage(initial) {
  const values = new Map(initial === undefined ? [] : [[STUDIO_PREFERENCES_KEY, JSON.stringify(initial)]]);
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('a profile saved before the version moves from Active part to Selection centre once, and keeps a later choice', () => {
  assert.equal(loadStudioPreferences(memoryStorage({ transformPivot: 'active', gizmoSize: 'large' })).transformPivot, 'bounds-center');
  assert.equal(loadStudioPreferences(memoryStorage({ transformPivot: 'active', preferencesVersion: STUDIO_PREFERENCES_VERSION })).transformPivot, 'active');
  assert.equal(loadStudioPreferences(memoryStorage({ transformPivot: 'median' })).transformPivot, 'median', 'other choices stay');
  assert.equal(loadStudioPreferences(memoryStorage()).transformPivot, 'bounds-center', 'a fresh profile');
  const storage = memoryStorage({ transformPivot: 'active' });
  saveStudioPreferences(storage, { ...loadStudioPreferences(storage), transformPivot: 'active' });
  assert.equal(JSON.parse(storage.getItem(STUDIO_PREFERENCES_KEY)).preferencesVersion, STUDIO_PREFERENCES_VERSION);
  assert.equal(loadStudioPreferences(storage).transformPivot, 'active', 'the choice made after the move sticks');
  assert.equal('preferencesVersion' in loadStudioPreferences(storage), false, 'the version is not a preference');
});

test('Selection centre is the middle of the same bounds the box is drawn from, before the margin', t => {
  const { controller } = mount(t);
  const recipe = controller.exportRecipe();
  recipe.nodes.find(node => node.id === 'left').scale = [4, 1, 1];
  recipe.nodes.find(node => node.id === 'middle').scale = [1, 5, 1];
  recipe.nodes.find(node => node.id === 'right').scale = [1, 1, 3];
  controller.loadRecipe(recipe);
  controller.selectNodes(['left', 'middle', 'right'], { active: 'left' });
  controller.setTool('translate');
  const { minimum, maximum } = controller.selectionBoundsBox();
  const middle = controller.projectWorldPoint(minimum.map((value, axis) => (value + maximum[axis]) / 2));
  assert.ok(pixels(controller.gizmoHandles().origin, middle) < 0.01);
  assert.ok(pixels(controller.gizmoHandles().origin, controller.projectWorldPoint([-6, 0, 0])) > 20, 'not the active node');
});
