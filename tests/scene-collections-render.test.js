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

// A hidden collection removes its box from a real rendered frame through the MCP tools (issue 3752).

const SIDE = 64;
let directory;
let session;

async function server() {
  if (session) return session;
  directory = await mkdtemp(join(tmpdir(), 'crucible-collections-'));
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 192, jobs: join(directory, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'collections-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  session = { client, close: async () => { await client.close(); await mcp.close(); await runtime.close(); } };
  return session;
}

after(async () => {
  if (session) await session.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function call(client, name, argumentsValue) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result.structuredContent;
}

async function renderPixels(client, sessionId, expectedRevision) {
  const submitted = await call(client, 'scene_render_submit', { sessionId, expectedRevision, settings: { kind: 'image', width: SIDE, height: SIDE } });
  for (let attempt = 0; attempt < 900; attempt++) {
    const record = await call(client, 'scene_render_status', { jobId: submitted.jobId });
    if (record.state === 'completed') break;
    assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
    await delay(100);
  }
  const result = await call(client, 'scene_render_result', { jobId: submitted.jobId });
  return decodePngPixels(await readFile(result.artifacts[0].path));
}

test('set-collections hides a box from the rendered frame and showing it again restores the frame', { timeout: 240000 }, async () => {
  const { client } = await server();
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'red', color: [0.9, 0.1, 0.1] }],
    nodes: [{ id: 'crate', geometry: 'box', material: 'red', collections: ['props'] }],
    collections: [{ id: 'props' }],
    camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 40 },
  };
  const created = await call(client, 'scene_create', { recipe });
  const shown = await renderPixels(client, created.sessionId, created.revision ?? 0);
  const hide = await call(client, 'scene_apply', { sessionId: created.sessionId, expectedRevision: created.revision ?? 0, operations: [{ type: 'set-collections', collections: [{ id: 'props', visible: false }] }] });
  const hidden = await renderPixels(client, created.sessionId, hide.revision);
  assert.notDeepEqual(hidden, shown, 'the box must vanish from the frame');
  const show = await call(client, 'scene_apply', { sessionId: created.sessionId, expectedRevision: hide.revision, operations: [{ type: 'set-collections', collections: [{ id: 'props' }] }] });
  assert.deepEqual(await renderPixels(client, created.sessionId, show.revision), shown);
});
