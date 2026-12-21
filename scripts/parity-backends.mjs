// Draws every reference scene twice, with the WebGL2 renderer and with the WebGPU Glaze renderer, and measures the difference (#4359).
// Usage: node scripts/parity-backends.mjs [--out <directory>] [--size <width>x<height>] [--scene <name>]...
//        npm run parity:backends
// Chrome runs headless on the GPU with the page served from http://127.0.0.1, so navigator.gpu exists. A scene the WebGPU support
// check refuses (src/glaze-webgpu-support.js) is listed as WebGL2 only with its reasons and issue numbers and is not drawn on WebGPU.
// Writes parity.md and parity.json plus, for each scene both backends drew, <scene>.png with WebGL2, WebGPU and the FLIP heat map side by side.
// Needs `uv` for the FLIP error (scripts/flip-pair.py). Exits 1 when a scene fails or errors, 0 when every scene passes or is WebGL2 only.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from './agent-icon-png.mjs';
import { BUNDLED_CUBE_LOOK_NAMES, BUNDLED_ENVIRONMENT_NAMES, catalogLookReferences } from '../src/look-catalog.js';
import { parityFrames } from './parity-backends-scenes.mjs';
import { compareObjectIdImages, objectIdSummary } from './parity-backends-ids.mjs';
import { parityPanelsPng, parityStatus, parityTable } from './parity-backends-report.mjs';

const REPOSITORY_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHROME_PATH = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// Forcing Direct3D on macOS leaves Chrome without a WebGPU adapter.
export function parityGpuArguments(platform = process.platform) {
  const angle = platform === 'darwin' ? '--use-angle=metal' : '--use-angle=d3d11';
  return [angle, '--enable-gpu', '--ignore-gpu-blocklist', '--disable-audio-output'];
}
const PAGE_PATH = '/parity-backends.html';
const PAGE_HTML = '<!doctype html><meta charset="utf-8"><title>parity</title><body><script type="module" src="/scripts/parity-backends-page.js"></script>';
const OPTIONS_HELP = 'Options: --out <directory>, --size <width>x<height>, --scene <name> (repeatable).';

export function parseParityArguments(argumentList) {
  const options = { out: join(REPOSITORY_ROOT, 'artifacts', 'backend-parity'), width: 960, height: 540, scenes: [] };
  for (let index = 0; index < argumentList.length; index += 2) {
    const name = argumentList[index];
    const value = argumentList[index + 1];
    if (value === undefined) throw new Error(`${name} needs a value. ${OPTIONS_HELP}`);
    if (name === '--out') options.out = resolve(value);
    else if (name === '--scene') options.scenes.push(value);
    else if (name === '--size') {
      const match = /^(\d+)x(\d+)$/.exec(value);
      if (!match || Number(match[1]) < 64 || Number(match[2]) < 64 || Number(match[1]) > 1920 || Number(match[2]) > 1080) throw new Error('Pass --size as <width>x<height> from 64x64 to 1920x1080, for example --size 960x540.');
      options.width = Number(match[1]);
      options.height = Number(match[2]);
    } else throw new Error(`Unknown option ${name}. ${OPTIONS_HELP}`);
  }
  return options;
}

async function startServer() {
  const { createServer } = await import('vite');
  const pagePlugin = {
    name: 'parity-backends-page',
    configureServer(server) {
      server.middlewares.use(PAGE_PATH, (_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end(PAGE_HTML);
      });
    },
  };
  const server = await createServer({ root: REPOSITORY_ROOT, configFile: false, logLevel: 'error', plugins: [pagePlugin], optimizeDeps: { noDiscovery: true }, server: { host: '127.0.0.1', port: 0, strictPort: false } });
  await server.listen();
  const address = server.httpServer.address();
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

function meanFlip(referencePath, testPath, heatPath) {
  const output = execFileSync('uv', ['run', '--no-project', '--python', '3.12', '--with', 'flip-evaluator', '--with', 'pillow', '--with', 'numpy', 'python', '-I', join(REPOSITORY_ROOT, 'scripts', 'flip-pair.py'), referencePath, testPath, '--heat', heatPath], { encoding: 'utf8' });
  const match = /mean FLIP ([\d.]+)/.exec(output);
  if (!match) throw new Error(`flip-pair.py printed no mean FLIP: ${output}`);
  return Number(match[1]);
}

// The bundled HDRI and .cube files a recipe names, read from assets/looks for the page to register.
function lookDataFor(recipe) {
  const { environments, looks } = catalogLookReferences(recipe);
  const lookData = {};
  for (const name of environments.filter(reference => BUNDLED_ENVIRONMENT_NAMES.includes(reference))) {
    lookData[name] = { kind: 'environment', base64: readFileSync(join(REPOSITORY_ROOT, 'assets', 'looks', `${name}.hdr`)).toString('base64') };
  }
  for (const name of looks.filter(reference => BUNDLED_CUBE_LOOK_NAMES.includes(reference))) {
    lookData[name] = { kind: 'look', text: readFileSync(join(REPOSITORY_ROOT, 'assets', 'looks', `${name}.cube`), 'utf8') };
  }
  return lookData;
}

async function renderOnBackend(page, frame, backend, options) {
  return page.evaluate(parameters => window.parityRender(parameters), { recipe: frame.recipe, lookData: lookDataFor(frame.recipe), backend, width: options.width, height: options.height, time: frame.time, textures: frame.textures, patch: frame.patch, warmup: frame.warmup });
}

// Scenes whose object ID images are compared byte for byte (#4364).
const OBJECT_ID_SCENES = new Set(['plain-pbr', 'plain-pbr-aces-side-light', 'default-bloom', 'clip-renderer-plane', 'clip-part-planes', 'shadow-only', 'holdout-shadow-catcher', 'flush-cut', 'flush-moving', 'flush-skin', 'flush-water', 'tex-uv1-mask', 'live-geometry-update', 'vertex-opacity-blend', 'vertex-color-alpha', 'snippet-mask-discard']);

async function compareObjectIds(page, frame, options, stress = null) {
  const parameters = { recipe: frame.recipe, lookData: lookDataFor(frame.recipe), width: options.width, height: options.height, time: frame.time, textures: frame.textures, stress, patch: frame.patch };
  const webgl2 = await page.evaluate(argument => window.parityObjectIds(argument), { ...parameters, backend: 'webgl2' });
  const webgpu = await page.evaluate(argument => window.parityObjectIds(argument), { ...parameters, backend: 'webgpu' });
  return compareObjectIdImages(Buffer.from(webgl2.base64, 'base64'), Buffer.from(webgpu.base64, 'base64'), options.width, options.height);
}

// The exposure each backend chose for an auto exposure scene, so a flat clamp at the limit cannot pass for a working meter.
function exposureSummary({ webgl2, webgpu }) {
  const show = chosen => (chosen ? `${chosen.exposure.toFixed(4)} (target ${chosen.target.toFixed(4)}, luminance ${chosen.luminance.toFixed(4)})` : 'none');
  return `WebGL2 ${show(webgl2)}, WebGPU ${show(webgpu)}`;
}

async function compareScene(page, frame, options) {
  const webgl2 = await renderOnBackend(page, frame, 'webgl2', options);
  const row = { name: frame.name, supported: webgl2.support.supported, reasons: webgl2.support.reasons };
  if (!row.supported) return { ...row, status: parityStatus(row) };
  const webgpu = await renderOnBackend(page, frame, 'webgpu', options);
  const webgl2Path = join(options.out, `${frame.name}.webgl2.png`);
  const webgpuPath = join(options.out, `${frame.name}.webgpu.png`);
  const heatPath = join(options.out, `${frame.name}.flip.png`);
  writeFileSync(webgl2Path, Buffer.from(webgl2.png, 'base64'));
  writeFileSync(webgpuPath, Buffer.from(webgpu.png, 'base64'));
  const flip = meanFlip(webgl2Path, webgpuPath, heatPath);
  const panels = parityPanelsPng(decodePng(readFileSync(webgl2Path)), decodePng(readFileSync(webgpuPath)), decodePng(readFileSync(heatPath)));
  writeFileSync(join(options.out, `${frame.name}.png`), panels);
  for (const path of [webgl2Path, webgpuPath, heatPath]) rmSync(path);
  const ids = OBJECT_ID_SCENES.has(frame.name) ? await compareObjectIds(page, frame, options) : undefined;
  const exposures = webgl2.autoExposure ? { webgl2: webgl2.autoExposure, webgpu: webgpu.autoExposure } : undefined;
  return { ...row, meanFlip: flip, ids, exposures, status: parityStatus({ ...row, meanFlip: flip }) };
}

async function main() {
  const options = parseParityArguments(process.argv.slice(2));
  const frames = parityFrames(options).filter(frame => options.scenes.length === 0 || options.scenes.includes(frame.name));
  if (frames.length === 0) throw new Error('No scene matches --scene. Names: ' + parityFrames(options).map(frame => frame.name).join(', '));
  if (!existsSync(CHROME_PATH)) throw new Error(`Chrome is not at ${CHROME_PATH}. Set CHROME_PATH to chrome.exe.`);
  mkdirSync(options.out, { recursive: true });
  const { server, origin } = await startServer();
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true, args: parityGpuArguments() });
  const rows = [];
  const stressRows = [];
  try {
    const page = await browser.newPage({ viewport: { width: options.width, height: options.height } });
    page.on('pageerror', error => console.error(`page error: ${error.message}`));
    await page.goto(`${origin}${PAGE_PATH}`);
    await page.waitForFunction(() => window.parityReady === true, null, { timeout: 120000 });
    for (const frame of frames) {
      try {
        rows.push(await compareScene(page, frame, options));
      } catch (error) {
        rows.push({ name: frame.name, supported: false, error: error.message.split('\n')[0], status: 'error' });
      }
      console.log(`${frame.name}: ${rows.at(-1).status}${rows.at(-1).meanFlip === undefined ? '' : ` (FLIP ${rows.at(-1).meanFlip.toFixed(4)})`}${rows.at(-1).ids ? ` ids: ${objectIdSummary(rows.at(-1).ids)}` : ''}${rows.at(-1).exposures ? ` exposure: ${exposureSummary(rows.at(-1).exposures)}` : ''}`);
    }
    const stressFrame = frames.find(frame => frame.name === 'plain-pbr');
    if (stressFrame) {
      for (const groups of [['repeats'], ['mirrored'], ['mask'], ['blend'], ['additive'], ['single-sided'], ['repeats', 'mirrored', 'mask', 'blend', 'additive', 'single-sided']]) {
        const name = groups.length > 1 ? 'ids-stress all' : `ids-stress ${groups[0]}`;
        try {
          const ids = await compareObjectIds(page, stressFrame, options, groups);
          stressRows.push({ name, ids });
          console.log(`${name}: ${objectIdSummary(ids)}`);
        } catch (error) {
          stressRows.push({ name, error: error.message.split('\n')[0] });
          console.log(`${name}: error ${error.message.split('\n')[0]}`);
        }
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
  const stressTable = stressRows.length ? `\n\nObject id stress scenes (plain-pbr plus the named parts):\n\n| Scene | Pixels differing | On silhouettes | Inside | Ids | Same id set |\n| --- | --- | --- | --- | --- | --- |\n${stressRows.map(row => row.error ? `| ${row.name} | error: ${row.error} | | | | |` : `| ${row.name} | ${row.ids.mismatches} | ${row.ids.silhouetteMismatches} | ${row.ids.interiorMismatches} | ${row.ids.ids} | ${row.ids.sameIdSet} |`).join('\n')}` : '';
  const table = `${parityTable(rows, options)}${stressTable}`;
  writeFileSync(join(options.out, 'parity.md'), `${table}\n`);
  writeFileSync(join(options.out, 'parity.json'), `${JSON.stringify({ size: { width: options.width, height: options.height }, rows, idStress: stressRows }, null, 2)}\n`);
  console.log(`\n${table}`);
  if (rows.some(row => row.status === 'fail' || row.status === 'error' || row.ids?.interiorMismatches > 0 || row.ids?.sameIdSet === false) || stressRows.some(row => row.error || row.ids.interiorMismatches > 0 || !row.ids.sameIdSet)) process.exitCode = 1;
}

if (process.argv[1]?.endsWith('parity-backends.mjs')) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
