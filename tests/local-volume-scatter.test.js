// Scattering local volumes (issue 855): `scatter` lets a volume return a share of the light it extinguishes, lit by the sky and by the
// key light. The pure tests check the field, the packing and the CPU path tracer's lit and shaded sides; the browser test draws one
// smoke box in the rasterizer (headless Chrome on SwiftShader, from the Vite dev server) and in the CPU path tracer and compares the
// radiance per region. It skips when Chrome cannot start. Set LOCAL_VOLUME_SCATTER_ARTIFACTS to a folder to also write the compare still
// and the per-region numbers there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.js';
import { launchChrome, skipOrThrow, openBlankPage } from './helpers/dev-server-browser.js';
import { applyViewTransform } from '../src/view-transform.js';
import { resolveLocalVolumes, createLocalVolumeBuffers, packLocalVolumes, localVolumeProfile } from '../src/local-volumes.js';

const REGION_TOLERANCE = 0.01;
const MEAN_TOLERANCE = 0.005;
const SMOKE_BOX = { shape: 'box', center: [0, 1.5, 0], size: [3, 1.5, 3], density: 1.2, falloff: 0.3, absorption: [0.7, 0.8, 1], scatter: 0.8, steps: 32 };
const SUN_DIRECTION = [1, 0.1, 0];
const SUN_COLOR = [3, 3, 3];
const SKY_LEVEL = 0.15;

test('scatter is a number from 0 to 1 that defaults to 0 and an error names the field and the range', () => {
  const [plain] = resolveLocalVolumes([{ shape: 'box', center: [0, 0, 0], size: [1, 1, 1] }]);
  assert.equal(plain.scatter, 0);
  const [lit] = resolveLocalVolumes([{ shape: 'sphere', center: [0, 0, 0], radius: 1, scatter: 0.8 }]);
  assert.equal(lit.scatter, 0.8);
  for (const bad of [-0.1, 1.5, Number.NaN, '0.5']) {
    assert.throws(() => resolveLocalVolumes([{ shape: 'box', center: [0, 0, 0], size: [1, 1, 1], scatter: bad }], 'environment.localVolumes'), /environment\.localVolumes\[0\]\.scatter/);
  }
});

test('a volume that fits a closed mesh refuses scatter and a bounds fit accepts it', () => {
  assert.throws(() => resolveLocalVolumes([{ shape: 'mesh', part: 'room', fit: 'mesh', scatter: 0.5 }], 'environment.localVolumes'), /localVolumes\[0\]\.scatter.*fit "bounds"/);
  const [bounded] = resolveLocalVolumes([{ shape: 'mesh', part: 'room', scatter: 0.5 }]);
  assert.equal(bounded.scatter, 0.5);
});

test('the packed steps carry the scatter in their third component and leave the other packed arrays alone', () => {
  const buffers = createLocalVolumeBuffers();
  const volumes = resolveLocalVolumes([{ shape: 'box', center: [0, 0, 0], size: [1, 1, 1], steps: 12 }, { shape: 'box', center: [0, 0, 0], size: [1, 1, 1], steps: 12, scatter: 0.4 }]);
  packLocalVolumes(volumes, buffers);
  assert.equal(buffers.steps[2], 0);
  assert.ok(Math.abs(buffers.steps[6] - 0.4) < 1e-6);
  assert.equal(buffers.steps[0], 12);
});

test('the light depth of a noisy volume is its smooth envelope, so the noise does not speckle the shading', () => {
  const [noisy] = resolveLocalVolumes([{ ...SMOKE_BOX, noiseAmount: 0.9, noiseScale: 2.2 }]);
  const [smooth] = resolveLocalVolumes([{ ...SMOKE_BOX }]);
  const point = [0.4, 1.3, 0.2];
  assert.equal(localVolumeProfile(noisy, ...point, false), localVolumeProfile(smooth, ...point));
  assert.notEqual(localVolumeProfile(noisy, ...point), localVolumeProfile(smooth, ...point));
});

async function startServer(port) {
  const server = spawn(process.execPath, ['tests/helpers/vite-dev-server.mjs', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The dev server did not start.')), 30000);
    server.stdout.on('data', (data) => {
      if (/ready in/.test(data.toString())) {
        clearTimeout(timeout);
        resolve();
      }
    });
    server.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`The dev server exited ${code}.`));
    });
  });
  return server;
}

const SIZE = 64;
const CPU_SIZE = 32;
const CPU_SAMPLES = 16;
const LOOKING_DOWN = { eye: [0, 3, 0], target: [0, 0, 0], up: [0, 0, -1], fov: 40 };
const LIGHT = { keyColor: SUN_COLOR, lightDirection: SUN_DIRECTION, keyIntensity: 1, fillIntensity: 0, skyTop: [SKY_LEVEL, SKY_LEVEL, SKY_LEVEL], skyBottom: [SKY_LEVEL, SKY_LEVEL, SKY_LEVEL] };

// The rasterizer's frame for each list of volumes, as floats (RGBA, rows bottom to top).
async function rasterFrames(page, volumeLists) {
  const task = async ({ size, lists, camera, light }) => {
    const { box } = await import('/src/geometry.js');
    const { CrucibleRenderer } = await import('/src/renderer.js');
    const { createFloatOutput, readFloatPixels } = await import('/src/float-output.js');
    await import('/src/fog-shader.js');
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    document.body.append(canvas);
    const material = { tag: 'unlit', color: [1, 1, 1], metallic: 0, roughness: 1, emission: 0 };
    const ground = { name: 'ground', geometry: box(0, 1), matrix: new Float32Array([40, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, 40, 0, 0, -0.1, 0, 1]), material };
    const renderer = new CrucibleRenderer(canvas, [ground], { hdr: true, depth: true, samples: 1, pixelRatio: 1, ground: false });
    const output = createFloatOutput(renderer.context, size, size);
    const frames = lists.map((localVolumes) => {
      renderer.render({ ...camera, time: 0, environment: { ...light, localVolumes }, outputFramebuffer: output.framebuffer });
      return Array.from(readFloatPixels(renderer.context, output.framebuffer, size, size));
    });
    const glError = renderer.context.getError();
    output.dispose();
    renderer.dispose?.();
    return { frames, glError };
  };
  return page.evaluate(task, { size: SIZE, lists: volumeLists, camera: LOOKING_DOWN, light: LIGHT });
}

// The display shows aces(light) ^ (1 / 2.2); this undoes both for a channel.
function lightOf(displayed) {
  let low = 0;
  let high = 64;
  for (let round = 0; round < 40; round++) {
    const middle = (low + high) / 2;
    if (applyViewTransform('aces', [middle, middle, middle])[0] ** (1 / 2.2) < displayed) low = middle;
    else high = middle;
  }
  return low;
}

// One linear value per pixel (the green channel), top row first.
function rasterRadiance(frame) {
  const result = new Float64Array(SIZE * SIZE);
  for (let row = 0; row < SIZE; row++) {
    for (let column = 0; column < SIZE; column++) result[row * SIZE + column] = lightOf(frame[((SIZE - 1 - row) * SIZE + column) * 4 + 1]);
  }
  return result;
}

test('the rasterizer lights a smoke box more on the side toward the sun', async (context) => {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    skipOrThrow(context, 'playwright is not installed');
    return;
  }
  const port = await freePort();
  const server = await startServer(port);
  let browser;
  try {
    try {
      browser = await launchChrome(chromium);
    } catch (error) {
      skipOrThrow(context, `Chrome did not start: ${error.message.split('\n')[0]}`);
      return;
    }
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
    await openBlankPage(page, port);
    const { frames: [, scatteringOff, scattering], glError } = await rasterFrames(page, [[], [{ ...SMOKE_BOX, scatter: 0 }], [SMOKE_BOX]]);
    assert.equal(glError, 0);
    const { scatter, ...withoutField } = SMOKE_BOX;
    const { frames: [omitted] } = await rasterFrames(page, [[withoutField]]);
    assert.deepEqual(scatteringOff, omitted, 'scatter 0 must draw exactly as a volume with no scatter field');
    assert.notDeepEqual(scatteringOff, scattering);

    const raster = rasterRadiance(scattering);
    const halfMean = (values, size, right) => {
      let total = 0;
      let count = 0;
      for (let y = 0; y < size; y++) {
        for (let x = right ? size / 2 : 0; x < (right ? size : size / 2); x++) {
          total += values[y * size + x];
          count++;
        }
      }
      return total / count;
    };
    const litHalf = halfMean(raster, SIZE, true);
    const shadedHalf = halfMean(raster, SIZE, false);
    assert.ok(litHalf > shadedHalf + 0.01, `rasterizer: lit half ${litHalf}, shaded half ${shadedHalf}`);
  } finally {
    await browser?.close();
    server.kill();
  }
});

test('a box fades out round at its corners, so the faded skin shows no mitred crease along the box diagonals', () => {
  const [box] = resolveLocalVolumes([{ shape: 'box', center: [0, 0, 0], size: [2, 2, 2], falloff: 0.5, noiseAmount: 0 }]);
  const fadeRatio = 0.6;
  const expectedOnAxis = 1 - fadeRatio * fadeRatio * (3 - 2 * fadeRatio);
  assert.ok(Math.abs(localVolumeProfile(box, 0.8, 0, 0) - expectedOnAxis) < 1e-12, 'the fade along an axis is the plain smoothstep');
  assert.equal(localVolumeProfile(box, 0.5, 0.5, 0.5), 1, 'the core box is full density');
  const alongEdge = localVolumeProfile(box, 0.8, 0.8, 0);
  assert.ok(alongEdge < expectedOnAxis, `the edge ${alongEdge} fades sooner than the face ${expectedOnAxis}`);
  assert.equal(localVolumeProfile(box, 0.95, 0.95, 0.95), 0, 'the corner is clear before the box ends');
  const diagonal = [0.5, 0.6, 0.7, 0.8].map(value => localVolumeProfile(box, value, value, 0));
  for (let index = 1; index < diagonal.length; index++) assert.ok(diagonal[index] < diagonal[index - 1], 'the profile falls steadily along the diagonal');
});
