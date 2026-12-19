// A hidden-set swap in a baked scene carries bake textures (#4405). Without the textured replace addon the preview
// page's replaceParts throws, so it rebuilt the renderer and replaced the canvas, which wiped the outgoing crossfade frame.
// These checks need no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { texturedReplaceSupport } from '../src/shader-registry.js';

const page = readFileSync(new URL('../scripts/agent-preview-browser.js', import.meta.url), 'utf8');

test('the preview page loads the textured replace addon so textured staged parts swap in place', () => {
  assert.match(page, /^import '\.\.\/src\/replace-textured-parts\.js';$/m);
});

test('the addon registers the hook the renderer checks before it accepts textured parts', async () => {
  assert.equal(texturedReplaceSupport.begin, undefined);
  await import('../src/replace-textured-parts.js');
  assert.equal(typeof texturedReplaceSupport.begin, 'function');
});

test('the preview still falls back to a renderer rebuild when replaceParts refuses', () => {
  assert.match(page, /replacedBesideTextures/);
  assert.match(page, /rebuildRenderer\(record\)/);
});

// The ledger checks below drive the addon's settle step with a stand-in renderer, so no GPU is needed.
function descriptor() {
  return { image: { width: 4, height: 4 } };
}

function batchBinding(maps, material = {}) {
  const mapState = new Array(19).fill(null);
  Object.entries(maps).forEach(([slot, map]) => { mapState[slot] = map; });
  return { mapState, parts: [{ material }] };
}

function standInRenderer() {
  const deleted = [];
  return {
    deleted,
    textures: new Map([[null, 'white']]),
    textureBytes: 0,
    context: { deleteTexture: texture => deleted.push(texture) },
  };
}

function swap(renderer, previousBatches, nextBatches, uploads) {
  const settle = texturedReplaceSupport.begin(renderer);
  for (const map of uploads) renderer.textures.set(map, `texture-${renderer.textures.size}`);
  settle(previousBatches, nextBatches);
}

test('a swap from set A to set B and back keeps the texture ledger where it started', async () => {
  const { batchTextureDescriptors } = await import('../src/replace-textured-parts.js');
  const bakeA = descriptor();
  const bakeB = descriptor();
  const shared = descriptor();
  const renderer = standInRenderer();
  const setA = [batchBinding({ 4: bakeA, 0: shared })];
  const setB = [batchBinding({ 4: bakeB, 0: shared })];
  renderer.textures.set(bakeA, 'a');
  renderer.textures.set(shared, 'shared');
  renderer.textureBytes = 1000;
  swap(renderer, setA, setB, [bakeB]);
  assert.equal(renderer.textures.has(bakeA), false, 'the bake only set A binds is freed');
  assert.equal(renderer.textures.has(shared), true, 'a texture both sets bind stays');
  swap(renderer, setB, setA, [bakeA]);
  assert.equal(renderer.textures.has(bakeB), false);
  assert.equal(renderer.textureBytes, 1000, 'bytes freed and bytes uploaded cancel out');
  assert.equal(renderer.deleted.length, 2);
  assert.equal(batchTextureDescriptors(setA[0]).length, 2);
});

test('detail normal and height maps count as bound, so a map another batch binds is never freed under it', async () => {
  const { batchTextureDescriptors } = await import('../src/replace-textured-parts.js');
  const detail = descriptor();
  const height = descriptor();
  const withDetail = batchBinding({}, { detailNormalMap: detail, heightMap: height });
  assert.deepEqual(batchTextureDescriptors(withDetail), [detail, height]);
  const renderer = standInRenderer();
  renderer.textures.set(detail, 'detail');
  renderer.textures.set(height, 'height');
  swap(renderer, [withDetail], [batchBinding({ 0: detail })], []);
  assert.equal(renderer.textures.has(detail), true, 'a descriptor the next batch binds as a base map stays');
  assert.equal(renderer.textures.has(height), false, 'a height map nothing binds any more is freed');
});

test('a texture the renderer holds under a symbol key is never freed by a swap', () => {
  const renderer = standInRenderer();
  const probe = Symbol('reflection-probe');
  renderer.textures.set(probe, 'probe');
  const bake = descriptor();
  renderer.textures.set(bake, 'bake');
  swap(renderer, [batchBinding({ 4: bake })], [batchBinding({})], []);
  assert.equal(renderer.textures.has(probe), true);
  assert.equal(renderer.textures.has(bake), false);
});
