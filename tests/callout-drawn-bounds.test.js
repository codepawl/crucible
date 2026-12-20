import './support/load-agent-scene-modules.mjs';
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
import { createAgentScene } from '../src/agent-scene.js';
import { createCalloutCentres } from '../src/film-overlays.js';
import { drawnBoundsOf } from '../src/posed-bounds.js';
import { decodePngPixels } from './support/png-pixels.mjs';

// A callout on a node aims at the mesh as drawn: a skinned or morphed part follows its pose, a rigid one keeps its bounds (#4414).

const SIDE = 96;
const BENT_SECONDS = 1;
const OVERLAY = { type: 'callout', text: 'Bar', start: 0 };

function zRotation(degrees) {
  const half = degrees * Math.PI / 360;
  return [0, 0, Math.sin(half), Math.cos(half)];
}

function recipeWith(overlayTarget, overlayNode) {
  const overlays = overlayTarget === undefined ? [] : [{ ...OVERLAY, target: overlayTarget }, ...(overlayNode ? [{ ...OVERLAY, text: 'Crate', target: overlayNode }] : [])];
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'block', type: 'mesh', base: { type: 'box', bevel: 0 }, stack: [{ op: 'subdivide', levels: 3 }] },
      { id: 'cube', type: 'box', bevel: 0 },
    ],
    materials: [{ id: 'cloth', color: [0.55, 0.5, 0.45] }, { id: 'red', color: [0.9, 0.1, 0.1] }],
    armatures: [{ id: 'rig', bones: [
      { name: 'root', parent: null, head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'tip', parent: 'root', head: [0, 1, 0], tail: [0, 2, 0] },
    ] }],
    nodes: [
      { id: 'bar', geometry: 'block', material: 'cloth', skin: { armature: 'rig' }, translation: [0, 1, 0], scale: [0.2 / 0.8492, 2 / 0.8492, 0.2 / 0.8492] },
      { id: 'crate', geometry: 'cube', material: 'red', translation: [-1.6, 0.4, 0], scale: [0.8, 0.8, 0.8] },
    ],
    camera: { eye: [0, 1.2, 7], target: [0, 1, 0], fov: 45 },
    motion: { duration: 2, tracks: [{ kind: 'node', id: 'tip', property: 'rotation', interpolation: 'SMOOTH', keyframes: [{ time: 0, value: zRotation(0) }, { time: 1, value: zRotation(90) }] }] },
    timeline: { shots: [
      { name: 'rest', duration: BENT_SECONDS, motionStart: 0, ...(overlays.length ? { overlays } : {}) },
      { name: 'bent', duration: BENT_SECONDS, motionStart: 1, ...(overlays.length ? { overlays } : {}) },
    ] },
  };
}

const centreOf = bounds => [0, 1, 2].map(axis => (bounds.min[axis] + bounds.max[axis]) / 2);

test('a skinned part is measured in its drawn pose, a rigid part keeps its scene bounds', () => {
  const scene = createAgentScene(recipeWith());
  const names = new Set(['bar', 'crate']);
  const restBar = drawnBoundsOf(scene, names).find(bounds => bounds.name === 'bar');
  assert.ok(Math.abs(centreOf(restBar)[0]) < 0.02, 'unbent bar is centred on x = 0');
  scene.sampleMotion(1);
  const drawn = drawnBoundsOf(scene, names);
  const bentBar = drawn.find(bounds => bounds.name === 'bar');
  assert.ok(centreOf(bentBar)[0] < -0.3, `bent bar centre follows the swing, got ${centreOf(bentBar)[0]}`);
  assert.ok(centreOf(scene.worldBounds().find(bounds => bounds.name === 'bar'))[0] > -0.02, 'the scene bounds still report the rest pose');
  assert.deepEqual(drawn.find(bounds => bounds.name === 'crate'), scene.worldBounds().find(bounds => bounds.name === 'crate'));
});

test('contact inspection follows a skinned bar without publishing the scratch pose', () => {
  const scene = createAgentScene(recipeWith());
  const pair = { from: 'bar', to: 'crate', relation: 'touch' };
  const sample = frame => scene.inspect({ measure: { kind: 'contacts', fps: 1, startFrame: frame, endFrame: frame, pairs: [pair] } }).measure.pairs[0];
  const palette = scene.parts[0].skin.jointMatrices.slice();
  const rest = sample(0);
  const bent = sample(1);
  assert.equal(bent.checked, 1);
  assert.ok(bent.maxDeviation < rest.maxDeviation);
  assert.deepEqual(scene.parts[0].skin.jointMatrices, palette);
});

test('a morphed part is measured with its current shape key weights', () => {
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'face', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 2 }, shapeKeys: [{ name: 'lift', offsets: [{ select: { tag: 'top' }, offset: [0, 0.5, 0] }] }] }],
    materials: [{ id: 'paint' }],
    nodes: [{ id: 'head', geometry: 'face', material: 'paint' }],
  };
  const scene = createAgentScene(recipe);
  const names = new Set(['head']);
  const resting = drawnBoundsOf(scene, names)[0];
  scene.parts.find(part => part.name === 'head').morph.weights[0] = 1;
  const lifted = drawnBoundsOf(scene, names)[0];
  assert.ok(lifted.max[1] - resting.max[1] > 0.4, `the lifted top is higher, ${resting.max[1]} to ${lifted.max[1]}`);
  assert.equal(lifted.min[1], resting.min[1]);
});

test('a group of a rigid and a skinned part unions the scene bounds with the drawn pose, and a hidden skinned part has none', () => {
  const recipe = recipeWith();
  const scene = createAgentScene(recipe);
  scene.sampleMotion(1);
  const names = new Set(['bar', 'crate']);
  const drawn = drawnBoundsOf(scene, names);
  const centreOfNode = createCalloutCentres({ nodes: [{ id: 'group' }, { id: 'bar', parent: 'group' }, { id: 'crate', parent: 'group' }], targets: ['group'], measureParts: () => drawn });
  const bar = drawn.find(bounds => bounds.name === 'bar');
  const crate = drawn.find(bounds => bounds.name === 'crate');
  assert.ok(Math.abs(crate.min[0] - (-2)) < 0.02, 'the rigid crate keeps its bounds');
  const expectedMinX = Math.min(bar.min[0], crate.min[0]);
  const expectedMaxX = Math.max(bar.max[0], crate.max[0]);
  assert.ok(Math.abs(centreOfNode('group')[0] - (expectedMinX + expectedMaxX) / 2) < 1e-6);

  const hiddenScene = createAgentScene({ ...recipe, nodes: recipe.nodes.map(node => (node.id === 'bar' ? { ...node, visible: false } : node)) });
  assert.equal(drawnBoundsOf(hiddenScene, names).some(bounds => bounds.name === 'bar'), false);
});

test('a frame measures once for every callout, and a frame of world points never measures', () => {
  const nodes = [{ id: 'group' }, { id: 'inner', parent: 'group' }, { id: 'other' }];
  const bounds = [{ name: 'inner', min: [0, 0, 0], max: [2, 2, 2] }, { name: 'other', min: [4, 0, 0], max: [6, 2, 2] }];
  const requested = [];
  const measureParts = names => {
    requested.push([...names].sort());
    return bounds.filter(entry => names.has(entry.name));
  };
  const targets = ['group', 'other', [0, 1, 2]];
  const centreOfNode = createCalloutCentres({ nodes, targets, measureParts });
  assert.deepEqual(centreOfNode('group'), [1, 1, 1]);
  assert.deepEqual(centreOfNode('other'), [5, 1, 1]);
  assert.equal(centreOfNode('missing'), null);
  assert.equal(requested.length, 1, 'worldBounds runs once per frame, not once per callout');
  assert.deepEqual(requested[0], ['group', 'inner', 'other']);
  createCalloutCentres({ nodes, targets: [[0, 1, 2]], measureParts });
  assert.equal(requested.length, 1);
});

let directory;
let session;

async function server() {
  if (session) return session;
  directory = await mkdtemp(join(tmpdir(), 'crucible-callout-'));
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 192, jobs: join(directory, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'callout-test', version: '1' });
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
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 180000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result.structuredContent;
}

async function render(recipe, start) {
  const { client } = await server();
  const created = await call(client, 'scene_create', { recipe });
  const submitted = await call(client, 'scene_render_submit', { sessionId: created.sessionId, expectedRevision: created.revision ?? 0, settings: { kind: 'image', width: SIDE, height: SIDE, timeline: { start } } });
  for (let attempt = 0; attempt < 1800; attempt++) {
    const record = await call(client, 'scene_render_status', { jobId: submitted.jobId });
    if (record.state === 'completed') break;
    assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
    await delay(100);
  }
  const result = await call(client, 'scene_render_result', { jobId: submitted.jobId });
  const picture = decodePngPixels(await readFile(result.artifacts[0].path));
  await call(client, 'scene_dispose', { sessionId: created.sessionId });
  return picture;
}

function differingPixels(first, second) {
  let count = 0;
  for (let offset = 0; offset < first.data.length; offset += 4) {
    if (first.data[offset] !== second.data[offset] || first.data[offset + 1] !== second.data[offset + 1] || first.data[offset + 2] !== second.data[offset + 2]) count++;
  }
  return count;
}

test('through MCP, a callout on a bent skinned bar lands where its drawn pose is, and a rigid callout is unchanged', async () => {
  const scene = createAgentScene(recipeWith());
  const names = new Set(['bar', 'crate']);
  const restBounds = drawnBoundsOf(scene, names);
  scene.sampleMotion(1);
  const bentBounds = drawnBoundsOf(scene, names);
  const pointAt = (bounds, name) => centreOf(bounds.find(entry => entry.name === name));
  const bentStart = BENT_SECONDS + 0.5;

  const byNode = await render(recipeWith('bar', 'crate'), bentStart);
  const byBentPoint = await render(recipeWith(pointAt(bentBounds, 'bar'), pointAt(bentBounds, 'crate')), bentStart);
  const byRestPoint = await render(recipeWith(pointAt(restBounds, 'bar'), pointAt(restBounds, 'crate')), bentStart);

  assert.equal(differingPixels(byNode, byBentPoint), 0, 'the node callout is where the drawn pose is');
  assert.ok(differingPixels(byNode, byRestPoint) > 40, 'a callout at the rest bounds would sit elsewhere');
});
