import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { markLiveGeometry } from '../src/live-geometry.js';
import { createStudioController } from '../src/studio.js';
import { createSculptBar, createSculptMode } from '../src/studio-sculpt-mode.js';
import { createRadialState, DEFAULT_RADIAL_COUNT, sanitizeRadialSettings } from '../src/studio-sculpt-radial.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [0, 4.2, 0.01], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

function mountSculpt() {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [0.7, 0.55, 0.5] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'sphere', segments: 24, rings: 16 } }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'clay' }],
    camera: CAMERA,
  };
  const controller = createStudioController({ scene: createAgentScene(recipe), viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const previews = [];
  const updatePart = (_renderer, part, positions) => {
    part.geometry.positions.set(positions);
    markLiveGeometry(part.geometry);
    previews.push(Float32Array.from(positions));
  };
  const sculptMode = createSculptMode({ controller, announce: () => {}, getRenderer: () => ({}), updatePart });
  sculptMode.enter('hero');
  return { controller, sculptMode, previews };
}

const sculptEdits = controller => (controller.exportRecipe().geometries.find(geometry => geometry.id === 'shape').edits ?? []).filter(edit => edit.op === 'sculpt');

function moveInArc(sculptMode, controller, steps) {
  const start = controller.projectWorldPoint([0.3, 1, 0]);
  assert.equal(sculptMode.beginStroke(start.x, start.y), true);
  for (let step = 1; step <= steps; step++) {
    const point = controller.projectWorldPoint([0.3 + step * 0.01, 1, step * 0.012]);
    sculptMode.moveStroke(point.x, point.y);
  }
  return sculptMode.endStroke();
}

test('radial state holds off or an axis with a count from 2 to 64 and rejects the rest by name', () => {
  const state = createRadialState();
  assert.equal(state.radial, undefined);
  state.setAxis('y');
  assert.deepEqual(state.radial, { axis: 'y', count: DEFAULT_RADIAL_COUNT });
  assert.equal(state.setCount(1), 2);
  assert.equal(state.setCount(99), 64);
  assert.throws(() => state.setCount(Number.NaN), /whole number from 2 to 64/);
  assert.throws(() => state.setAxis('w'), /off, x, y, or z/);
  state.apply({});
  assert.equal(state.radial, undefined);
  assert.deepEqual(sanitizeRadialSettings({ radialAxis: 'q', radialCount: 500 }), { radialAxis: 'off', radialCount: 64 });
});

test('a stroke with radial on is stored with the radial setting and previews repeated copies', () => {
  const plain = mountSculpt();
  plain.sculptMode.setBrush('inflate');
  moveInArc(plain.sculptMode, plain.controller, 3);
  const repeated = mountSculpt();
  repeated.sculptMode.setBrush('inflate');
  repeated.sculptMode.radial.setAxis('y');
  repeated.sculptMode.radial.setCount(8);
  moveInArc(repeated.sculptMode, repeated.controller, 3);

  const [stored] = sculptEdits(repeated.controller);
  assert.deepEqual(stored.radial, { axis: 'y', count: 8 });
  assert.equal(sculptEdits(plain.controller)[0].radial, undefined);
  const moved = (previews, from) => previews.at(-1).reduce((total, value, index) => total + (Math.abs(value - from[index]) > 1e-6 ? 1 : 0), 0);
  const base = plain.previews[0];
  assert.ok(moved(repeated.previews, base) > moved(plain.previews, base) * 3, 'eight copies move many more vertices than one');
});

test('the live preview uses the count: four copies move fewer vertices than eight', () => {
  const movedWith = count => {
    const { sculptMode, controller, previews } = mountSculpt();
    sculptMode.setBrush('inflate');
    sculptMode.radial.setAxis('y');
    sculptMode.radial.setCount(count);
    moveInArc(sculptMode, controller, 3);
    const before = previews[0];
    return previews.at(-1).filter((value, index) => Math.abs(value - before[index]) > 1e-6).length;
  };
  assert.ok(movedWith(4) < movedWith(8));
});

test('dynamic detail skipped under Radial is announced once', () => {
  const state = createRadialState();
  assert.equal(state.dyntopoNotice(true), null);
  state.setAxis('x');
  assert.equal(state.dyntopoNotice(false), null);
  assert.match(state.dyntopoNotice(true), /Dynamic detail is off while Radial is on/);
  assert.equal(state.dyntopoNotice(true), null);
});

test('a long drag commits in segments and every segment keeps the radial setting', () => {
  const { controller, sculptMode } = mountSculpt();
  sculptMode.setBrush('draw');
  sculptMode.setRadius(0.1);
  sculptMode.strokeOptions.setSpacing(5);
  sculptMode.radial.setAxis('y');
  sculptMode.radial.setCount(4);
  moveInArc(sculptMode, controller, 90);
  const edits = sculptEdits(controller);
  assert.ok(edits.length >= 2, `${edits.length} segments`);
  assert.ok(edits.every(edit => edit.radial?.axis === 'y' && edit.radial.count === 4));
});

test('the bar control sets axis and count, and a saved preset brings radial back', testContext => {
  const { sculptMode } = mountSculpt();
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const bar = createSculptBar({ documentReference: dom.document, sculptMode, presetStorage: null });
  const axis = byDataset(bar.element, 'sculptRadialAxis', 'true');
  const stepper = byDataset(bar.element, 'sculptRadialStepper', 'true');
  assert.equal(stepper.hidden, true);
  axis.value = 'z';
  dispatch(axis, 'change');
  assert.equal(sculptMode.radial.axis, 'z');
  assert.equal(stepper.hidden, false);
  const more = byDataset(bar.element, 'sculptRadialStep', '1');
  more.click();
  assert.equal(sculptMode.radial.count, DEFAULT_RADIAL_COUNT + 1);
  const count = byDataset(bar.element, 'sculptRadialCount', 'true');
  count.value = '12';
  dispatch(count, 'change');
  assert.equal(sculptMode.radial.count, 12);

  const saved = sculptMode.brushSettings();
  assert.equal(saved.radialAxis, 'z');
  sculptMode.radial.setAxis('off');
  sculptMode.applyBrushSettings(saved);
  assert.deepEqual(sculptMode.radial.radial, { axis: 'z', count: 12 });
  sculptMode.applyBrushSettings({ ...saved, radialAxis: undefined, radialCount: undefined });
  assert.equal(sculptMode.radial.radial, undefined);
  assert.deepEqual(
    { radialAxis: sculptMode.sanitizeBrushSettings(saved).radialAxis, radialCount: sculptMode.sanitizeBrushSettings(saved).radialCount },
    { radialAxis: 'z', radialCount: 12 },
  );
});
