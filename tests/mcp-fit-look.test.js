import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { previewHarness } from './support/preview-harness.mjs';

async function connect(context, runtime) {
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'fit-look-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

const validArguments = () => ({
  shots: [{ id: 'coast', camera: { eye: [0, 2, 8], target: [0, 1, 0], fov: 45 } }],
  regions: [{ label: 'high sky', shot: 'coast', rect: [0.3, 0.02, 0.7, 0.15], lab: [0.72, -0.03, -0.08] }],
  free: [{ parameter: 'keyIntensity', min: 0.5, max: 3 }],
});

test('scene_fit_look passes the scene id and the arguments to the runtime and returns its result as JSON', async context => {
  const calls = [];
  const client = await connect(context, {
    activeSessionId: () => 'scene-1',
    async close() {},
    async fitLook(input) {
      calls.push(input);
      return { sessionId: input.sessionId, revision: 12, operations: [] };
    },
  });
  const result = await client.callTool({ name: 'scene_fit_look', arguments: validArguments() });
  assert.equal(result.isError, undefined);
  assert.equal(calls[0].sessionId, 'scene-1');
  assert.equal(calls[0].free[0].parameter, 'keyIntensity');
  assert.equal(JSON.parse(result.content[0].text).revision, 12);
});

test('scene_fit_look rejects unbounded counts, unknown parameters and extra fields before the runtime runs', async context => {
  let runs = 0;
  const client = await connect(context, { activeSessionId: () => 'scene-1', async close() {}, async fitLook() { runs += 1; return {}; } });
  const region = validArguments().regions[0];
  const rejects = [
    { shots: [] },
    { shots: Array.from({ length: 5 }, (_, index) => ({ id: `shot ${index}` })) },
    { regions: Array.from({ length: 33 }, (_, index) => ({ ...region, label: `region ${index}` })) },
    { regions: [{ ...region, rect: [0, 0, 1] }] },
    { regions: [{ ...region, imagePath: 'C:/reference.png' }] },
    { regions: [{ ...region, imageUrl: 'https://example.com/reference.png' }] },
    { parameters: [] },
    { parameters: [{ name: 'sunAngle' }] },
    { parameters: Array.from({ length: 9 }, () => ({ name: 'keyIntensity' })) },
    { maxIterations: 9 },
    { width: 1024 },
    { code: 'alert(1)' },
  ];
  for (const override of rejects) {
    const rejected = await client.callTool({ name: 'scene_fit_look', arguments: { ...validArguments(), ...override } }).catch(error => ({ isError: true, message: error.message }));
    assert.equal(rejected.isError, true, JSON.stringify(override).slice(0, 80));
  }
  assert.equal(runs, 0);
});

const physicalSkyRecipe = () => ({ format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }], materials: [{ id: 'paint', color: [0.4, 0.5, 0.6] }],
  nodes: [{ id: 'cube', geometry: 'cube', material: 'paint' }],
  environment: { sky: { type: 'physical', sunElevation: 20 } }, effects: { exposure: 1 } });

const candidateOperations = index => [
  { type: 'set-camera', eye: [0, 3, 9], target: [0, 1, 0], fov: 40 },
  { type: 'set-environment', environment: { keyIntensity: 1 + index / 10, sky: { type: 'physical', sunElevation: 12 } } },
  { type: 'set-effects', effects: { exposure: 1.4 } },
];

function openFitScene(sessionId) {
  const { preview } = previewHarness();
  preview.create({ recipe: physicalSkyRecipe(), sessionId, backend: 'cpu', memoryBudgetMiB: 192 });
  return preview;
}

test('probe frames are drawn on a scratch copy: the scene keeps its revision and recipe', async () => {
  const sessionId = 'fit';
  const preview = openFitScene(sessionId);
  const before = preview.exportRecipe({ sessionId });
  preview.fitLookBegin({ sessionId });
  const frames = Array.from({ length: 12 }, (_, index) => preview.fitLookFrame({ sessionId, operations: candidateOperations(index) }));
  assert.equal((await frames[0]).mimeType, 'image/png');
  preview.fitLookEnd({ sessionId });
  assert.deepEqual(preview.exportRecipe({ sessionId }), before, 'same revision and same recipe');
});

test('a fit longer than the revision history leaves the kept revisions restorable', () => {
  const sessionId = 'fit-history';
  const preview = openFitScene(sessionId);
  const edit = exposure => preview.apply({ sessionId, operations: [{ type: 'set-effects', effects: { exposure } }], expectedRevision: preview.exportRecipe({ sessionId }).revision });
  const first = edit(1.1).revision;
  edit(1.2);
  edit(1.3);
  const head = edit(1.4).revision;
  preview.fitLookBegin({ sessionId });
  for (let index = 0; index < 30; index += 1) preview.fitLookFrame({ sessionId, operations: candidateOperations(index) });
  preview.fitLookEnd({ sessionId });
  assert.equal(preview.exportRecipe({ sessionId }).revision, head, 'the caller expectedRevision is still current');
  preview.restore({ sessionId, revision: first, expectedRevision: head });
  assert.equal(preview.exportRecipe({ sessionId }).recipe.effects.exposure, 1.1, 'the oldest kept revision is still there');
});

test('applying the returned operations after a fit commits exactly once', () => {
  const sessionId = 'fit-apply';
  const preview = openFitScene(sessionId);
  const before = preview.exportRecipe({ sessionId }).revision;
  preview.fitLookBegin({ sessionId });
  for (let index = 0; index < 10; index += 1) preview.fitLookFrame({ sessionId, operations: candidateOperations(index) });
  preview.fitLookEnd({ sessionId });
  const applied = preview.apply({ sessionId, operations: candidateOperations(3), expectedRevision: before });
  assert.equal(applied.revision, before + 1);
});

test('fitLookEnd is safe to call twice and a frame outside a fit is refused', () => {
  const sessionId = 'fit-guard';
  const preview = openFitScene(sessionId);
  assert.throws(() => preview.fitLookFrame({ sessionId, operations: candidateOperations(0) }), /fitLookBegin/);
  const before = preview.exportRecipe({ sessionId });
  preview.fitLookBegin({ sessionId });
  preview.fitLookFrame({ sessionId, operations: candidateOperations(1) });
  preview.fitLookBegin({ sessionId });
  assert.equal(preview.fitLookEnd({ sessionId }).restored, true, 'a run that never ended is swapped back by the next one');
  assert.equal(preview.fitLookEnd({ sessionId }).restored, false);
  assert.deepEqual(preview.exportRecipe({ sessionId }), before);
});

test('the scratch copy is drawn at the motion time of the scene and the scene is drawn again after the fit', () => {
  const sessionId = 'fit-motion';
  const { preview, renders } = previewHarness();
  const recipe = { ...physicalSkyRecipe(), camera: { eye: [10, 5, 10], target: [0, 2, 0], fov: 40 },
    motion: { duration: 4, tracks: [{ kind: 'camera', property: 'eye', keyframes: [{ time: 0, value: [10, 5, 10] }, { time: 4, value: [-10, 5, 10] }] }] } };
  preview.create({ recipe, sessionId, backend: 'cpu', memoryBudgetMiB: 192 });
  preview.frame({ sessionId, motionTime: 2 });
  const liveEye = Array.from(renders.at(-1).camera.eye);
  preview.fitLookBegin({ sessionId });
  preview.fitLookFrame({ sessionId, operations: [{ type: 'set-effects', effects: { exposure: 1.2 } }] });
  assert.deepEqual(Array.from(renders.at(-1).camera.eye), liveEye, 'the probe uses the pose the scene was left at');
  preview.fitLookEnd({ sessionId });
  preview.frame({ sessionId, motionTime: 2 });
  assert.deepEqual(Array.from(renders.at(-1).camera.eye), liveEye);
});

test('the preview refuses a candidate look that the scene rejects, and the scene stays as it was', () => {
  const sessionId = 'fit-bad';
  const preview = openFitScene(sessionId);
  const before = preview.exportRecipe({ sessionId });
  preview.fitLookBegin({ sessionId });
  assert.throws(() => preview.fitLookFrame({ sessionId, operations: [{ type: 'set-effects', effects: { exposure: -4 } }] }));
  preview.fitLookEnd({ sessionId });
  assert.deepEqual(preview.exportRecipe({ sessionId }), before);
});

test('a fit whose end never landed leaves no scratch scene behind for the next inspect, look or edit', () => {
  const sessionId = 'fit-missing-end';
  const { preview, renders } = previewHarness();
  preview.create({ recipe: { ...physicalSkyRecipe(), camera: { eye: [10, 5, 10], target: [0, 2, 0], fov: 40 } }, sessionId, backend: 'cpu', memoryBudgetMiB: 192 });
  preview.frame({ sessionId });
  const liveEye = Array.from(renders.at(-1).camera.eye);
  const before = preview.exportRecipe({ sessionId });
  preview.fitLookBegin({ sessionId });
  preview.fitLookFrame({ sessionId, operations: candidateOperations(1) });
  assert.notDeepEqual(Array.from(renders.at(-1).camera.eye), liveEye, 'the probe moved the eye on the scratch copy');
  assert.equal(preview.inspect({ sessionId }).revision, before.revision, 'inspect reports the live revision, not the probe one');
  preview.fitLookBegin({ sessionId });
  preview.fitLookFrame({ sessionId, operations: candidateOperations(1) });
  preview.frame({ sessionId });
  assert.deepEqual(Array.from(renders.at(-1).camera.eye), liveEye, 'the next look draws the live scene');
  preview.fitLookBegin({ sessionId });
  preview.fitLookFrame({ sessionId, operations: candidateOperations(1) });
  const applied = preview.apply({ sessionId, operations: [{ type: 'set-effects', effects: { exposure: 1.5 } }], expectedRevision: before.revision });
  assert.equal(applied.revision, before.revision + 1, 'an edit lands on the live scene at the live revision');
  assert.equal(preview.fitLookEnd({ sessionId }).restored, false, 'nothing is left to restore');
});
