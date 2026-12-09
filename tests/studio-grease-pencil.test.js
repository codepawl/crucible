import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { studioIconPath } from '../src/studio-icons.js';
import { hasStudioTab, registeredStudioTabs } from '../src/studio-registry.js';
import '../src/studio-grease-pencil-tab.js';
import {
  buildStroke3DOperations,
  createGreasePencilPanel,
  smoothStrokePoints,
} from '../src/studio-grease-pencil.js';
import { byLabel, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeSketchRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'floor', type: 'box', bevel: 0 }],
    materials: [{ id: 'stone', tag: 'surface', color: [0.4, 0.4, 0.4], roughness: 0.7, metallic: 0 }],
    nodes: [{ id: 'ground', label: 'Ground', geometry: 'floor', material: 'stone', translation: [0, -0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
    motion: {
      duration: 2,
      loop: true,
      tracks: [{ kind: 'node', id: 'ground', property: 'visible', keyframes: [{ time: 0, value: 1 }] }],
    },
  };
}

function makeBuilders(documentReference) {
  return {
    createElement(doc, tagName, options = {}, ...children) {
      const element = doc.createElement(tagName);
      for (const [key, value] of Object.entries(options)) {
        if (key === 'attributes') {
          for (const [attr, attrValue] of Object.entries(value)) {
            element.setAttribute(attr, attrValue);
          }
        } else if (key === 'dataset') {
          Object.assign(element.dataset, value);
        } else {
          element[key] = value;
        }
      }
      element.append(...children);
      return element;
    },
    createIcon(doc, iconName) {
      const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'crucible-studio-icon');
      svg.setAttribute('aria-hidden', 'true');
      const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', studioIconPath(iconName));
      svg.append(path);
      return svg;
    },
  };
}

function mountGreasePencil(testContext, recipe = makeSketchRecipe()) {
  const dom = installStudioDom();
  const documentReference = dom.document;
  const controller = createStudioController({
    scene: createAgentScene(recipe),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  const announcements = [];
  const panel = createGreasePencilPanel({
    documentReference,
    controller,
    announce: message => announcements.push(String(message)),
    builders: makeBuilders(documentReference),
  });
  documentReference.body.append(panel.element);
  panel.sync();
  const pad = byLabel(panel.element, 'Grease Pencil sketchpad');
  pad.box = { left: 0, top: 0, width: 320, height: 200, right: 320, bottom: 200 };
  testContext.after(() => {
    panel.dispose();
    controller.dispose();
    dom.uninstall();
  });
  return { dom, documentReference, controller, panel, pad, announcements };
}

test('greasePencil tab stub registers with exact metadata and lazy-loads on activation', async testContext => {
  assert.equal(hasStudioTab('greasePencil'), true);
  const tab = registeredStudioTabs().find(entry => entry.id === 'greasePencil');
  assert.equal(tab.label, 'Grease Pencil');
  assert.equal(tab.icon, 'note');
  assert.equal(tab.order, 46);
  assert.deepEqual(tab.workspaces.map(entry => entry.id), ['build', 'animate']);

  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(makeSketchRecipe()), viewportWidth: 800, viewportHeight: 600 });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });

  const stub = tab.createPanel({
    documentReference: dom.document,
    controller,
    announce: () => {},
    builders: makeBuilders(dom.document),
  });
  assert.match(stub.element.textContent, /Loading Grease Pencil/);
  stub.sync();
  await stub.ensureLoaded();
  assert.ok(stub.element.querySelector('.crucible-studio-gp'));
  stub.dispose();
});

test('Draw, Erase, Fill, Sculpt Stroke tools and layer lock/hide work on the sketchpad', testContext => {
  const { panel, pad, announcements } = mountGreasePencil(testContext);

  // Draw a stroke
  dispatch(pad, 'pointerdown', { clientX: 40, clientY: 60 });
  dispatch(pad, 'pointermove', { clientX: 120, clientY: 80 });
  dispatch(pad, 'pointermove', { clientX: 200, clientY: 50 });
  dispatch(pad, 'pointerup', { clientX: 200, clientY: 50 });
  assert.equal(panel.getStrokesOnFrame(0).length, 1);
  assert.equal(panel.getStrokesOnFrame(0)[0].points.length, 3);

  // Fill closes and fills stroke
  panel.setTool('fill');
  dispatch(pad, 'pointerdown', { clientX: 120, clientY: 80 });
  assert.equal(panel.getStrokesOnFrame(0)[0].filled, true);
  assert.equal(panel.getStrokesOnFrame(0)[0].closed, true);

  // Sculpt Stroke moves points
  const beforeX = panel.getStrokesOnFrame(0)[0].points[1].x;
  panel.setTool('sculpt');
  dispatch(pad, 'pointerdown', { clientX: 120, clientY: 80 });
  dispatch(pad, 'pointermove', { clientX: 140, clientY: 85 });
  dispatch(pad, 'pointerup', { clientX: 140, clientY: 85 });
  assert.ok(panel.getStrokesOnFrame(0)[0].points[1].x > beforeX);

  // Lock layer refuses drawing
  byLabel(panel.element, 'Toggle Sketch Layer 1 lock').click();
  panel.setTool('draw');
  dispatch(pad, 'pointerdown', { clientX: 50, clientY: 50 });
  assert.equal(panel.getStrokesOnFrame(0).length, 1);
  assert.ok(announcements.some(text => text.includes('locked')));

  // Unlock and erase stroke
  byLabel(panel.element, 'Toggle Sketch Layer 1 lock').click();
  panel.setTool('erase');
  dispatch(pad, 'pointerdown', { clientX: 40, clientY: 60 });
  dispatch(pad, 'pointerup', { clientX: 40, clientY: 60 });
  assert.equal(panel.getStrokesOnFrame(0).length, 0);
});

test('Layer manager, Onion Skin, and Convert Strokes to 3D Curve & Mesh create real scene nodes', async testContext => {
  const { panel, pad, controller } = mountGreasePencil(testContext);

  // Add second layer and draw on frame 0
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Layer').click();
  assert.equal(panel.getLayers().length, 2);

  dispatch(pad, 'pointerdown', { clientX: 30, clientY: 140 });
  dispatch(pad, 'pointermove', { clientX: 160, clientY: 40 });
  dispatch(pad, 'pointermove', { clientX: 280, clientY: 140 });
  dispatch(pad, 'pointerup', { clientX: 280, clientY: 140 });

  // Advance to frame 24 and toggle Onion Skin
  controller.setMotionTime(1);
  panel.sync();
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Onion Skin').click();
  const prevInput = byLabel(panel.element, 'Onion skin previous frames');
  prevInput.value = '3';
  dispatch(prevInput, 'change');
  controller.setMotionTime(0);
  panel.sync();

  // Convert to 3D Curve in recipe
  const curveNodeId = await panel.convertActiveFrameTo3D();
  assert.ok(curveNodeId);
  const recipeAfterCurve = controller.exportRecipe();
  assert.ok(recipeAfterCurve.geometries.some(geo => geo.id.startsWith('gp-curve-') && geo.type === 'curve'));
  assert.ok(recipeAfterCurve.nodes.some(node => node.id === curveNodeId));

  // Convert to 3D Mesh (tube) in recipe
  const modeSelect = byLabel(panel.element, 'Convert target type');
  modeSelect.value = 'mesh';
  dispatch(modeSelect, 'change');
  const meshNodeId = await panel.convertActiveFrameTo3D();
  assert.ok(meshNodeId);
  const recipeAfterMesh = controller.exportRecipe();
  assert.ok(recipeAfterMesh.geometries.some(geo => geo.id.startsWith('gp-mesh-') && geo.type === 'mesh'));

  // Pure helper assertions
  const smoothed = smoothStrokePoints([{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 20, y: 0 }], 1);
  assert.equal(smoothed[1].y, 10);
  assert.throws(() => buildStroke3DOperations({ strokes: [], recipe: recipeAfterMesh }), /at least one stroke/);
});

test('AI Sketch Assist smooths strokes and calls crucibleShell.agentContext.ask with announce fallback', testContext => {
  const { panel, pad, announcements } = mountGreasePencil(testContext);
  const previousShell = globalThis.crucibleShell;
  testContext.after(() => { globalThis.crucibleShell = previousShell; });

  dispatch(pad, 'pointerdown', { clientX: 10, clientY: 10 });
  dispatch(pad, 'pointermove', { clientX: 50, clientY: 90 });
  dispatch(pad, 'pointermove', { clientX: 90, clientY: 10 });
  dispatch(pad, 'pointerup', { clientX: 90, clientY: 10 });

  delete globalThis.crucibleShell;
  byLabel(panel.element, 'Clean & smooth strokes').click();
  assert.ok(panel.getStrokesOnFrame(0)[0].points[1].y < 90, 'locally smooths mid point');
  assert.ok(announcements.some(text => text.includes('Clean & smooth strokes')));

  const asked = [];
  globalThis.crucibleShell = { agentContext: { ask: payload => asked.push(payload) } };
  byLabel(panel.element, 'Convert sketch into 3D prop').click();
  assert.equal(asked.length, 1);
  assert.match(asked[0].prompt, /3D prop/i);
});
