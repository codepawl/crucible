import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgressiveAA, progressiveShift } from '../src/camera-effects.js';

test('four and eight deterministic samples stay inside a pixel centred on the existing shift', () => {
  for (const count of [4, 8]) {
    const points = Array.from({ length: count }, (_, index) => progressiveShift(index, count, 512, 256, [0.25, -0.125]));
    for (const axis of [0, 1]) {
      const offsets = points.map(point => point[axis] - [0.25, -0.125][axis]);
      assert.equal(new Set(offsets).size, count);
      assert.equal(offsets.reduce((total, value) => total + value), 0);
      assert.ok(offsets.every(value => Math.abs(value) * [512, 256][axis] < 0.5));
    }
  }
  assert.throws(() => progressiveShift(0, 5, 1, 1), /4 or 8/);
  assert.throws(() => progressiveShift(4, 4, 1, 1), /index/);
  assert.throws(() => progressiveShift(0, 4, 4097, 4096), /pixels/);
  assert.throws(() => progressiveShift(0, 4, 1, 1, [0, NaN]), /shift/);
  assert.throws(() => createProgressiveAA(null), /WebGL2/);
});

test('a separate GPU target resolves one layer per step, restarts on resize, and never requests pixels', () => {
  const layers = [];
  const shifts = [];
  let deletions = 0;
  const context = new Proxy({
    getParameter: () => 4096,
    getProgramParameter: () => true,
    getShaderParameter: () => true,
    readPixels: () => assert.fail('readback'),
    texSubImage3D(...args) { layers.push(args[4]); },
    deleteTexture() { deletions++; },
  }, { get: (target, key) => target[key] ?? (typeof key === 'string' && key === key.toUpperCase() ? 1 : () => ({})) });
  const output = { getContext: () => context };
  const source = { width: 128, height: 256 };
  const pass = createProgressiveAA(output, { samples: 4 });
  const draw = shift => shifts.push(shift);
  assert.throws(() => pass.step(output, draw), /separate/);
  for (let index = 0; index < 5; index++) assert.equal(pass.step(source, draw), index >= 3);
  pass.reset();
  pass.step(source, draw);
  assert.deepEqual(shifts[4], shifts[0]);
  source.height = 512;
  pass.step(source, draw);
  assert.equal(output.height, 512);
  assert.deepEqual(layers, [0, 1, 2, 3, 0, 0]);
  assert.throws(() => pass.step(source, async () => {}), /synchronously/);
  assert.throws(() => pass.step(source, () => { source.width = 800; }), /Resize/);
  assert.throws(() => pass.step({ width: 5000, height: 2 }, draw), /texture limit/);
  pass.dispose();
  pass.dispose();
  assert.equal(deletions, 2);
  assert.throws(() => pass.step(source, draw), /disposal/);
});
