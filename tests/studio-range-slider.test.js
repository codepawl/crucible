import assert from 'node:assert/strict';
import test from 'node:test';

import { attachRangeSliders, rangeProgress, syncRangeFill, trackRangeSlider } from '../src/studio-range-slider.js';
import { STUDIO_CSS } from '../src/studio-styles.js';

// A range input as small as the module needs: a value accessor on its prototype, like the browser's, and a style.
class FakeRangeInput {
  constructor({ min = '0', max = '100', value = '0' } = {}) {
    this.tagName = 'INPUT';
    this.type = 'range';
    this.min = min;
    this.max = max;
    this.storedValue = value;
    this.properties = new Map();
    this.style = { setProperty: (name, next) => this.properties.set(name, next) };
  }

  get value() {
    return this.storedValue;
  }

  set value(next) {
    this.storedValue = String(next);
  }

  get fill() {
    return this.properties.get('--studio-range-progress');
  }
}

test('progress runs from 0 at min to 1 at max and stays inside that span', () => {
  assert.equal(rangeProgress(new FakeRangeInput({ min: '0', max: '4', value: '1' })), 0.25);
  assert.equal(rangeProgress(new FakeRangeInput({ min: '-1', max: '1', value: '0' })), 0.5);
  assert.equal(rangeProgress(new FakeRangeInput({ min: '0', max: '1', value: '3' })), 1);
  assert.equal(rangeProgress(new FakeRangeInput({ min: '1', max: '1', value: '1' })), 0);
});

test('a tracked slider refreshes its fill when code sets its value', () => {
  const input = new FakeRangeInput({ min: '0', max: '2', value: '0' });
  trackRangeSlider(input);
  assert.equal(input.fill, '0');
  input.value = '1.5';
  assert.equal(input.value, '1.5');
  assert.equal(input.fill, '0.75');
  input.max = '3';
  syncRangeFill(input);
  assert.equal(input.fill, '0.5');
});

test('attaching tracks the sliders already under the root and refreshes a fill on input', () => {
  const input = new FakeRangeInput({ min: '0', max: '10', value: '5' });
  const listeners = new Map();
  const root = {
    querySelectorAll: selector => (selector === 'input[type="range"]' ? [input] : []),
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: type => listeners.delete(type),
  };
  const stop = attachRangeSliders(root);
  assert.equal(input.fill, '0.5');
  input.storedValue = '10';
  listeners.get('input')({ target: input });
  assert.equal(input.fill, '1');
  stop();
  assert.equal(listeners.has('input'), false);
});

test('every slider is drawn by Studio except the timeline scrub and the hue strip, which keep their own look', () => {
  assert.match(STUDIO_CSS, /:where\(input\[type="range"\]:not\(\.crucible-studio-picker-hue, \.crucible-studio-track input\)\)::-webkit-slider-thumb/);
  assert.match(STUDIO_CSS, /--studio-range-progress/);
  assert.doesNotMatch(STUDIO_CSS, /input\[type="range"\][^{]*\{[^}]*accent-color/);
});
