import assert from 'node:assert/strict';
import test from 'node:test';

import { isScrubField, scrubbedValue } from '../src/studio-number-scrub.js';
import { createSnapStepField, degreesText, lengthText, parseDegrees } from '../src/studio-step-field.js';
import { dispatch, installStudioDom } from './support/studio-dom.mjs';

function buildField(testContext, name, { unit = 'm', start } = {}) {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const documentReference = dom.document;
  let stored = start;
  const commits = [];
  const field = createSnapStepField({
    documentReference,
    name,
    label: name,
    read: () => stored,
    readUnit: () => unit,
    commit: value => {
      stored = value;
      commits.push(value);
    },
  });
  const type = text => {
    field.input.value = text;
    dispatch(field.input, 'change');
  };
  return { field, commits, type, problem: field.element.children[2], dom };
}

test('the step texts carry their unit and degrees parse with a comma or a point', () => {
  assert.equal(lengthText(0.25, 'm'), '0.25 m');
  assert.equal(degreesText(15), '15°');
  assert.equal(parseDegrees('22,5'), 22.5);
  assert.equal(parseDegrees('abc'), null);
});

test('a move step field shows its length, takes a typed one and scrubs like the other length fields', testContext => {
  const { field, commits, type } = buildField(testContext, 'moveSnapStep', { start: 0.25 });
  assert.equal(field.input.value, '0.25 m');
  assert.equal(isScrubField(field.input), true);
  type('0.5');
  assert.deepEqual(commits, [0.5]);
  assert.equal(field.input.value, '0.5 m');
});

test('a rotate step field drags in whole degrees inside its bounds and refuses a value outside them', testContext => {
  const { field, commits, type, problem } = buildField(testContext, 'rotateSnapDegrees', { start: 15 });
  assert.equal(field.input.value, '15°');
  assert.equal(isScrubField(field.input), true);
  assert.deepEqual(scrubbedValue(field.input, 15, 20), { value: 35, decimals: 0 });
  assert.equal(scrubbedValue(field.input, 170, 40).value, 180, 'a drag stops at the largest step');
  type('500');
  assert.deepEqual(commits, []);
  assert.equal(problem.hidden, false);
  assert.match(problem.textContent, /from 0\.1° to 180°/);
  assert.equal(field.input.value, '15°', 'a refused value shows the step that was kept');
});

test('a name that is not a snap step is refused with what to pass instead', testContext => {
  assert.throws(() => buildField(testContext, 'panelWidth', { start: 1 }), /moveSnapStep or rotateSnapDegrees/);
});
