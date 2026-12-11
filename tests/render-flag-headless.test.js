// A part with properties.render false is left out of a final render (render job frames, passes and the path tracer) with its
// shadow, and a preview (scene_look, a viewport target) still draws it (#3752). Through the real MCP server on the CPU backend.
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

const SIDE = 96;
const PASSES = ['depth', 'objectId', 'shadow', 'wireframe'];
const FLOOR = { id: 'floor', geometry: 'box', material: 'ground', scale: [8, 0.1, 8], translation: [0, -0.05, 0] };
const KEPT = { id: 'kept', geometry: 'box', material: 'paint', translation: [1.6, 0.5, 0] };
const HIDDEN = { id: 'hidden', geometry: 'box', material: 'paint', translation: [-1.6, 0.5, 0] };

function recipeOf(nodes) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'paint', color: [0.8, 0.2, 0.2], roughness: 0.6 }, { id: 'ground', color: [0.7, 0.7, 0.7], roughness: 0.9 }],
    nodes,
    camera: { eye: [0, 9, 0.01], target: [0, 0, 0], fov: 45 },
    environment: { lightDirection: [1, 1.2, 0.4] },
  };
}

const flagged = flag => recipeOf([FLOOR, KEPT, { ...HIDDEN, ...(flag === undefined ? {} : { properties: { render: flag } }) }]);
const withoutHidden = () => recipeOf([FLOOR, KEPT]);

const directories = [];
let connection;
async function server() {
  if (connection) return connection;
  const directory = await mkdtemp(join(tmpdir(), 'crucible-render-flag-'));
  directories.push(directory);
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 192, jobs: join(directory, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'render-flag-test', version: '1' });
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
  return result;
}

async function finishedJob(sessionId, settings) {
  const submitted = (await call('scene_render_submit', { sessionId, expectedRevision: 0, settings })).structuredContent;
  for (let attempt = 0; attempt < 1200; attempt++) {
    const record = (await call('scene_render_status', { jobId: submitted.jobId })).structuredContent;
    if (record.state === 'completed') break;
    assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
    await delay(100);
  }
  const result = (await call('scene_render_result', { jobId: submitted.jobId, images: false })).structuredContent;
  const pictures = {};
  for (const artifact of result.artifacts) pictures[artifact.filename] = decodePngPixels(await readFile(artifact.path));
  return pictures;
}

async function renderOf(recipe, settings) {
  const created = (await call('scene_create', { recipe })).structuredContent;
  return finishedJob(created.sessionId, { kind: 'image', width: SIDE, height: SIDE, ...settings });
}

async function lookOf(recipe) {
  const created = (await call('scene_create', { recipe })).structuredContent;
  const look = await call('scene_look', { sessionId: created.sessionId, width: 128, height: 128 });
  const image = look.content.find(item => item.type === 'image');
  return decodePngPixels(Buffer.from(image.data, 'base64'));
}

function maximumDifference(first, second) {
  assert.equal(first.data.length, second.data.length, 'the pictures have the same size');
  let largest = 0;
  for (let index = 0; index < first.data.length; index++) largest = Math.max(largest, Math.abs(first.data[index] - second.data[index]));
  return largest;
}

test('a render job leaves out a part with render false and its shadow, as a scene without that part does', { timeout: 300000 }, async () => {
  const hiddenFromRender = await renderOf(flagged(false), { passes: PASSES });
  const removed = await renderOf(withoutHidden(), { passes: PASSES });
  const shown = await renderOf(flagged(undefined), { passes: PASSES });
  assert.deepEqual(Object.keys(hiddenFromRender).sort(), Object.keys(removed).sort());
  assert.ok(Object.keys(hiddenFromRender).length >= 2, `the job wrote the lit image and passes: ${Object.keys(hiddenFromRender)}`);
  for (const name of Object.keys(removed)) {
    assert.equal(maximumDifference(hiddenFromRender[name], removed[name]), 0, `${name} with render false equals the render without the part`);
    assert.ok(maximumDifference(shown[name], removed[name]) > 0, `${name} draws the part when render is not set, so the comparison can tell`);
  }
});

test('render true and a scene with no flag render the same bytes', { timeout: 300000 }, async () => {
  const unset = await renderOf(flagged(undefined), { passes: ['depth'] });
  const explicit = await renderOf(flagged(true), { passes: ['depth'] });
  for (const name of Object.keys(unset)) assert.equal(maximumDifference(unset[name], explicit[name]), 0, name);
});

test('the path tracer leaves the part out too', { timeout: 300000 }, async () => {
  const tracer = { renderer: { type: 'pathTracer', backend: 'cpu', samples: 4, bounces: 2, denoise: false, seed: 1, maxSeconds: 60 } };
  const hiddenFromRender = await renderOf(flagged(false), tracer);
  const removed = await renderOf(withoutHidden(), tracer);
  const shown = await renderOf(flagged(undefined), tracer);
  const name = Object.keys(removed)[0];
  assert.equal(maximumDifference(hiddenFromRender[name], removed[name]), 0, 'same seed, same pixels as the scene without the part');
  assert.ok(maximumDifference(shown[name], removed[name]) > 0, 'the part is in the trace when render is not set');
});

test('a preview is the viewport target and still shows a part with render false, and a job afterwards still skips it', { timeout: 300000 }, async () => {
  const hiddenLook = await lookOf(flagged(false));
  const shownLook = await lookOf(flagged(undefined));
  const removedLook = await lookOf(withoutHidden());
  assert.equal(maximumDifference(hiddenLook, shownLook), 0, 'the preview draws the part as if render were unset');
  assert.ok(maximumDifference(hiddenLook, removedLook) > 0, 'the preview differs from the scene without the part');

  const created = (await call('scene_create', { recipe: flagged(false) })).structuredContent;
  const before = decodePngPixels(Buffer.from((await call('scene_look', { sessionId: created.sessionId, width: 128, height: 128 })).content.find(item => item.type === 'image').data, 'base64'));
  const job = await finishedJob(created.sessionId, { kind: 'image', width: SIDE, height: SIDE });
  const removed = await renderOf(withoutHidden(), {});
  const name = Object.keys(job)[0];
  assert.equal(maximumDifference(job[name], removed[name]), 0, 'the job after a preview skips the part');
  const after = decodePngPixels(Buffer.from((await call('scene_look', { sessionId: created.sessionId, width: 128, height: 128 })).content.find(item => item.type === 'image').data, 'base64'));
  assert.equal(maximumDifference(before, after), 0, 'the preview after a job draws the part again');
});
