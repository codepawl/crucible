// Real pixels for <crucible-scene> on the device policy (#4350). Packs reference scenes, opens each pack in headless Chrome on the GPU
// twice (the page default, which draws on WebGPU when the support check allows, and ?backend=webgl2), screenshots the element and
// measures the mean FLIP between the two. Then it destroys the WebGPU device under a live element and checks that the scene comes back.
// Usage: node scripts/smoke-crucible-scene.mjs [--out <directory>] [--scene <name>]...
//        npm run smoke:crucible-scene
// Writes <scene>.png (WebGL2, WebGPU and the FLIP heat map side by side) and smoke-crucible-scene.md. Exits 1 when a scene that the
// support check allows did not draw on WebGPU, drew above the FLIP limit, or when the loss recovery did not work.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { decodePng } from './agent-icon-png.mjs';
import { parityFrames } from './parity-backends-scenes.mjs';
import { FLIP_LIMIT, parityPanelsPng } from './parity-backends-report.mjs';
import { packRecipeFile } from '../src/scene-pack.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHROME_PATH = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const GPU_ARGUMENTS = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-audio-output'];
const SIZE = Object.freeze({ width: 960, height: 540 });
const SCENES = Object.freeze(['plain-pbr', 'plain-pbr-aces-side-light', 'default-bloom', 'grade-vignette-grain', 'plain-pbr-depth-of-field', 'pattern-box-mapped', 'cascades-soft-sun', 'hdri-lighting-after']);
const CONTENT_TYPES = Object.freeze({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.pack': 'application/octet-stream' });
const TIMEOUT_MS = 60000;

function parseArguments(argumentList) {
  const options = { out: join(REPOSITORY_ROOT, 'artifacts', 'crucible-scene-smoke'), scenes: [] };
  for (let index = 0; index < argumentList.length; index += 2) {
    const [name, value] = [argumentList[index], argumentList[index + 1]];
    if (value === undefined) throw new Error(`${name} needs a value. Options: --out <directory>, --scene <name> (repeatable).`);
    if (name === '--out') options.out = resolve(value);
    else if (name === '--scene') options.scenes.push(value);
    else throw new Error(`Unknown option ${name}. Options: --out <directory>, --scene <name> (repeatable).`);
  }
  return options;
}

function serveFolder(folder) {
  const server = createServer(async (request, response) => {
    const requested = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const path = resolve(folder, requested === '/' ? 'index.html' : `.${requested}`);
    if (!path.startsWith(folder + sep) || !(extname(path) in CONTENT_TYPES)) return response.writeHead(404).end();
    try {
      return response.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(path)] }).end(await readFile(path));
    } catch {
      return response.writeHead(404).end();
    }
  });
  return new Promise((resolveServer, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveServer(server));
  });
}

function meanFlip(referencePath, testPath, heatPath) {
  const output = execFileSync('uv', ['run', '--no-project', '--python', '3.12', '--with', 'flip-evaluator', '--with', 'pillow', '--with', 'numpy', 'python', '-I', join(REPOSITORY_ROOT, 'scripts', 'flip-pair.py'), referencePath, testPath, '--heat', heatPath], { encoding: 'utf8' });
  const match = /mean FLIP ([\d.]+)/.exec(output);
  if (!match) throw new Error(`flip-pair.py printed no mean FLIP: ${output}`);
  return Number(match[1]);
}

// Keeps every WebGPU device the page opens, so the smoke can destroy one the way a driver reset would.
const CAPTURE_DEVICES = () => {
  window.openedGpuDevices = [];
  const original = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function requestDevice(...parameters) {
    const device = await original.apply(this, parameters);
    window.openedGpuDevices.push(device);
    return device;
  };
};

async function openScene(browser, origin, query) {
  const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 1 });
  page.setDefaultTimeout(TIMEOUT_MS);
  page.on('pageerror', error => console.error(`page error: ${error.message}`));
  await page.addInitScript(CAPTURE_DEVICES);
  await page.goto(`${origin}/index.html${query}`);
  const state = await page.waitForFunction(() => {
    const state = document.querySelector('crucible-scene').getAttribute('state');
    return state === 'loading' ? false : state;
  }).then(handle => handle.jsonValue());
  if (state !== 'live') throw new Error(`the scene ended in state "${state}"`);
  return page;
}

// The element fades its canvas in over 240 ms; a screenshot taken before that is darker.
async function pictureOf(page, path) {
  await page.evaluate(async () => {
    const element = document.querySelector('crucible-scene');
    await Promise.all(element.shadowRoot.getAnimations({ subtree: true }).map(animation => animation.finished));
    await new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
  writeFileSync(path, await page.screenshot({ type: 'png' }));
}

const deviceOf = page => page.evaluate(() => document.querySelector('crucible-scene').device);

async function packScene(frame, temporary) {
  const folder = join(temporary, frame.name);
  const recipePath = join(temporary, `${frame.name}.json`);
  writeFileSync(recipePath, JSON.stringify(frame.recipe));
  await packRecipeFile({ recipePath, outDir: folder, runtimePath: join(temporary, 'runtime', 'crucible-scene.js'), packageRoot: temporary });
  return folder;
}

async function compareScene(browser, frame, options, temporary) {
  const server = await serveFolder(await packScene(frame, temporary));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const row = { name: frame.name };
  try {
    const paths = { webgl2: join(temporary, `${frame.name}.webgl2.png`), webgpu: join(temporary, `${frame.name}.webgpu.png`), heat: join(temporary, `${frame.name}.flip.png`) };
    const forced = await openScene(browser, origin, '?backend=webgl2');
    row.forcedDevice = await deviceOf(forced);
    await pictureOf(forced, paths.webgl2);
    await forced.close();
    const automatic = await openScene(browser, origin, '');
    row.device = await deviceOf(automatic);
    await pictureOf(automatic, paths.webgpu);
    await automatic.close();
    row.meanFlip = meanFlip(paths.webgl2, paths.webgpu, paths.heat);
    writeFileSync(join(options.out, `${frame.name}.png`), parityPanelsPng(decodePng(readFileSync(paths.webgl2)), decodePng(readFileSync(paths.webgpu)), decodePng(readFileSync(paths.heat))));
  } catch (error) {
    row.error = error.message.split('\n')[0];
  } finally {
    server.close();
  }
  row.status = row.error ? 'error' : row.forcedDevice?.backend !== 'webgl2' ? 'fail' : row.device?.backend !== 'webgpu' ? (row.device?.tried?.length > 0 ? 'webgl2-fallback' : 'fail') : row.meanFlip > FLIP_LIMIT ? 'fail' : 'pass';
  return row;
}

// Destroys the WebGPU device under a live element, twice. The first loss opens a fresh WebGPU device and the second stays on WebGL2.
async function checkLossRecovery(browser, frame, options, temporary) {
  const server = await serveFolder(await packScene(frame, temporary));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const steps = [];
  try {
    const page = await openScene(browser, origin, '');
    steps.push({ step: 'start', backend: (await deviceOf(page)).backend });
    await pictureOf(page, join(temporary, 'loss-1.png'));
    const waitForDevice = () => page.evaluate(() => new Promise(resolveEvent => document.querySelector('crucible-scene').addEventListener('crucible-scene-device', event => resolveEvent(event.detail), { once: true })));
    for (const step of ['first loss', 'second loss']) {
      const rebuilt = waitForDevice();
      await page.evaluate(() => window.openedGpuDevices.at(-1).destroy());
      const detail = await rebuilt;
      steps.push({ step, backend: detail.device.backend, reason: detail.reason, tried: detail.device.tried.map(item => item.reason) });
      await pictureOf(page, join(temporary, `loss-${steps.length}.png`));
    }
    const [start, first, second] = [1, 2, 3].map(index => decodePng(readFileSync(join(temporary, `loss-${index}.png`))));
    writeFileSync(join(options.out, 'loss-recovery.png'), parityPanelsPng(start, first, second));
    await page.close();
  } finally {
    server.close();
  }
  const [start, first, second] = steps;
  const ok = start?.backend === 'webgpu' && first?.backend === 'webgpu' && second?.backend === 'webgl2' && /lost/.test(second.tried.join(' '));
  return { steps, ok };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (!existsSync(CHROME_PATH)) throw new Error(`Chrome is not at ${CHROME_PATH}. Set CHROME_PATH to chrome.exe.`);
  const frames = parityFrames(SIZE).filter(frame => (options.scenes.length === 0 ? SCENES : options.scenes).includes(frame.name));
  if (frames.length === 0) throw new Error(`No scene matches --scene. Names: ${SCENES.join(', ')}`);
  mkdirSync(options.out, { recursive: true });
  const temporary = mkdtempSync(join(tmpdir(), 'crucible-scene-smoke-'));
  await build({ entryPoints: [join(REPOSITORY_ROOT, 'src', 'crucible-scene.js')], bundle: true, format: 'esm', splitting: true, minify: true, outdir: join(temporary, 'runtime'), logLevel: 'error' });
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true, args: GPU_ARGUMENTS });
  const rows = [];
  let recovery = null;
  try {
    for (const frame of frames) {
      rows.push(await compareScene(browser, frame, options, temporary));
      const row = rows.at(-1);
      console.log(`${row.name}: ${row.status}${row.meanFlip === undefined ? '' : ` (FLIP ${row.meanFlip.toFixed(4)})`}${row.error ? ` ${row.error}` : ''}`);
    }
    recovery = await checkLossRecovery(browser, frames.find(frame => frame.name === 'plain-pbr') ?? frames[0], options, temporary).catch(error => ({ ok: false, steps: [], error: error.message.split('\n')[0] }));
    console.log(`loss recovery: ${recovery.ok ? 'pass' : 'fail'} ${JSON.stringify(recovery.steps)}${recovery.error ?? ''}`);
  } finally {
    await browser.close();
    rmSync(temporary, { recursive: true, force: true });
  }
  const table = ['| Scene | Page default | Mean FLIP | Result | Why WebGL2 |', '| --- | --- | --- | --- | --- |', ...rows.map(row => `| ${row.name} | ${row.device?.backend ?? '-'} | ${row.meanFlip === undefined ? '-' : row.meanFlip.toFixed(4)} | ${row.status} | ${(row.device?.tried ?? []).map(item => item.reason).join('; ')} |`)].join('\n');
  writeFileSync(join(options.out, 'smoke-crucible-scene.md'), `${table}\n\nLoss recovery: ${recovery.ok ? 'pass' : 'fail'} ${JSON.stringify(recovery.steps)}\n`);
  console.log(`\n${table}`);
  if (rows.some(row => row.status !== 'pass' && row.status !== 'webgl2-fallback') || !recovery.ok) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
