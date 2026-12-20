import assert from 'node:assert/strict';
import test from 'node:test';
import { webGpuFlipSurface } from '../src/glaze-webgpu.js';

test('the analytic FLIP slope matches the two density kernels through the core boundary', () => {
  const shader = webGpuFlipSurface;
  const width = Number(shader.match(/1\.\-([\d.]+)\*squared/)[1]);
  const strength = Number(shader.match(/shell\+([\d.]+)\*core/)[1]);
  const [, factor, weight] = shader.match(/slope=([-\d.]+)\*\(shell\*shell\+([\d.]+)\*core/).map(Number);
  function density(x) {
    const shell = Math.max(0, 1 - x * x);
    const core = Math.max(0, 1 - width * x * x);
    return shell ** 3 + strength * core ** 3;
  }
  const step = 1e-5;
  for (const x of [-1, -.7, -.2, 0, .07, 1 / Math.sqrt(width), .8, 1, 1.1]) {
    const numeric = (density(x + step) - density(x - step)) / (2 * step);
    const slope = factor * x * (Math.max(0, 1 - x * x) ** 2 + weight * Math.max(0, 1 - width * x * x) ** 2);
    assert.ok(Math.abs(numeric - slope) < 1e-6, 'Update the analytic gradient when changing the density kernel.');
  }
});
