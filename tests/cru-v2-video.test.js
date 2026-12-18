import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleCruVideo, validateCruVideo, resolveCruVideoAspect } from '../src/cru-v2-video.js';

const BASE_RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 2,
  nodes: [
    { id: 'chassis', translation: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'lid', translation: [0, 0.5, 0], rotation: [0, 0, 0] },
  ],
  camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 42 },
  environment: { background: '#111114', look: 'charcoal-rim', exposure: 1.0 },
  timeline: {
    fps: 30,
    aspect: '16:9',
    shots: [
      {
        name: 'shot-1',
        duration: 2.0,
        mode: '3d',
        camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 40 },
        stageOverride: { background: '#111114', hiddenNodes: ['lid'] },
        overlays: [{ id: 't1', type: 'title', text: 'Intro', start: 0, end: 2 }],
      },
      {
        name: 'shot-2',
        duration: 2.0,
        mode: 'hybrid',
        transition: 'crossfade',
        transitionDuration: 0.5,
        camera: { eye: [1, 2, 4], target: [0, 0.5, 0], fov: 36 },
        stageOverride: { background: '#f5f6f8', exposure: 1.1 },
        overlays: [],
      },
    ],
  },
};

test('validateCruVideo verifies aspects, shot modes, transitions and node IDs', () => {
  assert.equal(validateCruVideo(BASE_RECIPE).ok, true);
  assert.deepEqual(resolveCruVideoAspect({ timeline: { aspect: '9:16' } }), { width: 720, height: 1280, ratio: 9 / 16 });
  const bad = validateCruVideo({
    ...BASE_RECIPE,
    timeline: {
      aspect: '21:9',
      shots: [{ name: 'bad', duration: -1, mode: 'vr', stageOverride: { hiddenNodes: ['missing'] } }],
    },
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.length >= 4);
});

test('sampleCruVideo evaluates deterministic per-shot mode, camera crossfade and hiddenNodes', () => {
  const shot1Mid = sampleCruVideo(BASE_RECIPE, 1.0);
  assert.equal(shot1Mid.shotIndex, 0);
  assert.equal(shot1Mid.mode, '3d');
  assert.equal(shot1Mid.hiddenNodes.has('lid'), true);
  assert.equal(shot1Mid.background, '#111114');
  assert.deepEqual(shot1Mid.camera.eye, [3, 2, 4]);

  const cutMid = sampleCruVideo(BASE_RECIPE, 2.25);
  assert.equal(cutMid.shotIndex, 1);
  assert.equal(cutMid.mode, 'hybrid');
  assert.equal(cutMid.transition.kind, 'crossfade');
  assert.equal(cutMid.transition.mix, 0.5);
  assert.equal(cutMid.camera.eye[0], 2);
  assert.equal(cutMid.exposure, 1.1);
  assert.equal(cutMid.hiddenNodes.has('lid'), false);

  const settled = sampleCruVideo(BASE_RECIPE, 3.0);
  assert.equal(settled.transition.mix, 1);
  assert.deepEqual(settled.camera.eye, [1, 2, 4]);
});

function dipRecipe() {
  const recipe = structuredClone(BASE_RECIPE);
  recipe.timeline.shots[1].transition = 'dip';
  recipe.timeline.shots[1].transitionDuration = 0.5;
  return recipe;
}

test('a dip fades the outgoing shot to black over the last half of the window and the incoming shot up over the first half', () => {
  const recipe = dipRecipe();
  assert.equal(sampleCruVideo(recipe, 1.7).opacityMultiplier, 1);
  assert.ok(Math.abs(sampleCruVideo(recipe, 1.875).opacityMultiplier - 0.5) < 1e-9);
  assert.ok(sampleCruVideo(recipe, 1.999).opacityMultiplier < 0.01);
  assert.equal(sampleCruVideo(recipe, 2.0).opacityMultiplier, 0);
  assert.ok(Math.abs(sampleCruVideo(recipe, 2.125).opacityMultiplier - 0.5) < 1e-9);
  assert.equal(sampleCruVideo(recipe, 2.25).opacityMultiplier, 1);
  assert.equal(sampleCruVideo(recipe, 3.0).opacityMultiplier, 1);
});

test('a crossfade leaves both sides of the boundary at full brightness', () => {
  assert.equal(sampleCruVideo(BASE_RECIPE, 1.99).opacityMultiplier, 1);
  assert.equal(sampleCruVideo(BASE_RECIPE, 2.0).opacityMultiplier, 1);
});

test('a dip longer than the outgoing shot clamps the fade-out to that shot', () => {
  const recipe = structuredClone(BASE_RECIPE);
  recipe.timeline.shots[0].duration = 0.2;
  recipe.timeline.shots[1].transition = 'dip';
  recipe.timeline.shots[1].transitionDuration = 0.9;
  assert.equal(sampleCruVideo(recipe, 0).opacityMultiplier, 1);
  assert.ok(Math.abs(sampleCruVideo(recipe, 0.1).opacityMultiplier - 0.5) < 1e-9);
  assert.equal(sampleCruVideo(recipe, 0.2).opacityMultiplier, 0);
  assert.ok(Math.abs(sampleCruVideo(recipe, 0.2 + 0.45).opacityMultiplier - 1) < 1e-9);
});
