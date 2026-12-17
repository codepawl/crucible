// The `textureCompression` option of scene_export_glb (#4251): KTX2 re-encoding through toktx and the texture memory report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mat4 } from 'gl-matrix';
import sharp from 'sharp';
import { applyExportTextures, prepareKtx2Encoder } from '../scripts/agent-glb-textures.mjs';
import { transcodeKtx2Glb } from '../scripts/agent-ktx2.mjs';
import { readGlb, writeGlb } from '../scripts/recode-glb-textures.mjs';
import { estimateTextureBytes } from '../src/budget.js';
import { exportGlb } from '../src/export.js';
import { checkExportFormatOptions } from '../src/export-format-options.js';
import { estimateGlbTextureMemory } from '../src/glb-texture-memory.js';
import { readImageDimensions } from '../src/image-header.js';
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
  const noWasm = () => Promise.reject(new Error('The KTX2 WebAssembly encoder is not installed.'));
  const nothingInstalled = prepareKtx2Encoder({ environment: { PATH: '' }, homeFolder: join(homedir(), 'crucible-no-such-folder'), loadWasm: noWasm });
  await assert.rejects(nothingInstalled, /toktx was not found\. Install toktx/);
  await assert.rejects(nothingInstalled, /npm install @codepawlhq\/crucible-ktx2-encode/);
});

test('without toktx the WebAssembly encoder is picked, and CRUCIBLE_KTX2_ENCODER names one', async () => {
  const fakeWasm = { maximumSourcePixels: 16, encode: () => new Uint8Array(4) };
  const loadWasm = () => Promise.resolve(fakeWasm);
  const noToktx = { environment: { PATH: '' }, homeFolder: join(homedir(), 'crucible-no-such-folder'), loadWasm };
  assert.deepEqual(await prepareKtx2Encoder(noToktx), { name: 'wasm', wasmEncoder: fakeWasm });
  assert.deepEqual(await prepareKtx2Encoder({ environment: { CRUCIBLE_KTX2_ENCODER: 'wasm' }, loadWasm }), { name: 'wasm', wasmEncoder: fakeWasm });
  await assert.rejects(prepareKtx2Encoder({ ...noToktx, environment: { PATH: '', CRUCIBLE_KTX2_ENCODER: 'toktx' } }), /toktx was not found\. Install toktx/);
  await assert.rejects(prepareKtx2Encoder({ environment: { CRUCIBLE_KTX2_ENCODER: 'basis' } }), /CRUCIBLE_KTX2_ENCODER is basis; use toktx or wasm/);
});

test('the WebAssembly encoder writes KTX2 that the Basis transcoder reads back at the same size', async () => {
  const glb = await glbWithOnePng();
  const encoder = await prepareKtx2Encoder({ environment: { CRUCIBLE_KTX2_ENCODER: 'wasm' } });
  const supercompression = {};
  for (const textureCompression of ['ktx2', 'ktx2-sharp']) {
    const result = await applyExportTextures(glb, { textureCompression, encoder });
    const { json } = readGlb(result.bytes);
    assert.equal(json.images[0].mimeType, 'image/ktx2');
    assert.deepEqual(json.textures[0].extensions, { KHR_texture_basisu: { source: 0 } });
    assert.ok(json.extensionsRequired.includes('KHR_texture_basisu'));
    assert.deepEqual(result.textureMemory, { images: 1, estimatedGpuBytes: 87381, sourceEstimatedGpuBytes: 349524, encoder: 'wasm' });
    const transcoded = await transcodeKtx2Glb(result.bytes);
    const decoded = readGlb(transcoded.bytes);
    const pngView = decoded.json.bufferViews[decoded.json.images[0].bufferView];
    assert.equal(transcoded.images, 1);
    assert.deepEqual(readImageDimensions(decoded.binary.subarray(pngView.byteOffset, pngView.byteOffset + pngView.byteLength)), { width: IMAGE_SIZE, height: IMAGE_SIZE });
    const ktx2View = json.bufferViews[json.images[0].bufferView];
    supercompression[textureCompression] = readGlb(result.bytes).binary.readUInt32LE(ktx2View.byteOffset + 44);
  }
  assert.deepEqual(supercompression, { ktx2: 1, 'ktx2-sharp': 2 }, 'base colour is ETC1S (BasisLZ) by default and UASTC with Zstandard when sharp');
});

test('the WebAssembly encoder keeps an image it cannot take and says why', async () => {
  const glb = await glbWithOnePng();
  const tooSmall = { name: 'wasm', wasmEncoder: { maximumSourcePixels: 1024, encode: () => assert.fail('an oversized image must not reach the encoder') } };
  const result = await applyExportTextures(glb, { textureCompression: 'ktx2', encoder: tooSmall });
  assert.deepEqual(result.bytes, glb);
  assert.deepEqual(result.textureMemory.kept, [{ image: 0, reason: '256x256 is above the 1024 pixels the WebAssembly encoder takes; export with maxTextureSize 2048' }]);
  assert.equal(result.textureMemory.estimatedGpuBytes, result.textureMemory.sourceEstimatedGpuBytes);
});

test('the addon refuses input it cannot encode with an error that says what to pass', async () => {
  const { loadKtx2Encoder } = await import('../packages/ktx2-encode/index.mjs');
  const encoder = await loadKtx2Encoder();
  const png = new Uint8Array(await gradientPng());
  const size = { width: IMAGE_SIZE, height: IMAGE_SIZE };
  assert.throws(() => encoder.encode(png, { kind: 'albedo', format: 'png', ...size }), /kind is albedo; use colour, colourSharp, data, normal/);
  assert.throws(() => encoder.encode(png, { kind: 'colour', format: 'webp', ...size }), /format is webp; use png or jpeg/);
  assert.throws(() => encoder.encode(png, { kind: 'colour', format: 'png', width: 4096, height: 4096 }), /4096x4096, above the 12582912 pixels/);
  assert.throws(() => encoder.encode(new Uint8Array([1, 2, 3, 4]), { kind: 'colour', format: 'png', ...size }), /PNG image could not be read/);
  const ktx2 = encoder.encode(png, { kind: 'normal', format: 'png', ...size });
  assert.deepEqual([...ktx2.subarray(0, 8)], [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb]);
  assert.deepEqual([ktx2[20] | ktx2[21] << 8, ktx2[24] | ktx2[25] << 8, ktx2[40]], [IMAGE_SIZE, IMAGE_SIZE, 9], 'width, height and 9 mip levels');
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
    assert.deepEqual(result.textureMemory, { images: 1, estimatedGpuBytes: 87381, sourceEstimatedGpuBytes: 349524, encoder: 'toktx' });
  }
});
