// A render job of a scene with a render:false part equals the job of the same scene with that part deleted (#3752): lit image,
// depth, shadow and objectId passes, byte for byte. Everything derived from the parts (auto floor, auto framing, shadow fit,
// reflection probes) must not see the skipped part. Object IDs are those of the scene without the part; a preview keeps the full list.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { decodePngPixels } from './support/png-pixels.mjs';
import { recipeForFinalRender } from '../src/render-target-recipe.js';

const SIDE = 96;
const PASSES = ['depth', 'shadow', 'objectId'];
const FLAG = { properties: { render: false } };
const FLOOR = { id: 'floor', geometry: 'box', material: 'ground', scale: [10, 0.1, 10], translation: [0, -0.05, 0] };
const camera = { eye: [3, 4, 7], target: [0, 0.5, 0], fov: 40 };

const recipeOf = (nodes, extra = {}) => ({
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'box', type: 'box' }, { id: 'sphere', type: 'sphere' }],
  materials: [{ id: 'paint', color: [0.8, 0.2, 0.2], roughness: 0.6 }, { id: 'ground', color: [0.7, 0.7, 0.7], roughness: 0.9 },
    { id: 'mirror', color: [0.9, 0.9, 0.9], metallic: 1, roughness: 0.04 }],
  nodes, environment: { lightDirection: [1, 1.2, 0.4] }, ...extra,
});

const box = (id, x, y, z, more = {}) => ({ id, geometry: 'box', material: 'paint', translation: [x, y, z], ...more });
const CASES = {
  'the lowest part flagged, automatic floor': { camera, nodes: flag => [box('high', 1, 2, 0), box('low', -1, 0.5, 0, flag)] },
  'the only part flagged': { camera, nodes: flag => [box('only', 0, 0.5, 0, flag)] },
  'the flagged part first in the list': { camera, nodes: flag => [box('first', -1.5, 0.5, 0, flag), FLOOR, box('second', 1.5, 0.5, 0), box('third', 0, 0.5, -2)] },
  'a far-out flagged part and no camera': { nodes: flag => [box('near', 0, 0.5, 0), box('far', 40, 0.5, 30, flag)] },
  'a flagged box beside a smooth metal ball': { camera, nodes: flag => [FLOOR, { id: 'ball', geometry: 'sphere', material: 'mirror', translation: [0, 0.6, 0] }, box('cube', -1.4, 0.5, 0.5, flag)] },
  'a flagged wall that casts a shadow': { camera, nodes: flag => [FLOOR, box('wall', -2, 1.5, 0, { scale: [0.2, 3, 4], ...flag }), box('kept', 1.5, 0.5, 0)] },
};

const directories = [];
let connection;
async function server() {
  if (connection) return connection;
  const directory = await mkdtemp(join(tmpdir(), 'crucible-render-flag-deleted-'));
  directories.push(directory);
  // The runtime runs inside this test process, whose resident memory under the coverage run on CI sits near the 512 MiB floor
  // of the render job guard (524 and 528 MiB seen). A budget of 512 lifts that guard to 640 MiB; nothing here tests memory.
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 512, jobs: join(directory, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'render-flag-deleted-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  connection = { client, close: async () => { await client.close(); await mcp.close(); await runtime.close(); } };
  return connection;
}
after(async () => {
  await connection?.close();
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function call(name, argumentsValue) {
  const { client } = await server();
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result.structuredContent;
}

async function renderOf(recipe) {
  const created = await call('scene_create', { recipe });
  const submitted = await call('scene_render_submit', { sessionId: created.sessionId, expectedRevision: 0, settings: { kind: 'image', width: SIDE, height: SIDE, passes: PASSES } });
  for (let attempt = 0; attempt < 1200; attempt++) {
    const record = await call('scene_render_status', { jobId: submitted.jobId });
    if (record.state === 'completed') break;
    assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
    await delay(100);
  }
  const result = await call('scene_render_result', { jobId: submitted.jobId, images: false });
  const pictures = {};
  for (const artifact of result.artifacts) pictures[artifact.filename] = decodePngPixels(await readFile(artifact.path));
  return pictures;
}

const differingBytes = (first, second) => first.data.reduce((count, value, index) => count + (value === second.data[index] ? 0 : 1), 0);

for (const [name, { camera: shotCamera, nodes }] of Object.entries(CASES)) {
  test(`a render job with ${name} equals the scene with the part deleted`, { timeout: 300000 }, async () => {
    const withCamera = list => recipeOf(list, shotCamera ? { camera: shotCamera } : {});
    const flagged = await renderOf(withCamera(nodes(FLAG)));
    const deleted = await renderOf(withCamera(nodes(FLAG).filter(node => !node.properties)));
    const shown = await renderOf(withCamera(nodes({})));
    assert.deepEqual(Object.keys(flagged).sort(), Object.keys(deleted).sort());
    for (const file of Object.keys(deleted)) assert.equal(differingBytes(flagged[file], deleted[file]), 0, `${file} equals the deleted scene`);
    assert.ok(Object.keys(deleted).some(file => differingBytes(shown[file], deleted[file]) > 0), 'the part is visible when render is not set, so the comparison can tell');
  });
}

test('render:false on a parent keeps the children where they are', () => {
  const nodes = [{ id: 'group', translation: [1, 0, 0], properties: { render: false }, geometry: 'box', material: 'paint' }, { id: 'child', parent: 'group', geometry: 'box', material: 'paint' }];
  const built = recipeForFinalRender(recipeOf(nodes)).nodes;
  assert.deepEqual(built[0], { id: 'group', translation: [1, 0, 0], properties: { render: false } });
  assert.equal(built[1], nodes[1], 'the child node is untouched and keeps its parent');
  const plain = recipeOf([box('a', 0, 0, 0)]);
  assert.equal(recipeForFinalRender(plain), plain, 'a recipe with no such part is the same object');
});

const refusals = {
  'a relation that points at it': () => [box('a', 0, 0, 0, FLAG), { ...box('b', 1, 0, 0), relations: [{ kind: 'attach', to: 'a', side: '+x' }] }],
  'its own relations': () => [box('a', 0, 0, 0, { ...FLAG, relations: [{ kind: 'attach', to: 'b', side: '+x' }] }), box('b', 2, 0, 0)],
};
for (const [name, build] of Object.entries(refusals)) {
  test(`a render job refuses a flagged part with ${name}, and says which node and what to do`, () => {
    assert.throws(() => recipeForFinalRender(recipeOf(build())), /Node "a" has render: false.*Remove that reference, or hide the node with visible: false/);
  });
}

test('physics bodies, particle emitters and surfaces and area lights on a flagged part are refused up front', () => {
  const extras = [{ physics: { bodies: [{ node: 'a' }] } }, { particles: { systems: [{ node: 'a' }] } }, { particles: { systems: [{ surface: 'a' }] } },
    { environment: { areaLights: [{ parent: 'a', face: '+z' }] } }];
  for (const extra of extras) assert.throws(() => recipeForFinalRender(recipeOf([box('a', 0, 0, 0, FLAG)], extra)), /Node "a" has render: false/);
});

test('a material, a label or a geometry that shares the flagged part ID is not a reference', () => {
  const flagged = { id: 'paint', geometry: 'box', material: 'paint', properties: { render: false } };
  const other = { id: 'other', geometry: 'box', material: 'paint', label: 'paint', translation: [2, 0, 0] };
  const built = recipeForFinalRender(recipeOf([flagged, other]));
  assert.deepEqual(built.nodes[0], { id: 'paint', properties: { render: false } });
  assert.equal(built.nodes[1], other);
});

test('a motion track, a child and a point light parented to a flagged part still work in a render job', { timeout: 300000 }, async () => {
  const nodes = flag => [FLOOR, box('mover', -1, 0.5, 0, flag), box('rider', 0, 1.2, 0, { parent: 'mover', scale: [0.4, 0.4, 0.4] })];
  const extra = { camera, motion: { duration: 1, tracks: [{ kind: 'node', id: 'mover', property: 'translation', keyframes: [{ time: 0, value: [-1, 0.5, 0] }, { time: 1, value: [1, 0.5, 0] }] }] },
    environment: { lightDirection: [1, 1.2, 0.4], pointLights: [{ parent: 'mover', position: [0, 1, 0], intensity: 3 }] } };
  const flagged = await renderOf(recipeOf(nodes(FLAG), extra));
  const shown = await renderOf(recipeOf(nodes({}), extra));
  assert.ok(Object.keys(flagged).length >= 2, 'the job completed and wrote its pictures');
  assert.ok(differingBytes(flagged['render-depth.png'], shown['render-depth.png']) > 0, 'the flagged part is not drawn');
});
