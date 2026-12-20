import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodePng } from '../scripts/agent-icon-png.mjs';
import { parityGpuArguments, parseParityArguments } from '../scripts/parity-backends.mjs';
import { FLIP_LIMIT, parityPanelsPng, parityStatus, parityTable, refusalIssues } from '../scripts/parity-backends-report.mjs';
import { parityFrames } from '../scripts/parity-backends-scenes.mjs';

test('GPU parity requests Metal on macOS and Direct3D on Windows', () => {
  assert.ok(parityGpuArguments('darwin').includes('--use-angle=metal'));
  assert.ok(!parityGpuArguments('darwin').includes('--use-angle=d3d11'));
  assert.ok(parityGpuArguments('win32').includes('--use-angle=d3d11'));
});

test('a scene passes at the FLIP limit and fails above it', () => {
  assert.equal(parityStatus({ supported: true, meanFlip: FLIP_LIMIT }), 'pass');
  assert.equal(parityStatus({ supported: true, meanFlip: FLIP_LIMIT + 0.0001 }), 'fail');
  assert.equal(parityStatus({ supported: false }), 'webgl2-only');
  assert.equal(parityStatus({ error: 'x', supported: true, meanFlip: 0 }), 'error');
});

test('refusal issues come from the reasons, sorted and unique', () => {
  assert.equal(refusalIssues(['a (#4361)', 'b (#4360)', 'c (#4361)']), '#4360, #4361');
  assert.equal(refusalIssues([]), '');
});

test('the table has a row per scene and lists the reasons of a WebGL2-only scene', () => {
  const rows = [
    { name: 'a', supported: true, meanFlip: 0.0123, status: 'pass', reasons: [] },
    { name: 'b', supported: false, status: 'webgl2-only', reasons: ['bloom needs WebGL2 (#4361)'] },
  ];
  const table = parityTable(rows, { width: 960, height: 540 });
  assert.match(table, /\| a \| yes \| 0\.0123 \| pass \| {2}\|/);
  assert.match(table, /\| b \| no \| - \| webgl2-only \| #4361 \|/);
  assert.match(table, /- b: bloom needs WebGL2 \(#4361\)/);
  assert.match(table, /1 pass, 0 fail, 1 WebGL2 only, 0 error\./);
});

test('the side-by-side picture is three panels wide', () => {
  const picture = fill => ({ width: 2, height: 2, data: Buffer.alloc(16, fill) });
  const decoded = decodePng(parityPanelsPng(picture(10), picture(20), picture(30)));
  assert.equal(decoded.width, 6);
  assert.equal(decoded.height, 2);
  assert.deepEqual([decoded.data[0], decoded.data[8], decoded.data[16]], [10, 20, 30]);
});

test('arguments set the size and the scenes and refuse unknown options', () => {
  const options = parseParityArguments(['--size', '480x270', '--scene', 'plain-pbr']);
  assert.deepEqual([options.width, options.height, options.scenes], [480, 270, ['plain-pbr']]);
  assert.throws(() => parseParityArguments(['--size', '10x10']), /960x540/);
  assert.throws(() => parseParityArguments(['--nope', '1']), /Unknown option/);
});

test('the scenes include the look diff frames and a plain scene with unique names', () => {
  const frames = parityFrames({ width: 960, height: 540 });
  for (const name of ['light-shading', 'light-shading-hdri', 'light-shading-cascades']) {
    assert.equal(frames.find(frame => frame.name === name)?.patch?.rendererOptions?.shading, 'light', name);
  }
  const names = frames.map(frame => frame.name);
  assert.ok(names.includes('plain-pbr'));
  assert.ok(names.includes('look-toon-lines'));
  assert.equal(new Set(names).size, names.length);
});
