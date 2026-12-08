import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { quat } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { normalizeStudioPreferences, STUDIO_PREFERENCE_DEFAULTS } from '../src/studio-preferences.js';
import { createOrientationGroup } from '../src/studio-transform-bar.js';
import { FakeDocument, dispatch } from './support/studio-dom.mjs';

const QUARTER_TURN = Math.SQRT1_2;

// One box turned a quarter turn about Y, so its own X axis points along the world's -Z.
function makeRecipe({ rotation = [0, QUARTER_TURN, 0, QUARTER_TURN], parent = null } = {}) {
  const nodes = [{ id: 'crate', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0], rotation }];
  if (parent) {
    nodes.push({ id: 'rig', translation: [0, 0, 0], rotation: parent });
    nodes[0].parent = 'rig';
  }
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0 }],
    nodes,
    camera: { eye: [3, 3, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function mountController(testContext, recipe) {
  const controller = createStudioController({ scene: createAgentScene(recipe), viewportWidth: 800, viewportHeight: 600 });
  testContext.after(() => controller.dispose());
  controller.selectNode('crate');
  return controller;
}

function moveAlongX(controller, metres) {
  const handles = controller.gizmoHandles();
  const along = distance => controller.projectWorldPoint(handles.pivot.map((value, index) => value + handles.basis.x[index] * distance));
  const grab = along(handles.handleLength);
  controller.beginGizmoDrag('x', grab.x, grab.y);
  controller.setGizmoTypedAmount(metres);
  controller.endGizmoDrag();
  return controller.exportRecipe().nodes.find(node => node.id === 'crate');
}

function turnAbout(controller, axis, degrees) {
  const handles = controller.gizmoHandles();
  controller.beginGizmoDrag(axis, handles.origin.x + 40, handles.origin.y);
  controller.setGizmoTypedAmount(degrees);
  controller.endGizmoDrag();
  return controller.exportRecipe().nodes.find(node => node.id === 'crate');
}

const near = (actual, expected, message) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 1e-3), `${message}: got ${actual}`);
const sameTurn = (actual, expected, message) => assert.ok(Math.abs(Math.abs(quat.dot(actual, expected)) - 1) < 1e-4, `${message}: got ${actual}`);

test('Local, the default, moves a turned object along its own axes', testContext => {
  const controller = mountController(testContext, makeRecipe());
  controller.setTool('translate');
  assert.equal(controller.interactionSettings.transformOrientation, 'local');
  near(controller.gizmoHandles().basis.x, [0, 0, -1], 'the X handle follows the object');
  near(moveAlongX(controller, 1).translation, [0, 0.5, -1], 'a metre along its own X');
});

test('Global moves a turned object along the world axes and draws the handles on them', testContext => {
  const controller = mountController(testContext, makeRecipe());
  controller.setInteractionSettings({ transformOrientation: 'global' });
  controller.setTool('translate');
  near(controller.gizmoHandles().basis.x, [1, 0, 0], 'the X handle points along the world X');
  near(moveAlongX(controller, 1).translation, [1, 0.5, 0], 'a metre along the world X');
});

test('Global turns about the world axis, also under a turned parent; Local about the object\'s own', testContext => {
  const tilted = [QUARTER_TURN, 0, 0, QUARTER_TURN];
  const quarterAboutY = [0, QUARTER_TURN, 0, QUARTER_TURN];
  const local = mountController(testContext, makeRecipe({ rotation: tilted }));
  local.setTool('rotate');
  sameTurn(turnAbout(local, 'y', 90).rotation, quat.multiply(quat.create(), tilted, quarterAboutY), 'Local: the tilt, then a turn about its own Y');

  const global = mountController(testContext, makeRecipe({ rotation: tilted }));
  global.setInteractionSettings({ transformOrientation: 'global' });
  global.setTool('rotate');
  sameTurn(turnAbout(global, 'y', 90).rotation, quat.multiply(quat.create(), quarterAboutY, tilted), 'Global: a turn about the world Y, then the tilt');

  const parented = mountController(testContext, makeRecipe({ rotation: [0, 0, 0, 1], parent: tilted }));
  parented.setInteractionSettings({ transformOrientation: 'global' });
  parented.setTool('rotate');
  const childTurn = turnAbout(parented, 'y', 90).rotation;
  const worldTurn = quat.multiply(quat.create(), tilted, childTurn);
  sameTurn(worldTurn, quat.multiply(quat.create(), quarterAboutY, tilted), 'the child ends up turned about the world Y');
});

test('Scale keeps to the object\'s own axes under Global, and a wrong orientation is refused', testContext => {
  const controller = mountController(testContext, makeRecipe());
  controller.setInteractionSettings({ transformOrientation: 'global' });
  controller.setTool('scale');
  near(controller.gizmoHandles().basis.x, [0, 0, -1], 'a size is stored along the object\'s own axes');
  assert.throws(() => controller.setInteractionSettings({ transformOrientation: 'gimbal' }), /transformOrientation must be one of global, local/);
});

test('the orientation is a stored preference, Local to start, and an unknown value falls back', () => {
  assert.equal(STUDIO_PREFERENCE_DEFAULTS.transformOrientation, 'local');
  assert.equal(normalizeStudioPreferences({ transformOrientation: 'global' }).transformOrientation, 'global');
  assert.equal(normalizeStudioPreferences({ transformOrientation: 'gimbal' }).transformOrientation, 'local');
});

function iconButton(documentReference, iconName, label, properties = {}) {
  const button = documentReference.createElement('button');
  button.setAttribute('aria-label', label);
  Object.assign(button.dataset, properties.dataset);
  button.append(makeIcon(documentReference, iconName));
  return button;
}

function makeIcon(documentReference, iconName) {
  const icon = documentReference.createElement('span');
  icon.className = 'crucible-studio-icon';
  icon.dataset.iconName = iconName;
  return icon;
}

test('the orientation button names the axes in use and a pick in its list changes the preference', () => {
  const documentReference = new FakeDocument();
  const bar = documentReference.createElement('div');
  documentReference.body.append(bar);
  let stored = { transformOrientation: 'local' };
  const group = createOrientationGroup({
    createIconButton: iconButton,
    createIcon: iconName => makeIcon(documentReference, iconName),
    preferences: () => stored,
    setPreferences: next => { stored = { ...stored, ...next }; },
  })({ documentReference, bar });
  const [button, panel] = group.elements;
  bar.append(button, panel);
  group.sync();
  assert.equal(button.getAttribute('aria-label'), "Orientation: Local, the object's own axes");
  assert.equal(button.dataset.icon, 'box');
  dispatch(button, 'click');
  assert.equal(panel.hidden, false);
  const globalRow = panel.descendants().find(element => element.tagName === 'BUTTON' && element.textContent.includes('Global'));
  dispatch(globalRow, 'click');
  assert.equal(stored.transformOrientation, 'global');
  assert.equal(panel.hidden, true);
  group.sync();
  assert.equal(button.getAttribute('aria-label'), 'Orientation: Global, the world axes');
  assert.equal(button.dataset.icon, 'globe');
  assert.equal(globalRow.getAttribute('aria-pressed'), 'true');
  group.dispose?.();
});
