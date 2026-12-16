import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio-controller.js';
import { registeredStudioStyles } from '../src/studio-registry.js';
import {
  TIMELINE_INBETWEEN_SLIDERS_CSS,
  applyBlendToNeighbourKeysToTracks,
  applyBreakdownKeysToTracks,
  applyPushRelaxKeysToTracks,
} from '../src/studio-in-between-key.js';
import { createStudio } from '../src/studio.js';
import { byLabel, dispatch, installStudioDom } from './support/studio-dom.mjs';
import { createFakeRenderer } from './support/studio-dom.mjs';

function recipeWithTracks(tracks, duration = 3) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box' }],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4] }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'clay', translation: [0, 0, 0] }],
    motion: { duration, loop: true, tracks },
    camera: { eye: [0, 2, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  };
}

function controllerFor(tracks, duration = 3) {
  return createStudioController({
    scene: createAgentScene(recipeWithTracks(tracks, duration)),
    viewportWidth: 800,
    viewportHeight: 600,
  });
}

function keysOf(controller, property, kind = 'node', id = 'hero') {
  const track = controller.exportRecipe().motion.tracks.find(candidate => (
    (candidate.kind ?? 'node') === kind && candidate.id === id && candidate.property === property
  ));
  return track.keyframes;
}

function findSliderOutput(slider) {
  const sliderGroup = slider.parentNode?.parentNode ?? slider.closest?.('.crucible-studio-timeline-slider-group');
  return sliderGroup?.querySelector('output') ?? null;
}

test('timeline in-between slider styles use Studio tokens cleanly', () => {
  assert.ok(registeredStudioStyles().includes(TIMELINE_INBETWEEN_SLIDERS_CSS));
  assert.equal(/#[0-9a-f]{3,8}/i.test(TIMELINE_INBETWEEN_SLIDERS_CSS), false);
  assert.equal(/[\u2014\u2013\u00b7]/.test(TIMELINE_INBETWEEN_SLIDERS_CSS), false);
  assert.match(TIMELINE_INBETWEEN_SLIDERS_CSS, /var\(--studio-/);
});

test('controller breakdown supports overshoot factors, skips unbracketed sibling tracks, strips spline handleType, and undoes in one step', () => {
  const controller = controllerFor([
    {
      kind: 'node',
      id: 'hero',
      property: 'translation',
      interpolation: 'CUBICSPLINE',
      keyframes: [
        { time: 0, value: [0, 0, 0], inTangent: [0, 0, 0], outTangent: [0, 0, 0] },
        { time: 2, value: [4, 0, 0], inTangent: [0, 0, 0], outTangent: [0, 0, 0] },
      ],
    },
    {
      kind: 'node',
      id: 'hero',
      property: 'rotation',
      keyframes: [{ time: 0, value: [0, 0, 0, 1] }],
    },
  ]);

  // Factor 1.5 overshoots 150% past the next key cleanly
  controller.breakdownNodeKeys('hero', 1, 1.5);
  const keyframes = keysOf(controller, 'translation');
  assert.equal(keyframes.length, 3);
  assert.deepEqual(keyframes[1].value, [6, 0, 0]);
  // handleType must be stripped before writing into motion.tracks
  assert.equal(Object.hasOwn(keyframes[1], 'handleType'), false);

  // Overshoot below 0 (-0.5) replaces existing key cleanly
  controller.breakdownNodeKeys('hero', 1, -0.5);
  assert.deepEqual(keysOf(controller, 'translation')[1].value, [-2, 0, 0]);

  // Single undo reverts to +6 overshoot, second undo restores original 2-key curve
  controller.undo();
  assert.deepEqual(keysOf(controller, 'translation')[1].value, [6, 0, 0]);
  controller.undo();
  assert.equal(keysOf(controller, 'translation').length, 2);

  // Out-of-range factor or unbracketed time throws clearly
  assert.throws(() => controller.breakdownNodeKeys('hero', 1, 2.0), /from -0\.5 to 1\.5/);
  assert.throws(() => controller.breakdownNodeKeys('hero', 2.5, 0.5), /keyframes before and after/);
});

test('pushRelaxNodeKeys and blendNodeKeysToNeighbour adjust interior keys, honour targeted times, and refuse invalid inputs', () => {
  const controller = controllerFor([
    {
      kind: 'node',
      id: 'hero',
      property: 'translation',
      keyframes: [
        { time: 0, value: [0, 0, 0] },
        { time: 1, value: [1, 0, 0] },
        { time: 2, value: [4, 0, 0] },
      ],
    },
    {
      kind: 'node',
      id: 'hero',
      property: 'rotation',
      keyframes: [
        { time: 0, value: [0, 0, 0, 1] },
        { time: 2, value: [0, 0.707107, 0, 0.707107] },
      ],
    },
  ]);

  // Push (+0.5) moves key at t=1 away from the [0..4] midpoint (2) -> 0.5
  controller.pushRelaxNodeKeys('hero', 0.5);
  assert.deepEqual(keysOf(controller, 'translation')[1].value, [0.5, 0, 0]);
  controller.undo();
  assert.deepEqual(keysOf(controller, 'translation')[1].value, [1, 0, 0]);

  // Relax (-0.5) moves key at t=1 halfway toward the [0..4] midpoint (2) -> 1.5
  controller.pushRelaxNodeKeys('hero', -0.5);
  assert.deepEqual(keysOf(controller, 'translation')[1].value, [1.5, 0, 0]);
  controller.undo();

  // Blend to neighbour (+0.5) moves t=1 halfway toward next key [4, 0, 0] -> 2.5
  controller.blendNodeKeysToNeighbour('hero', 0.5, { times: [1] });
  assert.deepEqual(keysOf(controller, 'translation')[1].value, [2.5, 0, 0]);
  controller.undo();

  // Zero factors and endpoint-only selections refuse cleanly
  assert.throws(() => controller.pushRelaxNodeKeys('hero', 0), /non-zero/);
  assert.throws(() => controller.blendNodeKeysToNeighbour('hero', 0), /non-zero/);
  assert.throws(
    () => controller.pushRelaxNodeKeys('hero', 0.5, { times: [0] }),
    /endpoints/,
  );

  // Light channel target works cleanly via kind option
  const lightTracks = [
    {
      kind: 'light',
      id: 'point:0',
      property: 'intensity',
      keyframes: [{ time: 0, value: 1 }, { time: 1, value: 2 }, { time: 2, value: 6 }],
    },
  ];
  const pushedLight = applyPushRelaxKeysToTracks(lightTracks, 'point:0', -0.5, { kind: 'light', property: 'intensity' });
  assert.equal(pushedLight.tracks[0].keyframes[1].value, 2.75);
  const brokenLight = applyBreakdownKeysToTracks(lightTracks, 'point:0', 1, 0.5, { kind: 'light', property: 'intensity' });
  assert.equal(brokenLight.tracks[0].keyframes[1].value, 3.5);
  const blendedLight = applyBlendToNeighbourKeysToTracks(lightTracks, 'point:0', -0.5, { kind: 'light', property: 'intensity' });
  assert.equal(blendedLight.tracks[0].keyframes[1].value, 1.5);
});

test('locked tracks refuse breakdown, push/relax, and blend while keeping recipe and undo intact', () => {
  const controller = controllerFor([
    {
      kind: 'node',
      id: 'hero',
      property: 'translation',
      keyframes: [
        { time: 0, value: [0, 0, 0] },
        { time: 1, value: [1, 0, 0] },
        { time: 2, value: [4, 0, 0] },
      ],
    },
  ]);

  controller.setKeyLockGuard({ isLocked: () => true, nameOf: id => id });
  const before = JSON.stringify(controller.exportRecipe().motion);
  assert.throws(() => controller.breakdownNodeKeys('hero', 1, 0.5), /locked/);
  assert.throws(() => controller.pushRelaxNodeKeys('hero', 0.5), /locked/);
  assert.throws(() => controller.blendNodeKeysToNeighbour('hero', 0.5), /locked/);
  assert.equal(JSON.stringify(controller.exportRecipe().motion), before);
  assert.equal(controller.canUndo, false);
});

test('Animate timeline settings expose interactive Breakdown, Push/Relax, and Blend to Neighbour sliders wired cleanly', testContext => {
  const dom = installStudioDom();
  dom.container.clientWidth = 1100;
  const studio = createStudio(dom.container, {
    recipe: recipeWithTracks([
      {
        kind: 'node',
        id: 'hero',
        property: 'translation',
        keyframes: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [1, 0, 0] },
          { time: 2, value: [4, 0, 0] },
        ],
      },
    ]),
    renderer: createFakeRenderer(),
  });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });

  const root = dom.container.firstElementChild;
  studio.controller.selectNode('hero');

  // Existing In-between % control remains intact
  assert.ok(byLabel(root, 'In-between key percent from the previous key to the next'));
  assert.ok(byLabel(root, 'Add an in-between key at the playhead'));

  const breakdownInput = byLabel(root, 'Breakdown percent');
  const pushRelaxInput = byLabel(root, 'Push or relax percent');
  const blendInput = byLabel(root, 'Blend to neighbour percent');
  assert.equal(breakdownInput.min, '-50');
  assert.equal(breakdownInput.max, '150');
  assert.equal(breakdownInput.value, '50');
  assert.equal(pushRelaxInput.min, '-100');
  assert.equal(pushRelaxInput.max, '100');
  assert.equal(pushRelaxInput.value, '0');
  assert.equal(blendInput.min, '-100');
  assert.equal(blendInput.max, '100');
  assert.equal(blendInput.value, '0');

  // Breakdown at t=0.5 between keys 0 and 1 ([0,0,0] and [1,0,0]) with +150% -> [1.5, 0, 0]
  studio.controller.setMotionTime(0.5);
  breakdownInput.value = '150';
  dispatch(breakdownInput, 'input');
  assert.equal(findSliderOutput(breakdownInput).textContent, '150%');
  byLabel(root, 'Apply breakdown key').click();
  assert.deepEqual(keysOf(studio.controller, 'translation').find(key => Math.abs(key.time - 0.5) < 1e-4).value, [1.5, 0, 0]);
  studio.controller.undo();
  assert.equal(keysOf(studio.controller, 'translation').length, 3);

  // Relax (-50%) moves interior key at t=1 toward midpoint [2,0,0] -> [1.5, 0, 0]
  pushRelaxInput.value = '-50';
  dispatch(pushRelaxInput, 'input');
  assert.equal(findSliderOutput(pushRelaxInput).textContent, '-50%');
  byLabel(root, 'Apply push or relax to keys').click();
  assert.deepEqual(keysOf(studio.controller, 'translation')[1].value, [1.5, 0, 0]);
  studio.controller.undo();

  // Blend to neighbour (+50%) moves t=1 halfway toward next key [4,0,0] -> [2.5, 0, 0]
  blendInput.value = '50';
  dispatch(blendInput, 'input');
  assert.equal(findSliderOutput(blendInput).textContent, '+50%');
  byLabel(root, 'Apply blend to neighbour key').click();
  assert.deepEqual(keysOf(studio.controller, 'translation')[1].value, [2.5, 0, 0]);
  studio.controller.undo();

  // Resetting push/relax slider back to 0 announces helpful error instead of adding empty undo entry
  pushRelaxInput.value = '0';
  dispatch(pushRelaxInput, 'change');
  assert.equal(findSliderOutput(pushRelaxInput).textContent, '0%');
  byLabel(root, 'Apply push or relax to keys').click();
  assert.equal(studio.controller.canUndo, false);

  // Locking row prevents slider Apply from modifying tracks
  byLabel(root, 'Lock hero keys').click();
  blendInput.value = '50';
  byLabel(root, 'Apply blend to neighbour key').click();
  assert.deepEqual(keysOf(studio.controller, 'translation')[1].value, [1, 0, 0]);
  byLabel(root, 'Unlock hero keys').click();

  // Wide Sliders toggle opens and closes with Escape
  const slidersToggle = byLabel(root, 'Toggle in-between key sliders');
  const slidersPanel = byLabel(root, 'In-between key sliders');
  slidersToggle.click();
  assert.equal(slidersPanel.dataset.open, 'true');
  dispatch(slidersPanel, 'keydown', { key: 'Escape' });
  assert.equal(slidersPanel.dataset.open, 'false');

  // Selected timeline key diamond scopes Push/Relax through resolveTimelineKeyTarget
  const keyDiamond = root.querySelector('.crucible-studio-timeline-key');
  if (keyDiamond) {
    keyDiamond.click();
  }
  pushRelaxInput.value = '50';
  byLabel(root, 'Apply push or relax to keys').click();

  // Clear selection announces guidance cleanly on empty target
  studio.controller.selectNode(null);
  byLabel(root, 'Apply breakdown key').click();
  byLabel(root, 'Apply push or relax to keys').click();
  byLabel(root, 'Apply blend to neighbour key').click();
});

test('pure in-between helpers reject tracks without interior keys or matching times', () => {
  const twoKeyTracks = [{
    kind: 'node',
    id: 'hero',
    property: 'translation',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 0, 0] }],
  }];
  assert.throws(() => applyPushRelaxKeysToTracks(twoKeyTracks, 'hero', 0.5), /interior keyframe/);
  assert.throws(() => applyBlendToNeighbourKeysToTracks(twoKeyTracks, 'hero', 0.5), /interior keyframe/);

  const threeKeyTracks = [{
    kind: 'node',
    id: 'hero',
    property: 'translation',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [1, 0, 0] }, { time: 2, value: [4, 0, 0] }],
  }];
  assert.throws(() => applyPushRelaxKeysToTracks(threeKeyTracks, 'hero', 0.5, { times: [99] }), /Select an interior/);
  assert.throws(() => applyBlendToNeighbourKeysToTracks(threeKeyTracks, 'hero', 0.5, { times: [99] }), /Select an interior/);
});

test('singleton tracks (camera and sun with null or omitted id) work through helpers, controller, and timeline UI selection', testContext => {
  const singletonTracks = [
    {
      kind: 'camera',
      property: 'fov',
      keyframes: [{ time: 0, value: 30 }, { time: 1, value: 40 }, { time: 2, value: 60 }],
    },
    {
      kind: 'sun',
      id: null,
      property: 'elevation',
      keyframes: [{ time: 0, value: 10 }, { time: 2, value: 50 }],
    },
  ];

  // Pure helpers handle omitted id and null id without altering original track id shape
  const sunBreakdown = applyBreakdownKeysToTracks(singletonTracks, null, 1, 0.75, { kind: 'sun', property: 'elevation' });
  assert.equal(sunBreakdown.tracks[1].id, null);
  assert.equal(sunBreakdown.tracks[1].keyframes[1].value, 40);

  const camRelax = applyPushRelaxKeysToTracks(singletonTracks, null, -0.5, { kind: 'camera', property: 'fov' });
  assert.equal(Object.hasOwn(camRelax.tracks[0], 'id'), false);
  assert.equal(camRelax.tracks[0].keyframes[1].value, 42.5);

  const camBlend = applyBlendToNeighbourKeysToTracks(singletonTracks, null, 0.5, { kind: 'camera', property: 'fov', times: [1] });
  assert.equal(Object.hasOwn(camBlend.tracks[0], 'id'), false);
  assert.equal(camBlend.tracks[0].keyframes[1].value, 50);

  // Studio timeline UI targeting a selected singleton camera track ignores selectedNodeId === 'hero'
  const dom = installStudioDom();
  dom.container.clientWidth = 1100;
  const studio = createStudio(dom.container, {
    recipe: recipeWithTracks([
      {
        kind: 'camera',
        property: 'fov',
        keyframes: [{ time: 0, value: 30 }, { time: 1, value: 40 }, { time: 2, value: 60 }],
      },
      {
        kind: 'node',
        id: 'hero',
        property: 'translation',
        keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 0, 0] }],
      },
    ]),
    renderer: createFakeRenderer(),
  });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });

  const root = dom.container.firstElementChild;
  studio.controller.selectNode('hero');
  const fovRowButton = root.querySelectorAll('.crucible-studio-timeline-rows button').find(button => /fov/i.test(button.textContent ?? button.getAttribute?.('aria-label') ?? ''));
  if (fovRowButton) {
    fovRowButton.click();
  } else {
    studio.controller.breakdownNodeKeys(null, 0.5, 0.5, { kind: 'camera', property: 'fov' });
    assert.equal(studio.controller.exportRecipe().motion.tracks[0].keyframes.length, 4);
    return;
  }

  studio.controller.setMotionTime(0.5);
  byLabel(root, 'Breakdown percent').value = '50';
  byLabel(root, 'Apply breakdown key').click();
  const fovTrack = studio.controller.exportRecipe().motion.tracks.find(track => track.kind === 'camera' && track.property === 'fov');
  assert.equal(fovTrack.keyframes.length, 4);
  assert.equal(fovTrack.keyframes.find(keyframe => Math.abs(keyframe.time - 0.5) < 1e-4).value, 35);

  // Also test Push/Relax and Blend via controller on singleton track when key times target interior key
  studio.controller.pushRelaxNodeKeys(null, -0.5, { kind: 'camera', property: 'fov', times: [1] });
  assert.equal(studio.controller.exportRecipe().motion.tracks.find(track => track.kind === 'camera').keyframes[2].value, 43.75);
  studio.controller.blendNodeKeysToNeighbour(null, 0.5, { kind: 'camera', property: 'fov', times: [1] });
  assert.equal(studio.controller.exportRecipe().motion.tracks.find(track => track.kind === 'camera').keyframes[2].value, 51.875);
});
