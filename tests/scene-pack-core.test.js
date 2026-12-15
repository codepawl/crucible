import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { build } from 'esbuild';
import { registerCatalogEnvironment } from '../src/look-catalog.js';
import { parseRadianceHdr } from '../src/hdri.js';
import { decodePack } from '../src/scene-pack-format.js';
import {
  PACK_MAX_LIGHTMAP_TEXELS,
  compileRecipeToPack as compileRecipeCore,
  countLightmapTexels,
  indexHtml,
  validatePackRecipe,
} from '../src/scene-pack-core.js';
import { compileRecipeToPack as compileRecipeNode } from '../src/scene-pack.js';

const RECIPE = Object.freeze({
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }, { id: 'ball', type: 'sphere' }],
  materials: [{ id: 'blue', color: [0.1, 0.3, 0.8] }, { id: 'red', color: [0.8, 0.1, 0.1], roughness: 0.2 }],
  nodes: [
    { id: 'cube', geometry: 'cube', material: 'blue' },
    { id: 'ball', geometry: 'ball', material: 'red', translation: [1.5, 0.5, 0] },
  ],
});

test('src/scene-pack-core.js contains zero node:fs or node:path imports and bundles for browsers', async () => {
  const source = readFileSync(new URL('../src/scene-pack-core.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /(?:import|from)\s+['"]node:(fs|path)['"]/);
  const result = await build({
    entryPoints: ['src/scene-pack-core.js'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    external: ['manifold-3d', '@dimforge/rapier3d-compat', 'jolt-physics', 'meshoptimizer'],
    metafile: true,
    logLevel: 'error',
  });
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(!inputs.some(path => path.startsWith('node:')), `no node builtins in browser bundle: ${inputs.join(', ')}`);
});

test('scene-pack-core compiles identical bytes to Node scene-pack and supports registerSky hook', async () => {
  const coreBytes = await compileRecipeCore(structuredClone(RECIPE));
  const nodeBytes = await compileRecipeNode(structuredClone(RECIPE));
  assert.deepEqual(Buffer.from(coreBytes), Buffer.from(nodeBytes));

  assert.throws(() => validatePackRecipe({ format: 'gltf' }), /expected "crucible\.scene"/);
  assert.equal(countLightmapTexels(decodePack(coreBytes).parts), 0);
  assert.ok(PACK_MAX_LIGHTMAP_TEXELS > 0);
  assert.match(indexHtml({ title: 'Scene', posterName: null }), /<crucible-scene src="\.\/scene\.pack">/);

  const skyId = 'c1'.repeat(32);
  await assert.rejects(
    compileRecipeCore({ ...RECIPE, environment: { hdri: 'f0'.repeat(32) } }),
    /reads only the bundled skies/,
  );

  let skyCalls = 0;
  const hdrBytes = readFileSync(new URL('../assets/looks/studio-softbox.hdr', import.meta.url));
  const withHook = await compileRecipeCore(
    { ...RECIPE, environment: { hdri: skyId } },
    {
      registerSky: async (reference) => {
        skyCalls += 1;
        assert.equal(reference, skyId);
        registerCatalogEnvironment(reference, parseRadianceHdr(hdrBytes));
      },
    },
  );
  assert.equal(skyCalls, 1);
  assert.ok(decodePack(withHook).environmentMap.data.length > 0);
});

test('the <crucible-scene> runtime never imports src/scene-pack-core.js or src/scene-pack.js', async () => {
  const result = await build({
    entryPoints: ['src/crucible-scene.js'],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    splitting: true,
    outdir: 'out',
    logLevel: 'error',
  });
  const inputs = Object.keys(result.metafile.inputs);
  assert.deepEqual(inputs.filter(path => /src\/scene-pack(-core)?\.js/.test(path)), []);
});
