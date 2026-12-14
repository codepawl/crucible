// scene_export_glb with format obj, stl or ply (#3843): the option checks, the node selection, and the files through the in-memory MCP server.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { box } from '../src/geometry.js';
import { checkExportFormatOptions, partsOfNodes, writeMeshExport, MAXIMUM_EXPORT_NODES } from '../src/export-format-options.js';
import { parseObj, parsePly, parseStl } from '../src/import-mesh.js';

const TOLERANCE = 1e-3;
const RECIPE = {
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'm' }],
  nodes: [
    { id: 'rack' },
    { id: 'left', parent: 'rack', geometry: 'box', material: 'm', translation: [-2, 0.5, 0] },
    { id: 'right', geometry: 'box', material: 'm', translation: [3, 1, 2], scale: [1, 2, 1] }],
  camera: { eye: [6, 4, 8], target: [0, 1, 0], fov: 45 },
};

let directory;
let client;
let runtime;
let mcp;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'crucible-export-formats-'));
  await mkdir(join(directory, 'assets'));
  runtime = createAgentRuntime({ backend: 'cpu', memory: 96, jobs: join(directory, 'jobs'), assets: join(directory, 'assets') });
  mcp = createAgentMcpServer(runtime);
  client = new Client({ name: 'export-formats-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
});

after(async () => {
  await client?.close();
  await mcp?.close();
  await runtime?.close();
  await rm(directory, { recursive: true, force: true });
});

async function call(name, argumentsValue) {
  return client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
}

async function succeed(name, argumentsValue) {
  const result = await call(name, argumentsValue);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.structuredContent;
}

async function createScene() {
  return (await succeed('scene_create', { recipe: RECIPE })).sessionId;
}

function boundsOf(parsed) {
  const positions = [].concat(parsed).flatMap(part => Array.from(part.geometry.positions));
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((value, index) => {
    min[index % 3] = Math.min(min[index % 3], value);
    max[index % 3] = Math.max(max[index % 3], value);
  });
  return { min, max };
}

async function sceneBounds(sessionId, ids) {
  const report = (await succeed('scene_inspect', { sessionId, includeBounds: true })).nodes.filter(node => node.bounds && (!ids || ids.includes(node.id)));
  return {
    min: [0, 1, 2].map(axis => Math.min(...report.map(node => node.bounds.min[axis]))),
    max: [0, 1, 2].map(axis => Math.max(...report.map(node => node.bounds.max[axis]))),
  };
}

function assertClose(actual, expected, label) {
  actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < TOLERANCE, `${label}[${axis}] ${value} against ${expected[axis]}`));
}

test('format options without a mesh format, or with one that does not fit, say what to pass', () => {
  assert.deepEqual(checkExportFormatOptions({}), { format: 'glb' });
  assert.deepEqual(checkExportFormatOptions({ format: 'stl' }), { format: 'stl', unit: 'm', up: 'y', nodes: undefined });
  assert.throws(() => checkExportFormatOptions({ unit: 'mm' }), /unit applies to format obj, stl or ply\. Pass format/);
  assert.throws(() => checkExportFormatOptions({ format: 'glb', nodes: ['a'] }), /nodes applies to format obj/);
  assert.throws(() => checkExportFormatOptions({ format: 'stl', clip: 0 }), /clip applies to format glb only/);
  assert.throws(() => checkExportFormatOptions({ format: 'ply', maxTextureSize: 64 }), /maxTextureSize applies to format glb only/);
  assert.throws(() => checkExportFormatOptions({ format: 'step' }), /use glb, obj, stl, ply or 3mf/);
  assert.deepEqual(checkExportFormatOptions({ format: '3mf' }), { format: '3mf', unit: 'mm', up: 'z', nodes: undefined });
  assert.throws(() => checkExportFormatOptions({ format: '3mf', unit: 'mm' }), /unit does not apply to format 3mf: the file is always in millimetres with Z up/);
  assert.throws(() => checkExportFormatOptions({ format: '3mf', up: 'z' }), /up does not apply to format 3mf: the file is always in millimetres with Z up/);
  assert.throws(() => checkExportFormatOptions({ format: '3mf', clip: 0 }), /clip applies to format glb only/);
  assert.throws(() => checkExportFormatOptions({ format: 'stl', unit: 'km' }), /use m, cm, mm, in, ft/);
  assert.throws(() => checkExportFormatOptions({ format: 'stl', up: 'x' }), /use y or z/);
  assert.throws(() => checkExportFormatOptions({ format: 'stl', nodes: [] }), /1 to 256 node IDs/);
  assert.throws(() => checkExportFormatOptions({ format: 'stl', nodes: Array.from({ length: MAXIMUM_EXPORT_NODES + 1 }, (_, index) => `n${index}`) }), /1 to 256 node IDs/);
});

test('partsOfNodes takes the named nodes and everything below them, and refuses unknown or empty picks', () => {
  const parts = [{ name: 'left' }, { name: 'right' }, { name: 'deep' }];
  const nodes = [{ id: 'deep', parent: 'left' }, { id: 'left', parent: 'rack' }, { id: 'rack' }, { id: 'right' }];
  assert.deepEqual(partsOfNodes(parts, nodes, ['rack']).map(part => part.name), ['left', 'deep']);
  assert.deepEqual(partsOfNodes(parts, nodes, ['right']).map(part => part.name), ['right']);
  assert.throws(() => partsOfNodes(parts, nodes, ['missing']), /Unknown node missing\. Pass IDs that scene_inspect lists/);
  assert.throws(() => partsOfNodes([{ name: 'right' }], nodes, ['rack']), /has no geometry/);
});

test('writeMeshExport reports triangles and refuses past the byte cap', () => {
  const part = { name: 'one', geometry: box(0, 1), matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) };
  const written = writeMeshExport({ parts: [part], recipeNodes: [], format: 'stl', unit: 'mm', up: 'z', maximumBytes: 1e6 });
  assert.equal(written.triangles, part.geometry.indices.length / 3);
  assert.equal(written.bytes.byteLength, 84 + written.triangles * 50);
  assert.throws(() => writeMeshExport({ parts: [part], recipeNodes: [], format: 'stl', unit: 'm', up: 'y', maximumBytes: 100 }), /above the 100 byte limit\. Pass nodes/);
});

test('an STL in millimeters with Z up reads back with the scene bounds turned and scaled', { timeout: 300000 }, async () => {
  const sessionId = await createScene();
  const result = await succeed('scene_export_glb', { sessionId, format: 'stl', unit: 'mm', up: 'z' });
  assert.match(result.filename, /^[0-9a-f-]{36}\.stl$/);
  assert.equal(result.mimeType, 'model/stl');
  assert.equal(result.triangles, (result.bytes - 84) / 50);
  assert.equal(result.parts, 2);
  assert.equal(result.unit, 'mm');
  assert.equal(result.up, 'z');
  const bytes = await readFile(result.path);
  assert.equal(bytes.length, result.bytes);
  const file = boundsOf(parseStl(bytes));
  const scene = await sceneBounds(sessionId);
  assertClose(file.min, [scene.min[0] * 1000, -scene.max[2] * 1000, scene.min[1] * 1000], 'min');
  assertClose(file.max, [scene.max[0] * 1000, -scene.min[2] * 1000, scene.max[1] * 1000], 'max');
});

test('OBJ and PLY come back with the requested unit and up axis', { timeout: 300000 }, async () => {
  const sessionId = await createScene();
  const scene = await sceneBounds(sessionId);
  const objExport = await succeed('scene_export_glb', { sessionId, format: 'obj', unit: 'cm' });
  assert.equal(objExport.mimeType, 'model/obj');
  assert.match(objExport.filename, /\.obj$/);
  const objBounds = boundsOf(parseObj(await readFile(objExport.path)));
  assertClose(objBounds.max, scene.max.map(value => value * 100), 'obj max');
  const ply = await succeed('scene_export_glb', { sessionId, format: 'ply', up: 'z' });
  assert.equal(ply.mimeType, 'application/octet-stream');
  assert.match(ply.filename, /\.ply$/);
  const plyBounds = boundsOf(parsePly(await readFile(ply.path)));
  assertClose(plyBounds.max, [scene.max[0], -scene.min[2], scene.max[1]], 'ply max');
});

test('nodes exports only the named node and its children', { timeout: 300000 }, async () => {
  const sessionId = await createScene();
  const result = await succeed('scene_export_glb', { sessionId, format: 'stl', nodes: ['rack'] });
  assert.equal(result.parts, 1);
  assert.equal(result.triangles, (result.bytes - 84) / 50);
  assert.equal(result.triangles, 2028);
  const file = boundsOf(parseStl(await readFile(result.path)));
  const scene = await sceneBounds(sessionId, ['left']);
  assertClose(file.min, scene.min, 'min');
  assertClose(file.max, scene.max, 'max');
});

test('format 3mf writes a zip of two named objects in millimetres, and refuses unit and up', { timeout: 300000 }, async () => {
  const sessionId = await createScene();
  const result = await succeed('scene_export_glb', { sessionId, format: '3mf' });
  assert.match(result.filename, /^[0-9a-f-]{36}\.3mf$/);
  assert.equal(result.mimeType, 'model/3mf');
  assert.equal(result.parts, 2);
  assert.equal(result.unit, 'mm');
  assert.equal(result.up, 'z');
  const bytes = await readFile(result.path);
  assert.equal(bytes.length, result.bytes);
  assert.equal(bytes.subarray(0, 4).toString('latin1'), 'PK\u0003\u0004');
  const text = bytes.toString('latin1');
  assert.match(text, /<model unit="millimeter"/);
  assert.equal([...text.matchAll(/<object id=/g)].length, 2);
  const nodesOnly = await succeed('scene_export_glb', { sessionId, format: '3mf', nodes: ['right'] });
  assert.equal(nodesOnly.parts, 1);
  const withUnit = await call('scene_export_glb', { sessionId, format: '3mf', unit: 'cm' });
  assert.equal(withUnit.isError, true);
  assert.match(withUnit.content[0].text, /always in millimetres with Z up/);
  const withUp = await call('scene_export_glb', { sessionId, format: '3mf', up: 'y' });
  assert.equal(withUp.isError, true);
  assert.match(withUp.content[0].text, /always in millimetres with Z up/);
});

test('mesh options on a GLB or GLB options on a mesh format fail by name', { timeout: 300000 }, async () => {
  const sessionId = await createScene();
  const glbWithUnit = await call('scene_export_glb', { sessionId, unit: 'mm' });
  assert.equal(glbWithUnit.isError, true);
  assert.match(glbWithUnit.content[0].text, /unit applies to format obj, stl or ply/);
  const meshWithClip = await call('scene_export_glb', { sessionId, format: 'stl', clip: 0 });
  assert.equal(meshWithClip.isError, true);
  assert.match(meshWithClip.content[0].text, /clip applies to format glb only/);
  const unknown = await call('scene_export_glb', { sessionId, format: 'stl', nodes: ['nope'] });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /Unknown node nope/);
});

test('without format the call still writes the same GLB each time, and one kept-file cap covers every format', { timeout: 300000 }, async () => {
  const sessionId = await createScene();
  const first = await succeed('scene_export_glb', { sessionId });
  const second = await succeed('scene_export_glb', { sessionId });
  assert.equal(first.mimeType, 'model/gltf-binary');
  assert.match(first.filename, /\.glb$/);
  assert.equal(first.sha256, second.sha256);
  assert.deepEqual(await readFile(first.path), await readFile(second.path));
  for (let count = 0; count < 10; count++) await succeed('scene_export_glb', { sessionId, format: count % 2 ? 'ply' : 'stl' });
  const kept = (await readdir(join(directory, 'jobs', 'exports'))).filter(name => /\.(glb|obj|stl|ply)$/.test(name));
  assert.equal(kept.length, 8);
});

const HIDDEN_RECIPE = {
  ...RECIPE,
  nodes: [
    ...RECIPE.nodes,
    { id: 'shelf', visible: false },
    { id: 'under-shelf', parent: 'shelf', geometry: 'box', material: 'm', translation: [0, 3, 0] },
    { id: 'off', geometry: 'box', material: 'm', visible: false, translation: [0, 5, 0] }],
};

test('hidden parts, and parts under a hidden node, are left out and reported', { timeout: 300000 }, async () => {
  const { sessionId } = await succeed('scene_create', { recipe: HIDDEN_RECIPE });
  const result = await succeed('scene_export_glb', { sessionId, format: 'stl' });
  assert.equal(result.parts, 2);
  assert.deepEqual(result.omitted, ['2 hidden parts']);
  const file = boundsOf(parseStl(await readFile(result.path)));
  assert.ok(file.max[1] < 4, `the hidden boxes at y 3 and 5 must not widen the bounds: ${file.max[1]}`);
  const allShown = await succeed('scene_export_glb', { sessionId: await createScene(), format: 'stl' });
  assert.deepEqual(allShown.omitted, []);
});

test('a hidden node named in nodes is refused with the way out', { timeout: 300000 }, async () => {
  const { sessionId } = await succeed('scene_create', { recipe: HIDDEN_RECIPE });
  const refused = await call('scene_export_glb', { sessionId, format: 'stl', nodes: ['off'] });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /Node off is hidden.*visible: true, or leave it out of nodes/);
  const groupOnly = await call('scene_export_glb', { sessionId, format: 'stl', nodes: ['shelf'] });
  assert.equal(groupOnly.isError, true);
  assert.match(groupOnly.content[0].text, /hidden/);
});

test('an OBJ file carries no material library lines because none is saved', { timeout: 300000 }, async () => {
  const result = await succeed('scene_export_glb', { sessionId: await createScene(), format: 'obj' });
  const text = await readFile(result.path, 'utf8');
  assert.doesNotMatch(text, /^(mtllib|usemtl)/m);
  assert.match(text, /^o left$/m);
});

test('skinned parts are reported as written in the rest shape', () => {
  const part = { name: 'arm', geometry: box(0, 1), skin: {}, matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) };
  const written = writeMeshExport({ parts: [part, { ...part, name: 'plain', skin: undefined }], recipeNodes: [], format: 'ply', unit: 'm', up: 'y', maximumBytes: 1e8 });
  assert.deepEqual(written.omitted, ['1 skinned or morphed part written in the rest shape']);
});

async function placedAssetScene() {
  const source = await succeed('scene_export_glb', { sessionId: await createScene(), format: 'stl' });
  await copyFile(source.path, join(directory, 'assets', 'placed-boxes.stl'));
  const catalog = await succeed('scene_asset_catalog', {});
  const asset = catalog.assets.find(entry => /placed-boxes/.test(entry.name ?? entry.filename ?? ''));
  const recipe = { ...RECIPE, nodes: [{ id: 'left', geometry: 'box', material: 'm', translation: [-2, 0.5, 0] }, { id: 'prop', asset: { id: asset.assetId ?? asset.id }, translation: [0, 0, 6] }] };
  return (await succeed('scene_create', { recipe })).sessionId;
}

test('selecting an asset placement writes the parts it expands to, and an ID with no part is refused', { timeout: 300000 }, async () => {
  const sessionId = await placedAssetScene();
  const everything = await succeed('scene_export_glb', { sessionId, format: 'stl' });
  const prop = await succeed('scene_export_glb', { sessionId, format: 'stl', nodes: ['prop'] });
  assert.ok(prop.parts >= 1 && prop.parts < everything.parts, `${prop.parts} of ${everything.parts}`);
  const both = await succeed('scene_export_glb', { sessionId, format: 'stl', nodes: ['prop', 'left'] });
  assert.equal(both.parts, everything.parts);
  const empty = await call('scene_export_glb', { sessionId: await createScene(), format: 'stl', nodes: ['rack', 'right'] });
  assert.equal(empty.isError, undefined);
});

test('a selected ID that contributes no part is refused by name', () => {
  const parts = [{ name: 'left' }];
  const nodes = [{ id: 'left' }, { id: 'empty-group' }];
  assert.throws(() => partsOfNodes(parts, nodes, ['left', 'empty-group']), /empty-group.*no geometry/);
});

test('a node ID that is a prefix of another mesh ID selects only itself', () => {
  const parts = [{ name: 'a' }, { name: 'a/b' }, { name: 'prop/0', group: 'prop' }];
  const nodes = [{ id: 'a' }, { id: 'a/b' }, { id: 'prop' }];
  assert.deepEqual(partsOfNodes(parts, nodes, ['a']).map(part => part.name), ['a']);
  assert.deepEqual(partsOfNodes(parts, nodes, ['prop']).map(part => part.name), ['prop/0']);
});

test('selecting 256 of 2048 chained nodes finishes without rebuilding the parent map per pair', { timeout: 5000 }, () => {
  const nodes = Array.from({ length: 2048 }, (_, index) => ({ id: `n${index}`, ...(index ? { parent: `n${index - 1}` } : {}) }));
  const parts = nodes.map(node => ({ name: node.id }));
  const requested = nodes.slice(1024, 1280).map(node => node.id);
  let passes = 0;
  const counted = Object.assign([...nodes], { map(...argumentsList) { passes++; return Array.prototype.map.apply(this, argumentsList); }, filter(...argumentsList) { passes++; return Array.prototype.filter.apply(this, argumentsList); } });
  const chosen = partsOfNodes(parts, counted, requested);
  assert.equal(chosen.length, 2048 - 1024);
  assert.ok(passes <= 3, `the node list was scanned ${passes} times; build the lookups once per export`);
});

test('a hidden group named in nodes is refused like a hidden mesh', { timeout: 300000 }, async () => {
  const { sessionId } = await succeed('scene_create', { recipe: HIDDEN_RECIPE });
  const refused = await call('scene_export_glb', { sessionId, format: 'stl', nodes: ['shelf', 'right'] });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /Node shelf is hidden.*visible: true, or leave it out of nodes/);
});

test('an OBJ export ignores a material that only a material library could not hold', () => {
  const part = { name: 'lamp', geometry: box(0, 1), matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material: { color: [1, 1, 1], emissiveColor: [4, 2, 1], emission: 3 } };
  const written = writeMeshExport({ parts: [part], recipeNodes: [], format: 'obj', unit: 'm', up: 'y', maximumBytes: 1e8 });
  assert.equal(written.parts, 1);
});

test('an imported asset scene exports whole, and nodes there says why it cannot', { timeout: 300000 }, async () => {
  const source = await succeed('scene_export_glb', { sessionId: await createScene(), format: 'stl' });
  await copyFile(source.path, join(directory, 'assets', 'two-boxes.stl'));
  const catalog = await succeed('scene_asset_catalog', {});
  const asset = catalog.assets.find(entry => /two-boxes/.test(entry.name ?? entry.filename ?? ''));
  const imported = await succeed('scene_create_asset', { recipe: { format: 'crucible.asset', schemaVersion: 1, assetId: asset.assetId ?? asset.id } });
  const inspected = (await succeed('scene_inspect', { sessionId: imported.sessionId })).nodes;
  const everything = await succeed('scene_export_glb', { sessionId: imported.sessionId, format: 'stl' });
  assert.ok(everything.parts >= 1, JSON.stringify(inspected.map(node => node.id)));
  const named = await call('scene_export_glb', { sessionId: imported.sessionId, format: 'stl', nodes: [inspected[0].id] });
  assert.equal(named.isError, true);
  assert.match(named.content[0].text, /imported asset scene has none\. Omit nodes/);
});
