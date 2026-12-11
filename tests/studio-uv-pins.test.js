import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { polygonMeshOf } from '../src/agent-mesh.js';
import { analyzeUvLayout, uvToCanvas } from '../src/studio-uv-editor.js';
import { parsePinnedFaces, pinnedIslandIndices, propertiesWithPins } from '../src/studio-uv-pins.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const ISLANDS = [{ id: 0, faces: [4, 2] }, { id: 1, faces: [7] }];

test('pins are stored as the lowest face of each island and keep other node properties', () => {
  const pinned = propertiesWithPins({ weight: 2 }, ISLANDS, new Set([0, 1]), true);
  assert.deepEqual(pinned, { weight: 2, uvPinnedFaces: '2,7' });
  assert.deepEqual([...pinnedIslandIndices(ISLANDS, parsePinnedFaces(pinned))], [0, 1]);
  assert.deepEqual(propertiesWithPins(pinned, ISLANDS, new Set([0]), false), { weight: 2, uvPinnedFaces: '7' });
  assert.equal(propertiesWithPins({ uvPinnedFaces: '2' }, ISLANDS, new Set([0]), false), null, 'no pins and no other properties leaves nothing stored');
});

test('pins past the property length cap name the fix', () => {
  const many = Array.from({ length: 80 }, (unused, index) => ({ id: index, faces: [1000 + index] }));
  assert.throws(() => propertiesWithPins(null, many, new Set(many.map(island => island.id)), true), /Unpin some islands first/);
});

test('Studio UV tab pins islands into the node, survives reload, blocks pack and shows density', async testContext => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'hero', label: 'Hero Cube', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  studio.controller.selectNode('hero');
  byDataset(root, 'tab', 'uv').click();
  await dom.settle();
  const panelRoot = root.querySelector('#crucible-studio-panel-uv');
  byDataset(panelRoot, 'uvAction', 'smart_box').click();
  assert.equal(byDataset(panelRoot, 'uvAction', 'pin') !== null, true);

  const stats = () => panelRoot.querySelectorAll('.crucible-studio-uv-stat-value').map(element => element.textContent);
  assert.ok(Number(stats()[3]) > 0, 'density readout shows texels per metre for the whole layout');

  const canvas = panelRoot.querySelector('.crucible-studio-uv-canvas');
  const geometryEditCount = () => {
    const exported = studio.controller.exportRecipe();
    return exported.geometries.find(geometry => geometry.id === exported.nodes[0].geometry).edits.length;
  };
  const part = studio.controller.scene.parts.find(candidate => candidate.name === 'hero');
  const analysis = analyzeUvLayout(polygonMeshOf(part.geometry));
  const [x, y] = uvToCanvas(...analysis.islands[0].center, canvas.width, canvas.height);
  dispatch(canvas, 'pointerdown', { button: 0, clientX: x, clientY: y });
  byDataset(panelRoot, 'uvAction', 'pin').click();
  const pinnedText = studio.controller.exportRecipe().nodes[0].properties?.uvPinnedFaces;
  assert.equal(pinnedText, String(Math.min(...analysis.islands[0].faces)), 'the clicked island is pinned by its lowest face');

  const editsBefore = geometryEditCount();
  byDataset(panelRoot, 'uvAction', 'pack').click();
  assert.equal(geometryEditCount(), editsBefore, 'pack does nothing while an island is pinned');

  const reloaded = studio.controller.exportRecipe();
  assert.equal(reloaded.nodes[0].properties.uvPinnedFaces, pinnedText, 'the pin is part of the exported recipe');
  byDataset(panelRoot, 'uvAction', 'unpin').click();
  assert.equal(studio.controller.exportRecipe().nodes[0].properties, undefined, 'unpinning removes the field again');
});
