import test from 'node:test';
import assert from 'node:assert/strict';
import { filmTimelineComposites, normalizeFilmTimeline, sampleFilmTimeline } from '../src/film-timeline.js';
import { normalizeJobSettings } from '../scripts/agent-render-jobs.mjs';

const STATIC_RECIPE = { format: 'crucible.scene', schemaVersion: 2, camera: { eye: [0, 1, 6], target: [0, 0, 0], fov: 40 } };
const MOVING_RECIPE = { ...STATIC_RECIPE, motion: { duration: 10, loop: false, tracks: [] } };

function timelineWith(secondShot, extra = {}) {
  return { shots: [{ name: 'wide', duration: 2 }, { name: 'close', duration: 2, ...secondShot }], ...extra };
}

test('a shot without a transition stays a hard cut and old timelines normalize to the same JSON', () => {
  const legacy = { shots: [{ name: 'a', duration: 2 }, { name: 'b', duration: 3, dip: 1, camera: { eye: [0, 1, 2] } }] };
  assert.equal(JSON.stringify(normalizeFilmTimeline(legacy, STATIC_RECIPE)), '{"shots":[{"name":"a","duration":2},{"name":"b","duration":3,"dip":1,"camera":{"eye":[0,1,2]}}]}');
  const cut = normalizeFilmTimeline(timelineWith({ transition: 'cut' }), STATIC_RECIPE);
  assert.equal(cut.shots[1].transition, undefined);
  const sample = sampleFilmTimeline(cut, STATIC_RECIPE, 2.01);
  assert.equal(sample.brightness, 1);
  assert.equal('blend' in sample, false);
  assert.equal('dipColor' in sample, false);
});

test('a bare dip or crossfade takes the default length and the easing of its kind', () => {
  const dip = normalizeFilmTimeline(timelineWith({ transition: 'dip' }), STATIC_RECIPE).shots[1].transition;
  assert.deepEqual(dip, { kind: 'dip', duration: 0.5, easing: 'linear' });
  const crossfade = normalizeFilmTimeline(timelineWith({ transition: 'crossfade' }), STATIC_RECIPE).shots[1].transition;
  assert.deepEqual(crossfade, { kind: 'crossfade', duration: 0.5, easing: 'smooth' });
  assert.deepEqual(normalizeFilmTimeline(timelineWith({ transition: crossfade }), STATIC_RECIPE).shots[1].transition, crossfade);
});

test('dip: n and a dip transition of the same length sample identically', () => {
  const legacy = normalizeFilmTimeline(timelineWith({ dip: 1 }), STATIC_RECIPE);
  const alias = normalizeFilmTimeline(timelineWith({ transition: { kind: 'dip', duration: 1 } }), STATIC_RECIPE);
  for (const time of [0, 0.5, 1.5, 1.75, 2, 2.25, 2.5, 3, 4]) {
    assert.deepEqual(sampleFilmTimeline(alias, STATIC_RECIPE, time), sampleFilmTimeline(legacy, STATIC_RECIPE, time), `time ${time}`);
  }
});

test('dip and transition on one shot say which one to keep', () => {
  assert.throws(() => normalizeFilmTimeline(timelineWith({ dip: 1, transition: 'dip' }), STATIC_RECIPE), /sets both dip and transition\. Keep one: dip: 1 or transition/);
});

test('mode and stageOverride are Studio-only and say so', () => {
  assert.throws(() => normalizeFilmTimeline(timelineWith({ mode: '2d' }), STATIC_RECIPE), /"mode" is Studio-only/);
  assert.throws(() => normalizeFilmTimeline(timelineWith({ stageOverride: { exposure: 2 } }), STATIC_RECIPE), /"stageOverride" is Studio-only/);
});

test('timeline aspect is optional and checked', () => {
  assert.equal(normalizeFilmTimeline(timelineWith({}, { aspect: '9:16' }), STATIC_RECIPE).aspect, '9:16');
  assert.throws(() => normalizeFilmTimeline(timelineWith({}, { aspect: '21:9' }), STATIC_RECIPE), /aspect must be one of 16:9, 9:16, 1:1/);
});

test('a dip colour is linear RGB, black is the default and dropped, and a coloured dip names its colour in the sample', () => {
  const white = normalizeFilmTimeline(timelineWith({ transition: { kind: 'dip', duration: 1, color: [1, 1, 1] } }), STATIC_RECIPE);
  assert.deepEqual(white.shots[1].transition.color, [1, 1, 1]);
  assert.equal(sampleFilmTimeline(white, STATIC_RECIPE, 2).dipColor.join(), '1,1,1');
  assert.equal('dipColor' in sampleFilmTimeline(white, STATIC_RECIPE, 3), false);
  const black = normalizeFilmTimeline(timelineWith({ transition: { kind: 'dip', duration: 1, color: [0, 0, 0] } }), STATIC_RECIPE);
  assert.equal('color' in black.shots[1].transition, false);
  assert.throws(() => normalizeFilmTimeline(timelineWith({ transition: { kind: 'dip', color: [2, 0, 0] } }), STATIC_RECIPE), /color\[0\] must be a number from 0 to 1/);
  assert.throws(() => normalizeFilmTimeline(timelineWith({ transition: { kind: 'crossfade', color: [1, 1, 1] } }), STATIC_RECIPE), /color applies to a dip only/);
});

test('a crossfade samples the live outgoing shot with a mix that ramps over the first seconds of the incoming shot', () => {
  const timeline = normalizeFilmTimeline({ shots: [
    { name: 'wide', duration: 2, camera: { eye: [9, 1, 1] }, focusDistance: 4 },
    { name: 'close', duration: 2, transition: { kind: 'crossfade', duration: 1, easing: 'linear' } },
  ] }, STATIC_RECIPE);
  const start = sampleFilmTimeline(timeline, STATIC_RECIPE, 2);
  const middle = sampleFilmTimeline(timeline, STATIC_RECIPE, 2.5);
  const end = sampleFilmTimeline(timeline, STATIC_RECIPE, 3);
  assert.equal(start.blend.mix, 0);
  assert.equal(middle.blend.mix, 0.5);
  assert.equal(end.blend, undefined);
  assert.equal(start.shotIndex, 1);
  assert.equal(middle.blend.shotIndex, 0);
  assert.deepEqual(middle.blend.camera, { eye: [9, 1, 1] });
  assert.deepEqual(middle.blend.depthOfField, { focusDistance: 4 });
  assert.deepEqual(sampleFilmTimeline(timeline, STATIC_RECIPE, 2.5), middle);
  assert.equal(sampleFilmTimeline(timeline, STATIC_RECIPE, 1.99).blend, undefined);
});

test('a smooth crossfade eases the mix and the outgoing shot keeps its own motion clock', () => {
  const timeline = normalizeFilmTimeline({ shots: [
    { name: 'wide', duration: 2 },
    { name: 'close', duration: 2, motionStart: 6, transition: { kind: 'crossfade', duration: 1 } },
  ] }, MOVING_RECIPE);
  const quarter = sampleFilmTimeline(timeline, MOVING_RECIPE, 2.25);
  assert.equal(quarter.blend.mix, 0.25 * 0.25 * (3 - 2 * 0.25));
  assert.equal(quarter.motionTime, 6.25);
  assert.equal(quarter.blend.motionTime, 2.25);
});

test('a crossfade is refused where it cannot work and says how to fix it', () => {
  assert.throws(() => normalizeFilmTimeline({ shots: [{ name: 'a', duration: 2, transition: 'crossfade' }] }, STATIC_RECIPE), /first shot, so a crossfade has nothing to fade from/);
  assert.throws(() => normalizeFilmTimeline(timelineWith({ transition: { kind: 'crossfade', duration: 3 } }), STATIC_RECIPE), /crossfade lasts 3 s but the shot lasts 2 s/);
  assert.throws(() => normalizeFilmTimeline({ shots: [{ name: 'a', duration: 2 }, { name: 'b', duration: 2, transition: { kind: 'crossfade', duration: 1.5 } }, { name: 'c', duration: 2, dip: 1.2 }] }, STATIC_RECIPE), /do not both fit/);
  assert.throws(() => normalizeFilmTimeline(timelineWith({ transition: { kind: 'crossfade', duration: 0.5, easing: 'bounce' } }), STATIC_RECIPE), /easing must be one of linear, smooth/);
});

test('a crossfade checks that the outgoing shot still has motion to play', () => {
  const shortMotion = { ...STATIC_RECIPE, motion: { duration: 2.4, loop: false, tracks: [] } };
  assert.throws(() => normalizeFilmTimeline(timelineWith({ motionStart: 0, transition: { kind: 'crossfade', duration: 0.5 } }), shortMotion), /running to 2\.5 s but the motion lasts 2\.4 s/);
  const loops = { ...STATIC_RECIPE, motion: { duration: 2.4, loop: true, tracks: [] } };
  assert.doesNotThrow(() => normalizeFilmTimeline(timelineWith({ motionStart: 0, transition: { kind: 'crossfade', duration: 0.5 } }), loops));
});

test('the page compositor is needed only by a crossfade or a coloured dip', () => {
  const plain = normalizeFilmTimeline(timelineWith({ dip: 1 }), STATIC_RECIPE);
  assert.deepEqual(filmTimelineComposites(plain), { crossfade: false, dipColor: false });
  const fade = normalizeFilmTimeline(timelineWith({ transition: 'crossfade' }), STATIC_RECIPE);
  assert.equal(filmTimelineComposites(fade).crossfade, true);
  const coloured = normalizeFilmTimeline(timelineWith({ transition: { kind: 'dip', color: [1, 1, 1] } }), STATIC_RECIPE);
  assert.equal(filmTimelineComposites(coloured).dipColor, true);
});

test('render jobs refuse passes, transparent and float output with a crossfade', () => {
  const recipe = { ...STATIC_RECIPE, timeline: normalizeFilmTimeline(timelineWith({ transition: 'crossfade' }), STATIC_RECIPE) };
  for (const [input, message] of [
    [{ kind: 'stills', passes: ['depth'] }, /render passes/],
    [{ kind: 'stills', transparent: true }, /transparent output/],
    [{ kind: 'stills', format: 'exr' }, /float output/],
  ]) {
    assert.throws(() => normalizeJobSettings({ width: 160, height: 90, timeline: { start: 0 }, ...input }, [], recipe), message);
  }
});
