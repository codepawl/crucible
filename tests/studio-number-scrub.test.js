import assert from 'node:assert/strict';
import test from 'node:test';
import { NUMBER_SCRUB, attachNumberScrub, isScrubField, readScrubValue, scrubbedValue } from '../src/studio-number-scrub.js';
import { registeredStudioStyles } from '../src/studio-registry.js';
import { dispatch, installStudioDom } from './support/studio-dom.mjs';

function mountField(testContext, attributes) {
  const dom = installStudioDom();
  const root = dom.document.createElement('div');
  dom.container.append(root);
  const input = dom.document.createElement('input');
  Object.assign(input, attributes);
  input.getBoundingClientRect = () => ({ left: 100, right: 220, top: 0, bottom: 28, width: 120, height: 28 });
  root.append(input);
  const record = { changes: [], gestures: [] };
  input.addEventListener('change', () => record.changes.push(input.value));
  const stop = attachNumberScrub(root, {
    documentReference: dom.document,
    beginGesture: () => record.gestures.push('begin'),
    endGesture: () => record.gestures.push('end'),
  });
  testContext.after(() => {
    stop();
    dom.uninstall();
  });
  return { dom, input, record };
}

test('a field holds its number and its unit apart, and a scrub stays inside min and max on the step', () => {
  assert.deepEqual(readScrubValue('0.25 m'), { value: 0.25, before: '', after: ' m' });
  assert.deepEqual(readScrubValue('-3'), { value: -3, before: '', after: '' });
  assert.deepEqual(readScrubValue(''), { value: 0, before: '', after: '' });
  const field = { type: 'number', step: '0.05', min: '0', max: '1' };
  assert.deepEqual(scrubbedValue(field, 0.5, 3), { value: 0.65, decimals: 2 });
  assert.deepEqual(scrubbedValue(field, 0.5, 3, { fine: true }), { value: 0.515, decimals: 3 });
  assert.equal(scrubbedValue(field, 0.5, 100).value, 1);
  assert.equal(scrubbedValue(field, 0.5, -100).value, 0);
  assert.equal(isScrubField({ tagName: 'INPUT', type: 'number', dataset: {} }), true);
  assert.equal(isScrubField({ tagName: 'INPUT', type: 'text', dataset: { length: 'true' } }), true);
  assert.equal(isScrubField({ tagName: 'INPUT', type: 'text', dataset: {} }), false);
  assert.equal(isScrubField({ tagName: 'INPUT', type: 'number', disabled: true, dataset: {} }), false);
});

test('a press and drag slides the value as one gesture, and a plain click goes into the text', testContext => {
  const ui = mountField(testContext, { type: 'number', step: '1', min: '0', max: '64', value: '16' });
  const down = dispatch(ui.input, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 160, pointerId: 1 });
  assert.equal(down.defaultPrevented, true, 'the press does not put the caret in yet');
  dispatch(ui.input, 'pointermove', { clientX: 161 });
  assert.deepEqual(ui.record.changes, [], 'a wobble under the threshold is still a click');
  dispatch(ui.input, 'pointermove', { clientX: 165 });
  dispatch(ui.input, 'pointermove', { clientX: 170 });
  dispatch(ui.input, 'pointerup', { clientX: 170 });
  assert.deepEqual(ui.record.changes, ['21', '26']);
  assert.deepEqual(ui.record.gestures, ['begin', 'end']);

  let focused = false;
  ui.input.focus = () => {
    focused = true;
  };
  dispatch(ui.input, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 160, pointerId: 1 });
  dispatch(ui.input, 'pointerup', { clientX: 160 });
  assert.equal(focused, true);
  assert.deepEqual(ui.record.changes, ['21', '26'], 'a click changes nothing');
});

test('a click on either end steps the value once, and a length keeps its unit', testContext => {
  const ui = mountField(testContext, { type: 'text', value: '0.25 m' });
  ui.input.dataset.length = 'true';
  dispatch(ui.input, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 100 + NUMBER_SCRUB.arrowZone - 2, pointerId: 1 });
  dispatch(ui.input, 'pointerup', { clientX: 100 + NUMBER_SCRUB.arrowZone - 2 });
  assert.equal(ui.input.value, '0.24 m');
  dispatch(ui.input, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 218, pointerId: 1 });
  dispatch(ui.input, 'pointerup', { clientX: 218 });
  assert.equal(ui.input.value, '0.25 m');
  assert.deepEqual(ui.record.gestures, [], 'a single step needs no gesture');
});

test('the arrow under a resting pointer is marked as a button, and the mark clears off the arrows and off the field', testContext => {
  const ui = mountField(testContext, { type: 'number', step: '1', value: '3' });
  dispatch(ui.input, 'pointermove', { clientX: 100 + NUMBER_SCRUB.arrowZone - 2 });
  assert.equal(ui.input.dataset.scrubArrow, 'start');
  dispatch(ui.input, 'pointermove', { clientX: 218 });
  assert.equal(ui.input.dataset.scrubArrow, 'end');
  dispatch(ui.input, 'pointermove', { clientX: 160 });
  assert.equal(ui.input.dataset.scrubArrow, undefined, 'the middle of the field drags, so it is not a button');
  dispatch(ui.input, 'pointermove', { clientX: 218 });
  dispatch(ui.input, 'pointerout', {});
  assert.equal(ui.input.dataset.scrubArrow, undefined);
});

test('a field being typed in keeps the pointer, and the arrows are drawn only on a resting, unfocused field', testContext => {
  const ui = mountField(testContext, { type: 'number', step: '1', value: '3' });
  ui.dom.document.activeElement = ui.input;
  const down = dispatch(ui.input, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 160, pointerId: 1 });
  assert.equal(down.defaultPrevented, false);
  const styles = registeredStudioStyles();
  assert.match(styles, /:not\(:focus, :disabled, \[readonly\]\):hover/);
  assert.match(styles, /cursor: ew-resize/);
});
