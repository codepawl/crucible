import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';

const sessionId = '00000000-0000-4000-8000-000000000000';

async function callMeshEdit(edit) {
  const received = [];
  const runtime = {
    async close() {},
    async editMesh(requestArguments) {
      received.push(requestArguments);
      return { sessionId, revision: 1 };
    },
  };
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'crucible-displace-schema-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({ name: 'mesh_edit', arguments: { sessionId, expectedRevision: 0, geometry: 'rock', edits: [edit] } });
    return { result, received };
  } finally {
    await client.close();
    await server.close();
  }
}

test('mesh_edit refuses a displace with no field or source and says what to pass', async () => {
  const { result, received } = await callMeshEdit({ op: 'displace', strength: 0.2 });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /displace needs a height: pass field .* or source/s);
  assert.equal(received.length, 0);
});

test('mesh_edit accepts a displace with a field', async () => {
  const { result, received } = await callMeshEdit({ op: 'displace', field: { noise: { scale: 3 } } });
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  assert.equal(received.length, 1);
});

test('mesh_edit accepts a displace with a material source and no field', async () => {
  const { result, received } = await callMeshEdit({ op: 'displace', source: { material: 'rock' } });
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  assert.equal(received.length, 1);
});
