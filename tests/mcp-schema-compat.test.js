import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { checkToolSchemas } from '../scripts/check-tool-schemas.mjs';
import Ajv from 'ajv';
import { detectSchemaCompatProfile, normalizeToolSchema, normalizeToolsList } from '../scripts/mcp-schema-compat.mjs';
import { createAgentScene, AGENT_SCENE_CAPABILITIES } from '../src/agent-scene.js';

async function connectClient({ clientName, schemaCompat = 'auto' }) {
  let scene;
  const server = createAgentMcpServer(
    {
      async close() {},
      async capabilities() { return { scene: AGENT_SCENE_CAPABILITIES, phase: 'idle', availableIn: 'test' }; },
      async create({ recipe }) {
        scene = createAgentScene(recipe);
        return { sessionId: 'test-session', revision: scene.revision, inspection: scene.inspect(), render: { backend: 'fake' } };
      },
    },
    { schemaCompat },
  );
  const client = new Client({ name: clientName, version: '1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { server, client };
}

test('detectSchemaCompatProfile maps Gemini, Antigravity, OpenAI, and keeps others off', () => {
  assert.equal(detectSchemaCompatProfile('gemini-cli'), 'gemini');
  assert.equal(detectSchemaCompatProfile('antigravity'), 'gemini');
  assert.equal(detectSchemaCompatProfile('openai-mcp'), 'openai-strict');
  assert.equal(detectSchemaCompatProfile('Visual Studio Code'), 'vscode');
  assert.equal(detectSchemaCompatProfile('claude-code'), 'off');
  assert.equal(detectSchemaCompatProfile(undefined), 'off');
});

test('normalizeToolsList gemini profile yields zero portable and zero gemini-subset findings across all 25 tools', async () => {
  const { server, client } = await connectClient({ clientName: 'gemini-cli' });
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 26);
    const findings = checkToolSchemas(tools);
    const portable = findings.filter(item => item.profile === 'portable');
    const gemini = findings.filter(item => item.profile === 'gemini-subset');
    assert.deepEqual(portable, [], `Expected 0 portable findings, got: ${JSON.stringify(portable)}`);
    assert.deepEqual(gemini, [], `Expected 0 gemini-subset findings, got: ${JSON.stringify(gemini)}`);

    // Runtime Zod validation remains strict even after schema normalization.
    const invalidResult = await client.callTool({ name: 'scene_create', arguments: { recipe: { bogus: true } } });
    assert.equal(invalidResult.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});

test('normalizeToolsList openai-strict profile removes unsupported OpenAI keywords cleanly', async () => {
  const { server, client } = await connectClient({ clientName: 'chatgpt-client' });
  try {
    const { tools } = await client.listTools();
    const findings = checkToolSchemas(tools);
    const portable = findings.filter(item => item.profile === 'portable');
    const openAi = findings.filter(item => item.profile === 'openai-strict');
    assert.deepEqual(portable, []);
    // Exclude depth/count metrics that depend on inline union depth if any; ensure zero structural/keyword violations.
    const keywordOrRequiredErrors = openAi.filter(item => !['nesting-depth', 'property-count', 'enum-count'].includes(item.rule));
    assert.deepEqual(keywordOrRequiredErrors, [], `Unexpected openai-strict findings: ${JSON.stringify(keywordOrRequiredErrors)}`);
  } finally {
    await client.close();
    await server.close();
  }
});

test('auto schemaCompat leaves non-Gemini/non-OpenAI clients byte-identical to off', async () => {
  const first = await connectClient({ clientName: 'claude-code', schemaCompat: 'auto' });
  const second = await connectClient({ clientName: 'claude-code', schemaCompat: 'off' });
  try {
    const listedAuto = (await first.client.listTools()).tools;
    const listedOff = (await second.client.listTools()).tools;
    assert.deepEqual(listedAuto, listedOff);
    assert.deepEqual(normalizeToolsList(listedOff, 'off'), listedOff);
  } finally {
    await first.client.close();
    await first.server.close();
    await second.client.close();
    await second.server.close();
  }
});

// VS Code compiles each input schema with plain Ajv and its draft-07 default; a schema that fails to compile gets no
// client-side check at all (#3698).
function draft07Validator() {
  return new Ajv({ strict: false, logger: false });
}

test('auto picks vscode for the Visual Studio Code client, and every input schema compiles under draft-07 Ajv (#3698)', async () => {
  const { server, client } = await connectClient({ clientName: 'Visual Studio Code' });
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 26);
    for (const tool of tools) {
      assert.equal(tool.inputSchema.$schema, undefined, `${tool.name} still names a meta-schema`);
      assert.doesNotThrow(() => draft07Validator().compile(tool.inputSchema), `${tool.name} does not compile under draft-07 Ajv`);
    }
    const sceneCreate = tools.find(tool => tool.name === 'scene_create');
    const validate = draft07Validator().compile(sceneCreate.inputSchema);
    const box = { recipe: { format: 'crucible.scene', schemaVersion: 1, geometries: [{ id: 'box', type: 'box', bevel: 0 }], materials: [{ id: 'paint', color: [0.5, 0.5, 0.5] }], nodes: [{ id: 'cube', geometry: 'box', material: 'paint' }] } };
    assert.equal(validate(box), true, JSON.stringify(validate.errors));
    const invalidResult = await client.callTool({ name: 'scene_create', arguments: { recipe: { bogus: true } } });
    assert.equal(invalidResult.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});

test('the vscode profile rewrites only schema keywords: tuples keep their length, constants and a $schema property stay (#3698)', () => {
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      $schema: { type: 'string', description: 'A property that happens to be named $schema.' },
      position: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }, { type: 'number' }], items: false, minItems: 3, maxItems: 3 },
      tags: { type: 'array', items: true },
      preset: { const: { items: false, prefixItems: [1] } },
    },
  };
  const normalized = normalizeToolSchema(schema, 'vscode');
  assert.equal(normalized.$schema, undefined);
  assert.deepEqual(normalized.properties.$schema, schema.properties.$schema);
  assert.deepEqual(normalized.properties.position, { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 });
  assert.deepEqual(normalized.properties.tags, { type: 'array', items: {} });
  assert.deepEqual(normalized.properties.preset, { const: { items: false, prefixItems: [1] } });
  assert.equal(schema.properties.position.items, false, 'the input schema is not changed in place');
  const validate = draft07Validator().compile(normalized);
  assert.equal(validate({ position: [0, 1, 2] }), true);
  assert.equal(validate({ position: [0, 1] }), false);
});
