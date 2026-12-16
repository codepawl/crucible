import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG_SIGNATURE } from '../src/export-png.js';
import { polygonMeshOf } from '../src/agent-mesh.js';
import { vertexGroupNames, vertexGroupWeights } from '../src/mesh-data.js';
import { createStudio } from '../src/studio.js';
import { hasStudioTab, registeredStudioStyles, registeredStudioTabs } from '../src/studio-registry.js';
import {
  blendVertexRgb,
  computeWeightHistogram,
  createPaintModePanel,
  createTextureBuffer,
  PAINT_MODE_CSS,
  PAINT_MODES,
  paintTextureDab,
} from '../src/studio-paint-mode.js';
import { byDataset, byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeBoxRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'hero', label: 'Hero Cube', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

function mountStudio(testContext, recipe = makeBoxRecipe()) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  return { dom, studio, controller: studio.controller, root: dom.container.firstElementChild };
}

test('paint tab registers with order 40, edit icon, build/look workspaces, and clean CSS', () => {
  assert.equal(hasStudioTab('paint'), true);
  const tab = registeredStudioTabs().find(entry => entry.id === 'paint');
  assert.equal(tab.order, 40);
  assert.equal(tab.icon, 'edit');
  assert.equal(tab.placement, 'properties');
  assert.deepEqual(tab.workspaces.map(item => item.id), ['build', 'look']);
  assert.ok(registeredStudioStyles().includes('.crucible-studio-paint'));
  assert.equal(PAINT_MODE_CSS.includes('#'), false, 'zero literal hex colors in CSS');
  assert.equal(PAINT_MODES.length, 3);
});

test('pure helpers compute weight histogram, vertex color blends, and texture dabs', () => {
  const empty = computeWeightHistogram(null);
  assert.equal(empty.totalCount, 0);
  const hist = computeWeightHistogram(Float32Array.from([0, 0.25, 0.5, 1]), 4);
  assert.equal(hist.min, 0);
  assert.equal(hist.max, 1);
  assert.equal(hist.weightedCount, 3);
  assert.equal(hist.buckets.reduce((sum, count) => sum + count, 0), 4);

  const mixed = blendVertexRgb([0, 0, 0], '#ffffff', 'mix', 0.5, 1);
  assert.deepEqual(mixed, [0.5, 0.5, 0.5]);
  const added = blendVertexRgb([0.6, 0.2, 0.1], '#ffffff', 'add', 1, 1);
  assert.deepEqual(added, [1, 1, 1]);
  const multiplied = blendVertexRgb([0.5, 0.5, 0.5], '#000000', 'multiply', 1, 1);
  assert.deepEqual(multiplied, [0, 0, 0]);

  const buffer = createTextureBuffer(16, 'metallic');
  assert.equal(buffer[0], 0);
  paintTextureDab(buffer, 16, 0.5, 0.5, { radius: 0.4, strength: 1, falloff: 'step', color: '#ffffff', erase: false, channel: 'metallic' });
  const centerOffset = (8 * 16 + 8) * 4;
  assert.equal(buffer[centerOffset], 255);
  paintTextureDab(buffer, 16, 0.5, 0.5, { radius: 0.4, strength: 1, falloff: 'step', color: '#ffffff', erase: true, channel: 'metallic' });
  assert.equal(buffer[centerOffset], 0);
});

test('Paint tab lazy-loads in Studio and supports Weight, Vertex, and Texture Paint plus AI assist', async testContext => {
  const ui = mountStudio(testContext);
  ui.controller.selectNode('hero');
  byDataset(ui.root, 'tab', 'paint').click();
  await ui.dom.settle();

  const panelRoot = ui.root.querySelector('#crucible-studio-panel-paint');
  const paintView = panelRoot.querySelector('.crucible-studio-paint');
  assert.ok(paintView, 'lazy-loaded Paint panel mounts on tab activation');

  // 1. Weight Paint mode
  const newGroupInput = byLabel(panelRoot, 'New vertex group name');
  newGroupInput.value = 'arm_L';
  byDataset(panelRoot, 'paintAction', 'add-group').click();
  assert.equal(ui.controller.canUndo, true);

  byDataset(panelRoot, 'weightBrush', 'paint').click();
  byDataset(panelRoot, 'paintAction', 'apply-weight').click();
  byDataset(panelRoot, 'paintAction', 'normalize-weight').click();

  const heroPart = () => ui.controller.scene.parts.find(part => part.name === 'hero');
  let mesh = polygonMeshOf(heroPart().geometry);
  assert.ok(vertexGroupNames(mesh).includes('arm_L'));
  assert.ok(vertexGroupWeights(mesh, 'arm_L').some(weight => weight > 0));

  // Canvas pointerdown in Weight Paint
  dispatch(panelRoot.querySelector('.crucible-studio-paint-heatmap'), 'pointerdown', { clientX: 50, clientY: 50 });

  // 2. Vertex Paint mode
  byDataset(panelRoot, 'paintMode', 'vertex').click();
  byDataset(panelRoot, 'paintAction', 'fill-vertex-color').click();
  mesh = polygonMeshOf(heroPart().geometry);
  assert.ok(mesh.attributes.corner.color?.data?.length > 0, 'vertex color attribute written');

  byDataset(panelRoot, 'paintAction', 'bake-curvature').click();
  mesh = polygonMeshOf(heroPart().geometry);
  assert.ok(vertexGroupNames(mesh).includes('curvature'));

  byDataset(panelRoot, 'paintAction', 'bake-ao').click();
  mesh = polygonMeshOf(heroPart().geometry);
  assert.ok(vertexGroupNames(mesh).includes('occlusion'));

  // 3. Texture Paint mode
  byDataset(panelRoot, 'paintMode', 'texture').click();
  const channelSelect = byLabel(panelRoot, 'Texture channel');
  channelSelect.value = 'roughness';
  dispatch(channelSelect, 'change');

  const texCanvas = panelRoot.querySelector('.crucible-studio-paint-tex-canvas');
  dispatch(texCanvas, 'pointerdown', { clientX: 30, clientY: 30 });
  dispatch(texCanvas, 'pointermove', { clientX: 60, clientY: 60 });
  dispatch(texCanvas, 'pointerup', { clientX: 60, clientY: 60 });

  byDataset(panelRoot, 'paintAction', 'bake-paint-map').click();
  byDataset(panelRoot, 'textureTool', 'fill').click();
  byDataset(panelRoot, 'paintAction', 'export-png').click();

  // AI Paint Assist with crucibleShell.agentContext.ask
  const asked = [];
  const previousShell = globalThis.crucibleShell;
  globalThis.crucibleShell = { agentContext: { ask: payload => asked.push(payload) } };
  testContext.after(() => {
    globalThis.crucibleShell = previousShell;
  });

  for (const aiKey of ['auto-weights', 'fix-joint-pinch', 'smart-dirt-cavity', 'edge-wear-weathering']) {
    byDataset(panelRoot, 'paintAi', aiKey).click();
  }
  assert.equal(asked.length, 4);
  assert.ok(asked[0].prompt.includes('[Paint Context]'));

  // Standalone panel exportTexturePng returns valid PNG bytes + announce fallback
  globalThis.crucibleShell = undefined;
  const notices = [];
  const standalone = createPaintModePanel({
    documentReference: ui.dom.document,
    controller: ui.controller,
    announce: message => notices.push(message),
    builders: {
      createElement: (doc, tag, props = {}, ...children) => {
        const element = doc.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
          if (key === 'attributes') {
            for (const [attr, attrVal] of Object.entries(value)) element.setAttribute(attr, String(attrVal));
          } else if (key === 'dataset') Object.assign(element.dataset, value);
          else element[key] = value;
        }
        element.append(...children);
        return element;
      },
      createIcon: doc => doc.createElement('svg'),
    },
  });
  standalone.sync();
  const pngBytes = standalone.exportTexturePng();
  assert.deepEqual(Array.from(pngBytes.subarray(0, 8)), PNG_SIGNATURE);
  assert.ok(notices.at(-1).includes('Exported crucible-paint-color.png'));
  byDataset(standalone.element, 'paintAi', 'auto-weights').click();
  assert.ok(notices.at(-1).includes('AI Paint Assist'));
});
