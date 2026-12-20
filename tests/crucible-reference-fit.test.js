import assert from 'node:assert/strict';
import test from 'node:test';
import { referenceComparison, SAMPLE_SIDE } from '../bin/crucible-reference-fit.mjs';
import { preferFrame } from '../bin/crucible-review-selection.mjs';
import { reviewBeforeDelivery, parseVisualDecision, surfaceAdvice } from '../bin/crucible-visual-review.mjs';

function square(left, value = 220) {
  const bytes = new Uint8Array(SAMPLE_SIDE * SAMPLE_SIDE * 3);
  for (let y = 36; y < 60; y++) {
    for (let x = left; x < left + 24; x++) {
      bytes.set([value, value, value], (y * SAMPLE_SIDE + x) * 3);
    }
  }
  return bytes;
}

test('reference hints distinguish a misplaced subject, dark surfaces and a colour cast', () => {
  const compare = referenceComparison(square(36));
  assert.equal(compare(square(36)).error, 0);
  const moved = compare(square(68));
  assert.ok(moved.error > compare(square(37)).error);
  assert.match(moved.hints, /Edge centre .*right|Edge centre .*centre/);
  const dark = compare(square(36, 90));
  assert.ok(dark.error > 0);
  assert.match(dark.hints, /centre .* to /);
  const tinted = square(36).map((v, i) => i % 3 ? v : 0);
  assert.ok(compare(tinted).error > 0);
  assert.throws(() => compare([]), /RGB/);
  const flat = square(36, 0);
  assert.doesNotMatch(referenceComparison(flat)(flat).hints, /Edge centre/);
});

const edit = { decision: 'repair', ready: false, evidence: 'The handle is missing.',
  operations: [{ type: 'set-node', id: 'rim', translation: [0, 1, 0] }] };
const polish = { ...edit, quality: 8, ready: true, evidence: 'Complete, a smaller highlight could help.' };
const accept = { decision: 'accept', ready: true, quality: 8, evidence: 'Connected and readable.' };
const stop = { decision: 'stop', ready: false, evidence: 'A broken joint remains.' };

function run(decisions, errors, fault, sheet) {
  const saved = [];
  const restored = [];
  const snapshots = [{ nodes: [], camera: { fov: 45 } }];
  const client = {
    async callTool(name, args) {
      const revision = snapshots.length - 1;
      const snapshot = snapshots[revision];
      const send = structuredContent => ({ structuredContent });
      if (name === 'scene_export_recipe') return send({ recipe: snapshot, revision });
      if (name === 'scene_look') return { ...send({ revision }), content: [{ type: 'image', mimeType: 'image/png', data: 'image' + revision }] };
      assert.equal(args.expectedRevision, revision);
      if (name === 'scene_apply') snapshots.push({ ...snapshot, camera: { fov: 45 + revision + 1 } });
      else {
        assert.equal(name, 'scene_restore');
        restored.push(args.revision);
        if (fault === 'rejected') return { isError: true, content: [{ type: 'text', text: 'Wrong revision' }] };
        if (fault === 'stale') return send({ committed: true, revision });
        snapshots.push(fault === 'different' ? snapshot : structuredClone(snapshots[args.revision]));
      }
      return send({ committed: true, revision: revision + 1 });
    },
  };
  const result = reviewBeforeDelivery({
    client, sessionId: 'test', prompt: 'Cup', hasReference: true,
    meter: { sheet, measure: () => ({ error: errors.shift(), hints: 'Regional brightness' }) },
    decide({ index, sheet: proof, text }) {
      if (sheet && index === 2) {
        assert.equal(proof, 'proof');
        assert.match(text, /TOP LEFT is the reference/);
      }
      return decisions[index];
    },
    onCommit(revision) { saved.push(revision); },
  });
  return { saved, restored, result };
}

test('a regression restores the approved revision and returns its exact bytes', async () => {
  const { result, saved, restored } = run([edit, polish, accept], [4, 9, 20]);
  const review = await result;
  assert.deepEqual(restored, [1]);
  assert.deepEqual(saved, [1, 2, 3]);
  assert.equal(review.revision, 3);
  assert.equal(review.selected, 1);
  assert.equal(review.passes[1].errorToReference, 9);
  assert.equal(review.image.data, 'image1');
});

test('eligibility outranks a close pixel match, and a failed polish can fall back only to an approved image', async () => {
  assert.equal((await run([edit, accept], [0, 20]).result).selected, 1);
  assert.equal((await run([polish, stop], [20, 1]).result).selected, 0);
  assert.equal((await run([polish, { ...accept, quality: 10 }], [10, 11]).result).selected, 1);
  const rejected = run([edit, stop], [3, 18]);
  await assert.rejects(rejected.result, /broken joint/);
  assert.deepEqual(rejected.restored, [0]);
  assert.throws(() => parseVisualDecision({ ...stop, ready: true }), /ready/);
  assert.throws(() => parseVisualDecision({ ...accept, ready: false }), /ready/);
});

test('a stale, rejected or inconsistent restore cannot deliver a mismatched PNG', async () => {
  for (const fault of ['stale', 'rejected', 'different']) {
    const { saved, result } = run([polish, accept], [3, 15], fault);
    await assert.rejects(result, /restor/i);
    assert.deepEqual(saved, [1]);
  }
});

test('a repeated frame cannot keep an earlier approval after a visible blocker is found', () => {
  const prior = { image: { data: 'same' }, ready: true, quality: 9, error: 4 };
  const reassessed = { ...prior, ready: false, quality: 5 };
  assert.equal(preferFrame(prior, reassessed), reassessed);
});

test('material guidance includes optical controls where needed and keeps unrelated prompts short', () => {
  assert.equal(surfaceAdvice({ nodes: [{ id: 'brass' }], materials: [] }), '');
  const tips = surfaceAdvice({ nodes: [{ id: '窓' }], materials: [{ id: 'pond' }] });
  assert.match(tips, /transmission 1/);
  assert.match(tips, /waterPreset/);
  const patch = lightDirection => parseVisualDecision({ ...edit, operations: [{ type: 'set-environment', environment: { lightDirection } }] });
  assert.ok(patch([3, 4, 2]));
  for (const value of [[0, 0, 0], [1], [0, 1, Infinity], [0, null, 2], [10, 200, 0]]) {
    assert.throws(() => patch(value), /local edits/);
  }
});
test('the final comparison can approve a better earlier frame despite a higher measured error', async () => {
  const sheet = images => {
    assert.deepEqual(images.map(image => image.data), ['image0', 'image1', 'image2']);
    return 'proof';
  };
  const { result, restored } = run([edit, edit, { ...accept, choice: 2 }], [10, 11, 5], null, sheet);
  const chosen = await result;
  assert.equal(chosen.selected, 1);
  assert.equal(chosen.passes.at(-1).selected, 1);
  assert.deepEqual(restored, [1]);
  assert.equal(chosen.image.data, 'image1');
});

test('invalid sheet choices fail closed and a withheld image still keeps the preferred draft', async () => {
  const sheet = () => 'proof';
  for (const choice of [0, 4, '2', undefined]) {
    await assert.rejects(run([edit, edit, { ...accept, choice }], [4, 2, 8], null, sheet).result, /Select an existing render/);
  }
  const rejected = run([edit, edit, { ...stop, choice: 1 }], [4, 2, 8], null, sheet);
  await assert.rejects(rejected.result, /broken joint/);
  assert.deepEqual(rejected.restored, [0]);
});
test('opposing long diagonals warrant a perspective check, weak or symmetric evidence does not', () => {
  function ramp(sign, both = false) {
    const pixels = square(0, 0);
    for (let x = 0; x < SAMPLE_SIDE; x++) {
      for (let y = 0; y < SAMPLE_SIDE; y++) {
        const offset = (x - SAMPLE_SIDE / 2) * 0.56;
        if (Math.abs(y - 48 - sign * offset) < 2 || (both && Math.abs(y - 48 + sign * offset) < 2)) {
          pixels.fill(210, (y * SAMPLE_SIDE + x) * 3, (y * SAMPLE_SIDE + x + 1) * 3);
        }
      }
    }
    return pixels;
  }
  const compare = referenceComparison(ramp(-1));
  assert.match(compare(ramp(1)).perspective, /down to the right.*up to the right/);
  assert.equal(compare(ramp(-1)).perspective, undefined);
  assert.equal(compare(ramp(1, true)).perspective, undefined);
  assert.equal(compare(square(20)).perspective, undefined);
});