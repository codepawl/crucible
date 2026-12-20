import { Transform } from 'node:stream';
import { ikChannels, keyCapacity, motionLimits, repeatedTime } from '../src/motion-budget.js';
import { keyframeTime, MAX_KEYS_PER_TRACK } from '../src/motion-validation.js';
import { faceTracks } from '../src/face-animation.js';
import { LARGE_SCENE } from '../src/large-scene.js';

const MIB = 1024 * 1024;
export const requestLimit = large => (large ? 16 : 2) * MIB;

// Discard only the offending JSON line. Never pass its tail to the SDK as a new request.
export function boundedInput(maximum, reject) {
  let pending = [];
  let bytes = 0;
  return new Transform({
    transform(chunk, encoding, done) {
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 ? chunk.length : newline;
        bytes += end - start;
        if (bytes <= maximum) pending.push(chunk.subarray(start, end));
        else pending = [];
        if (newline === -1) break;
        if (bytes <= maximum) this.push(Buffer.concat([...pending, Buffer.from('\n')]));
        else reject(bytes);
        pending = [];
        bytes = 0;
        start = end + 1;
      }
      done();
    },
  });
}

function estimateKeys(recipe, limits) {
  const motion = recipe.motion ?? {};
  const tracks = motion.tracks ?? [];
  const channels = tracks.map((track, index) => ({ path: `motion.tracks[${index}].keyframes`, keys: track.keyframes }));
  const result = { total: 0, largestTrack: 0, complete: true };
  if (motion.face !== undefined) {
    // The catalog size pass does not decode an imported rig's morph names.
    if (recipe.nodes.some(node => node.asset)) {
      result.complete = false;
      result.unchecked = 'motion.face needs the morph names of placed assets.';
    } else {
      const definitions = [...(recipe.geometries ?? []), ...recipe.nodes.map(node => node.geo).filter(Boolean)];
      const morphTargets = definitions.flatMap(geometry => geometry.grow ? [geometry.grow.name] :
        [...(geometry.shapeKeys ?? []), ...(geometry.bakedMorphs ?? [])].map(key => key.name));
      const expanded = faceTracks(motion.face, { morphTargets: new Set(morphTargets), duration: motion.duration });
      for (const track of expanded) channels.push({ path: `motion.face.${track.id}.keyframes`, keys: track.keyframes });
    }
  }
  const ik = ikChannels(motion.ik ?? []);
  result.ik = ik.reduce((total, channel) => total + channel.keys.length, 0);
  for (const { path, keys } of [...channels, ...ik]) {
    const maximum = path.startsWith('motion.ik[') ? MAX_KEYS_PER_TRACK : limits.maxKeyframesPerTrack;
    const capacity = keyCapacity(result.total, keys.length, limits.maxKeyframes, maximum);
    if (capacity.excess) result.firstOverflow ??= { path, count: keys.length, ...capacity };
    result.total += keys.length;
    result.largestTrack = Math.max(result.largestTrack, keys.length);
    if (motion.duration !== undefined && !result.duplicate) {
      const times = keys.map(key => ({ time: keyframeTime(key.time, motion.duration, path + '.time') }));
      const index = repeatedTime(times);
      if (index >= 0) result.duplicate = { path: `${path}[${index}].time`, time: times[index].time };
    }
  }
  result.remaining = Math.max(0, limits.maxKeyframes - result.total);
  result.excess = Math.max(0, result.total - limits.maxKeyframes);
  return result;
}

export function sceneResources(recipe, sizes, large, maxCombinedBytes) {
  const tracks = recipe.motion?.tracks ?? [];
  const motion = motionLimits(large);
  const keyframeBudget = estimateKeys(recipe, motion);
  const placements = recipe.nodes.filter(node => node.asset);
  const measured = {
    recipeBytes: Buffer.byteLength(JSON.stringify(recipe)),
    assetBytes: sizes.reduce((total, entry) => total + entry.bytes, 0),
    assets: sizes.length,
    placements: placements.length,
    animatedPlacements: placements.filter(node => node.asset.clip).length,
    tracks: tracks.length,
    keyframes: keyframeBudget.total,
    keyframesPerTrack: keyframeBudget.largestTrack,
  };
  const limits = {
    recipeBytes: large ? LARGE_SCENE.maxRecipeBytes : MIB,
    assetBytes: maxCombinedBytes,
    assets: large ? LARGE_SCENE.maxAssets : 32,
    placements: large ? LARGE_SCENE.maxPlacements : 512,
    animatedPlacements: 16,
    tracks: motion.maxTracks,
    keyframes: motion.maxKeyframes,
    keyframesPerTrack: motion.maxKeyframesPerTrack,
  };
  const exceeded = Object.keys(limits).filter(key => measured[key] > limits[key]);
  const largest = [...sizes].sort((left, right) => right.bytes - left.bytes).slice(0, 5);
  const uniqueTriangles = sizes.reduce((total, entry) => total + (entry.triangles ?? 0), 0);
  const textureMiB = sizes.reduce((total, entry) => total + (entry.textureMiB ?? 0), 0);
  const advice = [];
  if (exceeded.includes('assetBytes')) advice.push('Reduce the largest files or configure --max-asset-bytes on a trusted machine.');
  if (exceeded.includes('animatedPlacements')) advice.push('Use at most 16 placements playing independent clips.');
  if (exceeded.some(key => key !== 'assetBytes' && key !== 'animatedPlacements')) {
    advice.push(large ? 'Split the shot or reduce instances and animation keys.' : 'Use --large-scenes on or split the shot.');
  }
  if (keyframeBudget.duplicate) advice.push(`Use distinct times at ${keyframeBudget.duplicate.path}. Keep one final sample.`);
  if (!keyframeBudget.complete) advice.push(keyframeBudget.unchecked);
  return { measured, limits, exceeded, keyframeBudget, largest, uniqueTriangles, textureMiB: Math.round(10 * textureMiB) / 10, advice };
}

// Keep the browser protocol messages small, also for a single large GLB.
// The handle belongs to this call. Concurrent sessions never share staging state.
export async function sendPreviewInput(target, method, input, largeScene) {
  const call = ({ method, input }) => window.__agentPreview[method](input);
  if (!largeScene || method !== 'create') return target.evaluate(call, { method, input });
  if (!input.assetData) return target.evaluate(call, { method, input: { ...input, largeScene: true } });
  const { assetData, ...fields } = input;
  const staging = await target.evaluateHandle(() => Object.create(null));
  try {
    for (const [id, data] of Object.entries(assetData)) {
      const stride = 4 * MIB;
      for (let offset = 0; offset < data.length; offset += stride) {
        await target.evaluate(({ staging, id, part }) => {
          staging[id] = (staging[id] ?? '') + part;
        }, { staging, id, part: data.slice(offset, offset + stride) });
      }
    }
    return await target.evaluate(call, { method, input: { ...fields, largeScene: true, assetData: staging } });
  } finally {
    await staging.dispose();
  }
}
