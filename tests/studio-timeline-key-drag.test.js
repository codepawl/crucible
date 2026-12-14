import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import {
  KEY_HIT_WIDTH,
  clampKeyDelta,
  dragReadoutText,
  keyHitRect,
  keyIdentity,
  rectangleBetween,
  rectanglesOverlap,
} from '../src/studio-timeline-key-drag.js';
import { createTimelineLocks, timelineLocksFor } from '../src/studio-timeline-row-toggles.js';
import { createTimelineRows } from '../src/studio-timeline-rows.js';
import { dispatch, installStudioDom } from './support/studio-dom.mjs';

const FRAME = 1 / 24;
const LANE_LEFT = 100;
const LANE_WIDTH = 416;
const PIXELS_PER_SECOND = 100;
const LANE_HEIGHT = 28;

const xAt = time => LANE_LEFT + 8 + time * PIXELS_PER_SECOND;

function createElement(documentReference, tagName, options = {}, ...children) {
  const element = documentReference.createElement(tagName);
  for (const [key, value] of Object.entries(options)) {
    if (key === 'attributes') {
      for (const [attribute, attributeValue] of Object.entries(value)) element.setAttribute(attribute, attributeValue);
    } else if (key === 'dataset') {
      Object.assign(element.dataset, value);
    } else {
      element[key] = value;
    }
  }
  element.append(...children);
  return element;
}

function mountRows() {
  const dom = installStudioDom();
  const documentReference = dom.document;
  const controller = createStudioController({
    scene: createAgentScene({
      format: 'crucible.scene',
      schemaVersion: 1,
      geometries: [{ id: 'cube', type: 'box' }],
      materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
      nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
      camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
      environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
    }),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  controller.selectNode('hero');
  for (const time of [0, 1, 2]) {
    controller.setMotionTime(time);
    controller.insertNodeKeyframe('hero');
  }
  controller.setMotionTime(0);
  const announcements = [];
  const createIconButton = (iconName, label, options = {}) => createElement(documentReference, 'button', {
    type: 'button',
    ...options,
    attributes: { ...(options.attributes ?? {}), 'aria-label': label },
  });
  const build = () => createTimelineRows({
    documentReference,
    createElement,
    createIcon: () => documentReference.createElement('span'),
    createIconButton,
    controller,
    announce: message => announcements.push(message instanceof Error ? message.message : String(message)),
    isDeleteKey: event => event.key === 'Delete',
  });
  const rows = build();
  const root = createElement(documentReference, 'div', {}, rows.rowsElement);
  rows.rowsElement.box = { left: 0, top: 0, width: 700, height: LANE_HEIGHT * 4, right: 700, bottom: LANE_HEIGHT * 4 };
  const ui = {
    controller, rows, root, announcements, build, createIconButton, documentReference,
    lanes: () => rows.rowsElement.querySelectorAll('.crucible-studio-keylane'),
    marker: (property, time) => rows.rowsElement.querySelectorAll('.crucible-studio-lane-key').find(candidate => candidate.dataset.property === property && Number(candidate.dataset.time) === time),
    pressedCount: () => rows.rowsElement.querySelectorAll('.crucible-studio-lane-key').filter(candidate => candidate.getAttribute('aria-pressed') === 'true').length,
    times: property => controller.nodePropertyKeys('hero').find(entry => entry.property === property).keys.map(key => key.time),
    refresh() {
      rows.sync(4, { force: true });
      ui.lanes().forEach((lane, index) => {
        lane.box = { left: LANE_LEFT, top: index * LANE_HEIGHT, width: LANE_WIDTH, height: LANE_HEIGHT, right: LANE_LEFT + LANE_WIDTH, bottom: (index + 1) * LANE_HEIGHT };
      });
    },
    boxSelect(from, to, properties = {}) {
      const [startLane, endLane] = [ui.lanes()[1], ui.lanes()[2]];
      dispatch(startLane, 'pointerdown', { button: 0, clientX: xAt(from), clientY: 42, ...properties });
      dispatch(startLane, 'pointermove', { clientX: xAt(to), clientY: 70 });
      dispatch(endLane, 'pointerup', { clientX: xAt(to), clientY: 70 });
    },
  };
  ui.refresh();
  return ui;
}

test('a drag delta is whole frames, stays at or above 0 and stops one frame short of an unselected neighbour', () => {
  const fixedByTrack = new Map([['a', [0, 2]]]);
  const base = { fixedByTrack, duration: 4, unit: FRAME, minGap: FRAME };
  assert.equal(clampKeyDelta({ ...base, moving: [{ track: 'a', time: 1 }], rawDelta: 0.52 }), 0.5, 'a raw drag snaps to whole frames');
  assert.equal(clampKeyDelta({ ...base, moving: [{ track: 'a', time: 1 }], rawDelta: 3 }), 0.958, 'a key stops one frame before the key to its right');
  assert.equal(clampKeyDelta({ ...base, moving: [{ track: 'a', time: 1 }], rawDelta: -3 }), -0.958, 'and one frame after the key to its left');
  assert.equal(clampKeyDelta({ ...base, fixedByTrack: new Map(), moving: [{ track: 'a', time: 1 }, { track: 'b', time: 0.25 }], rawDelta: -3 }), -0.25, 'no key goes below time 0');
  assert.equal(clampKeyDelta({ ...base, fixedByTrack: new Map(), moving: [{ track: 'a', time: 3.5 }], rawDelta: 2 }), 0.5, 'no key goes past the duration');
  assert.equal(clampKeyDelta({ ...base, moving: [], rawDelta: 2 }), 0);
  assert.equal(clampKeyDelta({ ...base, moving: [{ track: 'a', time: 1 }], rawDelta: 0.0434, unit: 0.001, minGap: 0.01 }), 0.043, 'free time moves in thousandths');
});

test('the readout names whole frames, or seconds in free time, and keys have a 20 px hit target', () => {
  assert.equal(dragReadoutText(0.5, { fps: 24, free: false }), '+12 f');
  assert.equal(dragReadoutText(-0.25, { fps: 24, free: false }), '-6 f');
  assert.equal(dragReadoutText(0.043, { fps: 24, free: true }), '+0.043 s');
  const hit = keyHitRect({ time: 1, duration: 4, laneLeft: 100, laneWidth: 416, laneTop: 0, laneHeight: 28 });
  assert.ok(hit.right - hit.left >= 16 && KEY_HIT_WIDTH >= 16);
  assert.equal(hit.left + KEY_HIT_WIDTH / 2, xAt(1));
  assert.ok(rectanglesOverlap(hit, rectangleBetween(0, 0, hit.left + 1, 5)));
  assert.ok(!rectanglesOverlap(hit, rectangleBetween(0, 0, hit.left - 1, 5)));
  assert.equal(keyIdentity({ kind: 'node', id: 'a', property: 'scale', time: 1.0004 }), keyIdentity({ kind: 'node', id: 'a', property: 'scale', time: 1 }));
});

test('batch controller actions move or delete several keys as one undo step', () => {
  const { controller, times } = mountRows();
  const target = property => ({ kind: 'node', id: 'hero', property });
  controller.moveChannelKeyframes([
    { target: target('translation'), time: 2, toTime: 2.5 },
    { target: target('rotation'), time: 2, toTime: 2.5 },
  ]);
  assert.deepEqual([times('translation'), times('rotation'), times('scale')], [[0, 1, 2.5], [0, 1, 2.5], [0, 1, 2]]);
  controller.undo();
  assert.deepEqual([times('translation'), times('rotation')], [[0, 1, 2], [0, 1, 2]], 'one undo restores both');
  controller.deleteChannelKeyframes([{ target: target('translation'), time: 1 }, { target: target('scale'), time: 1 }]);
  assert.deepEqual([times('translation'), times('scale')], [[0, 2], [0, 2]]);
  controller.undo();
  assert.deepEqual([times('translation'), times('scale')], [[0, 1, 2], [0, 1, 2]]);
  assert.throws(() => controller.moveChannelKeyframes([]), /at least one move/);
  assert.throws(() => controller.deleteChannelKeyframes([]), /at least one key/);
});

test('a rectangle drawn over empty lane space selects the keys it covers across rows, and Shift adds', () => {
  const ui = mountRows();
  ui.boxSelect(0.5, 2.3);
  assert.equal(ui.pressedCount(), 4, 'keys at 1 s and 2 s on the Position and Rotation lanes');
  assert.equal(ui.marker('translation', 1).getAttribute('aria-pressed'), 'true');
  assert.equal(ui.marker('scale', 1).getAttribute('aria-pressed'), 'false');
  assert.equal(ui.marker('translation', 0).getAttribute('aria-pressed'), 'false');
  assert.equal(ui.rows.rowsElement.querySelectorAll('.crucible-studio-keybox').length, 0, 'the rectangle is gone after release');
  assert.equal(ui.rows.getSelectedTrack(), null, 'several keys leave no single key in the editor');
  dispatch(ui.marker('scale', 1), 'click', { shiftKey: true });
  assert.equal(ui.pressedCount(), 5, 'Shift-click adds one key');
  dispatch(ui.lanes()[3], 'pointerdown', { button: 0, clientX: xAt(3.5), clientY: 90 });
  dispatch(ui.lanes()[3], 'pointerup', { clientX: xAt(3.5), clientY: 90 });
  assert.equal(ui.pressedCount(), 0, 'a click on empty lane space clears the selection');
});

test('dragging one selected key moves all selected keys by the same whole frames as one undo step', () => {
  const ui = mountRows();
  ui.boxSelect(0.5, 2.3);
  ui.refresh();
  const grab = ui.marker('translation', 1);
  dispatch(grab, 'pointerdown', { button: 0, clientX: xAt(1) });
  dispatch(grab, 'pointermove', { clientX: xAt(1) + 50 });
  assert.equal(ui.rows.rowsElement.querySelector('.crucible-studio-keydrag-readout').textContent, '+12 f', 'the readout shows the frame delta');
  assert.deepEqual(ui.times('translation'), [0, 1, 2], 'nothing is written until release');
  dispatch(grab, 'pointerup', { clientX: xAt(1) + 50 });
  assert.deepEqual([ui.times('translation'), ui.times('rotation'), ui.times('scale')], [[0, 1.5, 2.5], [0, 1.5, 2.5], [0, 1, 2]]);
  assert.equal(ui.pressedCount(), 4, 'the moved keys stay selected');
  ui.controller.undo();
  assert.deepEqual([ui.times('translation'), ui.times('rotation')], [[0, 1, 2], [0, 1, 2]], 'a single undo puts back all four keys');
});

test('Escape during a drag restores the keys, and a drag cannot cross or land on an unselected key of its channel', () => {
  const ui = mountRows();
  const key = ui.marker('translation', 1);
  dispatch(key, 'pointerdown', { button: 0, clientX: xAt(1) });
  dispatch(key, 'pointermove', { clientX: xAt(1) + 40 });
  dispatch(ui.documentReference, 'keydown', { key: 'Escape' });
  assert.deepEqual(ui.times('translation'), [0, 1, 2]);
  ui.refresh();
  const again = ui.marker('translation', 1);
  dispatch(again, 'pointerdown', { button: 0, clientX: xAt(1) });
  dispatch(again, 'pointermove', { clientX: xAt(1) + 250 });
  dispatch(again, 'pointerup', { clientX: xAt(1) + 250 });
  assert.deepEqual(ui.times('translation'), [0, 1.958, 2], 'stopped one frame before the key at 2 s, order kept, no key lost');
  ui.refresh();
  const left = ui.marker('translation', 1.958);
  dispatch(left, 'pointerdown', { button: 0, clientX: xAt(1.958) });
  dispatch(left, 'pointermove', { clientX: xAt(1.958) - 500 });
  dispatch(left, 'pointerup', { clientX: xAt(1.958) - 500 });
  assert.deepEqual(ui.times('translation'), [0, 0.083, 2], 'and at least one frame after the key at 0 s going left');
});

test('Delete removes all selected keys in one undo step, and focus stays on a key so the object is not deleted', () => {
  const ui = mountRows();
  ui.boxSelect(0.5, 2.3);
  dispatch(ui.marker('rotation', 2), 'keydown', { key: 'Delete' });
  assert.deepEqual([ui.times('translation'), ui.times('rotation'), ui.times('scale')], [[0], [0], [0, 1, 2]]);
  assert.match(ui.announcements.at(-1), /Deleted 4 keys/);
  ui.controller.undo();
  assert.deepEqual([ui.times('translation'), ui.times('rotation')], [[0, 1, 2], [0, 1, 2]]);
});

test('a locked row is inert, says why in the status line, and the lock is kept by the controller across rebuilds', () => {
  const ui = mountRows();
  const lockButton = ui.rows.rowsElement.querySelectorAll('.crucible-studio-keyrow').find(row => row.dataset.property === 'scale').querySelector('.crucible-studio-keyrow-lock');
  lockButton.click();
  ui.refresh();
  const lockedRow = ui.rows.rowsElement.querySelectorAll('.crucible-studio-keyrow').find(row => row.dataset.property === 'scale');
  assert.equal(lockedRow.dataset.locked, 'true');
  const key = ui.marker('scale', 1);
  dispatch(key, 'pointerdown', { button: 0, clientX: xAt(1) });
  dispatch(key, 'pointermove', { clientX: xAt(1) + 80 });
  dispatch(key, 'pointerup', { clientX: xAt(1) + 80 });
  dispatch(key, 'keydown', { key: 'Delete' });
  dispatch(key, 'click', {});
  assert.deepEqual(ui.times('scale'), [0, 1, 2], 'the keys did not move and were not deleted');
  assert.equal(ui.pressedCount(), 0, 'a locked key cannot be selected');
  assert.match(ui.announcements.at(-1), /Scale is locked, so its keys cannot be selected/);
  ui.boxSelect(0.5, 2.3);
  assert.equal(ui.marker('scale', 1).getAttribute('aria-pressed'), 'false', 'a rectangle skips locked rows');
  const rebuilt = ui.build();
  rebuilt.sync(4, { force: true });
  assert.equal(rebuilt.rowsElement.querySelectorAll('.crucible-studio-keyrow').find(row => row.dataset.property === 'scale').dataset.locked, 'true', 'a new timeline for the same controller still has the lock');
  assert.equal(timelineLocksFor(ui.controller), timelineLocksFor(ui.controller));
});

test('a locked part locks its channels, and a channel lock is its own', () => {
  const locks = createTimelineLocks();
  const part = { kind: 'node', id: 'hero' };
  const channel = { kind: 'node', id: 'hero', property: 'scale' };
  assert.equal(locks.isLocked(channel), false);
  locks.toggleChannel(channel);
  assert.equal(locks.isLocked(channel), true);
  assert.equal(locks.isLocked({ ...channel, property: 'rotation' }), false);
  assert.equal(locks.toggleChannel(channel), false);
  locks.toggleGroup(part);
  assert.equal(locks.isLocked({ ...channel, property: 'rotation' }), true, 'every channel under a locked part');
  assert.notEqual(locks.signature(), '');
});

test('the eye on a part row writes the part visibility like the Scene list eye', () => {
  const ui = mountRows();
  const eye = ui.rows.rowsElement.querySelector('.crucible-studio-keyrow-eye');
  assert.equal(eye.getAttribute('aria-label'), 'Hide hero');
  eye.click();
  assert.equal(ui.controller.exportRecipe().nodes.find(node => node.id === 'hero').visible, false);
  ui.refresh();
  assert.equal(ui.rows.rowsElement.querySelector('.crucible-studio-keyrow-eye').getAttribute('aria-label'), 'Show hero');
  assert.equal(ui.rows.rowsElement.querySelectorAll('.crucible-studio-keyrow-eye').length, 1, 'channel rows leave the eye slot empty');
});

test('a part summary row follows its keys while they are dragged, and Escape puts it back', () => {
  const ui = mountRows();
  const summaryTimes = () => ui.rows.rowsElement.querySelectorAll('.crucible-studio-keygroup .crucible-studio-lane-key-merged').map(mark => Number(mark.dataset.time)).sort((first, second) => first - second);
  assert.deepEqual(summaryTimes(), [0, 1, 2]);
  const key = ui.marker('translation', 1);
  dispatch(key, 'pointerdown', { button: 0, clientX: xAt(1) });
  dispatch(key, 'pointermove', { clientX: xAt(1) + 50 });
  const during = summaryTimes();
  assert.equal(during.length, 4, 'the other channels still hold 1 s, so the dragged key shows as its own diamond');
  assert.ok(during.some(time => time > 1.4 && time < 1.6), 'a summary diamond sits near 1.5 s while the key is dragged');
  assert.deepEqual(ui.times('translation'), [0, 1, 2], 'the recipe has not changed before release');
  dispatch(document, 'keydown', { key: 'Escape' });
  assert.deepEqual(summaryTimes(), [0, 1, 2], 'cancelling restores the summary');
});
