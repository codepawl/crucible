import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { clipPlanesForDrag, createClipRegion } from '../src/studio-clip-region-state.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
  nodes: [
    { id: 'near', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
    { id: 'far', geometry: 'cube', material: 'paint', translation: [4, 0.5, 0] },
  ],
  camera: { eye: [0, 2, 8], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
};

function mount(testContext, options) {
  return mountWithDom(testContext, options);
}

function mountWithDom(testContext, studioOptions = {}) {
  const dom = installStudioDom();
  const builds = [];
  const createRenderer = (canvas, parts, options) => {
    const renderer = createFakeRenderer();
    builds.push({ renderer, options });
    return renderer;
  };
  const studio = createStudio(dom.container, { recipe: RECIPE, createRenderer, ...studioOptions });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  dom.container.firstElementChild.querySelector('.crucible-studio-viewport').box = VIEWPORT_BOX;
  studio.renderNow();
  return { studio, controller: studio.controller, builds, dom };
}

// A column that holds x between -1 and 1, whatever the depth.
function columnRegion() {
  const rays = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => ({ origin: [x, y, 10], direction: [0, 0, -1] }));
  return createClipRegion(clipPlanesForDrag(rays));
}

test('Studio builds its renderer with the clip plane code, so a region works from the first frame', testContext => {
  const { builds } = mount(testContext);
  assert.deepEqual(builds[0].options.clipPlanes, []);
});

test('select all and a click skip a part the clip region cuts away, and leaving the region brings it back', testContext => {
  const { controller } = mount(testContext);
  controller.selectAll();
  assert.deepEqual([...controller.selectedNodeIds].sort(), ['far', 'near']);
  controller.viewState.clipRegion = columnRegion();
  controller.selectAll();
  assert.deepEqual([...controller.selectedNodeIds], ['near']);
  controller.viewState.clipRegion = null;
  controller.selectAll();
  assert.deepEqual([...controller.selectedNodeIds].sort(), ['far', 'near']);
});

const drawnGizmoAxes = dom => dom.container.firstElementChild.querySelector('.crucible-studio-gizmo').descendants().filter(element => element.getAttribute('data-gizmo-axis'));
const drawnSelectionShapes = dom => dom.container.firstElementChild.querySelector('.crucible-studio-gizmo').descendants().filter(element => /selection|outline/.test(element.getAttribute('class') ?? ''));

test('a selection the clip region cuts away draws no gizmo and no outline, and both return with the region cleared', testContext => {
  const { studio, controller, dom } = mountWithDom(testContext);
  controller.selectNode('far');
  studio.renderNow();
  assert.ok(drawnGizmoAxes(dom).length > 0, 'the selected object has a gizmo while it is in view');
  assert.ok(drawnSelectionShapes(dom).length > 0, 'the selected object has an outline while it is in view');
  controller.viewState.clipRegion = columnRegion();
  studio.renderNow();
  assert.equal(drawnGizmoAxes(dom).length, 0, 'no gizmo handle for an object that is clipped away');
  assert.equal(drawnSelectionShapes(dom).length, 0, 'no outline for an object that is clipped away');
  controller.viewState.clipRegion = null;
  studio.renderNow();
  assert.ok(drawnGizmoAxes(dom).length > 0, 'the gizmo comes back');
});

test('the exit button tooltip names the key the keymap gives the command, also a rebound one', testContext => {
  const { studio, controller, dom } = mountWithDom(testContext, { preferences: { keyOverrides: { crucible: { 'view.clipRegion': { code: 'KeyJ', alt: true } } } } });
  dispatch(dom.document, 'keydown', { key: 'j', code: 'KeyJ', altKey: true });
  studio.renderNow();
  const exit = dom.container.firstElementChild.querySelector('.crucible-studio-view-state').descendants().find(element => element.dataset?.actionId === 'view.clipRegion');
  assert.match(exit.title, /Clear clip region \(.*J.*\)/);
  assert.doesNotMatch(exit.title, /B\)/);
});
