import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentScene, AGENT_SCENE_CAPABILITIES } from '../src/agent-scene.js';
import { SCULPT_STROKE_TYPES } from '../src/mesh-operations.js';
import { SURFACE_BRUSH_TYPES } from '../src/sculpt-brush-hooks.js';
import { SCULPT_FILTER_NAMES } from '../src/sculpt-filters.js';
import { MASK_OP_NAMES } from '../src/sculpt-mask-ops.js';

// #3901: an agent reaches every sculpt stroke type and every whole-mesh filter. The recipe checks run in clean child
// processes because the test script preloads every agent scene module, which would hide a module that never loads.

const SESSION_ID = '3f1c2a64-9d7e-4b1a-8c55-2a6f0e9d1b77';
const STROKE_BASE = { center: [0, 1, 0], radius: 1, strength: 0.3 };
const STROKE_EXTRAS = {
  displace: { direction: [0, 1, 0] },
  grab: { delta: [0, 0.1, 0] },
  clayThumb: { delta: [0.1, 0, 0] },
  color: { color: [0.9, 0.2, 0.1] },
  boundary: { mode: 'bend' },
};
const ALL_STROKES = [...SCULPT_STROKE_TYPES, ...SURFACE_BRUSH_TYPES].map(type => ({ type, ...STROKE_BASE, ...STROKE_EXTRAS[type] }));
const ALL_FILTERS = SCULPT_FILTER_NAMES.map(filter => ({ filter, strength: 0.3, iterations: 2 }));
// Mask operations, hide entries and dynamic detail (#3901): sharpen_mask is the only mask operation that takes a strength.
const MASK_AND_HIDE_ENTRIES = [
  ...MASK_OP_NAMES.map(filter => ({ filter, iterations: 2, ...(filter === 'sharpen_mask' ? { strength: 0.5 } : {}) })),
  { filter: 'hide', maskAbove: 0.5 },
  { filter: 'show_all' },
  { filter: 'detail', center: [0, 1, 0], radius: 1, size: 0.2, collapse: true },
  { filter: 'cloth', mode: 'gravity', axis: [0, -1, 0], strength: 0.3, iterations: 2 },
];

function meshRecipe(strokes) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'm', type: 'mesh', base: { type: 'box' }, edits: [{ op: 'subdivide', levels: 1 }, { op: 'sculpt', strokes }] }],
    materials: [{ id: 'blue', color: [0.1, 0.3, 0.8] }],
    nodes: [{ id: 'n', geometry: 'm', material: 'blue' }],
  };
}

function buildInCleanProcess(strokes) {
  const source = `
    import { createAgentScene, loadAgentSceneModules } from './src/agent-scene.js';
    const recipe = ${JSON.stringify(meshRecipe(strokes))};
    await loadAgentSceneModules(recipe);
    const scene = createAgentScene(recipe);
    console.log(JSON.stringify({ edits: scene.inspectMeshes({ geometries: ['m'] }).meshes[0].edits.length }));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr.split('\n').find(line => /Error/.test(line)) ?? result.stderr.slice(-400));
  return JSON.parse(result.stdout);
}

for (const entry of ALL_FILTERS) {
  test(`a scene_create recipe runs the ${entry.filter} sculpt filter after its on-demand mesh load`, () => {
    assert.equal(buildInCleanProcess([entry]).edits, 2);
  });
}

for (const entry of MASK_AND_HIDE_ENTRIES) {
  test(`a scene_create recipe runs the ${entry.filter} sculpt entry after its on-demand mesh load`, () => {
    assert.equal(buildInCleanProcess([{ type: 'mask', ...STROKE_BASE }, entry]).edits, 2);
  });
}

test('a scene_create recipe mixes every filter with brush strokes after its on-demand mesh load', () => {
  assert.equal(buildInCleanProcess([{ ...STROKE_BASE, type: 'inflate' }, ...ALL_FILTERS]).edits, 2);
});

for (const stroke of ALL_STROKES) {
  test(`a scene_create recipe builds a ${stroke.type} stroke after its on-demand mesh load`, () => {
    assert.equal(buildInCleanProcess([stroke]).edits, 2);
  });
}

async function connect(context) {
  let scene;
  const runtime = {
    async capabilities() { return { scene: AGENT_SCENE_CAPABILITIES, phase: 'idle', availableIn: 'test' }; },
    async create({ recipe }) {
      scene = createAgentScene(recipe);
      return { sessionId: SESSION_ID, revision: scene.revision, render: { backend: 'fake' } };
    },
    async editMesh({ expectedRevision, geometry, edits, replace }) {
      scene.apply([{ type: 'edit-mesh', geometry, edits, ...(replace === undefined ? {} : { replace }) }], { expectedRevision });
      return { sessionId: SESSION_ID, revision: scene.revision, mesh: scene.inspectMeshes({ geometries: [geometry] }).meshes[0] };
    },
    async apply({ expectedRevision, operations }) {
      scene.apply(operations, { expectedRevision });
      return { sessionId: SESSION_ID, revision: scene.revision, render: { backend: 'fake' } };
    },
    async close() {},
    activeSessionId() { return scene ? SESSION_ID : null; },
  };
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'agent-sculpt-reach-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

test('the mesh_edit tool schema accepts every stroke type, filter, mask operation and hide entry the library registers', async context => {
  const client = await connect(context);
  const created = await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe([{ ...STROKE_BASE, type: 'inflate' }]) } });
  assert.equal(created.isError, undefined, created.content?.[0]?.text);
  const refused = [];
  let revision = 0;
  for (const entry of [...ALL_STROKES, ...ALL_FILTERS, ...MASK_AND_HIDE_ENTRIES]) {
    const result = await client.callTool({ name: 'mesh_edit', arguments: { sessionId: SESSION_ID, expectedRevision: revision, geometry: 'm', edits: [{ op: 'sculpt', strokes: [entry] }], replace: true } });
    if (result.isError) refused.push(`${entry.type ?? entry.filter}: ${result.content?.[0]?.text?.slice(0, 120)}`);
    else revision = result.structuredContent.revision;
  }
  assert.deepEqual(refused, []);
});

test('the scene_create tool schema accepts a recipe that uses every filter', async context => {
  const client = await connect(context);
  const created = await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe(ALL_FILTERS) } });
  assert.equal(created.isError, undefined, created.content?.[0]?.text);
});
