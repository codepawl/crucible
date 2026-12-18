// Proves timeline overlays (titles, captions, callouts, #4355) on real pixels through the real MCP render-job path: a video, a
// 9:16 still, the refusals, and where the text and the callout pin land. The caption sits at the bottom, so a row flip would
// show here; the pin sits where the camera of that frame projects the moving node.
// Usage: node scripts/smoke-film-overlays.mjs [cli] [cpu|gpu]. CRUCIBLE_SMOKE_FRAMES_FOLDER=<folder> keeps the frames.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants, setPriority } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createScratchDirectory } from './scratch-directory.mjs';
import { normalizeFilmTimeline, sampleFilmTimeline } from '../src/film-timeline.js';

setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL);
const directory = await createScratchDirectory('crucible-mcp-overlays-');
const cli = resolve(process.argv[2] ?? 'bin/crucible-mcp.mjs');
const backend = process.argv[3] ?? 'cpu';
const framesFolder = process.env.CRUCIBLE_SMOKE_FRAMES_FOLDER;
const transport = new StdioClientTransport({ command: process.execPath,
  args: [cli, '--backend', backend, '--memory', '512', '--jobs', join(directory, 'jobs')], cwd: directory, stderr: 'pipe' });
let diagnostics = '';
transport.stderr.on('data', bytes => { diagnostics = (diagnostics + bytes).slice(-8192); });
const client = new Client({ name: 'crucible-overlays-proof', version: '1' });
const WIDTH = 640;
const HEIGHT = 360;
const PIN_COLOUR = [255, 45, 149];
const FILM_SECONDS = 3;

const OVERLAYS = [
  { id: 'title', type: 'title', text: 'Crucible', subtitle: 'Dựng cảnh 3D bằng chữ', placement: 'top', start: 0, duration: 1.8, fadeIn: 0.6, fadeOut: 0.4 },
  { id: 'caption', type: 'caption', text: 'The camera moves in on the lamp', start: 0.8 },
  { id: 'pin', type: 'callout', text: 'Moving lamp', target: 'lamp', lineColor: '#ff2d95', start: 0.5 },
];

function recipe(overlays) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }, { id: 'sphere', type: 'sphere', segments: 24, rings: 16 }],
    materials: [{ id: 'floor', color: [0.12, 0.13, 0.16], roughness: 0.9 }, { id: 'glow', color: [1, 0.9, 0.5], emission: 2 }, { id: 'crate', color: [0.2, 0.4, 0.9], roughness: 0.5 }],
    nodes: [
      { id: 'floor', geometry: 'box', material: 'floor', translation: [0, -0.1, 0], scale: [12, 0.2, 12] },
      { id: 'crate', geometry: 'box', material: 'crate', translation: [-1.8, 0.4, -1], scale: [0.8, 0.8, 0.8] },
      { id: 'lamp', geometry: 'sphere', material: 'glow', translation: [0, 0.6, 0] },
    ],
    camera: { eye: [0, 1.6, 7], target: [0, 0.5, 0], fov: 40 },
    motion: { duration: FILM_SECONDS, loop: false, tracks: [
      { kind: 'node', id: 'lamp', property: 'translation', keyframes: [{ time: 0, value: [-1.2, 0.6, 0] }, { time: FILM_SECONDS, value: [1.2, 0.6, 0] }] },
      { kind: 'camera', property: 'eye', keyframes: [{ time: 0, value: [0, 1.6, 7] }, { time: FILM_SECONDS, value: [0.8, 1.3, 5] }] },
    ] },
    timeline: { shots: [{ name: 'main', duration: FILM_SECONDS, ...(overlays ? { overlays } : {}) }] },
  };
}

async function call(name, argumentsValue = {}, timeout = 120000) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result;
}

async function refusal(name, argumentsValue) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 60000 });
  assert.equal(result.isError, true, `${name} should have been rejected.`);
  return result.content.find(item => item.type === 'text').text;
}

async function finished(jobId) {
  const deadline = Date.now() + 600000;
  while (Date.now() < deadline) {
    const record = (await call('scene_render_status', { jobId })).structuredContent;
    if (['completed', 'cancelled', 'failed'].includes(record.state)) return record;
    await delay(200);
  }
  throw new Error('Job did not finish in time.');
}

async function runJob(sessionId, settings) {
  const submitted = (await call('scene_render_submit', { sessionId, expectedRevision: 0, settings })).structuredContent;
  const record = await finished(submitted.jobId);
  assert.equal(record.state, 'completed', record.reason);
  const result = (await call('scene_render_result', { jobId: submitted.jobId, response_format: 'detailed' })).structuredContent;
  return { artifacts: result.artifacts, metrics: result.metrics ?? record.metrics };
}

async function rawFrame(path) {
  const { data, info } = await sharp(await readFile(path)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function changedPixels(first, second, region) {
  let count = 0;
  for (let y = region.top; y < region.bottom; y++) {
    for (let x = region.left; x < region.right; x++) {
      const offset = (y * first.width + x) * 3;
      if (Math.abs(first.data[offset] - second.data[offset]) + Math.abs(first.data[offset + 1] - second.data[offset + 1]) + Math.abs(first.data[offset + 2] - second.data[offset + 2]) > 24) count++;
    }
  }
  return count;
}

function brightestIn(frame, region) {
  let brightest = 0;
  for (let y = region.top; y < region.bottom; y++) {
    for (let x = region.left; x < region.right; x++) {
      const offset = (y * frame.width + x) * 3;
      brightest = Math.max(brightest, frame.data[offset], frame.data[offset + 1], frame.data[offset + 2]);
    }
  }
  return brightest;
}

function pinCentre(frame) {
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      const offset = (y * frame.width + x) * 3;
      if (PIN_COLOUR.every((channel, index) => Math.abs(frame.data[offset + index] - channel) < 40)) {
        sumX += x;
        sumY += y;
        count++;
      }
    }
  }
  return count > 0 ? { x: sumX / count, y: sumY / count, count } : null;
}

// The emissive lamp is the only near-white thing in the plain frame, so its centre is where a callout on it must point.
function brightCentre(frame) {
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      const offset = (y * frame.width + x) * 3;
      if (frame.data[offset] > 245 && frame.data[offset + 1] > 245 && frame.data[offset + 2] > 235) {
        sumX += x;
        sumY += y;
        count++;
      }
    }
  }
  assert.ok(count > 100, 'The lamp should be visible in the plain frame.');
  return { x: sumX / count, y: sumY / count };
}

async function saveFrame(name, bytes) {
  if (framesFolder) await writeFile(join(framesFolder, name), bytes);
}

function artifactNamed(job, pattern) {
  const artifact = job.artifacts.find(candidate => pattern.test(candidate.path));
  assert.ok(artifact, `No artifact matches ${pattern}.`);
  return artifact.path;
}

try {
  if (framesFolder) await mkdir(framesFolder, { recursive: true });
  await client.connect(transport);
  const withOverlays = (await call('scene_create', { recipe: recipe(OVERLAYS) }, 180000)).structuredContent.sessionId;
  const without = (await call('scene_create', { recipe: recipe(undefined) }, 180000)).structuredContent.sessionId;
  const still = (sessionId, seconds, size = {}) => runJob(sessionId, { kind: 'image', width: WIDTH, height: HEIGHT, ...size, timeline: { start: seconds } });

  // Refusals: the overlay text is drawn over the 8-bit display frame, so exact outputs are refused with the fix.
  for (const [settings, pattern] of [
    [{ kind: 'stills', passes: ['depth'] }, /render passes/],
    [{ kind: 'stills', transparent: true }, /transparent output/],
    [{ kind: 'stills', format: 'exr' }, /float output/],
  ]) {
    assert.match(await refusal('scene_render_submit', { sessionId: withOverlays, expectedRevision: 0, settings: { width: 160, height: 90, timeline: { start: 0 }, ...settings } }), pattern);
  }
  const unknownTarget = recipe([{ type: 'callout', text: 'Nothing', target: 'missing-node' }]);
  const unknownSession = (await call('scene_create', { recipe: unknownTarget })).structuredContent.sessionId;
  assert.match(await refusal('scene_render_submit', { sessionId: unknownSession, expectedRevision: 0, settings: { kind: 'image', width: 160, height: 90, timeline: { start: 1 } } }), /missing-node/);

  // Pixels: text where it was placed (a flipped upload would put the caption at the top), nothing elsewhere, and the pin on the moving lamp.
  const times = [0.3, 1.5, 2.8];
  const firstPlain = await rawFrame(artifactNamed(await still(without, times[0]), /\.png$/));
  for (const time of times) {
    const plain = await rawFrame(artifactNamed(await still(without, time), /\.png$/));
    const job = await still(withOverlays, time);
    const path = artifactNamed(job, /\.png$/);
    await saveFrame(`still-${time}.png`, await readFile(path));
    const framed = await rawFrame(path);
    const caption = changedPixels(plain, framed, { left: 0, right: WIDTH, top: Math.round(HEIGHT * 0.8), bottom: HEIGHT });
    const corner = changedPixels(plain, framed, { left: 0, right: 60, top: Math.round(HEIGHT * 0.45), bottom: Math.round(HEIGHT * 0.75) });
    if (time >= 0.8) assert.ok(caption > 300, `At ${time} s the caption should change the bottom of the frame, changed ${caption} pixels.`);
    assert.equal(corner, 0, `At ${time} s the frame beside the text should be untouched.`);
    if (time >= 0.5) {
      const pin = pinCentre(framed);
      assert.ok(pin && pin.count > 20, `At ${time} s the callout pin should be drawn.`);
      const lamp = brightCentre(plain);
      console.log(`pin at ${time} s: x ${pin.x.toFixed(1)} y ${pin.y.toFixed(1)}; lamp centre x ${lamp.x.toFixed(1)} y ${lamp.y.toFixed(1)}`);
      assert.ok(Math.hypot(pin.x - lamp.x, pin.y - lamp.y) < 25, `At ${time} s the pin should sit on the lamp.`);
    }
  }
  const plainAgain = await rawFrame(artifactNamed(await still(without, times[0]), /\.png$/));
  assert.ok(firstPlain.data.equals(plainAgain.data), 'A plain frame after overlay frames should be byte-identical to the plain frame before them.');
  const early = await rawFrame(artifactNamed(await still(withOverlays, 0), /\.png$/));
  const earlyPlain = await rawFrame(artifactNamed(await still(without, 0), /\.png$/));
  assert.equal(changedPixels(early, earlyPlain, { left: 0, right: WIDTH, top: 0, bottom: HEIGHT }), 0, 'At 0 s the title has not faded in yet.');

  // 9:16: the layout fits a tall frame and the text keeps its proportions.
  const tall = await still(withOverlays, 2, { width: 360, height: 640 });
  await saveFrame('still-tall.png', await readFile(artifactNamed(tall, /\.png$/)));
  const tallFindings = (tall.metrics.diagnostics ?? []).filter(finding => finding.id === 'text-out-of-frame');
  assert.equal(tallFindings.length, 0, JSON.stringify(tallFindings));

  // Layout findings reach the job metrics in the finding contract shape.
  const tiny = (await call('scene_create', { recipe: recipe([{ type: 'caption', text: 'Too small to read', style: { size: 0.03 } }]) })).structuredContent.sessionId;
  const small = await runJob(tiny, { kind: 'image', width: 320, height: 180, timeline: { start: 1 } });
  const finding = (small.metrics.diagnostics ?? []).find(candidate => candidate.id === 'text-too-small');
  assert.ok(finding, JSON.stringify(small.metrics.diagnostics));
  assert.deepEqual(Object.keys(finding).filter(key => ['id', 'severity', 'message', 'where', 'fix'].includes(key)).sort(), ['fix', 'id', 'message', 'severity', 'where']);

  // A dip fades the overlays with the picture: no text pixel is brighter than the dip lets the frame be.
  const dipRecipe = recipe(undefined);
  dipRecipe.timeline = { shots: [
    { name: 'titled', duration: 2, overlays: [{ type: 'caption', text: 'Fades with the dip', style: { color: '#ffffff' } }] },
    { name: 'after', duration: 1, dip: 1 },
  ] };
  const dipSession = (await call('scene_create', { recipe: dipRecipe })).structuredContent.sessionId;
  const dipTimeline = normalizeFilmTimeline(dipRecipe.timeline, dipRecipe);
  for (const time of [1, 1.8, 1.95]) {
    const brightness = sampleFilmTimeline(dipTimeline, dipRecipe, time).brightness;
    const frame = await rawFrame(artifactNamed(await still(dipSession, time), /\.png$/));
    if (framesFolder) await sharp(frame.data, { raw: { width: frame.width, height: frame.height, channels: 3 } }).png().toFile(join(framesFolder, `dip-${time}.png`));
    const brightest = brightestIn(frame, { left: 0, right: WIDTH, top: Math.round(HEIGHT * 0.8), bottom: HEIGHT });
    console.log(`dip at ${time} s: brightness ${brightness.toFixed(3)}, brightest caption pixel ${brightest}`);
    if (brightness === 1) assert.ok(brightest > 240, `At ${time} s the caption should be at full brightness, brightest ${brightest}.`);
    else assert.ok(brightest <= 255 * brightness + 12, `At ${time} s the caption should dip to ${brightness.toFixed(3)}, brightest ${brightest}.`);
  }

  // The video goes through the same frame path; its frames are decoded for a look.
  const video = await runJob(withOverlays, { kind: 'video', width: WIDTH, height: HEIGHT, fps: 30, timeline: { start: 0 } });
  const videoPath = artifactNamed(video, /\.mp4$/);
  if (framesFolder) {
    for (const time of [0.3, 0.9, 1.5, 2.1, 2.8]) {
      const extracted = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(time), '-i', videoPath, '-frames:v', '1', join(framesFolder, `video-${time}.png`)]);
      assert.equal(extracted.status, 0, String(extracted.stderr));
    }
  }
  console.log(`overlays smoke passed on ${backend}: ${JSON.stringify(video.metrics.diagnostics ?? [])}`);
} catch (error) {
  console.error(diagnostics);
  throw error;
} finally {
  await client.close();
}
