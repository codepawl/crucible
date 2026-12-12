// Issue 3752: a recipe mesh geometry can ask for `lods: { levels: [...] }` and the GLB export writes the levels as sibling
// mesh nodes `<name>_LOD1`... with MSFT_lod, while the scene itself keeps drawing level 0.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';

// Recorded on origin/main ec926fc7d before this change: a recipe without lods keeps its geometry and export bytes.
const PLAIN_GLB_SHA256 = '56d96975cd511480dbe25d8a3e719c048f9e37e553b064ae3c70d439200349de';
const PLAIN_GEOMETRY_SHA256 = 'c5bbca4788fd09b33990ba9b39b766c15c680392d95bd79a22a72f262984e97e';
const PLAIN_TRIANGLES = 1216;

function recipeWith(lods, translation) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'ball', type: 'mesh', base: { type: 'sphere', segments: 16, rings: 10 }, edits: [{ op: 'subdivide', levels: 1 }], ...(lods === undefined ? {} : { lods }) }],
    materials: [{ id: 'paint' }],
    nodes: [{ id: 'ball', geometry: 'ball', material: 'paint', ...(translation ? { translation } : {}) }],
  };
}

const sha = bytes => createHash('sha256').update(Buffer.from(bytes)).digest('hex');
const typedBytes = array => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

function jsonOf(binary) {
  const view = new DataView(binary);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(binary, 20, view.getUint32(12, true))));
}

function trianglesOfMesh(document, binary, meshIndex) {
  return document.accessors[document.meshes[meshIndex].primitives[0].indices].count / 3;
}

test('a recipe without lods keeps its geometry and export bytes', () => {
  const scene = createAgentScene(recipeWith());
  const { geometry } = scene.parts[0];
  assert.equal(geometry.indices.length / 3, PLAIN_TRIANGLES);
  const digest = createHash('sha256').update(typedBytes(geometry.positions)).update(typedBytes(geometry.indices)).digest('hex');
  assert.equal(digest, PLAIN_GEOMETRY_SHA256);
  assert.equal(sha(exportGlb(scene.parts)), PLAIN_GLB_SHA256);
});

test('lods leave the drawn geometry untouched and only the export grows', () => {
  const scene = createAgentScene(recipeWith({ levels: [0.5, 0.25] }));
  const { geometry } = scene.parts[0];
  assert.equal(geometry.indices.length / 3, PLAIN_TRIANGLES);
  assert.equal(Object.keys(geometry).includes('exportLods'), false);
  const document = jsonOf(exportGlb(scene.parts));
  assert.equal(document.meshes.length, 3);
});

test('levels [0.5, 0.25] write three meshes near the ratios, named _LOD1 and _LOD2, with MSFT_lod', () => {
  const binary = exportGlb(createAgentScene(recipeWith({ levels: [0.5, 0.25] }, [1, 2, 3])).parts);
  const document = jsonOf(binary);
  const triangles = document.nodes.filter(node => node.mesh !== undefined).map(node => trianglesOfMesh(document, binary, node.mesh));
  assert.equal(triangles[0], PLAIN_TRIANGLES);
  assert.ok(Math.abs(triangles[1] / PLAIN_TRIANGLES - 0.5) <= 0.05, `level 1 kept ${triangles[1]} triangles`);
  assert.ok(Math.abs(triangles[2] / PLAIN_TRIANGLES - 0.25) <= 0.05, `level 2 kept ${triangles[2]} triangles`);
  const names = document.nodes.map(node => node.name);
  assert.deepEqual(names, ['ball', 'ball_LOD1', 'ball_LOD2']);
  assert.deepEqual(document.nodes[0].extensions.MSFT_lod.ids, [1, 2]);
  assert.ok(document.extensionsUsed.includes('MSFT_lod'));
  assert.equal(document.extensionsRequired, undefined);
  assert.deepEqual(document.scenes[0].nodes, [0]);
  assert.deepEqual(document.nodes[1].matrix, document.nodes[0].matrix);
  assert.deepEqual(document.nodes[1].matrix.slice(12, 15), [1, 2, 3]);
});

test('a coarser ratio gives fewer triangles, so a swapped or ignored level shows', () => {
  const count = levels => {
    const document = jsonOf(exportGlb(createAgentScene(recipeWith({ levels })).parts));
    return document.meshes.map((mesh, index) => trianglesOfMesh(document, null, index));
  };
  const [, half] = count([0.5]);
  const [, quarter] = count([0.25]);
  assert.ok(quarter < half);
  assert.equal(count([0.5]).length, 2);
});

test('two runs write identical bytes', () => {
  const first = sha(exportGlb(createAgentScene(recipeWith({ levels: [0.5, 0.25] })).parts));
  const second = sha(exportGlb(createAgentScene(recipeWith({ levels: [0.5, 0.25] })).parts));
  assert.equal(first, second);
});

test('importing the file keeps level 0 as the one drawn mesh', async () => {
  const binary = exportGlb(createAgentScene(recipeWith({ levels: [0.5, 0.25] })).parts);
  const asset = await parseGltf(binary);
  assert.equal(asset.parts.length, 1);
  assert.equal(asset.parts[0].geometry.indices.length / 3, PLAIN_TRIANGLES);
});

test('bad lods errors name the value and what to pass', () => {
  const failures = [
    [{ levels: [0] }, /lods\.levels\[0\]: got 0; expected a number above 0 and below 1/],
    [{ levels: [1.5] }, /lods\.levels\[0\]: got 1\.5/],
    [{ levels: [0.8, 0.6, 0.4, 0.2, 0.1] }, /lods\.levels: .*1 to 4 triangle ratios/],
    [{ levels: [0.25, 0.5] }, /lods\.levels\[1\]: got 0\.5; expected a ratio below 0\.25/],
    [{ levels: [0.5], distances: [1] }, /lods\.distances: .*remove "distances"/],
    [[0.5], /lods: .*an object such as/],
  ];
  for (const [lods, pattern] of failures) {
    assert.throws(() => createAgentScene(recipeWith(lods)), pattern, JSON.stringify(lods));
  }
});

test('lods on a mesh with shapeKeys is refused with the fix', () => {
  const recipe = recipeWith({ levels: [0.5] });
  recipe.geometries[0].shapeKeys = [{ name: 'puff', offsets: [{ select: { all: true }, offset: [0, 0.1, 0] }] }];
  assert.throws(() => createAgentScene(recipe), /lods: .*remove lods/);
});

test('the levels count against maxVertices', () => {
  const recipe = recipeWith({ levels: [0.9, 0.8, 0.7, 0.6] });
  assert.throws(() => createAgentScene(recipe, { maxVertices: 1500 }), /lods\.levels: .*maxVertices/);
});

test('a mesh with stack: null still builds as it did before the lods field', () => {
  const recipe = recipeWith();
  recipe.geometries[0].stack = null;
  assert.equal(sha(exportGlb(createAgentScene(recipe).parts)), PLAIN_GLB_SHA256);
});
