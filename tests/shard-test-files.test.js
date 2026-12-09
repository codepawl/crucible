import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { assignShards, formatShardSummary, medianOf, mergeTimings, summarizeShardTimings } from '../scripts/shard-test-files.mjs';

const timings = { 'tests/a.test.js': 90, 'tests/b.test.js': 60, 'tests/c.test.js': 50, 'tests/d.test.js': 40, 'tests/e.test.js': 10 };
const names = Object.keys(timings);

test('timed files are dealt longest first to the lightest shard', () => {
  const shards = assignShards(names, timings, 2);
  const total = shard => names.filter(name => shards.get(name) === shard).reduce((sum, name) => sum + timings[name], 0);
  assert.equal(total(0), 130);
  assert.equal(total(1), 120);
  assert.deepEqual(assignShards(names, timings, 2), shards);
});

test('a file without a timing lands in one shard and moves no other file', () => {
  const before = assignShards(names, timings, 3);
  const after = assignShards([...names, 'tests/new.test.js'], timings, 3);
  assert.equal(after.size, names.length + 1);
  for (const name of names) assert.equal(after.get(name), before.get(name));
  assert.ok(after.get('tests/new.test.js') >= 0 && after.get('tests/new.test.js') < 3);
});

test('files without a timing go to the lightest shard by the median timing and never move a timed file', () => {
  const before = assignShards(names, timings, 2);
  const withNew = assignShards([...names, 'tests/new-a.test.js', 'tests/new-b.test.js'], timings, 2);
  for (const name of names) assert.equal(withNew.get(name), before.get(name));
  // Median timing is 50; shard 0 holds 130 and shard 1 holds 120, so the first new file goes to shard 1, the second to shard 0.
  assert.equal(withNew.get('tests/new-a.test.js'), 1);
  assert.equal(withNew.get('tests/new-b.test.js'), 0);
});

test('the hash option keeps untimed files on their name hash', () => {
  const first = assignShards([...names, 'tests/new.test.js'], timings, 3, { untimed: 'hash' });
  const second = assignShards([...names, 'tests/new.test.js', 'tests/other.test.js'], timings, 3, { untimed: 'hash' });
  assert.equal(first.get('tests/new.test.js'), second.get('tests/new.test.js'));
});

test('the median of repeated measurements is what the timings keep', () => {
  assert.equal(medianOf([300, 100, 200]), 200);
  assert.equal(medianOf([100, 200]), 150);
});

test('the workflow matrix and the shard count in its test command agree', () => {
  const workflow = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
  const matrix = workflow.match(/shard: \[([\d, ]+)\]/)[1].split(',').map(Number);
  const count = Number(workflow.match(/shard-test-files\.mjs \$\{\{ matrix\.shard \}\} (\d+)/)[1]);
  assert.deepEqual(matrix, Array.from({ length: count }, (_, index) => index + 1));
});

test('the coverage gate expects as many shards as the workflow matrix has', () => {
  const workflow = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
  const matrix = workflow.match(/shard: \[([\d, ]+)\]/)[1].split(',');
  const expected = Number(workflow.match(/coverage-gate\.mjs [^\n]*--expect-shards (\d+)/)[1]);
  assert.equal(expected, matrix.length);
});

test('merging no timings files refuses instead of wiping the timings', async () => {
  const { mergeTimings } = await import('../scripts/shard-test-files.mjs');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const folder = mkdtempSync(join(tmpdir(), 'crucible-timings-'));
  try {
    const destination = join(folder, 'test-timings.json');
    writeFileSync(destination, '{"tests/a.test.js":5}\n');
    assert.throws(() => mergeTimings([], destination), /needs at least one timings file/);
    assert.equal(readFileSync(destination, 'utf8'), '{"tests/a.test.js":5}\n');
    const first = join(folder, 'one.json');
    writeFileSync(first, '{"tests/a.test.js":7,"tests/b.test.js":3}');
    mergeTimings([first], destination);
    assert.deepEqual(JSON.parse(readFileSync(destination, 'utf8')), { 'tests/a.test.js': 7, 'tests/b.test.js': 3 });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('mergeTimings skips non-test helper entries and summarizeShardTimings flags imbalance and slow files', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const folder = mkdtempSync(join(tmpdir(), 'crucible-summary-'));
  try {
    const s1 = join(folder, 'timings-1.json');
    const s2 = join(folder, 'timings-2.json');
    const out = join(folder, 'merged.json');
    writeFileSync(s1, JSON.stringify({ 'tests/slow.test.js': 190000, 'tests/support/cook.js': 5000 }));
    writeFileSync(s2, JSON.stringify({ 'tests/fast.test.js': 50000 }));
    mergeTimings([s1, s2], out);
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), {
      'tests/fast.test.js': 50000,
      'tests/slow.test.js': 190000,
    });

    const summary = summarizeShardTimings([s1, s2]);
    assert.equal(summary.shards.length, 2);
    assert.equal(summary.minMs, 50000);
    assert.equal(summary.maxMs, 190000);
    assert.equal(summary.warnings.length, 2);
    const markdown = formatShardSummary(summary, { runId: '999' });
    assert.match(markdown, /### Test shard balance/);
    assert.match(markdown, /tests\/slow\.test\.js/);
    assert.match(markdown, /--from-run 999/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
