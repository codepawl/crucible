// Draws skinned, morphed and imported GLB scenes through scene_look on two servers, one started with --renderer webgl2 and one with
// the default (auto), and measures the mean FLIP between the pictures (epic #4350). Writes artifacts/preview-device-smoke/<scene>.png
// (WebGL2, WebGPU and the FLIP heat map side by side) and smoke-preview-device.md. Exits 1 when a scene did not draw on WebGPU under
// auto, when the forced server drew on anything but WebGL2, or when a picture drifts above the FLIP limit. Needs a GPU: run it under gpu-lock.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createTexturedRigFixture } from './agent-asset-fixture.mjs';
import { decodePng } from './agent-icon-png.mjs';
import { parityFrames } from './parity-backends-scenes.mjs';
import { FLIP_LIMIT, parityPanelsPng } from './parity-backends-report.mjs';
import { createScratchDirectory } from './scratch-directory.mjs';

const WIDTH = 960;
const HEIGHT = 540;
const RECIPE_SCENES = ['skinned-bar-bent', 'morphed-box-lifted'];
const REPOSITORY_ROOT = resolve(import.meta.dirname, '..');
const OUTPUT = resolve('artifacts', 'preview-device-smoke');

async function connect(directory, extraArguments) {
  const assets = join(directory, 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, 'rig.glb'), await createTexturedRigFixture());
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [resolve(REPOSITORY_ROOT, 'bin/crucible-mcp.mjs'), '--backend', 'gpu', '--memory', '512', '--assets', assets, ...extraArguments],
    cwd: directory, stderr: 'pipe' });
  const client = new Client({ name: 'crucible-preview-device-proof', version: '1' });
  await client.connect(transport);
  return client;
}

async function call(client, name, argumentsValue = {}) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result;
}

async function lookAt(client, scene) {
  const catalog = scene.asset ? (await call(client, 'scene_asset_catalog')).structuredContent : undefined;
  const created = scene.asset
    ? await call(client, 'scene_create_asset', { recipe: { format: 'crucible.asset', schemaVersion: 1, assetId: catalog.assets[0].assetId, camera: { eye: [1, 3, 7], target: [1, 3, 0], fov: 35, near: 0.1, far: 40 } } })
    : await call(client, 'scene_create', { recipe: scene.recipe });
  const sessionId = created.structuredContent.sessionId;
  const look = await call(client, 'scene_look', { sessionId, width: scene.width, height: scene.height, ...(scene.time === undefined ? {} : { motionTime: scene.time }) });
  await call(client, 'scene_dispose', { sessionId });
  return { png: Buffer.from(look.content.find(item => item.type === 'image').data, 'base64'), render: look.structuredContent };
}

function meanFlip(referencePath, testPath, heatPath) {
  const output = execFileSync('uv', ['run', '--no-project', '--python', '3.12', '--with', 'flip-evaluator', '--with', 'pillow', '--with', 'numpy', 'python', '-I', join(REPOSITORY_ROOT, 'scripts', 'flip-pair.py'), referencePath, testPath, '--heat', heatPath], { encoding: 'utf8' });
  const match = /mean FLIP ([\d.]+)/.exec(output);
  if (!match) throw new Error(`flip-pair.py printed no mean FLIP: ${output}`);
  return Number(match[1]);
}

mkdirSync(OUTPUT, { recursive: true });
const directory = await createScratchDirectory('crucible-preview-device-');
const scenes = [
  ...parityFrames({ width: WIDTH, height: HEIGHT }).filter(frame => RECIPE_SCENES.includes(frame.name)).map(frame => ({ name: frame.name, recipe: frame.recipe, time: frame.time, width: WIDTH, height: HEIGHT })),
  { name: 'imported-textured-rig', asset: true, width: 640, height: 640 },
];
const rows = [];
let forcedClient;
let automaticClient;
try {
  forcedClient = await connect(join(directory, 'forced'), ['--renderer', 'webgl2']);
  automaticClient = await connect(join(directory, 'auto'), []);
  for (const scene of scenes) {
    const row = { name: scene.name };
    try {
      const forced = await lookAt(forcedClient, scene);
      const automatic = await lookAt(automaticClient, scene);
      row.devices = { forced: forced.render.renderer, automatic: automatic.render.renderer, fallback: automatic.render.rendererFallback };
      const pictures = [forced, automatic].map((drawn, index) => {
        const picturePath = join(OUTPUT, `${scene.name}.${index === 0 ? 'webgl2' : 'webgpu'}.png`);
        writeFileSync(picturePath, drawn.png);
        return picturePath;
      });
      const heat = join(OUTPUT, `${scene.name}.flip.png`);
      row.flip = meanFlip(pictures[0], pictures[1], heat);
      writeFileSync(join(OUTPUT, `${scene.name}.png`), parityPanelsPng(decodePng(readFileSync(pictures[0])), decodePng(readFileSync(pictures[1])), decodePng(readFileSync(heat))));
    } catch (error) {
      row.error = error.message.split('\n')[0];
    }
    row.status = row.error ? 'error'
      : row.devices.forced !== 'webgl2' || row.devices.automatic !== 'webgpu' ? 'fail'
        : row.flip > FLIP_LIMIT ? 'fail' : 'pass';
    rows.push(row);
    console.log(JSON.stringify(row));
  }
} finally {
  await forcedClient?.close();
  await automaticClient?.close();
}
const lines = ['# Preview device smoke', '', `Mean FLIP of scene_look on --renderer webgl2 against the default. A scene passes at ${FLIP_LIMIT} or less.`, '',
  '| Scene | Forced device | Default device | Mean FLIP | Status |', '| --- | --- | --- | --- | --- |',
  ...rows.map(row => `| ${row.name} | ${row.devices?.forced ?? '-'} | ${row.devices?.automatic ?? '-'} | ${row.flip?.toFixed(4) ?? '-'} | ${row.status}${row.error ? `: ${row.error}` : row.devices?.fallback ? `: ${row.devices.fallback}` : ''} |`)];
writeFileSync(join(OUTPUT, 'smoke-preview-device.md'), `${lines.join('\n')}\n`);
if (rows.some(row => row.status !== 'pass')) process.exit(1);
