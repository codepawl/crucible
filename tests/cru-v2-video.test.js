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
        transition: { kind: 'crossfade', duration: 0.5 },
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

test('validateCruVideo keeps accepting old Studio overlays the shared limits would refuse', () => {
  const legacy = (overlays) => ({
    ...BASE_RECIPE,
    timeline: { ...BASE_RECIPE.timeline, shots: [{ ...BASE_RECIPE.timeline.shots[0], overlays }] },
  });
  const anchorOnlyCallout = { id: 'c', type: 'callout', text: 'Hi', anchor: 'top-right' };
  assert.equal(validateCruVideo(legacy([anchorOnlyCallout])).ok, true);
  const longLegacyTitle = { id: 'long', type: 'title', text: 'x'.repeat(300), anchor: 'center' };
  assert.equal(validateCruVideo(legacy([longLegacyTitle])).ok, true);
  const emptyLegacyCaption = { id: 'empty', type: 'caption', text: '', anchor: 'bottom' };
  assert.equal(validateCruVideo(legacy([emptyLegacyCaption])).ok, true);
  const manyLegacy = Array.from({ length: 12 }, (_, index) => ({ id: 'same', type: 'caption', text: `line ${index}`, anchor: 'bottom' }));
  assert.equal(validateCruVideo(legacy(manyLegacy)).ok, true);
});

test('validateCruVideo accepts default-only titles, many titles and marker-resolved shot ends', () => {
  const withShot = (shot, extra = {}) => ({
    ...BASE_RECIPE,
    timeline: { ...BASE_RECIPE.timeline, ...extra, shots: [{ ...BASE_RECIPE.timeline.shots[0], ...shot }] },
  });
  const multiLine = { type: 'title', text: 'First\nSecond' };
  assert.equal(validateCruVideo(withShot({ overlays: [multiLine] })).ok, true);
  const nine = Array.from({ length: 9 }, (_, index) => ({ type: 'title', text: `Title ${index}` }));
  assert.equal(validateCruVideo(withShot({ overlays: nine })).ok, true);
  const markerShot = { duration: 2, endAt: 'cue', overlays: [{ type: 'title', text: 'Hi', end: 2 }] };
  assert.equal(validateCruVideo(withShot(markerShot, { markers: [{ name: 'cue', time: 1.9999995 }] })).ok, true);
  assert.equal(sampleCruVideo(withShot(markerShot, { markers: [{ name: 'cue', time: 1.9999995 }] }), 0.5).shotIndex, 0);
});

test('validateCruVideo never refuses a recipe for the shape of its overlays', () => {
  const odd = [
    null, undefined, 0, 'text', [], [1, 2], {}, { type: 'title' }, { type: 'nope', text: 'x' },
    { type: 'title', text: 12 }, { type: 'title', text: '\u0000\n\t' }, { type: 'title', text: 'x'.repeat(5000), subtitle: 'y'.repeat(5000) },
    { type: 'title', text: 'a', start: -4, duration: 99 }, { type: 'title', text: 'a', start: 99, duration: -1 },
    { type: 'title', text: 'a', start: Number.NaN, end: Number.POSITIVE_INFINITY }, { type: 'caption', text: 'a', start: '1', duration: '1' },
    { type: 'caption', text: 'a', fadeIn: 50, fadeOut: 50, style: { size: 99, color: 'nope' } }, { type: 'caption', text: 'a', placement: 'nowhere', position: [9, 9] },
    { type: 'callout', text: 'a' }, { type: 'callout', text: 'a', target: [1, 2] }, { type: 'callout', text: 'a', target: [1e12, -1e12, Number.NaN] },
    { type: 'callout', text: 'a', target: 'n'.repeat(500) }, { type: 'callout', text: 'a', target: 'bad\nid' }, { type: 'callout', text: 'a', point3d: [1, 2, 3], target: 7 },
    { type: 'callout', text: 'a', target: { x: 1 } }, { type: 'frame2d', media: 'x' }, { id: ['x'], type: 'title', text: 'a', unknownKey: 1 },
    { id: 'same', type: 'caption', text: 'a' }, { id: 'same', type: 'caption', text: 'b' },
    Object.create({ type: 'title', text: 'inherited' }),
    { get type() { throw new Error('unreadable'); } },
  ];
  const notLists = [null, 'x', {}, 5, false, true, { length: 2 }];
  const shapes = [...odd.map(entry => [entry]), odd, [...odd, ...odd, ...odd], ...notLists];
  for (const overlays of shapes) {
    const recipe = { ...BASE_RECIPE, timeline: { ...BASE_RECIPE.timeline, shots: [{ ...BASE_RECIPE.timeline.shots[0], duration: 0.2, overlays }] } };
    let result;
    assert.doesNotThrow(() => { result = validateCruVideo(recipe); });
    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.doesNotThrow(() => sampleCruVideo(recipe, 0.1));
  }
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
  assert.deepEqual(cutMid.camera.eye, [1, 2, 4]);
  assert.deepEqual(cutMid.blend.camera.eye, [3, 2, 4]);
  assert.equal(cutMid.exposure, 1.1);
  assert.equal(cutMid.hiddenNodes.has('lid'), false);

  const settled = sampleCruVideo(BASE_RECIPE, 3.0);
  assert.equal(settled.transition.mix, 1);
  assert.deepEqual(settled.camera.eye, [1, 2, 4]);
});

function dipRecipe() {
  const recipe = structuredClone(BASE_RECIPE);
  recipe.timeline.shots[1].transition = { kind: 'dip', duration: 0.5 };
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

test('a dip longer than the outgoing shot is refused, not clamped', () => {
  const recipe = structuredClone(BASE_RECIPE);
  recipe.timeline.shots[0].duration = 0.2;
  recipe.timeline.shots[1].transition = { kind: 'dip', duration: 0.9 };
  const result = validateCruVideo(recipe);
  assert.equal(result.ok, false);
  assert.match(result.problems[0].message, /dip is longer than twice the shots/);
});

test('the Studio layer validates its timeline through the shared standard', () => {
  const recipe = structuredClone(BASE_RECIPE);
  recipe.timeline.shots[1].transition = { kind: 'crossfade', duration: 9 };
  assert.match(validateCruVideo(recipe).problems[0].message, /transition duration must be a number/);
  assert.equal(sampleCruVideo(BASE_RECIPE, 2.0).blend.mix, 0);
  assert.equal(sampleCruVideo(BASE_RECIPE, 3.0).blend, null);
});

function recipeWithShotFields(fields) {
  const [first, ...rest] = BASE_RECIPE.timeline.shots;
  return { ...BASE_RECIPE, timeline: { ...BASE_RECIPE.timeline, shots: [{ ...first, ...fields }, ...rest] } };
}

test('a shot keeps app data under app, and the sample hands it back', () => {
  const app = { label: 'Opening', mediaSlot: 'hero', ownTransition: { seconds: 0.25 } };
  const recipe = recipeWithShotFields({ app });
  assert.deepEqual(validateCruVideo(recipe), { ok: true, problems: [] });
  const sample = sampleCruVideo(recipe, 0.5);
  assert.equal(sample.shotIndex, 0);
  assert.deepEqual(sample.shot.app, app);
});

test('a misspelled standard shot field still fails and names the accepted fields and app', () => {
  const recipe = recipeWithShotFields({ duratoin: 2 });
  const expected = /Shot 0 has unsupported field "duratoin"\. Use name, duration, .*Keep your own data under the shot's "app" object/;
  assert.throws(() => sampleCruVideo(recipe, 0), expected);
  const result = validateCruVideo(recipe);
  assert.equal(result.ok, false);
  assert.match(result.problems[0].message, expected);
});

test('app data must be an object', () => {
  const result = validateCruVideo(recipeWithShotFields({ app: 'Opening' }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems.map(problem => problem.path), ['timeline.shots[0].app']);
});
