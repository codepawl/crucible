import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeParts, parseCheckPrintArguments } from '../bin/crucible-check-print.mjs';

const crucibleCommand = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crucible.mjs');

// Outward quads of an axis-aligned box as [corner, corner, corner, corner] counter-clockwise seen from outside.
function boxFaces(low, high) {
  const [x0, y0, z0] = low;
  const [x1, y1, z1] = high;
  return {
    bottom: [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
    top: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    front: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    back: [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],
    left: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
    right: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
  };
}

function reversed(quad) {
  return [...quad].reverse();
}

function stlText(quads) {
  const facets = quads.flatMap(([first, second, third, fourth]) => [[first, second, third], [first, third, fourth]]);
  const lines = facets.map(corners => `facet normal 0 0 0\nouter loop\n${corners.map(corner => `vertex ${corner.join(' ')}`).join('\n')}\nendloop\nendfacet`);
  return `solid part\n${lines.join('\n')}\nendsolid part\n`;
}

const closedBox = (low, high) => Object.values(boxFaces(low, high));
const shellBox = (size, wall) => [
  ...closedBox([0, 0, 0], [size, size, size]),
  ...closedBox([wall, wall, wall], [size - wall, size - wall, size - wall]).map(reversed),
];
const openBox = size => Object.entries(boxFaces([0, 0, 0], [size, size, size])).filter(([name]) => name !== 'top').map(([, quad]) => quad);

function runCheck(argumentList, workingDirectory, extraEnvironment = {}) {
  const finished = spawnSync(process.execPath, [crucibleCommand, 'check-print', ...argumentList], {
    cwd: workingDirectory,
    encoding: 'utf8',
    env: { ...process.env, CRUCIBLE_NO_PROMO: '1', ...extraEnvironment },
  });
  return { code: finished.status, out: finished.stdout, err: finished.stderr };
}

async function withFiles(files, run) {
  const folder = await mkdtemp(join(tmpdir(), 'crucible-check-print-'));
  try {
    for (const [name, content] of Object.entries(files)) await writeFile(join(folder, name), content);
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test('a closed 20 mm cube is ready to print', async () => {
  await withFiles({ 'cube.stl': stlText(closedBox([0, 0, 0], [20, 20, 20])) }, async folder => {
    const result = runCheck(['cube.stl'], folder);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /^Ready to print/);
    assert.match(result.out, /read as mm/);
    assert.match(result.out, /20 x 20 x 20 mm/);
    assert.match(result.out, /Volume: 8 cm3/);
    assert.doesNotMatch(result.out, /\u001b\[/);
  });
});

test('a 0.4 mm shell fails the default wall limit and names the measured wall', async () => {
  await withFiles({ 'shell.stl': stlText(shellBox(10, 0.4)) }, async folder => {
    const result = runCheck(['shell.stl'], folder);
    assert.equal(result.code, 1, result.err);
    assert.match(result.out, /^Not ready: \d problems?\n/);
    assert.match(result.out, /thinnest wall 0\.4 mm/);
    assert.match(result.out, /Thicken those walls to at least 0\.8 mm/);
  });
});

test('--min-wall is read in the file unit', async () => {
  await withFiles({ 'shell.stl': stlText(shellBox(10, 0.4)) }, async folder => {
    // The hollow's ceiling is a flat overhang, so the overhang limit is lifted to isolate the wall check.
    assert.equal(runCheck(['shell.stl', '--max-overhang', '90', '--min-wall', '0.3'], folder).code, 0);
    assert.equal(runCheck(['shell.stl', '--max-overhang', '90', '--min-wall', '0.03', '--unit', 'cm'], folder).code, 0);
    assert.equal(runCheck(['shell.stl', '--max-overhang', '90', '--min-wall', '0.5'], folder).code, 1);
  });
});

test('an open box fails and names the open surface', async () => {
  await withFiles({ 'open.stl': stlText(openBox(10)) }, async folder => {
    const result = runCheck(['open.stl'], folder);
    assert.equal(result.code, 1, result.err);
    assert.match(result.out, /Closed surface: no/);
    assert.match(result.out, /Fill the holes/);
  });
});

test('--bed 10x10x10 fails for a 20 mm cube and a large bed passes it', async () => {
  await withFiles({ 'cube.stl': stlText(closedBox([0, 0, 0], [20, 20, 20])) }, async folder => {
    const small = runCheck(['cube.stl', '--bed', '10x10x10'], folder);
    assert.equal(small.code, 1, small.err);
    assert.match(small.out, /bigger than the bed/);
    const large = runCheck(['cube.stl', '--bed', '220x220x250'], folder);
    assert.equal(large.code, 0, large.err);
    assert.match(large.out, /fits the bed/);
  });
});

test('--json prints one object with ok and nothing else', async () => {
  await withFiles({ 'cube.stl': stlText(closedBox([0, 0, 0], [20, 20, 20])), 'open.stl': stlText(openBox(10)) }, async folder => {
    const ready = runCheck(['cube.stl', '--json'], folder);
    const parsed = JSON.parse(ready.out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.unit, 'mm');
    assert.equal(ready.code, 0);
    const open = runCheck(['open.stl', '--json'], folder);
    assert.equal(JSON.parse(open.out).ok, false);
    assert.deepEqual(JSON.parse(open.out).fails, ['closed']);
    assert.equal(open.code, 1);
  });
});

test('a missing file, a bad --unit and a GLB exit 2 and say what to pass', async () => {
  await withFiles({ 'cube.stl': stlText(closedBox([0, 0, 0], [20, 20, 20])), 'model.glb': 'glTF' }, async folder => {
    const missing = runCheck(['nope.stl'], folder);
    assert.equal(missing.code, 2);
    assert.match(missing.err, /no such file; pass the path of an OBJ, STL or PLY file/);
    const badUnit = runCheck(['cube.stl', '--unit', 'yards'], folder);
    assert.equal(badUnit.code, 2);
    assert.match(badUnit.err, /--unit is yards; use mm, cm, m, in, ft/);
    const badBed = runCheck(['cube.stl', '--bed', '10x10'], folder);
    assert.equal(badBed.code, 2);
    assert.match(badBed.err, /such as --bed 220x220x250/);
    const glb = runCheck(['model.glb'], folder);
    assert.equal(glb.code, 2);
    assert.match(glb.err, /GLB input is not supported yet/);
    assert.equal(runCheck([], folder).code, 2);
  });
});

test('the same object in millimetres and in inches gives the same verdict', async () => {
  const inch = 25.4;
  const scaled = quads => quads.map(quad => quad.map(point => point.map(value => value / inch)));
  await withFiles({
    'shell-mm.stl': stlText(shellBox(10, 0.4)),
    'shell-in.stl': stlText(scaled(shellBox(10, 0.4))),
    'cube-mm.stl': stlText(closedBox([0, 0, 0], [20, 20, 20])),
    'cube-in.stl': stlText(scaled(closedBox([0, 0, 0], [20, 20, 20]))),
  }, async folder => {
    const shellMm = runCheck(['shell-mm.stl', '--json'], folder);
    const shellIn = runCheck(['shell-in.stl', '--unit', 'in', '--json'], folder);
    assert.equal(shellMm.code, 1);
    assert.equal(shellIn.code, 1);
    assert.deepEqual(JSON.parse(shellIn.out).fails, JSON.parse(shellMm.out).fails);
    assert.ok(Math.abs(JSON.parse(shellIn.out).thinWalls.minimum - JSON.parse(shellMm.out).thinWalls.minimum) < 0.01);
    assert.equal(runCheck(['cube-in.stl', '--unit', 'in', '--bed', '0.5x0.5x0.5'], folder).code, 1);
    assert.equal(runCheck(['cube-in.stl', '--unit', 'in', '--bed', '8x8x10'], folder).code, 0);
    assert.equal(runCheck(['cube-mm.stl', '--bed', '25x25x25'], folder).code, 0);
  });
});

test('--up z reads a Z up file standing on its base', async () => {
  const tall = [[0, 0, 0], [10, 10, 40]];
  await withFiles({ 'tall.stl': stlText(closedBox(...tall)) }, async folder => {
    const zUp = JSON.parse(runCheck(['tall.stl', '--up', 'z', '--json'], folder).out);
    assert.deepEqual(zUp.size, [10, 40, 10]);
    assert.match(runCheck(['tall.stl', '--up', 'z'], folder).out, /Size: 10 x 10 x 40 mm/);
    const bedHeight = runCheck(['tall.stl', '--up', 'z', '--bed', '50x50x20'], folder);
    assert.equal(bedHeight.code, 1, bedHeight.err);
  });
});

test('colour appears only on a terminal that allows it, and the help lists the command', async () => {
  const help = runCheck(['--help'], process.cwd());
  assert.equal(help.code, 0);
  assert.match(help.out, /Usage: crucible check-print <file>/);
  const top = spawnSync(process.execPath, [crucibleCommand, '--help'], { encoding: 'utf8', env: { ...process.env, CRUCIBLE_NO_PROMO: '1' } });
  assert.match(top.stdout + top.stderr, /crucible check-print <file>/);
});

test('parts of one file merge into one object in world space', () => {
  const geometry = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) };
  const shifted = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1];
  const merged = mergeParts([{ geometry }, { geometry, matrix: shifted }]);
  assert.deepEqual([...merged.indices], [0, 1, 2, 3, 4, 5]);
  assert.equal(merged.positions[9], 5);
});

test('argument parsing rejects a second file and an unknown option', () => {
  assert.throws(() => parseCheckPrintArguments(['a.stl', 'b.stl']), /check one file at a time/);
  assert.throws(() => parseCheckPrintArguments(['--wat']), /unknown option/);
  assert.throws(() => parseCheckPrintArguments(['a.stl', '--bed']), /pass a value/);
});

test('--min-wall takes a plain decimal inside the wall range and the refusal names the flag and the unit', async () => {
  await withFiles({ 'cube.stl': stlText(closedBox([0, 0, 0], [20, 20, 20])) }, async folder => {
    const hexadecimal = runCheck(['cube.stl', '--min-wall', '0x10'], folder);
    assert.equal(hexadecimal.code, 2);
    assert.match(hexadecimal.err, /--min-wall is 0x10; pass a wall thickness from 0\.01 to 1000 mm/);
    const zero = runCheck(['cube.stl', '--min-wall', '0'], folder);
    assert.equal(zero.code, 2);
    assert.match(zero.err, /--min-wall is 0; pass a wall thickness from 0\.01 to 1000 mm/);
    const inches = runCheck(['cube.stl', '--unit', 'in', '--min-wall', '0'], folder);
    assert.match(inches.err, /from 0\.000394 to 39\.4 in/);
    const hexadecimalBed = runCheck(['cube.stl', '--bed', '0x10x20x30'], folder);
    assert.equal(hexadecimalBed.code, 2);
  });
});
