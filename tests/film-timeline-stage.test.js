import test from 'node:test';
import assert from 'node:assert/strict';
import { FILM_LOOK_PRESETS } from '../src/film-look-presets.js';
import { filmStageChangesFrame, normalizeFilmTimeline, sampleFilmTimeline } from '../src/film-timeline.js';
import { hiddenNodeIds, recipeUsesVisibility } from '../src/agent-node-visibility.js';
import { sampleCruVideo, validateCruVideo } from '../src/cru-v2-video.js';

const RECIPE = { camera: { eye: [0, 1, 6], target: [0, 0, 0], fov: 40 }, nodes: [{ id: 'lid' }, { id: 'base' }] };

function timelineWith(secondShot) {
  return { shots: [{ name: 'wide', duration: 2 }, { name: 'close', duration: 2, ...secondShot }] };
}

test('mode and stageOverride are accepted and copied in a canonical form', () => {
  const stageOverride = { look: 'charcoal-rim', background: '#ABCDEF', exposure: 1.5, hiddenNodes: ['lid'] };
  const normalized = normalizeFilmTimeline(timelineWith({ mode: '2d', stageOverride }), RECIPE);
  assert.equal(normalized.shots[1].mode, '2d');
  assert.deepEqual(normalized.shots[1].stageOverride, { ...stageOverride, background: '#abcdef' });
  assert.equal('stageOverride' in normalizeFilmTimeline(timelineWith({ stageOverride: {} }), RECIPE).shots[1], false);
});

test('each bad stage field names what to pass instead', () => {
  const bad = (shot, pattern) => assert.throws(() => normalizeFilmTimeline(timelineWith(shot), RECIPE), pattern);
  bad({ mode: 'vr' }, /mode must be one of 3d, 2d, hybrid/);
  bad({ stageOverride: 'dark' }, /stageOverride must be a plain object/);
  bad({ stageOverride: { nodeOverrides: { lid: { visible: false } } } }, /nodeOverrides is not supported.*Use look, background, exposure, hiddenNodes/);
  bad({ stageOverride: { fog: 1 } }, /unsupported field "fog". Use look/);
  bad({ stageOverride: { look: 'neon' } }, /look must be one of studio-clean, charcoal-rim, warm-clay/);
  bad({ stageOverride: { background: 'red' } }, /background must be a colour written #rrggbb/);
  bad({ stageOverride: { exposure: 0 } }, /exposure must be a number from 0.01 to 16/);
  bad({ stageOverride: { hiddenNodes: 'lid' } }, /hiddenNodes must be a list of at most 64/);
  bad({ stageOverride: { hiddenNodes: ['lid', 'lid'] } }, /lists node "lid" twice/);
  bad({ stageOverride: { hiddenNodes: ['ghost'] } }, /node "ghost", which the scene does not have.*lid, base/);
  bad({ stageOverride: { hiddenNodes: Array.from({ length: 65 }, (_, index) => `n${index}`) } }, /at most 64/);
});

test('a recipe without nodes accepts any hidden node id', () => {
  const recipe = { camera: RECIPE.camera };
  assert.equal(normalizeFilmTimeline(timelineWith({ stageOverride: { hiddenNodes: ['ghost'] } }), recipe).shots[1].stageOverride.hiddenNodes[0], 'ghost');
});

test('a shot without stage fields samples without a stage, and a look preset resolves into the sample', () => {
  const timeline = normalizeFilmTimeline(timelineWith({ stageOverride: { look: 'warm-clay', exposure: 2, hiddenNodes: ['lid'] } }), RECIPE);
  assert.equal('stage' in sampleFilmTimeline(timeline, RECIPE, 1), false);
  const preset = FILM_LOOK_PRESETS.find(entry => entry.id === 'warm-clay');
  const { stage } = sampleFilmTimeline(timeline, RECIPE, 3);
  assert.deepEqual(stage.environment, { setup: 'daylight', look: 'warm', skyTop: [...preset.skyTop], skyBottom: [...preset.skyBottom] });
  assert.equal(stage.exposure, 2);
  assert.equal(stage.background, preset.background);
  assert.deepEqual(stage.hiddenNodes, ['lid']);
  assert.equal(stage.mode, 'hybrid');
  assert.equal(filmStageChangesFrame(stage), true);
});

test('a background makes the sky one flat colour and a mode alone changes no frame', () => {
  const timeline = normalizeFilmTimeline(timelineWith({ mode: '3d', stageOverride: { background: '#ff8000' } }), RECIPE);
  const { stage } = sampleFilmTimeline(timeline, RECIPE, 3);
  assert.deepEqual(stage.environment.skyTop, [1, 128 / 255, 0]);
  assert.deepEqual(stage.environment.skyTop, stage.environment.skyBottom);
  const modeOnly = sampleFilmTimeline(normalizeFilmTimeline(timelineWith({ mode: '2d' }), RECIPE), RECIPE, 3).stage;
  assert.equal(filmStageChangesFrame(modeOnly), false);
});

test('a look with its own background keeps the preset sky, and a different background recolours it', () => {
  const preset = FILM_LOOK_PRESETS.find(entry => entry.id === 'charcoal-rim');
  const stageOf = stageOverride => sampleFilmTimeline(normalizeFilmTimeline(timelineWith({ stageOverride }), RECIPE), RECIPE, 3).stage;
  const studioWritten = stageOf({ look: 'charcoal-rim', background: preset.background.toUpperCase(), exposure: 1.08 });
  assert.deepEqual(studioWritten.environment.skyTop, [...preset.skyTop]);
  assert.deepEqual(studioWritten.environment.skyBottom, [...preset.skyBottom]);
  assert.equal(studioWritten.background, preset.background);
  const recoloured = stageOf({ look: 'charcoal-rim', background: '#ff8000' });
  assert.deepEqual(recoloured.environment.skyTop, [1, 128 / 255, 0]);
  assert.equal(recoloured.environment.setup, preset.setup);
});

test('an empty nodeOverrides from a Studio file is read as absent', () => {
  const shot = normalizeFilmTimeline(timelineWith({ stageOverride: { look: 'warm-clay', nodeOverrides: {} } }), RECIPE).shots[1];
  assert.deepEqual(shot.stageOverride, { look: 'warm-clay' });
  assert.equal('stageOverride' in normalizeFilmTimeline(timelineWith({ stageOverride: { nodeOverrides: {} } }), RECIPE).shots[1], false);
});

test('a crossfade carries the outgoing shot stage', () => {
  const timeline = normalizeFilmTimeline({ shots: [
    { name: 'wide', duration: 2, stageOverride: { exposure: 2 } },
    { name: 'close', duration: 2, transition: { kind: 'crossfade', duration: 1 } },
  ] }, RECIPE);
  const sample = sampleFilmTimeline(timeline, RECIPE, 2.2);
  assert.equal(sample.blend.stage.exposure, 2);
  assert.equal('stage' in sample, false);
});

test('a shot that hides nodes makes the recipe use visibility, and the nodes and their children hide', () => {
  const recipe = { ...RECIPE, nodes: [{ id: 'lid' }, { id: 'knob', parent: 'lid' }, { id: 'base' }] };
  assert.equal(recipeUsesVisibility({ ...recipe, timeline: { shots: [{ name: 'a', duration: 1 }] } }), false);
  const withTimeline = { ...recipe, timeline: { shots: [{ name: 'a', duration: 1, stageOverride: { hiddenNodes: ['lid'] } }] } };
  assert.equal(recipeUsesVisibility(withTimeline), true);
  assert.deepEqual([...hiddenNodeIds(withTimeline, null, new Set(), new Set(['lid']))].sort(), ['knob', 'lid']);
  assert.equal(hiddenNodeIds(withTimeline, null, new Set()).size, 0);
});

test('the Studio adapter reads stage fields through the standard and stays lenient for old files', () => {
  const recipe = { ...RECIPE, timeline: { shots: [
    { name: 'a', duration: 2, mode: '2d', stageOverride: { look: 'studio-clean', hiddenNodes: ['lid'], exposure: 1.2, nodeOverrides: { lid: {} } } },
    { name: 'b', duration: 2, stageOverride: { look: 'my-own-look', background: 'teal', exposure: 99, hiddenNodes: ['lid', 'lid'], extra: true } },
  ] } };
  assert.equal(validateCruVideo(recipe).ok, true);
  const first = sampleCruVideo(recipe, 1);
  assert.equal(first.mode, '2d');
  assert.equal(first.exposure, 1.2);
  assert.equal(first.hiddenNodes.has('lid'), true);
  assert.equal(first.environment.look, 'studio-clean');
  assert.deepEqual(first.nodeOverrides, { lid: {} });
  assert.equal(first.stage.look, 'studio-clean');
  assert.equal(first.stage.environment.look, 'cool');
  const second = sampleCruVideo(recipe, 3);
  assert.equal(second.mode, 'hybrid');
  assert.deepEqual([...second.hiddenNodes], ['lid']);
  assert.equal(second.exposure, 99, 'Studio reads the raw exposure');
  assert.equal(second.stage.exposure, 16, 'the resolved stage is clamped');
});

test('sampleCruVideo hands Studio the raw hidden list, background and exposure it always read', () => {
  const manyIds = Array.from({ length: 70 }, (_, index) => `part-${index}`);
  const recipe = { ...RECIPE, timeline: { shots: [
    { name: 'a', duration: 2, stageOverride: { hiddenNodes: ['Imported Part', ...manyIds] } },
    { name: 'b', duration: 2, stageOverride: { look: 'warm-clay' } },
  ] } };
  const first = sampleCruVideo(recipe, 1);
  assert.equal(first.hiddenNodes.has('Imported Part'), true);
  assert.equal(first.hiddenNodes.size, 71);
  const lookOnly = sampleCruVideo(recipe, 3);
  assert.equal(lookOnly.exposure, 1, 'a look alone leaves the exposure to the recipe, as before');
  assert.equal(lookOnly.background, '#111114');
  assert.equal(lookOnly.stage.exposure, 1);
});
