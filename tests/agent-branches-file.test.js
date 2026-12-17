// The branches file mirrors the agent's branches next to the scene file for hosts that show them (#3887).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRANCHES_FILE_LIMITS, branchesFilePathFor, readBranchesFile, syncBranchesFile, writeBranchesFile } from '../src/agent-branches-file.js';

const recipe = { format: 'crucible.scene', schemaVersion: 1, nodes: [] };

async function withFolder(body) {
  const folder = await mkdtemp(join(tmpdir(), 'branches-file-'));
  try {
    await body(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test('the file sits next to the scene file under its own name', () => {
  assert.equal(branchesFilePathFor('/work/scene.json'), '/work/scene.json.branches.json');
});

test('sync writes every branch atomically and removes the file when none are left', async () => {
  await withFolder(async folder => {
    const filePath = branchesFilePathFor(join(folder, 'scene.json'));
    await syncBranchesFile(filePath, ['warm', 'cool'], async name => ({ recipe: { ...recipe, id: name }, baseKey: 'base', stale: name === 'cool' }));
    const read = await readBranchesFile(filePath);
    assert.deepEqual(read.branches.map(branch => [branch.name, branch.stale]), [['warm', false], ['cool', true]]);
    assert.equal(read.baseKey, 'base');
    assert.deepEqual(read.branches.map(branch => branch.baseKey), ['base', 'base'], 'each variant keeps the key of the scene it was made from');
    assert.deepEqual((await readdir(folder)).sort(), ['scene.json.branches.json']);
    await syncBranchesFile(filePath, [], async () => { throw new Error('not read'); });
    assert.equal(existsSync(filePath), false);
  });
});

test('no file path means nothing is written', async () => {
  await writeBranchesFile(undefined, { baseKey: 'x', branches: [{ name: 'a', recipe }] });
  await syncBranchesFile('', ['a'], async () => { throw new Error('not read'); });
});

test('a missing file is no branches and no notice', async () => {
  await withFolder(async folder => {
    assert.deepEqual(await readBranchesFile(join(folder, 'none.branches.json')), { branches: [], baseKey: null, notice: null });
  });
});

test('wrong format, too many branches, bad JSON, a bad recipe and an oversized file are ignored with a notice', async () => {
  await withFolder(async folder => {
    const filePath = join(folder, 'scene.json.branches.json');
    const branch = index => ({ name: `b${index}`, recipe });
    const cases = [
      [JSON.stringify({ format: 'other', schemaVersion: 1, branches: [] }), /not a crucible.branches/],
      [JSON.stringify({ format: 'crucible.branches', schemaVersion: 1, branches: Array.from({ length: 9 }, (_, index) => branch(index)) }), /over the limit of 8/],
      ['{ nope', /could not be read as JSON/],
      [JSON.stringify({ format: 'crucible.branches', schemaVersion: 1, branches: [branch(1)] }), /fails validation/],
      [' '.repeat(BRANCHES_FILE_LIMITS.maximumBytes + 1), /over the 8388608 byte limit/],
    ];
    for (const [text, notice] of cases) {
      await writeFile(filePath, text);
      const read = await readBranchesFile(filePath, { validateRecipe: () => { if (text.includes('"b1"')) throw new Error('bad'); } });
      assert.deepEqual(read.branches, [], text.slice(0, 30));
      assert.match(read.notice, notice);
    }
    assert.ok((await stat(filePath)).size > 0);
  });
});

test('a symlink planted at the old temporary name is never written through', async () => {
  await withFolder(async folder => {
    const filePath = join(folder, 'scene.json.branches.json');
    const victim = join(folder, 'victim.txt');
    await writeFile(victim, 'keep me');
    await symlink(victim, `${filePath}.${process.pid}.tmp`);
    await writeBranchesFile(filePath, { baseKey: 'k', branches: [{ name: 'a', recipe }] });
    assert.equal(await readFile(victim, 'utf8'), 'keep me');
    assert.equal((await readBranchesFile(filePath)).branches.length, 1);
    assert.deepEqual((await readdir(folder)).filter(name => name.endsWith('.tmp') && name.startsWith('.')), []);
  });
});

test('a name over 24 characters, a symlink and a FIFO are ignored, and notices never quote the file', async () => {
  await withFolder(async folder => {
    const filePath = join(folder, 'scene.json.branches.json');
    const secret = 'SECRET-TEXT-IN-FILE';
    await writeFile(filePath, JSON.stringify({ format: 'crucible.branches', schemaVersion: 1, branches: [{ name: secret.repeat(2), recipe }] }));
    const longName = await readBranchesFile(filePath);
    assert.deepEqual(longName.branches, []);
    assert.doesNotMatch(longName.notice, /SECRET/);
    await writeFile(filePath, `{ ${secret}`);
    assert.doesNotMatch((await readBranchesFile(filePath)).notice, /SECRET/);
    const linkPath = join(folder, 'link.branches.json');
    await writeFile(join(folder, 'real.json'), JSON.stringify({ format: 'crucible.branches', schemaVersion: 1, branches: [{ name: 'a', recipe }] }));
    await symlink(join(folder, 'real.json'), linkPath);
    assert.match((await readBranchesFile(linkPath)).notice, /not a regular file/);
    if (process.platform !== 'win32') {
      const fifoPath = join(folder, 'fifo.branches.json');
      execFileSync('mkfifo', [fifoPath]);
      assert.match((await readBranchesFile(fifoPath)).notice, /not a regular file/);
    }
  });
});
