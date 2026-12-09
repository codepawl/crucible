import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { computeAskBoxPoint, computeBubblePlacement, createQuickAiBubble } from '../src/studio-ai-bubble.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
  nodes: [
    { id: 'hero', label: 'Hero crate', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
    { id: 'prop', geometry: 'cube', material: 'paint', translation: [2, 0.5, 0] },
  ],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: {
    setup: 'studio',
    lightDirection: [-2, 5, 3],
    pointLights: [{ position: [1, 2, 1], color: [1, 1, 1], intensity: 2, radius: 0.1, range: 10, castShadow: false }],
  },
};

function mountWithHost(testContext, host) {
  const dom = installStudioDom();
  if (host) globalThis.crucibleShell = { agentContext: host };
  const studio = createStudio(dom.container, { recipe: RECIPE, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
    delete globalThis.crucibleShell;
  });
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  studio.controller.setViewportSize(1280, 720);
  studio.renderNow();
  return {
    dom,
    studio,
    root,
    controller: studio.controller,
    bubble: () => root.querySelector('.crucible-studio-ai-bubble'),
    askBox: () => root.querySelector('.crucible-studio-ask'),
  };
}

test('computeBubblePlacement respects corner mode, clamps selection placement, avoids gizmo overlap, and falls back when offscreen', () => {
  assert.deepEqual(
    computeBubblePlacement({ positionMode: 'corner', controller: {}, viewportWidth: 1280, viewportHeight: 720 }),
    { mode: 'corner', left: null, top: null },
  );
  assert.deepEqual(
    computeBubblePlacement({ positionMode: 'selection', controller: {}, viewportWidth: 1280, viewportHeight: 720 }),
    { mode: 'corner', left: null, top: null },
  );

  const mockController = {
    selectedNodeId: 'hero',
    nodeBounds: () => ({ min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], size: [1, 1, 1] }),
    projectWorldPoint: () => ({ visible: true, x: 500, y: 360 }),
    gizmoHandles: () => ({ pivot: [0, 0.5, 0], origin: { visible: true, x: 500, y: 360 } }),
  };
  const nearGizmo = computeBubblePlacement({
    positionMode: 'selection',
    controller: mockController,
    viewportWidth: 1280,
    viewportHeight: 720,
    bubbleWidth: 300,
    bubbleHeight: 36,
    gizmoPixels: 74,
  });
  assert.equal(nearGizmo.mode, 'selection');
  assert.ok(nearGizmo.top <= 360 - 74 - 36 - 20 + 1, 'placed above gizmo handles so it never blocks gizmos');

  // Near top edge -> flips below gizmo
  const topEdge = computeBubblePlacement({
    positionMode: 'selection',
    controller: {
      ...mockController,
      projectWorldPoint: () => ({ visible: true, x: 10, y: 80 }),
      gizmoHandles: () => ({ pivot: [0, 0.5, 0], origin: { visible: true, x: 10, y: 80 } }),
    },
    viewportWidth: 1280,
    viewportHeight: 720,
  });
  assert.equal(topEdge.mode, 'selection');
  assert.equal(topEdge.left, 68, 'clamped inside tool rail clear margin');
  assert.ok(topEdge.top > 80, 'flipped below gizmo when above hits top margin');

  // Offscreen or missing bounds falls back cleanly
  assert.deepEqual(
    computeBubblePlacement({
      positionMode: 'selection',
      controller: {
        selectedNodeId: 'hero',
        nodeBounds: () => { throw new Error('missing'); },
        gizmoHandles: () => ({ pivot: [0, 0, 0], origin: { visible: false } }),
        projectWorldPoint: () => ({ visible: false, x: 0, y: 0 }),
      },
      viewportWidth: 1280,
      viewportHeight: 720,
    }),
    { mode: 'corner', left: null, top: null },
  );

  // Selected scene light uses position; camera/sun without position falls back to corner
  assert.equal(
    computeBubblePlacement({
      positionMode: 'selection',
      controller: {
        selectedObjectKey: 'point:0',
        listSceneObjects: () => [{ key: 'point:0', position: [1, 2, 1] }],
        projectWorldPoint: () => ({ visible: true, x: 400, y: 300 }),
        gizmoHandles: () => null,
      },
      viewportWidth: 1280,
      viewportHeight: 720,
    }).mode,
    'selection',
  );
  assert.deepEqual(
    computeBubblePlacement({
      positionMode: 'selection',
      controller: {
        selectedObjectKey: 'sun',
        listSceneObjects: () => [{ key: 'sun', position: null }],
        projectWorldPoint: () => ({ visible: true, x: 400, y: 300 }),
        gizmoHandles: () => null,
      },
      viewportWidth: 1280,
      viewportHeight: 720,
    }),
    { mode: 'corner', left: null, top: null },
  );
});

test('without agentContext.ask no Quick AI Bubble is mounted', testContext => {
  const withoutHost = mountWithHost(testContext, null);
  assert.equal(withoutHost.bubble(), null);

  const selectionOnly = mountWithHost(testContext, { selectionChanged() {} });
  assert.equal(selectionOnly.bubble(), null);

  const noop = createQuickAiBubble({ agentContext: { canAsk: false } });
  assert.equal(noop.element, null);
  noop.sync();
  noop.dispose();
});

test('Quick AI Bubble stays hidden on default selection, and when opted in triggers Edit with AI / Material / Refine', testContext => {
  const asked = [];
  const ui = mountWithHost(testContext, {
    selectionChanged() {},
    ask: request => asked.push(request),
  });

  // Default preference keeps plain selection silent (no auto popup)
  ui.controller.selectNode('hero');
  const bubble = ui.bubble();
  assert.equal(bubble.hidden, true);

  // Explicit opt-in enables the floating quick bubble
  ui.studio.setPreference('aiBubbleOnSelect', true);
  assert.equal(bubble.hidden, false);

  // No selection -> hidden
  ui.controller.selectNode(null);
  assert.equal(bubble.hidden, true);

  // Node selected -> visible with label and sparkle icon
  ui.controller.selectNode('hero');
  assert.equal(bubble.hidden, false);
  assert.ok(bubble.querySelector('svg'));
  assert.equal(bubble.querySelector('.crucible-studio-ai-bubble-label').textContent, 'Hero crate');
  assert.equal(bubble.dataset.placement, 'selection');
  assert.ok(bubble.style.left && bubble.style.top);

  // Material & Refine preset prompts
  byDataset(bubble, 'aiAction', 'material').click();
  assert.equal(asked.length, 1);
  assert.match(asked[0].prompt, /material/i);
  assert.deepEqual(asked[0].items, [{ kind: 'node', id: 'hero', label: 'Hero crate' }]);

  byDataset(bubble, 'aiAction', 'refine').click();
  assert.equal(asked.length, 2);
  assert.match(asked[1].prompt, /refine/i);

  // Edit with AI opens askBox above the bubble when room permits and submits
  bubble.box = { left: 200, top: 200, width: 320, height: 36, right: 520, bottom: 236 };
  byDataset(bubble, 'aiAction', 'ask').click();
  const box = ui.askBox();
  assert.equal(box.hidden, false);
  assert.ok(parseFloat(box.style.top) < 200, 'askBox opens above the bubble so it clears the selection gizmo');
  assert.equal(box.querySelector('.crucible-studio-ask-target').textContent, 'Hero crate');
  const input = box.querySelector('input');
  input.value = 'bevel the edges';
  dispatch(input, 'input');
  dispatch(box, 'submit');
  assert.equal(asked.length, 3);
  assert.equal(asked[2].prompt, 'bevel the edges');

  // Switch placement preference to corner
  ui.studio.setPreference('aiBubblePosition', 'corner');
  assert.equal(bubble.dataset.placement, 'corner');
  assert.equal(bubble.style.left, '');

  // Camera & light selection also show bubble
  ui.controller.selectSceneObject('point:0');
  assert.equal(bubble.hidden, false);
  assert.equal(bubble.querySelector('.crucible-studio-ai-bubble-label').textContent, 'Point light');

  ui.controller.selectSceneObject('camera');
  assert.equal(bubble.hidden, false);
  assert.equal(bubble.querySelector('.crucible-studio-ai-bubble-label').textContent, 'Camera');

  // Multi-selection label
  ui.controller.selectAll();
  assert.equal(bubble.querySelector('.crucible-studio-ai-bubble-label').textContent, 'Hero crate and 1 more');

  // Hides while dragging gizmo, restores on endGizmoDrag
  ui.controller.selectNode('hero');
  const handle = ui.controller.gizmoHandles().axes.x;
  ui.controller.beginGizmoDrag('x', handle.x, handle.y);
  ui.controller.updateGizmoDrag(handle.x + 20, handle.y);
  assert.equal(bubble.hidden, true);
  ui.controller.endGizmoDrag();
  assert.equal(bubble.hidden, false);

  // Preference aiBubbleOnSelect = false hides the bubble
  ui.studio.setPreference('aiBubbleOnSelect', false);
  assert.equal(bubble.hidden, true);
});

test('computeAskBoxPoint places askBox above the bubble when room permits, or beside near top edge', () => {
  assert.deepEqual(
    computeAskBoxPoint({ bubbleLeft: 240, bubbleTop: 220, bubbleRight: 560, bubbleBottom: 256, askWidth: 300, askHeight: 84, viewportWidth: 1280, viewportHeight: 720 }),
    [240, 128],
  );
  assert.deepEqual(
    computeAskBoxPoint({ bubbleLeft: 240, bubbleTop: 76, bubbleRight: 560, bubbleBottom: 112, askWidth: 300, askHeight: 84, viewportWidth: 1280, viewportHeight: 720 }),
    [568, 76],
  );
  assert.deepEqual(
    computeAskBoxPoint({ bubbleLeft: 900, bubbleTop: 76, bubbleRight: 1220, bubbleBottom: 112, askWidth: 300, askHeight: 84, viewportWidth: 1280, viewportHeight: 720 }),
    [592, 76],
  );
  assert.deepEqual(
    computeAskBoxPoint({ bubbleLeft: 100, bubbleTop: 76, bubbleRight: 420, bubbleBottom: 112, askWidth: 300, askHeight: 84, viewportWidth: 500, viewportHeight: 720 }),
    [100, 120],
  );
});
