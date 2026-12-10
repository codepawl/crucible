import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { createMapViewerPanel, MAP_VIEWER_CSS, resolveMapTarget } from '../src/studio-map-viewer.js';
import {
  clampView, emptyStateText, fitView, formatTexelValue, mapChannelsOf, MAP_CHANNEL_IDS, readoutText, screenToImage,
  imageToScreen, texelToUv, uvEdgesOf, uvToTexel, wireEdgesFor, zoomLimits, zoomViewAt,
} from '../src/studio-map-viewer-image.js';
import { hasStudioTab, registeredStudioStyles, registeredStudioTabs } from '../src/studio-registry.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const solid = (width, height, bytes) => ({ width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, index) => bytes[index % 4]) });

function recipeWith(geometry, material) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [geometry],
    materials: [{ id: 'skin', color: [1, 1, 1], roughness: 0.5, metallic: 0, ...material }],
    nodes: [{ id: 'hero', label: 'Hero', geometry: geometry.id, material: 'skin' }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

const BRICKS = { pattern: { type: 'bricks', mapping: 'uv', resolution: 256 } };
const PAINTED = { pattern: { type: 'graph', mapping: 'uv', resolution: 256, graph: { color: { layer: {
  base: [0.5, 0.5, 0.5],
  top: { paint: { strokes: [{ points: [[0, 1, 0]], radius: 0.4, strength: 1, hardness: 0.5, color: '#ff3300' }], output: 'color' } },
  mask: { paint: { strokes: [{ points: [[0, 1, 0]], radius: 0.4, strength: 1, hardness: 0.5, color: '#ff3300' }], output: 'mask' } },
  edge: 0.5,
  softness: 0.5,
} } } } };

function mountStudio(testContext, recipe) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  return { dom, controller: studio.controller };
}

function builders() {
  return {
    createElement: (doc, tag, props = {}, ...children) => {
      const element = doc.createElement(tag);
      for (const [key, value] of Object.entries(props)) {
        if (key === 'attributes') Object.entries(value).forEach(([name, item]) => element.setAttribute(name, String(item)));
        else if (key === 'dataset') Object.assign(element.dataset, value);
        else element[key] = value;
      }
      element.append(...children);
      return element;
    },
  };
}

test('the Map Viewer tab registers in the drawer after the UV Editor, with token-only CSS', () => {
  assert.equal(hasStudioTab('maps'), true);
  const tab = registeredStudioTabs().find(entry => entry.id === 'maps');
  assert.equal(tab.order, 39);
  assert.equal(tab.placement, 'drawer');
  assert.ok(registeredStudioStyles().includes('.crucible-studio-map-viewer'));
  assert.equal(MAP_VIEWER_CSS.includes('#'), false);
  assert.equal(/rgba?\(|hsl\(/.test(MAP_VIEWER_CSS), false);
});

test('mapChannelsOf lists only the maps a part has, in a fixed order', () => {
  assert.deepEqual(mapChannelsOf({ color: [1, 1, 1] }), []);
  const material = { map: { image: solid(2, 2, [10, 20, 30, 255]) }, metallicRoughnessMap: { image: solid(2, 2, [255, 128, 0, 255]) }, normalMap: solid(2, 2, [128, 128, 255, 255]) };
  assert.deepEqual(mapChannelsOf(material).map(channel => channel.id), ['color', 'roughness', 'metallic', 'normal']);
  assert.deepEqual(mapChannelsOf({}, solid(2, 2, [255, 0, 0, 255])).map(channel => channel.id), ['paint-mask']);
  assert.deepEqual(mapChannelsOf({ map: { image: { width: 2, height: 2, data: new Uint8ClampedArray(4) } } }), [], 'a short pixel buffer is not a map');
  assert.equal(MAP_CHANNEL_IDS.length, 7);
});

test('texel and UV convert both ways and refuse a UV outside the square', () => {
  assert.deepEqual(uvToTexel(0, 0, 8, 4), { column: 0, row: 0 });
  assert.deepEqual(uvToTexel(1, 1, 8, 4), { column: 7, row: 3 });
  assert.deepEqual(uvToTexel(0.5, 0.5, 8, 4), { column: 4, row: 2 });
  assert.equal(uvToTexel(1.01, 0.5, 8, 4), null);
  assert.equal(uvToTexel(Number.NaN, 0.5, 8, 4), null);
  assert.deepEqual(texelToUv(4, 2, 8, 4), { u: 0.5625, v: 0.625 });
  const texel = uvToTexel(0.5625, 0.625, 8, 4);
  assert.deepEqual(texel, { column: 4, row: 2 });
});

test('the view fits, zooms around the pointer, clamps and converts coordinates', () => {
  const fitted = fitView(200, 100, 64, 64);
  assert.equal(fitted.zoom, (100 - 16) / 64);
  assert.equal(fitted.panY, 8);
  assert.equal(fitted.panX, (200 - 64 * fitted.zoom) / 2);
  const limits = zoomLimits(200, 100, 64, 64);
  assert.equal(limits.minimum, fitted.zoom * 0.25);
  const zoomed = zoomViewAt(fitted, 2, 100, 50, 200, 100, 64, 64);
  const before = screenToImage(fitted, 100, 50);
  const after = screenToImage(zoomed, 100, 50);
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9, 'the point under the pointer stays put');
  assert.equal(zoomViewAt(fitted, 1e9, 0, 0, 200, 100, 64, 64).zoom, limits.maximum);
  assert.equal(zoomViewAt(fitted, 1e-9, 0, 0, 200, 100, 64, 64).zoom, limits.minimum);
  const lost = clampView({ zoom: fitted.zoom, panX: 5000, panY: -5000 }, 200, 100, 64, 64);
  assert.equal(lost.panX, 200 - 50);
  assert.ok(lost.panY + 64 * lost.zoom >= 25 - 1e-9, 'a quarter of the box stays covered');
  const point = imageToScreen(fitted, 10, 20);
  assert.deepEqual(screenToImage(fitted, point.x, point.y), { x: 10, y: 20 });
});

test('readout text gives the texel, the UV and the value as a hex colour or a number', () => {
  const image = solid(4, 4, [255, 128, 0, 255]);
  const color = { id: 'color', kind: 'color', channel: null, image };
  assert.equal(formatTexelValue(color, [255, 128, 0, 255]), '#ff8000');
  assert.equal(formatTexelValue(color, [255, 128, 0, 51]), '#ff8000 alpha 0.200');
  assert.equal(formatTexelValue({ kind: 'scalar', channel: 1 }, [0, 255, 0, 255]), '1.000');
  assert.equal(formatTexelValue({ kind: 'normal', channel: null }, [128, 128, 255, 255]), '0.004 0.004 1.000');
  assert.equal(readoutText(color, 1.5, 2.2), 'texel 1, 2   uv 0.375, 0.625   #ff8000');
  assert.equal(readoutText(color, -0.5, 1), '');
  assert.equal(readoutText(color, 4, 1), '');
});

test('uvEdgesOf lists each shared edge once and says when it cut the list', () => {
  const geometry = { uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
  const { edges, truncated, hasUvs } = uvEdgesOf(geometry);
  assert.equal(hasUvs, true);
  assert.equal(truncated, false);
  assert.equal(edges.length / 4, 5, 'two triangles share one edge');
  assert.deepEqual(Array.from(edges.slice(0, 4)), [0, 0, 1, 0]);
  const cut = uvEdgesOf(geometry, 2);
  assert.equal(cut.edges.length / 4, 2);
  assert.equal(cut.truncated, true);
  assert.equal(uvEdgesOf({ indices: geometry.indices }).hasUvs, false);
  assert.equal(uvEdgesOf(null).edges.length, 0);
});

test('the empty state says what to do next', () => {
  assert.match(emptyStateText({ hasPart: false }), /Select a part/);
  assert.match(emptyStateText({ hasPart: true, hasUvs: false, channelCount: 0 }), /no UVs.*UV Editor/);
  assert.match(emptyStateText({ hasPart: true, hasUvs: true, channelCount: 0 }), /no map yet.*pattern or an image/);
  assert.equal(emptyStateText({ hasPart: true, hasUvs: true, channelCount: 2 }), '');
});

test('resolveMapTarget reads the selected part: a patterned sphere, its paint mask, a part with no UVs', async testContext => {
  const patterned = mountStudio(testContext, recipeWith({ id: 'ball', type: 'sphere' }, BRICKS));
  patterned.controller.selectNode('hero');
  const target = resolveMapTarget(patterned.controller);
  assert.equal(target.emptyText, '');
  assert.deepEqual(target.channels.map(channel => channel.id), ['color', 'roughness', 'metallic', 'normal']);
  assert.ok(target.uv.edges.length > 0);

  const painted = mountStudio(testContext, recipeWith({ id: 'ball', type: 'sphere' }, PAINTED));
  painted.controller.selectNode('hero');
  assert.ok(resolveMapTarget(painted.controller).channels.some(channel => channel.id === 'paint-mask'));

  const boxed = mountStudio(testContext, recipeWith({ id: 'cube', type: 'box' }, {}));
  boxed.controller.selectNode('hero');
  assert.match(resolveMapTarget(boxed.controller).emptyText, /no UVs/);
});

test('the panel shows the empty state, lists the channels, switches channel, toggles the wire and handles keys', async testContext => {
  const { dom, controller } = mountStudio(testContext, recipeWith({ id: 'ball', type: 'sphere' }, BRICKS));
  const panel = createMapViewerPanel({ documentReference: dom.document, controller, builders: builders() });
  controller.selectNode(null);
  panel.sync();
  assert.match(byDataset(panel.element, 'mapEmpty', 'true').textContent, /Select a part to see its maps/);
  assert.equal(byDataset(panel.element, 'mapEmpty', 'true').hidden, false);

  controller.selectNode('hero');
  panel.sync();
  assert.equal(byDataset(panel.element, 'mapEmpty', 'true').hidden, true);
  const picker = byDataset(panel.element, 'mapChannel', 'true');
  assert.deepEqual(picker.children.map(option => option.value), ['color', 'roughness', 'metallic', 'normal']);
  assert.equal(panel.getState().channelId, 'color');

  picker.value = 'normal';
  dispatch(picker, 'change');
  assert.equal(panel.getState().channelId, 'normal');

  const wire = byDataset(panel.element, 'mapOverlay', 'true');
  assert.equal(wire.getAttribute('aria-pressed'), 'true');
  wire.click();
  assert.equal(wire.getAttribute('aria-pressed'), 'false');
  assert.equal(panel.getState().overlay, false);

  const canvas = panel.element.querySelector('.crucible-studio-map-canvas');
  assert.equal(canvas.tabIndex, 0);
  const before = panel.getState().view.zoom;
  dispatch(canvas, 'keydown', { key: '+' });
  assert.ok(panel.getState().view.zoom > before);
  assert.equal(panel.getState().fitted, false);
  dispatch(canvas, 'keydown', { key: '0' });
  assert.equal(panel.getState().fitted, true);

  controller.selectNode(null);
  panel.sync();
  assert.equal(byDataset(panel.element, 'mapEmpty', 'true').hidden, false);
});

test('uvEdgesOf marks island borders and wireEdgesFor falls back to them when edges are too close', () => {
  const geometry = { uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
  const uv = uvEdgesOf(geometry);
  assert.equal(uv.boundary.length / 4, 4, 'the shared diagonal is not a border');
  assert.ok(uv.meanLength > 1 && uv.meanLength < 1.1);
  assert.equal(wireEdgesFor(uv, 100, 1).outline, false);
  const dense = wireEdgesFor({ ...uv, meanLength: 0.01 }, 100, 1);
  assert.equal(dense.outline, true);
  assert.equal(dense.edges, uv.boundary);
  assert.equal(wireEdgesFor({ ...uv, meanLength: 0.01, boundary: new Float32Array(0) }, 100, 1).outline, false, 'no border to fall back to');
});

test('sync does no export and no bake while nothing changed, and bakes again when the scene changes', async testContext => {
  const { dom, controller } = mountStudio(testContext, recipeWith({ id: 'ball', type: 'sphere' }, PAINTED));
  let exports = 0;
  const counting = {
    get scene() { return controller.scene; },
    get selectedNodeId() { return controller.selectedNodeId; },
    exportRecipe: () => {
      exports += 1;
      return controller.exportRecipe();
    },
  };
  const panel = createMapViewerPanel({ documentReference: dom.document, controller: counting, builders: builders() });
  controller.selectNode('hero');
  panel.sync();
  assert.equal(exports, 1, 'the first sync bakes once');
  exports = 0;
  for (let call = 0; call < 50; call += 1) panel.sync();
  assert.equal(exports, 0, 'fifty syncs with nothing changed export nothing');
  controller.applyImportOperations([{ type: 'set-node', id: 'hero', label: 'Renamed' }], { detail: { kind: 'topology' } });
  panel.sync();
  assert.equal(exports, 1, 'a scene change exports and bakes once');
  panel.sync();
  assert.equal(exports, 1);
  controller.selectNode(null);
  panel.sync();
  panel.dispose();
  assert.equal(panel.getState().channelId !== undefined, true);
});

test('dispose disconnects the resize observer', testContext => {
  const { dom, controller } = mountStudio(testContext, recipeWith({ id: 'ball', type: 'sphere' }, BRICKS));
  const original = globalThis.ResizeObserver;
  const calls = [];
  globalThis.ResizeObserver = class { observe() { calls.push('observe'); } disconnect() { calls.push('disconnect'); } };
  testContext.after(() => { globalThis.ResizeObserver = original; });
  const panel = createMapViewerPanel({ documentReference: dom.document, controller, builders: builders() });
  panel.dispose();
  assert.deepEqual(calls, ['observe', 'disconnect']);
});
