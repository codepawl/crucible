// A video job can write webm (VP9) or gif next to the default mp4: the settings checks, the encoder arguments, the artifact names
// and a short real render through the MCP server with ffprobe on each file. The real renders skip only when this ffmpeg lacks the encoder.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { artifactNames, normalizeJobSettings } from '../scripts/agent-render-jobs.mjs';
import { frameEncoderArguments, videoCaptureFormat } from '../scripts/frame-encoder.mjs';
import { CLIP_FORMATS, MAXIMUM_GIF_FRAME_PIXELS, ffmpegHasClipEncoder, requireClipEncoder } from '../scripts/render-clip-formats.mjs';

const recipe = {
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'box', type: 'box' }],
  materials: [{ id: 'w', color: [0.8, 0.3, 0.2] }],
  nodes: [{ id: 'box', geometry: 'box', material: 'w' }],
  camera: { eye: [3, 2, 3], target: [0, 0, 0], fov: 40 },
  motion: { duration: 1, loop: true, tracks: [{ kind: 'node', id: 'box', property: 'translation', keyframes: [{ time: 0, value: [-1, 0, 0] }, { time: 1, value: [1, 0, 0] }] }] },
};
const VIDEO = { kind: 'video', width: 64, height: 64, fps: 12, duration: 1 };
const settingsFor = extra => normalizeJobSettings({ ...VIDEO, ...extra }, [], recipe);

test('a video job accepts webm and gif, keeps mp4 the default, and names the file after the format', () => {
  assert.equal(settingsFor({}).format, undefined);
  assert.equal(settingsFor({ format: 'mp4' }).format, undefined);
  assert.equal(settingsFor({ format: 'webm' }).format, 'webm');
  assert.equal(settingsFor({ format: 'gif' }).format, 'gif');
  assert.deepEqual(artifactNames('video'), ['render.mp4']);
  assert.deepEqual(artifactNames('video', [], 'webm'), ['render.webm']);
  assert.deepEqual(artifactNames('video', [], 'gif'), ['render.gif']);
  assert.equal(CLIP_FORMATS.webm.mimeType, 'video/webm');
  assert.equal(CLIP_FORMATS.gif.mimeType, 'image/gif');
});

test('a bad format value is refused with the formats to pass', () => {
  assert.throws(() => settingsFor({ format: 'avi' }), /format must be one of png, png16, exr, jpeg, webp, mp4, webm, gif\./);
  assert.throws(() => settingsFor({ format: 'jpeg' }), /A video is H\.264 mp4, webm or gif/);
});

test('a still or image job with a clip format is refused and names the formats to pass', () => {
  for (const kind of ['image', 'stills']) {
    for (const format of ['webm', 'gif', 'mp4']) {
      assert.throws(() => normalizeJobSettings({ kind, width: 64, height: 64, format }, [], recipe), new RegExp(`format ${format} is a clip format and needs kind video\\. For ${kind}, pass png`));
    }
  }
});

test('a clip format refuses audio and nvenc, and a gif refuses fps and sizes it cannot hold', () => {
  assert.throws(() => settingsFor({ format: 'webm', audio: { file: 'a.wav' } }), /audio is mp4 only/);
  assert.throws(() => settingsFor({ format: 'gif', encoder: 'nvenc' }), /encoder nvenc writes H\.264.*or use format mp4/);
  assert.throws(() => settingsFor({ format: 'gif', fps: 60 }), /pass fps 50 or less, or use format webm/);
  const heavy = { format: 'gif', width: 1920, height: 1080, fps: 24, duration: 10 };
  assert.throws(() => settingsFor(heavy), new RegExp(`must not exceed ${MAXIMUM_GIF_FRAME_PIXELS}.*or use format webm`));
  assert.equal(settingsFor({ ...heavy, format: 'webm' }).format, 'webm');
});

test('the mp4 encoder converts full-range jpeg frames to limited BT.709 and sharpens realtime-high jobs', () => {
  const common = { output: 'out.mp4', fps: 24, backend: 'cpu', audioArguments: [], audioCodec: 'aac', frameCount: 24 };
  const expected = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', '24', '-vcodec', 'mjpeg', '-i', 'pipe:0',
    '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-threads', '2', '-pix_fmt', 'yuv420p',
    '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', '+faststart', '-f', 'mp4', 'out.mp4'];
  assert.deepEqual(frameEncoderArguments({ ...common, format: 'jpeg' }), expected);
  assert.deepEqual(frameEncoderArguments({ ...common, format: 'jpeg', clipFormat: 'mp4' }), expected);
  const highPng = frameEncoderArguments({ ...common, format: 'png', highQuality: true });
  assert.equal(highPng[highPng.indexOf('-crf') + 1], '15');
  assert.deepEqual(highPng.slice(highPng.indexOf('-vf'), highPng.indexOf('-vf') + 2), ['-vf', 'scale=out_range=tv:out_color_matrix=bt709,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv']);
  const highGpu = frameEncoderArguments({ ...common, backend: 'gpu', format: 'png', highQuality: true });
  assert.equal(highGpu[highGpu.indexOf('-cq') + 1], '16');
  assert.equal(videoCaptureFormat({ quality: 'realtime-high' }), 'png');
  assert.equal(videoCaptureFormat({ quality: 'realtime' }), 'jpeg');
  assert.equal(videoCaptureFormat({ pageEncodes: true, quality: 'realtime-high' }), 'h264');
});

test('the webm arguments are constant quality VP9 and the gif arguments build one palette', () => {
  const common = { output: 'out', fps: 12, format: 'png', backend: 'cpu', audioArguments: [], frameCount: 12 };
  const webm = frameEncoderArguments({ ...common, clipFormat: 'webm' });
  assert.deepEqual(webm.slice(webm.indexOf('-vf')), ['-vf', 'scale=out_range=tv:out_color_matrix=bt709,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    '-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', '-threads', '2',
    '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-f', 'webm', 'out']);
  const gif = frameEncoderArguments({ ...common, clipFormat: 'gif' }).join(' ');
  assert.match(gif, /palettegen.*paletteuse/);
  assert.match(gif, /-f gif out$/);
  assert.doesNotMatch(gif, /yuv420p/);
});

test('a missing encoder fails the clip early, naming the encoder and format mp4', async () => {
  await assert.rejects(() => requireClipEncoder('/nonexistent/ffmpeg', 'webm'), /no libvpx-vp9 encoder.*format mp4/);
  await assert.rejects(() => requireClipEncoder('/nonexistent/ffmpeg', 'gif'), /no gif encoder.*format mp4/);
  await requireClipEncoder('/nonexistent/ffmpeg', 'mp4');
});

const hasWebm = await ffmpegHasClipEncoder('ffmpeg', 'webm');
const hasGif = await ffmpegHasClipEncoder('ffmpeg', 'gif');
let directory;
let client;
let sessionId;

before(async () => {
  if (!hasWebm && !hasGif) return;
  directory = await mkdtemp(join(tmpdir(), 'crucible-clip-formats-'));
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [resolve('bin/crucible-mcp.mjs'), '--backend', 'cpu', '--memory', '96', '--jobs', join(directory, 'jobs')], cwd: directory, stderr: 'pipe' });
  client = new Client({ name: 'crucible-clip-formats-test', version: '1' });
  await client.connect(transport, { timeout: 240000 });
  sessionId = (await client.callTool({ name: 'scene_create', arguments: { recipe } }, { timeout: 120000 })).structuredContent.sessionId;
});

after(async () => {
  await client?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function renderClip(format) {
  const submitted = await client.callTool({ name: 'scene_render_submit', arguments: { sessionId, expectedRevision: 0,
    settings: { ...VIDEO, format, motion: { start: 0 } } } }, { timeout: 120000 });
  assert.notEqual(submitted.isError, true, submitted.content?.[0]?.text);
  const { jobId } = submitted.structuredContent;
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const record = (await client.callTool({ name: 'scene_render_status', arguments: { jobId } })).structuredContent;
    if (record.state === 'failed') assert.fail(JSON.stringify(record));
    if (record.state === 'completed') break;
    await delay(100);
  }
  const result = (await client.callTool({ name: 'scene_render_result', arguments: { jobId } })).structuredContent;
  return result.artifacts[0];
}

function probe(path) {
  const run = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries',
    'stream=codec_name,width,height,nb_read_frames', '-of', 'json', path], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout).streams[0];
}

test('a real webm job writes a VP9 WebM file of the asked size and frame count', { skip: hasWebm ? false : 'this ffmpeg has no libvpx-vp9 encoder', timeout: 200000 }, async () => {
  const artifact = await renderClip('webm');
  assert.equal(artifact.filename ?? artifact.path.split('/').pop(), 'render.webm');
  assert.equal(artifact.mimeType, 'video/webm');
  assert.equal((await readFile(artifact.path)).subarray(0, 4).toString('hex'), '1a45dfa3');
  assert.deepEqual(probe(artifact.path), { codec_name: 'vp9', width: 64, height: 64, nb_read_frames: '12' });
});

test('a real gif job writes a GIF89a file of the asked size and frame count', { skip: hasGif ? false : 'this ffmpeg has no gif encoder', timeout: 200000 }, async () => {
  const artifact = await renderClip('gif');
  assert.equal(artifact.filename ?? artifact.path.split('/').pop(), 'render.gif');
  assert.equal(artifact.mimeType, 'image/gif');
  assert.equal((await readFile(artifact.path)).subarray(0, 6).toString('latin1'), 'GIF89a');
  assert.deepEqual(probe(artifact.path), { codec_name: 'gif', width: 64, height: 64, nb_read_frames: '12' });
});

test('the MCP server refuses a clip format on a still and a bad format on a video with the formats to pass', { timeout: 200000 }, async context => {
  if (!client) return context.skip('this ffmpeg has no webm or gif encoder, so no server was started');
  const refused = async settings => {
    const result = await client.callTool({ name: 'scene_render_submit', arguments: { sessionId, expectedRevision: 0, settings } }, { timeout: 120000 });
    assert.equal(result.isError, true);
    return result.content[0].text;
  };
  assert.match(await refused({ kind: 'image', width: 64, height: 64, format: 'gif' }), /format gif is a clip format and needs kind video\. For image, pass png/);
  assert.match(await refused({ ...VIDEO, format: 'avif' }), /format|avif/);
  assert.match(await refused({ ...VIDEO, format: 'gif', fps: 60 }), /pass fps 50 or less, or use format webm/);
});
