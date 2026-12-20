import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { reviewPlan, runReviewCommand, summarizeReview } from '../bin/crucible-review.mjs';

test('review limits apply before opening a browser', () => {
  assert.deepEqual(reviewPlan({}).shots, [{}]);
  for (const bad of [null, [], { sessionId: 'old' }, { shots: [] }, { shots: Array(5) },
    { insideFrame: true }, { insideFrame: 'yes' }, { separate: true }, { watch: ['x', 'x'], separate: true }, { watch: ['x'], separate: 'yes' },
    { minVisiblePixels: 1 }, { watch: ['x'], minVisiblePixels: -1 }, { watch: ['x'], minVisiblePixels: 1.5 },
    { watch: [''] }, { watch: Array(25).fill('id') }, { operations: Array(257) }, { width: 481 }, { height: 0 }]) {
    assert.throws(() => reviewPlan(bad), /Pass/);
  }
});

test('a missing label is inconclusive and a disappearing target names the sampled time', () => {
  const summary = summarizeReview({
    sourceRevision: 2, realism: { passed: true, checks: [] },
    shots: [
      { labels: [{ id: 'wing', visible: true }] },
      { motionTime: 0.4, labels: [{ id: 'wing', visible: false, offscreen: true }] },
      { motionTime: 0.8, labels: [{ id: 'wing', visible: false }] },
      { motionTime: 1.2 },
    ],
  }, ['wing']);
  assert.equal(summary.passed, false);
  assert.deepEqual(summary.visibility.map(item => [item.shot, item.motionTime, item.state]),
    [[2, 0.4, 'offscreen'], [3, 0.8, 'hidden'], [4, 1.2, 'unreported']]);
});

test('visibility thresholds reject small, touching and unmeasured parts only when requested', () => {
  const labels = [
    { id: 'button', visible: true, visiblePixels: 8, touching: ['dial'] },
    { id: 'dial', visible: true, visiblePixels: 9, touching: ['button'] },
    { id: 'arm', visible: true, visiblePixels: 0 },
  ];
  const ids = labels.map(label => label.id);
  const review = { shots: [{ labels }], realism: { checks: [], passed: true } };
  assert.equal(summarizeReview(review, ids).passed, true);
  labels[0].touchesFrame = true;
  labels[1].touchesFrame = false;
  const edges = summarizeReview(review, ids, { insideFrame: true });
  assert.deepEqual(edges.visibility.map(item => item.state), ['at-edge', 'unmeasured']);
  const checked = summarizeReview(review, ids, { separate: true, minVisiblePixels: 9 });
  assert.equal(checked.passed, false);
  assert.deepEqual(checked.visibility.map(item => item.state), ['small', 'touching', 'touching', 'unmeasured']);
  assert.deepEqual(checked.measurements.map(item => item.visiblePixels), [8, 9, 0]);
});

test('review edits an isolated scene, checks the committed revision and preserves existing files', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'crucible-review-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const scene = join(folder, 'source.cru');
  const plan = join(folder, 'plan.json');
  const output = join(folder, 'result');
  const operations = [{ type: 'set-node', id: 'wing', visible: true }];
  await writeFile(scene, '{}');
  await writeFile(plan, JSON.stringify({ operations, watch: ['wing'] }));
  let closed = 0;
  const errors = [];
  const messages = [];
  const calls = [];
  const options = {
    error: message => errors.push(message),
    log: message => messages.push(JSON.parse(message)),
    connect: async ({ tools }) => ({
      async callTool(name, args) {
        assert.ok(tools.includes(name));
        calls.push(name);
        if (name === 'scene_create') return { structuredContent: { sessionId: 'current', revision: 3 } };
        assert.equal(args.sessionId, 'current');
        if (name === 'scene_apply') {
          assert.deepEqual(args.operations, operations);
          assert.equal(args.expectedRevision, 3);
          return { structuredContent: { committed: true, revision: 4 } };
        }
        assert.equal(args.expectedRevision, 4);
        assert.equal(args.labels, true);
        assert.deepEqual(args.watch, ['wing']);
        return {
          content: [{ type: 'image', mimeType: 'image/png', data: 'YQ==' }],
          structuredContent: { sourceRevision: 4, shots: [{ labels: [{ id: 'wing', visible: true }] }],
            realism: { passed: false, checks: [{ check: 'albedo-out-of-range', status: 'fail', fix: 'Adjust the paint.' }] } },
        };
      },
      async exportAndWriteRecipe(path) {
        assert.ok(tools.includes('scene_export_recipe'));
        await writeFile(path, 'edited');
      },
      async close() { closed += 1; },
    }),
  };
  const args = [scene, '--plan', plan, '--out', output];
  assert.equal(await runReviewCommand(args, options), 1);
  assert.deepEqual(calls, ['scene_create', 'scene_apply', 'scene_review']);
  assert.equal(messages[0].checks[0].status, 'fail');
  assert.equal(await readFile(join(output, 'edited.cru'), 'utf8'), 'edited');
  assert.equal(await readFile(scene, 'utf8'), '{}');
  assert.equal(await runReviewCommand(args, options), 2);
  assert.match(errors.at(-1), /new directory/);
  assert.equal(closed, 1, 'an existing output must fail before launching another server');
});
