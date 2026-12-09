import test from 'node:test';
import assert from 'node:assert/strict';
import { jobBrowserArguments, parseExtraChromeFlags, hasNvidiaEglLibrary, CHROME_ARGS_VARIABLE } from '../scripts/agent-chrome-args.mjs';

const TODAYS_GPU_ARGS = ['--enable-webgl', '--ignore-gpu-blocklist', '--disable-renderer-backgrounding', '--disable-audio-output'];
const TODAYS_CPU_ARGS = [...TODAYS_GPU_ARGS, '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const withNvidia = path => path === '/usr/lib64-nvidia/libEGL_nvidia.so.0';
const withoutNvidia = () => false;
const EGL_ARGS = ['--use-angle=gl-egl', '--use-gl=angle'];

test('a gpu job on headless Linux with the NVIDIA EGL library uses the EGL path', () => {
  const args = jobBrowserArguments({ backend: 'gpu', platform: 'linux', env: {}, fileExists: withNvidia });
  assert.deepEqual(args, [...TODAYS_GPU_ARGS, ...EGL_ARGS]);
});

test('the EGL library is found in any of the usual library folders', () => {
  assert.equal(hasNvidiaEglLibrary(path => path === '/usr/lib/x86_64-linux-gnu/libEGL_nvidia.so.0'), true);
  assert.equal(hasNvidiaEglLibrary(withoutNvidia), false);
});

test('a gpu job on Linux with a display keeps today args', () => {
  for (const variable of ['DISPLAY', 'WAYLAND_DISPLAY']) {
    const args = jobBrowserArguments({ backend: 'gpu', platform: 'linux', env: { [variable]: ':0' }, fileExists: withNvidia });
    assert.deepEqual(args, TODAYS_GPU_ARGS);
  }
});

test('a gpu job on headless Linux without the NVIDIA library keeps today args', () => {
  const args = jobBrowserArguments({ backend: 'gpu', platform: 'linux', env: {}, fileExists: withoutNvidia });
  assert.deepEqual(args, TODAYS_GPU_ARGS);
});

test('macOS and Windows keep today args even when the library check says yes', () => {
  for (const platform of ['darwin', 'win32']) {
    const args = jobBrowserArguments({ backend: 'gpu', platform, env: {}, fileExists: () => true });
    assert.deepEqual(args, TODAYS_GPU_ARGS);
  }
});

test('the cpu backend keeps today args on any machine', () => {
  const args = jobBrowserArguments({ backend: 'cpu', platform: 'linux', env: {}, fileExists: withNvidia });
  assert.deepEqual(args, TODAYS_CPU_ARGS);
});

test('every set of args turns the audio output off', () => {
  for (const backend of ['gpu', 'cpu']) {
    const args = jobBrowserArguments({ backend, platform: 'linux', env: { [CHROME_ARGS_VARIABLE]: '--foo' }, fileExists: withNvidia });
    assert.ok(args.includes('--disable-audio-output'));
  }
});

test('CRUCIBLE_CHROME_ARGS appends its flags after the built-in ones', () => {
  const env = { [CHROME_ARGS_VARIABLE]: '--no-sandbox  --use-gl=egl ' };
  const args = jobBrowserArguments({ backend: 'cpu', platform: 'darwin', env, fileExists: withoutNvidia });
  assert.deepEqual(args, [...TODAYS_CPU_ARGS, '--no-sandbox', '--use-gl=egl']);
});

test('an unset or empty CRUCIBLE_CHROME_ARGS adds nothing', () => {
  assert.deepEqual(parseExtraChromeFlags(undefined), []);
  assert.deepEqual(parseExtraChromeFlags('   '), []);
});

test('CRUCIBLE_CHROME_ARGS refuses a flag that does not start with --', () => {
  assert.throws(() => parseExtraChromeFlags('--ok no-dashes'), /CRUCIBLE_CHROME_ARGS flag "no-dashes" does not start with "--"/);
});

test('CRUCIBLE_CHROME_ARGS refuses more than 16 flags and says the limit', () => {
  const sixteen = Array.from({ length: 16 }, (_, index) => `--flag-${index}`).join(' ');
  assert.equal(parseExtraChromeFlags(sixteen).length, 16);
  assert.throws(() => parseExtraChromeFlags(`${sixteen} --one-more`), /17 flags; pass at most 16/);
});

test('CRUCIBLE_CHROME_ARGS refuses a flag over 200 characters', () => {
  const longFlag = `--${'a'.repeat(199)}`;
  assert.throws(() => parseExtraChromeFlags(longFlag), /201 characters; keep each flag to 200/);
  assert.equal(parseExtraChromeFlags(`--${'a'.repeat(198)}`).length, 1);
});
