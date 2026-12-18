import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';

const sessionId = '00000000-0000-4000-8000-000000000000';

async function callTool(name, toolArguments) {
  const received = [];
  const runtime = {
    async close() {},
    async editMesh(requestArguments) {
      received.push(requestArguments);
      return { sessionId, revision: 1 };
    },
    async setMeshStack(requestArguments) {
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
    const result = await client.callTool({ name, arguments: toolArguments });
    return { result, received };
  } finally {
    await client.close();
    await server.close();
  }
}

function callMeshEdit(edit) {
  return callTool('mesh_edit', { sessionId, expectedRevision: 0, geometry: 'rock', edits: [edit] });
}

function callMeshStack(node) {
  return callTool('mesh_stack', { sessionId, expectedRevision: 0, geometry: 'rock', stack: [node] });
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

test('mesh_stack refuses a displace with no field or source and says what to pass', async () => {
  const { result, received } = await callMeshStack({ op: 'displace', strength: 0.2 });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /displace needs a height: pass field .* or source/s);
  assert.equal(received.length, 0);
});

test('mesh_stack accepts a displace with a field', async () => {
  const { result, received } = await callMeshStack({ op: 'displace', field: { noise: { scale: 3 } } });
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  assert.equal(received.length, 1);
});

test('a displace with field null counts as missing in mesh_edit and mesh_stack', async () => {
  for (const call of [callMeshEdit, callMeshStack]) {
    const { result, received } = await call({ op: 'displace', field: null });
    assert.equal(result.isError, true);
    assert.equal(received.length, 0);
  }
});
