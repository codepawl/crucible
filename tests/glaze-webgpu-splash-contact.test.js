import assert from 'node:assert/strict';
import test from 'node:test';
import { createSplashFloat } from '../src/glaze-webgpu.js';
import { createContactReader } from '../src/glaze-webgpu-splash-contact.js';

test('a central impact moves vertically and an offset impact lowers the struck edge', () => {
  const pad = createSplashFloat(.04);
  assert.deepEqual(pad.advance(.25), { height: 0, pitch: 0, roll: 0 });
  pad.strike(0, 0, .01);
  const center = pad.advance(1 / 24);
  assert.ok(center.height < 0);
  assert.equal(center.pitch, 0);
  assert.equal(center.roll, 0);
  pad.reset();
  pad.strike(.035, -.01, .01);
  const edge = pad.advance(1 / 24);
  assert.ok(edge.roll < 0 && edge.pitch < 0);
  assert.equal(edge.height, center.height);
  assert.ok(pad.advance(.08).height > 0);
  assert.ok(Math.abs(pad.advance(2).height) < 1e-10);
  pad.reset();
  assert.deepEqual(pad.advance(0), { height: 0, pitch: 0, roll: 0 });
});

test('replay and substeps preserve a damped response', () => {
  const pad = createSplashFloat(.03, 6, .4);
  pad.strike(-.02, .015, .004);
  const full = pad.advance(.04);
  pad.reset();
  pad.strike(-.02, .015, .004);
  pad.advance(.02);
  const half = pad.advance(.02);
  for (const key of Object.keys(full)) assert.ok(Math.abs(full[key] - half[key]) < 1e-14);
  assert.throws(() => createSplashFloat(0), RangeError);
  assert.throws(() => pad.advance(-1), RangeError);
  assert.throws(() => pad.strike(NaN, 0, 1), RangeError);
});

test('read the padded contact buffer in marker order and report overflow', async context => {
  const saved = [globalThis.GPUBufferUsage, globalThis.GPUMapMode];
  context.after(() => {
    for (const [index, name] of ['GPUBufferUsage', 'GPUMapMode'].entries()) {
      if (saved[index] === undefined) delete globalThis[name];
      else globalThis[name] = saved[index];
    }
  });
  globalThis.GPUBufferUsage = { COPY_DST: 1, MAP_READ: 2 };
  globalThis.GPUMapMode = { READ: 1 };
  const bytes = new ArrayBuffer(16 + 96);
  const count = new Uint32Array(bytes);
  count[0] = 2;
  const records = new Float32Array(bytes, 16);
  records.set([1, 2, 3, 4, 0, 1, 0, .001, 0, -1, 0, 12]);
  records[23] = 3;
  let unmapped = 0;
  const reader = createContactReader({
    queue: { submit() {} },
    createBuffer: () => ({ mapAsync() {}, getMappedRange: () => bytes, unmap() { unmapped++; }, destroy() {} }),
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, clearBuffer() {}, finish() {} }),
  }, { size: bytes.byteLength });
  const hits = await reader.read();
  assert.deepEqual(hits.map(hit => hit.marker), [3, 12]);
  assert.equal(hits[1].surface, 4);
  assert.equal(hits[1].velocity[1], -1);
  count[0] = 3;
  await assert.rejects(reader.read(), RangeError);
  assert.equal(unmapped, 2);
  reader.dispose();
});
