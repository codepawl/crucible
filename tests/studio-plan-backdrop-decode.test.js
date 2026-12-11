import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlanBackdrop, readPlanImageSize } from '../src/studio-plan-backdrop.js';

const planFile = (name, size = 10) => ({ name, size });
const settled = () => new Promise(done => setImmediate(done));

function pngHeader(width, height) {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

test('the header of a PNG, JPEG or WebP gives its size from the first bytes', () => {
  assert.deepEqual(readPlanImageSize(pngHeader(20000, 300)), { width: 20000, height: 300 });
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x03, 0xe8, 0x07, 0xd0, 3, 0, 0, 0]);
  assert.deepEqual(readPlanImageSize(jpeg), { width: 2000, height: 1000 });
  const webp = new Uint8Array(30);
  webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
  webp.set([0x0f, 0x27, 0], 24);
  webp.set([0xff, 0x01, 0], 27);
  assert.deepEqual(readPlanImageSize(webp), { width: 10000, height: 512 });
  assert.equal(readPlanImageSize(new Uint8Array(40)), null);
});

test('a header that claims 20000 px is refused before any decode', async () => {
  let decodes = 0;
  const backdrop = createPlanBackdrop({ decodeImage: async () => { decodes += 1; return { image: {}, width: 10, height: 10 }; } });
  const file = { name: 'huge.png', size: 500, slice: () => ({ arrayBuffer: async () => pngHeader(20000, 300).buffer }) };
  await assert.rejects(() => backdrop.setFile(file), /20000 by 300 px.*no larger than 8192/);
  assert.equal(decodes, 0);
});

test('a decode that finishes after a clear, a replacement or a dispose is closed and not stored', async () => {
  const closed = [];
  const releases = new Map();
  const decodeImage = file => new Promise(resolve => releases.set(file.name, () => resolve({ image: { close: () => closed.push(file.name) }, width: 10, height: 10 })));
  const backdrop = createPlanBackdrop({ decodeImage });
  const clearedPick = backdrop.setFile(planFile('cleared.png'));
  backdrop.clear();
  (await settled(), releases.get('cleared.png'))();
  await clearedPick;
  assert.equal(backdrop.hasImage, false);
  const firstPick = backdrop.setFile(planFile('first.png'));
  const secondPick = backdrop.setFile(planFile('second.png'));
  (await settled(), releases.get('second.png'))();
  await secondPick;
  (await settled(), releases.get('first.png'))();
  await firstPick;
  assert.equal(backdrop.name, 'second.png');
  assert.deepEqual(closed, ['cleared.png', 'first.png']);
  const disposedPick = backdrop.setFile(planFile('late.png'));
  backdrop.dispose();
  (await settled(), releases.get('late.png'))();
  await disposedPick;
  assert.deepEqual(closed, ['cleared.png', 'first.png', 'second.png', 'late.png'], 'dispose closes the stored picture, then the late one is closed on arrival');
  assert.equal(backdrop.hasImage, false);
});
