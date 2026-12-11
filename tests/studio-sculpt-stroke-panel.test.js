import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { meshEditSourceOf } from '../src/agent-mesh.js';
import { sculptMesh } from '../src/mesh-sculpt.js';
import { markLiveGeometry } from '../src/live-geometry.js';
import { createStudioController } from '../src/studio.js';
import { createSculptBar, createSculptMode } from '../src/studio-sculpt-mode.js';
import { PRESET_STORAGE_KEY } from '../src/studio-sculpt-presets.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [2.2, 2.0, 4.2], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

function mountSculpt(priorEdits = []) {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.7, 0.55, 0.5] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'sphere', segments: 16, rings: 10 }, ...(priorEdits.length ? { edits: priorEdits } : {}) }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'clay' }],
    camera: CAMERA,
  };
  const messages = [];
  const controller = createStudioController({ scene: createAgentScene(recipe), viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const updatePart = (_renderer, part, positions) => {
    part.geometry.positions.set(positions);
    markLiveGeometry(part.geometry);
  };
  const sculptMode = createSculptMode({ controller, announce: message => messages.push(message), getRenderer: () => ({}), updatePart });
  sculptMode.enter('hero');
  return { controller, sculptMode, messages };
}

function mountBar(testContext, storage) {
  const { controller, sculptMode } = mountSculpt();
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const bar = createSculptBar({ documentReference: dom.document, sculptMode, presetStorage: storage });
  return { controller, sculptMode, dom, bar };
}

function keydownListeners(document) {
  return document.listeners.filter(entry => entry.type === 'keydown' || entry.type === 'pointerdown').length;
}

test('one Stroke button opens a labelled popover that sets spacing, stabilise and auto-mask on the mode', testContext => {
  const { sculptMode, dom, bar } = mountBar(testContext, null);
  const trigger = byDataset(bar.element, 'sculptStrokeToggle', 'true');
  const popover = byDataset(bar.element, 'sculptStrokePopover', 'true');
  assert.equal(popover.hidden, true);
  trigger.click();
  assert.equal(popover.hidden, false);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');

  const spacing = byDataset(popover, 'sculptStrokeSpacing', 'true');
  spacing.value = '40';
  dispatch(spacing, 'input');
  assert.equal(sculptMode.strokeOptions.spacingPercent, 40);
  const stabilise = byDataset(popover, 'sculptStrokeStabilise', 'true');
  stabilise.value = '70';
  dispatch(stabilise, 'input');
  assert.equal(sculptMode.strokeOptions.stabilisePercent, 70);
  const connected = byDataset(popover, 'sculptAutoMaskConnected', 'true');
  connected.checked = true;
  dispatch(connected, 'change');
  assert.equal(sculptMode.strokeOptions.autoMaskConnected, true);
  for (const control of popover.descendants().filter(node => ['INPUT', 'SELECT'].includes(node.tagName))) {
    assert.ok(control.getAttribute('aria-label'), 'every control is labelled');
  }

  assert.ok(keydownListeners(dom.document) >= 2);
  const escape = dispatch(dom.document, 'keydown', { key: 'Escape' });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(popover.hidden, true);
  assert.equal(keydownListeners(dom.document), 0, 'the document listeners are gone once it closes');
});

test('presets save, apply, rename and delete from the popover and a name is shown as text', testContext => {
  const storage = { items: new Map(), getItem(key) { return this.items.get(key) ?? null; }, setItem(key, value) { this.items.set(key, value); } };
  const { sculptMode, bar } = mountBar(testContext, storage);
  byDataset(bar.element, 'sculptStrokeToggle', 'true').click();
  const select = byDataset(bar.element, 'sculptPreset', 'true');
  const nameInput = byDataset(bar.element, 'sculptPresetName', 'true');
  const note = bar.element.descendants().find(node => node.getAttribute('role') === 'status');
  byDataset(bar.element, 'sculptPresetMenuToggle', 'true').click();

  sculptMode.setBrush('smooth');
  sculptMode.setRadius(0.9);
  sculptMode.strokeOptions.setSpacing(33);
  nameInput.value = '<b>Rock</b>';
  byDataset(bar.element, 'sculptPresetSave', 'true').click();
  assert.equal(note.textContent, 'Saved "<b>Rock</b>".');
  assert.ok(storage.items.get(PRESET_STORAGE_KEY).includes('Rock'));
  assert.ok(select.descendants().some(option => option.textContent === '<b>Rock</b>'));

  sculptMode.setBrush('draw');
  sculptMode.setRadius(0.2);
  sculptMode.strokeOptions.setSpacing(5);
  select.value = '<b>Rock</b>';
  dispatch(select, 'change');
  assert.deepEqual(
    [sculptMode.brush, sculptMode.radius, sculptMode.strokeOptions.spacingPercent],
    ['smooth', 0.9, 33],
  );

  nameInput.value = 'Moss';
  byDataset(bar.element, 'sculptPresetRename', 'true').click();
  assert.ok(select.descendants().some(option => option.textContent === 'Moss'));
  assert.ok(!select.descendants().some(option => option.textContent === '<b>Rock</b>'));

  byDataset(bar.element, 'sculptPresetDelete', 'true').click();
  assert.ok(!select.descendants().some(option => option.textContent === 'Moss'));

  select.value = 'Block in';
  dispatch(select, 'change');
  assert.equal(sculptMode.brush, 'clay', 'a built-in preset applies');
  assert.equal(byDataset(bar.element, 'sculptPresetDelete', 'true').disabled, true, 'a built-in preset cannot be deleted');
  nameInput.value = '';
  byDataset(bar.element, 'sculptPresetSave', 'true').click();
  assert.match(note.textContent, /at least one character/);
});

function strokeDabs(sculptMode, controller, pixels) {
  assert.equal(sculptMode.beginStroke(pixels[0].x, pixels[0].y), true);
  for (const pixel of pixels.slice(1)) sculptMode.moveStroke(pixel.x, pixel.y);
  assert.equal(sculptMode.endStroke(), true);
  const geometry = controller.exportRecipe().geometries.find(candidate => candidate.id === 'shape');
  return geometry.edits.at(-1);
}

test('a stroke keeps the stored sculpt form, is one undo step, and stabilise and auto-mask change what it stores', () => {
  const { controller, sculptMode } = mountSculpt();
  sculptMode.setBrush('inflate');
  sculptMode.setRadius(0.1);
  sculptMode.strokeOptions.setSpacing(100);
  const zigzagPixels = Array.from({ length: 12 }, (_, index) => controller.projectWorldPoint([-0.22 + index * 0.04, index % 2 === 0 ? 0.05 : -0.05, 0.6]));
  const plain = strokeDabs(sculptMode, controller, zigzagPixels);
  assert.equal(plain.op, 'sculpt');
  assert.equal(plain.select, undefined);
  assert.equal(controller.undo(), true);
  assert.equal(controller.exportRecipe().geometries.find(candidate => candidate.id === 'shape').edits?.length ?? 0, 0, 'one undo step per stroke');

  sculptMode.strokeOptions.setStabilise(100);
  const steady = strokeDabs(sculptMode, controller, zigzagPixels);
  const verticalSpread = edit => {
    const heights = edit.strokes.map(stroke => stroke.center[1]);
    return Math.max(...heights) - Math.min(...heights);
  };
  assert.ok(verticalSpread(steady) < verticalSpread(plain), 'the steady stroke wobbles less');
  assert.ok(steady.strokes.length >= 1);
  controller.undo();

  sculptMode.strokeOptions.setAutoMaskConnected(true);
  const masked = strokeDabs(sculptMode, controller, zigzagPixels);
  assert.deepEqual(Object.keys(masked.select), ['linked'], 'the stroke is limited to the connected part under the first dab');
});

test('stored spacing and stabilise are clamped when presets load', () => {
  const { sculptMode } = mountSculpt();
  const loaded = sculptMode.sanitizeBrushSettings({ brush: 'draw', radius: 0.3, strength: 0.4, spacingPercent: 9999, stabilisePercent: -5, autoMaskConnected: 1, autoMaskFaceSet: 0 });
  assert.equal(loaded.spacingPercent, 100);
  assert.equal(loaded.stabilisePercent, 0);
  assert.equal(sculptMode.sanitizeBrushSettings({ brush: 'draw', radius: 0.3, strength: 0.4, spacingPercent: 1, stabilisePercent: 500 }).spacingPercent, 5);
});

test('disposing the bar with the popover open leaves no document listener behind', testContext => {
  const { dom, bar } = mountBar(testContext, null);
  byDataset(bar.element, 'sculptStrokeToggle', 'true').click();
  assert.ok(keydownListeners(dom.document) >= 2);
  bar.dispose();
  assert.equal(keydownListeners(dom.document), 0);
  assert.equal(byDataset(bar.element, 'sculptStrokePopover', 'true').hidden, true);
});

function longDragPixels(controller) {
  return Array.from({ length: 60 }, (_, index) => controller.projectWorldPoint([-0.45 + index * 0.015, 0, 0.6]));
}

function dragAll(sculptMode, pixels) {
  assert.equal(sculptMode.beginStroke(pixels[0].x, pixels[0].y), true);
  for (const pixel of pixels.slice(1)) sculptMode.moveStroke(pixel.x, pixel.y);
  sculptMode.endStroke();
}

function sculptEditsOf(controller) {
  return controller.exportRecipe().geometries.find(candidate => candidate.id === 'shape').edits ?? [];
}

test('a drag past the stroke cap commits several edits and carries on with no gap or repeated dab at the joins', () => {
  const { controller, sculptMode } = mountSculpt();
  sculptMode.setBrush('inflate');
  sculptMode.setRadius(0.1);
  sculptMode.strokeOptions.setSpacing(5);
  const part = controller.scene.parts.find(candidate => candidate.name === 'hero');
  let expectedMesh = meshEditSourceOf(part.geometry).mesh;
  dragAll(sculptMode, longDragPixels(controller));
  const edits = sculptEditsOf(controller);
  assert.ok(edits.length >= 4, `${edits.length} edits`);
  edits.forEach(edit => assert.ok(edit.strokes.length <= 32, 'each edit keeps the stroke cap'));
  const dabs = edits.flatMap(edit => edit.strokes);
  assert.ok(dabs.length >= 100, `${dabs.length} dabs`);
  for (let index = 1; index < dabs.length; index++) {
    const gap = Math.hypot(...dabs[index].center.map((value, axis) => value - dabs[index - 1].center[axis]));
    assert.ok(gap > 0.0035 && gap < 0.0065, `gap ${gap} before dab ${index}: no repeated or missing dab`);
  }
  for (const edit of edits) expectedMesh = sculptMesh(expectedMesh, { strokes: edit.strokes }).mesh;
  const resultMesh = meshEditSourceOf(part.geometry).mesh;
  assert.deepEqual(Array.from(resultMesh.positions), Array.from(expectedMesh.positions));
  for (let step = 0; step < edits.length; step++) assert.equal(controller.undo(), true);
  assert.equal(sculptEditsOf(controller).length, 0, 'undo steps back one segment at a time');
});

test('the mesh edit limit stops a long drag once and says so once', () => {
  const prior = Array.from({ length: 255 }, () => ({ op: 'sculpt', strokes: [{ type: 'inflate', center: [0, 0, 0], radius: 0.05, strength: 0.01 }] }));
  const { controller, sculptMode, messages } = mountSculpt(prior);
  sculptMode.setBrush('inflate');
  sculptMode.setRadius(0.1);
  sculptMode.strokeOptions.setSpacing(5);
  dragAll(sculptMode, longDragPixels(controller));
  assert.equal(sculptEditsOf(controller).length, 256);
  assert.equal(messages.filter(message => /already has 256 edits/.test(message)).length, 1);
  assert.equal(sculptMode.stroking, false);
});
