import assert from 'node:assert/strict';
import test from 'node:test';
import { placePopoverVertically } from '../src/studio-popover-placement.js';

const railButtonNearFoot = { top: 547, bottom: 579 };

test('a menu beside a low rail button grows upward and is capped to the room above its foot', () => {
  const placement = placePopoverVertically({ anchorRect: railButtonNearFoot, beside: true, viewportHeight: 950 });
  assert.equal(placement.opensUpward, true);
  assert.equal(placement.bottom, 950 - 579 - 8);
  assert.equal(placement.maxHeight, 950 - placement.bottom - 8);
  assert.ok(placement.maxHeight < 934, 'a 934 px tall menu must be shorter than the room, so it scrolls');
});

test('the top of a capped menu never goes above the window margin at any window height', () => {
  for (const viewportHeight of [950, 720, 600, 400]) {
    const placement = placePopoverVertically({ anchorRect: { top: viewportHeight - 100, bottom: viewportHeight - 68 }, beside: true, viewportHeight });
    const menuTop = viewportHeight - placement.bottom - placement.maxHeight;
    assert.ok(menuTop >= 8, `window ${viewportHeight}: menu top ${menuTop}`);
    assert.ok(placement.bottom >= 8);
  }
});

test('a menu opening downward is clamped inside the window and capped to the room below it', () => {
  const placement = placePopoverVertically({ anchorRect: { top: 10, bottom: 40 }, beside: false, viewportHeight: 600 });
  assert.equal(placement.opensUpward, false);
  assert.equal(placement.top, 54);
  assert.equal(placement.maxHeight, 600 - 54 - 8);
  const low = placePopoverVertically({ anchorRect: { top: 500, bottom: 530 }, beside: false, viewportHeight: 600 });
  assert.equal(low.top, 300);
  assert.equal(low.maxHeight, 292);
});

test('a menu beside a high button hangs from its top, never above the margin', () => {
  const placement = placePopoverVertically({ anchorRect: { top: 2, bottom: 34 }, beside: true, viewportHeight: 800 });
  assert.equal(placement.top, 8);
  assert.equal(placement.maxHeight, 800 - 16);
});

test('the Studio places every menu through the shared function and lets a tall one scroll', async () => {
  const { readFile } = await import('node:fs/promises');
  const studioSource = await readFile(new URL('../src/studio.js', import.meta.url), 'utf8');
  const stylesSource = await readFile(new URL('../src/studio-styles.js', import.meta.url), 'utf8');
  assert.match(studioSource, /placePopoverVertically\(/);
  assert.match(studioSource, /style\.maxHeight/);
  assert.match(stylesSource, /\.crucible-studio-popover \{[^}]*overflow-y: auto/);
});
