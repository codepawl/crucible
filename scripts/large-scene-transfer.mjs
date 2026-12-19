import { Transform } from 'node:stream';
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

export function sceneResources(recipe, sizes, large, maxCombinedBytes) {
  const tracks = recipe.motion?.tracks ?? [];
  const placements = recipe.nodes.filter(node => node.asset);
  const measured = {
    recipeBytes: Buffer.byteLength(JSON.stringify(recipe)),
    assetBytes: sizes.reduce((total, entry) => total + entry.bytes, 0),
    assets: sizes.length,
    placements: placements.length,
    animatedPlacements: placements.filter(node => node.asset.clip).length,
    tracks: tracks.length,
    keyframes: tracks.reduce((total, track) => total + track.keyframes.length, 0),
    keyframesPerTrack: tracks.reduce((maximum, track) => Math.max(maximum, track.keyframes.length), 0),
  };
  const limits = {
    recipeBytes: large ? LARGE_SCENE.maxRecipeBytes : MIB,
    assetBytes: maxCombinedBytes,
    assets: large ? LARGE_SCENE.maxAssets : 32,
    placements: large ? LARGE_SCENE.maxPlacements : 512,
    animatedPlacements: 16,
    tracks: large ? LARGE_SCENE.maxTracks : 128,
    keyframes: large ? LARGE_SCENE.maxKeyframes : 2048,
    keyframesPerTrack: large ? LARGE_SCENE.maxKeyframesPerTrack : 256,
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
  return { measured, limits, exceeded, largest, uniqueTriangles, textureMiB: Math.round(10 * textureMiB) / 10, advice };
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
