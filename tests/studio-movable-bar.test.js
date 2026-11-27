import assert from 'node:assert/strict';
import test from 'node:test';
import { createBarCustomizer } from '../src/studio-bar-customize.js';
import { makeBarMovable, reclampBars } from '../src/studio-movable-bar.js';
import { FakeDocument, dispatch } from './support/studio-dom.mjs';

const BOUNDS = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
const BAR_SIZE = { width: 100, height: 40 };
const HOME = { left: 100, top: 50 };

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

// A bar whose box follows its `translate` the way a browser's does: home plus the offset.
function mountBar({ storage = memoryStorage(), bounds = { ...BOUNDS } } = {}) {
  const documentReference = new FakeDocument();
  const boundsElement = documentReference.createElement('div');
  boundsElement.box = bounds;
  const bar = documentReference.createElement('div');
  bar.getBoundingClientRect = () => {
    const [x = 0, y = 0] = (bar.style.translate ?? '').split(' ').map(part => Number.parseFloat(part) || 0);
    return { left: HOME.left + x, top: HOME.top + y, width: BAR_SIZE.width, height: BAR_SIZE.height, right: HOME.left + x + BAR_SIZE.width, bottom: HOME.top + y + BAR_SIZE.height };
  };
  documentReference.body.append(boundsElement);
  boundsElement.append(bar);
  const movable = makeBarMovable({ bar, bounds: boundsElement, key: 'test', label: 'the test bar', documentReference, storage });
  return { documentReference, boundsElement, bar, movable, storage, grip: movable.grip };
}

function dragBy(grip, deltaX, deltaY) {
  dispatch(grip, 'pointerdown', { clientX: 300, clientY: 300 });
  dispatch(grip, 'pointermove', { clientX: 300 + deltaX, clientY: 300 + deltaY });
  dispatch(grip, 'pointerup', { clientX: 300 + deltaX, clientY: 300 + deltaY });
}

test('a movable bar gets a labelled grip with two rows of three dots as its first child', () => {
  const { bar, grip } = mountBar();
  assert.equal(bar.children[0], grip);
  assert.equal(grip.getAttribute('aria-label'), 'Move the test bar');
  assert.equal(grip.getAttribute('role'), 'button');
  assert.equal(grip.children.length, 6);
  assert.equal(bar.dataset.moved, 'false');
});

test('dragging the grip moves the bar by the pointer distance and remembers it only when the pointer lets go', () => {
  const { bar, grip, movable, storage } = mountBar();
  dispatch(grip, 'pointerdown', { clientX: 300, clientY: 300 });
  assert.equal(bar.dataset.dragging, 'true');
  dispatch(grip, 'pointermove', { clientX: 340, clientY: 330 });
  assert.deepEqual(movable.offset, { x: 40, y: 30 });
  assert.equal(bar.style.translate, '40px 30px');
  assert.equal(storage.values.size, 0, 'nothing is saved mid-drag');
  dispatch(grip, 'pointerup', { clientX: 340, clientY: 330 });
  assert.equal(bar.dataset.dragging, undefined);
  assert.equal(bar.dataset.moved, 'true');
  assert.deepEqual(JSON.parse(storage.values.get('crucible.studio.bar.test')), { x: 40, y: 30 });
});

test('a drag cannot take the bar out of its bounds on any side', () => {
  const { grip, movable } = mountBar();
  dragBy(grip, -5000, -5000);
  assert.deepEqual(movable.offset, { x: -HOME.left, y: -HOME.top });
  dragBy(grip, 5000, 5000);
  assert.deepEqual(movable.offset, { x: BOUNDS.width - BAR_SIZE.width - HOME.left, y: BOUNDS.height - BAR_SIZE.height - HOME.top });
});

test('a pointer that is not the dragging one, or a right button, does nothing', () => {
  const { grip, movable } = mountBar();
  dispatch(grip, 'pointerdown', { button: 2, clientX: 300, clientY: 300 });
  dispatch(grip, 'pointermove', { clientX: 340, clientY: 340 });
  assert.deepEqual(movable.offset, { x: 0, y: 0 });
  dispatch(grip, 'pointerdown', { pointerId: 1, clientX: 300, clientY: 300 });
  dispatch(grip, 'pointermove', { pointerId: 2, clientX: 340, clientY: 340 });
  assert.deepEqual(movable.offset, { x: 0, y: 0 });
});

test('a bar moved in an earlier visit starts where it was left', () => {
  const storage = memoryStorage({ 'crucible.studio.bar.test': JSON.stringify({ x: 12, y: -8 }) });
  const { bar, movable } = mountBar({ storage });
  assert.deepEqual(movable.offset, { x: 12, y: -8 });
  assert.equal(bar.style.translate, '12px -8px');
  assert.equal(bar.dataset.moved, 'true');
});

test('a damaged saved position leaves the bar at home', () => {
  for (const damaged of ['not json', '{"x":"a","y":1}', 'null']) {
    const { movable } = mountBar({ storage: memoryStorage({ 'crucible.studio.bar.test': damaged }) });
    assert.deepEqual(movable.offset, { x: 0, y: 0 }, damaged);
  }
});

test('a double click on the grip puts the bar home and forgets the position', () => {
  const { bar, grip, movable, storage } = mountBar();
  dragBy(grip, 60, 20);
  assert.equal(storage.values.size, 1);
  const event = dispatch(grip, 'dblclick');
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(movable.offset, { x: 0, y: 0 });
  assert.equal(bar.style.translate, '');
  assert.equal(bar.dataset.moved, 'false');
  assert.equal(storage.values.size, 0);
});

test('arrow keys on the grip nudge the bar 8 pixels, Shift 32, and stay off the page shortcuts', () => {
  const { grip, movable, storage } = mountBar();
  let reachedPage = false;
  grip.parentNode.addEventListener('keydown', () => { reachedPage = true; });
  const arrow = dispatch(grip, 'keydown', { key: 'ArrowRight' });
  assert.equal(arrow.defaultPrevented, true);
  assert.deepEqual(movable.offset, { x: 8, y: 0 });
  dispatch(grip, 'keydown', { key: 'ArrowDown', shiftKey: true });
  assert.deepEqual(movable.offset, { x: 8, y: 32 });
  dispatch(grip, 'keydown', { key: 'ArrowLeft' });
  dispatch(grip, 'keydown', { key: 'ArrowUp' });
  assert.deepEqual(movable.offset, { x: 0, y: 24 });
  assert.deepEqual(JSON.parse(storage.values.get('crucible.studio.bar.test')), { x: 0, y: 24 });
  assert.equal(reachedPage, false);
  const other = dispatch(grip, 'keydown', { key: 'a' });
  assert.equal(other.defaultPrevented, false, 'a letter is not the grip\'s');
});

test('arrow nudges stop at the edge of the bounds', () => {
  const { grip, movable } = mountBar();
  for (let press = 0; press < 10; press += 1) dispatch(grip, 'keydown', { key: 'ArrowLeft', shiftKey: true });
  assert.equal(movable.offset.x, -HOME.left);
});

test('when the bounds shrink the bar is pulled back inside, and the saved position is kept for the larger size', () => {
  const bounds = { ...BOUNDS };
  const { boundsElement, bar, grip, movable, storage } = mountBar({ bounds });
  dragBy(grip, 600, 0);
  const saved = storage.values.get('crucible.studio.bar.test');
  assert.deepEqual(movable.offset, { x: 600, y: 0 });
  boundsElement.box = { left: 0, top: 0, width: 400, height: 600, right: 400, bottom: 600 };
  reclampBars(boundsElement);
  assert.equal(movable.offset.x, 400 - BAR_SIZE.width - HOME.left);
  assert.equal(bar.getBoundingClientRect().right <= 400, true);
  assert.equal(storage.values.get('crucible.studio.bar.test'), saved, 'a resize does not overwrite what the person chose');
});

test('a disposed bar is no longer reclamped', () => {
  const { boundsElement, grip, movable } = mountBar();
  dragBy(grip, 600, 0);
  movable.dispose();
  boundsElement.box = { left: 0, top: 0, width: 300, height: 300, right: 300, bottom: 300 };
  reclampBars(boundsElement);
  assert.equal(movable.offset.x, 600);
});

test('a bar that is not drawn keeps its saved offset until it has a size', () => {
  const storage = memoryStorage({ 'crucible.studio.bar.test': JSON.stringify({ x: 30, y: 30 }) });
  const { bar, movable } = mountBar({ storage });
  const drawn = bar.getBoundingClientRect;
  bar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 });
  movable.reclamp();
  assert.deepEqual(movable.offset, { x: 30, y: 30 });
  bar.getBoundingClientRect = drawn;
  movable.reclamp();
  assert.deepEqual(movable.offset, { x: 30, y: 30 });
});

// The customizer needs an icon button; this stands in for the Studio's own.
function iconButton(documentReference, iconName, label, properties = {}) {
  const button = documentReference.createElement('button');
  button.setAttribute('aria-label', label);
  Object.assign(button.dataset, properties.dataset);
  return button;
}

function mountCustomizer(storage) {
  const documentReference = new FakeDocument();
  const bar = documentReference.createElement('div');
  documentReference.body.append(bar);
  const group = documentReference.createElement('div');
  const buttons = ['Move', 'Rotate', 'Scale'].map(label => {
    const button = iconButton(documentReference, 'x', label);
    group.append(button);
    return button;
  });
  bar.append(group);
  const items = buttons.map((element, index) => ({ id: `Tools:${index}`, label: element.getAttribute('aria-label'), element }));
  const customizer = createBarCustomizer({ documentReference, bar, items, key: 'test', storage, createIconButton: iconButton });
  const checkbox = id => customizer.panel.descendants().find(element => element.dataset.barItem === id);
  return { documentReference, bar, group, buttons, customizer, checkbox };
}

test('the customize list hides a tool when its box is cleared and remembers the choice', () => {
  const storage = memoryStorage();
  const { buttons, customizer, checkbox, group } = mountCustomizer(storage);
  assert.equal(customizer.panel.hidden, true);
  customizer.button.click();
  assert.equal(customizer.panel.hidden, false);
  checkbox('Tools:1').checked = false;
  dispatch(checkbox('Tools:1'), 'change');
  assert.equal(buttons[1].dataset.barHidden, 'true');
  assert.equal(buttons[0].dataset.barHidden, 'false');
  assert.deepEqual(JSON.parse(storage.values.get('crucible.studio.bar-items.test')), ['Tools:1']);
  assert.equal(group.dataset.barEmpty, 'false');
});

test('a later visit starts with the same tools hidden, and Show all brings them back', () => {
  const storage = memoryStorage({ 'crucible.studio.bar-items.test': JSON.stringify(['Tools:0', 'Tools:2', 'Gone:9']) });
  const { buttons, customizer, checkbox, group } = mountCustomizer(storage);
  assert.deepEqual([...customizer.hiddenIds].sort(), ['Tools:0', 'Tools:2'], 'an id that no longer exists is dropped');
  assert.equal(checkbox('Tools:0').checked, false);
  assert.equal(checkbox('Tools:1').checked, true);
  assert.equal(buttons[2].dataset.barHidden, 'true');
  const showAll = customizer.panel.descendants().find(element => element.className === 'crucible-studio-bar-options-reset');
  showAll.click();
  assert.equal(customizer.hiddenIds.size, 0);
  assert.equal(buttons.every(button => button.dataset.barHidden === 'false'), true);
  assert.equal(storage.values.size, 0, 'nothing is kept once everything shows');
  assert.equal(group.dataset.barEmpty, 'false');
});

test('a group with every tool hidden is marked empty so its gap goes too', () => {
  const { checkbox, group } = mountCustomizer(memoryStorage());
  for (const id of ['Tools:0', 'Tools:1', 'Tools:2']) {
    checkbox(id).checked = false;
    dispatch(checkbox(id), 'change');
  }
  assert.equal(group.dataset.barEmpty, 'true');
});

test('Esc closes the customize list', () => {
  const { customizer, documentReference } = mountCustomizer(memoryStorage());
  documentReference.body.append(customizer.button);
  customizer.setOpen(true);
  dispatch(customizer.panel, 'keydown', { key: 'Escape' });
  assert.equal(customizer.panel.hidden, true);
  assert.equal(customizer.button.getAttribute('aria-expanded'), 'false');
});
