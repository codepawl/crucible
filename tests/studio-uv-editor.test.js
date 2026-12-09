import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { projectUv } from '../src/mesh-uv-project.js';
import { createStudio } from '../src/studio.js';
import { hasStudioTab, registeredStudioStyles, registeredStudioTabs } from '../src/studio-registry.js';
import {
  analyzeUvLayout,
  buildUvActionEdits,
  canvasToUv,
  createUvEditorPanel,
  pickUvIslandAtPoint,
  UV_AI_PRESETS,
  UV_EDITOR_CSS,
  UV_ISLAND_ACTIONS,
  UV_UNWRAP_ACTIONS,
  uvToCanvas,
} from '../src/studio-uv-editor.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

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

function makeQuadMesh({ withUvs = true, overlapping = false } = {}) {
  const positions = Float32Array.from([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    2, 0, 0, 3, 0, 0, 3, 1, 0, 2, 1, 0,
  ]);
  const faceOffsets = Uint32Array.from([0, 4, 8]);
  const cornerVertices = Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7]);
  const attributes = { point: {}, edge: {}, face: {}, corner: {} };
  if (withUvs) {
    attributes.corner.uv = {
      size: 2,
      data: overlapping
        ? Float32Array.from([0.1, 0.1, 0.6, 0.1, 0.6, 0.6, 0.1, 0.6, 0.2, 0.2, 0.7, 0.2, 0.7, 0.7, 0.2, 0.7])
        : Float32Array.from([0.05, 0.05, 0.45, 0.05, 0.45, 0.45, 0.05, 0.45, 0.55, 0.05, 0.95, 0.05, 0.95, 0.45, 0.55, 0.45]),
    };
  }
  return createMeshData({ positions, faceOffsets, cornerVertices, attributes });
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

test('uv tab registers with order 38, modifierUvUnwrap icon, build/look workspaces, and lazy CSS', () => {
  assert.equal(hasStudioTab('uv'), true);
  const tab = registeredStudioTabs().find(entry => entry.id === 'uv');
  assert.equal(tab.order, 38);
  assert.equal(tab.icon, 'modifierUvUnwrap');
  assert.deepEqual(tab.workspaces.map(item => item.id), ['build', 'look']);
  assert.ok(registeredStudioStyles().includes('.crucible-studio-uv'));
  assert.equal(UV_EDITOR_CSS.includes('#'), false, 'zero literal hex colors in CSS');
});

test('analyzeUvLayout computes islands, coverage, stretch, seams, overlaps, and canvas coordinate transforms', () => {
  const empty = analyzeUvLayout(null);
  assert.equal(empty.hasUvs, false);
  assert.equal(empty.islandCount, 0);

  const noUv = analyzeUvLayout(makeQuadMesh({ withUvs: false }));
  assert.equal(noUv.hasUvs, false);

  const disjoint = analyzeUvLayout(makeQuadMesh({ withUvs: true, overlapping: false }));
  assert.equal(disjoint.hasUvs, true);
  assert.equal(disjoint.islandCount, 2);
  assert.equal(disjoint.overlapCount, 0);
  assert.ok(disjoint.coveragePercent > 20 && disjoint.coveragePercent < 45);
  assert.equal(disjoint.stretchScore, 0);

  const overlapped = analyzeUvLayout(makeQuadMesh({ withUvs: true, overlapping: true }));
  assert.equal(overlapped.islandCount, 2);
  assert.ok(overlapped.overlapCount > 0, 'detects overlapping UV islands');

  const view = { zoom: 1.5, panU: 0.1, panV: -0.05 };
  const [cx, cy] = uvToCanvas(0.25, 0.75, 280, 236, view);
  const [u, v] = canvasToUv(cx, cy, 280, 236, view);
  assert.ok(Math.abs(u - 0.25) < 1e-6);
  assert.ok(Math.abs(v - 0.75) < 1e-6);

  assert.equal(pickUvIslandAtPoint(disjoint, 0.2, 0.2), 0);
  assert.equal(pickUvIslandAtPoint(disjoint, 0.7, 0.2), 1);
  assert.equal(pickUvIslandAtPoint(disjoint, 0.99, 0.99), -1);
});

test('buildUvActionEdits creates valid edits for unwrap, pack, density, and island-scoped transforms', () => {
  const projected = projectUv(makeQuadMesh({ withUvs: false }), { mode: 'cube', pack: true }).mesh;
  const analysis = analyzeUvLayout(projected);
  assert.equal(UV_UNWRAP_ACTIONS.length, 5);
  assert.equal(UV_ISLAND_ACTIONS.length, 5);

  for (const action of UV_UNWRAP_ACTIONS) {
    const edits = buildUvActionEdits(action.id, analysis);
    assert.ok(edits.length >= 1);
  }
  assert.deepEqual(buildUvActionEdits('pack', analysis), [{ op: 'uv_pack', margin: 0.02, rotate: true }]);
  assert.deepEqual(buildUvActionEdits('normalize_density', analysis), [{ op: 'uv_pack', margin: 0.02, rotate: false, shape: 'convex' }]);
  assert.deepEqual(buildUvActionEdits('flip_u', analysis), [{ op: 'uv_warp', scale: [-1, 1], center: [0.5, 0.5] }]);

  const scoped = buildUvActionEdits('rotate_90', analysis, new Set([0]));
  assert.equal(scoped.length, 3);
  assert.equal(scoped[2].op, 'uv_warp');
  assert.equal(scoped[2].group, 'uv_island_sel');
  assert.throws(() => buildUvActionEdits('unknown', analysis), RangeError);
});

test('UV Editor lazy tab mounts in Studio, runs unwrap/island actions with undo, toggles overlays, and calls AI assist', async testContext => {
  const ui = mountStudio(testContext);
  ui.controller.selectNode('hero');
  byDataset(ui.root, 'tab', 'uv').click();
  await ui.dom.settle();

  const panelRoot = ui.root.querySelector('#crucible-studio-panel-uv');
  const uvView = panelRoot.querySelector('.crucible-studio-uv');
  assert.ok(uvView, 'lazy-loaded UV editor panel mounts on tab activation');

  const statsText = () => panelRoot.querySelectorAll('.crucible-studio-uv-stat-value').map(element => element.textContent);
  assert.equal(statsText()[0], '0', 'plain box starts without UVs until unwrapped');

  byDataset(panelRoot, 'uvAction', 'smart_box').click();
  assert.equal(Number(statsText()[0]) >= 1, true, 'shows live island count after unwrap');

  // Toggle Checker, Seams, Overlaps, Reset
  const chips = panelRoot.querySelectorAll('.crucible-studio-uv-chip');
  assert.equal(chips[0].getAttribute('aria-pressed'), 'true');
  chips[0].click();
  assert.equal(chips[0].getAttribute('aria-pressed'), 'false');
  chips[3].click();

  // Wheel zoom & click selection on canvas
  const canvas = panelRoot.querySelector('.crucible-studio-uv-canvas');
  dispatch(canvas, 'wheel', { deltaY: -120, clientX: 120, clientY: 120 });
  dispatch(canvas, 'pointerdown', { button: 0, clientX: 120, clientY: 120 });

  // Unwrap & Island tools apply undoable geometry UV updates
  for (const actionId of ['angle_unwrap', 'smart_box', 'planar', 'cylindrical', 'spherical', 'pack', 'normalize_density', 'flip_u', 'flip_v', 'rotate_90']) {
    const button = byDataset(panelRoot, 'uvAction', actionId);
    assert.ok(button, `button exists for ${actionId}`);
    button.click();
    assert.equal(ui.controller.canUndo, true, `${actionId} pushes onto undo history`);
  }

  const recipeAfterOps = ui.controller.exportRecipe();
  const heroNode = recipeAfterOps.nodes.find(node => node.id === 'hero');
  const heroGeo = recipeAfterOps.geometries.find(geo => geo.id === heroNode.geometry);
  assert.equal(heroGeo.type, 'mesh', 'primitive converts to mesh geometry for UV edits');
  assert.ok(heroGeo.edits.some(edit => edit.op === 'uv_unwrap'));
  assert.ok(heroGeo.edits.some(edit => edit.op === 'uv_warp'));

  // Undo reverts cleanly
  assert.equal(ui.controller.undo(), true);

  // AI UV Assist with crucibleShell.agentContext.ask
  const asked = [];
  const previousShell = globalThis.crucibleShell;
  globalThis.crucibleShell = { agentContext: { ask: payload => asked.push(payload) } };
  testContext.after(() => {
    globalThis.crucibleShell = previousShell;
  });

  const presetButton = byDataset(panelRoot, 'uvPreset', UV_AI_PRESETS[0]);
  presetButton.click();
  assert.equal(asked.length, 1);
  assert.ok(asked[0].prompt.includes(UV_AI_PRESETS[0]));
  assert.ok(asked[0].prompt.includes('Islands:'));
  assert.deepEqual(asked[0].items, [{ kind: 'node', id: 'hero', label: 'Hero Cube' }]);

  const input = panelRoot.querySelector('.crucible-studio-uv-ai-input');
  input.value = 'Reduce seam stretch on top cap';
  dispatch(panelRoot.querySelector('.crucible-studio-uv-ai-form'), 'submit');
  assert.equal(asked.length, 2);
  assert.ok(asked[1].prompt.includes('Reduce seam stretch on top cap'));

  // Announce fallback when agentContext.ask is absent
  globalThis.crucibleShell = undefined;
  const notices = [];
  const standalone = createUvEditorPanel({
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
  byDataset(standalone.element, 'uvPreset', UV_AI_PRESETS[1]).click();
  assert.ok(notices.at(-1).includes('AI UV Assist'));
});
