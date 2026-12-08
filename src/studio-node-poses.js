import { KEYFRAME_TIME_TOLERANCE, POSE_PROPERTIES, upsertNodeKeyframeTrack } from './studio-property-keys.js';
import { agentSceneModule } from './agent-scene-modules.js';
import { roundValue, roundVector } from './studio-rounding.js';

const MAX_MOTION_SECONDS = 3600;
const REST_POSE = Object.freeze({ translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

export function keyframeIndexAt(keyframes, time) {
  return keyframes.findIndex(keyframe => Math.abs(keyframe.time - time) < KEYFRAME_TIME_TOLERANCE);
}

export function nodeTracksOf(tracks, nodeId) {
  return tracks.filter(track => track.kind === 'node' && track.id === nodeId);
}

/** Sorted distinct times at which a node has a keyframe on any of its node tracks. */
export function nodeKeyTimesIn(tracks, nodeId) {
  const times = [];
  for (const track of nodeTracksOf(tracks, nodeId)) {
    for (const keyframe of track.keyframes) {
      if (!times.some(time => Math.abs(time - keyframe.time) < KEYFRAME_TIME_TOLERANCE)) {
        times.push(keyframe.time);
      }
    }
  }
  return times.sort((first, second) => first - second);
}

// Every key of the node at fromTime moves to toTime; a key already there on the same track is replaced.
export function moveNodeKeysInTracks(tracks, nodeId, fromTime, toTime) {
  const nextTracks = tracks.map(track => structuredClone(track));
  for (const track of nodeTracksOf(nextTracks, nodeId)) {
    const sourceIndex = keyframeIndexAt(track.keyframes, fromTime);
    if (sourceIndex < 0) {
      continue;
    }
    const [moved] = track.keyframes.splice(sourceIndex, 1);
    const occupiedIndex = keyframeIndexAt(track.keyframes, toTime);
    if (occupiedIndex >= 0) {
      track.keyframes.splice(occupiedIndex, 1);
    }
    track.keyframes.push({ ...moved, time: toTime });
    track.keyframes.sort((first, second) => first.time - second.time);
  }
  return nextTracks;
}

// A track left with no keyframe is dropped.
export function deleteNodeKeysFromTracks(tracks, nodeId, time) {
  const nextTracks = tracks.map(track => structuredClone(track));
  for (const track of nodeTracksOf(nextTracks, nodeId)) {
    const index = keyframeIndexAt(track.keyframes, time);
    if (index >= 0) {
      track.keyframes.splice(index, 1);
    }
  }
  return nextTracks.filter(track => track.keyframes.length > 0);
}

export function sameVector(first, second) {
  return first.length === second.length && first.every((component, index) => component === second[index]);
}

// The motion with a key at `time` for each property of `pose` that the node already has a track for; null when none has one.
export function motionWithPoseKeys(motion, nodeId, pose, time) {
  const tracks = motion?.tracks ?? [];
  const keyedProperties = POSE_PROPERTIES.filter(property => pose[property] !== undefined
    && nodeTracksOf(tracks, nodeId).some(track => track.property === property));
  if (keyedProperties.length === 0) {
    return null;
  }
  let nextTracks = tracks;
  for (const property of keyedProperties) {
    nextTracks = upsertNodeKeyframeTrack(nextTracks, nodeId, property, time, pose[property]);
  }
  return { ...motion, duration: Math.max(motion.duration ?? 0, time), tracks: nextTracks };
}

// The pose the node shows at `time`: its authored pose, with every animated property taken from the tracks.
export function authoredNodePose(node) {
  const pose = {};
  for (const property of POSE_PROPERTIES) {
    pose[property] = Array.from(node[property] ?? REST_POSE[property]);
  }
  return pose;
}

export function sampledNodePose(recipe, node, time) {
  const pose = authoredNodePose(node);
  if (nodeTracksOf(recipe.motion?.tracks ?? [], node.id).length === 0) {
    return pose;
  }
  const patch = agentSceneModule('motion').compileAgentMotion(recipe.motion, recipe)?.sample(time).nodes.get(node.id);
  for (const property of POSE_PROPERTIES) {
    if (patch?.[property]) {
      pose[property] = roundVector(patch[property]);
    }
  }
  return pose;
}

export function validatedKeyTime(time, label) {
  if (typeof time !== 'number' || !Number.isFinite(time) || time > MAX_MOTION_SECONDS) {
    throw new RangeError(`${label} must be a number of seconds up to ${MAX_MOTION_SECONDS}, got ${JSON.stringify(time)}.`);
  }
  return roundValue(Math.max(0, time), 1000);
}
