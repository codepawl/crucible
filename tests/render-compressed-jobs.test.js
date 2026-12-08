import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAgentRenderJobs, artifactNames } from '../scripts/agent-render-jobs.mjs';
import { assertCapturedImageSize, readJpegSize, readWebpSize } from '../scripts/render-capture-size.mjs';

const limits = { maxOutputBytes: 1024 ** 2, maxFrameBytes: 128, maxStoreBytes: 8 * 1024 ** 2, cleanupMs: 100 };
const submission = settings => ({ sourceRevision: 1, snapshot: { recipe: { format: 'fixture' } }, settings });

async function withController(context, run) {
  const root = await mkdtemp(join(tmpdir(), 'crucible-render-compressed-'));
  const controller = await createAgentRenderJobs({ root, limits, run });
  context.after(async () => {
    await controller.close();
    await rm(root, { recursive: true, force: true });
  });
  return controller;
}

async function finished(controller, settings) {
  const { jobId } = await controller.submit(submission(settings));
  while (['queued', 'running', 'finalizing'].includes(controller.status(jobId).state)) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  return { status: controller.status(jobId), result: controller.status(jobId).state === 'completed' ? controller.result(jobId) : undefined };
}

async function writeNamedArtifacts({ directory, settings, progress }) {
  const mimeType = settings.format === 'jpeg' ? 'image/jpeg' : 'image/webp';
  const artifacts = [];
  for (const filename of artifactNames(settings.kind, settings.passes, settings.format, settings.multilayer, settings.frameCount)) {
    await writeFile(join(directory, `${filename}.partial`), Buffer.alloc(100, 1));
    artifacts.push({ temporary: `${filename}.partial`, filename, mimeType });
  }
  await progress({ frames: settings.frameCount, maximumPendingFrames: 1 });
  return { artifacts, metrics: {} };
}

test('jpeg and webp jobs name .jpg and .webp files with their MIME types', async context => {
  const controller = await withController(context, writeNamedArtifacts);
  const jpeg = await finished(controller, { kind: 'image', width: 64, height: 64, format: 'jpeg', imageQuality: 70 });
  assert.equal(jpeg.status.state, 'completed');
  assert.deepEqual(jpeg.result.artifacts.map(artifact => artifact.filename), ['render.jpg']);
  assert.equal(jpeg.status.settings.imageQuality, 70);
  const webp = await finished(controller, { kind: 'stills', width: 64, height: 64, format: 'webp' });
  assert.equal(webp.result.artifacts.length, 8);
  assert.ok(webp.result.artifacts.every(artifact => /^frame-\d\.webp$/.test(artifact.filename) && artifact.mimeType === 'image/webp'));
  assert.equal('imageQuality' in webp.status.settings, false);
});

test('jpeg and webp refuse alpha, passes, mattes, video and the path tracer, and imageQuality stays 1 to 100', async context => {
  const controller = await withController(context, writeNamedArtifacts);
  const refuse = (settings, pattern) => assert.rejects(controller.submit(submission({ kind: 'image', width: 64, height: 64, ...settings })), pattern);
  await refuse({ format: 'jpeg', transparent: true }, /has no alpha/);
  await refuse({ format: 'webp', passes: ['depth'] }, /lossy/);
  await refuse({ format: 'jpeg', imageQuality: 0 }, /imageQuality must be an integer from 1 to 100/);
  await refuse({ format: 'jpeg', imageQuality: 100.5 }, /imageQuality must be an integer/);
  await refuse({ format: 'png', imageQuality: 50 }, /imageQuality needs format jpeg or webp/);
  await refuse({ imageQuality: 50 }, /imageQuality needs format jpeg or webp/);
  await refuse({ kind: 'video', format: 'webp' }, /format needs kind image or stills/);
  await refuse({ format: 'jpeg', renderer: { type: 'pathTracer' } }, /format cannot combine/);
  await refuse({ format: 'webp', mattes: [{ object: 'a' }] }, /mattes are 8-bit PNG/);
});

test('readJpegSize and readWebpSize read each header flavour and reject other bytes', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x04, 0xb0, 0x07, 0x80, 0x01, 0x01, 0x11, 0x00]);
  assert.deepEqual(readJpegSize(jpeg), { width: 1920, height: 1200 });
  assert.throws(() => readJpegSize(Buffer.from('not a jpeg')), /not a JPEG/);
  const riff = type => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.from(type), Buffer.alloc(40)]);
  const extended = riff('VP8X');
  extended.writeUIntLE(1919, 24, 3);
  extended.writeUIntLE(1199, 27, 3);
  assert.deepEqual(readWebpSize(extended), { width: 1920, height: 1200 });
  const lossless = riff('VP8L');
  lossless.writeUInt32LE((1919 | (1199 << 14)) >>> 0, 21);
  assert.deepEqual(readWebpSize(lossless), { width: 1920, height: 1200 });
  const lossy = riff('VP8 ');
  lossy.writeUInt16LE(1920, 26);
  lossy.writeUInt16LE(1200, 28);
  assert.deepEqual(readWebpSize(lossy), { width: 1920, height: 1200 });
  assert.throws(() => readWebpSize(Buffer.from('not a webp, just some text of enough length')), /not a WebP/);
});

test('assertCapturedImageSize names both sizes for a jpeg that came back at another size', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x04, 0x59, 0x07, 0x80, 0x01, 0x01, 0x11, 0x00]);
  assert.throws(() => assertCapturedImageSize({ bytes: jpeg, width: 1920, height: 1200, format: 'jpeg' }), /1920x1113 frame for a 1920x1200 render/);
});
