import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { isEntryScript } from '../bin/crucible-entry-check.mjs';

const binDirectory = resolve('bin');
const scratch = mkdtempSync(join(tmpdir(), 'crucible-bin-link-'));
// Creating a symlink needs a privilege most Windows accounts lack; the link tests run on Linux and macOS.
const canLink = process.platform !== 'win32';
test.after(() => rmSync(scratch, { recursive: true, force: true }));

function linkedPaths(binName) {
  if (!canLink) {
    return {};
  }
  const fileLink = join(scratch, `${binName}-file-link`);
  symlinkSync(join(binDirectory, binName), fileLink);
  const directoryLink = join(scratch, `${binName}-dir-link`);
  symlinkSync(binDirectory, directoryLink, 'dir');
  return { 'a file symlink (node_modules/.bin)': fileLink, 'a symlinked folder': join(directoryLink, binName) };
}

const shippedBins = [
  { binName: 'crucible.mjs', argumentList: ['--help'], expected: /Usage: crucible agent/ },
  { binName: 'crucible-addon-check.mjs', argumentList: [], expected: /Usage: npx crucible-addon-check/ },
];

for (const { binName, argumentList, expected } of shippedBins) {
  for (const [shape, scriptPath] of Object.entries(linkedPaths(binName))) {
    test(`${binName} prints its output when started through ${shape}`, () => {
      const result = spawnSync(process.execPath, [scriptPath, ...argumentList], { encoding: 'utf8' });
      const output = `${result.stdout}${result.stderr}`;
      assert.notEqual(output.trim(), '', 'a command that cannot tell it is the entry must not exit silently');
      assert.match(output, expected);
    });
  }
}

test('isEntryScript compares real paths and does not match other scripts', { skip: !canLink }, () => {
  const realFile = join(binDirectory, 'crucible.mjs');
  const link = join(scratch, 'entry-link');
  symlinkSync(realFile, link);
  assert.equal(isEntryScript(pathToFileURL(realFile).href, link), true);
  assert.equal(isEntryScript(pathToFileURL(realFile).href, join(binDirectory, 'crucible-init.mjs')), false);
  assert.equal(isEntryScript(pathToFileURL(realFile).href, undefined), false);
});

test('isEntryScript says no when the script argument is not a file', () => {
  assert.equal(isEntryScript(pathToFileURL(join(binDirectory, 'crucible.mjs')).href, join(scratch, 'missing')), false);
});

test('importing the command from inline code with an extra argument does not run it', () => {
  const moduleUrl = pathToFileURL(join(binDirectory, 'crucible.mjs')).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(moduleUrl)})`, 'extra'], { encoding: 'utf8' });
  assert.equal(`${result.stdout}${result.stderr}`.trim(), '');
  assert.equal(result.status, 0);
});
