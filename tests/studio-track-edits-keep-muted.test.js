// Issue 3963: every edit of a muted motion track keeps its `muted` flag, and a bake refuses a muted track instead of replacing it.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import {
  addTrackModifier,
  editChannelKey,
  removeChannelKey,
  setTrackInterpolation,
  upsertChannelKeyframeTrack,
} from '../src/studio-property-keys.js';
import { deleteNodeKeysFromTracks, moveNodeKeysInTracks } from '../src/studio-node-poses.js';

function mutedTracks() {
  return [{
    kind: 'node', id: 'hero', property: 'translation', muted: true,
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [1, 0, 0] }, { time: 2, value: [2, 0, 0] }],
  }];
}

const target = { kind: 'node', id: 'hero', property: 'translation' };

test('each track edit keeps the muted flag', () => {
  const edits = {
    'move a key in time': tracks => editChannelKey(tracks, target, 1, { time: 1.5 }),
    'change a key value': tracks => editChannelKey(tracks, target, 1, { value: [4, 0, 0] }),
    'add a key': tracks => upsertChannelKeyframeTrack(tracks, target, 0.5, [0.5, 0, 0]),
    'delete a key': tracks => removeChannelKey(tracks, target, 1),
    'change interpolation': tracks => setTrackInterpolation(tracks, target, 'STEP'),
    'add a modifier': tracks => addTrackModifier(tracks, target, { type: 'noise', strength: 0.1, scale: 1 }),
    'move the part keys': tracks => moveNodeKeysInTracks(tracks, 'hero', 1, 1.5),
    'delete the part keys at a time': tracks => deleteNodeKeysFromTracks(tracks, 'hero', 1),
  };
  for (const [name, edit] of Object.entries(edits)) {
    const [track] = edit(mutedTracks());
    assert.equal(track?.muted, true, `${name} dropped muted`);
  }
});

test('a bake refuses a part with a muted track and leaves the track as it is', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.6, 0.6] }],
    nodes: [{ id: 'hero', geometry: 'box', material: 'paint' }],
    motion: { duration: 2, loop: false, tracks: mutedTracks() },
  });
  assert.throws(
    () => scene.apply([{ type: 'bake-motion', nodes: ['hero'] }], { expectedRevision: scene.revision }),
    /muted translation track/,
  );
  assert.equal(scene.exportRecipe().motion.tracks[0].muted, true);
  assert.equal(scene.exportRecipe().motion.tracks[0].keyframes.length, 3);
});
