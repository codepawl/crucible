// Starts the Vite dev server the way a test needs it: many test files start one beside another in the same project folder.
// Vite 8.4 refuses a second dev server per project unless it gets --bypass-lock, and Vite 8.3 rejects that flag as unknown,
// so this entry adds the flag only where the installed Vite knows it. Arguments pass through as for `vite`.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const requireFromProject = createRequire(import.meta.url);
const viteEntryPath = requireFromProject.resolve('vite/package.json').replace(/package\.json$/, 'bin/vite.js');
const viteVersion = JSON.parse(readFileSync(requireFromProject.resolve('vite/package.json'), 'utf8')).version;
const [major, minor] = viteVersion.split('.').map(Number);
const knowsBypassLock = major > 8 || (major === 8 && minor >= 4);

if (knowsBypassLock) process.argv.push('--bypass-lock');
await import(pathToFileURL(viteEntryPath).href);
