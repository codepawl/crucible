// Move and delete the keys a node has at one time, as one undo step each. `host` is { recipe(), requireNode, commitNodeTracks }.
import { deleteNodeKeysFromTracks, moveNodeKeysInTracks, nodeKeyTimesIn, validatedKeyTime } from './studio-node-poses.js';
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
  };
}
