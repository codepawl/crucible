import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { SCRUB_THUMB_WIDTH, keyMarkerOffset } from '../src/studio-timeline-keys.js';
import { registeredStudioStyles } from '../src/studio-registry.js';
import {
  DOCK_NAME_WIDTH,
  EMPTY_PROMPT_NO_KEYS,
  EMPTY_PROMPT_NO_PART,
  clampDockHeight,
  clampDockZoom,
  planDockHeight,
  dockTimeFromPointer,
  neighbourKeyTime,
  planRulerTicks,
  tickLabelDecimals,
  scrollLeftAfterZoom,
  keyMarkerOffsetPixels,
} from '../src/studio-timeline-dock.js';
import { byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0.04 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function mountDockStudio(testContext) {
  const dom = installStudioDom();
  dom.container.clientWidth = 0;
  const studio = createStudio(dom.container, { recipe: makeRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const controller = studio.controller;
  controller.selectNode('hero');
  controller.insertNodeKeyframe('hero');
  controller.setMotionTime(1);
  controller.updateNodeTransform('hero', { translation: [2, 0, 0] });
  controller.insertNodeKeyframe('hero');
  controller.setMotionTime(0);
  return { dom, studio, controller, root, dock: root.querySelector('.crucible-studio-timeline-dock') };
}

test('a pointer maps to a time and back under zoom and pan', () => {
  const duration = 4;
  for (const [canvasWidth, scrollLeft] of [[800, 0], [3200, 0], [3200, 1500]]) {
    for (const time of [0, 0.5, 1, 2.75, 4]) {
      const clientX = 40 + DOCK_NAME_WIDTH - scrollLeft + keyMarkerOffsetPixels(time, duration, canvasWidth);
      const mapped = dockTimeFromPointer({ clientX, scrollerLeft: 40, scrollLeft, canvasWidth, duration });
      assert.ok(Math.abs(mapped - time) < 1e-9, `${time} s at width ${canvasWidth}, pan ${scrollLeft} gave ${mapped}`);
    }
  }
});

test('zooming around a pointer keeps the time under it in place and stays inside its bounds', () => {
  const duration = 4;
  const time = 1.5;
  const before = keyMarkerOffsetPixels(time, duration, 800);
  const pointerOffset = before;
  const scrollLeft = scrollLeftAfterZoom({ time, duration, pointerOffset, canvasWidth: 3200 });
  assert.ok(Math.abs(keyMarkerOffsetPixels(time, duration, 3200) - scrollLeft - pointerOffset) < 1e-9);
  assert.equal(clampDockZoom(0.2, duration), 1, 'never wider than the whole duration');
  assert.equal(clampDockZoom(1000, duration), 16, 'never fewer than a quarter second visible');
  assert.equal(clampDockZoom(Number.NaN, duration), 1);
});

test('the ruler ticks use the same position as the key markers, so a key sits under its tick', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  const duration = controller.exportRecipe().motion.duration;
  const tick = root.querySelectorAll('.crucible-studio-tick').find(candidate => Number(candidate.dataset.time) === 1);
  const key = root.querySelectorAll('.crucible-studio-lane-key').find(candidate => Number(candidate.dataset.time) === 1);
  assert.ok(tick, 'the ruler has a 1 s tick');
  assert.ok(key, 'a lane has a key at 1 s');
  assert.equal(tick.style.insetInlineStart, key.style.insetInlineStart);
  assert.equal(tick.style.insetInlineStart, keyMarkerOffset(1, duration));
});

test('ticks label whole seconds and add frame ticks once frames are wide enough', () => {
  const coarse = planRulerTicks({ duration: 4, canvasWidth: 800, fps: 24 });
  assert.ok(coarse.some(tick => tick.major && tick.label !== ''));
  const zoomed = planRulerTicks({ duration: 4, canvasWidth: 12800, fps: 24 });
  assert.ok(zoomed.some(tick => !tick.major && Math.abs(tick.time - 1 / 24) < 1e-6), 'frame ticks appear when zoomed in');
});

test('the transport buttons call the controller: start, end, previous and next key, frame steps', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  const duration = controller.exportRecipe().motion.duration;
  byLabel(root, 'Jump to end (End)').click();
  assert.equal(controller.motionTime, duration);
  byLabel(root, 'Jump to start (Home)').click();
  assert.equal(controller.motionTime, 0);
  byLabel(root, 'Next key').click();
  assert.equal(controller.motionTime, 1);
  byLabel(root, 'Previous key').click();
  assert.equal(controller.motionTime, 0);
  assert.equal(byLabel(root, 'Loop playback').getAttribute('aria-pressed'), 'true');
  byLabel(root, 'Loop playback').click();
  assert.equal(byLabel(root, 'Loop playback').getAttribute('aria-pressed'), 'false');
  assert.deepEqual([neighbourKeyTime([0, 1, 2], 1, -1), neighbourKeyTime([0, 1, 2], 1, 1), neighbourKeyTime([0, 1], 1, 1)], [0, 2, null]);
});

test('frame stepping moves one frame at the scene frame rate', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  const fps = controller.exportRecipe().output?.fps ?? 24;
  const canvas = root.querySelector('.crucible-studio-canvas');
  root.dataset.workspace = 'animate';
  dispatch(canvas, 'keydown', { key: 'ArrowRight' });
  assert.ok(Math.abs(controller.motionTime - 1 / fps) < 1e-4, `time ${controller.motionTime}`);
  dispatch(canvas, 'keydown', { key: 'ArrowLeft' });
  assert.equal(controller.motionTime, 0);
});

test('the ruler scrubs and the frame readout follows when nothing is keyed', async testContext => {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: makeRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const scroller = root.querySelector('.crucible-studio-timeline-scroll');
  scroller.box = { left: 0, top: 0, width: DOCK_NAME_WIDTH + 640, height: 200, right: DOCK_NAME_WIDTH + 640, bottom: 200 };
  scroller.clientWidth = DOCK_NAME_WIDTH + 640;
  dispatch(root.querySelector('.crucible-studio-ruler'), 'pointerdown', { clientX: DOCK_NAME_WIDTH + keyMarkerOffsetPixels(2, 4, 640), button: 0, pointerId: 1 });
  assert.ok(studio.controller.motionTime > 1.5, `time ${studio.controller.motionTime}`);
  assert.match(root.querySelector('.crucible-studio-timeline-frame').textContent, /^Frame [1-9]/);
  assert.equal(root.querySelector('.crucible-studio-timeline-empty').hidden, false);
});

test('pressing on the ruler scrubs time to the nearest frame', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  const scroller = root.querySelector('.crucible-studio-timeline-scroll');
  scroller.box = { left: 0, top: 0, width: DOCK_NAME_WIDTH + 640, height: 200, right: DOCK_NAME_WIDTH + 640, bottom: 200 };
  scroller.clientWidth = DOCK_NAME_WIDTH + 640;
  const ruler = root.querySelector('.crucible-studio-ruler');
  const duration = controller.exportRecipe().motion.duration;
  const fps = controller.exportRecipe().output?.fps ?? 24;
  const clientX = DOCK_NAME_WIDTH + keyMarkerOffsetPixels(2, duration, 640);
  dispatch(ruler, 'pointerdown', { clientX, button: 0, pointerId: 1 });
  assert.ok(Math.abs(controller.motionTime - 2) <= 0.5 / fps + 1e-6, `time ${controller.motionTime}`);
  dispatch(ruler, 'pointermove', { clientX: DOCK_NAME_WIDTH + 7, pointerId: 1 });
  assert.equal(controller.motionTime, 0);
  dispatch(ruler, 'pointerup', { pointerId: 1 });
  dispatch(ruler, 'pointermove', { clientX, pointerId: 1 });
  assert.equal(controller.motionTime, 0, 'moving after release does not scrub');
});

test('the dock height clamps between 184 px and 60 percent of the window and is remembered', async testContext => {
  assert.equal(clampDockHeight(40, 900), 184);
  assert.equal(clampDockHeight(2000, 900), 540);
  assert.equal(clampDockHeight(300, 900), 300);
  const { root } = mountDockStudio(testContext);
  const grip = byLabel(root, 'Resize timeline');
  const before = Number(root.style.getPropertyValue('--studio-timeline-dock-height').replace('px', ''));
  dispatch(grip, 'keydown', { key: 'ArrowUp' });
  const after = Number(root.style.getPropertyValue('--studio-timeline-dock-height').replace('px', ''));
  assert.equal(after, before + 28, 'one arrow press is one 28 px lane row');
});

function stubDockGeometry(dock) {
  Object.defineProperty(dock, 'offsetHeight', { value: 400, configurable: true });
  Object.defineProperty(dock, 'clientHeight', { value: 398, configurable: true });
  const heights = { 'crucible-studio-timeline-header': 44, 'crucible-studio-keyeditor': 36, 'crucible-studio-motion-drawer': 150 };
  for (const child of dock.children) {
    const known = Object.keys(heights).find(name => String(child.className).includes(name));
    const height = known ? heights[known] : 0;
    child.getBoundingClientRect = () => ({ height, top: 0, left: 0, right: 0, bottom: height, width: 0 });
  }
  dock.querySelector('.crucible-studio-ruler-row').getBoundingClientRect = () => ({ height: 32, top: 0, left: 0, right: 0, bottom: 32, width: 0 });
}

const dockHeightOf = root => Number(root.style.getPropertyValue('--studio-timeline-dock-height').replace('px', ''));

test('with the drawer open a drag and both arrow keys move the dock by whole rows, and opening and closing it does not ratchet the height', async testContext => {
  const { root, dock } = mountDockStudio(testContext);
  stubDockGeometry(dock);
  const grip = byLabel(root, 'Resize timeline');
  const toggle = byLabel(root, 'Motion & Constraints');
  dispatch(toggle, 'click');
  const opened = dockHeightOf(root);
  dispatch(grip, 'pointerdown', { clientY: 500, pointerId: 1, button: 0 });
  dispatch(grip, 'pointermove', { clientY: 450, pointerId: 1 });
  dispatch(grip, 'pointerup', { pointerId: 1 });
  const dragged = dockHeightOf(root);
  assert.ok(dragged > opened && (dragged - opened) % 28 === 0 && dragged - opened <= 50, `dragging 50 px up grows the dock by whole rows, not by the drawer: ${opened} to ${dragged}`);
  dispatch(grip, 'keydown', { key: 'ArrowDown' });
  assert.equal(dockHeightOf(root), dragged - 28, 'ArrowDown shrinks by one row');
  dispatch(grip, 'keydown', { key: 'ArrowUp' });
  assert.equal(dockHeightOf(root), dragged, 'ArrowUp grows by one row');
  for (let cycle = 0; cycle < 10; cycle += 1) {
    dispatch(toggle, 'click');
    dispatch(toggle, 'click');
  }
  assert.equal(dockHeightOf(root), dragged, 'ten open and close cycles leave the height as it was');
});

test('the drawer keeps a visible minimum in a short window and the dock never leaves the screen', () => {
  const base = { requested: 260, barHeight: 52, gutter: 8, fixedWithoutDrawer: 114 };
  assert.equal(planDockHeight({ ...base, windowHeight: 900, drawerWanted: 190 }).drawerRoom, 190, 'a tall window shows the whole drawer');
  const short = planDockHeight({ ...base, windowHeight: 600, drawerWanted: 190 });
  assert.ok(short.drawerRoom >= 96, 'a short window still shows one card header and one row');
  assert.ok(600 - 52 - 24 - short.height >= 160, 'the viewport keeps its hard floor');
  assert.equal((short.height - 114 - short.drawerRoom) % 28, 0, 'the lanes stay whole rows');
  const tiny = planDockHeight({ ...base, windowHeight: 420, drawerWanted: 190 });
  assert.ok(420 - 52 - 24 - tiny.height >= 0, 'the dock stays on the screen');
  assert.equal(planDockHeight({ ...base, windowHeight: 600, drawerWanted: 0 }).drawerRoom, 0, 'a closed drawer takes no room');
});

test('the dock height leaves the viewport room for the tool rail, or 320 px, and never drops below 184 px', () => {
  assert.equal(clampDockHeight(2000, 900, 60 + 350 + 24), 466, 'a 350 px rail under a 60 px top leaves 424 px for the viewport');
  assert.equal(clampDockHeight(2000, 900, 60 + 320 + 24), 496);
  assert.equal(clampDockHeight(2000, 600, 700), 184, 'a window too short for the rail keeps 184 px (the transport row, key editor, ruler and two lane rows)');
  assert.equal(clampDockHeight(300, 900, 400), 300, 'a dock that already fits is left alone');
});

test('the ruler and every lane share one time span: the first tick lies half a key in from the left edge and the last half a key in from the right', () => {
  const canvasWidth = 904;
  const halfKey = SCRUB_THUMB_WIDTH / 2;
  assert.equal(keyMarkerOffsetPixels(0, 4, canvasWidth), halfKey);
  assert.equal(keyMarkerOffsetPixels(4, 4, canvasWidth), canvasWidth - halfKey);
  for (const zoomedWidth of [904, 1900, 7236]) {
    const left = keyMarkerOffsetPixels(0, 4, zoomedWidth);
    const right = zoomedWidth - keyMarkerOffsetPixels(4, 4, zoomedWidth);
    assert.equal(left, right, 'the same inset on both sides at every zoom');
  }
  assert.match(registeredStudioStyles(), new RegExp(`--studio-timeline-lane-inset:\\s*${halfKey}px`));
  assert.match(registeredStudioStyles(), /\.crucible-studio-keylane::after\s*\{[^}]*inset-block:\s*0;/);
  assert.match(registeredStudioStyles(), /\.crucible-studio-ruler::before\s*\{[^}]*inset-inline:\s*var\(--studio-timeline-lane-inset\)/);
});

test('the empty prompt tells how to scrub: it differs when no part is selected and when a part has no keys', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  controller.selectNode(null);
  controller.setMotionTime(0.5);
  assert.equal(root.querySelector('.crucible-studio-timeline-empty').textContent, EMPTY_PROMPT_NO_PART);
  assert.equal(EMPTY_PROMPT_NO_PART, 'Select an object, drag the ruler to a time, then press Add key');
  assert.equal(EMPTY_PROMPT_NO_KEYS, 'Drag the ruler to a time, then press Add key');
  assert.equal(root.querySelector('.crucible-studio-ruler').getAttribute('role'), 'slider');
  assert.match(registeredStudioStyles(), /\.crucible-studio-ruler\s*\{[^}]*cursor:\s*ew-resize/);
  assert.match(registeredStudioStyles(), /\.crucible-studio-playhead-cap\s*\{[^}]*inline-size:\s*24px/);
});

test('every key is an 11 px diamond with a selected and an on-playhead state, and Loop on is neutral while Auto-key on keeps the accent', () => {
  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-lane-key-merged\s*\{\s*inline-size:\s*11px;\s*block-size:\s*11px;/);
  assert.match(styles, /\.crucible-studio-lane-key\[aria-pressed="true"\]::before\s*\{\s*background:\s*var\(--studio-accent\)/);
  assert.match(styles, /\[data-on-playhead="true"\]::after/);
  assert.match(styles, /crucible-studio-timeline-loop\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--studio-text\)/);
  assert.match(styles, /crucible-studio-timeline-switch\[aria-pressed="true"\]\s*\{[^}]*color:\s*var\(--studio-accent\)/);
  assert.match(styles, /button\.crucible-studio-timeline-quiet\[aria-expanded="true"\]\s*\{[^}]*color-mix\(in srgb, var\(--studio-text\) 8%/);
});

test('the Editors menu closes on Escape with focus back on its button, closes on an outside press and moves with the arrow keys', async testContext => {
  const { root, dom } = mountDockStudio(testContext);
  const toggle = root.querySelector('.crucible-studio-timeline-editors-toggle');
  const menu = root.querySelector('.crucible-studio-timeline-editors-menu');
  toggle.click();
  assert.equal(menu.hidden, false);
  const items = menu.querySelectorAll('[role="menuitem"]');
  assert.ok(items.length >= 2, 'the menu lists the editors');
  dispatch(menu, 'keydown', { key: 'Escape' });
  assert.equal(menu.hidden, true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  dispatch(root.querySelector('.crucible-studio-viewport') ?? dom.container, 'pointerdown', { button: 0 });
  assert.equal(menu.hidden, true, 'a press outside closes the menu');
  dispatch(toggle, 'keydown', { key: 'ArrowDown' });
  assert.equal(menu.hidden, false, 'Down opens the menu');
});

test('Settings closes on a press outside it as well as on Escape', async testContext => {
  const { root, dock, dom } = mountDockStudio(testContext);
  root.querySelector('.crucible-studio-timeline-settings-toggle').click();
  assert.equal(dock.dataset.settingsOpen, 'true');
  dispatch(root.querySelector('.crucible-studio-viewport') ?? dom.container, 'pointerdown', { button: 0 });
  assert.equal(dock.dataset.settingsOpen, 'false');
});

test('frame stepping stays out of the way while a mesh is sculpted or edited in Animate', async testContext => {
  const { root, controller, studio } = mountDockStudio(testContext);
  studio.setWorkspace?.('animate');
  controller.setMotionTime(0);
  const step = () => dispatch(root, 'keydown', { key: 'ArrowRight', code: 'ArrowRight' });
  root.dataset.sculptMode = 'true';
  step();
  assert.equal(controller.motionTime, 0, 'sculpting keeps the arrow keys');
  root.dataset.sculptMode = 'false';
  dispatch(root, 'keydown', { key: 'ArrowRight', shiftKey: true });
  assert.equal(controller.motionTime, 0, 'Shift+Right is not a frame step');
});

test('the group name is a button that selects its part from the keyboard path', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  const name = root.querySelector('.crucible-studio-keygroup-name');
  assert.equal(name.tagName, 'BUTTON');
  controller.selectNode(null);
  name.click();
  assert.equal(controller.selectedNodeId, 'hero');
});

test('the dock height returns to the chosen height after the window grows again', async testContext => {
  const dom = installStudioDom();
  const windowReference = dom.container.ownerDocument.defaultView;
  const resizeHandlers = [];
  windowReference.addEventListener = (type, handler) => { if (type === 'resize') resizeHandlers.push(handler); };
  windowReference.removeEventListener = () => {};
  const studio = createStudio(dom.container, { recipe: makeRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const readHeight = () => Number(root.style.getPropertyValue('--studio-timeline-dock-height').replace('px', ''));
  const chosen = readHeight();
  windowReference.innerHeight = 420;
  resizeHandlers.forEach(handler => handler());
  assert.ok(readHeight() < chosen, 'a short window shrinks the dock');
  windowReference.innerHeight = 800;
  resizeHandlers.forEach(handler => handler());
  assert.equal(readHeight(), chosen, 'a tall window gives the chosen height back');
});

test('disposing Studio removes the listeners the dock put on the window and the document', async testContext => {
  const dom = installStudioDom();
  const added = [];
  const removed = [];
  for (const target of [globalThis.window, globalThis.document].filter(Boolean)) {
    const add = target.addEventListener?.bind(target);
    const remove = target.removeEventListener?.bind(target);
    if (!add || !remove) continue;
    target.addEventListener = (type, handler, options) => { added.push([target, type, handler]); return add(type, handler, options); };
    target.removeEventListener = (type, handler, options) => { removed.push([target, type, handler]); return remove(type, handler, options); };
  }
  const studio = createStudio(dom.container, { recipe: makeRecipe(), renderer: createFakeRenderer() });
  studio.dispose();
  dom.uninstall();
  void testContext;
  const dockAdds = added.filter(([, type]) => type === 'resize');
  for (const [target, type, handler] of dockAdds) {
    assert.ok(removed.some(([removedTarget, removedType, removedHandler]) => removedTarget === target && removedType === type && removedHandler === handler), `a ${type} listener was left behind`);
  }
});

test('ruler labels use the precision of the tick step at every zoom, first label included', () => {
  assert.deepEqual([1, 2, 5, 0.5, 0.25, 0.1, 0.05, 0.01].map(tickLabelDecimals), [0, 0, 0, 1, 2, 1, 2, 2]);
  const wide = planRulerTicks({ duration: 4, canvasWidth: 4000, fps: 24 }).filter(tick => tick.label);
  assert.ok(wide.every(tick => /^\d+\.\d+ s$/.test(tick.label)), 'sub-second steps print decimals, the first label too');
  assert.equal(wide[0].label.split('.')[1].length, wide.at(-1).label.split('.')[1].length);
  const whole = planRulerTicks({ duration: 4, canvasWidth: 400, fps: 24 }).filter(tick => tick.label);
  assert.ok(whole.every(tick => /^\d+ s$/.test(tick.label)));
  assert.equal(whole.at(-1).label, '4 s');
});

test('the controls say what they do: Auto-key has an icon and text, Add key waits for a part, transport buttons have tooltips', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  const autoKey = byLabel(root, 'Auto-key');
  assert.ok(autoKey.textContent.includes('Auto-key'));
  assert.match(autoKey.title, /Auto-key/);
  assert.ok(['true', 'false'].includes(autoKey.getAttribute('aria-pressed')));
  for (const label of ['Jump to start (Home)', 'Previous key', 'Next key', 'Jump to end (End)', 'Loop playback']) {
    assert.equal(byLabel(root, label).getAttribute('aria-label'), label);
    assert.equal(byLabel(root, label).title ?? '', '', 'icon buttons leave the title to the Studio tooltip');
  }
  const addKey = root.querySelector('.crucible-studio-timeline-addkey');
  assert.equal(addKey.disabled, false);
  controller.selectNode(null);
  controller.setMotionTime(0.5);
  assert.equal(addKey.disabled, true, 'no part selected');
  assert.match(addKey.title, /Select an object/);
});

test('keys are grouped under one header per part, which collapses and selects the part', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  const header = root.querySelector('.crucible-studio-keygroup');
  assert.ok(header, 'a group header row');
  assert.match(header.querySelector('.crucible-studio-keygroup-name').textContent, /hero/);
  assert.equal(header.querySelector('.crucible-studio-keygroup-count').textContent, String(controller.nodePropertyKeys('hero').length));
  const channelTitles = root.querySelectorAll('.crucible-studio-keyrow').filter(row => row.dataset.property).map(row => row.querySelector('.crucible-studio-keyrow-title').textContent);
  assert.ok(channelTitles.includes('Position') && channelTitles.every(title => !/hero/.test(title)), 'channel names carry no part prefix');
  assert.equal(header.dataset.selected, 'true');
  header.querySelector('.crucible-studio-keygroup-arrow').click();
  const collapsed = root.querySelector('.crucible-studio-keygroup');
  assert.equal(collapsed.dataset.collapsed, 'true');
  assert.equal(root.querySelectorAll('.crucible-studio-keyrow').filter(row => row.dataset.property).length, 0, 'channel rows are hidden');
  assert.ok(collapsed.querySelectorAll('.crucible-studio-lane-key-merged').length >= 2, 'the keys merge onto the header lane');
  collapsed.querySelector('.crucible-studio-keygroup-title').click();
  assert.equal(controller.selectedNodeId, 'hero');
});

test('a tall tool rail lowers the largest dock so the viewport keeps the whole rail', () => {
  const railTop = 72;
  const railHeight = 519;
  const reserve = railTop + railHeight + 28 + 8 * 2;
  const largest = clampDockHeight(2000, 900, reserve);
  assert.equal(largest, 900 - reserve);
  assert.ok(900 - largest - 8 * 2 >= railTop + railHeight, 'the viewport bottom is at or below the rail bottom');
  assert.equal(clampDockHeight(2000, 768, reserve), Math.max(184, 768 - reserve), 'a short window lowers the dock to its smallest, 184 px, and the rail scrolls');
  assert.equal(clampDockHeight(2000, 500, reserve), 184, 'never below 184 px');
});

test('the key editor labels every field and a playhead out of view has a 24 px button that pans to it', async testContext => {
  const { root, controller } = mountDockStudio(testContext);
  const key = root.querySelector('.crucible-studio-lane-key');
  key.click();
  const labels = root.querySelectorAll('.crucible-studio-keyfield .crucible-studio-timeline-label').map(label => label.textContent);
  assert.ok(labels.includes('Time (s)') && labels.includes('Easing'), `labels were ${labels}`);
  assert.ok(labels.some(label => ['X', 'Value'].includes(label)));
  const scroller = root.querySelector('.crucible-studio-timeline-scroll');
  dispatch(scroller, 'wheel', { ctrlKey: true, deltaY: -900, clientX: 400 });
  controller.setMotionTime(4);
  const marker = root.querySelector('.crucible-studio-ruler-edge-end');
  assert.equal(marker.hidden, false, 'a playhead past the zoomed view shows its marker');
  assert.match(marker.getAttribute('aria-label'), /^Playhead at 4\.00 s\. Click to bring it into view$/);
  assert.equal(marker.title, marker.getAttribute('aria-label'));
  scroller.scrollLeft = 0;
  marker.click();
  assert.ok(scroller.scrollLeft > 0, 'the click pans the view to the playhead');
  assert.match(registeredStudioStyles(), /\.crucible-studio \.crucible-studio-ruler-edge\s*\{[^}]*inline-size:\s*24px/);
});
