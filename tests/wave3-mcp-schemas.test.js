import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer, runMcpCli } from '../scripts/mcp-server.mjs';
import { checkToolSchemas } from '../scripts/check-tool-schemas.mjs';
import { normalizeToolsList } from '../scripts/mcp-schema-compat.mjs';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene.js';
import { SCENE_V2_CAPABILITIES, CONSTRAINTS_V2_CAPABILITIES } from '../packages/scene-v2/index.mjs';
import { NBV_CAPABILITIES } from '../src/agent-nbv-notes.js';
import { OVERLAYS_CAPABILITIES } from '../src/agent-overlays-notes.js';

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

async function connectServer(context, serverOptions = {}) {
  const recordedCalls = [];
  const runtime = {
    async capabilities() {
      return {
        scene: {
          ...AGENT_SCENE_CAPABILITIES,
          sceneV2: SCENE_V2_CAPABILITIES,
          constraints: CONSTRAINTS_V2_CAPABILITIES,
          nbv: NBV_CAPABILITIES,
          overlays: OVERLAYS_CAPABILITIES,
        },
        phase: 'idle',
        availableIn: 'test',
      };
    },
    async look(input) {
      recordedCalls.push({ method: 'look', input });
      return {
        data: TINY_PNG,
        mimeType: 'image/png',
        metadata: { sessionId: input.sessionId ?? 's1', revision: 0, width: input.width ?? 768, height: input.height ?? 512, view: input.view ?? 'beauty' },
      };
    },
    async review(input) {
      recordedCalls.push({ method: 'review', input });
      return {
        data: TINY_PNG,
        mimeType: 'image/png',
        metadata: { sessionId: input.sessionId ?? 's1', sourceRevision: input.expectedRevision, width: input.width ?? 384, height: input.height ?? 384, shots: input.shots ?? [] },
      };
    },
    async create(input) {
      recordedCalls.push({ method: 'create', input });
      return { sessionId: '00000000-0000-4000-8000-000000000001', revision: 0, inspection: {}, render: { backend: 'fake' } };
    },
    async apply(input) {
      recordedCalls.push({ method: 'apply', input });
      return { sessionId: input.sessionId ?? '00000000-0000-4000-8000-000000000001', revision: input.expectedRevision + 1, render: { backend: 'fake' } };
    },
    async close() {},
    activeSessionId() {
      return '00000000-0000-4000-8000-000000000001';
    },
  };
  const server = createAgentMcpServer(runtime, serverOptions);
  const client = new Client({ name: 'wave3-mcp-schemas-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return { client, recordedCalls };
}

async function expectToolRejected(client, toolName, toolArguments) {
  let result;
  try {
    result = await client.callTool({ name: toolName, arguments: toolArguments });
  } catch (error) {
    assert.match(error.message, /invalid|validation|schema|expected|unrecognized|nbv/i);
    return error.message;
  }
  assert.equal(result.isError, true, `${toolName} must reject ${JSON.stringify(toolArguments)}`);
  return result.content.map(part => part.text ?? '').join('\n');
}

test('scene_look accepts typed camera, overlays, and extended views and forwards them to runtime.look', async context => {
  const { client, recordedCalls } = await connectServer(context);

  const autoCall = await client.callTool({
    name: 'scene_look',
    arguments: { camera: 'auto', overlays: true, view: 'wireframe' },
  });
  assert.notEqual(autoCall.isError, true);

  const nbvCall = await client.callTool({
    name: 'scene_look',
    arguments: { camera: { mode: 'nbv', focus: ['box_a', 'lamp'] }, overlays: ['grid', 'axes'], view: 'depth' },
  });
  assert.notEqual(nbvCall.isError, true);

  const objectIdCall = await client.callTool({
    name: 'scene_look',
    arguments: { view: 'objectId', overlays: ['penetration', 'floating'] },
  });
  assert.notEqual(objectIdCall.isError, true);

  assert.equal(recordedCalls.length, 3);
  assert.equal(recordedCalls[0].input.camera, 'auto');
  assert.equal(recordedCalls[0].input.overlays, true);
  assert.equal(recordedCalls[0].input.view, 'wireframe');
  assert.deepEqual(recordedCalls[1].input.camera, { mode: 'nbv', focus: ['box_a', 'lamp'] });
  assert.deepEqual(recordedCalls[1].input.overlays, ['grid', 'axes']);
  assert.equal(recordedCalls[1].input.view, 'depth');
  assert.equal(recordedCalls[2].input.view, 'objectId');
  assert.deepEqual(recordedCalls[2].input.overlays, ['penetration', 'floating']);

  const before = recordedCalls.length;
  for (const invalid of [
    { camera: 'manual' },
    { camera: { mode: 'orbit' } },
    { camera: { mode: 'nbv', focus: ['   '] } },
    { camera: { mode: 'nbv', focus: Array.from({ length: 17 }, (_, index) => `node_${index}`) } },
    { camera: { mode: 'nbv', extra: 1 } },
    { overlays: ['unknown'] },
    { overlays: ['grid', 'axes', 'penetration', 'floating', 'grid'] },
    { view: 'cryptomatte' },
  ]) {
    await expectToolRejected(client, 'scene_look', invalid);
  }
  assert.equal(recordedCalls.length, before, 'invalid scene_look inputs must fail before runtime dispatch');
});

test('scene_review accepts shots[].nbv and top-level overlays while keeping shots[].camera strict', async context => {
  const { client, recordedCalls } = await connectServer(context);
  const { tools } = await client.listTools();
  const reviewTool = tools.find(tool => tool.name === 'scene_review');
  assert.equal(reviewTool.inputSchema.properties.shots.items.properties.camera.additionalProperties, false);

  const ok = await client.callTool({
    name: 'scene_review',
    arguments: {
      expectedRevision: 0,
      overlays: ['grid', 'penetration'],
      shots: [
        { label: 'NBV auto', nbv: true },
        { label: 'NBV focus', nbv: { focus: ['prop'] } },
        { label: 'Explicit', camera: { eye: [2, 2, 2], target: [0, 0, 0] } },
      ],
    },
  });
  assert.notEqual(ok.isError, true);
  assert.equal(recordedCalls.length, 1);
  assert.deepEqual(recordedCalls[0].input.overlays, ['grid', 'penetration']);
  assert.equal(recordedCalls[0].input.shots[0].nbv, true);
  assert.deepEqual(recordedCalls[0].input.shots[1].nbv, { focus: ['prop'] });

  const okBoolOverlays = await client.callTool({
    name: 'scene_review',
    arguments: { expectedRevision: 0, overlays: true, shots: [{ nbv: true }] },
  });
  assert.notEqual(okBoolOverlays.isError, true);
  assert.equal(recordedCalls[1].input.overlays, true);

  const before = recordedCalls.length;
  for (const invalid of [
    { expectedRevision: 0, shots: [{ camera: { projection: 'fisheye' } }] },
    { expectedRevision: 0, shots: [{ camera: { mode: 'nbv' } }] },
    { expectedRevision: 0, shots: [{ nbv: { focus: [''] } }] },
    { expectedRevision: 0, shots: [{ nbv: { focus: Array.from({ length: 17 }, (_, index) => `n${index}`) } }] },
    { expectedRevision: 0, shots: [{ nbv: { unknown: true } }] },
    { expectedRevision: 0, overlays: ['bogus'], shots: [{}] },
  ]) {
    await expectToolRejected(client, 'scene_review', invalid);
  }
  assert.equal(recordedCalls.length, before, 'invalid scene_review inputs must fail before runtime dispatch');
});

test('--v2 off strips v2 fields from nodeRecord, setNodeShape, scene_create, add-geometry, and scene_capabilities', async context => {
  const { client, recordedCalls } = await connectServer(context, { v2: false });
  const { tools } = await client.listTools();

  const createTool = tools.find(tool => tool.name === 'scene_create');
  const recipeProps = createTool.inputSchema.properties.recipe.properties;
  assert.equal(recipeProps.schemaVersion.const, 1);
  assert.equal(recipeProps.schemaVersion.anyOf, undefined);
  const nodeProps = recipeProps.nodes.items.properties;
  for (const v2Field of ['geo', 'place', 'anchors', 'lint_ignore']) {
    assert.equal(Object.hasOwn(nodeProps, v2Field), false, `nodeRecord must omit ${v2Field} under --v2 off`);
  }
  const geometryTypes = recipeProps.geometries.items.properties.type.enum;
  for (const v2Type of ['capsule', 'sweep', 'csg', 'array']) {
    assert.equal(geometryTypes.includes(v2Type), false, `geometries.type must omit ${v2Type} under --v2 off`);
  }

  const applyTool = tools.find(tool => tool.name === 'scene_apply');
  const operationBranches = applyTool.inputSchema.properties.operations.items.oneOf ?? applyTool.inputSchema.properties.operations.items.anyOf;
  const setNodeBranch = operationBranches.find(branch => branch.properties?.type?.const === 'set-node');
  for (const v2Field of ['geo', 'place', 'anchors', 'lint_ignore']) {
    assert.equal(Object.hasOwn(setNodeBranch.properties, v2Field), false, `set-node must omit ${v2Field} under --v2 off`);
  }

  const capabilities = (await client.callTool({ name: 'scene_capabilities', arguments: {} })).structuredContent;
  assert.equal(capabilities.topics.scene.includes('sceneV2'), false);
  assert.equal(capabilities.topics.scene.includes('constraints'), false);

  const v1Ok = await client.callTool({
    name: 'scene_create',
    arguments: {
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 1,
        geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
        materials: [{ id: 'matte', color: [0.5, 0.5, 0.5] }],
        nodes: [{ id: 'cube', geometry: 'cube', material: 'matte' }],
      },
    },
  });
  assert.notEqual(v1Ok.isError, true);

  const before = recordedCalls.length;
  await expectToolRejected(client, 'scene_create', {
    recipe: { format: 'crucible.scene', schemaVersion: 2, nodes: [] },
  });
  for (const v2Type of ['capsule', 'sweep', 'csg', 'array']) {
    const geometryEntry = v2Type === 'capsule'
      ? { id: 'g', type: 'capsule', radius: 0.2, height: 1 }
      : v2Type === 'sweep'
        ? { id: 'g', type: 'sweep', points: [[0, 0, 0], [0, 1, 0]] }
        : v2Type === 'csg'
          ? { id: 'g', type: 'csg', operation: 'union', base: { type: 'box' }, cutter: { type: 'sphere' } }
          : { id: 'g', type: 'array', item: { type: 'box' }, count: 2 };
    await expectToolRejected(client, 'scene_create', {
      recipe: { format: 'crucible.scene', schemaVersion: 1, geometries: [geometryEntry], nodes: [] },
    });
    await expectToolRejected(client, 'scene_apply', {
      expectedRevision: 0,
      operations: [{ type: 'add-geometry', geometry: geometryEntry }],
    });
  }
  for (const v2Box of [
    { id: 'b', type: 'box', size: [1, 1, 1] },
    { id: 'b', type: 'box', width: 1, height: 1, depth: 1 },
    { id: 's', type: 'sphere', radius: 0.5 },
    { id: 'c', type: 'cylinder', radius: 0.5, height: 1 },
  ]) {
    await expectToolRejected(client, 'scene_create', {
      recipe: { format: 'crucible.scene', schemaVersion: 1, geometries: [v2Box], nodes: [] },
    });
    await expectToolRejected(client, 'scene_apply', {
      expectedRevision: 0,
      operations: [{ type: 'add-geometry', geometry: v2Box }],
    });
  }
  await expectToolRejected(client, 'scene_apply', {
    expectedRevision: 0,
    operations: [{ type: 'set-node', id: 'cube', geo: { type: 'box', width: 1 } }],
  });
  await expectToolRejected(client, 'scene_apply', {
    expectedRevision: 0,
    operations: [{ type: 'set-node', id: 'cube', place: [{ kind: 'rest_on', to: 'ground' }] }],
  });
  assert.equal(recordedCalls.length, before, 'v2 recipes and ops must be rejected before dispatch under --v2 off');
});

test('--v2 off combines cleanly with --relations off', async context => {
  const { client } = await connectServer(context, { v2: false, relations: false });
  const { tools } = await client.listTools();
  const createTool = tools.find(tool => tool.name === 'scene_create');
  const nodeProps = createTool.inputSchema.properties.recipe.properties.nodes.items.properties;
  for (const field of ['relations', 'ports', 'geo', 'place', 'anchors', 'lint_ignore']) {
    assert.equal(Object.hasOwn(nodeProps, field), false, `${field} omitted when both --v2 off and --relations off`);
  }
});

test('--nbv off omits nbv from scene_capabilities and rejects NBV look/review calls before dispatch', async context => {
  const { client, recordedCalls } = await connectServer(context, { nbv: false });
  const capabilities = (await client.callTool({ name: 'scene_capabilities', arguments: {} })).structuredContent;
  assert.equal(capabilities.topics.scene.includes('nbv'), false);
  assert.equal(capabilities.topics.scene.includes('overlays'), true);

  const lookAutoError = await expectToolRejected(client, 'scene_look', { camera: 'auto' });
  assert.match(lookAutoError, /--nbv off/);
  const lookNbvError = await expectToolRejected(client, 'scene_look', { camera: { mode: 'nbv', focus: ['box'] } });
  assert.match(lookNbvError, /--nbv off/);
  const reviewError = await expectToolRejected(client, 'scene_review', { expectedRevision: 0, shots: [{ nbv: true }] });
  assert.match(reviewError, /--nbv off/);
  const reviewFocusError = await expectToolRejected(client, 'scene_review', { expectedRevision: 0, shots: [{ nbv: { focus: ['box'] } }] });
  assert.match(reviewFocusError, /--nbv off/);
  assert.equal(recordedCalls.length, 0);

  const staticLook = await client.callTool({ name: 'scene_look', arguments: { view: 'wireframe', overlays: ['grid'] } });
  assert.notEqual(staticLook.isError, true);
  assert.equal(recordedCalls[0].input.nbvEnabled, false);

  const staticReview = await client.callTool({
    name: 'scene_review',
    arguments: { expectedRevision: 0, overlays: ['axes'], shots: [{ camera: { eye: [1, 2, 3] } }] },
  });
  assert.notEqual(staticReview.isError, true);
  assert.equal(recordedCalls[1].input.nbvEnabled, false);
});

test('runMcpCli validates --v2 and --nbv values', async () => {
  await assert.rejects(runMcpCli({ argumentsValue: ['--v2', 'maybe'] }), /--v2 must be on or off/);
  await assert.rejects(runMcpCli({ argumentsValue: ['--nbv', 'nope'] }), /--nbv must be on or off/);
  await assert.rejects(runMcpCli({ argumentsValue: ['--renderer', 'webgpu'] }), /--renderer must be auto or webgl2, got "webgpu"/);
});

test('scene_look and scene_review new union schemas pass portable, openai-strict, and gemini-subset compatibility checks', async context => {
  const { client } = await connectServer(context);
  const { tools } = await client.listTools();
  const targetTools = tools.filter(tool => tool.name === 'scene_look' || tool.name === 'scene_review');
  const findings = checkToolSchemas(targetTools);

  const portableFindings = findings.filter(item => item.profile === 'portable');
  assert.deepEqual(portableFindings, []);

  const newFieldPath = /\.(camera|overlays|nbv|view)(\.|$)/;
  const geminiFindingsOnNewFields = findings.filter(
    item => item.profile === 'gemini-subset'
      && (item.tool === 'scene_look' || (item.tool === 'scene_review' && newFieldPath.test(item.path)))
      && !(item.tool === 'scene_review' && item.path.includes('.shots.items.properties.camera')),
  );
  assert.deepEqual(geminiFindingsOnNewFields, []);

  const openAiBadOnNewFields = findings.filter(
    item => item.profile === 'openai-strict'
      && (item.tool === 'scene_look' || (item.tool === 'scene_review' && (item.path.includes('.nbv') || item.path.includes('.overlays'))))
      && (item.rule === 'any-value-schema' || item.rule === 'keyword-oneOf' || item.rule === 'additional-properties-not-false'),
  );
  assert.deepEqual(openAiBadOnNewFields, []);

  for (const profile of ['gemini', 'openai-strict', 'vscode']) {
    const normalized = normalizeToolsList(targetTools, profile);
    assert.equal(normalized.length, 2);
    const normalizedLook = normalized.find(tool => tool.name === 'scene_look');
    const normalizedReview = normalized.find(tool => tool.name === 'scene_review');
    assert.ok(normalizedLook.inputSchema.properties.camera);
    assert.ok(normalizedLook.inputSchema.properties.overlays);
    assert.ok(normalizedLook.inputSchema.properties.view);
    assert.ok(normalizedReview.inputSchema.properties.overlays);
    const shotsSchema = normalizedReview.inputSchema.properties.shots.items
      ? normalizedReview.inputSchema.properties.shots
      : normalizedReview.inputSchema.properties.shots.anyOf.find(branch => branch.type === 'array');
    assert.ok(shotsSchema.items.properties.nbv);
  }
});
