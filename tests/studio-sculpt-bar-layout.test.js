import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { createSculptBar, createSculptMode } from '../src/studio-sculpt-mode.js';
import { STUDIO_TRANSFORM_BAR_CSS } from '../src/studio-transform-bar.js';
import { dispatch, installStudioDom } from './support/studio-dom.mjs';

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  materials: [{ id: 'clay', color: [0.7, 0.55, 0.5] }],
  geometries: [{ id: 'shape', type: 'mesh', base: { type: 'sphere', segments: 12, rings: 8 } }],
  nodes: [{ id: 'hero', geometry: 'shape', material: 'clay' }],
  camera: { eye: [2.2, 2.0, 4.2], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
};

// The accessible name of every control the sculpt bar had before it became one row (the label of each, or its text).
const NAMES_BEFORE_THE_ONE_ROW_BAR = [
  'Draw', 'Draw Sharp', 'Clay', 'Clay Strips', 'Layer', 'Inflate', 'Blob', 'Crease', 'Pinch', 'Flatten', 'Scrape', 'Multiplane', 'Fill', 'Grab',
  'Snake Hook', 'Elastic', 'Thumb', 'Rotate', 'Pose', 'Nudge', 'Cloth', 'Clay Thumb', 'Boundary', 'Smooth', 'Slide Relax', 'Mask', 'Face Set', 'Color',
  'Sculpt brush radius', 'Sculpt brush strength', 'Sculpt brush falloff', 'Mirror sculpt strokes on X', 'Mirror sculpt strokes on Y',
  'Mirror sculpt strokes on Z', 'Radial symmetry axis', 'Fewer radial repeats', 'Radial repeat count', 'More radial repeats',
  'Sculpt colour brush colour', 'Boundary brush mode', 'Stroke options and brush presets', 'Done', 'Voxel remesh resolution', 'Voxel remesh sculpt mesh',
  'Multires level', 'Apply multires level', 'Toggle dynamic topology detail', 'Dyntopo detail size',
  'Refine tool: click or drag to add triangles where you point', 'Edge length to aim for when refining', 'Collapse short edges', 'Invert Mask',
  'Clear Mask', 'Smooth Mask', 'Hide Masked', 'Active face set ID', 'Show All Face Sets', 'Extract Active Face Set', 'Sculpt gesture shape',
  'Sculpt gesture action', 'Gesture takes front faces only', 'AI sculpt assist prompt', 'Send AI sculpt assist prompt', 'Add organic micro-detail',
  'Clean & retopo mesh', 'Sculpt stylized folds', 'Fix surface pinching', 'Dab spacing, percent of brush radius',
  'Stabilise strength, length of the rope', 'Auto-mask: limit a stroke to the connected part under the first dab',
  'Auto-mask: limit a stroke to the face set under the first dab', 'Brush preset', 'Preset menu: save, rename or delete', 'Preset name', 'Save',
  'Rename', 'Delete',
];

function mountBar(options = {}) {
  const controller = createStudioController({ scene: createAgentScene(RECIPE), viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const sculptMode = createSculptMode({ controller, announce: () => {}, getRenderer: () => ({}), updatePart: () => {} });
  const dom = installStudioDom();
  const panelHost = dom.document.createElement('div');
  const bar = createSculptBar({ documentReference: dom.document, sculptMode, panelHost, ...options });
  dom.document.body.append(bar.element);
  return { bar, sculptMode, dom, panelHost };
}

function controlNames(root) {
  const controls = root.descendants().filter(element => ['BUTTON', 'INPUT', 'SELECT'].includes(element.tagName));
  return controls.map(element => element.getAttribute('aria-label') || element.textContent.trim());
}

function sectionTitles(panel) {
  return panel.descendants().filter(element => element.className === 'crucible-studio-property-title').map(element => element.textContent);
}

test('the sculpt bar is one row of six groups and its CSS cannot wrap', () => {
  const { bar, dom } = mountBar();
  const rows = bar.element.descendants().filter(element => element.className === 'crucible-studio-sculpt-row');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].children.length, 6);
  assert.equal(bar.element.descendants().filter(element => element.dataset.sculptRow === 'true').length, 1);
  const css = dom.document.head.descendants().find(element => element.dataset.sculptBar).textContent;
  assert.match(css, /flex-direction: row;\s*flex-wrap: nowrap;/);
  // One 28 px control row plus 8 px padding and a 1 px border on each side is 46 px: 6 percent of a 768 px viewport.
  assert.match(css, /padding: \$?\{?8/);
  dom.uninstall();
});

test('the brush picker opens with five headings, moves with arrow keys, picks a brush and returns focus on Escape', () => {
  const { bar, sculptMode, dom } = mountBar();
  sculptMode.enter('hero');
  bar.sync();
  const button = bar.element.descendants().find(element => element.dataset.sculptBrushMenu === 'true');
  const menu = bar.element.descendants().find(element => element.getAttribute('role') === 'menu');
  assert.equal(menu.hidden, true);
  button.click();
  assert.equal(menu.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  const headings = menu.descendants().filter(element => element.className.includes('crucible-studio-sculpt-group-title')).map(element => element.textContent);
  assert.deepEqual(headings, ['Form', 'Surface', 'Deform', 'Mask & Refine', 'Paint']);
  const choices = menu.descendants().filter(element => element.dataset.sculptBrush);
  assert.ok(dom.document.activeElement === choices.find(choice => choice.dataset.sculptBrush === sculptMode.brush));
  dispatch(menu, 'keydown', { key: 'ArrowDown' });
  assert.ok(dom.document.activeElement === choices[1]);
  dispatch(menu, 'keydown', { key: 'End' });
  assert.ok(dom.document.activeElement === choices.at(-1));
  dispatch(menu, 'keydown', { key: 'Home' });
  assert.ok(dom.document.activeElement === choices[0]);
  choices.find(choice => choice.dataset.sculptBrush === 'clay').click();
  assert.equal(sculptMode.brush, 'clay');
  assert.equal(menu.hidden, true);
  assert.ok(dom.document.activeElement === button);
  button.click();
  dispatch(menu, 'keydown', { key: 'Escape' });
  assert.equal(menu.hidden, true);
  assert.ok(dom.document.activeElement === button);
  dom.uninstall();
});

test('the side panel has a section for each group of moved controls', () => {
  const { bar, panelHost, dom } = mountBar();
  assert.deepEqual(sectionTitles(panelHost), ['Brush', 'Topology', 'Mask', 'Filters', 'Face sets', 'Stroke', 'Gesture', 'Assist']);
  const inSection = (id, name) => {
    const section = panelHost.descendants().find(element => element.dataset.section === `sculpt-${id}`);
    return controlNames(section).includes(name);
  };
  assert.ok(inSection('topology', 'Voxel remesh resolution') && inSection('topology', 'Apply multires level') && inSection('topology', 'Toggle dynamic topology detail'));
  assert.ok(inSection('mask', 'Invert Mask') && inSection('mask', 'Hide Masked'));
  assert.ok(inSection('faceSets', 'Active face set ID') && inSection('faceSets', 'Extract Active Face Set'));
  assert.ok(inSection('stroke', 'Radial symmetry axis') && inSection('stroke', 'Stroke options and brush presets'));
  assert.ok(inSection('gesture', 'Sculpt gesture shape') && inSection('gesture', 'Gesture takes front faces only'));
  assert.ok(inSection('assist', 'Send AI sculpt assist prompt'));
  assert.equal(bar.element.descendants().some(element => element.dataset.sculptMask !== undefined || element.dataset.sculptRemesh !== undefined), false);
  dom.uninstall();
});

test('every control the bar had before is still reachable under the same accessible name', () => {
  const { bar, panelHost, dom } = mountBar();
  const available = new Set([...controlNames(bar.element), ...controlNames(panelHost)]);
  const missing = NAMES_BEFORE_THE_ONE_ROW_BAR.filter(name => !available.has(name));
  assert.deepEqual(missing, []);
  const labels = controlNames(bar.element).filter(name => name === 'Detail');
  assert.equal(labels.length, 0, 'no control is simply called Detail');
  dom.uninstall();
});

test('a folded section stays folded in the next bar that shares its memory', () => {
  const open = new Map();
  const groups = { isOpen: (id, openByDefault) => open.get(id) ?? openByDefault, setOpen: (id, value) => open.set(id, value) };
  const first = mountBar({ groups });
  const title = first.panelHost.descendants().find(element => element.className === 'crucible-studio-property-title' && element.textContent === 'Mask');
  title.click();
  assert.equal(open.get('sculpt.mask'), true);
  first.dom.uninstall();
  const second = mountBar({ groups });
  const mask = second.panelHost.descendants().find(element => element.dataset.section === 'sculpt-mask');
  assert.equal(mask.dataset.open, 'true');
  second.dom.uninstall();
});

test('leaving Sculpt puts back the tab that was open before when the user stayed on the sculpt tab', () => {
  const selected = [];
  let current = 'scene';
  const panelTab = { current: () => current, select: tab => { selected.push(tab); current = tab; } };
  const { bar, sculptMode, dom } = mountBar({ panelTab });
  sculptMode.enter('hero');
  bar.sync();
  assert.deepEqual(selected, ['node']);
  sculptMode.leave();
  bar.sync();
  assert.deepEqual(selected, ['node', 'scene']);
  dom.uninstall();
});

test('leaving Sculpt keeps the tab the user switched to while sculpting', () => {
  const selected = [];
  let current = 'scene';
  const panelTab = { current: () => current, select: tab => { selected.push(tab); current = tab; } };
  const { bar, sculptMode, dom } = mountBar({ panelTab });
  sculptMode.enter('hero');
  bar.sync();
  assert.equal(current, 'node');
  // User picks Material while sculpting; leaving Sculpt must not jump back to scene.
  current = 'material';
  sculptMode.leave();
  bar.sync();
  assert.equal(current, 'material');
  assert.deepEqual(selected, ['node']);
  dom.uninstall();
});

test('at 1024 px wide the status pill clears the second toolbar row when the shading switcher wraps', () => {
  const wrappedRule = STUDIO_TRANSFORM_BAR_CSS.match(/@media\s*\(max-width:\s*1120px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(wrappedRule, /\.crucible-studio-shading/);
  assert.match(wrappedRule, /\.crucible-studio-status[\s\S]*2 \* var\(--studio-transform-bar-height/);
});

test('assist preset buttons show a short label that fits and keep the full prompt as name and title', () => {
  const { panelHost } = mountBar();
  const presets = panelHost.descendants().filter(element => element.dataset.sculptAssistPreset);
  assert.equal(presets.length, 4);
  for (const button of presets) {
    const prompt = button.dataset.sculptAssistPreset;
    assert.equal(button.getAttribute('aria-label'), prompt);
    assert.equal(button.getAttribute('title'), prompt);
    assert.ok(button.textContent.length <= 14, `"${button.textContent}" is too long for the control column`);
    assert.notEqual(button.textContent, prompt);
  }
});
