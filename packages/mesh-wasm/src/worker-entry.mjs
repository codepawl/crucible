// Self-contained worker entrypoint for Crucible mesh-wasm (browser Web Worker and Node worker_threads).
// Zero static node:fs or DOM/WebGL/WebGPU imports.

const SIMD_PROBE_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x17, 0x01, 0x15, 0x00,
  0xfd, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0x1a, 0x0b,
]);

let wasmExports = null;

function isSimdAvailable() {
  return typeof WebAssembly === 'object'
    && typeof WebAssembly.validate === 'function'
    && WebAssembly.validate(SIMD_PROBE_BYTES);
}

async function initializeWasm(wasmSource) {
  if (!wasmSource) {
    throw new TypeError('Mesh WASM worker init requires wasmSource (WebAssembly.Module or bytes).');
  }
  const instantiated = wasmSource instanceof WebAssembly.Module
    ? await WebAssembly.instantiate(wasmSource, {})
    : await WebAssembly.instantiate(wasmSource, {});
  const instance = instantiated.instance ?? instantiated;
  wasmExports = instance.exports;
  return {
    wasm: true,
    simd: isSimdAvailable(),
  };
}

function executeCmshFrame(requestBytes) {
  if (!wasmExports) {
    throw new Error('Mesh WASM worker received an exec request before initialization.');
  }
  const { memory, alloc, dealloc, exec_cmsh: execCmsh, out_ptr: outPointer, out_len: outLength } = wasmExports;
  const pointer = alloc(requestBytes.byteLength);
  if (!pointer) {
    throw new RangeError('WASM mesh kernel failed to allocate request buffer inside worker.');
  }
  try {
    new Uint8Array(memory.buffer, pointer, requestBytes.byteLength).set(requestBytes);
    execCmsh(pointer, requestBytes.byteLength);
    const responsePointer = outPointer();
    const responseLength = outLength();
    return new Uint8Array(memory.buffer, responsePointer, responseLength).slice();
  } finally {
    dealloc(pointer, requestBytes.byteLength);
  }
}

function serializeError(error) {
  return {
    name: error?.name ?? error?.constructor?.name ?? 'Error',
    message: String(error?.message ?? error),
  };
}

async function handleWorkerMessage(message, postResponse) {
  if (!message || typeof message !== 'object') {
    return;
  }
  const { id, type } = message;
  try {
    if (type === 'ping') {
      postResponse({ id, ok: true });
      return;
    }
    if (type === 'init') {
      const capabilities = await initializeWasm(message.wasmSource);
      postResponse({ id, ok: true, capabilities });
      return;
    }
    if (type === 'exec') {
      const requestBytes = message.frameBuffer instanceof ArrayBuffer
        ? new Uint8Array(message.frameBuffer, message.byteOffset ?? 0, message.byteLength ?? message.frameBuffer.byteLength)
        : (message.frameBytes instanceof Uint8Array ? message.frameBytes : new Uint8Array(message.frameBytes));
      const responseBytes = executeCmshFrame(requestBytes);
      postResponse(
        {
          id,
          ok: true,
          responseBuffer: responseBytes.buffer,
          byteOffset: 0,
          byteLength: responseBytes.byteLength,
        },
        [responseBytes.buffer],
      );
      return;
    }
    throw new TypeError(`Unknown mesh-wasm worker message type: ${String(type)}.`);
  } catch (error) {
    postResponse({ id, ok: false, error: serializeError(error) });
  }
}

async function attachWorkerTransport() {
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
  if (isNode) {
    let workerThreadsModule = null;
    if (typeof process.getBuiltinModule === 'function') {
      workerThreadsModule = process.getBuiltinModule('node:worker_threads');
    }
    if (!workerThreadsModule) {
      const workerThreadsSpecifier = 'node:worker_threads';
      workerThreadsModule = await import(/* @vite-ignore */ workerThreadsSpecifier);
    }
    const { parentPort } = workerThreadsModule;
    if (!parentPort) {
      return;
    }
    const postResponse = (payload, transfer = []) => {
      parentPort.postMessage(payload, transfer);
    };
    parentPort.on('message', (message) => {
      void handleWorkerMessage(message, postResponse);
    });
    postResponse({ type: 'ready' });
    return;
  }

  if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    const postResponse = (payload, transfer = []) => {
      self.postMessage(payload, transfer);
    };
    self.onmessage = (event) => {
      if (event.origin && typeof self.location !== 'undefined' && event.origin !== self.location.origin) {
        return;
      }
      void handleWorkerMessage(event.data, postResponse);
    };
    postResponse({ type: 'ready' });
  }
}

void attachWorkerTransport();
