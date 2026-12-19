// Renders the same scenes as render jobs on two servers, one started with --renderer webgl2 and one with the default (auto), and
// measures the mean FLIP between the pictures (epic #4350). A still job and a video job go through each server. The video's first
// frame is the one compared. Writes artifacts/render-job-device-smoke/<scene>.png (WebGL2, WebGPU and the FLIP heat map side by side)
// and smoke-render-job-device.md. Exits 1 when a scene the support check allows did not draw on WebGPU, when a job reports a device
// it did not use, or when a picture drifts above the FLIP limit. Needs a GPU: run it under gpu-lock.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { decodePng } from './agent-icon-png.mjs';
import { parityFrames } from './parity-backends-scenes.mjs';
import { FLIP_LIMIT, parityPanelsPng } from './parity-backends-report.mjs';
import { createScratchDirectory } from './scratch-directory.mjs';

const WIDTH = 960;
const HEIGHT = 540;
const SCENES = ['plain-pbr', 'default-bloom', 'grade-vignette-grain', 'plain-pbr-aces-side-light'];
const REPOSITORY_ROOT = resolve(import.meta.dirname, '..');
const OUTPUT = resolve('artifacts', 'render-job-device-smoke');

async function connect(directory, extraArguments) {
  mkdirSync(directory, { recursive: true });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [resolve(REPOSITORY_ROOT, 'bin/crucible-mcp.mjs'), '--backend', 'gpu', '--memory', '512', '--jobs', join(directory, 'jobs'), ...extraArguments],
    cwd: directory, stderr: 'pipe' });
  const client = new Client({ name: 'crucible-job-device-proof', version: '1' });
  await client.connect(transport);
  return client;
}

async function call(client, name, argumentsValue = {}) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result.structuredContent;
}

async function finished(client, jobId) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const record = await call(client, 'scene_render_status', { jobId });
    if (['completed', 'cancelled', 'failed'].includes(record.state)) return record;
    await delay(100);
  }
  throw new Error(`Job ${jobId} did not finish within 180 seconds.`);
}

async function renderJob(client, recipe, settings) {
  const created = await call(client, 'scene_create', { recipe });
  const submitted = await call(client, 'scene_render_submit', { sessionId: created.sessionId, expectedRevision: created.revision, settings });
  const record = await finished(client, submitted.jobId);
  assert.equal(record.state, 'completed', record.reason ?? record.error);
  const result = await call(client, 'scene_render_result', { jobId: submitted.jobId, response_format: 'detailed' });
  await call(client, 'scene_dispose', { sessionId: created.sessionId });
  return result;
}

function firstFrame(videoPath, picturePath) {
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', videoPath, '-frames:v', '1', picturePath]);
}

function meanFlip(referencePath, testPath, heatPath) {
  const output = execFileSync('uv', ['run', '--no-project', '--python', '3.12', '--with', 'flip-evaluator', '--with', 'pillow', '--with', 'numpy', 'python', '-I', join(REPOSITORY_ROOT, 'scripts', 'flip-pair.py'), referencePath, testPath, '--heat', heatPath], { encoding: 'utf8' });
  const match = /mean FLIP ([\d.]+)/.exec(output);
  if (!match) throw new Error(`flip-pair.py printed no mean FLIP: ${output}`);
  return Number(match[1]);
}

mkdirSync(OUTPUT, { recursive: true });
const directory = await createScratchDirectory('crucible-job-device-');
const frames = parityFrames({ width: WIDTH, height: HEIGHT }).filter(frame => SCENES.includes(frame.name));
const rows = [];
let forcedClient;
let automaticClient;
try {
  forcedClient = await connect(join(directory), ['--renderer', 'webgl2']);
  automaticClient = await connect(join(directory, 'auto'), []);
  for (const frame of frames) {
    const row = { name: frame.name };
    try {
      for (const kind of ['image', 'video']) {
        const settings = kind === 'image' ? { kind, width: WIDTH, height: HEIGHT } : { kind, width: WIDTH, height: HEIGHT, fps: 8, duration: 0.5, encoder: 'cpu' };
        const forced = await renderJob(forcedClient, frame.recipe, settings);
        const automatic = await renderJob(automaticClient, frame.recipe, settings);
        row[`${kind}Devices`] = { forced: forced.metrics.renderer, automatic: automatic.metrics.renderer, fallback: automatic.metrics.rendererFallback };
        const pictures = ['forced', 'automatic'].map(name => join(OUTPUT, `${frame.name}.${kind}.${name}.png`));
        [forced, automatic].forEach((result, index) => {
          const artifact = result.artifacts[0].path;
          if (kind === 'image') writeFileSync(pictures[index], readFileSync(artifact));
          else firstFrame(artifact, pictures[index]);
        });
        const heat = join(OUTPUT, `${frame.name}.${kind}.flip.png`);
        row[`${kind}Flip`] = meanFlip(pictures[0], pictures[1], heat);
        if (kind === 'image') writeFileSync(join(OUTPUT, `${frame.name}.png`), parityPanelsPng(decodePng(readFileSync(pictures[0])), decodePng(readFileSync(pictures[1])), decodePng(readFileSync(heat))));
      }
    } catch (error) {
      row.error = error.message.split('\n')[0];
    }
    const devices = [row.imageDevices, row.videoDevices];
    row.status = row.error ? 'error'
      : devices.some(pair => pair.forced !== 'webgl2') ? 'fail'
        : devices.some(pair => pair.automatic !== 'webgpu') ? 'fail'
          : Math.max(row.imageFlip, row.videoFlip) > FLIP_LIMIT ? 'fail' : 'pass';
    rows.push(row);
    console.log(JSON.stringify(row));
  }
} finally {
  await forcedClient?.close();
  await automaticClient?.close();
}
const lines = [`# Render job device smoke`, '', `Mean FLIP of a render job on --renderer webgl2 against the default, at ${WIDTH}x${HEIGHT}. A scene passes at ${FLIP_LIMIT} or less.`, '',
  '| Scene | Still device | Video device | Still FLIP | Video FLIP | Status |', '| --- | --- | --- | --- | --- | --- |',
  ...rows.map(row => `| ${row.name} | ${row.imageDevices?.automatic ?? '-'} | ${row.videoDevices?.automatic ?? '-'} | ${row.imageFlip?.toFixed(4) ?? '-'} | ${row.videoFlip?.toFixed(4) ?? '-'} | ${row.status}${row.error ? `: ${row.error}` : ''} |`)];
writeFileSync(join(OUTPUT, 'smoke-render-job-device.md'), `${lines.join('\n')}\n`);
if (rows.some(row => row.status === 'fail' || row.status === 'error')) process.exit(1);
