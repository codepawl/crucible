import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSER_HEAP_LIMIT_BYTES, NODE_RSS_LIMIT_BYTES, exceedsMemoryGuard, memoryGuardLimits, memoryGuardMessage, sampleBrowserHeap } from '../scripts/agent-memory-guard.mjs';
import { MAXIMUM_MEMORY_MIB, MEMORY_CEILING_MIB, maximumMemoryMiB, memoryRangeError } from '../src/agent-scene-capabilities.js';

const MEBIBYTE = 1024 ** 2;

/** A browser heap whose uncollected garbage disappears on `HeapProfiler.collectGarbage`, as a page after a physics bake does. */
function fakeSession({ garbageBytes, liveBytes }) {
  const calls = [];
  let collected = false;
  return {
    calls,
    async send(method) {
      calls.push(method);
      if (method === 'HeapProfiler.collectGarbage') {
        collected = true;
        return {};
      }
      return { usedSize: collected ? liveBytes : liveBytes + garbageBytes };
    },
  };
}

test('uncollected garbage from the first frame does not trip the heap guard', async () => {
  const session = fakeSession({ garbageBytes: 300 * MEBIBYTE, liveBytes: 11 * MEBIBYTE });
  const heapBytes = await sampleBrowserHeap(session);
  assert.equal(heapBytes, 11 * MEBIBYTE);
  assert.deepEqual(session.calls, ['Runtime.getHeapUsage', 'HeapProfiler.collectGarbage', 'Runtime.getHeapUsage']);
  assert.equal(exceedsMemoryGuard({ nodeBytes: 200 * MEBIBYTE, browserHeapBytes: heapBytes }), false);
});

test('a heap under the limit is read once and never collected', async () => {
  const session = fakeSession({ garbageBytes: 0, liveBytes: 90 * MEBIBYTE });
  assert.equal(await sampleBrowserHeap(session), 90 * MEBIBYTE);
  assert.deepEqual(session.calls, ['Runtime.getHeapUsage']);
});

test('memory that survives a collection still trips the guard', async () => {
  const session = fakeSession({ garbageBytes: 50 * MEBIBYTE, liveBytes: BROWSER_HEAP_LIMIT_BYTES + MEBIBYTE });
  const heapBytes = await sampleBrowserHeap(session);
  assert.equal(heapBytes, BROWSER_HEAP_LIMIT_BYTES + MEBIBYTE);
  assert.equal(exceedsMemoryGuard({ nodeBytes: 0, browserHeapBytes: heapBytes }), true);
});

test('the Node limit is unchanged and still enforced', () => {
  assert.equal(NODE_RSS_LIMIT_BYTES, 512 * MEBIBYTE);
  assert.equal(exceedsMemoryGuard({ nodeBytes: NODE_RSS_LIMIT_BYTES + 1, browserHeapBytes: 0 }), true);
  assert.equal(exceedsMemoryGuard({ nodeBytes: NODE_RSS_LIMIT_BYTES, browserHeapBytes: BROWSER_HEAP_LIMIT_BYTES }), false);
});

const GIBIBYTE = 1024 ** 3;

test('the guard follows --memory: the floors at 384 MiB and below, larger limits above (#1776, #1696)', () => {
  for (const memoryMiB of [32, 192, 384]) {
    assert.deepEqual(memoryGuardLimits(memoryMiB), { nodeBytes: NODE_RSS_LIMIT_BYTES, browserHeapBytes: BROWSER_HEAP_LIMIT_BYTES });
  }
  const raised = memoryGuardLimits(1024);
  assert.equal(raised.nodeBytes, (1024 + 128) * MEBIBYTE);
  assert.equal(raised.browserHeapBytes, Math.ceil(1024 * 2 / 3) * MEBIBYTE);
  const nodeBytes = 700 * MEBIBYTE;
  assert.equal(exceedsMemoryGuard({ nodeBytes, browserHeapBytes: 0, memoryMiB: 384 }), true);
  assert.equal(exceedsMemoryGuard({ nodeBytes, browserHeapBytes: 0, memoryMiB: 1024 }), false);
  assert.equal(exceedsMemoryGuard({ nodeBytes: 0, browserHeapBytes: 300 * MEBIBYTE, memoryMiB: 384 }), true);
  assert.equal(exceedsMemoryGuard({ nodeBytes: 0, browserHeapBytes: 300 * MEBIBYTE, memoryMiB: 1024 }), false);
  assert.throws(() => memoryGuardLimits(-1), /zero or more MiB/);
});

test('the largest --memory is half of the RAM, between 384 and 4096 MiB', () => {
  assert.equal(maximumMemoryMiB(512 * MEBIBYTE), MAXIMUM_MEMORY_MIB);
  assert.equal(maximumMemoryMiB(2 * GIBIBYTE), 1024);
  assert.equal(maximumMemoryMiB(8 * GIBIBYTE), 4096);
  assert.equal(maximumMemoryMiB(64 * GIBIBYTE), MEMORY_CEILING_MIB);
  assert.throws(() => maximumMemoryMiB(0), /total memory in bytes/);
  assert.throws(() => maximumMemoryMiB(NaN), /total memory in bytes/);
});

test('a --memory above the machine maximum is refused with the maximum named', () => {
  const error = memoryRangeError(8192, maximumMemoryMiB(4 * GIBIBYTE));
  assert.match(error.message, /from 32 to 2048 MiB on this machine/);
  assert.match(error.message, /got 8192/);
});

test('the guard error names the limit and says how far --memory can be raised on this machine', () => {
  const raisable = memoryGuardMessage({ subject: 'Render job', nodeBytes: 900 * MEBIBYTE, browserHeapBytes: 0, memoryMiB: 384, maximumMemoryMiB: 2048 });
  assert.match(raisable, /Node RSS guard: 900 MiB used, 512 MiB allowed\. Raise --memory \(now 384, at most 2048 on this machine\)/);
  const atMaximum = memoryGuardMessage({ subject: 'Render job', nodeBytes: 900 * MEBIBYTE, browserHeapBytes: 0, memoryMiB: 384, maximumMemoryMiB: 384 });
  assert.doesNotMatch(atMaximum, /Raise --memory/);
  const heap = memoryGuardMessage({ subject: 'Review', nodeBytes: 0, browserHeapBytes: 700 * MEBIBYTE, memoryMiB: 1024, maximumMemoryMiB: 4096 });
  assert.match(heap, /700 MiB used, 683 MiB allowed\. Raise --memory \(now 1024, at most 4096/);
});
