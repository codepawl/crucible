// #4289 review: the anisotropy grain follows the UV direction. A valid UV map can be stretched hard along one axis (one derivative a
// hundred million times the other), and an absolute determinant cut-off sent such a map to the ring fallback, which turned the grain
// by 90 degrees. The pixel test draws an anisotropic metal plane whose u runs along world Y, once with a square UV map and once with v
// squeezed to 5e-8 of its size, and checks that the highlight is the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDevServerPage } from './helpers/dev-server-browser.js';

const SQUEEZED_V_SCALE = 5e-8;
// Mean luminance difference (0-255) between the two frames. A grain turned by 90 degrees moves the stretched highlight across the plate.
const MAXIMUM_MEAN_DIFFERENCE = 1;

async function renderGrainPlate(page, vScale) {
  return page.evaluate(async ({ vScale }) => {
    await import('/src/material-layer-shaders.js');
    const { grid } = await import('/src/geometry.js');
    const { CrucibleRenderer } = await import('/src/renderer.js');
    const plate = grid(8);
    const uvs = new Float32Array(plate.positions.length / 3 * 2);
    for (let vertex = 0; vertex < uvs.length / 2; vertex++) {
      const x = plate.positions[vertex * 3];
      const y = plate.positions[vertex * 3 + 1];
      uvs[vertex * 2] = y + 0.5;
      uvs[vertex * 2 + 1] = (x + 0.5) * vScale;
    }
    const SIZE = 160;
    const canvas = document.createElement('canvas');
    canvas.style.width = `${SIZE}px`;
    canvas.style.height = `${SIZE}px`;
    document.body.append(canvas);
    const material = { tag: 'surface', color: [0.9, 0.9, 0.92], metallic: 1, roughness: 0.3, emission: 0, anisotropy: 0.9 };
    const part = { name: 'grain plate', geometry: { ...plate, uvs }, matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material };
    const sky = [0.02, 0.02, 0.025];
    const environment = { skyTop: sky, skyBottom: sky, lightDirection: [0, 0, 1], keyIntensity: 0, ambientIntensity: 0, pointLights: [{ position: [0.35, 0.2, 0.9], intensity: 3 }] };
    const renderer = new CrucibleRenderer(canvas, [part], { samples: 1, pixelRatio: 1, ground: false, environment });
    renderer.resize();
    const frame = { eye: [0, 0, 1.6], target: [0, 0, 0], fov: 40, environment };
    renderer.render(frame);
    renderer.render(frame);
    const raw = new Uint8Array(SIZE * SIZE * 4);
    renderer.context.readPixels(0, 0, SIZE, SIZE, renderer.context.RGBA, renderer.context.UNSIGNED_BYTE, raw);
    canvas.remove();
    const luminance = [];
    for (let offset = 0; offset < raw.length; offset += 4) luminance.push(0.2126 * raw[offset] + 0.7152 * raw[offset + 1] + 0.0722 * raw[offset + 2]);
    return luminance;
  }, { vScale });
}

test('a strongly stretched but valid UV map keeps the anisotropy grain along its UV direction (#4289)', async (context) => {
  await withDevServerPage(context, async (page) => {
    const square = await renderGrainPlate(page, 1);
    const squeezed = await renderGrainPlate(page, SQUEEZED_V_SCALE);
    const peak = Math.max(...square);
    let total = 0;
    for (let pixel = 0; pixel < square.length; pixel++) total += Math.abs(square[pixel] - squeezed[pixel]);
    const meanDifference = total / square.length;
    context.diagnostic(`peak ${peak.toFixed(1)}, mean difference ${meanDifference.toFixed(3)}`);
    assert.ok(peak > 60, `the square-UV plate must show a highlight, peak luminance ${peak.toFixed(1)}`);
    assert.ok(meanDifference <= MAXIMUM_MEAN_DIFFERENCE, `mean luminance difference ${meanDifference.toFixed(3)} between a square and a v-squeezed UV map, at most ${MAXIMUM_MEAN_DIFFERENCE} expected: setAnisotropyFrame in src/material-layer-shaders.js must accept a nondegenerate UV map however stretched`);
  });
});
