// Bounded Web Worker / Node worker_threads pool executing CMSH0001 frames with transferable ArrayBuffers
// and per-worker BVH caching for parallel map baking and mesh optimization.
import {
  decodeBakeMapsChunkResponse,
  decodeDecimateExResponse,
  decodePackOptimizeResponse,
  decodeQuadRetopoResponse,
  decodeSegmentPartsResponse,
  encodeBakeMapsChunkRequest,
  encodeDecimateExRequest,
  encodePackOptimizeRequest,
  encodeQuadRetopoRequest,
  encodeSegmentPartsRequest,
} from '../../../src/mesh-kernel-codec.js';
import { createWasmMeshKernel } from '../../../src/mesh-kernel-wasm.js';
import {
  detectMeshWasmCapabilities,
  geometryToMeshData,
  resolveWasmModuleAndBytes,
} from './runtime.mjs';

const DEFAULT_MAX_WORKERS = 4;
const DEFAULT_MAX_QUEUE_SIZE = 1024;
const MAX_CACHED_JOB_KEYS = 8;
const MAX_JOB_ALIAS_ENTRIES = 32;
const CANONICAL_JOB_KEY_BASE = 0x1_0000_0000n;
const RECONSTRUCTED_ERRORS = { RangeError, TypeError, SyntaxError, ReferenceError };

function computeTypedArrayChecksum(typedArray) {
  if (!typedArray || typedArray.length === 0) {
    return 0;
  }
  const length = typedArray.length;
  const stride = Math.max(1, Math.floor(length / 16));
  let hash = length >>> 0;
  for (let index = 0; index < length; index += stride) {
    const value = typedArray[index];
    const scaled = Number.isFinite(value) ? Math.imul(Math.round(value * 10000), 2654435761) : 0;
    hash = (Math.imul(hash ^ scaled, 0x85ebca6b) >>> 0);
  }
  return hash >>> 0;
}

function meshFingerprint(rawMesh, normalizedMesh) {
  const positions = normalizedMesh.positions;
  const indices = rawMesh?.indices ?? normalizedMesh.cornerVertices;
  const uvs = rawMesh?.uvs ?? normalizedMesh.attributes?.corner?.uv?.data ?? null;
  const normals = normalizedMesh.attributes?.point?.normal?.data ?? null;
  return [
    positions.length,
    computeTypedArrayChecksum(positions),
    indices.length,
    computeTypedArrayChecksum(indices),
    uvs ? uvs.length : 0,
    computeTypedArrayChecksum(uvs),
    normals ? normals.length : 0,
    computeTypedArrayChecksum(normals),
  ].join(':');
}

function defaultWorkerCount() {
  const reported = typeof navigator === 'object' && Number.isInteger(navigator.hardwareConcurrency)
    ? navigator.hardwareConcurrency
    : 0;
  if (reported > 0) {
    return Math.min(reported, DEFAULT_MAX_WORKERS);
  }
  if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
    const osModule = process.getBuiltinModule('node:os');
    const cores = osModule?.availableParallelism?.() ?? osModule?.cpus?.().length ?? 4;
    return Math.max(1, Math.min(cores, DEFAULT_MAX_WORKERS));
  }
  return DEFAULT_MAX_WORKERS;
}

function workerEntryUrl() {
  const runningFromSource = /\/src\/[^/]+$/.test(import.meta.url);
  return new URL(runningFromSource ? './worker-entry.mjs' : './worker-entry.js', import.meta.url);
}

function createAbortError(signal) {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const message = signal?.reason !== undefined ? String(signal.reason) : 'Mesh WASM pool operation aborted.';
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function rebuildWorkerError(errorPayload) {
  const name = errorPayload?.name ?? 'Error';
  const message = errorPayload?.message ?? 'Mesh WASM worker failed.';
  const ErrorClass = RECONSTRUCTED_ERRORS[name] ?? Error;
  const reconstructed = new ErrorClass(message);
  if (ErrorClass === Error && name !== 'Error') {
    reconstructed.name = name;
  }
  return reconstructed;
}

function recordLruKey(lruList, key) {
  const existingIndex = lruList.indexOf(key);
  if (existingIndex >= 0) {
    lruList.splice(existingIndex, 1);
  } else if (lruList.length >= MAX_CACHED_JOB_KEYS) {
    lruList.shift();
  }
  lruList.push(key);
}

function recordLruMap(map, key, value, maxEntries = MAX_CACHED_JOB_KEYS) {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

function adaptNodeWorker(rawWorker, onMessage, onFailure) {
  rawWorker.on('message', onMessage);
  rawWorker.on('error', (error) => onFailure(error instanceof Error ? error : new Error(String(error))));
  rawWorker.on('messageerror', () => onFailure(new Error('Mesh WASM worker sent an unreadable message.')));
  rawWorker.on('exit', (exitCode) => {
    if (exitCode !== 0) {
      onFailure(new Error(`Mesh WASM worker exited unexpectedly with code ${exitCode}.`));
    }
  });
  return {
    post(payload, transfer = []) {
      rawWorker.postMessage(payload, transfer);
    },
    terminate() {
      return rawWorker.terminate();
    },
    ref() {
      rawWorker.ref?.();
    },
    unref() {
      rawWorker.unref?.();
    },
  };
}

function adaptBrowserWorker(rawWorker, onMessage, onFailure) {
  rawWorker.onmessage = (event) => onMessage(event.data);
  rawWorker.onerror = (event) => onFailure(new Error(event?.message || 'Mesh WASM Web Worker failed.'));
  rawWorker.onmessageerror = () => onFailure(new Error('Mesh WASM Web Worker sent an unreadable message.'));
  return {
    post(payload, transfer = []) {
      rawWorker.postMessage(payload, transfer);
    },
    terminate() {
      rawWorker.terminate();
      return Promise.resolve();
    },
    ref() {},
    unref() {},
  };
}

/**
 * Creates a bounded worker pool (`Web Worker` in browsers, `worker_threads` in Node) over `crucible_mesh_kernel_wasm.wasm`.
 * Falls back cleanly to single-threaded async execution when `workers <= 1` or workers are unavailable.
 */
export function createMeshWasmPool(options = {}) {
  const {
    wasmBytes,
    wasmUrl,
    wasmPath,
    workers: requestedWorkers,
    simd = true,
    maxQueueSize = DEFAULT_MAX_QUEUE_SIZE,
    workerFactory = null,
  } = options;

  const baseCapabilities = detectMeshWasmCapabilities();
  if (requestedWorkers !== undefined && (!Number.isInteger(requestedWorkers) || requestedWorkers < 0)) {
    throw new RangeError(`createMeshWasmPool: workers must be a non-negative integer; got ${requestedWorkers}.`);
  }
  if (!Number.isInteger(maxQueueSize) || maxQueueSize < 1) {
    throw new RangeError(`createMeshWasmPool: maxQueueSize must be a positive integer; got ${maxQueueSize}.`);
  }

  const targetWorkers = requestedWorkers ?? defaultWorkerCount();
  const useWorkers = targetWorkers > 1 && (baseCapabilities.workers || typeof workerFactory === 'function');
  const activeWorkerTarget = useWorkers ? targetWorkers : 0;

  let closed = false;
  let initializationPromise = null;
  let inlineKernel = null;
  let inlineCachedKeys = [];
  let wasmArtifacts = null;
  let nextMessageId = 1;
  let activeInlineTaskCount = 0;

  const workerEntries = [];
  const pendingQueue = [];
  const hostBakeJobCache = new Map();
  const jobKeyAliasMap = new Map();
  const canonicalMeshKeys = new WeakMap();
  let nextCanonicalJobId = 1n;

  function evictCachedJobKey(keyString) {
    const inlineIndex = inlineCachedKeys.indexOf(keyString);
    if (inlineIndex >= 0) {
      inlineCachedKeys.splice(inlineIndex, 1);
    }
    for (const entry of workerEntries) {
      const workerIndex = entry.cachedJobKeys.indexOf(keyString);
      if (workerIndex >= 0) {
        entry.cachedJobKeys.splice(workerIndex, 1);
      }
    }
  }
  const poolStats = {
    queued: 0,
    active: 0,
    completed: 0,
    failed: 0,
    workersSpawned: 0,
    cacheHits: 0,
  };

  function buildCapabilities() {
    return Object.freeze({
      wasm: baseCapabilities.wasm,
      simd: baseCapabilities.simd && simd !== false,
      workers: useWorkers,
      workerType: useWorkers ? baseCapabilities.workerType : 'inline',
      maxWorkers: activeWorkerTarget,
    });
  }

  async function spawnWorkerEntry(entryUrl, artifacts) {
    let rawWorker;
    let isNodeWorker = false;
    if (typeof workerFactory === 'function') {
      rawWorker = workerFactory(entryUrl);
      isNodeWorker = typeof rawWorker?.on === 'function';
    } else if (baseCapabilities.workerType === 'worker_threads') {
      const workerThreadsSpecifier = 'node:worker_threads';
      const { Worker: NodeWorker } = await import(/* @vite-ignore */ workerThreadsSpecifier);
      rawWorker = new NodeWorker(entryUrl, { execArgv: [] });
      isNodeWorker = true;
    } else {
      rawWorker = new Worker(entryUrl, { type: 'module' });
      isNodeWorker = false;
    }

    const entry = {
      transport: null,
      ready: false,
      busy: false,
      terminated: false,
      cachedJobKeys: [],
      activeRequest: null,
      readyCallbacks: [],
      pendingResponses: new Map(),
    };

    const failEntry = (error) => {
      if (entry.terminated) {
        return;
      }
      entry.terminated = true;
      entry.busy = false;
      for (const callback of entry.readyCallbacks.splice(0)) {
        callback.reject(error);
      }
      for (const pending of entry.pendingResponses.values()) {
        pending.reject(error);
      }
      entry.pendingResponses.clear();
      if (entry.activeRequest) {
        const current = entry.activeRequest;
        entry.activeRequest = null;
        poolStats.active = Math.max(0, poolStats.active - 1);
        poolStats.failed += 1;
        current.reject(error);
      }
      const index = workerEntries.indexOf(entry);
      if (index >= 0) {
        workerEntries.splice(index, 1);
      }
      scheduleNext();
    };

    const handleMessage = (message) => {
      if (!message || typeof message !== 'object') {
        return;
      }
      if (message.type === 'ready') {
        entry.ready = true;
        for (const callback of entry.readyCallbacks.splice(0)) {
          callback.resolve();
        }
        return;
      }
      const { id } = message;
      if (id !== undefined && entry.pendingResponses.has(id)) {
        const pending = entry.pendingResponses.get(id);
        entry.pendingResponses.delete(id);
        if (message.ok) {
          pending.resolve(message);
        } else {
          pending.reject(rebuildWorkerError(message.error));
        }
      }
    };

    entry.transport = isNodeWorker
      ? adaptNodeWorker(rawWorker, handleMessage, failEntry)
      : adaptBrowserWorker(rawWorker, handleMessage, failEntry);

    if (!isNodeWorker) {
      // Browser workers attach onmessage synchronously; wait briefly for ready or proceed on init response.
      entry.ready = true;
    } else {
      await new Promise((resolveReady, rejectReady) => {
        if (entry.ready) {
          resolveReady();
          return;
        }
        entry.readyCallbacks.push({ resolve: resolveReady, reject: rejectReady });
      });
    }

    const initId = nextMessageId++;
    const initPromise = new Promise((resolveInit, rejectInit) => {
      entry.pendingResponses.set(initId, { resolve: resolveInit, reject: rejectInit });
    });

    try {
      entry.transport.post({ id: initId, type: 'init', wasmSource: artifacts.wasmModule });
    } catch {
      const bytesCopy = artifacts.wasmBytes
        ? artifacts.wasmBytes.slice()
        : new Uint8Array(0);
      entry.transport.post(
        { id: initId, type: 'init', wasmSource: bytesCopy.buffer },
        bytesCopy.byteLength > 0 ? [bytesCopy.buffer] : [],
      );
    }

    await initPromise;
    entry.transport.unref();
    poolStats.workersSpawned += 1;
    return entry;
  }

  async function ensureInitialized() {
    if (closed) {
      throw new Error('MeshWasmPool has been closed.');
    }
    if (!baseCapabilities.wasm) {
      throw new Error('WebAssembly is not supported in this runtime.');
    }
    if (!initializationPromise) {
      initializationPromise = (async () => {
        wasmArtifacts = await resolveWasmModuleAndBytes({ wasmBytes, wasmUrl, wasmPath });
        if (!useWorkers) {
          inlineKernel = await createWasmMeshKernel(wasmArtifacts.wasmModule);
          return;
        }
        const entryUrl = workerEntryUrl();
        const spawned = await Promise.all(
          Array.from({ length: activeWorkerTarget }, () => spawnWorkerEntry(entryUrl, wasmArtifacts)),
        );
        if (closed) {
          await Promise.all(spawned.map((entry) => entry.transport.terminate()));
          throw new Error('MeshWasmPool was closed during initialization.');
        }
        workerEntries.push(...spawned);
      })().catch((error) => {
        initializationPromise = null;
        throw error;
      });
    }
    await initializationPromise;
  }

  function decodeResponseForTask(task, responseBytes) {
    if (task.kind === 'bakeMapsChunk') {
      return decodeBakeMapsChunkResponse(responseBytes);
    }
    if (task.kind === 'packOptimize') {
      return decodePackOptimizeResponse(responseBytes);
    }
    if (task.kind === 'quadRetopo') {
      return decodeQuadRetopoResponse(responseBytes);
    }
    if (task.kind === 'decimate') {
      return decodeDecimateExResponse(responseBytes);
    }
    if (task.kind === 'segmentParts') {
      return decodeSegmentPartsResponse(responseBytes);
    }
    throw new TypeError(`Unknown pool task kind: ${task.kind}.`);
  }

  function encodeRequestForTask(task, workerCacheKeys) {
    if (task.kind === 'bakeMapsChunk') {
      const { payload } = task;
      const jobKeyString = String(payload.jobKey);
      const alreadyCached = workerCacheKeys.includes(jobKeyString);
      if (alreadyCached) {
        poolStats.cacheHits += 1;
      }
      const cachedEntry = hostBakeJobCache.get(jobKeyString);
      const shouldSendMesh = !alreadyCached;
      const meshToSend = shouldSendMesh ? (payload.mesh ?? cachedEntry?.mesh ?? null) : null;
      const highMeshToSend = shouldSendMesh ? (payload.highMesh ?? cachedEntry?.highMesh ?? null) : null;
      if (shouldSendMesh && meshToSend) {
        recordLruKey(workerCacheKeys, jobKeyString);
      }
      return encodeBakeMapsChunkRequest({
        ...payload,
        hasMesh: Boolean(shouldSendMesh && meshToSend),
        mesh: meshToSend,
        highMesh: highMeshToSend,
      });
    }
    if (task.kind === 'packOptimize') {
      return encodePackOptimizeRequest(task.payload);
    }
    if (task.kind === 'quadRetopo') {
      return encodeQuadRetopoRequest(task.payload.mesh, task.payload.options);
    }
    if (task.kind === 'decimate') {
      return encodeDecimateExRequest(task.payload.mesh, task.payload.options);
    }
    if (task.kind === 'segmentParts') {
      return encodeSegmentPartsRequest(task.payload.mesh, task.payload.options);
    }
    throw new TypeError(`Unknown pool task kind: ${task.kind}.`);
  }

  function runTaskInline(task) {
    activeInlineTaskCount += 1;
    poolStats.active += 1;
    try {
      let decoded;
      if (task.kind === 'bakeMapsChunk') {
        const { payload } = task;
        const jobKeyString = String(payload.jobKey);
        const alreadyCached = inlineCachedKeys.includes(jobKeyString);
        if (alreadyCached) {
          poolStats.cacheHits += 1;
        }
        const cachedEntry = hostBakeJobCache.get(jobKeyString);
        const shouldSendMesh = !alreadyCached;
        const meshToSend = shouldSendMesh ? (payload.mesh ?? cachedEntry?.mesh ?? null) : null;
        const highMeshToSend = shouldSendMesh ? (payload.highMesh ?? cachedEntry?.highMesh ?? null) : null;
        if (shouldSendMesh && meshToSend) {
          recordLruKey(inlineCachedKeys, jobKeyString);
        }
        decoded = inlineKernel.bakeMapsChunk({
          ...payload,
          hasMesh: Boolean(shouldSendMesh && meshToSend),
          mesh: meshToSend,
          highMesh: highMeshToSend,
        });
      } else if (task.kind === 'packOptimize') {
        decoded = inlineKernel.packOptimize(task.payload);
      } else if (task.kind === 'quadRetopo') {
        decoded = inlineKernel.quadRetopo(task.payload.mesh, task.payload.options);
      } else if (task.kind === 'decimate') {
        decoded = inlineKernel.decimateMeshEx(task.payload.mesh, task.payload.options);
      } else if (task.kind === 'segmentParts') {
        decoded = inlineKernel.segmentParts(task.payload.mesh, task.payload.options);
      }
      poolStats.completed += 1;
      if (!task.aborted) {
        task.cleanup();
        task.resolve(decoded);
      }
    } catch (error) {
      poolStats.failed += 1;
      if (!task.aborted) {
        task.cleanup();
        task.reject(error);
      }
    } finally {
      activeInlineTaskCount -= 1;
      poolStats.active = Math.max(0, poolStats.active - 1);
      scheduleNext();
    }
  }

  function dispatchToWorker(entry, task) {
    entry.busy = true;
    entry.activeRequest = task;
    entry.transport.ref();
    poolStats.active += 1;

    let frameBytes;
    try {
      frameBytes = encodeRequestForTask(task, entry.cachedJobKeys);
    } catch (error) {
      entry.busy = false;
      entry.activeRequest = null;
      entry.transport.unref();
      poolStats.active = Math.max(0, poolStats.active - 1);
      poolStats.failed += 1;
      task.cleanup();
      task.reject(error);
      scheduleNext();
      return;
    }

    const messageId = nextMessageId++;
    const responsePromise = new Promise((resolveMessage, rejectMessage) => {
      entry.pendingResponses.set(messageId, { resolve: resolveMessage, reject: rejectMessage });
    });

    const canTransfer = frameBytes.byteOffset === 0 && frameBytes.byteLength === frameBytes.buffer.byteLength;
    const transferList = canTransfer ? [frameBytes.buffer] : [];
    entry.transport.post(
      {
        id: messageId,
        type: 'exec',
        frameBuffer: frameBytes.buffer,
        byteOffset: frameBytes.byteOffset,
        byteLength: frameBytes.byteLength,
      },
      transferList,
    );

    responsePromise.then(
      (message) => {
        if (entry.terminated) {
          return;
        }
        entry.busy = false;
        entry.activeRequest = null;
        poolStats.active = Math.max(0, poolStats.active - 1);
        if (pendingQueue.length === 0) {
          entry.transport.unref();
        }
        if (task.aborted) {
          scheduleNext();
          return;
        }
        try {
          const responseBytes = message.responseBuffer instanceof ArrayBuffer
            ? new Uint8Array(message.responseBuffer, message.byteOffset ?? 0, message.byteLength ?? message.responseBuffer.byteLength)
            : new Uint8Array(message.responseBuffer);
          const decoded = decodeResponseForTask(task, responseBytes);
          poolStats.completed += 1;
          task.cleanup();
          task.resolve(decoded);
        } catch (error) {
          poolStats.failed += 1;
          task.cleanup();
          task.reject(error);
        }
        scheduleNext();
      },
      (error) => {
        if (entry.terminated) {
          return;
        }
        entry.busy = false;
        entry.activeRequest = null;
        poolStats.active = Math.max(0, poolStats.active - 1);
        poolStats.failed += 1;
        if (pendingQueue.length === 0) {
          entry.transport.unref();
        }
        if (!task.aborted) {
          task.cleanup();
          task.reject(error);
        }
        scheduleNext();
      },
    );
  }

  function scheduleNext() {
    if (closed || pendingQueue.length === 0) {
      return;
    }
    if (!useWorkers) {
      if (inlineKernel && activeInlineTaskCount === 0) {
        const nextTask = pendingQueue.shift();
        poolStats.queued = pendingQueue.length;
        runTaskInline(nextTask);
      }
      return;
    }
    for (const entry of workerEntries) {
      if (pendingQueue.length === 0) {
        break;
      }
      if (!entry.busy && !entry.terminated) {
        const nextTask = pendingQueue.shift();
        poolStats.queued = pendingQueue.length;
        dispatchToWorker(entry, nextTask);
      }
    }
  }

  function enqueueTask(kind, payload, { signal } = {}) {
    if (closed) {
      return Promise.reject(new Error('MeshWasmPool has been closed.'));
    }
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }
    if (pendingQueue.length >= maxQueueSize) {
      return Promise.reject(new RangeError(`MeshWasmPool queue limit (${maxQueueSize}) exceeded.`));
    }

    return new Promise((resolveTask, rejectTask) => {
      const task = {
        kind,
        payload,
        aborted: false,
        resolve: resolveTask,
        reject: rejectTask,
        cleanup: () => {},
      };

      if (signal) {
        const onAbort = () => {
          if (task.aborted) {
            return;
          }
          task.aborted = true;
          const queuedIndex = pendingQueue.indexOf(task);
          if (queuedIndex >= 0) {
            pendingQueue.splice(queuedIndex, 1);
            poolStats.queued = pendingQueue.length;
          }
          task.cleanup();
          rejectTask(createAbortError(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        task.cleanup = () => signal.removeEventListener('abort', onAbort);
      }

      pendingQueue.push(task);
      poolStats.queued = pendingQueue.length;

      const alreadyInitialized = (useWorkers && workerEntries.length > 0) || (!useWorkers && inlineKernel);
      if (alreadyInitialized) {
        scheduleNext();
        return;
      }

      ensureInitialized().then(
        () => {
          if (task.aborted || closed) {
            return;
          }
          scheduleNext();
        },
        (error) => {
          const queuedIndex = pendingQueue.indexOf(task);
          if (queuedIndex >= 0) {
            pendingQueue.splice(queuedIndex, 1);
            poolStats.queued = pendingQueue.length;
          }
          if (!task.aborted) {
            task.cleanup();
            rejectTask(error);
          }
        },
      );
    });
  }

  const pool = {
    capabilities: buildCapabilities(),
    get workerCount() {
      return workerEntries.length > 0 ? workerEntries.length : activeWorkerTarget;
    },
    stats() {
      return {
        ...poolStats,
        queued: pendingQueue.length,
        activeWorkers: workerEntries.filter((entry) => !entry.terminated).length,
      };
    },
    async ready() {
      await ensureInitialized();
      return pool;
    },
    bakeMapsChunk(request = {}, taskOptions = {}) {
      const requestedJobKey = BigInt(request.jobKey ?? 0);
      const requestedKeyString = String(requestedJobKey);
      const hasMeshInput = Boolean(request.hasMesh ?? request.mesh);
      const hasHighMesh = Boolean(request.highMesh);
      let resolvedJobKey = requestedJobKey;

      if (hasMeshInput && request.mesh) {
        const normalizedMesh = geometryToMeshData(request.mesh);
        const normalizedHigh = hasHighMesh ? geometryToMeshData(request.highMesh) : null;
        if (!hasHighMesh) {
          const signature = meshFingerprint(request.mesh, normalizedMesh);
          const cached = canonicalMeshKeys.get(normalizedMesh.positions);
          if (cached && cached.signature === signature) {
            resolvedJobKey = cached.canonicalKey;
          } else {
            resolvedJobKey = CANONICAL_JOB_KEY_BASE + nextCanonicalJobId++;
            canonicalMeshKeys.set(normalizedMesh.positions, { signature, canonicalKey: resolvedJobKey });
          }
          recordLruMap(jobKeyAliasMap, requestedKeyString, resolvedJobKey, MAX_JOB_ALIAS_ENTRIES);
        } else {
          jobKeyAliasMap.delete(requestedKeyString);
        }
        const resolvedKeyString = String(resolvedJobKey);
        const previousEntry = hostBakeJobCache.get(resolvedKeyString);
        recordLruMap(hostBakeJobCache, resolvedKeyString, { mesh: normalizedMesh, highMesh: normalizedHigh });
        if (previousEntry && (hasHighMesh || Boolean(previousEntry.highMesh) !== hasHighMesh || resolvedJobKey < CANONICAL_JOB_KEY_BASE)) {
          evictCachedJobKey(resolvedKeyString);
        }
      } else if (jobKeyAliasMap.has(requestedKeyString)) {
        resolvedJobKey = jobKeyAliasMap.get(requestedKeyString);
      }

      const cachedEntry = hostBakeJobCache.get(String(resolvedJobKey));
      const normalizedPayload = {
        jobKey: resolvedJobKey,
        hasMesh: hasMeshInput,
        mesh: cachedEntry?.mesh ?? (request.mesh ? geometryToMeshData(request.mesh) : null),
        highMesh: cachedEntry?.highMesh ?? (hasHighMesh ? geometryToMeshData(request.highMesh) : null),
        mapKind: typeof request.name === 'string' ? request.name : (request.mapKind ?? 'ao'),
        resolution: request.resolution ?? 512,
        texelStart: request.texelStart ?? 0,
        texelCount: request.texelCount,
        rays: request.rays ?? 16,
        distance: request.distance ?? 0,
        radius: request.radius ?? 0,
        gain: request.gain ?? 1,
        seed: request.seed ?? 0,
        sign: request.sign ?? 1,
        texelTriangles: request.texelTriangles ?? request.triangles ?? null,
        texelPoints: request.texelPoints ?? request.points ?? null,
      };
      return enqueueTask('bakeMapsChunk', normalizedPayload, taskOptions);
    },
    packOptimize(request = {}, taskOptions = {}) {
      return enqueueTask('packOptimize', request, taskOptions);
    },
    quadRetopoAsync(mesh, retopoOptions = {}, taskOptions = {}) {
      return enqueueTask('quadRetopo', { mesh, options: retopoOptions }, taskOptions);
    },
    decimateAsync(mesh, decimateOptions = {}, taskOptions = {}) {
      return enqueueTask('decimate', { mesh, options: decimateOptions }, taskOptions);
    },
    segmentPartsAsync(mesh, segmentOptions = {}, taskOptions = {}) {
      return enqueueTask('segmentParts', { mesh, options: segmentOptions }, taskOptions);
    },
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      const closeError = new Error('MeshWasmPool was closed.');
      while (pendingQueue.length > 0) {
        const task = pendingQueue.shift();
        task.aborted = true;
        task.cleanup();
        task.reject(closeError);
      }
      poolStats.queued = 0;

      const entriesToTerminate = workerEntries.splice(0);
      await Promise.all(
        entriesToTerminate.map(async (entry) => {
          entry.terminated = true;
          entry.busy = false;
          for (const callback of entry.readyCallbacks.splice(0)) {
            callback.reject(closeError);
          }
          for (const pending of entry.pendingResponses.values()) {
            pending.reject(closeError);
          }
          entry.pendingResponses.clear();
          if (entry.activeRequest) {
            const current = entry.activeRequest;
            entry.activeRequest = null;
            current.cleanup();
            current.reject(closeError);
          }
          await entry.transport.terminate();
        }),
      );
      hostBakeJobCache.clear();
      jobKeyAliasMap.clear();
      inlineCachedKeys = [];
      inlineKernel = null;
    },
    terminate() {
      return pool.close();
    },
    dispose() {
      return pool.close();
    },
  };

  return pool;
}
