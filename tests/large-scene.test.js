import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { normalizeAgentMotion } from '../src/agent-motion.js';
import { expandAssetPlacements } from '../src/agent-scene-assets.js';
import { createAgentScene } from '../src/agent-scene.js';
import { boundedInput, requestLimit, sceneResources, sendPreviewInput } from '../scripts/large-scene-transfer.mjs';

test('shutdown releases the input pipe even if the client keeps stdin open', async context => {
  // Simulate signal delivery so Windows exercises the handler too.
  const source = `
    import { runMcpCli } from './scripts/mcp-server.mjs';
    await runMcpCli({ argumentsValue: ['--warm-preview', 'off'] });
    process.emit('SIGTERM');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    cwd: new URL('../', import.meta.url), stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, timeout: 30000, killSignal: 'SIGKILL',
  });
  context.after(() => child.kill('SIGKILL'));
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  const [code, signal] = await once(child, 'close');
  assert.equal(code, 0, `MCP shutdown failed (${signal}): ${errors}`);
});

test('discard an oversized line without splicing its tail onto the next request', async () => {
  assert.equal(requestLimit(false), 2 * 1024 * 1024);
  assert.equal(requestLimit(true), 16 * 1024 * 1024);
  const rejected = [];
  const input = boundedInput(5, bytes => rejected.push(bytes));
  input.write(Buffer.from('123'));
  input.write(Buffer.from('45\n123456'));
  input.end(Buffer.from('78\nok\n'));
  let received = '';
  for await (const chunk of input) received += chunk;
  assert.equal(received, '12345\nok\n');
  assert.deepEqual(rejected, [8]);
});

test('the estimate reports every crossed budget and counts repeated meshes once', () => {
  const nodes = Array.from({ length: 800 }, () => ({ asset: { id: 'rock' } }));
  const sizes = [{ name: 'rock', bytes: 123, triangles: 100, textureMiB: 0.1 }];
  const tracks = Array.from({ length: 10 }, () => ({ keyframes: Array(400).fill({}) }));
  const recipe = { nodes, motion: { tracks } };
  const report = sceneResources(recipe, sizes, false, 100);
  assert.deepEqual(report.exceeded, ['assetBytes', 'placements', 'keyframes', 'keyframesPerTrack']);
  assert.equal(report.uniqueTriangles, 100);
  assert.equal(report.textureMiB, 0.1);
  assert.equal(report.measured.keyframes, 4000);
  assert.equal(report.advice.length, 2);
  assert.deepEqual(sceneResources(recipe, sizes, true, 150).exceeded, []);
  assert.deepEqual(sceneResources({ nodes: [] }, [], false, 100).exceeded, []);
  assert.deepEqual(sceneResources({ nodes: Array(17).fill({ asset: { clip: {} } }) }, [], true, 100).exceeded, ['animatedPlacements']);
});

test('large scenes accept dense tracks and still enforce per-track, total and placement bounds', () => {
  const makeTrack = (count, index) => ({ id: 'tree' + index, kind: 'node', property: 'translation',
    keyframes: Array.from({ length: count }, (_, frame) => ({ time: frame / count, value: [0, frame, 0] })) });
  const recipe = { nodes: Array.from({ length: 65 }, (_, index) => ({ id: 'tree' + index })) };
  const motion = { duration: 1, tracks: [makeTrack(769, 0)] };
  assert.throws(() => normalizeAgentMotion(motion, recipe), /256/);
  assert.equal(normalizeAgentMotion(motion, recipe, true).tracks[0].keyframes.length, 769);
  assert.throws(() => normalizeAgentMotion({ ...motion, tracks: [makeTrack(1025, 0)] }, recipe, true), /1024/);
  const dense = { ...motion, tracks: recipe.nodes.map((node, index) => makeTrack(1024, index)) };
  assert.throws(() => normalizeAgentMotion(dense, recipe, true), /65536/);
  const placed = { nodes: Array(513).fill({ asset: { id: 'stone' } }) };
  assert.throws(() => expandAssetPlacements(placed, new Map(), {}), /512/);
  assert.throws(() => expandAssetPlacements(placed, new Map(), { largeScene: true }), /not loaded/);
  assert.throws(() => expandAssetPlacements({ nodes: Array(4097).fill(placed.nodes[0]) }, new Map(), { largeScene: true }), /4096/);
  const scene = createAgentScene({ format: 'crucible.scene', schemaVersion: 1, nodes: [{ id: 'tree0' }], motion }, {}, { largeScene: true });
  assert.equal(scene.exportRecipe().motion.tracks[0].keyframes.length, 769);
});

test('preview uploads in bounded pieces, forwards ordinary calls and releases staging even on failure', async () => {
  const data = 'x'.repeat(4 * 1024 * 1024 + 16);
  const input = { recipe: {}, assetData: { tree: data, stone: 'abc' } };
  let disposed = 0;
  const chunks = [];
  const page = {
    evaluateHandle: create => Object.assign(create(), { dispose() { disposed++; } }),
    evaluate(callback, args) {
      if (!args.part) return args.input;
      chunks.push(args.part.length);
      return callback(args);
    },
  };
  const staged = await sendPreviewInput(page, 'create', input, true);
  assert.equal(staged.assetData.tree, data);
  assert.equal(staged.assetData.stone, 'abc');
  assert.deepEqual(chunks, [4194304, 16, 3]);
  assert.equal(staged.largeScene, true);
  assert.equal(await sendPreviewInput(page, 'create', input, false), input);
  assert.equal(await sendPreviewInput(page, 'inspect', input, true), input);
  assert.equal((await sendPreviewInput(page, 'create', { recipe: {} }, true)).largeScene, true);
  page.evaluate = () => { throw new Error('interrupted'); };
  await assert.rejects(sendPreviewInput(page, 'create', input, true), /interrupted/);
  assert.equal(disposed, 2);
});
