// Issue 3752: the motion trail is the path a part travels, read from the compiled motion, with a tick on each translation key.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { MOTION_TRAIL_MAX_SAMPLES, motionTrailPoints, trailPointAtTime } from '../src/studio-motion-trail.js';
import { registeredStudioMenuEntries } from '../src/studio-registry.js';
import { motionTrailSettings, createMotionTrailSettings } from '../src/studio-motion-trail-view.js';

const CAMERA = { eye: [1, 0, 0], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
const track = (extra = {}) => ({ kind: 'node', id: 'ball', property: 'translation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 0, 0] }], ...extra });
const recipeOf = (tracks, nodes = [{ id: 'ball' }]) => ({ nodes, materials: [], camera: CAMERA, motion: { duration: 2, tracks } });
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: ${actual} vs ${expected}`);

test('a linear two-key move gives points on the segment and a tick at each key', () => {
  const trail = motionTrailPoints({ recipe: recipeOf([track()]), nodeId: 'ball', sampleCount: 10 });
  assert.equal(trail.points.length, 10);
  assert.deepEqual(trail.keys.map(key => key.time), [0, 2]);
  assert.deepEqual(trail.keys.map(key => key.index), [0, 9]);
  for (const point of trail.points) {
    near(point[1], 0, 'y');
    assert.ok(point[0] >= -1e-9 && point[0] <= 4 + 1e-9);
  }
  near(trail.points[0][0], 0, 'start');
  near(trail.points[9][0], 4, 'end');
  near(trail.points[1][0] - trail.points[0][0], trail.points[2][0] - trail.points[1][0], 'even spacing');
});

test('an eased move spaces its points unevenly and still ends on the keys', () => {
  const trail = motionTrailPoints({ recipe: recipeOf([track({ interpolation: 'SMOOTH' })]), nodeId: 'ball', sampleCount: 12 });
  const steps = trail.points.slice(1).map((point, index) => point[0] - trail.points[index][0]);
  assert.ok(Math.max(...steps) > Math.min(...steps) * 2, `steps ${steps.join(', ')}`);
  near(trail.points[0][0], 0, 'start');
  near(trail.points.at(-1)[0], 4, 'end');
});

test('a parented node trails in world space', () => {
  const nodes = [{ id: 'ball', parent: 'rig' }, { id: 'rig', translation: [0, 10, 0], scale: [2, 2, 2] }];
  const trail = motionTrailPoints({ recipe: recipeOf([track()], nodes), nodeId: 'ball', sampleCount: 5 });
  near(trail.points[0][1], 10, 'parent offset');
  near(trail.points.at(-1)[0], 8, 'parent scale');
});

test('a muted track, a missing track and a single key give an empty trail', () => {
  const empty = { points: [], times: [], keys: [] };
  assert.deepEqual(motionTrailPoints({ recipe: recipeOf([track({ muted: true })]), nodeId: 'ball' }), empty);
  assert.deepEqual(motionTrailPoints({ recipe: recipeOf([]), nodeId: 'ball' }), empty);
  assert.deepEqual(motionTrailPoints({ recipe: recipeOf([track({ keyframes: [{ time: 0, value: [1, 1, 1] }] })]), nodeId: 'ball' }), empty);
});

test('the sample count is capped and keyframes stay on the trail', () => {
  const trail = motionTrailPoints({ recipe: recipeOf([track()]), nodeId: 'ball', sampleCount: 100000 });
  assert.ok(trail.points.length <= MOTION_TRAIL_MAX_SAMPLES);
  assert.equal(trail.points.length, MOTION_TRAIL_MAX_SAMPLES);
});

test('an unknown node names the fix', () => {
  assert.throws(() => motionTrailPoints({ recipe: recipeOf([track()]), nodeId: 'nope' }), /id of a node in the recipe/);
});

test('the playhead marker sits between samples', () => {
  const trail = motionTrailPoints({ recipe: recipeOf([track()]), nodeId: 'ball', sampleCount: 5 });
  near(trailPointAtTime(trail, 1)[0], 2, 'middle');
  near(trailPointAtTime(trail, 9)[0], 4, 'held end');
  assert.equal(trailPointAtTime({ points: [], times: [] }, 0), null);
});

test('the Motion trail toggle is off by default and keeps its choice', () => {
  const stored = new Map();
  const storage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  const settings = createMotionTrailSettings(storage);
  assert.equal(settings.get(), false);
  assert.equal(motionTrailSettings().get(), false);
  settings.set(true);
  assert.equal(createMotionTrailSettings(storage).get(), true);
  assert.throws(() => settings.set('yes'), /true or false/);
});

test('View menu lists Motion trail, off by default', () => {
  const entry = registeredStudioMenuEntries('view').find(candidate => candidate.label === 'Motion trail');
  assert.ok(entry, 'View menu has a Motion trail row');
  assert.equal(entry.kind, 'toggle');
  assert.equal(entry.isOn({}), false);
});
