import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStl } from '../src/import-mesh.js';

const crucibleCommand = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crucible.mjs');
const BOX_OBJ = [
  'o box',
  'v 0 0 0', 'v 2 0 0', 'v 2 1 0', 'v 0 1 0',
  'v 0 0 3', 'v 2 0 3', 'v 2 1 3', 'v 0 1 3',
  'f 1 3 2', 'f 1 4 3', 'f 5 6 7', 'f 5 7 8',
  'f 1 2 6', 'f 1 6 5', 'f 2 3 7', 'f 2 7 6',
  'f 3 4 8', 'f 3 8 7', 'f 4 1 5', 'f 4 5 8',
].join('\n');

function runConvert(argumentList, workingDirectory) {
  const finished = spawnSync(process.execPath, [crucibleCommand, 'convert', ...argumentList], { cwd: workingDirectory, encoding: 'utf8', env: { ...process.env, CRUCIBLE_NO_PROMO: '1' } });
  return { code: finished.status, out: finished.stdout, err: finished.stderr };
}

async function withTempFolder(run) {
  const folder = await mkdtemp(join(tmpdir(), 'crucible-convert-'));
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function boundingBox(parts) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const { geometry } of parts) {
    for (let offset = 0; offset < geometry.positions.length; offset += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        low[axis] = Math.min(low[axis], geometry.positions[offset + axis]);
        high[axis] = Math.max(high[axis], geometry.positions[offset + axis]);
      }
    }
  }
  return high.map((value, axis) => value - low[axis]);
}

test('OBJ in metres becomes an STL in millimetres with Z up', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    const result = runConvert(['box.obj', '--to', 'stl', '--unit', 'mm', '--up', 'z'], folder);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /box\.stl: 12 triangles, 2000 x 3000 x 1000 mm/);
    const parts = parseStl(await readFile(join(folder, 'box.stl')), { unit: 'mm', up: 'z' });
    const [width, height, depth] = boundingBox(parts);
    assert.deepEqual([width, height, depth].map(value => Math.round(value * 1000) / 1000), [2, 1, 3]);
  });
});

test('an STL in millimetres becomes an OBJ in metres with its material file', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    assert.equal(runConvert(['box.obj', '--to', 'stl', '--unit', 'mm'], folder).code, 0);
    const result = runConvert(['box.stl', '--to', 'obj', '--from-unit', 'mm', '--out', 'again.obj'], folder);
    assert.equal(result.code, 0, result.err);
    const text = await readFile(join(folder, 'again.obj'), 'utf8');
    assert.match(text, /mtllib again\.mtl/);
    assert.ok(existsSync(join(folder, 'again.mtl')));
    assert.match(result.out, /2 x 1 x 3 m/);
  });
});

test('a PLY file becomes a GLB that starts with glTF', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    assert.equal(runConvert(['box.obj', '--to', 'ply'], folder).code, 0);
    const result = runConvert(['box.ply', '--to', 'glb'], folder);
    assert.equal(result.code, 0, result.err);
    const bytes = await readFile(join(folder, 'box.glb'));
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'glTF');
  });
});

test('the output format comes from the --out extension when --to is missing', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    const result = runConvert(['box.obj', '--out', 'copy.stl'], folder);
    assert.equal(result.code, 0, result.err);
    assert.ok(existsSync(join(folder, 'copy.stl')));
  });
});

test('an existing output file stays unless --force is passed', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    await writeFile(join(folder, 'box.stl'), 'keep me');
    const refused = runConvert(['box.obj', '--to', 'stl'], folder);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /box\.stl: the file exists; pass --force/);
    assert.equal(await readFile(join(folder, 'box.stl'), 'utf8'), 'keep me');
    assert.equal(runConvert(['box.obj', '--to', 'stl', '--force'], folder).code, 0);
    assert.notEqual(await readFile(join(folder, 'box.stl'), 'utf8'), 'keep me');
  });
});

test('bad input gives exit code 1 and a message that names the flag or file', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    await writeFile(join(folder, 'notes.txt'), 'hello');
    await writeFile(join(folder, 'scene.glb'), 'glTF0000');
    const cases = [
      [['box.obj', '--to', 'stl', '--unit', 'yards'], /--unit is yards; use m, cm, mm, in, ft/],
      [['box.obj', '--to', 'stl', '--from-up', 'x'], /--from-up is x; use y, z/],
      [['box.obj', '--to', 'fbx'], /--to: "fbx" is not an output format/],
      [['box.obj'], /--to: pass the output format/],
      [['missing.obj', '--to', 'stl'], /missing\.obj: no such file/],
      [['notes.txt', '--to', 'stl'], /notes\.txt: ".txt" is not an input format/],
      [['model.3mf', '--to', 'obj'], /3MF input is not supported; crucible convert only writes 3MF\. Pass an OBJ, STL or PLY file/],
      [['box.obj', '--to', '3mf', '--unit', 'mm'], /--unit does not apply to 3mf: the file is always in millimetres with Z up/],
      [['box.obj', '--to', '3mf', '--up', 'z'], /--up does not apply to 3mf: the file is always in millimetres with Z up/],
      [['scene.glb', '--to', 'obj'], /GLB input is not supported yet; pass an OBJ, STL or PLY file/],
      [['box.obj', '--to', 'stl', '--bogus'], /--bogus: unknown option/],
      [['box.obj', '--to'], /--to: pass a value/],
      [['--to', 'stl'], /Pass the file to convert/],
    ];
    for (const [argumentList, pattern] of cases) {
      const result = runConvert(argumentList, folder);
      assert.equal(result.code, 1, argumentList.join(' '));
      assert.match(result.err, pattern, argumentList.join(' '));
      assert.equal(result.out, '');
    }
  });
});

test('a parser error reaches the person unchanged', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'bad.obj'), 'v 0 0 0\nf 1 2 3\n');
    const result = runConvert(['bad.obj', '--to', 'stl'], folder);
    assert.equal(result.code, 1);
    assert.match(result.err, /OBJ line 2: vertex index "2" is outside the 1 vertex entries/);
  });
});

test('--json prints one object with the result', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    const result = runConvert(['box.obj', '--to', 'stl', '--unit', 'cm', '--json'], folder);
    assert.equal(result.code, 0, result.err);
    const report = JSON.parse(result.out);
    assert.equal(report.format, 'stl');
    assert.equal(report.triangles, 12);
    assert.equal(report.unit, 'cm');
    assert.deepEqual(report.size, [200, 100, 300]);
    assert.ok(report.out.endsWith('box.stl'));
  });
});

test('--help prints the usage with two examples and exits 0', async () => {
  const result = runConvert(['--help'], tmpdir());
  assert.equal(result.code, 0);
  assert.match(result.out, /Usage: crucible convert <input> --to/);
  assert.equal(result.out.match(/^ {2}crucible convert /gm).length, 2);
  assert.match(result.out, /--from-unit mm/);
});

test('the main usage and the unknown command error list convert', () => {
  const result = spawnSync(process.execPath, [crucibleCommand, 'frobnicate'], { encoding: 'utf8', env: { ...process.env, CRUCIBLE_NO_PROMO: '1' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /and convert\./);
  assert.match(result.stderr, /crucible convert <input>/);
});

test('an existing .mtl stops an OBJ run before the .obj is written', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    assert.equal(runConvert(['box.obj', '--to', 'stl'], folder).code, 0);
    await writeFile(join(folder, 'box.mtl'), 'keep me');
    const refused = runConvert(['box.stl', '--to', 'obj', '--from-unit', 'm', '--out', 'copy.obj', '--force'], folder);
    assert.equal(refused.code, 0, 'with --force both files are replaced');
    await writeFile(join(folder, 'other.mtl'), 'keep me');
    const stopped = runConvert(['box.stl', '--to', 'obj', '--out', 'other.obj'], folder);
    assert.equal(stopped.code, 1);
    assert.match(stopped.err, /other\.mtl: the file exists; pass --force/);
    assert.equal(existsSync(join(folder, 'other.obj')), false);
  });
});

test('--to and the --out extension must agree, and an unknown extension stays allowed', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    const refused = runConvert(['box.obj', '--to', 'stl', '--out', 'z.ply'], folder);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /--to stl and --out z\.ply disagree.*Change --to to ply, or give --out a \.stl name/);
    assert.equal(existsSync(join(folder, 'z.ply')), false);
    assert.equal(runConvert(['box.obj', '--to', 'stl', '--out', 'z.part'], folder).code, 0);
    assert.equal(runConvert(['box.obj', '--to', 'stl', '--out', 'noextension'], folder).code, 0);
  });
});

test('the input file is never an output, even with --force and through a link', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    await symlink(join(folder, 'box.obj'), join(folder, 'link.obj'));
    for (const argumentList of [['box.obj', '--to', 'obj', '--force'], ['box.obj', '--to', 'obj', '--out', 'link.obj', '--force']]) {
      const refused = runConvert(argumentList, folder);
      assert.equal(refused.code, 1, argumentList.join(' '));
      assert.match(refused.err, /is the input file.*pass another --out/);
    }
    assert.equal(await readFile(join(folder, 'box.obj'), 'utf8'), BOX_OBJ);
  });
});

test('OBJ becomes a 3MF in millimetres with Z up, and unzip accepts the package', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    const result = runConvert(['box.obj', '--out', 'box.3mf'], folder);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /box\.3mf: 12 triangles, 2000 x 3000 x 1000 mm/);
    const bytes = await readFile(join(folder, 'box.3mf'));
    const text = bytes.toString('latin1');
    assert.match(text, /<model unit="millimeter"/);
    assert.equal([...text.matchAll(/<vertex /g)].length, 8);
    assert.equal([...text.matchAll(/<triangle /g)].length, 12);
    // The box is 2 x 1 x 3 m in X, Y, Z; with Z up the file reads 2000 x 3000 x 1000 mm, and the top vertex sits at z = 1000.
    assert.match(text, /<vertex x="2000" y="-3000" z="1000"\/>/);
    const listing = spawnSync('unzip', ['-t', join(folder, 'box.3mf')], { encoding: 'utf8' });
    if (listing.error) return;
    assert.equal(listing.status, 0, listing.stdout);
    assert.match(listing.stdout, /No errors detected/);
    const again = runConvert(['box.obj', '--to', '3mf', '--out', 'again.3mf'], folder);
    assert.equal(again.code, 0, again.err);
    assert.deepEqual(await readFile(join(folder, 'again.3mf')), bytes);
  });
});

test('a hard link to the input is refused and an --out that collides with the material file is refused', async () => {
  await withTempFolder(async folder => {
    await writeFile(join(folder, 'box.obj'), BOX_OBJ);
    await link(join(folder, 'box.obj'), join(folder, 'alias.obj'));
    const linked = runConvert(['box.obj', '--to', 'obj', '--out', 'alias.obj', '--force'], folder);
    assert.equal(linked.code, 1);
    assert.match(linked.err, /is the input file.*pass another --out/);
    assert.equal(await readFile(join(folder, 'box.obj'), 'utf8'), BOX_OBJ);
    const collided = runConvert(['box.obj', '--to', 'obj', '--out', 'model.mtl', '--force'], folder);
    assert.equal(collided.code, 1);
    assert.match(collided.err, /both the mesh and its material file/);
    assert.equal(existsSync(join(folder, 'model.mtl')), false);
  });
});
