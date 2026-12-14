import assert from 'node:assert/strict';
import test from 'node:test';
import { measureQuery } from '../src/agent-measure.js';
import { STUDIO_MEASURE_KINDS, measureResult, snappedPoint, wallThickness, workingUnit } from '../src/studio-measure-tool.js';

// A unit cube from (0,0,0) to (1,1,1), 12 triangles.
const CUBE = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]),
  indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]),
};
const PLANE = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) };
const moveBy = (x, y, z) => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
const unitOutput = units => ({ width: 1920, height: 1080, fps: 24, units });
const recipeOf = units => ({ ...(units ? { output: unitOutput(units) } : {}), nodes: [{ id: 'near' }, { id: 'far' }] });
const partsOf = (farShift = 3) => [
  { name: 'near', geometry: CUBE, matrix: moveBy(0, 0, 0) },
  { name: 'far', geometry: CUBE, matrix: moveBy(farShift, 0, 0) },
];

test('two clicked points measure their straight distance in the working unit', () => {
  const picks = [{ point: [0, 0, 0] }, { point: [3, 4, 0] }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(), kind: 'distance', picks });
  assert.deepEqual(result.lines, ['5.00 m']);
  assert.equal(result.values.centreDistance, 5);
  assert.deepEqual(result.labelAt, [1.5, 2, 0]);
  const inMillimetres = measureResult({ measureQuery, recipe: recipeOf('mm'), parts: partsOf(), kind: 'distance', picks });
  assert.deepEqual(inMillimetres.lines, ['5000 mm']);
});

test('two clicked objects give the centre distance and the exact surface gap', () => {
  const picks = [{ point: [0.5, 0.5, 1], nodeId: 'near', object: true }, { point: [3.5, 0.5, 1], nodeId: 'far', object: true }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(3), kind: 'distance', picks });
  assert.deepEqual(result.lines, ['Gap 2.00 m', 'Centres 3.00 m']);
  assert.equal(result.values.surfaceGap, 2);
  assert.deepEqual(result.anchors, [[0.5, 0.5, 0.5], [3.5, 0.5, 0.5]]);
});

test('a point against an object reads the gap to its surface', () => {
  const picks = [{ point: [5, 0.5, 0.5] }, { point: [0.5, 0.5, 1], nodeId: 'near', object: true }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(), kind: 'distance', picks });
  assert.equal(result.values.surfaceGap, 4);
});

test('three clicks measure the angle at the corner in degrees', () => {
  const picks = [{ point: [1, 0, 0] }, { point: [0, 0, 0] }, { point: [0, 1, 0] }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(), kind: 'angle', picks });
  assert.deepEqual(result.lines, ['90.0°']);
  assert.deepEqual(result.labelAt, [0, 0, 0]);
  assert.equal(result.anchors.length, 3);
});

test('a distance on a node that no part draws names the problem', () => {
  const picks = [{ point: [0, 0, 0], nodeId: 'ghost', object: true }, { point: [1, 0, 0] }];
  assert.throws(() => measureResult({ measureQuery, recipe: recipeOf(), parts: partsOf(), kind: 'distance', picks }), /measure/);
});

test('thickness casts inward against the normal to the opposite wall', () => {
  const wall = wallThickness(partsOf()[0], [0.5, 0.5, 1], [0, 0, 1]);
  assert.ok(Math.abs(wall.distance - 1) < 1e-4);
  assert.ok(Math.abs(wall.farPoint[2]) < 1e-4);
  const moved = wallThickness({ geometry: CUBE, matrix: moveBy(2, 0, 0) }, [2.5, 1, 0.5], [0, 1, 0]);
  assert.ok(Math.abs(moved.distance - 1) < 1e-4);
});

// The cube split by material slot into two parts of one node: the top face alone, and the five other faces.
const TOP_INDICES = [3, 7, 6, 3, 6, 2];
const slotParts = () => {
  const rest = Array.from(CUBE.indices).filter((_, position) => position < 18 || position >= 24);
  return [
    { name: 'near', geometry: { ...CUBE, indices: new Uint32Array(rest) }, matrix: moveBy(0, 0, 0) },
    { name: 'near', geometry: { ...CUBE, indices: new Uint32Array(TOP_INDICES) }, matrix: moveBy(0, 0, 0) },
  ];
};

test('an object gap reads every material slot of the node', () => {
  const picks = [{ point: [0.5, 3, 0.5] }, { point: [0.5, 1, 0.5], nodeId: 'near', object: true }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: slotParts(), kind: 'distance', picks });
  assert.equal(result.values.surfaceGap, 2, 'the top face is in the second slot');
});

test('thickness finds the opposite wall in another material slot', () => {
  const picks = [{ point: [0.5, 0, 0.5], partId: 'near', normal: [0, -1, 0] }];
  const result = measureResult({ measureQuery, recipe: recipeOf(), parts: slotParts(), kind: 'thickness', picks });
  assert.deepEqual(result.lines, ['1.00 m']);
});

test('thickness reads a wall thinner than a ten-thousandth of a metre', () => {
  const flat = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 5e-5, 0, 0, 0, 0, 1);
  const wall = wallThickness({ geometry: CUBE, matrix: flat }, [0.5, 0.5, 5e-5], [0, 0, 1]);
  assert.ok(Math.abs(wall.distance - 5e-5) < 1e-6, `got ${wall?.distance}`);
});

test('thickness reports no wall where the surface has nothing behind it', () => {
  assert.equal(wallThickness({ geometry: PLANE, matrix: moveBy(0, 0, 0) }, [0.5, 0, 0.5], [0, 1, 0]), null);
  const picks = [{ point: [0.5, 0, 0.5], partId: 'sheet', normal: [0, 1, 0] }];
  const parts = [{ name: 'sheet', geometry: PLANE, matrix: moveBy(0, 0, 0) }];
  const result = measureResult({ measureQuery, recipe: { nodes: [] }, parts, kind: 'thickness', picks });
  assert.deepEqual(result.lines, ['No opposite wall']);
});

test('thickness prints in the working unit', () => {
  const picks = [{ point: [0.5, 0.5, 1], partId: 'near', normal: [0, 0, 1] }];
  const result = measureResult({ measureQuery, recipe: recipeOf('cm'), parts: partsOf(), kind: 'thickness', picks });
  assert.deepEqual(result.lines, ['100 cm']);
});

test('a click near a vertex snaps to it, and elsewhere keeps the surface point', () => {
  const project = ([x, y]) => ({ x: x * 100, y: y * 100, depth: 0 });
  const parts = partsOf();
  assert.deepEqual(snappedPoint({ parts, project, pointer: { x: 103, y: 2 }, hitPoint: [1.03, 0.02, 0] }), [1, 0, 0]);
  assert.deepEqual(snappedPoint({ parts, project, pointer: { x: 50, y: 50 }, hitPoint: [0.5, 0.5, 0] }), [0.5, 0.5, 0]);
});

test('the working unit is the scene output unit, metres by default', () => {
  assert.equal(workingUnit({}), 'm');
  assert.equal(workingUnit({ output: unitOutput('ft') }), 'ft');
  assert.deepEqual(STUDIO_MEASURE_KINDS.map(kind => kind.id), ['distance', 'angle', 'thickness']);
});

const BOX_RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
  nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
};

async function mountStudio(testContext) {
  await import('./support/load-agent-scene-modules.mjs');
  const [{ createStudio }, { createFakeRenderer, dispatch, installStudioDom }] = await Promise.all([import('../src/studio.js'), import('./support/studio-dom.mjs')]);
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: BOX_RECIPE, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
  studio.renderNow();
  const group = root.querySelectorAll('.crucible-studio-group').find(candidate => candidate.getAttribute('aria-label') === 'Transform tool');
  const click = (x, y) => {
    const canvas = viewport.querySelector('canvas');
    dispatch(canvas, 'pointerdown', { clientX: x, clientY: y });
    dispatch(canvas, 'pointerup', { clientX: x, clientY: y });
  };
  return { root, viewport, studio, dispatch, click, measureButton: group.children.find(button => button.dataset.measureTool === 'true'), selectButton: group.children.find(button => button.dataset.tool === 'select') };
}

test('the Measure tool sits on the rail, owns the click, and leaves the scene alone', async testContext => {
  const ui = await mountStudio(testContext);
  assert.equal(ui.measureButton.getAttribute('aria-label'), 'Measure');
  const recipeBefore = JSON.stringify(ui.studio.controller.exportRecipe());
  const selectedBefore = ui.studio.controller.selectedNodeId;
  ui.measureButton.click();
  assert.equal(ui.measureButton.getAttribute('aria-pressed'), 'true');
  assert.equal(ui.selectButton.getAttribute('aria-pressed'), 'false');
  assert.equal(ui.root.dataset.measureTool, 'on');
  ui.click(400, 300);
  ui.click(430, 320);
  await import('../src/agent-measure.js');
  await new Promise(resolve => setImmediate(resolve));
  const label = ui.viewport.querySelector('.crucible-studio-measure-marks text');
  assert.match(label?.textContent ?? '', /^\d+\.\d\d m$/, 'the label shows the distance in metres');
  assert.equal(ui.studio.controller.selectedNodeId, selectedBefore, 'a measuring click does not select');
  assert.equal(JSON.stringify(ui.studio.controller.exportRecipe()), recipeBefore, 'a measurement is not part of the scene');
  assert.equal(ui.root.querySelectorAll('.crucible-studio-measure-bar').length, 1);
});

test('a tool key turns Measure off, the rail shows the new tool and the next click selects', async testContext => {
  const ui = await mountStudio(testContext);
  ui.measureButton.click();
  ui.click(400, 300);
  const marks = ui.viewport.querySelector('.crucible-studio-measure-marks');
  ui.dispatch(ui.root.ownerDocument ?? globalThis.document, 'keydown', { key: 'q' });
  assert.equal(ui.root.dataset.measureTool, 'off');
  assert.equal(ui.measureButton.getAttribute('aria-pressed'), 'false');
  assert.equal(ui.selectButton.getAttribute('aria-pressed'), 'true');
  assert.equal(marks.hasAttribute('hidden'), true, 'the marks are cleared');
  ui.studio.controller.selectNode(null);
  ui.click(400, 300);
  assert.equal(ui.studio.controller.selectedNodeId, 'hero', 'the click selects again');
});

test('the measured value is also in the status text, which assistive technology reads', async testContext => {
  const ui = await mountStudio(testContext);
  ui.measureButton.click();
  ui.click(400, 300);
  ui.click(430, 320);
  await import('../src/agent-measure.js');
  await new Promise(resolve => setImmediate(resolve));
  const status = ui.viewport.querySelector('.crucible-studio-measure-bar [role="status"]');
  assert.match(status.textContent, /^\d+\.\d\d m\. Click again/);
});

test('an answer that was still loading when the measurement was cleared is dropped', async testContext => {
  const ui = await mountStudio(testContext);
  ui.measureButton.click();
  ui.click(400, 300);
  ui.click(430, 320);
  ui.dispatch(ui.root, 'keydown', { key: 'Escape' });
  ui.click(400, 300);
  await import('../src/agent-measure.js');
  await new Promise(resolve => setImmediate(resolve));
  const marks = ui.viewport.querySelector('.crucible-studio-measure-marks');
  assert.equal(marks.querySelectorAll('circle').length, 1, 'the new first point stays');
  assert.equal(marks.querySelectorAll('text').length, 0, 'the old answer does not draw');
});

test('Measure turns off when the workspace is Export, and when another rail tool is chosen in edit mode', async testContext => {
  const ui = await mountStudio(testContext);
  ui.measureButton.click();
  ui.root.dataset.workspace = 'export';
  ui.click(400, 300);
  assert.equal(ui.root.dataset.measureTool, 'off');
  ui.root.dataset.workspace = 'layout';
  ui.studio.controller.selectNode('hero');
  ui.dispatch(globalThis.document, 'keydown', { key: 'Tab' });
  ui.measureButton.click();
  assert.equal(ui.root.dataset.measureTool, 'on');
  ui.selectButton.click();
  assert.equal(ui.root.dataset.measureTool, 'off', 'the guard for edit mode does not skip the cleanup');
});

test('Escape clears a measurement and then turns Measure off, and another tool turns it off too', async testContext => {
  const ui = await mountStudio(testContext);
  ui.measureButton.click();
  ui.click(400, 300);
  const marks = ui.viewport.querySelector('.crucible-studio-measure-marks');
  assert.equal(marks.hasAttribute('hidden'), false, 'the first point shows');
  ui.dispatch(ui.root, 'keydown', { key: 'Escape' });
  assert.equal(marks.hasAttribute('hidden'), true, 'Escape clears the picks');
  assert.equal(ui.root.dataset.measureTool, 'on');
  ui.dispatch(ui.root, 'keydown', { key: 'Escape' });
  assert.equal(ui.root.dataset.measureTool, 'off');
  ui.measureButton.click();
  ui.selectButton.click();
  assert.equal(ui.measureButton.getAttribute('aria-pressed'), 'false');
  assert.equal(ui.selectButton.getAttribute('aria-pressed'), 'true');
});
