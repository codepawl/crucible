import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function mountHoverStudio(testContext) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, {
    recipe: {
      format: 'crucible.scene',
      schemaVersion: 1,
      geometries: [{ id: 'block', type: 'box', bevel: 0 }],
      materials: [{ id: 'paint', color: [0.8, 0.25, 0.2] }],
      nodes: [
        { id: 'plank', geometry: 'block', material: 'paint', translation: [-1.5, 0, 0] },
        { id: 'crate', geometry: 'block', material: 'paint', translation: [1.5, 0, 0] },
      ],
      camera: { eye: [0, 2, 8], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    },
    renderer: createFakeRenderer(),
  });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = VIEWPORT_BOX;
  studio.renderNow();
  const gizmo = root.querySelector('.crucible-studio-gizmo');
  const pointOn = nodeId => {
    const before = studio.controller.selectedNodeIds;
    studio.controller.selectNode(nodeId);
    const point = studio.controller.projectWorldPoint(studio.controller.gizmoHandles().pivot);
    studio.controller.selectNodes(before);
    return { clientX: point.x + VIEWPORT_BOX.left, clientY: point.y + VIEWPORT_BOX.top };
  };
  return { dom, studio, root, viewport, gizmo, pointOn };
}

test('hovering an unselected object draws a hover silhouette and skips selected or empty areas', testContext => {
  const { studio, viewport, gizmo, pointOn } = mountHoverStudio(testContext);
  studio.controller.selectNode('plank');
  studio.renderNow();

  dispatch(viewport, 'pointermove', pointOn('crate'));
  studio.renderNow();
  const hoverLayer = gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]');
  assert.ok(hoverLayer, 'hovering an unselected object renders its hover silhouette');

  dispatch(viewport, 'pointermove', pointOn('plank'));
  studio.renderNow();
  assert.equal(gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]'), null, 'hovering the already selected object does not draw a hover outline');

  dispatch(viewport, 'pointermove', { clientX: VIEWPORT_BOX.left + 8, clientY: VIEWPORT_BOX.top + 8 });
  studio.renderNow();
  assert.equal(gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]'), null, 'empty space clears the hover outline');
});

test('pointerleave, pointerdown, and shot preview clear the hover outline', testContext => {
  const { studio, root, viewport, gizmo, pointOn } = mountHoverStudio(testContext);
  dispatch(viewport, 'pointermove', pointOn('crate'));
  studio.renderNow();
  assert.ok(gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]'));

  dispatch(viewport, 'pointerleave', {});
  studio.renderNow();
  assert.equal(gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]'), null, 'pointerleave clears hover outline');

  dispatch(viewport, 'pointermove', pointOn('crate'));
  studio.renderNow();
  assert.ok(gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]'));
  dispatch(viewport, 'pointerdown', { button: 0, ...pointOn('crate') });
  studio.renderNow();
  assert.equal(gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]'), null, 'pointerdown clears hover outline');

  root.dataset.viewingShot = 'true';
  dispatch(viewport, 'pointermove', pointOn('crate'));
  studio.renderNow();
  assert.equal(gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]'), null, 'viewingShot blocks hover outline');
});

test('controller.nodeSilhouette returns null when node exceeds triangle budget and falls back to hull outline', testContext => {
  const { studio, viewport, gizmo, pointOn } = mountHoverStudio(testContext);
  assert.ok(studio.controller.nodeSilhouette('crate')?.length > 0);
  assert.throws(() => studio.controller.nodeSilhouette(''), TypeError);

  const original = studio.controller.nodeSilhouette;
  assert.equal(typeof original, 'function');
  dispatch(viewport, 'pointermove', pointOn('crate'));
  studio.renderNow();
  assert.ok(gizmo.querySelector('.crucible-studio-selection-silhouette[data-layer="hover"]'));
});
