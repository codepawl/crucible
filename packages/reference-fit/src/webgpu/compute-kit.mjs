// The small WebGPU layer under the addon's compute passes: pipelines with one explicit bind group layout (binding 0 is a uniform
// slot picked by a dynamic offset, the other bindings are storage buffers), a parameter arena so a pass with hundreds of dispatches
// needs one upload, error scopes around what a call records, and one-shot read-backs. It never touches the page's canvas or any
// other state of the device, so the engine's shared device can be passed in.
const BUFFER_USAGE_MAP_READ = 1;
const BUFFER_USAGE_COPY_SOURCE = 4;
const BUFFER_USAGE_COPY_DESTINATION = 8;
const BUFFER_USAGE_UNIFORM = 64;
const BUFFER_USAGE_STORAGE = 128;
const SHADER_STAGE_COMPUTE = 4;
const MAP_MODE_READ = 1;
const WORD_BYTES = 4;

export const PARAMETER_SLOT_BYTES = 256;
export const MAXIMUM_WORKGROUPS_PER_DIMENSION = 65535;
const DEFAULT_SLOT_COUNT = 1024;

const roundUpToWord = (byteLength) => Math.max(WORD_BYTES, Math.ceil(byteLength / WORD_BYTES) * WORD_BYTES);

/** True for a GPUDevice, checked by shape so a device from another copy of the page's WebGPU wrapper works. */
export function isGpuDevice(value) {
  return Boolean(value) && typeof value === "object" && typeof value.createComputePipeline === "function" && typeof value.createBuffer === "function" && Boolean(value.queue);
}

async function explainCompileFailure(module, error, label) {
  const info = typeof module.getCompilationInfo === "function" ? await module.getCompilationInfo() : { messages: [] };
  const lines = info.messages.filter((message) => message.type === "error").map((message) => `line ${message.lineNum}: ${message.message}`);
  return new Error(`The WebGPU shader "${label}" did not compile: ${lines.length > 0 ? lines.join("; ") : error.message}`);
}

class ParameterWriter {
  constructor(unsigned, signed, floating, slot) {
    this.cursor = slot * (PARAMETER_SLOT_BYTES / WORD_BYTES);
    this.limit = this.cursor + PARAMETER_SLOT_BYTES / WORD_BYTES;
    this.offset = slot * PARAMETER_SLOT_BYTES;
    this.unsigned = unsigned;
    this.signed = signed;
    this.floating = floating;
  }

  next() {
    if (this.cursor >= this.limit) {
      throw new Error(`A WebGPU parameter block holds ${PARAMETER_SLOT_BYTES / WORD_BYTES} 32-bit values at most.`);
    }
    return this.cursor++;
  }

  u32(value) {
    this.unsigned[this.next()] = value;
    return this;
  }

  i32(value) {
    this.signed[this.next()] = value;
    return this;
  }

  f32(value) {
    this.floating[this.next()] = value;
    return this;
  }

  floats(values) {
    values.forEach((value) => this.f32(value));
    return this;
  }
}

/** Wraps a GPUDevice. Everything a call records goes through `record`, which opens error scopes and submits one command buffer. */
export function createComputeKit(device) {
  let lostMessage = null;
  device.lost?.then((info) => {
    lostMessage = `${info.reason}: ${info.message}`;
  });

  function assertUsable() {
    if (lostMessage) {
      throw new Error(`The WebGPU device was lost (${lostMessage}); create a new session with createReferenceFitGpu().`);
    }
  }

  async function pipeline(label, code, entryPoint, bindingKinds) {
    const module = device.createShaderModule({ label, code });
    const entries = [{ binding: 0, visibility: SHADER_STAGE_COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true } }];
    bindingKinds.forEach((kind, index) => {
      entries.push({ binding: index + 1, visibility: SHADER_STAGE_COMPUTE, buffer: { type: kind === "read" ? "read-only-storage" : "storage" } });
    });
    const bindGroupLayout = device.createBindGroupLayout({ label, entries });
    const layout = device.createPipelineLayout({ label, bindGroupLayouts: [bindGroupLayout] });
    try {
      const compute = await device.createComputePipelineAsync({ label, layout, compute: { module, entryPoint } });
      return { label, compute, bindGroupLayout };
    } catch (error) {
      throw await explainCompileFailure(module, error, label);
    }
  }

  function createStorage(byteLength, label) {
    return device.createBuffer({ label, size: roundUpToWord(byteLength), usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_SOURCE | BUFFER_USAGE_COPY_DESTINATION });
  }

  /** A storage buffer holding the bytes of a typed array (padded to a whole number of 32-bit words). */
  function uploadStorage(typedArray, label, byteLength = typedArray.byteLength) {
    const buffer = createStorage(byteLength, label);
    const padded = roundUpToWord(byteLength);
    if (padded === byteLength && typedArray.byteLength === byteLength) {
      device.queue.writeBuffer(buffer, 0, typedArray.buffer, typedArray.byteOffset, byteLength);
    } else {
      const bytes = new Uint8Array(padded);
      bytes.set(new Uint8Array(typedArray.buffer, typedArray.byteOffset, Math.min(byteLength, typedArray.byteLength)));
      device.queue.writeBuffer(buffer, 0, bytes);
    }
    return buffer;
  }

  function assertBindingFits(byteLength, what) {
    const limit = Math.min(device.limits?.maxStorageBufferBindingSize ?? Infinity, device.limits?.maxBufferSize ?? Infinity);
    if (byteLength > limit) {
      throw new Error(`${what} needs a ${byteLength}-byte storage buffer and this WebGPU device allows ${limit}; pass a smaller photo, create the device with a larger maxStorageBufferBindingSize and maxBufferSize, or run on the CPU.`);
    }
  }

  function createBatch(slotCount) {
    const arena = device.createBuffer({ label: "parameter arena", size: slotCount * PARAMETER_SLOT_BYTES, usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DESTINATION });
    const words = new ArrayBuffer(slotCount * PARAMETER_SLOT_BYTES);
    const views = { unsigned: new Uint32Array(words), signed: new Int32Array(words), floating: new Float32Array(words) };
    const encoder = device.createCommandEncoder();
    let pass = null;
    let usedSlots = 0;

    function openPass() {
      pass ??= encoder.beginComputePass();
      return pass;
    }

    function closePass() {
      pass?.end();
      pass = null;
    }

    return {
      bind(compiled, buffers) {
        const entries = [{ binding: 0, resource: { buffer: arena, offset: 0, size: PARAMETER_SLOT_BYTES } }];
        buffers.forEach((buffer, index) => entries.push({ binding: index + 1, resource: { buffer } }));
        return { compiled, group: device.createBindGroup({ label: compiled.label, layout: compiled.bindGroupLayout, entries }) };
      },
      parameters() {
        if (usedSlots >= slotCount) {
          throw new Error(`One WebGPU call recorded more than ${slotCount} passes; pass a smaller photo or run on the CPU.`);
        }
        return new ParameterWriter(views.unsigned, views.signed, views.floating, usedSlots++);
      },
      run(bound, parameters, groupsX, groupsY = 1) {
        if (groupsX > MAXIMUM_WORKGROUPS_PER_DIMENSION || groupsY > MAXIMUM_WORKGROUPS_PER_DIMENSION) {
          throw new Error(`A WebGPU pass needs ${groupsX} x ${groupsY} workgroups and the limit is ${MAXIMUM_WORKGROUPS_PER_DIMENSION} per side; pass a smaller photo or run on the CPU.`);
        }
        if (groupsX === 0 || groupsY === 0) {
          return;
        }
        const active = openPass();
        active.setPipeline(bound.compiled.compute);
        active.setBindGroup(0, bound.group, [parameters.offset]);
        active.dispatchWorkgroups(groupsX, groupsY);
      },
      /** Copies a range of a buffer to a new mappable buffer; read it with kit.readBack after the batch is submitted. */
      copyOut(source, byteLength, sourceOffset = 0) {
        closePass();
        const staging = device.createBuffer({ label: "read-back", size: roundUpToWord(byteLength), usage: BUFFER_USAGE_MAP_READ | BUFFER_USAGE_COPY_DESTINATION });
        encoder.copyBufferToBuffer(source, sourceOffset, staging, 0, roundUpToWord(byteLength));
        return staging;
      },
      submit() {
        closePass();
        device.queue.writeBuffer(arena, 0, words, 0, Math.max(usedSlots, 1) * PARAMETER_SLOT_BYTES);
        device.queue.submit([encoder.finish()]);
        arena.destroy();
      },
      abandon() {
        arena.destroy();
      },
    };
  }

  /**
   * Runs build(batch), submits what it recorded and returns { result, completed }: result is what build returned, and `completed`
   * rejects with a message that names what failed when the GPU found a validation or out-of-memory error in it. The scopes
   * open and close inside this one synchronous call, so a host that shares the device never sees them interleave with its own.
   */
  function record(what, build, slotCount = DEFAULT_SLOT_COUNT) {
    assertUsable();
    device.pushErrorScope("out-of-memory");
    device.pushErrorScope("validation");
    const batch = createBatch(slotCount);
    let result;
    try {
      result = build(batch);
      batch.submit();
    } catch (error) {
      batch.abandon();
      device.popErrorScope().catch(() => {});
      device.popErrorScope().catch(() => {});
      throw error;
    }
    const completed = Promise.all([device.popErrorScope(), device.popErrorScope()]).then(([validation, outOfMemory]) => {
      const failure = validation ?? outOfMemory;
      if (failure) {
        throw new Error(`The GPU rejected ${what}: ${failure.message} Pass a smaller photo or run on the CPU.`);
      }
    });
    completed.catch(() => {});
    return { result, completed };
  }

  /** Waits for the recorded work, maps the staging buffer and returns a copy of its bytes as `ArrayType`. */
  async function readBack(recorded, staging, ArrayType) {
    try {
      await Promise.all([recorded.completed, staging.mapAsync(MAP_MODE_READ)]);
      const copy = new ArrayType(staging.getMappedRange().slice(0));
      staging.unmap();
      return copy;
    } catch (error) {
      assertUsable();
      throw error;
    } finally {
      staging.destroy();
    }
  }

  return { device, pipeline, createStorage, uploadStorage, assertBindingFits, record, readBack, assertUsable };
}
