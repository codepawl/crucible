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
import { decodePngPixels, meanBrightness } from './support/png-pixels.mjs';
import { closedRoom } from './support/agent-bake-rooms.mjs';

// A shot's stageOverride changes real rendered pixels through the MCP tools: hidden nodes, a flat background and a look preset (issue 4382).

const SIDE = 64;
const SHOT_SECONDS = 2;
let directory;
let session;

async function server() {
  if (session) return session;
  directory = await mkdtemp(join(tmpdir(), 'crucible-stage-'));
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 192, jobs: join(directory, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'stage-test', version: '1' });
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
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 120000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result.structuredContent;
}

async function renderPixels(client, sessionId, expectedRevision, start) {
  const submitted = await call(client, 'scene_render_submit', { sessionId, expectedRevision, settings: { kind: 'image', width: SIDE, height: SIDE, timeline: { start } } });
  for (let attempt = 0; attempt < 900; attempt++) {
    const record = await call(client, 'scene_render_status', { jobId: submitted.jobId });
    if (record.state === 'completed') break;
    assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
    await delay(100);
  }
  const result = await call(client, 'scene_render_result', { jobId: submitted.jobId });
  return decodePngPixels(await readFile(result.artifacts[0].path));
}

function recipeWith(secondShot, environment) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'red', color: [0.9, 0.1, 0.1] }],
    nodes: [{ id: 'crate', geometry: 'box', material: 'red' }],
    camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 40 },
    ...(environment ? { environment } : {}),
    timeline: { shots: [{ name: 'plain', duration: SHOT_SECONDS }, { name: 'staged', duration: SHOT_SECONDS, ...secondShot }] },
  };
}

async function framesOfBothShots(secondShot, environment) {
  const { client } = await server();
  const created = await call(client, 'scene_create', { recipe: recipeWith(secondShot, environment) });
  const revision = created.revision ?? 0;
  const plain = await renderPixels(client, created.sessionId, revision, 0.5);
  const staged = await renderPixels(client, created.sessionId, revision, SHOT_SECONDS + 0.5);
  const plainAgain = await renderPixels(client, created.sessionId, revision, 0.5);
  return { plain, staged, plainAgain };
}

function cornerPixel(picture) {
  return [picture.data[0], picture.data[1], picture.data[2]];
}

test('hiddenNodes removes the box in its own shot only', { timeout: 300000 }, async () => {
  const { plain, staged, plainAgain } = await framesOfBothShots({ stageOverride: { hiddenNodes: ['crate'] } });
  assert.notDeepEqual(staged, plain, 'the box must vanish in the staged shot');
  assert.deepEqual(plainAgain, plain, 'the next frame in the plain shot shows the box again');
});

test('a flat background paints the frame behind a scene that is not a world', { timeout: 300000 }, async () => {
  for (const environment of [undefined, { setup: 'studio' }]) {
    const { plain, staged } = await framesOfBothShots({ stageOverride: { background: '#00ff00' } }, environment);
    assert.notDeepEqual(staged, plain);
    const [red, green, blue] = cornerPixel(staged);
    assert.ok(green > red + 80 && green > blue + 80, `the corner must be green, got ${[red, green, blue]}`);
  }
});

test('a dark look preset darkens the backdrop of a studio scene', { timeout: 300000 }, async () => {
  const { plain, staged } = await framesOfBothShots({ stageOverride: { look: 'charcoal-rim' } }, { setup: 'studio' });
  const corner = [0, 0, 0.1, 0.1];
  assert.ok(meanBrightness(staged, corner) < meanBrightness(plain, corner) - 40, 'the charcoal look must darken the corner');
});

function colourDistance(first, second, index) {
  return Math.max(...[0, 1, 2].map(channel => Math.abs(first.data[index + channel] - second.data[index + channel])));
}

const MIRROR_SIDE = 160;

function mirrorRecipe({ withCrate, hideCrate }) {
  const crate = { id: 'crate', geometry: 'box', material: 'red', translation: [-0.7, 0.5, 0] };
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0.04 }, { id: 'ball', type: 'sphere' }],
    materials: [{ id: 'red', color: [0.85, 0.15, 0.12], roughness: 0.4 }, { id: 'chrome', color: [0.9, 0.9, 0.92], metallic: 1, roughness: 0.15 }, { id: 'ground', color: [0.6, 0.6, 0.62], roughness: 0.9 }],
    nodes: [
      { id: 'floor', geometry: 'box', material: 'ground', translation: [0, -0.03, 0], scale: [12, 0.06, 12] },
      ...(withCrate ? [crate] : []),
      { id: 'ball', geometry: 'ball', material: 'chrome', translation: [0.8, 0.5, 0.3], scale: [0.5, 0.5, 0.5] },
    ],
    environment: { setup: 'studio' },
    camera: { eye: [3.2, 2.2, 4.2], target: [0, 0.4, 0], fov: 40 },
    timeline: { shots: [{ name: 'plain', duration: SHOT_SECONDS }, { name: 'staged', duration: SHOT_SECONDS, ...(hideCrate ? { stageOverride: { hiddenNodes: ['crate'] } } : {}) }] },
  };
}

async function renderMirror(recipe, start) {
  const { client } = await server();
  const created = await call(client, 'scene_create', { recipe });
  const submitted = await call(client, 'scene_render_submit', { sessionId: created.sessionId, expectedRevision: created.revision ?? 0, settings: { kind: 'image', width: MIRROR_SIDE, height: MIRROR_SIDE, timeline: { start } } });
  for (let attempt = 0; attempt < 900; attempt++) {
    const record = await call(client, 'scene_render_status', { jobId: submitted.jobId });
    if (record.state === 'completed') break;
    assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
    await delay(100);
  }
  const result = await call(client, 'scene_render_result', { jobId: submitted.jobId });
  return decodePngPixels(await readFile(result.artifacts[0].path));
}

test('a hidden node leaves the reflection of a chrome ball too, and returns in the next shot', { timeout: 300000 }, async () => {
  const withoutCrate = await renderMirror(mirrorRecipe({ withCrate: false }), 0.5);
  const hidden = await renderMirror(mirrorRecipe({ withCrate: true, hideCrate: true }), SHOT_SECONDS + 0.5);
  const shown = await renderMirror(mirrorRecipe({ withCrate: true, hideCrate: true }), 0.5);
  let hiddenMismatches = 0;
  let shownMismatches = 0;
  for (let index = 0; index < hidden.data.length; index += hidden.channels) {
    if (colourDistance(hidden, withoutCrate, index) > 6) hiddenMismatches++;
    if (colourDistance(shown, withoutCrate, index) > 6) shownMismatches++;
  }
  assert.equal(hiddenMismatches, 0, 'the hidden-crate frame, reflection included, must match a scene that never had the crate');
  assert.ok(shownMismatches > 50, 'the crate and its reflection are back in the shot that does not hide it');
});

test('a flat background shows its own colour at default exposure in a studio scene', { timeout: 300000 }, async () => {
  const { staged } = await framesOfBothShots({ stageOverride: { background: '#2a6f97' } }, { setup: 'studio' });
  const corner = cornerPixel(staged);
  [0x2a, 0x6f, 0x97].forEach((level, channel) => {
    assert.ok(Math.abs(corner[channel] - level) <= 4, `corner channel ${channel} must be ${level} within 4 levels, got ${corner}`);
  });
});

function bakedRoomRecipe({ withBlock, hideBlock }) {
  const recipe = closedRoom({ bake: { preset: 'draft', texelsPerUnit: 1, probes: false } });
  if (!withBlock) recipe.nodes = recipe.nodes.filter(node => node.id !== 'block');
  recipe.camera = { eye: [0, 2.2, 1.9], target: [0, 0.2, -1], fov: 70, near: 0.05, far: 20 };
  recipe.timeline = { shots: [{ name: 'plain', duration: SHOT_SECONDS }, { name: 'staged', duration: SHOT_SECONDS, ...(hideBlock ? { stageOverride: { hiddenNodes: ['block'] } } : {}) }] };
  return recipe;
}

function countMismatches(first, second, tolerance) {
  let mismatches = 0;
  for (let index = 0; index < first.data.length; index += first.channels) {
    if (colourDistance(first, second, index) > tolerance) mismatches++;
  }
  return mismatches;
}

test('a hidden node leaves the bounce light and contact shading of the floor in its shot (issue 4396)', { timeout: 300000 }, async () => {
  const withoutBlock = await renderMirror(bakedRoomRecipe({ withBlock: false }), 0.5);
  const hidden = await renderMirror(bakedRoomRecipe({ withBlock: true, hideBlock: true }), SHOT_SECONDS + 0.5);
  const shown = await renderMirror(bakedRoomRecipe({ withBlock: true, hideBlock: true }), 0.5);
  assert.equal(countMismatches(hidden, withoutBlock, 6), 0, 'the floor of the hidden-block frame must match a room that never had the block');
  assert.ok(countMismatches(shown, withoutBlock, 6) > 50, 'the block and its light are back in the shot that does not hide it');
});

function crossfadeRoomRecipe() {
  const recipe = bakedRoomRecipe({ withBlock: true, hideBlock: false });
  recipe.nodes.push({ id: 'pillar', geometry: 'box', material: 'white', translation: [0.8, 0.6, -0.4], scale: [0.8, 1.2, 0.8] });
  recipe.timeline = { shots: [
    { name: 'plain', duration: SHOT_SECONDS },
    { name: 'hideBlock', duration: SHOT_SECONDS, stageOverride: { hiddenNodes: ['block'] } },
    { name: 'hidePillar', duration: SHOT_SECONDS, stageOverride: { hiddenNodes: ['pillar'] }, transition: { kind: 'crossfade', duration: 1, easing: 'linear' } },
  ] };
  return recipe;
}

function worstMixError(blended, outgoing, incoming, mix) {
  let worst = 0;
  for (let index = 0; index < blended.data.length; index += blended.channels) {
    for (const channel of [0, 1, 2]) {
      const expected = outgoing.data[index + channel] * (1 - mix) + incoming.data[index + channel] * mix;
      worst = Math.max(worst, Math.abs(blended.data[index + channel] - expected));
    }
  }
  return worst;
}

test('a crossfade between two shots that hide different nodes of a baked scene mixes the two un-faded frames (issue 4405)', { timeout: 300000 }, async () => {
  const outgoing = await renderMirror(crossfadeRoomRecipe(), SHOT_SECONDS + 0.5);
  const incoming = await renderMirror(crossfadeRoomRecipe(), 2 * SHOT_SECONDS + 1.5);
  assert.ok(countMismatches(outgoing, incoming, 6) > 50, 'the two shots hide different nodes, so their frames differ');
  const crossfadeStart = 2 * SHOT_SECONDS;
  const first = await renderMirror(crossfadeRoomRecipe(), crossfadeStart);
  assert.ok(meanBrightness(first, [0, 0, 1, 1]) > 20, 'the first crossfade frame is not a black frame');
  assert.ok(worstMixError(first, outgoing, incoming, 0) <= 3, 'the first crossfade frame is the outgoing shot');
  const middle = await renderMirror(crossfadeRoomRecipe(), crossfadeStart + 0.5);
  assert.ok(worstMixError(middle, outgoing, incoming, 0.5) <= 3, 'halfway through, the frame is the even mix of the two shots');
});

test('a node with visible false is absent from the reflection of a chrome ball',{ timeout: 300000 }, async () => {
  const withoutCrate = await renderMirror(mirrorRecipe({ withCrate: false }), 0.5);
  const invisible = mirrorRecipe({ withCrate: true });
  invisible.nodes.find(node => node.id === 'crate').visible = false;
  const rendered = await renderMirror(invisible, 0.5);
  assert.equal(countMismatches(rendered, withoutCrate, 6), 0, 'a crate that is not drawn must not show in the chrome ball either');
});
