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
import { readJpegSize, readPngSize, readWebpSize } from '../scripts/render-capture-size.mjs';

// JPEG and WebP stills (#3752): the browser encodes the frame, so the files hold real magic numbers, the frame size and a quality that moves the byte count.

const WIDTH = 192;
const HEIGHT = 108;
const directories = [];
const sessions = new Map();
async function server() {
  if (sessions.has('server')) return sessions.get('server');
  const directory = await mkdtemp(join(tmpdir(), 'crucible-compressed-formats-'));
  directories.push(directory);
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 192, jobs: join(directory, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'compressed-formats-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  sessions.set('server', { client, close: async () => { await client.close(); await mcp.close(); await runtime.close(); } });
  return sessions.get('server');
}
after(async () => {
  if (sessions.has('server')) await sessions.get('server').close();
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function call(client, name, argumentsValue) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result.structuredContent;
}

async function renderStill(extraSettings) {
  const { client } = await server();
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [],
    camera: { eye: [0, 0, 0], target: [0, 0.6, -1], fov: 50 },
    environment: { setup: 'daylight', world: true, skyTop: [0.1, 0.3, 0.7], skyBottom: [0.9, 0.6, 0.3], ground: false },
    effects: { dither: true },
  };
  const created = await call(client, 'scene_create', { recipe });
  const submitted = await call(client, 'scene_render_submit', { sessionId: created.sessionId, expectedRevision: created.revision ?? 0, settings: { kind: 'image', width: WIDTH, height: HEIGHT, ...extraSettings } });
  for (let attempt = 0; attempt < 900; attempt++) {
    const record = await call(client, 'scene_render_status', { jobId: submitted.jobId });
    if (record.state === 'completed') break;
    assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
    await delay(100);
  }
  const result = await call(client, 'scene_render_result', { jobId: submitted.jobId });
  const artifact = result.artifacts[0];
  return { artifact, bytes: await readFile(artifact.path) };
}

test('a jpeg still is a real JPEG of the frame size, and a lower imageQuality makes a smaller file', { timeout: 240000 }, async () => {
  const png = await renderStill({});
  assert.deepEqual(readPngSize(png.bytes), { width: WIDTH, height: HEIGHT });
  const high = await renderStill({ format: 'jpeg', imageQuality: 95 });
  const low = await renderStill({ format: 'jpeg', imageQuality: 20 });
  for (const still of [high, low]) {
    assert.deepEqual([...still.bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
    assert.equal(still.artifact.mimeType, 'image/jpeg');
    assert.match(still.artifact.filename, /^render\.jpg$/);
    assert.deepEqual(readJpegSize(still.bytes), { width: WIDTH, height: HEIGHT });
  }
  assert.ok(low.bytes.length < high.bytes.length, `quality 20 (${low.bytes.length} bytes) must be smaller than quality 95 (${high.bytes.length} bytes)`);
});

test('a webp still is a real WebP of the frame size, and a lower imageQuality makes a smaller file', { timeout: 240000 }, async () => {
  const high = await renderStill({ format: 'webp', imageQuality: 95 });
  const low = await renderStill({ format: 'webp', imageQuality: 20 });
  for (const still of [high, low]) {
    assert.equal(still.bytes.toString('latin1', 0, 4), 'RIFF');
    assert.equal(still.bytes.toString('latin1', 8, 12), 'WEBP');
    assert.equal(still.artifact.mimeType, 'image/webp');
    assert.match(still.artifact.filename, /^render\.webp$/);
    assert.deepEqual(readWebpSize(still.bytes), { width: WIDTH, height: HEIGHT });
  }
  assert.ok(low.bytes.length < high.bytes.length, `quality 20 (${low.bytes.length} bytes) must be smaller than quality 95 (${high.bytes.length} bytes)`);
});
