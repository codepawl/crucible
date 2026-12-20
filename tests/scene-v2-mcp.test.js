import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentScene, AGENT_SCENE_CAPABILITIES, loadMeshBooleans } from '../src/agent-scene.js';
import { SCENE_V2_CAPABILITIES, CONSTRAINTS_V2_CAPABILITIES } from '../packages/scene-v2/index.mjs';

function createMockRuntime() {
  let scene;
  let calls = 0;
  const sessionId = randomUUID();
  const runtime = {
    async capabilities() {
      return {
        scene: {
          ...AGENT_SCENE_CAPABILITIES,
          sceneV2: SCENE_V2_CAPABILITIES,
          constraints: CONSTRAINTS_V2_CAPABILITIES,
        },
        phase: 'idle',
        availableIn: 'test',
      };
    },
    async create({ recipe }) {
      calls += 1;
      scene = createAgentScene(recipe);
      return { sessionId, revision: scene.revision, inspection: scene.inspect(), render: { backend: 'fake' } };
    },
    async apply({ expectedRevision, operations }) {
      calls += 1;
      scene.apply(operations, { expectedRevision });
      return { sessionId, revision: scene.revision, render: { backend: 'fake' } };
    },
    async exportRecipe() {
      return { sessionId, revision: scene.revision, recipe: scene.exportRecipe() };
    },
    async close() {},
    activeSessionId() {
      return scene ? sessionId : null;
    },
  };
  return { runtime, sessionId, calls: () => calls };
}

async function connectServer(context, { serverFactory = createAgentMcpServer, relations = true, v2 = true } = {}) {
  const harness = createMockRuntime();
  const server = serverFactory(harness.runtime, { relations, v2 });
  const client = new Client({ name: 'crucible-v2-mcp-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return { ...harness, client };
}

test('scene_create v2 Node preflight catches DiagnosticBag errors before launching runtime', async context => {
  const { client, calls } = await connectServer(context);
  const cases = [
    {
      label: 'unknown constraint target',
      expectedCode: 'UNKNOWN_REF',
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        nodes: [
          { id: 'boxA', geo: { type: 'box', size: 1 }, place: { kind: 'rest_on', to: 'missing_node' } },
        ],
      },
    },
    {
      label: 'conflicting axis claims',
      expectedCode: 'CONFLICTING_CONSTRAINTS',
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        nodes: [
          { id: 'base', geo: { type: 'plane', width: 4, depth: 4 } },
          {
            id: 'boxA',
            geo: { type: 'box', size: 0.5 },
            place: [
              { kind: 'rest_on', to: 'base' },
              { kind: 'align', to: 1, axis: 'y' },
            ],
          },
        ],
      },
    },
    {
      label: 'constraint cycle',
      expectedCode: 'CYCLIC_CONSTRAINT',
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        nodes: [
          { id: 'nodeA', geo: { type: 'box', size: 0.5 }, place: { kind: 'rest_on', to: 'nodeB' } },
          { id: 'nodeB', geo: { type: 'box', size: 0.5 }, place: { kind: 'rest_on', to: 'nodeA' } },
        ],
      },
    },
    {
      label: 'invalid v2 geo parameter (open CSG operand)',
      expectedCode: 'INVALID_PARAM',
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        nodes: [
          {
            id: 'badCsg',
            geo: {
              type: 'csg',
              operation: 'difference',
              base: { type: 'box', size: 1 },
              cutter: { type: 'plane', width: 1, depth: 1 },
            },
          },
        ],
      },
    },
  ];

  for (const scenario of cases) {
    const response = await client.callTool({ name: 'scene_create', arguments: { recipe: scenario.recipe } });
    assert.equal(response.isError, true, `${scenario.label}: must return error`);
    assert.equal(response.structuredContent?.ok, false, `${scenario.label}: structured ok=false`);
    assert.equal(response.structuredContent?.stage, 'compiler', `${scenario.label}: compiler stage`);
    assert.ok(
      response.structuredContent?.findings?.some(finding => finding.code === scenario.expectedCode),
      `${scenario.label}: expected ${scenario.expectedCode}, got ${JSON.stringify(response.structuredContent?.findings)}`,
    );
  }
  assert.equal(calls(), 0, 'runtime.create must never be called when Node v2 preflight fails');
});

test('scene_create accepts valid schemaVersion 2 recipes with meter geo, Euler rotation, anchors, and place', async context => {
  await loadMeshBooleans();
  const { client, calls } = await connectServer(context);
  const v2Recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    geometries: [
      { id: 'sharedCap', type: 'capsule', radius: 0.12, height: 0.5 },
      { id: 'arch', type: 'sweep', points: [[0, 0, 0], [0, 0.4, 0.2], [0, 0.8, 0]], radius: 0.04, kind: 'poly' },
      {
        id: 'notched',
        type: 'csg',
        operation: 'difference',
        base: { type: 'box', size: [0.6, 0.4, 0.6], bevel: 0.02 },
        cutter: { type: 'cylinder', radius: 0.15, height: 0.6 },
      },
      { id: 'posts', type: 'array', item: { type: 'box', size: [0.1, 0.4, 0.1] }, count: 2, offset: [0.5, 0, 0] },
    ],
    materials: [{ id: 'stone', color: [0.5, 0.5, 0.55], roughness: 0.7 }],
    nodes: [
      { id: 'ground', geo: { type: 'plane', width: 6, depth: 6 }, material: 'stone' },
      {
        id: 'plinth',
        geo: { type: 'box', size: [1.6, 0.4, 1.2], bevel: 0.02 },
        rotation: [0, 15, 0],
        anchors: { socket: { position: [0, 0.2, 0], normal: [0, 1, 0] } },
        place: { kind: 'rest_on', to: 'ground' },
        lint_ignore: ['FLOATING_PART'],
      },
      {
        id: 'cap',
        geometry: 'sharedCap',
        place: [
          { kind: 'attach', to: 'plinth', from: 'bottom', at: 'socket' },
          { kind: 'offset', by: [0.1, 0, 0], space: 'world' },
          { kind: 'rotate', by: [0, 30, 0], space: 'local' },
          { kind: 'keep_inside', to: 'plinth', margin: [0.05, 0, 0.05], axes: ['x', 'z'] },
        ],
      },
      {
        id: 'marker',
        geometry: 'notched',
        place: [
          { kind: 'rest_on', to: 'plinth' },
          { kind: 'align', to: 'plinth', axis: 'z', at: 'center' },
          { kind: 'clear_of', to: 'cap', gap: 0.05, mode: '2d', pushAxis: '+x' },
        ],
      },
    ],
  };

  const created = await client.callTool({ name: 'scene_create', arguments: { recipe: v2Recipe } });
  assert.equal(created.isError, undefined, created.content?.[0]?.text);
  assert.equal(calls(), 1);

  const exported = await client.callTool({ name: 'scene_export_recipe', arguments: {} });
  assert.equal(exported.structuredContent.recipe.schemaVersion, 2);
});

test('inline cubic sweep controls survive scene_create, scene_apply and recipe export', async context => {
  const { client, sessionId, calls } = await connectServer(context);
  const arch = height => ({
    type: 'sweep', kind: 'bezier', radius: 0.05,
    points: [{ position: [0, 0, 0], handleOut: [0, height, 0] }, { position: [1, 0, 0], handleIn: [1, height, 0] }],
  });
  const recipe = { format: 'crucible.scene', schemaVersion: 2, nodes: [{ id: 'grip', geo: arch(1) }] };
  const created = await client.callTool({ name: 'scene_create', arguments: { recipe } });
  assert.equal(created.isError, undefined, created.content?.[0]?.text);
  const checkArch = async height => {
    const exported = await client.callTool({ name: 'scene_export_recipe', arguments: { sessionId } });
    const snapshot = exported.structuredContent.recipe;
    assert.deepEqual(snapshot.nodes[0].geo.points, arch(height).points);
    const { positions } = createAgentScene(snapshot).parts[0].geometry;
    const top = Math.max(...positions.filter((value, index) => index % 3 === 1));
    assert.ok(Math.abs(top - (0.75 * height + 0.05)) < 1e-5, 'the tube must follow a single cubic span');
  };
  await checkArch(1);
  const edit = geo => client.callTool({
    name: 'scene_apply',
    arguments: { sessionId, expectedRevision: 0, operations: [{ type: 'set-node', id: 'grip', geo }] },
  });
  const invalid = arch(2);
  invalid.points[1].handleIn = [0, 1];
  assert.equal((await edit(invalid)).isError, true);
  assert.equal(calls(), 1, 'reject malformed handles before runtime.apply');
  const applied = await edit(arch(2));
  assert.equal(applied.isError, undefined, applied.content?.[0]?.text);
  await checkArch(2);
});

test('scene_apply validates v2 operations in Node via validateV2OperationFields', async context => {
  const { client, sessionId, calls } = await connectServer(context);
  await client.callTool({
    name: 'scene_create',
    arguments: {
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        nodes: [
          { id: 'floor', geo: { type: 'plane', width: 4, depth: 4 } },
          { id: 'crate', geo: { type: 'box', size: 0.5 }, place: { kind: 'rest_on', to: 'floor' } },
        ],
      },
    },
  });
  const callsAfterCreate = calls();

  const invalidCases = [
    [{ type: 'set-node', id: 'crate', place: { kind: 'unknown_kind', to: 'floor' } }],
    [{ type: 'set-node', id: 'crate', anchors: { bad: { normal: [0, 1, 0] } } }],
    [{ type: 'add-node', node: { id: 'extra', geo: { type: 'capsule', radius: 0.5, height: 0.5 } } }],
    [{ type: 'add-geometry', geometry: { id: 'badCap', type: 'capsule', radius: 0.4, height: 0.5 } }],
    [{ type: 'set-node', id: 'crate', rotation: [0, 0, 0, 0] }],
  ];

  for (const operations of invalidCases) {
    const failed = await client.callTool({
      name: 'scene_apply',
      arguments: { sessionId, expectedRevision: 0, operations },
    });
    assert.equal(failed.isError, true, `expected error for ${JSON.stringify(operations)}`);
    assert.equal(failed.structuredContent?.ok, false);
    assert.ok(failed.structuredContent?.findings?.length >= 1);
  }
  assert.equal(calls(), callsAfterCreate, 'invalid v2 ops must fail before runtime.apply');

  const validApplied = await client.callTool({
    name: 'scene_apply',
    arguments: {
      sessionId,
      expectedRevision: 0,
      operations: [
        { type: 'add-geometry', geometry: { id: 'pill', type: 'capsule', radius: 0.1, height: 0.5 } },
        { type: 'add-node', node: { id: 'peg', geometry: 'pill', rotation: [0, 45, 0], place: { kind: 'rest_on', to: 'crate' } } },
        { type: 'set-node', id: 'crate', place: [] },
      ],
    },
  });
  assert.equal(validApplied.isError, undefined, validApplied.content?.[0]?.text);
  assert.equal(calls(), callsAfterCreate + 1);
});

test('relations off strips place, anchors, and constraints advice alongside relations and ports', async context => {
  const defaultHarness = await connectServer(context, { relations: true });
  const offHarness = await connectServer(context, { relations: false });

  for (const toolName of ['scene_create', 'scene_apply']) {
    const onSchema = JSON.stringify((await defaultHarness.client.listTools()).tools.find(tool => tool.name === toolName).inputSchema);
    const offSchema = JSON.stringify((await offHarness.client.listTools()).tools.find(tool => tool.name === toolName).inputSchema);
    for (const field of ['"relations"', '"ports"', '"place"', '"anchors"']) {
      assert.ok(onSchema.includes(field), `${toolName} includes ${field} by default`);
      assert.ok(!offSchema.includes(field), `${toolName} omits ${field} when --relations off`);
    }
  }

  const onTopics = (await defaultHarness.client.callTool({ name: 'scene_capabilities', arguments: {} })).structuredContent.topics.scene;
  const offTopics = (await offHarness.client.callTool({ name: 'scene_capabilities', arguments: {} })).structuredContent.topics.scene;
  assert.ok(onTopics.includes('relations') && onTopics.includes('constraints'));
  assert.ok(!offTopics.includes('relations') && !offTopics.includes('constraints'));
});

test('scene_capabilities exposes sceneV2, constraints, aliases, and v2 geometry branches', async context => {
  const { client } = await connectServer(context);
  const index = (await client.callTool({ name: 'scene_capabilities', arguments: {} })).structuredContent;
  assert.equal(index.schemaVersion, 2);
  assert.ok(index.topics.scene.includes('sceneV2'));
  assert.ok(index.topics.scene.includes('constraints'));

  const v1Only = await connectServer(context, { v2: false });
  const v1Index = (await v1Only.client.callTool({ name: 'scene_capabilities', arguments: {} })).structuredContent;
  assert.equal(v1Index.schemaVersion, 1);

  const v2Topic = (await client.callTool({ name: 'scene_capabilities', arguments: { topic: 'sceneV2' } })).structuredContent;
  assert.equal(v2Topic.topic, 'sceneV2');
  assert.equal(v2Topic.value.schemaVersion, 2);
  assert.ok(v2Topic.value.geoTypes.capsule);
  assert.ok(v2Topic.value.geoTypes.sweep);
  assert.ok(v2Topic.value.geoTypes.csg);
  assert.ok(v2Topic.value.geoTypes.array);

  const constraintsTopic = (await client.callTool({ name: 'scene_capabilities', arguments: { topic: 'constraints' } })).structuredContent;
  assert.equal(constraintsTopic.topic, 'constraints');
  assert.ok(constraintsTopic.value.kinds.rest_on);
  assert.ok(constraintsTopic.value.kinds.attach);
  assert.ok(constraintsTopic.value.kinds.align);
  assert.ok(constraintsTopic.value.kinds.keep_inside);
  assert.ok(constraintsTopic.value.kinds.clear_of);
  assert.ok(constraintsTopic.value.kinds.offset);
  assert.ok(constraintsTopic.value.kinds.rotate);

  const aliasV2 = (await client.callTool({ name: 'scene_capabilities', arguments: { topic: 'v2' } })).structuredContent;
  assert.equal(aliasV2.topic, 'sceneV2');

  const geometriesTopic = (await client.callTool({ name: 'scene_capabilities', arguments: { topic: 'geometries' } })).structuredContent;
  for (const branch of ['capsule', 'sweep', 'csg', 'array']) {
    assert.ok(geometriesTopic.fields.branches[branch], `geometries topic includes ${branch}`);
  }
});

test('built build/mcp/server.mjs is standalone without scene engine markers and runs v2 preflight', async context => {
  const serverPath = resolve(import.meta.dirname, '..', 'build', 'mcp', 'server.mjs');
  assert.ok(existsSync(serverPath), 'build/mcp/server.mjs must exist after node scripts/build-mcp.mjs');
  const bundledCode = readFileSync(serverPath, 'utf8');
  for (const forbidden of ['ExtrudeGeometry', 'extrudeFaceRegion', 'createAgentScene']) {
    assert.ok(!bundledCode.includes(forbidden), `build/mcp/server.mjs must not contain ${forbidden}`);
  }
  const bundled = await import(pathToFileURL(serverPath).href);
  assert.equal(typeof bundled.createAgentMcpServer, 'function');
  assert.equal(typeof bundled.runMcpCli, 'function');
  assert.equal(typeof bundled.runCheckUpdateCli, 'function');

  const { client, calls } = await connectServer(context, { serverFactory: bundled.createAgentMcpServer });
  const response = await client.callTool({
    name: 'scene_create',
    arguments: {
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        nodes: [{ id: 'bad', geo: { type: 'box', size: 1 }, place: { kind: 'attach', to: 'missing' } }],
      },
    },
  });
  assert.equal(response.isError, true);
  assert.equal(response.structuredContent?.findings?.[0]?.code, 'UNKNOWN_REF');
  assert.equal(calls(), 0);
});

test('scene_apply allows schemaVersion 1 add-geometry tolerances and set-node null clears', async context => {
  const { client, sessionId, calls } = await connectServer(context);
  const created = await client.callTool({
    name: 'scene_create',
    arguments: {
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 1,
        geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
        materials: [{ id: 'plain', color: [0.5, 0.5, 0.5] }],
        nodes: [{ id: 'item', geometry: 'cube', material: 'plain' }],
      },
    },
  });
  assert.equal(created.isError, undefined, created.content?.[0]?.text);
  const callsAfterCreate = calls();

  const v1Added = await client.callTool({
    name: 'scene_apply',
    arguments: {
      sessionId,
      expectedRevision: 0,
      operations: [
        { type: 'add-geometry', geometry: { id: 'roundedBox', type: 'box', bevel: 0.5 } },
        { type: 'add-geometry', geometry: { id: 'ringDisc', type: 'circle', innerRadius: 0.6 } },
        { type: 'add-geometry', geometry: { id: 'thickTorus', type: 'torus', tubeRadius: 0.6 } },
      ],
    },
  });
  assert.equal(v1Added.isError, undefined, v1Added.content?.[0]?.text);
  assert.equal(calls(), callsAfterCreate + 1);

  const v2Created = await client.callTool({
    name: 'scene_create',
    arguments: {
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        geometries: [{ id: 'sharedBox', type: 'box', size: 0.4 }],
        nodes: [
          {
            id: 'widget',
            geo: { type: 'box', size: 0.4 },
            anchors: { hook: { position: [0, 0.2, 0], normal: [0, 1, 0] } },
            lint_ignore: ['FLOATING_PART'],
          },
          {
            id: 'holder',
            anchors: { hook: { position: [0, 0.2, 0], normal: [0, 1, 0] } },
            lint_ignore: ['FLOATING_PART'],
          },
        ],
      },
    },
  });
  assert.equal(v2Created.isError, undefined, v2Created.content?.[0]?.text);
  const callsAfterV2Create = calls();

  const cleared = await client.callTool({
    name: 'scene_apply',
    arguments: {
      sessionId,
      expectedRevision: 0,
      operations: [
        { type: 'set-node', id: 'holder', geo: null, geometry: null, anchors: null, lint_ignore: null },
        { type: 'set-node', id: 'widget', geo: null, geometry: 'sharedBox', anchors: null, lint_ignore: null },
      ],
    },
  });
  assert.equal(cleared.isError, undefined, cleared.content?.[0]?.text);
  assert.equal(calls(), callsAfterV2Create + 1);
});
