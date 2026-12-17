// Starts the Vite dev server the way a test needs it: many test files start one beside another in the same project folder.
// Vite 8.4 refuses a second dev server per project unless it gets --bypass-lock, and Vite 8.3 rejects that flag as unknown,
// so this entry adds the flag only where the installed Vite knows it. Arguments pass through as for `vite`.
// Each server optimizes its dependencies into its own folder (CRUCIBLE_VITE_CACHE_DIR, read by vite.config.js): in one shared
// folder a server that optimized again turned the dependency URLs of the others stale, and they answered 504 (#4212).
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const requireFromProject = createRequire(import.meta.url);
const viteEntryPath = requireFromProject.resolve('vite/package.json').replace(/package\.json$/, 'bin/vite.js');
const viteVersion = JSON.parse(readFileSync(requireFromProject.resolve('vite/package.json'), 'utf8')).version;
const [major, minor] = viteVersion.split('.').map(Number);
const knowsBypassLock = major > 8 || (major === 8 && minor >= 4);

const CACHE_PREFIX = 'crucible-vite-';
const CACHE_NAME = new RegExp(`^${CACHE_PREFIX}(\\d+)-`);

function isRunning(processId) {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// A server killed outright (child.kill() on Windows) never runs its exit handler. Each folder carries the id of its server,
// so a later start removes the folders whose server is gone. Each one holds about 20 MB.
export function removeOrphanCaches(folder = tmpdir()) {
  const removed = [];
  for (const name of readdirSync(folder)) {
    const processId = Number(name.match(CACHE_NAME)?.[1]);
    if (!processId || isRunning(processId)) continue;
    rmSync(join(folder, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

function useOwnCacheDirectory() {
  removeOrphanCaches();
  const cacheDirectory = mkdtempSync(join(tmpdir(), `${CACHE_PREFIX}${process.pid}-`));
  process.env.CRUCIBLE_VITE_CACHE_DIR = cacheDirectory;
  process.once('exit', () => rmSync(cacheDirectory, { recursive: true, force: true }));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => process.exit(0));
}

const startedAsServer = resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);
if (startedAsServer) {
  if (!process.env.CRUCIBLE_VITE_CACHE_DIR) useOwnCacheDirectory();
  if (knowsBypassLock) process.argv.push('--bypass-lock');
  await import(pathToFileURL(viteEntryPath).href);
}
