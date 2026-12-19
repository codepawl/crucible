import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initNavMenu } from '../src/site-nav-menu.js';

function fakeTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type) { listeners.delete(type); },
  };
}

function fakeMenu() {
  const summary = { focused: false, focus() { this.focused = true; } };
  const link = { closest: (selector) => (selector === 'a' ? link : null) };
  const menu = {
    ...fakeTarget(),
    open: true,
    summary,
    link,
    contains: (node) => node === menu || node === summary || node === link,
    querySelector: (selector) => (selector === 'summary' ? summary : null),
  };
  return menu;
}

function fakeRoot(menu) {
  return { ...fakeTarget(), querySelectorAll: () => [menu] };
}

test('the phone menu closes on a tap outside, on Escape and on picking a link', () => {
  const menu = fakeMenu();
  const root = fakeRoot(menu);
  const stop = initNavMenu(root);
  const outside = { closest: () => null };

  root.listeners.get('click')({ target: menu.summary });
  assert.equal(menu.open, true, 'a tap on the menu button must not close it');
  root.listeners.get('click')({ target: outside });
  assert.equal(menu.open, false);

  menu.open = true;
  root.listeners.get('keydown')({ key: 'Escape' });
  assert.equal(menu.open, false);
  assert.equal(menu.summary.focused, true, 'Escape returns focus to the menu button');

  menu.open = true;
  menu.listeners.get('click')({ currentTarget: menu, target: menu.link });
  assert.equal(menu.open, false);

  stop();
  assert.equal(root.listeners.size, 0);
  assert.equal(menu.listeners.size, 0);
});

test('a page with no menu gets a no-op cleanup', () => {
  const stop = initNavMenu({ querySelectorAll: () => [] });
  assert.equal(typeof stop, 'function');
  stop();
});

test('highlighted code lines sit inline so the newline between them adds no blank line', () => {
  const css = readFileSync(new URL('../src/site-chrome.css', import.meta.url), 'utf8');
  const rule = css.match(/\.themed \.code-line \{([^}]*)\}/)?.[1] ?? '';
  assert.doesNotMatch(rule, /display:\s*block/, 'a block .code-line plus the newline after it shows a blank line under every line in a pre-wrap block');
  assert.match(rule, /display:\s*inline-block/);
});
