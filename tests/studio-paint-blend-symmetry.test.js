import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { bakePaintMap, readPaintSettings } from '../src/paint-map.js';
import { flattenPaintStrokes } from '../src/paint-flatten.js';
import { PAINT_BLEND_MODES, PAINT_SYMMETRY_AXES } from '../src/paint-stroke-modes.js';
import { createStudio } from '../src/studio.js';
import { createPaintModePanel } from '../src/studio-paint-mode.js';
import { createViewportPaint, paintStrokesOf, strokeFromBrush } from '../src/studio-paint-strokes.js';
import { byDataset, byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const SIDE = 48;

function boxRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 1 }, edits: [{ op: 'uv_project', mode: 'cube' }] }],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'hero', label: 'Hero Cube', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

function mount(testContext, brush) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: boxRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const { controller } = studio;
  controller.selectNode('hero');
  const paint = createViewportPaint({ controller, announce: () => {}, getBrush: () => brush, isEnabled: () => true });
  return { controller, paint, dom };
}

function drag(paint) {
  for (let pixelY = 40; pixelY < 600; pixelY += 40) {
    for (let pixelX = 40; pixelX < 900; pixelX += 40) {
      if (!paint.begin(pixelX, pixelY)) continue;
      paint.move(pixelX + 3, pixelY + 3);
      return paint.end();
    }
  }
  return null;
}

function topPaintOf(controller) {
  return controller.exportRecipe().materials[0].pattern.graph.color.layer.top.paint;
}

const MULTIPLY_X = { radius: 0.3, strength: 1, falloff: 'step', color: '#ff3300', blend: 'multiply', symmetry: ['x'] };

test('a stroke carries the chosen blend and symmetry, and a plain brush adds neither field', () => {
  const stroke = strokeFromBrush([[0, 0, 0]], MULTIPLY_X);
  assert.equal(stroke.blend, 'multiply');
  assert.deepEqual(stroke.symmetry, ['x']);
  const plain = strokeFromBrush([[0, 0, 0]], { ...MULTIPLY_X, blend: 'normal', symmetry: [] });
  assert.equal('blend' in plain, false);
  assert.equal('symmetry' in plain, false);
});

test('undo and redo of a stroke keep its mode and symmetry', testContext => {
  const { controller, paint } = mount(testContext, MULTIPLY_X);
  assert.equal(drag(paint).ok, true);
  const [stroke] = paintStrokesOf(controller.exportRecipe(), 'hero');
  assert.equal(stroke.blend, 'multiply');
  controller.undo();
  assert.deepEqual(paintStrokesOf(controller.exportRecipe(), 'hero'), []);
  controller.redo();
  assert.deepEqual(paintStrokesOf(controller.exportRecipe(), 'hero'), [stroke]);
});

test('the Studio paint map and flattenPaintStrokes give the same bytes for a multiply stroke mirrored across X', testContext => {
  const { controller, paint } = mount(testContext, MULTIPLY_X);
  assert.equal(drag(paint).ok, true);
  const top = topPaintOf(controller);
  assert.match(top.base, /^#[0-9a-f]{6}$/);
  const part = controller.scene.parts.find(candidate => candidate.name === 'hero');
  const mesh = { positions: part.geometry.positions, indices: part.geometry.indices, uvs: part.geometry.uvs };
  const studioMap = bakePaintMap(mesh, readPaintSettings(top), SIDE);
  const library = flattenPaintStrokes(mesh, top.strokes, { width: SIDE, height: SIDE, base: top.base });
  const normalMap = bakePaintMap(mesh, readPaintSettings({ ...top, strokes: top.strokes.map(({ blend: _blend, ...rest }) => rest) }), SIDE);
  let differsFromNormal = false;
  for (let pixel = 0; pixel < SIDE * SIDE; pixel++) {
    for (let channel = 0; channel < 3; channel++) {
      assert.equal(studioMap.data[pixel * 4 + channel], library.data[pixel * 4 + channel], `pixel ${pixel} channel ${channel}`);
      if (studioMap.data[pixel * 4 + channel] !== normalMap.data[pixel * 4 + channel]) differsFromNormal = true;
    }
  }
  assert.equal(differsFromNormal, true, 'multiply over the base colour must look different from a normal stroke');
});

test('strokes without the new fields bake to the bytes they gave before', () => {
  const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  const strokes = [
    { points: [[-0.5, -0.5, 0], [0.5, 0.2, 0]], radius: 0.4, strength: 0.8, hardness: 0.5, color: '#ff3300' },
    { points: [[0.4, 0.6, 0]], radius: 0.5, strength: 0.6, hardness: 0.25, color: '#2266ff' },
  ];
  const hash = output => createHash('sha256').update(bakePaintMap({ positions, indices, uvs }, readPaintSettings({ strokes, output }), SIDE).data).digest('hex');
  assert.equal(hash('color'), 'aea213de849321875eef371a72e7f9979c3c17dc1d5b72e672909a8bf7e39141');
  assert.equal(hash('mask'), 'd027146494a1308ecd55d4b34678dfbedffe2c5c1af4363f24d74ca7870307f9');
});

test('a normal stroke written by the tool leaves the paint node as it was', testContext => {
  const { controller, paint } = mount(testContext, { radius: 0.3, strength: 0.8, falloff: 'step', color: '#ff3300' });
  assert.equal(drag(paint).ok, true);
  const top = topPaintOf(controller);
  assert.deepEqual(Object.keys(top), ['strokes', 'output']);
  assert.equal('blend' in top.strokes[0] || 'symmetry' in top.strokes[0], false);
});

test('the panel offers the library blend modes and X, Y, Z toggles that reach the stroke', testContext => {
  const { controller, dom } = mount(testContext, {});
  const panel = createPaintModePanel({
    documentReference: dom.document,
    controller,
    announce: () => {},
    builders: {
      createElement: (doc, tag, props = {}, ...children) => {
        const element = doc.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
          if (key === 'attributes') for (const [name, attributeValue] of Object.entries(value)) element.setAttribute(name, String(attributeValue));
          else if (key === 'dataset') Object.assign(element.dataset, value);
          else element[key] = value;
        }
        element.append(...children);
        return element;
      },
      createIcon: doc => doc.createElement('svg'),
    },
  });
  byDataset(panel.element, 'paintMode', 'texture').click();
  panel.sync();
  const select = byLabel(panel.element, 'Stroke blend mode');
  const options = Array.from(select.children).map(option => option.value);
  assert.deepEqual(options, [...PAINT_BLEND_MODES]);
  select.value = 'screen';
  dispatch(select, 'change');
  for (const axis of PAINT_SYMMETRY_AXES) assert.equal(byLabel(panel.element, `Mirror across ${axis.toUpperCase()}`).getAttribute('aria-pressed'), 'false');
  byDataset(panel.element, 'paintStrokeSymmetry', 'z').click();
  byDataset(panel.element, 'paintStrokeSymmetry', 'x').click();
  assert.equal(byDataset(panel.element, 'paintStrokeSymmetry', 'x').getAttribute('aria-pressed'), 'true');
  assert.equal(drag(panel.viewportPaint).ok, true);
  const [stroke] = paintStrokesOf(controller.exportRecipe(), 'hero');
  assert.equal(stroke.blend, 'screen');
  assert.deepEqual(stroke.symmetry, ['x', 'z']);
});

const PLANE = {
  positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
  uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};
const SOFT = { points: [[-0.5, 0, 0]], radius: 0.4, strength: 0.7, hardness: 0.25, color: '#ff3300' };

function bakeOutputs(strokes, base) {
  const settings = output => readPaintSettings({ strokes, output, ...(base ? { base } : {}) });
  return { color: bakePaintMap(PLANE, settings('color'), SIDE), mask: bakePaintMap(PLANE, settings('mask'), SIDE) };
}

test('adding a non-normal stroke elsewhere leaves an earlier soft stroke compositing as it did', () => {
  const material = [0.85, 0.45, 0.2].map(channel => Math.round(channel * 255));
  const alone = bakeOutputs([SOFT]);
  const withMultiply = bakeOutputs([SOFT, { points: [[0.6, 0, 0]], radius: 0.2, strength: 1, hardness: 1, color: '#3a7bff', blend: 'multiply' }], '#d9733a');
  let compared = 0;
  for (let pixel = 0; pixel < SIDE * SIDE; pixel++) {
    const maskAlone = alone.mask.data[pixel * 4];
    if (maskAlone === 0 || withMultiply.mask.data[pixel * 4] !== maskAlone) continue;
    compared++;
    for (let channel = 0; channel < 3; channel++) {
      const composite = map => material[channel] + (map.color.data[pixel * 4 + channel] - material[channel]) * (map.mask.data[pixel * 4] / 255);
      assert.ok(Math.abs(composite(alone) - composite(withMultiply)) <= 1, `pixel ${pixel} channel ${channel}`);
    }
  }
  assert.ok(compared > 50, `compared ${compared} texels`);
});

test('an erase stroke removes the paint under it from the mask in the paint node', () => {
  const erase = { points: [[-0.5, 0, 0]], radius: 0.15, strength: 1, hardness: 1, color: '#ffffff', blend: 'erase' };
  const solid = { ...SOFT, strength: 1, hardness: 1 };
  const painted = bakeOutputs([solid]).mask;
  const erased = bakeOutputs([solid, erase]).mask;
  const centre = (Math.floor(SIDE / 2) * SIDE + Math.floor(SIDE * 0.25)) * 4;
  assert.equal(painted.data[centre], 255);
  assert.equal(erased.data[centre], 0);
  const edge = (Math.floor(SIDE / 2) * SIDE + Math.floor(SIDE * 0.1)) * 4;
  assert.equal(erased.data[edge], painted.data[edge]);
});
