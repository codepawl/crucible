import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseGltf } from '../src/gltf.js';
import { downloadPackedModel } from '../src/showcase-download.js';
import { prepare as pagoda } from '../src/showcase-pagoda.js';
import { prepare as garden } from '../src/showcase-garden.js';
import { prepare as tea } from '../src/showcase-tea.js';
import { prepare as hillside } from '../src/showcase-hillside.js';
import { prepare as koi } from '../src/showcase-koi.js';
import { requireFeatureCode, layerTextureSupport } from '../src/shader-registry.js';

const scenes = { pagoda, garden, tea, hillside, koi };

async function download(path) {
  const bytes = await readFile('public' + path);
  assert.ok(bytes.length < 25 * 1024 * 1024, path);
  return new Blob([bytes]);
}

for (const [id, prepare] of Object.entries(scenes)) {
  test(`the ${id} gallery link loads a complete animated model and releases its effects`, async () => {
    const path = '/showcase/' + id + '/';
    const scene = JSON.parse(await readFile('public' + path + 'scene.json', 'utf8'));
    assert.equal(scene.id, id);
    const home = await readFile('site/index.html', 'utf8');
    assert.ok(home.includes('href="/showcase?scene=' + id + '"'));
    assert.ok(home.includes('src="/previews/showcase-' + id + '.webp"'));
    const chunks = [scene.glb, ...scene.gzipParts];
    assert.ok(chunks.every(url => url.startsWith(path)));
    const model = await downloadPackedModel(chunks, download);
    const asset = await parseGltf(await model.arrayBuffer(), { textures: false });
    const reflection = requireFeatureCode('waterReflection');
    const bind = layerTextureSupport.bind;
    let setup;
    try {
      assert.deepEqual(asset.warnings, []);
      const light = scene.irradiance && await downloadPackedModel([scene.irradiance.url], download);
      setup = prepare(asset.parts, scene, light && new Uint8Array(await light.arrayBuffer()));
      assert.ok(setup.parts.length);
      assert.equal(asset.animations[0].duration, 8);
      const moving = setup.moving ?? setup.parts;
      const before = moving.map(part => part.matrix.slice());
      asset.applyAnimation(1);
      setup.advance?.(1);
      assert.ok(moving.some((part, index) => part.matrix.some((value, axis) => value !== before[index][axis])));
      if (id === 'koi') {
        assert.ok(moving.some(part => part.morph && part.label.startsWith('cascade')));
        assert.notEqual(requireFeatureCode('waterReflection'), reflection);
      }
      if (id === 'tea') assert.ok(setup.map);
    } finally {
      setup?.dispose?.();
      asset.dispose();
    }
    assert.equal(requireFeatureCode('waterReflection'), reflection);
    assert.equal(layerTextureSupport.bind, bind);
  });
}
