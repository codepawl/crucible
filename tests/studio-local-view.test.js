import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { DEFAULT_KEYMAP_ACTIONS } from '../src/studio-keymap.js';
import { shadingPartsFor, shadingPartsKey } from '../src/studio-shading-parts.js';
import {
  clipKeepsPoint, clipPlanesForBounds, createClipBox, enterLocalView, exitLocalView, framePoseForBounds, isUnpickablePart,
  localViewLabel, partIsOutsideLocalView, partsForViewState, setViewStateOfPage, unionOfBounds, viewStateKey, viewPoseOf,
} from '../src/studio-local-view-state.js';
import { toggleLocalView } from '../src/studio-local-view.js';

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

function makeContext() {
  const notices = [];
  const controller = createStudioController({ scene: createAgentScene(makeRecipe()), viewportWidth: 800, viewportHeight: 600, onChange: detail => notices.push(detail) });
  const messages = [];
  const root = { ownerDocument: null, querySelector: () => null };
  const context = { controller, root, announce: message => messages.push(message), announceError: message => messages.push(`error: ${message}`) };
  return { controller, context, messages, notices };
}

afterEach(() => setViewStateOfPage({ localView: null, clipBox: null }));

const nodes = makeRecipe().nodes;
const fakeRoot = () => ({
  ownerDocument: { createElement: () => ({ dataset: {}, setAttribute() {}, append() {}, addEventListener() {} }) },
  querySelector: () => null,
});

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

test('the drawn parts hide what is outside as stand-ins that follow the real part, and give the same array with no view', () => {
  const parts = [{ name: 'left', matrix: [1] }, { name: 'hero', matrix: [2] }];
  assert.equal(partsForViewState(parts, { localView: null, clipBox: null }), parts);
  const view = enterLocalView(nodes, ['hero'], viewPoseOf(CAMERA));
  const drawn = partsForViewState(parts, { localView: view, clipBox: null });
  assert.equal(drawn[0].visible, false);
  assert.equal(drawn[0].matrix, parts[0].matrix);
  assert.equal(drawn[1], parts[1]);
  assert.equal(partsForViewState(parts, { localView: view, clipBox: null })[0], drawn[0], 'made once per part');
});

test('the clip box cuts on the x and z sides of the bounds with a margin, and keeps what is inside', () => {
  const planes = clipPlanesForBounds({ min: [-1, 0, -1], max: [1, 2, 1] }, { marginShare: 0, minimumMargin: 0.5 });
  assert.equal(planes.length, 4);
  assert.equal(clipKeepsPoint(planes, [0, 1, 0]), true);
  assert.equal(clipKeepsPoint(planes, [1.4, 1, 0]), true, 'inside the margin');
  assert.equal(clipKeepsPoint(planes, [1.6, 1, 0]), false);
  assert.equal(clipKeepsPoint(planes, [0, 1, -1.6]), false);
  assert.equal(clipKeepsPoint(planes, [0, 50, 0]), true, 'the box stays open above');
  assert.throws(() => clipPlanesForBounds({ min: [0, 0], max: [1, 1] }), /needs bounds/);
  assert.throws(() => clipPlanesForBounds({ min: [0, 0, NaN], max: [1, 1, 1] }), TypeError);
});

test('a clipped part is a stand-in that carries the planes, and the key changes with each view state', () => {
  const part = { name: 'hero' };
  const clipBox = createClipBox({ min: [-1, 0, -1], max: [1, 1, 1] });
  const drawn = partsForViewState([part], { localView: null, clipBox });
  assert.equal(drawn[0].clipPlanes, clipBox.planes);
  assert.equal(drawn[0].name, 'hero');
  assert.equal(part.clipPlanes, undefined, 'the scene part is untouched');
  const view = enterLocalView(nodes, ['hero'], viewPoseOf(CAMERA));
  assert.notEqual(viewStateKey({ localView: view, clipBox }), viewStateKey({ localView: null, clipBox }));
  assert.equal(viewStateKey({ localView: null, clipBox: null }), '0|0');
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

test('Studio keeps the viewport parts key and the parts it draws in step with the view state', () => {
  const parts = [{ name: 'left' }, { name: 'hero' }];
  const before = shadingPartsKey('material', false);
  setViewStateOfPage({ localView: enterLocalView(nodes, ['hero'], viewPoseOf(CAMERA)) });
  assert.notEqual(shadingPartsKey('material', false), before);
  const drawn = shadingPartsFor(parts, 'material', false);
  assert.equal(drawn[0].visible, false);
  assert.equal(drawn[1], parts[1]);
});

test('local view leaves the recipe, the history and the revision alone, and only the selection is picked', () => {
  const { controller, context, notices } = makeContext();
  controller.selectNode('hero');
  notices.length = 0;
  const recipeBefore = JSON.stringify(controller.exportRecipe());
  const cameraBefore = JSON.stringify(controller.viewCamera.eye);
  context.root = fakeRoot();
  toggleLocalView(context);
  assert.equal(JSON.stringify(controller.exportRecipe().nodes), JSON.stringify(JSON.parse(recipeBefore).nodes));
  assert.equal(controller.canUndo, false, 'no history entry');
  assert.equal(notices.some(notice => notice.edited), false, 'nothing marks the scene as edited');
  assert.notEqual(JSON.stringify(controller.viewCamera.eye), cameraBefore, 'the view frames the selection');
  assert.equal(isUnpickablePart({ name: 'left' }), true);
  assert.equal(isUnpickablePart({ name: 'hero' }), false);
  toggleLocalView(context);
  assert.equal(JSON.stringify(controller.viewCamera.eye), cameraBefore, 'the camera is back');
  assert.equal(isUnpickablePart({ name: 'left' }), false);
  assert.equal(JSON.stringify(controller.exportRecipe()), recipeBefore, 'the whole scene saves as it was');
});

test('select all in a local view takes only the parts in it, and a node hidden in the scene stays hidden after leaving', () => {
  const { controller, context } = makeContext();
  controller.selectNode('hero');
  context.root = fakeRoot();
  toggleLocalView(context);
  assert.deepEqual(controller.selectAll().sort(), ['hat', 'hero']);
  toggleLocalView(context);
  assert.deepEqual(controller.selectAll().sort(), ['hat', 'hero', 'left', 'right']);
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === 'ghost').visible, false);
});

test('the keymap names the two commands once, on keys no other normal action uses', () => {
  const actions = DEFAULT_KEYMAP_ACTIONS.filter(action => action.context === 'normal');
  for (const id of ['view.localView']) {
    const mine = actions.find(action => action.id === id);
    assert.ok(mine, id);
    const others = actions.filter(action => action.id !== id).flatMap(action => action.bindings);
    for (const binding of mine.bindings) {
      assert.equal(others.some(other => (other.key ?? other.code) === (binding.key ?? binding.code) && Boolean(other.ctrl) === Boolean(binding.ctrl) && Boolean(other.alt) === Boolean(binding.alt) && other.shift === binding.shift), false, `${id} collides`);
    }
  }
});
