// The `loop` setting of a video render job (#4231): the job lasts whole loops, leaves out the frame that would repeat frame 0,
// passes the loop to every frame and reports the step across the seam next to the ordinary steps. The last tests run the real
// MCP server on the CPU backend (SwiftShader), so they need Chrome and ffmpeg like the other MCP tests.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { normalizeJobSettings } from '../scripts/agent-render-jobs.mjs';
import { conciseJobResult } from '../scripts/mcp-response-format.mjs';
import { LOOP_JOB_NOTE, LOOP_PROBE_SIDE, LOOP_SEAM_HEADROOM, createLoopStepMeter, loopProbeSize, loopSeamDiagnostic, loopStepReport, meanColorStep } from '../scripts/render-job-loop.js';
import { LOOP_EFFECTS } from '../src/seamless-loop.js';

const VIDEO = { kind: 'video', width: 128, height: 72 };
const sceneRecipe = { format: 'crucible.scene' };

function settingsOf(settings, recipe = sceneRecipe) {
  return normalizeJobSettings({ ...VIDEO, ...settings }, [], recipe);
}

test('a looped job lasts one loop and leaves out the frame that would repeat frame 0', () => {
  const settings = settingsOf({ fps: 24, loop: { seconds: 6 } });
  assert.deepEqual(settings.loop, { seconds: 6 });
  assert.equal(settings.duration, 6);
  assert.equal(settings.frameCount, 144, 'frames 0 to 143; frame 144 is frame 0 again');
  assert.equal(settingsOf({ fps: 24, duration: 6 }).frameCount, 144, 'the same count as a plain 6 second job');
});

test('the loop snaps to whole frames and the job to whole loops', () => {
  const settings = settingsOf({ fps: 24, duration: 10, loop: { seconds: 3.02, effects: ['wind', 'fog'] } });
  assert.deepEqual(settings.loop, { seconds: 3, effects: ['wind', 'fog'] });
  assert.equal(settings.duration, 9, '10 seconds is nearest to three loops of 3');
  assert.equal(settings.frameCount, 216);
  assert.equal(settingsOf({ fps: 30, duration: 0.4, loop: { seconds: 2 } }).duration, 2, 'never less than one loop');
  assert.equal(settingsOf({ fps: 10, duration: 60, loop: { seconds: 7 } }).duration, 56, 'the loops that fit in the longest job');
  assert.equal(settingsOf({ fps: 12, loop: { seconds: 2 } }, { format: 'crucible.scene', physics: { duration: 9, bodies: [] } }).duration, 2,
    'a default length from the recipe does not stretch the loop');
});

test('stored loop settings normalise to themselves', () => {
  for (const input of [{ fps: 24, duration: 10, loop: { seconds: 3.02 } }, { fps: 7, duration: 5, loop: { seconds: 1.3, effects: ['water'] } }]) {
    const settings = settingsOf(input);
    const { frameCount, ...stored } = JSON.parse(JSON.stringify(settings));
    assert.deepEqual(normalizeJobSettings(stored, [], sceneRecipe), settings);
    assert.equal(frameCount, settings.frameCount);
  }
});

test('a job without loop keeps its settings', () => {
  const settings = settingsOf({ fps: 24, duration: 2.5 });
  assert.equal(settings.loop, undefined);
  assert.equal(settings.frameCount, 60);
});

test('a loop the job cannot render is refused with what to send instead', () => {
  const refused = [
    [{ kind: 'image', loop: { seconds: 6 } }, /loop needs kind video.*received kind image.*leave loop out/],
    [{ kind: 'stills', loop: { seconds: 6 } }, /loop needs kind video/],
    [{ loop: { seconds: 6 }, renderer: { type: 'pathTracer' } }, /path tracer does not loop effects\. Leave renderer and quality final out/],
    [{ loop: { seconds: 6 }, rendererTime: { rate: 2 } }, /rate 1, got rendererTime\.rate 2/],
    [{ loop: { seconds: 0.2 } }, /loop\.seconds must be the loop length in seconds from 0\.5 to 60, got 0\.2\. Ask the person/],
    [{ loop: { seconds: 61 } }, /from 0\.5 to 60, got 61/],
    [{ loop: {} }, /loop\.seconds must be the loop length/],
    [{ loop: { seconds: '6' } }, /got "6"/],
    [{ fps: 1, loop: { seconds: 0.5 } }, /is 1 frame; a loop needs at least 2\. Raise fps or loop\.seconds/],
    [{ loop: { seconds: 6, effects: ['waves'] } }, /loop\.effects must list each effect to loop once, from wind, water, fog, rain, sky, got \["waves"\]/],
    [{ loop: { seconds: 6, effects: [] } }, /Leave it out to loop every effect/],
    [{ loop: { seconds: 6, effects: ['wind', 'wind'] } }, /each effect to loop once/],
    [{ loop: { seconds: 6, effects: 'wind' } }, /loop\.effects must list/],
    [{ loop: { period: 6 } }, /Unknown loop field: period\. Allowed fields: seconds, effects/],
    [{ loop: 6 }, /loop must be an object such as \{ seconds: 6 \}/],
    [{ loop: null }, /loop must be an object/],
    [{ duration: 90, loop: { seconds: 6 } }, /duration must be within 0\.1 and 60/],
    [{ fps: 60, duration: 60, loop: { seconds: 30 } }, /Job exceeds \d+ frames/],
  ];
  for (const [settings, message] of refused) assert.throws(() => settingsOf(settings), message, JSON.stringify(settings));
  const cutRecipe = { format: 'crucible.scene', timeline: { shots: [{ name: 'wide', duration: 6 }] } };
  assert.throws(() => settingsOf({ loop: { seconds: 6 }, timeline: { start: 0 } }, cutRecipe), /one continuous shot\. Leave timeline out/);
  assert.match(quotedRefusal(), /got \["x{70,80}\.\.\.\. Leave it out/);
  assert.deepEqual(settingsOf({ loop: { seconds: 6 }, rendererTime: { start: 4, rate: 1 } }).rendererTime, { start: 4, rate: 1 }, 'a start only shifts the phase');
  assert.deepEqual(settingsOf({ loop: { seconds: 6, effects: [...LOOP_EFFECTS] } }).loop.effects, LOOP_EFFECTS);
});

test('the probe keeps the frame shape inside its longer side', () => {
  assert.deepEqual(loopProbeSize(1920, 1080), { width: LOOP_PROBE_SIDE, height: 72 });
  assert.deepEqual(loopProbeSize(1080, 1920), { width: 72, height: LOOP_PROBE_SIDE });
  assert.deepEqual(loopProbeSize(64, 64), { width: LOOP_PROBE_SIDE, height: LOOP_PROBE_SIDE });
  assert.deepEqual(loopProbeSize(1920, 2), { width: LOOP_PROBE_SIDE, height: 1 });
});

// The schema leaves loop open, so the refusal must not echo a long value whole.
function quotedRefusal() {
  try {
    settingsOf({ loop: { seconds: 6, effects: ['x'.repeat(5000)] } });
  } catch (error) {
    return error.message;
  }
  return '';
}

function pixels(...levels) {
  return Uint8ClampedArray.from(levels.flatMap(level => [level, level, level, 255]));
}

test('a step is the mean change of the colour channels and ignores alpha', () => {
  assert.equal(meanColorStep(pixels(10, 20), pixels(14, 20)), 2);
  assert.equal(meanColorStep(Uint8ClampedArray.from([0, 0, 0, 255]), Uint8ClampedArray.from([3, 0, 0, 0])), 1);
  assert.throws(() => meanColorStep(pixels(1), pixels(1, 2)), /same size/);
});

test('the meter reports each step from the frame before and back to the first', () => {
  const meter = createLoopStepMeter();
  const shared = pixels(10, 10);
  assert.deepEqual(meter.add(shared), { toFirst: 0 });
  shared.fill(99);
  assert.deepEqual(meter.add(pixels(12, 10)), { step: 1, toFirst: 1 }, 'the meter keeps its own copy of a frame');
  assert.deepEqual(meter.add(pixels(16, 10)), { step: 2, toFirst: 3 });
  assert.deepEqual(meter.add(pixels(11, 10)), { step: 2.5, toFirst: 0.5 });
});

test('the report sets the seam step next to the ordinary steps', () => {
  const settings = settingsOf({ fps: 4, duration: 2, loop: { seconds: 1, effects: ['wind'] } });
  const report = loopStepReport(settings, [0.5004, 0.9, 0.1, 0.7, 0.3, 0.6, 0.2], 0.41239);
  assert.deepEqual(report, { seconds: 1, cycles: 2, frames: 4, effects: ['wind'], seamStep: 0.412, normalStep: { median: 0.5, max: 0.9 } });
  assert.equal(loopStepReport(settingsOf({ fps: 2, loop: { seconds: 2 } }), [0.2, 0.4, 0.8], 0.1).normalStep.median, 0.4);
  assert.equal(loopSeamDiagnostic(report), undefined, 'a seam inside the ordinary steps is clean');
  assert.equal(loopSeamDiagnostic({ ...report, seamStep: 0.905 }), undefined, 'a hundredth of a level is noise');
  assert.equal(loopSeamDiagnostic({ ...report, seamStep: 0.9 * LOOP_SEAM_HEADROOM }), undefined, 'one clean loop can put its largest step on the seam');
  assert.equal(loopSeamDiagnostic({ ...report, seamStep: 1.2 }).kind, 'loop-seam');
  const jump = loopSeamDiagnostic({ ...report, seamStep: 4.2 });
  assert.equal(jump.kind, 'loop-seam');
  assert.equal(jump.severity, 'warning');
  assert.match(jump.message, /last frame to the first moves 4\.2 levels and the largest step between neighbouring frames is 0\.9/);
  assert.match(jump.fix, /ask the person/);
});

test('the concise job result keeps the loop numbers', () => {
  const loop = { seconds: 1, cycles: 1, frames: 8, seamStep: 0.3, normalStep: { median: 0.4, max: 0.5 } };
  const concise = conciseJobResult({ jobId: 'job', sourceRevision: 0, artifacts: [], metrics: { graphics: 'gpu', loop } });
  assert.deepEqual(concise.metrics, { loop });
});

test('the capability note tells the agent to ask and how to read the numbers', () => {
  assert.match(LOOP_JOB_NOTE, /Ask the person for seconds and for which effects loop/);
  assert.match(LOOP_JOB_NOTE, /seamStep well above normalStep\.max/);
  for (const effect of LOOP_EFFECTS) assert.ok(LOOP_JOB_NOTE.includes(effect), effect);
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
const needsFfmpeg = { skip: !hasFfmpeg && 'ffmpeg is not installed' };
// Leaves fill the frame and sway hard, so the wind decides every step; the water sheet is a sliver at the bottom.
const swayRecipe = {
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'box', type: 'box' }, { id: 'cone', type: 'cone' }],
  materials: [
    { id: 'soil', color: [0.3, 0.26, 0.2] },
    { id: 'leaf', tag: 'foliage', color: [0.2, 0.5, 0.15] },
    { id: 'water', tag: 'water', color: [0.1, 0.2, 0.3], ripples: { strength: 0.7, speed: 1 } },
  ],
  nodes: [
    { id: 'ground', geometry: 'box', material: 'soil', translation: [0, -0.2, 0], scale: [12, 0.4, 12] },
    { id: 'pond', geometry: 'box', material: 'water', translation: [0, 0.03, 2.4], scale: [6, 0.04, 1.2] },
    { id: 'bush-a', geometry: 'cone', material: 'leaf', translation: [-0.9, 1.19, 0], scale: [1.6, 2.4, 1.6] },
    { id: 'bush-b', geometry: 'cone', material: 'leaf', translation: [0.9, 0.99, -0.4], scale: [1.4, 2, 1.4] },
  ],
  camera: { eye: [0, 1.5, 5], target: [0, 1, 0], fov: 40 },
  environment: { wind: { strength: 3, direction: 20 } },
};

let directory;
let client;
let sessionId;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'crucible-job-loop-'));
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [resolve('bin/crucible-mcp.mjs'), '--backend', 'cpu', '--memory', '96', '--jobs', join(directory, 'jobs')], cwd: directory, stderr: 'pipe' });
  client = new Client({ name: 'crucible-job-loop-test', version: '1' });
  await client.connect(transport, { timeout: 240000 });
  sessionId = (await client.callTool({ name: 'scene_create', arguments: { recipe: swayRecipe } }, { timeout: 120000 })).structuredContent.sessionId;
});

after(async () => {
  await client?.close();
  await rm(directory, { recursive: true, force: true });
});

function submit(settings) {
  return client.callTool({ name: 'scene_render_submit', arguments: { sessionId, expectedRevision: 0, settings: { ...VIDEO, ...settings } } }, { timeout: 120000 });
}

async function render(settings) {
  const submitted = await submit(settings);
  assert.equal(submitted.isError, undefined, submitted.content?.[0]?.text);
  const { jobId } = submitted.structuredContent;
  for (let attempt = 0; attempt < 600; attempt++) {
    const status = (await client.callTool({ name: 'scene_render_status', arguments: { jobId } })).structuredContent;
    if (status.state === 'completed') break;
    assert.ok(['queued', 'running'].includes(status.state), `${status.state}: ${status.reason}`);
    await delay(200);
  }
  const result = (await client.callTool({ name: 'scene_render_result', arguments: { jobId } })).structuredContent;
  await client.callTool({ name: 'scene_render_release', arguments: { jobId } });
  return { submitted: submitted.structuredContent, metrics: result.metrics };
}

test('the server refuses a loop it cannot render, with the reason', async () => {
  for (const [settings, message] of [
    [{ kind: 'image', loop: { seconds: 2 } }, /loop needs kind video/],
    [{ loop: { period: 2 } }, /Unknown loop field: period/],
    [{ loop: 2 }, /loop must be an object such as \{ seconds: 6 \}/],
    [{ loop: { seconds: 2 }, quality: 'final' }, /path tracer does not loop effects/],
  ]) {
    const result = await submit(settings);
    assert.equal(result.isError, true, JSON.stringify(settings));
    assert.match(result.content[0].text, message);
  }
});

test('a looped job reports a seam no larger than an ordinary step', needsFfmpeg, async () => {
  const { submitted, metrics } = await render({ fps: 8, duration: 2.2, loop: { seconds: 1.04 } });
  assert.deepEqual(submitted.settings.loop, { seconds: 1 }, 'the submit answer shows the snapped loop');
  assert.equal(submitted.settings.duration, 2);
  assert.equal(submitted.settings.frameCount, 16);
  assert.deepEqual({ seconds: metrics.loop.seconds, cycles: metrics.loop.cycles, frames: metrics.loop.frames }, { seconds: 1, cycles: 2, frames: 8 });
  assert.ok(metrics.loop.normalStep.max > 0.05, `the leaves move between frames: ${JSON.stringify(metrics.loop)}`);
  assert.ok(metrics.loop.normalStep.median <= metrics.loop.normalStep.max);
  assert.ok(metrics.loop.seamStep <= metrics.loop.normalStep.max + 0.01, `the seam is an ordinary step: ${JSON.stringify(metrics.loop)}`);
  assert.equal((metrics.diagnostics ?? []).some(entry => entry.kind === 'loop-seam'), false);
});

test('a job that leaves the wind out of the loop reports the jump at the seam', needsFfmpeg, async () => {
  const { metrics } = await render({ fps: 8, loop: { seconds: 1, effects: ['water'] } });
  assert.deepEqual(metrics.loop.effects, ['water']);
  assert.ok(metrics.loop.seamStep > metrics.loop.normalStep.max + 0.01, `the leaves jump back at the seam: ${JSON.stringify(metrics.loop)}`);
  const warning = metrics.diagnostics.find(entry => entry.kind === 'loop-seam');
  assert.match(warning.message, /Something in view does not loop/);
});

test('a job without loop measures nothing', needsFfmpeg, async () => {
  const { metrics } = await render({ fps: 8, duration: 0.5 });
  assert.equal(metrics.loop, undefined);
});
