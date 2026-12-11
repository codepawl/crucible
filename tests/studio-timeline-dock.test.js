import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { keyMarkerOffset } from '../src/studio-timeline-keys.js';
import {
  DOCK_NAME_WIDTH,
  clampDockHeight,
  clampDockZoom,
  dockTimeFromPointer,
  neighbourKeyTime,
  planRulerTicks,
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

test('the dock height clamps between 160 px and 60 percent of the window and is remembered', async testContext => {
  assert.equal(clampDockHeight(40, 900), 160);
  assert.equal(clampDockHeight(2000, 900), 540);
  assert.equal(clampDockHeight(300, 900), 300);
  const { root } = mountDockStudio(testContext);
  const grip = byLabel(root, 'Resize timeline');
  const before = Number(root.style.getPropertyValue('--studio-timeline-dock-height').replace('px', ''));
  dispatch(grip, 'keydown', { key: 'ArrowUp' });
  const after = Number(root.style.getPropertyValue('--studio-timeline-dock-height').replace('px', ''));
  assert.equal(after, before + 24);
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
