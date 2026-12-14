import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createNameRow, nameIsCutShort } from '../src/studio-name-row.js';
import { STUDIO_PROPERTY_PANELS_CSS } from '../src/studio-property-panels-styles.js';

function fakeElement(tagName, properties = {}, ...children) {
  return { tagName, className: properties.className ?? '', children, ...properties };
}
const makeElement = (documentReference, tagName, properties, ...children) => fakeElement(tagName, properties, ...children);

function buildRow(nameInput = { scrollWidth: 50, clientWidth: 100, value: 'Cube' }) {
  const described = [];
  const tooltip = { describe: (target, read) => described.push({ target, read }) };
  const buttons = ['eye', 'frame', 'duplicate', 'delete'].map(name => ({ name }));
  const row = createNameRow({ documentReference: {}, createElement: makeElement, tooltip, nameInput, actionButtons: buttons });
  return { row, described, buttons, nameInput };
}

test('the name field sits alone on its line and the four buttons share one group beneath it', () => {
  const { row, buttons, nameInput } = buildRow();
  assert.equal(row.className, 'crucible-studio-name-row');
  assert.equal(row.children.length, 2);
  assert.equal(row.children[0], nameInput);
  const actions = row.children[1];
  assert.equal(actions.className, 'crucible-studio-name-actions');
  assert.deepEqual(actions.children, buttons);
});

test('the name row is a one-column grid and the actions are four equal columns on the 4 px scale', () => {
  assert.match(STUDIO_PROPERTY_PANELS_CSS, /\.crucible-studio-name-row \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\);[^}]*gap: 8px;/);
  assert.match(STUDIO_PROPERTY_PANELS_CSS, /\.crucible-studio-name-actions \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);[^}]*gap: 4px;/);
  assert.doesNotMatch(STUDIO_PROPERTY_PANELS_CSS, /\.crucible-studio-name-row \{[^}]*flex-wrap/);
});

test('the full name is offered to the Studio tooltip only when the field cuts it short', () => {
  const { described, nameInput } = buildRow();
  assert.equal(described.length, 1);
  assert.equal(described[0].target, nameInput);
  assert.equal(described[0].read(), null);
  nameInput.scrollWidth = 279;
  nameInput.clientWidth = 176;
  nameInput.value = 'A very long part name';
  assert.equal(nameIsCutShort(nameInput), true);
  assert.deepEqual(described[0].read(), { name: 'A very long part name' });
});
