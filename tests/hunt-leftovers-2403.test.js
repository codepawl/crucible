import test from 'node:test';
import assert from 'node:assert/strict';
import { mountButton } from '../src/site-controls.js';

test('mountButton does not attach duplicate click listeners when called repeatedly on the same button', () => {
  const listeners = new Map();
  const classNames = new Set();
  const attributes = new Map();
  const buttonElement = {
    textContent: 'Copy',
    type: '',
    classList: { add: name => classNames.add(name) },
    setAttribute: (name, value) => attributes.set(name, value),
    replaceChildren() {},
    addEventListener(type, listener) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
  };
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ textContent: '' }) };
  try {
    let clicks = 0;
    mountButton(buttonElement, { onClick: () => { clicks += 1; } });
    mountButton(buttonElement, { label: 'Copy code', onClick: () => { clicks += 1; } });
    assert.equal((listeners.get('click') ?? []).length, 1);
    for (const listener of listeners.get('click')) listener();
    assert.equal(clicks, 1);
  } finally {
    globalThis.document = originalDocument;
  }
});
