// A spot light's beam in volume fog, in real pixels (headless Chrome, SwiftShader, no GPU) from the Vite dev server (#4474).
// The march integrates each light over the whole step and starts the beam at the cone, so the beam is smooth where it is thinnest, just
// in front of the lamp, and its brightness does not depend on the step count. Skips when Chrome cannot start (fails on CI).
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDevServerPage } from './helpers/dev-server-browser.js';

const IMAGE_WIDTH = 320;
const IMAGE_HEIGHT = 180;
// The lamp sits at the middle of the image and points right, so the start of the beam is the patch just right of the middle.
const APEX_PATCH = { left: 166, right: 200, top: 84, bottom: 96 };
const BODY_PATCH = { left: 230, right: 300, top: 70, bottom: 110 };
// Noise of the beam start as the spread of what a 3 x 3 blur leaves, over the patch mean. The jittered point-sampled beam measured 0.92 at 8 steps and 0.17 at 48 here; the integrated one 0.055.
const APEX_NOISE_LIMIT = 0.1;
// What the beam's brightness may move between 8 and 48 steps.
const STEP_INDEPENDENCE_LIMIT = 0.05;

async function drawBeam(page, { steps, lights }) {
  const task = async ({ width, height, steps, lights }) => {
    const { box } = await import('/src/geometry.js');
    const { CrucibleRenderer } = await import('/src/renderer.js');
    await import('/src/fog-shader.js');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    document.body.append(canvas);
    const copy = document.createElement('canvas');
    copy.width = width;
    copy.height = height;
    const copyContext = copy.getContext('2d', { willReadFrequently: true });
    const floor = { name: 'floor', geometry: box(0, 1), matrix: new Float32Array([40, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, 40, 0, 0, -30, 0, 1]), material: { id: 'floor', tag: 'surface', color: [0.2, 0.2, 0.2], metallic: 0, roughness: 0.9 } };
    const spotLights = lights ? [{ position: [0, 0, 0], direction: [1, 0, 0], angle: 0.36, penumbra: 1, radius: 0.5, color: [1, 0.96, 0.88], intensity: 600, range: 18 }] : [];
    const environment = {
      skyTop: [0.004, 0.03, 0.045],
      skyBottom: [0, 0.008, 0.014],
      spotLights,
      volumeFog: { density: 0.07, minimum: [-12, -9, -12], maximum: [12, 9, 12], color: [0.14, 0.34, 0.38], ambient: [0, 0.018, 0.03], steps, anisotropy: 0.65, noiseAmount: 0, noiseScale: 0.35, drift: [0, 0, 0], maxDistance: 13 },
    };
    const renderer = new CrucibleRenderer(canvas, [floor], { ground: false, world: true, hdr: true, depth: true, samples: 1, pixelRatio: 1, exactFrames: true, environment });
    renderer.resize();
    const frame = { eye: [0, 0, 8], target: [0, 0, 0], fov: 50, up: [0, 1, 0], time: 0, exposure: 1.35 };
    renderer.render(frame);
    renderer.render(frame);
    copyContext.drawImage(canvas, 0, 0, width, height);
    const pixels = Array.from(copyContext.getImageData(0, 0, width, height).data);
    renderer.dispose();
    canvas.remove();
    return pixels;
  };
  return page.evaluate(task, { width: IMAGE_WIDTH, height: IMAGE_HEIGHT, steps, lights });
}

function brightnessAt(pixels, column, row) {
  const index = (row * IMAGE_WIDTH + column) * 4;
  return (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
}

function patchStatistics(pixels, { left, right, top, bottom }) {
  let sum = 0;
  let residualSquares = 0;
  let count = 0;
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) {
      let blurred = 0;
      for (let rowOffset = -1; rowOffset <= 1; rowOffset++) {
        for (let columnOffset = -1; columnOffset <= 1; columnOffset++) blurred += brightnessAt(pixels, column + columnOffset, row + rowOffset);
      }
      const value = brightnessAt(pixels, column, row);
      residualSquares += (value - blurred / 9) ** 2;
      sum += value;
      count++;
    }
  }
  const mean = sum / count;
  return { mean, noise: Math.sqrt(residualSquares / count) / Math.max(mean, 1) };
}

test('the start of a spot light beam in fog is smooth and the beam does not depend on the step count', async (context) => {
  await withDevServerPage(context, async (page) => {
    const coarse = await drawBeam(page, { steps: 8, lights: true });
    const fine = await drawBeam(page, { steps: 48, lights: true });
    const unlit = await drawBeam(page, { steps: 48, lights: false });
    const apexCoarse = patchStatistics(coarse, APEX_PATCH);
    const apexFine = patchStatistics(fine, APEX_PATCH);
    const bodyCoarse = patchStatistics(coarse, BODY_PATCH);
    const bodyFine = patchStatistics(fine, BODY_PATCH);
    const unlitApex = patchStatistics(unlit, APEX_PATCH);
    assert.ok(apexFine.mean > unlitApex.mean + 8, `the beam must be visible: ${apexFine.mean} against ${unlitApex.mean}`);
    for (const [name, statistics] of [['8 steps', apexCoarse], ['48 steps', apexFine]]) {
      assert.ok(statistics.noise < APEX_NOISE_LIMIT, `the beam start at ${name} has noise ${statistics.noise.toFixed(3)}, limit ${APEX_NOISE_LIMIT}`);
    }
    for (const [name, coarseStatistics, fineStatistics] of [['start', apexCoarse, apexFine], ['body', bodyCoarse, bodyFine]]) {
      const change = Math.abs(coarseStatistics.mean - fineStatistics.mean) / fineStatistics.mean;
      assert.ok(change < STEP_INDEPENDENCE_LIMIT, `the ${name} of the beam moves ${(change * 100).toFixed(1)} percent between 8 and 48 steps`);
    }
  });
});
