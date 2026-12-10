import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { DEFAULT_KEYMAP_ACTIONS } from '../src/studio-keymap.js';
import { notifyStudioChange, notifyStudioDisposed, registerStudioKeyHandler, registeredStudioKeyHandlers } from '../src/studio-registry.js';
import { partsDrawingEdges, shadingPartsFor, shadingPartsKey } from '../src/studio-shading-parts.js';
import {
  addToLocalView, createViewState, enterLocalView, exitLocalView, framePoseForBounds, isUnpickablePart, localViewLabel, partIsOutsideLocalView,
  partsForViewState, unionOfBounds, viewPoseOf,
} from '../src/studio-local-view-state.js';
import '../src/studio-local-view.js';

const CAMERA = { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [
      { id: 'left', geometry: 'cube', material: 'paint', translation: [-3, 0.5, 0] },
      { id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
      { id: 'hat', geometry: 'cube', material: 'paint', parent: 'hero', translation: [0, 1, 0], scale: [0.4, 0.2, 0.4] },
      { id: 'right', geometry: 'cube', material: 'paint', translation: [3, 0.5, 0] },
      { id: 'ghost', geometry: 'cube', material: 'paint', translation: [6, 0.5, 0], visible: false },
    ],
    camera: CAMERA,
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function fakeRoot() {
  const bars = [];
  const makeElement = () => ({ dataset: {}, setAttribute() {}, append() {}, addEventListener() {}, remove() { this.removed = true; } });
  return { bars, ownerDocument: { createElement: () => { const element = makeElement(); bars.push(element); return element; } }, querySelector: () => ({ append() {} }) };
}

// A Studio in miniature: the controller's own changes reach the registered instance hooks, as studio.js sends them.
function makeStudio() {
  const messages = [];
  const holder = {};
  const controller = createStudioController({ scene: createAgentScene(makeRecipe()), viewportWidth: 800, viewportHeight: 600, onChange: detail => notifyStudioChange(holder.context, detail) });
  const context = { controller, root: fakeRoot(), requestFrame() {}, announce: message => messages.push(message), announceError: message => messages.push(`error: ${message}`) };
  holder.context = context;
  const handlers = registeredStudioKeyHandlers(context);
  const toggle = () => handlers['view.localView']({ preventDefault() {} }, {});
  return { controller, context, handlers, toggle, messages };
}

const nodes = makeRecipe().nodes;

test('entering a local view hides every other node, keeps the children of the selection and counts the parts', () => {
  const view = enterLocalView(nodes, ['hero'], viewPoseOf(CAMERA));
  assert.deepEqual([...view.hiddenIds].sort(), ['ghost', 'left', 'right']);
  assert.equal(view.partCount, 2);
  assert.equal(localViewLabel(view), 'Local view: 2 parts');
  assert.equal(localViewLabel({ partCount: 1 }), 'Local view: 1 part');
});

test('a local view needs a selection and says what to do', () => {
  assert.throws(() => enterLocalView(nodes, [], viewPoseOf(CAMERA)), /select one or more parts/);
  assert.throws(() => enterLocalView(nodes, ['nothing'], viewPoseOf(CAMERA)), RangeError);
});

test('leaving gives back exactly the camera it saved, and a view that is not on cannot be left', () => {
  const saved = viewPoseOf({ ...CAMERA, orthoScale: 4 });
  const view = enterLocalView(nodes, ['hero'], saved);
  saved.eye[0] = 99;
  const left = exitLocalView(view);
  assert.equal(left.view, null);
  assert.deepEqual(left.camera, { eye: [0, 2, 6], target: [0, 0.5, 0], orthoScale: 4 });
  assert.throws(() => exitLocalView(null), /no local view/);
});

test('a node added after entering is not hidden, so it joins the view', () => {
  const view = enterLocalView(nodes, ['hero'], viewPoseOf(CAMERA));
  assert.equal(partIsOutsideLocalView(view, { name: 'fresh' }), false);
  assert.equal(partIsOutsideLocalView(view, { name: 'left' }), true);
  assert.equal(partIsOutsideLocalView(view, { name: 'right/0' }), true, 'a scan part of a hidden node is hidden');
  assert.equal(partIsOutsideLocalView(view, { name: 'bark', group: 'left' }), true);
  assert.equal(partIsOutsideLocalView(view, { name: 'hat' }), false);
  assert.equal(partIsOutsideLocalView(null, { name: 'left' }), false);
});

test('taking a hidden node into the view shows it and its children and counts it', () => {
  const view = enterLocalView(nodes, ['hat'], viewPoseOf(CAMERA));
  const joined = addToLocalView(view, nodes, ['hero']);
  assert.equal(partIsOutsideLocalView(joined, { name: 'hero' }), false);
  assert.equal(partIsOutsideLocalView(joined, { name: 'left' }), true);
  assert.equal(joined.partCount, 2);
  assert.equal(addToLocalView(joined, nodes, ['hero']), joined, 'nothing to take in');
  assert.notEqual(joined.id, view.id, 'a new key, so the viewport replaces its parts');
});

test('the drawn parts hide what is outside as stand-ins that follow the real part, and give the same array with no view', () => {
  const parts = [{ name: 'left', matrix: [1] }, { name: 'hero', matrix: [2] }];
  assert.equal(partsForViewState(parts, { localView: null }), parts);
  const view = enterLocalView(nodes, ['hero'], viewPoseOf(CAMERA));
  const drawn = partsForViewState(parts, { localView: view });
  assert.equal(drawn[0].visible, false);
  assert.equal(drawn[0].matrix, parts[0].matrix);
  assert.equal(drawn[1], parts[1]);
  assert.equal(partsForViewState(parts, { localView: view })[0], drawn[0], 'made once per part');
});

test('the frame pose looks from the same direction and stands back far enough for the box', () => {
  const pose = framePoseForBounds({ min: [-1, 0, -1], max: [1, 2, 1] }, CAMERA);
  assert.deepEqual(pose.target, [0, 1, 0]);
  const distance = Math.hypot(...pose.eye.map((value, axis) => value - pose.target[axis]));
  assert.ok(distance > Math.hypot(2, 2, 2) / 2, 'outside the box radius');
  const lookedFrom = [CAMERA.eye[0] - CAMERA.target[0], CAMERA.eye[1] - CAMERA.target[1], CAMERA.eye[2] - CAMERA.target[2]];
  const cosine = pose.eye.reduce((sum, value, axis) => sum + (value - pose.target[axis]) * lookedFrom[axis], 0) / (distance * Math.hypot(...lookedFrom));
  assert.ok(cosine > 0.9999);
  assert.equal(framePoseForBounds({ min: [0, 0, 0], max: [1, 1, 1] }, { ...CAMERA, projection: 'orthographic' }).orthoScale > 0, true);
  assert.deepEqual(unionOfBounds([{ min: [0, 0, 0], max: [1, 1, 1] }, null, { min: [-2, 0, 0], max: [0, 3, 1] }]), { min: [-2, 0, 0], max: [1, 3, 1] });
  assert.equal(unionOfBounds([]), null);
});

test('every shading mode draws nothing for a part outside the local view, Wireframe edges included', () => {
  const parts = [{ name: 'left' }, { name: 'hero' }];
  const state = createViewState();
  const before = shadingPartsKey('material', false, state);
  state.localView = enterLocalView(nodes, ['hero'], viewPoseOf(CAMERA));
  assert.notEqual(shadingPartsKey('material', false, state), before);
  for (const mode of ['rendered', 'material', 'solid', 'wireframe']) {
    const drawn = shadingPartsFor(parts, mode, false, state);
    assert.equal(drawn[0].visible, false, `${mode} surface`);
    if (mode !== 'wireframe') assert.notEqual(drawn[1].visible, false, `${mode} keeps the chosen part`);
  }
  assert.deepEqual(partsDrawingEdges(parts, state).map(part => part.name), ['hero'], 'Wireframe, wire and bounds edges');
  state.localView = null;
  assert.equal(partsDrawingEdges(parts, state), parts);
});

test('local view leaves the recipe and the history alone, frames the selection and only the selection is picked', () => {
  const { controller, toggle } = makeStudio();
  controller.selectNode('hero');
  const recipeBefore = JSON.stringify(controller.exportRecipe());
  const cameraBefore = JSON.stringify(controller.viewCamera.eye);
  toggle();
  assert.equal(JSON.stringify(controller.exportRecipe().nodes), JSON.stringify(JSON.parse(recipeBefore).nodes));
  assert.equal(controller.canUndo, false, 'no history entry');
  assert.notEqual(JSON.stringify(controller.viewCamera.eye), cameraBefore, 'the view frames the selection');
  assert.equal(isUnpickablePart({ name: 'left' }, controller.viewState), true);
  assert.equal(isUnpickablePart({ name: 'hero' }, controller.viewState), false);
  toggle();
  assert.equal(JSON.stringify(controller.viewCamera.eye), cameraBefore, 'the camera is back');
  assert.equal(isUnpickablePart({ name: 'left' }, controller.viewState), false);
  assert.equal(JSON.stringify(controller.exportRecipe()), recipeBefore, 'the whole scene saves as it was');
});

test('select all in a local view takes only the parts in it, and a node hidden in the scene stays hidden after leaving', () => {
  const { controller, toggle } = makeStudio();
  controller.selectNode('hero');
  toggle();
  assert.deepEqual(controller.selectAll().sort(), ['hat', 'hero']);
  toggle();
  assert.deepEqual(controller.selectAll().sort(), ['hat', 'hero', 'left', 'right']);
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === 'ghost').visible, false);
});

test('selecting a hidden part in the Scene list takes it into the view', () => {
  const { controller, toggle } = makeStudio();
  controller.selectNode('hero');
  toggle();
  assert.equal(isUnpickablePart({ name: 'left' }, controller.viewState), true);
  controller.selectNode('left');
  assert.equal(isUnpickablePart({ name: 'left' }, controller.viewState), false);
  assert.equal(controller.viewState.localView.partCount, 3);
  assert.equal(isUnpickablePart({ name: 'right' }, controller.viewState), true);
});

test('loading another scene leaves the local view, and a same-id node in it is not hidden', () => {
  const { controller, context, toggle } = makeStudio();
  controller.selectNode('hero');
  toggle();
  assert.ok(controller.viewState.localView);
  controller.loadRecipe(makeRecipe());
  assert.equal(controller.viewState.localView, null);
  assert.equal(isUnpickablePart({ name: 'left' }, controller.viewState), false);
  assert.equal(context.root.bars[0].hidden, true, 'the bar is hidden');
});

test('disposing a Studio leaves the local view and removes its bar', () => {
  const { controller, context, toggle } = makeStudio();
  controller.selectNode('hero');
  toggle();
  const bar = context.root.bars[0];
  notifyStudioDisposed(context);
  assert.equal(controller.viewState.localView, null);
  assert.equal(bar.removed, true);
  notifyStudioChange(context, { kind: 'load' });
});

test('a key handler can be taken away and registered again, and a second registration says how', () => {
  const first = () => {};
  const unregister = registerStudioKeyHandler('test.unregister', first);
  assert.equal(typeof unregister, 'function');
  assert.throws(() => registerStudioKeyHandler('test.unregister', first), /already registered.*returned/);
  assert.equal(typeof registeredStudioKeyHandlers({})['test.unregister'], 'function');
  unregister();
  assert.equal(registeredStudioKeyHandlers({})['test.unregister'], undefined);
  const again = registerStudioKeyHandler('test.unregister', first);
  again();
  unregister();
  assert.equal(registeredStudioKeyHandlers({})['test.unregister'], undefined, 'an old unregister cannot remove a newer handler');
});

test('deleting a part while in local view, then leaving, works and keeps the deletion', () => {
  const { controller, toggle } = makeStudio();
  controller.selectNode('hero');
  toggle();
  controller.deleteSelected();
  assert.ok(!controller.exportRecipe().nodes.some(node => node.id === 'hero'));
  assert.doesNotThrow(toggle);
  assert.equal(controller.viewState.localView, null);
  assert.ok(!controller.exportRecipe().nodes.some(node => node.id === 'hero'));
});

test('undo and redo while in local view change the scene and not the view', () => {
  const { controller, toggle } = makeStudio();
  controller.selectNode('hero');
  controller.updateNodesTransform(['hero'], { translation: [0, 2, 0] });
  toggle();
  const view = controller.viewState.localView;
  controller.undo();
  assert.deepEqual(controller.exportRecipe().nodes.find(node => node.id === 'hero').translation, [0, 0.5, 0]);
  controller.redo();
  assert.deepEqual(controller.exportRecipe().nodes.find(node => node.id === 'hero').translation, [0, 2, 0]);
  assert.equal(isUnpickablePart({ name: 'left' }, controller.viewState), true);
  assert.ok(controller.viewState.localView);
  assert.equal(view.hiddenIds.has('left'), true);
});

test('hiding or showing a part while in local view keeps its new state after leaving', () => {
  const { controller, toggle } = makeStudio();
  controller.selectNode('hero');
  toggle();
  controller.updateNodesTransform(['hat'], { visible: false });
  controller.updateNodesTransform(['ghost'], { visible: true });
  toggle();
  const byId = Object.fromEntries(controller.exportRecipe().nodes.map(node => [node.id, node.visible]));
  assert.equal(byId.hat, false);
  assert.notEqual(byId.ghost, false);
});

test('the keymap names the command once, on a key no other normal action uses', () => {
  const actions = DEFAULT_KEYMAP_ACTIONS.filter(action => action.context === 'normal');
  const mine = actions.find(action => action.id === 'view.localView');
  assert.ok(mine);
  const others = actions.filter(action => action.id !== 'view.localView').flatMap(action => action.bindings);
  for (const binding of mine.bindings) {
    assert.equal(others.some(other => (other.key ?? other.code) === (binding.key ?? binding.code) && Boolean(other.ctrl) === Boolean(binding.ctrl) && Boolean(other.alt) === Boolean(binding.alt) && other.shift === binding.shift), false);
  }
});

test('two Studios on one page keep their own local view: entering one hides nothing in the other, and closing one leaves the other', () => {
  const first = makeStudio();
  const second = makeStudio();
  first.controller.selectNode('hero');
  second.controller.selectNode('left');
  first.toggle();
  second.toggle();
  assert.equal(isUnpickablePart({ name: 'left' }, first.controller.viewState), true);
  assert.equal(isUnpickablePart({ name: 'left' }, second.controller.viewState), false);
  assert.deepEqual(first.controller.selectAll().sort(), ['hat', 'hero']);
  assert.deepEqual(second.controller.selectAll(), ['left']);
  const parts = first.controller.scene.parts;
  assert.equal(partsDrawingEdges(parts, second.controller.viewState).some(part => part.name === 'hero'), false);
  assert.equal(partsDrawingEdges(parts, first.controller.viewState).some(part => part.name === 'left'), false);
  notifyStudioDisposed(first.context);
  first.controller.loadRecipe(makeRecipe());
  assert.equal(first.controller.viewState.localView, null);
  assert.ok(second.controller.viewState.localView, 'the other Studio keeps its view');
  assert.equal(isUnpickablePart({ name: 'hero' }, second.controller.viewState), true);
  second.controller.loadRecipe(makeRecipe());
  assert.equal(second.controller.viewState.localView, null);
});
