import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseAgentArguments, runAgentSession } from '../bin/crucible-agent.mjs';
import { parseVisualDecision, reviewBeforeDelivery } from '../bin/crucible-visual-review.mjs';

const accept = { decision: 'accept', evidence: 'Both feet are on the base.' };
const repair = { decision: 'repair', evidence: 'One foot floats.', operations: [{ type: 'set-node', id: 'foot', translation: [0, 0, 0] }] };
const tools = ['scene_restore', 'scene_create', 'scene_apply', 'scene_look', 'scene_review', 'scene_export_recipe'];
const image = revision => Buffer.from('frame-' + revision).toString('base64');

function fixture({ reject = false, stale = false, missing = false, unchanged = false } = {}) {
  let revision = 0;
  const calls = [];
  const client = {
    calls,
    tools: tools.map(name => ({ name })),
    rawTools: tools.map(name => ({ name, inputSchema: { type: 'object', properties: name === 'scene_review' ? { watch: {} } : {} } })),
    async openScene() { return { sessionId: 'live', digest: 'Scene ready' }; },
    async close() {},
    async exportAndWriteRecipe(path) { await writeFile(path, JSON.stringify({ revision })); },
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === 'scene_create') {
        return { structuredContent: { sessionId: 'live', revision }, content: [{ type: 'text', text: 'Created.' }] };
      }
      assert.equal(args.sessionId, 'live');
      if (name === 'scene_export_recipe') {
        const recipe = { nodes: [{ id: 'foot', geo: { type: 'box', vertices: 'mesh-data-omitted' } }] };
        return { structuredContent: { recipe, revision } };
      }
      if (name === 'scene_review') {
        assert.deepEqual(args.watch, ['foot']);
        return { structuredContent: { shots: [{ labels: [{ id: 'foot', visible: true, touchesFrame: !revision, visiblePixels: 90 }] }] } };
      }
      if (name === 'scene_look') {
        return {
          structuredContent: { revision: stale ? revision + 1 : revision },
          content: missing ? [] : [{ type: 'image', mimeType: 'image/png', data: image(unchanged ? 0 : revision) }],
        };
      }
      if (name === 'scene_restore') {
        assert.equal(args.expectedRevision, revision);
        assert.ok(args.revision < revision);
        revision += 1;
        return { structuredContent: { committed: true, revision } };
      }
      assert.equal(name, 'scene_apply');
      assert.equal(args.expectedRevision, revision);
      assert.deepEqual(args.operations, repair.operations);
      if (reject) return { isError: true, content: [{ type: 'text', text: 'Incorrect node ID' }] };
      revision += 1;
      return { structuredContent: { committed: true, revision } };
    },
  };
  return client;
}

test('visual review needs a separate image path, an image slot and time to inspect', () => {
  for (const flags of [[], ['--render', 'test.png', '--max-images', '0'], ['--render', 'test.png', '--max-turns', '1'],
    ['--render', 'scene.cru', '--out', 'scene.cru']]) {
    assert.throws(() => parseAgentArguments(['Paint', '--visual-review', ...flags]), /--visual-review/);
  }
});

test('review accepts alternate op spelling but blocks conflicting names, deletion and large edit batches', () => {
  const { type, ...fields } = repair.operations[0];
  assert.deepEqual(parseVisualDecision({ ...repair, operations: [{ op: type, ...fields }] }), repair);
  for (const operations of [[], [null], [{ type, op: type }], [{ type: 'remove-node' }], Array(17).fill({ type })]) {
    assert.throws(() => parseVisualDecision({ ...repair, operations }));
  }
  assert.throws(() => parseVisualDecision({ ...accept, operations: repair.operations }));
  assert.throws(() => parseVisualDecision({ decision: 'accept' }));
});

test('review checks a fresh frame after each repair and never applies a third batch', async () => {
  const client = fixture();
  const seen = [];
  const committed = [];
  await assert.rejects(reviewBeforeDelivery({
    client, sessionId: 'live', prompt: 'Stand upright',
    decide({ text, image: frame, revision }) {
      assert.match(text, /Stand upright/);
      assert.ok(!text.includes('mesh-data-omitted'));
      assert.equal(frame.data, image(revision));
      seen.push(revision);
      return repair;
    },
    onCommit(revision) { committed.push(revision); },
  }), /withheld/);
  assert.deepEqual(seen, [0, 1, 2]);
  assert.deepEqual(committed, [1, 2]);
});

test('unavailable pixels, stale revisions and an aborted review cannot approve a PNG', async () => {
  for (const options of [{ missing: true }, { stale: true }]) {
    await assert.rejects(reviewBeforeDelivery({
      client: fixture(options), sessionId: 'live', decide() { assert.fail('No image to approve'); },
    }), /Missing PNG/);
  }
  const controller = new AbortController();
  await assert.rejects(reviewBeforeDelivery({
    client: fixture(), sessionId: 'live', signal: controller.signal,
    decide() {
      controller.abort();
      return accept;
    },
  }), { name: 'AbortError' });
});

test('a rejected mutation is never assumed committed and feedback reaches the next inspection', async () => {
  const client = fixture({ reject: true });
  const result = await reviewBeforeDelivery({
    client, sessionId: 'live', onCommit() { assert.fail('No mutation'); },
    decide({ text, index }) {
      if (index === 0) return repair;
      assert.match(text, /Incorrect node ID/);
      return accept;
    },
  });
  assert.equal(result.revision, 0);
  assert.equal(result.passes[0].error, 'Incorrect node ID');
});

async function runWithProvider(context, decisions, fixtureOptions) {
  const folder = await mkdtemp(join(tmpdir(), 'crucible-review-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const target = join(folder, 'still.png');
  await writeFile(target, 'original');
  const client = fixture(fixtureOptions);
  const options = parseAgentArguments([
    'Make a standing sculpture', '--base-url', 'http://127.0.0.1:54321/v1', '--api-format', 'openai', '--model', 'test/model',
    '--scene', join(folder, 'in.cru'), '--out', join(folder, 'out.cru'), '--render', target, '--visual-review', '--quiet',
  ]);
  const requests = [];
  const run = () => runAgentSession(options, {
    environment: { CRUCIBLE_CONFIG_DIR: folder, CRUCIBLE_AI_API_KEY: 'test' },
    createMcpClient: async () => client,
    createMeter: async () => ({
      measure: () => ({ error: 8, hints: 'Regional brightness differs.' }),
      sheet: () => image('comparison'),
      async close() {},
    }),
    async fetchImplementation(url, init) {
      const index = requests.length;
      const body = JSON.parse(init.body);
      requests.push(body);
      if (fixtureOptions?.createAt === index) {
        const call = { id: 'create', type: 'function', function: { name: 'scene_create', arguments: '{}' } };
        return Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [call] } }] });
      }
      const content = fixtureOptions?.createAt !== undefined ? JSON.stringify(decisions[index])
        : index === 0 ? 'Draft ready.' : JSON.stringify(decisions[index - 1]);
      if ((index === 0 && fixtureOptions?.rejectReference) || (index > 0 && decisions[index - 1] === 'unsupported')) {
        return Response.json({ error: { message: 'Image input unsupported' } }, { status: 400 });
      }
      return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 50, completion_tokens: 20 } });
    },
  });
  return { run, target, requests, client, options };
}

test('CLI sends pixels to a separate review turn, persists repairs, and saves exactly the approved bytes', async context => {
  const { run, target, requests, client, options } = await runWithProvider(context, [repair, accept]);
  const result = await run();
  assert.equal(result.turns, 3);
  assert.equal(result.visualReview.revision, 1);
  assert.equal(result.visualReview.passes.length, 2);
  assert.equal(result.usage.inputTokens, 150);
  assert.equal(result.visualReview.usage.inputTokens, 100);
  assert.equal(result.visualReview.usage.outputTokens, 40);
  assert.ok(Number.isInteger(result.visualReview.modelMs) && result.visualReview.modelMs >= 0);
  assert.equal(client.calls.filter(call => call.name === 'scene_look').length, 2);
  for (const [index, request] of requests.slice(1).entries()) {
    assert.deepEqual(request.messages.map(message => message.role), ['system', 'user']);
    assert.match(request.messages[0].content, /visual decision/);
    assert.equal(request.tools, undefined);
    const blocks = request.messages[1].content;
    assert.equal(blocks.find(block => block.type === 'image_url').image_url.url, 'data:image/png;base64,' + image(index));
    assert.match(blocks.find(block => block.type === 'text').text, /Make a standing sculpture/);
  }
  assert.equal(await readFile(target, 'utf8'), 'frame-1');
  assert.equal(JSON.parse(await readFile(options.outPath, 'utf8')).revision, 1);
});

test('a committed edit with the same PNG cannot be reported as a verified visible fix', async context => {
  const { run, target } = await runWithProvider(context, [repair, accept], { unchanged: true });
  const result = await run();
  assert.equal(result.visualReview.passes[1].unchangedImage, true);
  assert.match(result.text, /No visible change was verified/);
  assert.doesNotMatch(result.text, /Both feet/);
  assert.equal(await readFile(target, 'utf8'), 'frame-0');
});

test('a provider that rejects vision cannot silently approve a text-only retry', async context => {
  const { run, target, requests } = await runWithProvider(context, ['unsupported', accept]);
  await assert.rejects(run(), /Image input unsupported/);
  assert.equal(requests.length, 2);
  assert.equal(await readFile(target, 'utf8'), 'original');
});

test('a stop decision preserves an existing PNG', async context => {
  const { run, target } = await runWithProvider(context, [{ decision: 'stop', evidence: 'The bridge has no supports.' }]);
  await assert.rejects(run(), /bridge has no supports/);
  assert.equal(await readFile(target, 'utf8'), 'original');
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');

test('reference is opt-in, local and separate from delivery', () => {
  const base = ['Create a car', '--visual-review', '--render', 'car.png'];
  for (const input of ['car.png', 'file:///ref.png', 'https://example.com/f.png', '//server/ref.jpg', 'text.txt', '']) {
    assert.throws(() => parseAgentArguments([...base, '--reference', input]), /--reference/);
  }
  assert.throws(() => parseAgentArguments(['Car', '--reference', 'ref.png']), /visual-review/);
  assert.throws(() => parseAgentArguments([...base, '--reference', 'ref.jpg', '--max-images', '1']), /max-images/);
  assert.throws(() => parseAgentArguments([...base, '--review-effort', 'max']), /review-effort/);
  assert.throws(() => parseAgentArguments(['Car', '--review-effort', 'low']), /visual-review/);
  const options = parseAgentArguments([...base, '--reference', 'ref.JPG', '--effort', 'high', '--review-effort', 'low']);
  assert.equal(options.reviewEffort, 'low');
  assert.equal(options.effort, 'high');
});

test('reference reaches the draft and precedes each fresh render, with independent review effort', async context => {
  const { run, requests, options, target } = await runWithProvider(context, [repair, accept]);
  options.reference = target + '.ref.png';
  options.sessionPath = target + '.json';
  options.effort = 'medium';
  options.reviewEffort = 'low';
  await writeFile(options.reference, png);
  await run();
  const ref = 'data:image/png;base64,' + png.toString('base64');
  const images = requests.map(body => body.messages.at(-1).content.filter(b => b.type === 'image_url').map(b => b.image_url.url));
  assert.deepEqual(images, [[ref], [ref, 'data:image/png;base64,' + image(0)], [ref, 'data:image/png;base64,' + image(1)]]);
  assert.deepEqual(requests.map(body => body.reasoning_effort), ['medium', 'low', 'low']);
  assert.match(requests[0].messages[0].content, /authoring agent/);
  assert.match(requests[1].messages.at(-1).content[0].text, /Regional brightness differs/);
  assert.match(requests[1].messages.at(-1).content[0].text, /Image 1 is the visual target/);
  assert.ok(!(await readFile(options.sessionPath, 'utf8')).includes(png.toString('base64')));
  assert.equal(await readFile(target, 'utf8'), 'frame-1');
});

test('the CLI sends one comparison sheet, then saves the selected PNG and restored scene together', async context => {
  const { run, requests, options, target, client } = await runWithProvider(context, [repair, repair, { ...accept, choice: 1 }]);
  options.reference = target + '.ref.png';
  await writeFile(options.reference, png);
  const result = await run();
  const blocks = requests.at(-1).messages.at(-1).content;
  assert.deepEqual(blocks.filter(b => b.type === 'image_url').map(b => b.image_url.url),
    ['data:image/png;base64,' + image('comparison')]);
  assert.equal(result.visualReview.selected, 0);
  assert.equal(result.visualReview.revision, 3);
  assert.equal(client.calls.find(call => call.name === 'scene_restore').args.revision, 0);
  assert.equal(await readFile(target, 'utf8'), 'frame-0');
  assert.deepEqual(JSON.parse(await readFile(options.outPath, 'utf8')), { revision: 3 });
});

test('new scenes measure before creation and keep the estimates available after dropping old pixels', async context => {
  const observations = { parts: ['two steel supports'], anchor: 'post', x: 50, top: 10, bottom: 90,
    height: 2, yaw: 0, horizon: 50, fov: 45, keyAzimuth: 0, keyElevation: 30, light: 'narrow highlights' };
  const { run, requests, options, target } = await runWithProvider(context, [observations, null, 'ready', accept], { createAt: 1 });
  options.scene = undefined;
  options.reference = target + '.ref.png';
  options.reviewEffort = 'low';
  options.effort = 'medium';
  await writeFile(options.reference, png);
  const result = await run();
  assert.deepEqual(requests.map(r => r.reasoning_effort), ['low', 'medium', 'medium', 'low']);
  assert.ok(!requests[0].tools?.length);
  assert.match(requests[0].messages.at(-1).content[0].text, /horizon/);
  assert.match(requests[1].messages.at(-1).content[0].text, /two steel supports/);
  assert.ok(!JSON.stringify(requests[2]).includes(png.toString('base64')));
  assert.match(requests[3].messages.at(-1).content[0].text, /narrow highlights/);
  assert.equal(result.visualReview.planning.plan.camera.eye[1], 1);
  assert.equal(result.visualReview.planning.usage.inputTokens, 50);
  assert.equal(result.visualReview.usage.inputTokens, 50);
  assert.equal(result.turns, 4);
});

test('tight turn limits keep the reference on the draft and omit the separate measurement', async context => {
  const { run, requests, options, target } = await runWithProvider(context, [null, 'ready', accept], { createAt: 0 });
  options.scene = undefined;
  options.maxTurns = 3;
  options.reference = target + '.ref.png';
  await writeFile(options.reference, png);
  const result = await run();
  assert.equal(result.visualReview.planning, undefined);
  assert.ok(requests[0].tools.length);
  assert.equal(result.turns, 3);
});

test('a required reference cannot silently fall back to text in the draft', async context => {
  const { run, requests, options, target } = await runWithProvider(context, [accept], { rejectReference: true });
  options.reference = target + '.ref.png';
  await writeFile(options.reference, png);
  await assert.rejects(run(), /Image input unsupported/);
  assert.equal(requests.length, 1);
});

test('reject malformed and oversized images before contacting the model', async context => {
  const { run, requests, options, target } = await runWithProvider(context, [accept]);
  options.reference = target + '.ref.png';
  const wide = Buffer.from(png);
  wide.writeUInt32BE(5000, 16);
  for (const bytes of [Buffer.from('not an image'), wide, Buffer.alloc(4194305)]) {
    await writeFile(options.reference, bytes);
    await assert.rejects(run(), /--reference/);
  }
  assert.equal(requests.length, 0);
});
test('a radius-only sweep repair preserves the control points and taper on the wire', async () => {
  const client = fixture();
  const geo = { type: 'sweep', points: [[0, 0, 0], [1, 2, 0]], radius: 0.1, taper: [1, 0.5], radialSegments: 24 };
  const edits = [{ type: 'set-node', id: 'foot', geo: { type: 'sweep', radius: 0.2 } }];
  const callTool = client.callTool;
  let applied;
  client.callTool = async (name, args) => {
    if (name === 'scene_apply') {
      applied = args.operations;
      assert.deepEqual(applied, [{ ...edits[0], geo: { ...geo, radius: 0.2 } }]);
      return { structuredContent: { committed: true, revision: 1 } };
    }
    const result = await callTool(name, args);
    if (name === 'scene_export_recipe') result.structuredContent.recipe.nodes[0].geo = geo;
    if (applied && result.structuredContent.revision === 0) result.structuredContent.revision = 1;
    return result;
  };
  await reviewBeforeDelivery({
    client, sessionId: 'live', onCommit() {},
    decide({ text, index }) {
      if (index) return accept;
      assert.match(text, /"points":\[\[0,0,0\],\[1,2,0\]\]/);
      return { ...repair, operations: edits };
    },
  });
  assert.equal(applied[0].geo.radius, 0.2);
  assert.equal(geo.radius, 0.1);
});
test('light corrections allow bounded intensity fields only', () => {
  const check = environment => parseVisualDecision({ ...repair, operations: [{ type: 'set-environment', environment }] });
  assert.equal(check({ environmentIntensity: 0.5, keyIntensity: 0 }).operations.length, 1);
  for (const patch of [null, {}, { hdri: 'other' }, { keyIntensity: -1 }, { fillIntensity: 11 },
    { ambientIntensity: '1' }, { environmentIntensity: 0.5, world: false }]) {
    assert.throws(() => check(patch), /local edits/);
  }
});
test('staged CLI measures, isolates a neutral copy, commits a local repair and approves the colour render', async context => {
  const { run, requests, options, target, client } = await runWithProvider(context,
    [{ parts: ['arm and base'] }, null, 'ready', repair, accept], { createAt: 1 });
  options.scene = undefined;
  options.staged = true;
  options.adaptiveEffort = true;
  options.reference = target + '.ref.png';
  await writeFile(options.reference, png);
  client.tools.push({ name: 'scene_dispose' });
  const original = client.callTool;
  const sequence = [];
  client.callTool = async (name, args) => {
    if (name === 'scene_create' && args.recipe?.environment?.clay) {
      sequence.push('clay');
      return { structuredContent: { sessionId: 'clay' } };
    }
    if (args.sessionId === 'clay') {
      sequence.push(name);
      if (name === 'scene_dispose') return {};
      assert.equal(args.width, 480);
      return { content: [{ type: 'image', mimeType: 'image/png', data: image('clay') }] };
    }
    if (name === 'scene_apply') sequence.push('edit');
    return original(name, args);
  };
  const result = await run();
  assert.deepEqual(sequence, ['clay', 'scene_look', 'scene_dispose', 'edit']);
  assert.equal(result.visualReview.parts.edits, 1);
  assert.equal(result.visualReview.revision, 1);
  assert.deepEqual(requests.map(r => r.reasoning_effort), ['high', 'low', 'low', 'low', 'low']);
  assert.match(requests[3].messages.at(-1).content[0].text, /neutral clay preview/);
  assert.equal(await readFile(target, 'utf8'), 'frame-1');
});