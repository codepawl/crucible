import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene.js';

// Issue 3018: agents ask for a geometry by its bare name (cylinder), and the server already knew the one topic they meant.

async function connectClient(context, options) {
  const runtime = {
    async capabilities() { return { scene: AGENT_SCENE_CAPABILITIES, phase: 'idle', availableIn: 'test' }; },
    async close() {},
    activeSessionId() { return null; },
  };
  const server = createAgentMcpServer(runtime, options);
  const client = new Client({ name: 'capabilities-bare-topic-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

async function ask(client, topic) {
  return client.callTool({ name: 'scene_capabilities', arguments: { topic } });
}

test('a bare name that is the branch of one topic is answered as that topic', async context => {
  const client = await connectClient(context);
  const bare = await ask(client, 'cylinder');
  const dotted = await ask(client, 'geometries.cylinder');
  assert.notEqual(bare.isError, true, bare.content?.[0]?.text);
  assert.equal(bare.structuredContent.topic, 'geometries.cylinder');
  assert.deepEqual(bare.structuredContent, dotted.structuredContent);
});

test('a bare name shared by two topics still fails and names both', async context => {
  const client = await connectClient(context);
  const answer = await ask(client, 'bevel');
  assert.equal(answer.isError, true);
  assert.match(answer.content[0].text, /Unknown topic bevel\. Did you mean meshStack\.bevel or meshEdit\.bevel\?/);
});

test('each entry of a topic list resolves a bare branch name the same way', async context => {
  const client = await connectClient(context);
  const answer = await ask(client, ['lathe', 'tube']);
  assert.notEqual(answer.isError, true, answer.content?.[0]?.text);
  const text = JSON.stringify(answer.structuredContent);
  assert.match(text, /geometries\.lathe/);
  assert.match(text, /geometries\.tube/);
});

test('a name that matches no topic and no branch still fails with the topic list', async context => {
  const client = await connectClient(context);
  const answer = await ask(client, 'teleporter');
  assert.equal(answer.isError, true);
  assert.match(answer.content[0].text, /Unknown topic teleporter\. Topics: format/);
});

test('short field groups give a compact index and exact dotted fields in a single request', async context => {
  const client = await connectClient(context);
  const names = ['Node', 'materials', 'lights', 'node.translation', 'material.roughness', 'light.lightDirection'];
  const { answers, unknown } = (await ask(client, names)).structuredContent;
  assert.equal(unknown, undefined);
  for (const [alias, canonical, field, request] of [
    ['Node', 'nodeFields', 'translation', 'node.translation'],
    ['materials', 'materialFields', 'roughness', 'material.roughness'],
    ['lights', 'environment', 'lightDirection', 'light.lightDirection'],
  ]) {
    assert.equal(answers[alias].topic, canonical);
    assert.ok(answers[alias].fieldNames.includes(field));
    assert.equal(answers[alias].fields, undefined);
    assert.deepEqual(answers[request], (await ask(client, canonical + '.' + field)).structuredContent);
  }
});

test('node discovery follows the server flags and does not expose disabled fields', async context => {
  for (const v2 of [true, false]) {
    for (const relations of [true, false]) {
      const client = await connectClient(context, { v2, relations });
      const fields = (await ask(client, 'nodes')).structuredContent.fieldNames;
      assert.equal(fields.includes('geo'), v2);
      assert.equal(fields.includes('ports'), relations);
      assert.equal(fields.includes('anchors'), v2 && relations);
      if (!v2) assert.equal((await ask(client, 'node.geo')).isError, true);
    }
  }
});
