// The memory guard of render and review jobs: a job fails when the Node process or the live browser heap stays above its limit.

// The floors of the two limits: what a job with the smallest --memory gets. A larger --memory raises both (memoryGuardLimits).
export const NODE_RSS_LIMIT_BYTES = 512 * 1024 ** 2;
export const BROWSER_HEAP_LIMIT_BYTES = 256 * 1024 ** 2;
// Node RSS holds the budget plus the process itself (modules, the page-to-Node pipes, encoder buffers). The 384 MiB budget peaked
// under 180 MiB of RSS on a plain 1080p frame (#1696), so 128 MiB on top of the budget leaves the old 512 MiB at --memory 384.
const NODE_RSS_MARGIN_MIB = 128;
// The browser heap is the scene's JavaScript objects, a share of the budget; two thirds of 384 MiB is the old 256 MiB.
const BROWSER_HEAP_SHARE = 2 / 3;

function requireMemoryBudget(memoryMiB) {
  if (!Number.isFinite(memoryMiB) || memoryMiB < 0) {
    throw new RangeError(`The memory guard needs a memory budget of zero or more MiB, got ${memoryMiB}.`);
  }
}

/**
 * The two limits of a job that runs with `--memory memoryMiB`. They follow the budget instead of fixed constants (#1776, #1696),
 * so raising --memory (up to what the machine holds, see maximumMemoryMiB) raises the guard with it, and never below the floors above.
 */
export function memoryGuardLimits(memoryMiB = 0) {
  requireMemoryBudget(memoryMiB);
  return {
    nodeBytes: Math.max(NODE_RSS_LIMIT_BYTES, (memoryMiB + NODE_RSS_MARGIN_MIB) * 1024 ** 2),
    browserHeapBytes: Math.max(BROWSER_HEAP_LIMIT_BYTES, Math.ceil(memoryMiB * BROWSER_HEAP_SHARE) * 1024 ** 2),
  };
}

/**
 * The browser heap in use, counting only memory the page still holds.
 * `Runtime.getHeapUsage` also counts garbage that was not collected yet, and a scene with a physics bake
 * leaves tens of MiB of it behind on its first frame. Above the limit the heap is collected and read again,
 * so only memory that survives a collection (a real leak or a scene that really needs more) trips the guard.
 */
export async function sampleBrowserHeap(session, limitBytes = BROWSER_HEAP_LIMIT_BYTES) {
  let usage = await session.send('Runtime.getHeapUsage');
  if (usage.usedSize > limitBytes) {
    await session.send('HeapProfiler.collectGarbage');
    usage = await session.send('Runtime.getHeapUsage');
  }
  return usage.usedSize;
}

/**
 * Without `memoryMiB` the limits are the floors (512 MiB, 256 MiB);
 * the runtime passes its --memory so they follow the budget.
 */
export function exceedsMemoryGuard({ nodeBytes, browserHeapBytes, memoryMiB = 0 }) {
  const limits = memoryGuardLimits(memoryMiB);
  return nodeBytes > limits.nodeBytes || browserHeapBytes > limits.browserHeapBytes;
}

/**
 * The error an agent reads when the guard trips: which limit, what was observed, and what to change.
 * `maximumMemoryMiB` is the largest --memory this machine accepts; the advice to raise --memory appears only while there is room above `memoryMiB`.
 */
export function memoryGuardMessage({ subject, nodeBytes, browserHeapBytes, memoryMiB = 0, maximumMemoryMiB = 0 }) {
  const mebibytes = (bytes) => Math.round(bytes / 1024 ** 2);
  const limits = memoryGuardLimits(memoryMiB);
  const nodeLimitBytes = limits.nodeBytes;
  const raiseAdvice = maximumMemoryMiB > memoryMiB ? `Raise --memory (now ${memoryMiB}, at most ${maximumMemoryMiB} on this machine), or use` : 'Use';
  if (nodeBytes > nodeLimitBytes) {
    return `${subject} exceeded its Node RSS guard: ${mebibytes(nodeBytes)} MiB used, ${mebibytes(nodeLimitBytes)} MiB allowed. ${raiseAdvice} a smaller frame size.`;
  }
  return `${subject} exceeded its sampled browser heap guard: ${mebibytes(browserHeapBytes)} MiB used, ${mebibytes(limits.browserHeapBytes)} MiB allowed. ${raiseAdvice} a smaller frame size or fewer objects in the scene.`;
}
