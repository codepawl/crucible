import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sceneAssets } from '../scripts/vite-scene-assets.mjs';
import { createDownloadMeter, downloadBlob } from '../src/showcase-download.js';

const path = '/showcase/forest/scene.glb';
const url = 'https://example.org' + path;

function versionOf(bytes) {
  return { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

test('the site fingerprints the output model, chunks and lighting independently', async context => {
  const dir = await mkdtemp(join(tmpdir(), 'scene-assets-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, 'showcase', 'forest');
  await mkdir(folder, { recursive: true });
  await mkdir(join(dir, 'showcase', 'other'));
  const manifest = join(folder, 'scene.json');
  await writeFile(manifest, JSON.stringify({ glb: path }));
  for (const name of ['scene.glb', 'sky.hdr', 'part.bin', 'cover.webp']) {
    await writeFile(join(folder, name), name);
  }
  const plugin = sceneAssets();
  assert.equal(plugin.apply, 'build');
  await plugin.writeBundle({ dir });
  const first = JSON.parse(await readFile(manifest, 'utf8'));
  assert.equal(first.glb, path);
  assert.deepEqual(first.assetVersions, {
    [path]: versionOf('scene.glb'),
    '/showcase/forest/sky.hdr': versionOf('sky.hdr'),
    '/showcase/forest/part.bin': versionOf('part.bin'),
  });
  await writeFile(join(folder, 'scene.glb'), 'new model');
  await plugin.writeBundle({ dir });
  const second = JSON.parse(await readFile(manifest, 'utf8'));
  assert.deepEqual(second.assetVersions, { ...first.assetVersions, [path]: versionOf('new model') });
});

function setup(context, bytes) {
  const stored = new Map();
  const cache = {
    match: async key => stored.get(key)?.clone(),
    put: async (key, value) => stored.set(key, value),
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => cache } });
  context.after(() => {
    if (original) Object.defineProperty(globalThis, 'caches', original);
    else delete globalThis.caches;
  });
  const network = context.mock.method(globalThis, 'fetch', async () => new Response(bytes));
  async function load(version, signal) {
    const meter = createDownloadMeter();
    meter.register(url);
    const blob = await downloadBlob(url, { version, signal, meter, name: url, type: 'model/gltf-binary' });
    assert.deepEqual(meter.summary(), { received: blob.size, total: blob.size });
    assert.equal(blob.type, 'model/gltf-binary');
    return blob.text();
  }
  return { cache, stored, network, load };
}

test('reopening a scene reuses its bytes until the hash changes even at the same size', async context => {
  const { stored, network, load } = setup(context, 'tree');
  assert.equal(await load(versionOf('tree')), 'tree');
  assert.equal(await load(versionOf('tree')), 'tree');
  assert.equal(network.mock.callCount(), 1);
  network.mock.mockImplementation(async () => new Response('rock'));
  assert.equal(await load(versionOf('rock')), 'rock');
  assert.equal(await load(versionOf('rock')), 'rock');
  assert.equal(network.mock.callCount(), 2);
  assert.equal(stored.size, 1);
  await assert.rejects(load(versionOf('rock'), AbortSignal.abort()), { name: 'AbortError' });
});

test('unstamped, mismatched and no-store downloads stay out of persistent storage', async context => {
  const { stored, network, load } = setup(context, 'tree');
  await load();
  await load(versionOf('pine'));
  await load(versionOf('truncated'));
  network.mock.mockImplementation(async () => new Response('tree', { headers: { 'Cache-Control': 'private, no-store' } }));
  await load(versionOf('tree'));
  assert.equal(stored.size, 0);
  assert.equal(network.mock.callCount(), 4);
});

test('storage failures fall back to downloading and do not hide network errors', async context => {
  const { cache, network, load } = setup(context, 'tree');
  cache.match = async () => { throw new Error('read failed'); };
  cache.put = async () => { throw new Error('quota exceeded'); };
  assert.equal(await load(versionOf('tree')), 'tree');
  globalThis.caches.open = async () => { throw new Error('denied'); };
  assert.equal(await load(versionOf('tree')), 'tree');
  network.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await assert.rejects(load(versionOf('tree')), /not available \(404\)/);
});
