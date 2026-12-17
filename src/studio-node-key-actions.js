// Move and delete the keys a node has at one time, as one undo step each. `host` is { recipe(), requireNode, commitNodeTracks }.
import { deleteNodeKeysFromTracks, moveNodeKeysInTracks, nodeKeyTimesIn, validatedKeyTime } from './studio-node-poses.js';
import {
  applyBlendToNeighbourKeysToTracks,
  applyBreakdownKeysToTracks,
  applyPushRelaxKeysToTracks,
  insertInBetweenKeysInTracks,
  validatedInBetweenFactor,
} from './studio-in-between-key.js';
import { KEYFRAME_TIME_TOLERANCE } from './studio-property-keys.js';

function keyTracksOrThrow(host, recipe, nodeId, time) {
  host.requireNode(recipe, nodeId);
  const tracks = recipe.motion?.tracks ?? [];
  if (!nodeKeyTimesIn(tracks, nodeId).some(keyTime => Math.abs(keyTime - time) < KEYFRAME_TIME_TOLERANCE)) {
    throw new RangeError(`Node "${nodeId}" has no key at ${time} s.`);
  }
  return tracks;
}

export function createNodeKeyActions(host) {
  return {
    /** Moves every key of the node at `fromTime` to `toTime`; a key already at `toTime` is replaced. */
    moveNodeKeyframe(nodeId, fromTime, toTime) {
      const recipe = host.recipe();
      const sourceTime = validatedKeyTime(fromTime, 'fromTime');
      const targetTime = validatedKeyTime(toTime, 'toTime');
      const tracks = keyTracksOrThrow(host, recipe, nodeId, sourceTime);
      if (Math.abs(sourceTime - targetTime) < KEYFRAME_TIME_TOLERANCE) {
        return recipe.motion;
      }
      const duration = Math.max(recipe.motion.duration ?? 0, targetTime);
      return host.commitNodeTracks(recipe, moveNodeKeysInTracks(tracks, nodeId, sourceTime, targetTime), duration, nodeId);
    },
    /** Deletes every key of the node at `time`; a track left empty is removed. */
    deleteNodeKeyframe(nodeId, time) {
      const recipe = host.recipe();
      const keyTime = validatedKeyTime(time, 'time');
      const tracks = keyTracksOrThrow(host, recipe, nodeId, keyTime);
      return host.commitNodeTracks(recipe, deleteNodeKeysFromTracks(tracks, nodeId, keyTime), recipe.motion.duration, nodeId);
    },
    /** Writes a key at `time` on each channel with a key on both sides, `factor` (0 to 1, default 0.5) of the way from the previous key to the next. */
    insertNodeInBetweenKey(nodeId, time, factor) {
      const recipe = host.recipe();
      host.requireNode(recipe, nodeId);
      const keyTime = validatedKeyTime(time, 'time');
      const amount = validatedInBetweenFactor(factor);
      const tracks = recipe.motion?.tracks ?? [];
      const nextTracks = insertInBetweenKeysInTracks(tracks, nodeId, keyTime, amount);
      return host.commitNodeTracks(recipe, nextTracks, recipe.motion.duration, nodeId);
    },
    /** Inserts or updates a breakdown key at `time` across channels of `targetId`, with overshoot factor [-0.5, 1.5]. */
    breakdownNodeKeys(targetId, time, factor, options = {}) {
      const recipe = host.recipe();
      const kind = options.kind ?? 'node';
      if (kind === 'node') {
        host.requireNode(recipe, targetId);
      }
      const tracks = recipe.motion?.tracks ?? [];
      const result = applyBreakdownKeysToTracks(tracks, targetId, time, factor, options);
      return host.commitNodeTracks(recipe, result.tracks, recipe.motion?.duration ?? 4, kind === 'node' ? targetId : null);
    },
    /** Pushes (factor > 0) or relaxes (factor < 0) interior keys of `targetId` between neighbouring keys. */
    pushRelaxNodeKeys(targetId, factor, options = {}) {
      const recipe = host.recipe();
      const kind = options.kind ?? 'node';
      if (kind === 'node') {
        host.requireNode(recipe, targetId);
      }
      const tracks = recipe.motion?.tracks ?? [];
      const result = applyPushRelaxKeysToTracks(tracks, targetId, factor, options);
      return host.commitNodeTracks(recipe, result.tracks, recipe.motion?.duration ?? 4, kind === 'node' ? targetId : null);
    },
    /** Blends interior keys of `targetId` toward previous (factor < 0) or next (factor > 0) neighbour. */
    blendNodeKeysToNeighbour(targetId, factor, options = {}) {
      const recipe = host.recipe();
      const kind = options.kind ?? 'node';
      if (kind === 'node') {
        host.requireNode(recipe, targetId);
      }
      const tracks = recipe.motion?.tracks ?? [];
      const result = applyBlendToNeighbourKeysToTracks(tracks, targetId, factor, options);
      return host.commitNodeTracks(recipe, result.tracks, recipe.motion?.duration ?? 4, kind === 'node' ? targetId : null);
    },
  };
}
