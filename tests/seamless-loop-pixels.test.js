// Seamless loops in real pixels (src/seamless-loop.js): grass sway, tree sway, water swell and ripples, drifting volume fog, fog
// carried by a flow field, rain and sky clouds drawn in headless Chrome (SwiftShader, no GPU) from the Vite dev server. With `frame.loop` the frame at T must match the frame at 0,
// and the seam (the last frame of the loop, then frame 0) must change the picture no more than an ordinary frame step does.
// Without the loop the same scene must differ at 0 and T, so the scene really moves. Skips when Chrome cannot start (fails on CI).
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDevServerPage } from './helpers/dev-server-browser.js';

const IMAGE_SIZE = 160;
const FPS = 24;
// One scene per effect, with the loop period and the gap between two neighbouring frames. Sky clouds drift slowly, so their
// loop is long and its frames are far apart.
const EFFECTS = [
  { name: 'grass', period: 2, step: 1 / FPS },
  { name: 'foliage', period: 2, step: 1 / FPS },
  { name: 'water', period: 2, step: 1 / FPS },
  { name: 'waterMirror', period: 2, step: 1 / FPS },
  { name: 'fog', period: 2, step: 1 / FPS },
  { name: 'fogField', period: 2, step: 1 / FPS },
  { name: 'rain', period: 2, step: 1 / FPS },
  { name: 'sky', period: 240, step: 5 },
];
// Mean differences in 8-bit display values over the whole image.
const SAME_FRAME_TOLERANCE = 0.05;
const UNLOOPED_MINIMUM_CHANGE = 0.5;
// The share of the unlooped image contrast a looped frame must keep in the middle of the loop. A plain blend of two moments
// kept 0.64 of the fog's.
const MIDDLE_CONTRAST_MINIMUM = 0.85;

// Draws one scene per effect at the given times, with or without the loop, and returns each frame's RGBA bytes.
async function drawEffect(page, effect, times, loopSeconds, loopEffects) {
  const task = async ({ imageSize, effect, times, loopSeconds, loopEffects }) => {
    const { box } = await import('/src/geometry.js');
    const { CrucibleRenderer } = await import('/src/renderer.js');
    await import('/src/fog-shader.js');
    const { createGrass } = await import('/src/grass.js');
    const { installRain, resolveRain } = await import('/src/rain.js');
    const { scatterVegetation, selectLevels } = await import('/src/vegetation.js');
    const canvas = document.createElement('canvas');
    canvas.width = imageSize;
    canvas.height = imageSize;
    document.body.append(canvas);
    const copy = document.createElement('canvas');
    copy.width = imageSize;
    copy.height = imageSize;
    const copyContext = copy.getContext('2d', { willReadFrequently: true });
    const scaled = (sx, sy, sz, x, y, z) => new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, x, y, z, 1]);
    const ground = { name: 'ground', geometry: box(0, 1), matrix: scaled(20, 0.2, 20, 0, -0.1, 0), material: { id: 'ground', tag: 'surface', color: [0.35, 0.3, 0.22], metallic: 0, roughness: 0.9 } };
    const eye = [0, 1.6, 4.5];
    let target = [0, 0.3, -1];
    let parts = [ground];
    let environment = {};
    let rain = null;
    let mirror = null;
    if (effect === 'grass') parts = [...parts, ...createGrass({ area: { minX: -3, maxX: 3, minZ: -3, maxZ: 3 }, preset: 'meadow', density: 200, eye, seed: 3 }).parts];
    if (effect === 'water') parts = [...parts, { name: 'pond', geometry: box(0, 1), matrix: scaled(12, 0.02, 12, 0, 0.02, -1), material: { id: 'pond', tag: 'water', color: [0.05, 0.18, 0.22], metallic: 0, roughness: 0.05 } }];
    if (effect === 'waterMirror') {
      // Bright posts behind a calm pond that mirrors them: the mirror picture shakes with ripple rates of its own, apart from the water's.
      const { applyWaterReflection, attachWaterReflection } = await import('/src/water-reflection.js');
      const post = { id: 'post', tag: 'surface', color: [1, 1, 1], metallic: 0, roughness: 0.6, emission: 3 };
      for (let index = 0; index < 14; index++) parts.push({ name: `post ${index}`, geometry: box(0, 1), matrix: scaled(0.12, 3, 0.12, -3.25 + index * 0.5, 1.5, -6), material: post });
      parts.push({ name: 'pond', geometry: box(0, 1), matrix: scaled(12, 0.02, 10, 0, 0.02, 0), material: { id: 'pond', tag: 'water', color: [0.05, 0.18, 0.22], metallic: 0, roughness: 0.05 } });
      const reflection = applyWaterReflection(parts);
      parts = reflection.parts;
      mirror = { attach: attachWaterReflection, surface: reflection.surface };
    }
    if (effect === 'fog') environment.volumeFog = { density: 0.6, minimum: [-6, 0, -6], maximum: [6, 3, 6], noiseAmount: 1, noiseScale: 0.8, drift: [0.6, 0, 0.2], steps: 16, maxDistance: 12 };
    if (effect === 'foliage') {
      const trees = scatterVegetation({ area: { minX: -3, maxX: 3, minZ: -5, maxZ: -1 }, density: 0.3, mix: { broadleaf: 1 }, leaves: 'cards', seed: 4 });
      parts = [...parts, ...selectLevels(trees.instances, eye, { cullDistance: 80 }).parts];
      target = [0, 2.2, -3];
    }
    if (effect === 'fogField') {
      // Every cell carries the fog 3 m/s along x and 1 m/s along z, with no constant drift, so only the flow moves it.
      const data = new Float32Array(4 * 4 * 4);
      for (let cell = 0; cell < 16; cell++) data.set([1, 2.5, 3, 1], cell * 4);
      environment.volumeFog = { density: 0.6, minimum: [-6, 0, -6], maximum: [6, 3, 6], noiseAmount: 1, noiseScale: 0.8, drift: [0, 0, 0], flowPeriod: 1.6, steps: 16, maxDistance: 12, field: { width: 4, height: 4, data } };
    }
    if (effect === 'sky') {
      environment = { skyTop: [0.1, 0.25, 0.7], skyBottom: [0.35, 0.5, 0.8], daylight: 1 };
      target = [0, 4.5, -4];
    }
    if (effect === 'rain') rain = resolveRain({ intensity: 1, density: 3000, splashes: true, splashCount: 600, seed: 2 });
    const renderer = new CrucibleRenderer(canvas, parts, { ground: false, world: true, hdr: true, depth: true, samples: 1, pixelRatio: 1, exactFrames: true, environment });
    if (rain) installRain(renderer);
    if (mirror) mirror.attach(renderer, mirror.surface, { updateEvery: 1 });
    renderer.resize();
    const frames = [];
    for (const time of times) {
      const frame = { eye, target, fov: 50, up: [0, 1, 0], time, wind: 0.8, exposure: 1 };
      if (loopSeconds > 0) frame.loop = loopEffects ? { seconds: loopSeconds, effects: loopEffects } : { seconds: loopSeconds };
      if (rain) frame.rain = rain;
      renderer.render(frame);
      renderer.render(frame);
      copyContext.drawImage(canvas, 0, 0, imageSize, imageSize);
      frames.push(Array.from(copyContext.getImageData(0, 0, imageSize, imageSize).data));
    }
    renderer.dispose();
    canvas.remove();
    return frames;
  };
  return page.evaluate(task, { imageSize: IMAGE_SIZE, effect, times, loopSeconds, loopEffects });
}

// The spread of the brightness over the image: how strong the pattern of an effect is in one frame.
function contrast(frame) {
  let sum = 0;
  let squares = 0;
  const count = frame.length / 4;
  for (let index = 0; index < frame.length; index += 4) {
    const brightness = (frame[index] + frame[index + 1] + frame[index + 2]) / 3;
    sum += brightness;
    squares += brightness * brightness;
  }
  return Math.sqrt(Math.max(squares / count - (sum / count) ** 2, 0));
}

function meanDifference(first, second) {
  let sum = 0;
  let count = 0;
  for (let index = 0; index < first.length; index += 4) {
    for (let channel = 0; channel < 3; channel++) sum += Math.abs(first[index + channel] - second[index + channel]);
    count += 3;
  }
  return sum / count;
}

test('every looped effect matches at 0 and T and steps no further across the seam than between ordinary frames', async (context) => {
  await withDevServerPage(context, async (page) => {
    for (const { name: effect, period, step } of EFFECTS) {
      // 0, T, the last frame of the loop, and three ordinary neighbouring pairs inside the loop.
      const times = [0, period, period - step, period * 0.25, period * 0.25 + step, period * 0.5, period * 0.5 + step, period * 0.75, period * 0.75 + step];
      const [start, end, last, ...pairs] = await drawEffect(page, effect, times, period);
      const [unloopedStart, unloopedEnd, unloopedLast, unloopedMiddle] = await drawEffect(page, effect, [0, period, period - step, period * 0.5], 0);
      // pairs[2] is the looped frame in the middle of the loop. A loop that mixes two moments flattens the pattern there.
      const middleContrast = contrast(pairs[2]) / contrast(unloopedMiddle);
      const ordinarySteps = [0, 2, 4].map(index => meanDifference(pairs[index], pairs[index + 1]));
      const largestStep = Math.max(...ordinarySteps);
      const seam = meanDifference(last, start);
      const repeat = meanDifference(start, end);
      const unlooped = meanDifference(unloopedStart, unloopedEnd);
      // What a player shows when it repeats the clip without the loop: the last frame, then frame 0.
      const unloopedSeam = meanDifference(unloopedLast, unloopedStart);
      context.diagnostic(`${effect}: 0 vs T ${repeat.toFixed(3)}, seam ${seam.toFixed(3)}, largest frame step ${largestStep.toFixed(3)}, unlooped 0 vs T ${unlooped.toFixed(3)}, unlooped seam ${unloopedSeam.toFixed(3)}, mid-loop contrast ${middleContrast.toFixed(3)} of unlooped`);
      assert.ok(unlooped >= UNLOOPED_MINIMUM_CHANGE, `${effect}: without a loop the frames at 0 and T differ by only ${unlooped}; the scene does not move enough to test`);
      assert.ok(repeat <= SAME_FRAME_TOLERANCE, `${effect}: the looped frame at T differs from frame 0 by ${repeat} levels on average`);
      assert.ok(middleContrast >= MIDDLE_CONTRAST_MINIMUM, `${effect}: the looped frame at mid-loop keeps only ${middleContrast} of the unlooped contrast; the loop flattens the effect`);
      assert.ok(seam <= largestStep * 1.5 + SAME_FRAME_TOLERANCE, `${effect}: the seam changes ${seam} levels, more than 1.5 times the largest ordinary step ${largestStep}`);
    }
  });
});

test('loop.effects loops only the named effects: grass left out of the list keeps moving past T', async (context) => {
  await withDevServerPage(context, async (page) => {
    const [waterOnlyStart, waterOnlyEnd] = await drawEffect(page, 'grass', [0, 2], 2, ['water']);
    const [windStart, windEnd] = await drawEffect(page, 'grass', [0, 2], 2, ['wind']);
    const leftOut = meanDifference(waterOnlyStart, waterOnlyEnd);
    const named = meanDifference(windStart, windEnd);
    context.diagnostic(`grass with effects ['water']: 0 vs T ${leftOut.toFixed(3)}; with effects ['wind']: ${named.toFixed(3)}`);
    assert.ok(leftOut >= UNLOOPED_MINIMUM_CHANGE, `the wind is not in loop.effects, so the grass must differ at 0 and T; it differs by ${leftOut}`);
    assert.ok(named <= SAME_FRAME_TOLERANCE, `the wind is in loop.effects, so the grass must match at 0 and T; it differs by ${named}`);
  });
});
