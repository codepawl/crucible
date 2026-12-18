// Headless Chrome with audio output on leaves handles in the Windows audio engine after every launch (#3198), so every launch in
// scripts/ turns audio output off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jobBrowserArguments } from '../scripts/agent-chrome-args.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const FLAG = "'--disable-audio-output'";
const SWITCH_LIST = /\[(?:[^[\]]|\[[^[\]]*\])*\]/g;
const BASE_SWITCH = /'--(?:enable-webgl|ignore-gpu-blocklist)'/;
// A script that takes its switches from the shared job browser list gets the flag from there; the test below pins that list.
const SHARED_ARGUMENTS_IMPORT = "from './agent-chrome-args.mjs'";

function launchingScripts() {
  return readdirSync(join(root, 'scripts'))
    .filter(name => /\.m?js$/.test(name))
    .map(name => ({ name, source: readFileSync(join(root, 'scripts', name), 'utf8') }))
    .filter(({ source }) => source.includes('chromium.launch('));
}

test('every chromium.launch in scripts/ passes --disable-audio-output', () => {
  const scripts = launchingScripts();
  // The floor only proves the scan still finds the launching scripts; it drops when a smoke script is retired (#4341).
  assert.ok(scripts.length >= 30, `found ${scripts.length} launching scripts`);
  const missing = scripts
    .filter(({ source }) => !source.includes(FLAG) && !source.includes(SHARED_ARGUMENTS_IMPORT))
    .map(({ name }) => name);
  assert.deepEqual(missing, []);
});

test('the shared job browser switches turn audio output off for every backend and platform', () => {
  for (const backend of ['gpu', 'cpu']) {
    for (const platform of ['linux', 'darwin', 'win32']) {
      const switches = jobBrowserArguments({ backend, platform, env: {}, fileExists: () => true });
      assert.ok(switches.includes('--disable-audio-output'), `${backend} on ${platform}: ${switches.join(' ')}`);
    }
  }
});

test('each Chrome switch list in a launching script, including each side of a ternary, has --disable-audio-output', () => {
  const missing = [];
  for (const { name, source } of launchingScripts()) {
    for (const list of source.match(SWITCH_LIST) ?? []) {
      if (BASE_SWITCH.test(list) && !list.includes(FLAG)) missing.push(`${name}: ${list}`);
    }
  }
  assert.deepEqual(missing, []);
});
