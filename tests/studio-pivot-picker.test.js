import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { loadSnapTargets } from '../src/mesh.js';
import { createStudioController } from '../src/studio.js';
import { normalizeStudioPreferences, STUDIO_PREFERENCE_DEFAULTS } from '../src/studio-preferences.js';
import { createPivotGroup, createPivotSource, sharedPivotFor, TRANSFORM_PIVOT_IDS } from '../src/studio-pivot.js';
import { FakeDocument, dispatch } from './support/studio-dom.mjs';

const QUARTER_TURN = Math.SQRT1_2;

function makeRecipe({ parentRotation = null } = {}) {
  const nodes = [
    { id: 'left', geometry: 'cube', material: 'paint', translation: [-2, 0.5, 0] },
    { id: 'right', geometry: 'cube', material: 'paint', translation: [2, 0.5, 0] },
  ];
  if (parentRotation) {
    nodes.push({ id: 'rig', translation: [0, 0, 0], rotation: parentRotation });
    nodes[0].parent = 'rig';
    nodes[0].translation = [0, 0.5, -2];
  }
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0 }],
    nodes,
    camera: { eye: [0, 6, 9], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

async function mount(testContext, mode, recipe = makeRecipe()) {
  const controller = createStudioController({ scene: createAgentScene(recipe), viewportWidth: 800, viewportHeight: 600 });
  testContext.after(() => controller.dispose());
  controller.selectNodes(['left', 'right'], { active: 'right' });
  if (mode !== null) {
    controller.pivotHook.source = createPivotSource({ controller, readMode: () => mode });
    controller.gizmoHandles();
    await loadSnapTargets();
    await Promise.resolve();
  }
  return controller;
}

function worldPosition(controller, id) {
  const matrix = controller.scene.parts.find(part => part.name === id).matrix;
  return [matrix[12], matrix[13], matrix[14]];
}

function drag(controller, tool, axis, amount) {
  controller.setTool(tool);
  const handles = controller.gizmoHandles();
  controller.beginGizmoDrag(axis, handles.origin.x + 40, handles.origin.y - 5);
  controller.setGizmoTypedAmount(amount);
  controller.endGizmoDrag();
}

const near = (actual, expected, message) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 1e-3), `${message}: got ${actual}`);

test('the selection centre and the average of origins are the shared pivot; the active part and each origin leave it alone', async () => {
  const helpers = await loadSnapTargets();
  const roots = [
    { id: 'a', origin: [0, 0, 0], bounds: { min: [-1, -1, -1], max: [1, 1, 1] } },
    { id: 'b', origin: [4, 0, 0], bounds: { min: [3, -1, -1], max: [5, 1, 1] } },
    { id: 'c', origin: [5, 0, 0], bounds: { min: [4, -1, -1], max: [6, 1, 1] } },
  ];
  near(sharedPivotFor({ mode: 'bounds-center', roots, activeId: 'c', helpers }), [2.5, 0, 0], 'middle of the box around all three');
  near(sharedPivotFor({ mode: 'median', roots, activeId: 'c', helpers }), [3, 0, 0], 'average of the origins');
  assert.equal(sharedPivotFor({ mode: 'active', roots, activeId: 'c', helpers }), null);
  assert.equal(sharedPivotFor({ mode: 'individual', roots, activeId: 'c', helpers }), null);
  assert.equal(sharedPivotFor({ mode: 'median', roots: roots.slice(0, 1), activeId: 'a', helpers }), null, 'one part keeps its own origin');
  assert.equal(sharedPivotFor({ mode: 'median', roots, activeId: 'c', helpers: null }), null, 'before the helpers have loaded');
});

test('the handles stand at the selection centre and a half turn swaps two parts', async testContext => {
  const controller = await mount(testContext, 'bounds-center');
  near(controller.gizmoHandles().pivot.slice(0, 1).concat(controller.gizmoHandles().pivot[2]), [0, 0], 'handles at the centre');
  drag(controller, 'rotate', 'y', 180);
  near(worldPosition(controller, 'left'), [2, 0.5, 0], 'left went to the right');
  near(worldPosition(controller, 'right'), [-2, 0.5, 0], 'right went to the left');
  const nodes = controller.exportRecipe().nodes;
  assert.equal(Math.abs(nodes.find(node => node.id === 'left').rotation[1]).toFixed(3), '1.000', 'each part also turned');
});

test('the handles do not wander while the parts turn', async testContext => {
  const controller = await mount(testContext, 'bounds-center');
  controller.setTool('rotate');
  const before = controller.gizmoHandles().pivot;
  const handles = controller.gizmoHandles();
  controller.beginGizmoDrag('y', handles.origin.x + 40, handles.origin.y - 5);
  controller.setGizmoTypedAmount(45);
  near(controller.gizmoHandles().pivot, before, 'pivot held during the drag');
  controller.endGizmoDrag();
});

test('a scale about the pivot moves the positions as well as the sizes', async testContext => {
  const controller = await mount(testContext, 'median');
  drag(controller, 'scale', 'uniform', 2);
  near(worldPosition(controller, 'left'), [-4, 0.5, 0], 'left moved out');
  near(worldPosition(controller, 'right'), [4, 0.5, 0], 'right moved out');
  const right = controller.exportRecipe().nodes.find(node => node.id === 'right');
  near(right.scale, [2, 2, 2], 'and grew');
});

test('own origins turn each part in place, and Active part equals the behaviour without the picker', async testContext => {
  const without = await mount(testContext, null);
  drag(without, 'rotate', 'y', 90);
  const active = await mount(testContext, 'active');
  drag(active, 'rotate', 'y', 90);
  assert.equal(JSON.stringify(active.exportRecipe()), JSON.stringify(without.exportRecipe()), 'byte for byte');
  const own = await mount(testContext, 'individual');
  drag(own, 'rotate', 'y', 90);
  near(worldPosition(own, 'left'), [-2, 0.5, 0], 'left stays');
  near(worldPosition(own, 'right'), [2, 0.5, 0], 'right stays');
  assert.notEqual(own.exportRecipe().nodes[0].rotation, undefined);
});

test('one drag is one undo step for all parts', async testContext => {
  const controller = await mount(testContext, 'bounds-center');
  const before = JSON.stringify(controller.exportRecipe());
  const undoDepth = controller.history.position;
  drag(controller, 'rotate', 'y', 180);
  assert.equal(controller.history.position, undoDepth + 1);
  assert.notEqual(JSON.stringify(controller.exportRecipe()), before);
  controller.undo();
  assert.equal(JSON.stringify(controller.exportRecipe()), before);
});

test('a part under a turned parent is carried about the pivot in world space', async testContext => {
  const controller = await mount(testContext, 'bounds-center', makeRecipe({ parentRotation: [0, QUARTER_TURN, 0, QUARTER_TURN] }));
  near(worldPosition(controller, 'left'), [-2, 0.5, 0], 'the parent puts it on the left');
  drag(controller, 'rotate', 'y', 180);
  near(worldPosition(controller, 'left'), [2, 0.5, 0], 'left went to the right');
  near(worldPosition(controller, 'right'), [-2, 0.5, 0], 'right went to the left');
});

test('the pivot is a stored preference, Active part to start, and an unknown value falls back', () => {
  assert.equal(STUDIO_PREFERENCE_DEFAULTS.transformPivot, 'active');
  assert.equal(normalizeStudioPreferences({ transformPivot: 'median' }).transformPivot, 'median');
  assert.equal(normalizeStudioPreferences({ transformPivot: 'cursor' }).transformPivot, 'active');
  assert.deepEqual([...TRANSFORM_PIVOT_IDS], ['active', 'bounds-center', 'median', 'individual']);
});

function makeIcon(documentReference, iconName) {
  const icon = documentReference.createElement('span');
  icon.dataset.iconName = iconName;
  return icon;
}

test('the Pivot button names the pivot in use, a pick changes the preference, and dispose removes the source', () => {
  const documentReference = new FakeDocument();
  const bar = documentReference.createElement('div');
  documentReference.body.append(bar);
  let stored = { transformPivot: 'active' };
  const controller = { pivotHook: { source: null }, dragging: false, tool: 'rotate' };
  const group = createPivotGroup({
    createIconButton: (doc, iconName, label, properties = {}) => {
      const button = doc.createElement('button');
      button.setAttribute('aria-label', label);
      Object.assign(button.dataset, properties.dataset);
      return button;
    },
    createIcon: iconName => makeIcon(documentReference, iconName),
    preferences: () => stored,
    setPreferences: next => { stored = { ...stored, ...next }; },
    controller,
  })({ documentReference, bar });
  const [button, panel] = group.elements;
  bar.append(button, panel);
  group.sync();
  assert.ok(controller.pivotHook.source);
  assert.match(button.getAttribute('aria-label'), /^Pivot: Active part/);
  dispatch(button, 'click');
  assert.equal(panel.hidden, false);
  const row = panel.descendants().find(element => element.tagName === 'BUTTON' && element.textContent.includes('Selection centre'));
  dispatch(row, 'click');
  assert.equal(stored.transformPivot, 'bounds-center');
  assert.equal(panel.hidden, true);
  group.sync();
  assert.match(button.getAttribute('aria-label'), /^Pivot: Selection centre/);
  assert.equal(row.getAttribute('aria-pressed'), 'true');
  group.dispose();
  assert.equal(controller.pivotHook.source, null);
});

test('a single selected part, or the Active part mode, never reads the recipe for the pivot', async testContext => {
  const scene = createAgentScene(makeRecipe());
  let reads = 0;
  const spied = Object.create(scene, { exportRecipe: { value: () => { reads += 1; return scene.exportRecipe(); } } });
  const controller = createStudioController({ scene: spied, viewportWidth: 800, viewportHeight: 600 });
  testContext.after(() => controller.dispose());
  const sourceFor = mode => createPivotSource({ controller, readMode: () => mode });
  controller.selectNodes(['left']);
  await loadSnapTargets();
  const single = sourceFor('bounds-center');
  single.worldPivot();
  await new Promise(resolve => setTimeout(resolve, 20));
  reads = 0;
  single.worldPivot();
  assert.equal(reads, 0, 'one part selected');
  controller.selectNodes(['left', 'right']);
  reads = 0;
  sourceFor('active').worldPivot();
  assert.equal(reads, 0, 'Active part mode');
  single.worldPivot();
  assert.ok(reads > 0, 'two parts do read it');
});
