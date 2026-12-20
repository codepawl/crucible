import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAgentArguments } from '../bin/crucible-agent.mjs';
import { clayPreview, completeParts, preparePartCall, stageEffort } from '../bin/crucible-part-preview.mjs';
import { referenceFrame } from '../bin/crucible-reference-image.mjs';
import { planningPrompt, referencePlan } from '../bin/crucible-reference-plan.mjs';
import { compactScene, reviewBeforeDelivery } from '../bin/crucible-visual-review.mjs';

const frame = { width: 512, height: 768 };
const image = { type: 'image', mimeType: 'image/png', data: 'AA==' };
const recipe = { schemaVersion: 2, nodes: [{ id: 'arm', geo: { type: 'sphere', radius: 1 } }], environment: { ground: true } };

test('reference crop propagates to off-centre camera, watch labels and final PNG', async () => {
  const bytes = Buffer.from('89504e470d0a1a0a0000000d494844520000020000000300', 'hex');
  const target = { source: { data: bytes.toString('base64') } };
  assert.deepEqual(referenceFrame(target), frame);
  assert.deepEqual(referenceFrame(target, 480), { width: 320, height: 480 });
  assert.match(planningPrompt('portrait', frame), /512 by 768/);
  const estimate = { parts: ['tower'], anchor: 'shaft', height: 4, x: 25, top: 20, bottom: 80, yaw: 0, fov: 40, horizon: 50 };
  const { camera } = referencePlan(estimate, frame);
  const x = 50 - 50 * camera.eye[0] / (camera.eye[2] * Math.tan(Math.PI / 9) * 2 / 3);
  assert.ok(Math.abs(x - 25) < 0.01);
  const client = {
    rawTools: [{ name: 'scene_review', inputSchema: { properties: { watch: {} } } }],
    async callTool(tool, args) {
      if (tool === 'scene_export_recipe') return { structuredContent: { recipe, revision: 3 } };
      if (tool === 'scene_review') {
        assert.equal(args.width, 320);
        assert.equal(args.height, 480);
        return { structuredContent: { shots: [] } };
      }
      assert.deepEqual(args, { sessionId: 'live', ...frame });
      return { structuredContent: { revision: 3 }, content: [image] };
    },
  };
  const result = await reviewBeforeDelivery({ client, sessionId: 'live', frame,
    decide: () => ({ decision: 'accept', evidence: 'Clear shaft.' }) });
  assert.equal(result.image, image);
});

test('staged effort preserves user overrides and allows one targeted escalation', () => {
  const options = { staged: true, adaptiveEffort: true };
  assert.throws(() => parseAgentArguments(['Build', '--adaptive-effort']), /--staged/);
  const plain = ['Build', '--staged', '--visual-review', '--render', 'a.png', '--reference', 'r.jpg'];
  assert.equal(parseAgentArguments([...plain, '--adaptive-effort']).adaptiveEffort, true);
  for (const phase of ['plan', 'draft', 'inspect']) {
    assert.equal(stageEffort({ staged: true }, phase, true), undefined);
    assert.equal(stageEffort({ staged: true, effort: 'medium' }, phase), 'medium');
    assert.equal(stageEffort({ staged: true, reviewEffort: 'low' }, phase), phase === 'inspect' ? 'low' : undefined);
  }
  assert.throws(() => parseAgentArguments(['Build', '--staged']), /--reference/);
  assert.equal(parseAgentArguments(['Build', '--staged', '--visual-review', '--render', 'a.png', '--reference', 'r.jpg']).staged, true);
  assert.equal(stageEffort(options, 'plan'), 'high');
  assert.equal(stageEffort(options, 'draft'), 'low');
  assert.equal(stageEffort(options, 'inspect'), 'low');
  assert.equal(stageEffort(options, 'inspect', true), 'high');
  assert.equal(stageEffort({ ...options, effort: 'medium' }, 'plan'), 'medium');
  assert.equal(stageEffort({ ...options, reviewEffort: 'low' }, 'inspect', true), 'low');
});

test('a failed neutral shot releases only the scratch session', async () => {
  const calls = [];
  await assert.rejects(clayPreview(async (tool, args) => {
    calls.push(tool);
    if (tool === 'scene_create') {
      assert.equal(args.recipe.environment.clay, true);
      return { structuredContent: { sessionId: 'scratch' } };
    }
    assert.equal(args.sessionId, 'scratch');
    if (tool === 'scene_look') throw new Error('Lost renderer');
    return {};
  }, recipe, frame, 'live'), /Lost renderer/);
  assert.deepEqual(calls, ['scene_create', 'scene_look', 'scene_dispose']);
  assert.deepEqual(recipe.environment, { ground: true });
  await assert.rejects(clayPreview(async () => ({ structuredContent: { sessionId: 'live' } }), recipe, frame, 'live'), /separate/);
});

test('only the rejected part batch is retried, against the original revision', async () => {
  const decisions = [];
  let edits = 0;
  const client = { async callTool(tool, args) {
    if (tool === 'scene_export_recipe') return { structuredContent: { recipe, revision: 7 } };
    if (tool === 'scene_create') return { structuredContent: { sessionId: 'scratch' } };
    if (tool === 'scene_look') return { content: [image] };
    if (tool === 'scene_dispose') return {};
    assert.equal(tool, 'scene_apply');
    assert.equal(args.expectedRevision, 7);
    assert.equal(args.sessionId, 'live');
    if (++edits === 1) return { isError: true, content: [{ type: 'text', text: 'Wrong radius' }] };
    return { structuredContent: { committed: true, revision: 8 } };
  } };
  const result = await completeParts({ client, frame, sessionId: 'live', prompt: 'An arm',
    decide({ text, difficult }) {
      decisions.push(difficult);
      if (difficult) assert.match(text, /Wrong radius/);
      return { decision: 'repair', evidence: 'Narrow arm', operations: [{ type: 'set-node', id: 'arm', scale: [2, 1, 1] }] };
    }, onCommit: revision => assert.equal(revision, 8) });
  assert.deepEqual(result.changed, ['arm']);
  assert.deepEqual(decisions, [false, true]);
});

test('retain nested array detail and edited control points even beyond the first 64 nodes', () => {
  const points = [{ position: [0,0,0], handleOut: [0,1,0] }, { position: [1,1,0], handleIn: [1,0,0] }];
  const geo = { type: 'array', item: { type: 'sweep', kind: 'bezier', points }, count: 4, offset: [2,0,0], realize: false };
  const nodes = Array.from({ length: 300 }, (_, i) => ({ id: 'node' + i, geo }));
  const scene = compactScene({ nodes }, ['node299']);
  assert.equal(scene.nodes[0].id, 'node299');
  assert.deepEqual(scene.nodes[0].geo, geo);
  assert.ok(scene.omittedNodes > 0);
  assert.equal(preparePartCall('scene_look', frame).request, frame);
  assert.equal(preparePartCall('scene_create', { recipe }).request.recipe, recipe);
  const operations = [{ type: 'set-node', id: 'arm', scale: [1,1,1] }];
  assert.equal(preparePartCall('scene_apply', { operations }, recipe).request.operations, operations);
});

test('sample distinct assemblies before repeated spokes without losing box dimensions', () => {
  const nodes = Array.from({ length: 300 }, (_, i) => ({
    id: 'spoke' + i, geo: { type: 'line', from: [0, 0, 0], to: [1, 2, 3], radius: 0.04 },
  }));
  nodes.push({ id: 'deck', geo: { type: 'box', size: [8, 0.2, 6] } });
  const scene = compactScene({ nodes });
  assert.deepEqual(scene.nodes[1], nodes.at(-1));
  assert.equal(scene.omittedNodes, nodes.length - scene.nodes.length);
});