// Issue 3963: a motion track with muted: true keeps its keys but is never sampled, so its part holds the base value.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { compileAgentMotion, normalizeAgentMotion } from '../src/agent-motion.js';
import { createAgentScene } from '../src/agent-scene.js';
import { exportGlb } from '../src/export.js';
import { omittedFromGlb } from '../src/glb-export-omissions.js';
import { hasBakedNodeTracks, bakeMovingPartTracks, motionClip } from '../src/glb-export-motion.js';

const recipe = { nodes: [{ id: 'arm' }, { id: 'leg' }], materials: [], camera: { eye: [1, 0, 0], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 } };
const armTrack = (extra = {}) => ({ kind: 'node', id: 'arm', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 0, 0] }], ...extra });
const legTrack = { kind: 'node', id: 'leg', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [0, 6, 0] }] };
const motionOf = tracks => ({ duration: 2, tracks });
const translationAt = (sampler, id, time) => {
  const value = sampler.sample(time).nodes.get(id)?.translation;
  return value && Array.from(value);
};

test('a muted channel is not sampled while the other track keeps playing', () => {
  const sampler = compileAgentMotion(motionOf([armTrack({ muted: true }), legTrack]), recipe);
  for (const time of [0, 0.5, 1.25, 2]) {
    assert.equal(translationAt(sampler, 'arm', time), undefined, `arm at ${time}`);
    assert.ok(Math.abs(translationAt(sampler, 'leg', time)[1] - 3 * time) < 1e-9, `leg at ${time}`);
  }
});

test('keys stay byte-identical and unmuting restores the playback', () => {
  const muted = normalizeAgentMotion(motionOf([armTrack({ muted: true }), legTrack]), recipe);
  const playing = normalizeAgentMotion(motionOf([armTrack(), legTrack]), recipe);
  assert.equal(muted.tracks[0].muted, true);
  assert.equal(playing.tracks[0].muted, undefined);
  assert.equal(JSON.stringify(muted.tracks[0].keyframes), JSON.stringify(playing.tracks[0].keyframes));
  const unmuted = compileAgentMotion(motionOf([armTrack({ muted: false }), legTrack]), recipe);
  const reference = compileAgentMotion(playing, recipe, { normalized: true });
  for (const time of [0, 0.7, 2]) assert.deepEqual(translationAt(unmuted, 'arm', time), translationAt(reference, 'arm', time));
  assert.deepEqual(translationAt(reference, 'arm', 1), [2, 0, 0]);
});

test('a muted track still counts toward the clip length', () => {
  const onlyMuted = normalizeAgentMotion(motionOf([armTrack({ muted: true })]), recipe);
  assert.equal(onlyMuted.duration, 2);
  const sampler = compileAgentMotion(onlyMuted, recipe, { normalized: true });
  assert.equal(translationAt(sampler, 'arm', 2), undefined);
  const longer = normalizeAgentMotion({ duration: 5, tracks: [armTrack({ muted: true }), legTrack] }, recipe);
  assert.equal(longer.duration, 5);
});

test('muted must be a boolean and the error says what to pass', () => {
  assert.throws(() => normalizeAgentMotion(motionOf([armTrack({ muted: 'yes' })]), recipe), /motion\.tracks\[0\]\.muted: got .*expected true or false/);
});

test('a muted camera track leaves the camera on the recipe', () => {
  const cameraTrack = { kind: 'camera', property: 'fov', muted: true, keyframes: [{ time: 0, value: 30 }, { time: 2, value: 90 }] };
  const sampler = compileAgentMotion(motionOf([cameraTrack, legTrack]), recipe);
  assert.equal(sampler.sample(1).camera, null);
});

function sceneWith(tracks) {
  return createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'paint' }],
    camera: { eye: [3, 2, 4], target: [0, 0.5, 0], fov: 45 },
    nodes: [{ id: 'arm', geometry: 'box', material: 'paint' }, { id: 'leg', geometry: 'box', material: 'paint', translation: [3, 0, 0] }],
    motion: { duration: 2, tracks },
  });
}

test('a muted track is not exported as animation and the export says so', () => {
  const exportedWith = (...tracks) => {
    const scene = sceneWith(tracks);
    const { motion } = scene.exportRecipe();
    const baked = bakeMovingPartTracks(scene, motion);
    return { baked, recipe: scene.exportRecipe(), glb: exportGlb(scene.parts, baked.length ? { clips: [motionClip(motion, baked)] } : {}) };
  };
  const playing = exportedWith(armTrack(), legTrack);
  const mutedArm = exportedWith(armTrack({ muted: true }), legTrack);
  assert.ok(playing.baked.length > mutedArm.baked.length);
  assert.ok(mutedArm.baked.length > 0);
  assert.equal(hasBakedNodeTracks(exportedWith(armTrack({ muted: true })).recipe), false);
  assert.equal(hasBakedNodeTracks(mutedArm.recipe), true);
  assert.ok(omittedFromGlb(mutedArm.recipe, { nodeTracks: true }).some(line => /^motion tracks \(1: /.test(line)));
  assert.deepEqual(omittedFromGlb(playing.recipe, { nodeTracks: true }).filter(line => /motion tracks/.test(line)), []);
});
