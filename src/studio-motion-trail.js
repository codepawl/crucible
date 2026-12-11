import { mat4 } from 'gl-matrix';
import { agentSceneModule } from './agent-scene-modules.js';

// The path a part travels through space, read from the same compiled motion that plays, so parents, easing, modifiers
// and mutes agree with the picture. The Studio draws it as a thin line with a tick on every translation key.

export const MOTION_TRAIL_MAX_SAMPLES = 240;
const MINIMUM_SAMPLES = 2;
const REST_ROTATION = [0, 0, 0, 1];
const REST_SCALE = [1, 1, 1];
const REST_TRANSLATION = [0, 0, 0];

function translationKeyTimes(motion, nodeId) {
  const times = [];
  for (const track of motion?.tracks ?? []) {
    if (track.kind !== 'node' || track.id !== nodeId || track.property !== 'translation' || track.muted) continue;
    for (const keyframe of track.keyframes ?? []) times.push(keyframe.time);
  }
  return [...new Set(times)].sort((first, second) => first - second);
}

function localMatrixOf(node, patch) {
  return mat4.fromRotationTranslationScale(
    mat4.create(),
    patch?.rotation ?? node.rotation ?? REST_ROTATION,
    patch?.translation ?? node.translation ?? REST_TRANSLATION,
    patch?.scale ?? node.scale ?? REST_SCALE,
  );
}

function worldOriginOf(nodesById, nodeId, patches) {
  const world = mat4.create();
  const chain = [];
  const seen = new Set();
  for (let node = nodesById.get(nodeId); node && !seen.has(node.id); node = nodesById.get(node.parent)) {
    seen.add(node.id);
    chain.unshift(node);
  }
  for (const node of chain) mat4.multiply(world, world, localMatrixOf(node, patches.get(node.id)));
  return [world[12], world[13], world[14]];
}

function sampleTimes(keyTimes, duration, sampleCount) {
  const first = Math.max(0, keyTimes[0]);
  const last = Math.min(duration, keyTimes[keyTimes.length - 1]);
  const keys = keyTimes.filter(time => time >= first && time <= last);
  // The first and last keys sit on the ends of the even grid, so only the keys between them add points.
  const uniformCount = Math.max(MINIMUM_SAMPLES, sampleCount - Math.max(0, keys.length - 2));
  const times = new Set(keys);
  for (let step = 0; step < uniformCount; step++) times.add(first + (last - first) * step / (uniformCount - 1));
  return { times: [...times].sort((a, b) => a - b), keys };
}

/**
 * World-space points along the translation of `nodeId`, with the keys on that track.
 * `recipe` is the scene recipe (its nodes give the parents); `motion` defaults to `recipe.motion`.
 * Returns `{ points, times, keys: [{ time, index }] }`; the lists are empty when the node has fewer than two live translation keys.
 */
export function motionTrailPoints({ recipe, motion = recipe?.motion, nodeId, duration = motion?.duration, sampleCount = MOTION_TRAIL_MAX_SAMPLES }) {
  const empty = { points: [], times: [], keys: [] };
  if (!recipe || !Array.isArray(recipe.nodes)) throw new TypeError('motionTrailPoints needs a scene recipe with nodes. Pass { recipe, nodeId }.');
  if (typeof nodeId !== 'string' || !recipe.nodes.some(node => node.id === nodeId)) throw new RangeError(`motionTrailPoints needs the id of a node in the recipe, got ${JSON.stringify(nodeId)}.`);
  if (!Number.isFinite(duration) || duration <= 0) return empty;
  const keyTimes = translationKeyTimes(motion, nodeId).filter(time => time <= duration);
  if (keyTimes.length < 2) return empty;
  const count = Math.min(MOTION_TRAIL_MAX_SAMPLES, Math.max(MINIMUM_SAMPLES, Math.floor(sampleCount)));
  const sampler = agentSceneModule('motion').compileAgentMotion(motion, recipe);
  if (!sampler) return empty;
  const nodesById = new Map(recipe.nodes.map(node => [node.id, node]));
  const { times, keys } = sampleTimes(keyTimes, duration, count);
  const points = times.map(time => worldOriginOf(nodesById, nodeId, sampler.sample(time).nodes));
  return { points, times, keys: keys.map(time => ({ time, index: times.indexOf(time) })) };
}

/** The point on a trail at `time`, found between the two nearest samples; the ends hold. */
export function trailPointAtTime(trail, time) {
  const { points, times } = trail;
  if (points.length === 0) return null;
  if (time <= times[0]) return points[0];
  const last = times.length - 1;
  if (time >= times[last]) return points[last];
  let upper = 1;
  while (times[upper] < time) upper++;
  const share = (time - times[upper - 1]) / (times[upper] - times[upper - 1]);
  return points[upper - 1].map((value, axis) => value + (points[upper][axis] - value) * share);
}
