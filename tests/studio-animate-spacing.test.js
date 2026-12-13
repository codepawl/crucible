import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { registeredStudioStyles } from '../src/studio-registry.js';

const registeredBefore = registeredStudioStyles();
await import('../src/studio-timeline-dock-styles.js');
await import('../src/studio-timeline-rows-styles.js');
const ANIMATE_CSS = registeredStudioStyles().slice(registeredBefore.length);

const SPACING_PROPERTY = /^(padding|margin|gap|row-gap|column-gap|inset)(-|$)/;
// Hairlines and drawing internals that are not spacing between controls.
const ALLOWED_RAW_DECLARATIONS = new Set([
  'padding: 0',
  'margin: 0',
]);

function animateSheets() {
  return [ANIMATE_CSS];
}

function declarationsOf(sheet) {
  const found = [];
  for (const match of sheet.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)) found.push({ property: match[1], value: match[2].trim() });
  return found;
}

function rawPixelSpacing(sheet) {
  return declarationsOf(sheet)
    .filter(({ property }) => SPACING_PROPERTY.test(property))
    .filter(({ property, value }) => !property.startsWith('--') && /\d+(\.\d+)?px/.test(value.replace(/var\(--studio-[a-z0-9-]+(,[^)]*)?\)/g, '')))
    .filter(({ property, value }) => !ALLOWED_RAW_DECLARATIONS.has(`${property}: ${value}`));
}

test('the dock and row style sheets use spacing tokens, never raw pixels, for padding, margin, gap and inset', () => {
  const sheets = animateSheets();
  assert.ok(ANIMATE_CSS.includes('crucible-studio-timeline-header') && ANIMATE_CSS.includes('crucible-studio-keyrow'), 'both Animate style sheets are registered');
  const offenders = sheets.flatMap(rawPixelSpacing).map(({ property, value }) => `${property}: ${value}`);
  const allowedDrawingInternals = offenders.filter(entry => /lane-inset|inset-block-start: 2px|inset-inline-start: 4px|inset-block: 0|\+ 42px|\+ 24px/.test(entry));
  assert.deepEqual(offenders.filter(entry => !allowedDrawingInternals.includes(entry)), []);
});

test('the dock pins one value per kind of edge', () => {
  const css = animateSheets().join('\n');
  const escape = selector => selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = selector => [...css.matchAll(new RegExp(`(?:^|\\n)${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map(match => match[1]).join('\n');
  assert.match(rule('.crucible-studio-timeline-header'), /padding: var\(--studio-space-8\);/, 'dock header pads 8 on every side');
  assert.match(rule('.crucible-studio-timeline-header'), /gap: var\(--studio-space-12\);/, 'groups sit 12 apart');
  assert.match(css, /\.crucible-studio-timeline-dock \.crucible-studio-keyeditor \{ flex: none; padding: 0 var\(--studio-space-8\) var\(--studio-space-8\); \}/);
  assert.match(css, /margin: 0 var\(--studio-space-8\) var\(--studio-space-8\);/, 'the drawer sits 8 in from the dock edge');
  assert.match(rule('.crucible-studio-ruler-corner'), /padding-inline: var\(--studio-space-8\);/);
  assert.match(rule('.crucible-studio-keyrow-title'), /padding-inline: var\(--studio-space-8\);/);
  assert.match(css, /block-size: 28px;\n  min-block-size: 28px;\n  border-radius: var\(--studio-radius-control\);/, 'header controls are 28 tall');
  assert.match(css, /padding-inline: var\(--studio-space-12\);\n  gap: var\(--studio-space-4\);\n  border: 1px solid/, 'text buttons pad 12 at the side');
  assert.match(css, /\.crucible-studio-keyfield \{ display: flex; align-items: center; gap: var\(--studio-space-4\); \}/, 'a label sits 4 from its control');
  assert.match(rule('.crucible-studio-keyeditor'), /gap: var\(--studio-space-12\);/, 'key fields sit 12 apart');
});

test('the lane table sits 8 in from the dock, the buttons keep icons when narrow and the track insets are equal', async () => {
  const css = animateSheets().join('\n');
  assert.match(css, /margin: 0 var\(--studio-space-8\) var\(--studio-space-8\);\n  border-radius: var\(--studio-radius-control\);\n  overflow: auto;\n  scrollbar-gutter: stable;/, 'lanes are 8 in from left, right and bottom');
  assert.match(css, /@container \(max-width: 1120px\) \{[^@]*quiet > span \{ display: none; \}/, 'the three buttons go icon-only before they would be clipped');
  assert.match(css, /margin-inline-start: calc\(var\(--studio-space-4\) - var\(--studio-space-12\)\)/, 'Settings, Editors and Motion & Constraints are one group, 4 apart');
  const { SCRUB_THUMB_WIDTH } = await import('../src/studio-timeline-keys.js');
  assert.equal(SCRUB_THUMB_WIDTH / 2, 8, 'the track starts and ends 8 from the lane box');
  const { clampDockHeight } = await import('../src/studio-timeline-dock.js');
  assert.equal(clampDockHeight(100, 768, 700), 184, 'the dock never drops below the transport row, key editor, ruler and two lane rows');
});

test('the shading switcher drops below the transform bar where the two would overlap', async () => {
  const { STUDIO_TRANSFORM_BAR_CSS } = await import('../src/studio-transform-bar.js');
  assert.match(STUDIO_TRANSFORM_BAR_CSS, /@media \(max-width: 1320px\)/);
  assert.match(STUDIO_TRANSFORM_BAR_CSS, /@media \(max-width: 1120px\) \{[^@]*crucible-studio-shading \{\n    inset-block-start: calc\(var\(--studio-edge\) \+ var\(--studio-transform-bar-height, 42px\) \+ var\(--studio-space-8\)\);/);
});
