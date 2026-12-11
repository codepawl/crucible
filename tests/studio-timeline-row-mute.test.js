// Issue 3963: the mute button in the fixed toggle column of an Animate timeline row writes `muted` on the motion track.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { createTimelineRows } from '../src/studio-timeline-rows.js';
import { timelineLocksFor } from '../src/studio-timeline-row-toggles.js';
import { dispatch, installStudioDom } from './support/studio-dom.mjs';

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

function mountRows(testContext) {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const documentReference = dom.document;
  const controller = createStudioController({
    scene: createAgentScene({
      format: 'crucible.scene', schemaVersion: 1,
      geometries: [{ id: 'cube', type: 'box' }],
      materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
      nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
      camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
      environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
    }),
    viewportWidth: 800, viewportHeight: 600,
  });
  controller.selectNode('hero');
  for (const time of [0, 1]) {
    controller.setMotionTime(time);
    controller.insertNodeKeyframe('hero');
  }
  controller.setMotionTime(0);
  const announcements = [];
  const rows = createTimelineRows({
    documentReference, createElement,
    createIcon: () => documentReference.createElement('span'),
    createIconButton: (iconName, label, options = {}) => createElement(documentReference, 'button', { type: 'button', ...options, dataset: { ...(options.dataset ?? {}), icon: iconName }, attributes: { ...(options.attributes ?? {}), 'aria-label': label } }),
    controller,
    announce: message => announcements.push(message instanceof Error ? message.message : String(message)),
    isDeleteKey: event => event.key === 'Delete',
  });
  rows.sync(4, { force: true });
  const mutedOf = property => Boolean(controller.exportRecipe().motion.tracks.find(track => track.property === property).muted);
  const muteButtons = () => rows.rowsElement.querySelectorAll('.crucible-studio-keyrow-mute');
  // Row order: part summary, then translation, rotation, scale.
  const click = button => {
    dispatch(button, 'click');
    rows.sync(4);
  };
  return { click, controller, rows, announcements, mutedOf, summaryMute: () => muteButtons()[0], channelMute: index => muteButtons()[index] };
}

test('a channel row mutes its own track, and undo and redo step it back and forth', testContext => {
  const ui = mountRows(testContext);
  const before = JSON.stringify(ui.controller.exportRecipe().motion.tracks.map(track => track.keyframes));
  ui.click(ui.channelMute(2));
  assert.deepEqual(['translation', 'rotation', 'scale'].map(ui.mutedOf), [false, true, false]);
  assert.equal(JSON.stringify(ui.controller.exportRecipe().motion.tracks.map(track => track.keyframes)), before);
  assert.equal(ui.channelMute(2).getAttribute('aria-pressed'), 'true');
  assert.match(ui.channelMute(2).getAttribute('aria-label'), /^Unmute /);
  assert.equal(ui.rows.rowsElement.querySelectorAll('.crucible-studio-keyrow').filter(row => row.dataset.muted === 'true').length, 1);
  ui.controller.undo();
  ui.rows.sync(4);
  assert.equal(ui.mutedOf('rotation'), false);
  ui.controller.redo();
  ui.rows.sync(4);
  assert.equal(ui.mutedOf('rotation'), true);
});

test('a part summary row mutes all its tracks and shows a mixed state', testContext => {
  const ui = mountRows(testContext);
  ui.click(ui.summaryMute());
  assert.deepEqual(['translation', 'rotation', 'scale'].map(ui.mutedOf), [true, true, true]);
  assert.equal(ui.summaryMute().getAttribute('aria-pressed'), 'true');
  ui.click(ui.channelMute(1));
  assert.equal(ui.summaryMute().getAttribute('aria-pressed'), 'mixed');
  ui.click(ui.summaryMute());
  assert.deepEqual(['translation', 'rotation', 'scale'].map(ui.mutedOf), [true, true, true]);
  ui.click(ui.summaryMute());
  assert.deepEqual(['translation', 'rotation', 'scale'].map(ui.mutedOf), [false, false, false]);
});

test('a locked row refuses the mute with the lock sentence and a locked part refuses its summary', testContext => {
  const ui = mountRows(testContext);
  const locks = timelineLocksFor(ui.controller);
  locks.toggleChannel({ kind: 'node', id: 'hero', property: 'scale' });
  ui.rows.sync(4, { force: true });
  ui.click(ui.channelMute(3));
  assert.equal(ui.mutedOf('scale'), false);
  assert.match(ui.announcements.at(-1), /is locked/);
  ui.click(ui.summaryMute());
  assert.deepEqual(['translation', 'rotation', 'scale'].map(ui.mutedOf), [false, false, false]);
  ui.click(ui.channelMute(1));
  assert.equal(ui.mutedOf('translation'), true);
});

test('the mute button wears a speaker icon, slashed when muted, and never the pause icon', testContext => {
  const ui = mountRows(testContext);
  assert.equal(ui.channelMute(1).dataset.icon, 'sound');
  ui.click(ui.channelMute(1));
  assert.equal(ui.channelMute(1).dataset.icon, 'mute');
  for (const button of [ui.summaryMute(), ui.channelMute(1), ui.channelMute(2)]) {
    assert.notEqual(button.dataset.icon, 'pause');
  }
});
