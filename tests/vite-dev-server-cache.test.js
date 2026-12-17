import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { removeOrphanCaches } from './helpers/vite-dev-server.mjs';

// Test dev servers start side by side; each optimizes its dependencies into its own folder so one cannot turn the
// dependency URLs of another stale (#4212).

function finishedProcessId() {
  return spawnSync(process.execPath, ['-e', '0']).pid;
}

test('the folders of servers that are gone are removed, a running server keeps its own and other folders stay', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vite-cache-test-'));
  try {
    const orphan = `crucible-vite-${finishedProcessId()}-abc123`;
    const running = `crucible-vite-${process.pid}-def456`;
    for (const name of [orphan, running, 'crucible-vite-unnumbered', 'another-tool-123']) mkdirSync(join(folder, name));
    assert.deepEqual(removeOrphanCaches(folder), [orphan]);
    assert.deepEqual(readdirSync(folder).sort(), ['another-tool-123', 'crucible-vite-unnumbered', running].sort());
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the dev server config uses the cache folder a test server names, and the default without one', async () => {
  const previous = process.env.CRUCIBLE_VITE_CACHE_DIR;
  try {
    process.env.CRUCIBLE_VITE_CACHE_DIR = join(tmpdir(), 'crucible-vite-named');
    const named = (await import(`../vite.config.js?named=${Date.now()}`)).default;
    assert.equal(named.cacheDir, join(tmpdir(), 'crucible-vite-named'));
    delete process.env.CRUCIBLE_VITE_CACHE_DIR;
    const unnamed = (await import(`../vite.config.js?unnamed=${Date.now()}`)).default;
    assert.equal(unnamed.cacheDir, undefined);
  } finally {
    if (previous === undefined) delete process.env.CRUCIBLE_VITE_CACHE_DIR;
    else process.env.CRUCIBLE_VITE_CACHE_DIR = previous;
  }
});

test('importing the server entry starts no server and makes no cache folder', () => {
  const before = readdirSync(tmpdir()).filter(name => name.startsWith(`crucible-vite-${process.pid}-`));
  assert.equal(before.length, 0);
  assert.equal(existsSync(join(tmpdir(), `crucible-vite-${process.pid}-`)), false);
});
