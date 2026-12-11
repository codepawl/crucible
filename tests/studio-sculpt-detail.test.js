import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { meshEditSourceOf } from '../src/agent-mesh.js';
import { markLiveGeometry } from '../src/live-geometry.js';
import { createStudioController } from '../src/studio.js';
import { MAX_DETAIL_FACES } from '../src/sculpt-detail.js';
import { createSculptBar, createSculptMode } from '../src/studio-sculpt-mode.js';
import { MAX_DETAIL_DRAG_ENTRIES, MAX_DETAIL_SIZE, MIN_DETAIL_SIZE, averageEdgeLength, defaultDetailSize } from '../src/studio-sculpt-detail.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [2.2, 2.0, 4.2], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

function recipeOf() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.7, 0.55, 0.5] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'sphere', segments: 12, rings: 8 } }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'clay' }],
    camera: CAMERA,
  };
}

function mount() {
  const controller = createStudioController({ scene: createAgentScene(recipeOf()), viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const messages = [];
  const updatePart = (_renderer, part, positions, normals) => {
    part.geometry.positions.set(positions);
    if (normals) part.geometry.normals.set(normals);
    markLiveGeometry(part.geometry);
  };
  const sculptMode = createSculptMode({ controller, announce: message => messages.push(message), getRenderer: () => ({}), updatePart });
  assert.equal(sculptMode.enter('hero').ok, true);
  return { controller, sculptMode, messages };
}

const edits = controller => controller.exportRecipe().geometries.find(geometry => geometry.id === 'shape').edits ?? [];
const partOf = controller => controller.scene.parts.find(part => part.name === 'hero');
const shapeOf = controller => JSON.stringify({ positions: [...partOf(controller).geometry.positions], indices: [...partOf(controller).geometry.indices] });

function clickPixel(controller) {
  return controller.projectWorldPoint([0, 0, 1]);
}

function click(controller, sculptMode) {
  const pixel = clickPixel(controller);
  assert.equal(sculptMode.beginStroke(pixel.x, pixel.y), true);
  return sculptMode.endStroke();
}

test('Detail tool: the bar row shows the tool, a size field with a mesh based default and the collapse switch', () => {
  const { sculptMode } = mount();
  const dom = installStudioDom();
  const bar = createSculptBar({ documentReference: dom.document, sculptMode });
  bar.sync();
  const toggle = byDataset(bar.element, 'sculptDetail', 'true');
  const sizeInput = byDataset(bar.element, 'sculptDetailSize', 'true');
  const collapseSwitch = byDataset(bar.element, 'sculptDetailCollapse', 'true');
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(collapseSwitch.getAttribute('aria-checked'), 'false');
  assert.equal(collapseSwitch.getAttribute('role'), 'switch');
  assert.ok(Number(sizeInput.value) >= MIN_DETAIL_SIZE && Number(sizeInput.value) <= MAX_DETAIL_SIZE);

  toggle.click();
  assert.equal(sculptMode.detail.active, true);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  collapseSwitch.click();
  assert.equal(sculptMode.detail.collapse, true);
  assert.equal(collapseSwitch.getAttribute('aria-checked'), 'true');
  sizeInput.value = '9';
  dispatch(sizeInput, 'change');
  assert.equal(sculptMode.detail.size, MAX_DETAIL_SIZE);
  assert.equal(sizeInput.value, String(MAX_DETAIL_SIZE));

  byDataset(bar.element, 'sculptBrush', 'clay').click();
  assert.equal(sculptMode.detail.active, false);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  dom.uninstall();
});

test('Detail tool: the default size is half the mean edge length and always bounded', () => {
  const { controller, sculptMode } = mount();
  const mesh = meshEditSourceOf(partOf(controller).geometry).mesh;
  assert.equal(sculptMode.detail.size, defaultDetailSize(mesh));
  assert.ok(Math.abs(sculptMode.detail.size - averageEdgeLength(mesh) / 2) < 1e-4);
  assert.ok(sculptMode.detail.size > 0);
  assert.equal(defaultDetailSize(null), 0.1);
  assert.equal(averageEdgeLength({ edgeCount: 0 }), 0);
  assert.throws(() => sculptMode.detail.setSize(Number.NaN), TypeError);
  assert.equal(sculptMode.detail.setSize(0), MIN_DETAIL_SIZE);
});

test('Detail tool: one click writes one detail entry as one undo step and undo and redo are exact', () => {
  const { controller, sculptMode } = mount();
  const before = shapeOf(controller);
  sculptMode.detail.setActive(true);
  sculptMode.setRadius(0.6);
  assert.equal(click(controller, sculptMode), true);

  const written = edits(controller);
  assert.equal(written.length, 1);
  assert.equal(written[0].op, 'sculpt');
  assert.equal(written[0].strokes.length, 1);
  const [entry] = written[0].strokes;
  assert.equal(entry.filter, 'detail');
  assert.equal(entry.radius, 0.6);
  assert.equal(entry.size, sculptMode.detail.size);
  assert.equal(entry.collapse, false);
  assert.equal(entry.center.length, 3);
  const after = shapeOf(controller);
  assert.notEqual(after, before);

  assert.equal(controller.undo(), true);
  assert.equal(edits(controller).length, 0);
  assert.equal(shapeOf(controller), before);
  assert.equal(controller.canUndo, false);
  assert.equal(controller.redo(), true);
  assert.equal(shapeOf(controller), after);
  assert.equal(edits(controller).length, 1);
});

test('Detail tool: the collapse switch writes collapse true and the entry matches the public sculpt edit byte for byte', () => {
  const { controller, sculptMode } = mount();
  sculptMode.detail.setActive(true);
  sculptMode.detail.setCollapse(true);
  sculptMode.detail.setSize(0.4);
  sculptMode.setRadius(0.8);
  sculptMode.toggleSymmetry('x');
  assert.equal(click(controller, sculptMode), true);
  const [written] = edits(controller);
  assert.equal(written.strokes[0].collapse, true);
  assert.equal(written.strokes[0].size, 0.4);
  assert.deepEqual(written.symmetry, ['x']);

  const other = createStudioController({ scene: createAgentScene(recipeOf()), viewportWidth: 800, viewportHeight: 600 });
  other.applyImportOperations([{ type: 'edit-mesh', geometry: 'shape', edits: [structuredClone(written)] }], { detail: { kind: 'topology', nodeId: 'hero' } });
  assert.equal(shapeOf(other), shapeOf(controller));
  assert.equal(JSON.stringify(edits(other)), JSON.stringify(edits(controller)));
});

test('Detail tool: a drag writes spaced entries in one edit and stops at the entry cap', () => {
  const { controller, sculptMode } = mount();
  sculptMode.detail.setActive(true);
  sculptMode.setRadius(0.05);
  const start = controller.projectWorldPoint([-1, 0, 0.2]);
  assert.equal(sculptMode.beginStroke(start.x, start.y), true);
  assert.equal(sculptMode.stroking === false, true);
  for (let step = 1; step <= 200; step++) {
    const point = controller.projectWorldPoint([-1 + step * 0.01, 0, 0.5]);
    sculptMode.moveStroke(point.x, point.y);
  }
  assert.equal(sculptMode.endStroke(), true);
  const written = edits(controller);
  assert.equal(written.length, 1);
  assert.ok(written[0].strokes.length > 1);
  assert.ok(written[0].strokes.length <= MAX_DETAIL_DRAG_ENTRIES);
  assert.equal(controller.undo(), true);
  assert.equal(edits(controller).length, 0);
});

test('Detail tool: the operation cap shows its message and leaves the scene and the undo stack unchanged', () => {
  const { controller, sculptMode, messages } = mount();
  sculptMode.detail.setActive(true);
  sculptMode.setRadius(5);
  sculptMode.detail.setSize(MIN_DETAIL_SIZE);
  const before = shapeOf(controller);
  const recipeBefore = JSON.stringify(controller.exportRecipe());
  assert.equal(click(controller, sculptMode), false);
  assert.match(messages.at(-1), /Dynamic detail stopped after/);
  assert.match(messages.at(-1), /4096 operations|40000 faces|40,000 faces|4,096/);
  assert.equal(shapeOf(controller), before);
  assert.equal(JSON.stringify(controller.exportRecipe()), recipeBefore);
  assert.equal(controller.canUndo, false);
  assert.equal(MAX_DETAIL_FACES, 40_000);

  sculptMode.detail.setSize(0.3);
  sculptMode.setRadius(0.5);
  assert.equal(click(controller, sculptMode), true);
  assert.equal(edits(controller).length, 1);
});

test('Detail tool: Escape style cancel drops a drag without writing an edit', () => {
  const { controller, sculptMode } = mount();
  sculptMode.detail.setActive(true);
  const pixel = clickPixel(controller);
  assert.equal(sculptMode.beginStroke(pixel.x, pixel.y), true);
  assert.equal(sculptMode.cancelStroke(), true);
  assert.equal(sculptMode.endStroke(), false);
  assert.equal(edits(controller).length, 0);
});

test('Detail tool: the default size stays put across clicks while the tool is on', () => {
  const { controller, sculptMode } = mount();
  sculptMode.detail.setActive(true);
  sculptMode.setRadius(0.6);
  assert.equal(click(controller, sculptMode), true);
  assert.equal(click(controller, sculptMode), true);
  const [first, second] = edits(controller);
  assert.equal(first.strokes[0].size, second.strokes[0].size);
});

test('Detail tool: hidden faces refuse a refine and leave the scene and undo stack unchanged', () => {
  const { controller, sculptMode, messages } = mount();
  sculptMode.setBrush('mask');
  sculptMode.setStrength(1);
  sculptMode.setRadius(0.5);
  assert.equal(click(controller, sculptMode), true);
  assert.equal(sculptMode.hideMasked().ok, true);
  const before = shapeOf(controller);
  const editsBefore = edits(controller).length;
  sculptMode.detail.setActive(true);
  const pixel = clickPixel(controller);
  assert.equal(sculptMode.beginStroke(pixel.x, pixel.y), false);
  assert.match(messages.at(-1), /Show all faces before refining/);
  assert.equal(shapeOf(controller), before);
  assert.equal(edits(controller).length, editsBefore);
  assert.equal(sculptMode.hiddenCount > 0, true);
});

test('Detail tool: radial symmetry is ignored and the status line says so', () => {
  const { controller, sculptMode, messages } = mount();
  sculptMode.radial.setAxis('y');
  sculptMode.detail.setActive(true);
  sculptMode.setRadius(0.6);
  assert.equal(click(controller, sculptMode), true);
  assert.match(messages.at(-1), /Radial symmetry does not apply to Refine/);
  const [written] = edits(controller);
  assert.equal(written.radial, undefined);
  assert.equal(written.strokes.length, 1);
});
