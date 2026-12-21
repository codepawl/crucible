// A WebGPU device, adapter and canvas that record what the renderer creates, writes and draws, so the Node tests can check the
// resources and the passes of a frame without a GPU. `installMockNavigator` makes `navigator.gpu` hand out that adapter.

export function createMockWebGpuEnvironment({ features = [], timestampPairs = [] } = {}) {
  const created = {
    buffers: [],
    textures: [],
    querySets: [],
    queryResolves: 0,
    pipelines: [],
    renderPasses: [],
    submittedCommands: 0,
    unconfigured: 0,
    writeBuffers: [],
    writeTextures: [],
    externalImageCopies: [],
    textureToBufferCopies: [],
  };
  const featureSet = new Set(features);
  const device = {
    features: featureSet,
    limits: {
      maxStorageBuffersPerShaderStage: 16,
      maxStorageBufferBindingSize: 1 << 30,
      maxBufferSize: 1 << 30,
      minUniformBufferOffsetAlignment: 256,
    },
    lost: new Promise(() => {}),
    queue: {
      writeBuffer(buffer, offset, data, dataOffset, byteLength) {
        const record = { label: buffer.label, offset, byteLength };
        // Small uniform writes keep their bytes so a test can read the values the shader would see.
        const source = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data ?? 0);
        const start = ArrayBuffer.isView(data) ? 0 : dataOffset ?? 0;
        const size = byteLength ?? source.byteLength - start;
        if (size <= 512) record.bytes = source.slice(start, start + size);
        created.writeBuffers.push(record);
      },
      writeTexture(destination, data, _layout, size) {
        created.writeTextures.push({ label: destination.texture.label, origin: destination.origin, size, length: data.length });
      },
      copyExternalImageToTexture(source, destination, size) {
        created.externalImageCopies.push({ source: source.source, label: destination.texture.label, premultipliedAlpha: destination.premultipliedAlpha, size });
      },
      submit(commands) {
        created.submittedCommands += commands.length;
      },
    },
    createBuffer(descriptor) {
      const arrayBuffer = new ArrayBuffer(descriptor.size ?? 16);
      const buffer = {
        ...descriptor,
        destroyed: false,
        async mapAsync() {},
        getMappedRange(offset = 0, size = arrayBuffer.byteLength) {
          const view = new BigUint64Array(arrayBuffer);
          for (let index = 0; index < timestampPairs.length; index++) {
            const [start, end] = timestampPairs[index];
            view[index * 2] = BigInt(start);
            view[index * 2 + 1] = BigInt(end);
          }
          return arrayBuffer.slice(offset, offset + size);
        },
        unmap() {},
        destroy() { this.destroyed = true; },
      };
      created.buffers.push(buffer);
      return buffer;
    },
    createQuerySet(descriptor) {
      const querySet = { ...descriptor, destroyed: false, destroy() { this.destroyed = true; } };
      created.querySets.push(querySet);
      return querySet;
    },
    createTexture(descriptor) {
      const texture = {
        ...descriptor,
        destroyed: false,
        destroy() { this.destroyed = true; },
        createView(viewDescriptor = {}) { return { textureLabel: descriptor.label, ...viewDescriptor }; },
      };
      created.textures.push(texture);
      return texture;
    },
    createSampler(descriptor) {
      return { ...descriptor };
    },
    createShaderModule(descriptor) {
      return { ...descriptor };
    },
    createBindGroupLayout(descriptor) {
      return { ...descriptor };
    },
    createBindGroup(descriptor) {
      return { ...descriptor };
    },
    createPipelineLayout(descriptor) {
      return { ...descriptor };
    },
    createRenderPipeline(descriptor) {
      const pipeline = { ...descriptor, getBindGroupLayout(index) { return { autoLayout: index }; } };
      created.pipelines.push(pipeline);
      return pipeline;
    },
    createCommandEncoder(descriptor) {
      return {
        label: descriptor?.label,
        beginRenderPass(passDescriptor) {
          const passRecord = {
            label: passDescriptor.label,
            clearValue: passDescriptor.colorAttachments?.[0]?.clearValue,
            resolveTarget: passDescriptor.colorAttachments?.[0]?.resolveTarget ?? null,
            colorView: passDescriptor.colorAttachments?.[0]?.view ?? null,
            depthStoreOp: passDescriptor.depthStencilAttachment?.depthStoreOp ?? null,
            timestampWrites: passDescriptor.timestampWrites ?? null,
            drawCalls: 0,
            indexedDraws: 0,
            drawRecords: [],
            viewports: [],
            frameBindGroups: [],
          };
          created.renderPasses.push(passRecord);
          return {
            setPipeline() {},
            setBindGroup(index, group) {
              if (index === 0) passRecord.frameBindGroups.push(group);
            },
            setVertexBuffer() {},
            setIndexBuffer() {},
            setViewport(x, y, width, height, minDepth, maxDepth) {
              passRecord.viewports.push({ x, y, width, height, minDepth, maxDepth });
            },
            setScissorRect() {},
            draw(vertexCount) {
              passRecord.drawCalls += 1;
              passRecord.drawRecords.push({ kind: 'draw', vertexCount });
            },
            drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
              passRecord.indexedDraws += 1;
              passRecord.drawRecords.push({ kind: 'drawIndexed', indexCount, instanceCount, firstIndex, baseVertex, firstInstance });
            },
            end() {},
          };
        },
        resolveQuerySet() {
          created.queryResolves += 1;
        },
        copyBufferToBuffer() {},
        copyTextureToBuffer(source, destination, size) {
          created.textureToBufferCopies.push({ label: source.texture.label, origin: source.origin, bytesPerRow: destination.bytesPerRow, size });
        },
        finish() {
          return { encoded: true };
        },
      };
    },
  };
  const adapter = {
    info: { vendor: 'nvidia', architecture: 'ampere' },
    features: featureSet,
    limits: device.limits,
    async requestDevice() {
      return device;
    },
  };
  const webgpuContext = {
    configure(config) {
      this.configured = config;
    },
    unconfigure() {
      created.unconfigured += 1;
    },
    getCurrentTexture() {
      return { createView() { return { swapView: true }; } };
    },
  };
  const canvas = {
    width: 640,
    height: 360,
    getContext(kind) {
      if (kind === 'webgpu') return webgpuContext;
      return null;
    },
  };
  return { adapter, device, canvas, webgpuContext, created };
}

export function installMockNavigator(mock) {
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      gpu: {
        async requestAdapter() { return mock.adapter; },
        getPreferredCanvasFormat() { return 'bgra8unorm'; },
      },
    },
    configurable: true,
  });
}
