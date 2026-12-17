// The `textureCompression` option of scene_export_glb (#4251): KTX2 re-encoding through toktx and the texture memory report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mat4 } from 'gl-matrix';
import sharp from 'sharp';
import { applyExportTextures, prepareKtx2Encoder } from '../scripts/agent-glb-textures.mjs';
import { readGlb, writeGlb } from '../scripts/recode-glb-textures.mjs';
import { estimateTextureBytes } from '../src/budget.js';
import { exportGlb } from '../src/export.js';
import { checkExportFormatOptions } from '../src/export-format-options.js';
import { estimateGlbTextureMemory } from '../src/glb-texture-memory.js';
import { box } from '../src/geometry.js';

const IMAGE_SIZE = 256;

async function gradientPng() {
  const raw = Buffer.alloc(IMAGE_SIZE * IMAGE_SIZE * 3);
  for (let index = 0; index < raw.length; index++) raw[index] = (Math.floor(index / 3) % IMAGE_SIZE) + index % 3 * 40 & 255;
  return sharp(raw, { raw: { width: IMAGE_SIZE, height: IMAGE_SIZE, channels: 3 } }).png().toBuffer();
}

// A box whose base color is one PNG, stored as the file's own bytes in the GLB.
async function glbWithOnePng() {
  const geometry = box();
  geometry.uvs = new Float32Array(geometry.positions.length / 3 * 2).map((_, index) => index % 7 / 7);
  const placeholder = { width: 2, height: 2, data: new Uint8ClampedArray(16) };
  const material = { color: [1, 1, 1], metallic: 0, roughness: 1, map: { image: placeholder, colorSpace: 'srgb' } };
  const { json, binary } = readGlb(Buffer.from(exportGlb([{ name: 'Crate', geometry, matrix: mat4.create(), material }])));
  const padded = bytes => Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);
  const pngBytes = await gradientPng();
  const base = padded(binary);
  json.bufferViews.push({ buffer: 0, byteOffset: base.length, byteLength: pngBytes.length });
  json.images = [{ bufferView: json.bufferViews.length - 1, mimeType: 'image/png' }];
  json.textures = json.textures.map(texture => ({ ...texture, source: 0 }));
  const combined = Buffer.concat([base, padded(pngBytes)]);
  json.buffers[0].byteLength = combined.length;
  return writeGlb(json, combined);
}

function installedToktx() {
  const executable = process.platform === 'win32' ? 'toktx.exe' : 'toktx';
  const installed = join(homedir(), '.local', 'bin', 'ktx-software', executable);
  return process.env.CRUCIBLE_TOKTX ?? (existsSync(installed) ? installed : undefined);
}

const toktxPath = installedToktx();

test('the default leaves the exported bytes unchanged and reports the source texture memory', async () => {
  const glb = await glbWithOnePng();
  const result = await applyExportTextures(glb, {});
  assert.equal(result.bytes, glb);
  assert.deepEqual(result.textureMemory, { images: 1, estimatedGpuBytes: estimateTextureBytes(IMAGE_SIZE, IMAGE_SIZE) });
  assert.equal(result.textureMemory.estimatedGpuBytes, 349524);
  assert.deepEqual(checkExportFormatOptions({ textureCompression: 'none' }), { format: 'glb', textureCompression: 'none' });
  assert.deepEqual(checkExportFormatOptions({}), { format: 'glb' });
});

test('a GLB without images reports zero texture memory and is never re-encoded', async () => {
  const glb = Buffer.from(exportGlb([{ name: 'Plain', geometry: box(), matrix: mat4.create(), material: { color: [1, 0, 0], metallic: 0, roughness: 1 } }]));
  const result = await applyExportTextures(glb, { textureCompression: 'ktx2' });
  assert.equal(result.bytes, glb);
  assert.deepEqual(result.textureMemory, { images: 0, estimatedGpuBytes: 0 });
});

test('textureCompression with a mesh format fails and says it only applies to GLB', () => {
  for (const format of ['obj', 'stl', 'ply', '3mf']) {
    assert.throws(() => checkExportFormatOptions({ format, textureCompression: 'ktx2' }), /textureCompression applies to format glb only/);
  }
  assert.throws(() => checkExportFormatOptions({ textureCompression: 'png' }), /use none, ktx2, ktx2-sharp/);
});

test('a toktx path that does not exist fails with the install advice', async () => {
  const missing = join(homedir(), 'crucible-no-such-folder', 'toktx');
  await assert.rejects(prepareKtx2Encoder({ environment: { CRUCIBLE_TOKTX: missing } }), /does not exist\. Install toktx from KTX-Software/);
  await assert.rejects(prepareKtx2Encoder({ environment: { PATH: '' }, homeFolder: join(homedir(), 'crucible-no-such-folder') }), /toktx was not found\. Install toktx/);
});

test('a KTX2 image counts as BC7, a quarter of the RGBA8 estimate', () => {
  const fakeKtx2 = Buffer.alloc(80);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb]).copy(fakeKtx2);
  fakeKtx2.writeUInt32LE(64, 20);
  fakeKtx2.writeUInt32LE(64, 24);
  const json = { asset: { version: '2.0' }, buffers: [{ byteLength: 80 }], bufferViews: [{ buffer: 0, byteLength: 80 }], images: [{ bufferView: 0, mimeType: 'image/ktx2' }] };
  const memory = estimateGlbTextureMemory(writeGlb(json, fakeKtx2));
  assert.deepEqual(memory, { images: 1, estimatedGpuBytes: 5461 });
  assert.equal(estimateTextureBytes(64, 64), 21844);
});

test('textureCompression ktx2 and ktx2-sharp encode the image and report source against encoded memory', { skip: toktxPath ? false : 'toktx is not installed: set CRUCIBLE_TOKTX or put it in ~/.local/bin/ktx-software' }, async () => {
  const glb = await glbWithOnePng();
  const encoder = await prepareKtx2Encoder({ environment: { CRUCIBLE_TOKTX: toktxPath } });
  for (const textureCompression of ['ktx2', 'ktx2-sharp']) {
    const result = await applyExportTextures(glb, { textureCompression, encoder });
    const { json } = readGlb(result.bytes);
    assert.equal(json.images[0].mimeType, 'image/ktx2');
    assert.ok(json.extensionsUsed.includes('KHR_texture_basisu'));
    assert.deepEqual(result.textureMemory, { images: 1, estimatedGpuBytes: 87381, sourceEstimatedGpuBytes: 349524 });
  }
});
