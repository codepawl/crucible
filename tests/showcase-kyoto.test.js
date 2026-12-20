import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseGltf } from '../src/gltf.js';
import { inWholeWorldOrder, readPartRanks } from '../src/showcase-download.js';
import { dressKyoto } from '../src/showcase-kyoto.js';

test('the Kyoto showcase restores draw order and retains its animated walker', async () => {
  const scene = JSON.parse(await readFile('public/showcase/kyoto/scene.json', 'utf8'));
  const files = [];
  const assets = [];
  try {
    for (const path of [scene.glb, ...scene.glbRest]) {
      const model = new Blob([await readFile('public' + path)]);
      assert.ok(model.size < 25 * 1024 * 1024);
      const asset = await parseGltf(await model.arrayBuffer(), { textures: false });
      assets.push(asset);
      assert.deepEqual(asset.warnings, []);
      const ranks = await readPartRanks(model);
      assert.equal(ranks.length, asset.parts.length);
      files.push({ parts: asset.parts, ranks });
      dressKyoto(asset.parts);
    }
    const parts = inWholeWorldOrder(files);
    const ranks = files.flatMap(file => file.ranks).sort((a, b) => a - b);
    assert.deepEqual(ranks, parts.map((_, i) => i));
    assert.equal(parts[0].material.name, 'gravel');
    assert.ok(parts.some(part => part.material.name === 'lamp' && part.material.tag === 'unlit'));
    assert.ok(parts.some(part => part.material.name === 'leaf' && part.castShadow === false));
    const animated = assets.find(asset => asset.animations.length);
    const jacket = parts.find(part => part.label.startsWith('walkerJacket-'));
    const position = jacket.matrix.slice(12, 15);
    animated.applyAnimation(1);
    assert.notDeepEqual(jacket.matrix.slice(12, 15), position);
  } finally {
    for (const asset of assets) asset.dispose();
  }
});
