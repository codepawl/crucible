import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGpuOpaqueShader, createWebGpuShadowShader, createWebGpuSkyShader, FRAME_UNIFORM_BYTES } from '../src/glaze-webgpu-shaders.js';
import { createPreferredGlazeBackend, createWebGpuGlazeRenderer, supportsWebGpuGlazeScene, WebGPUGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { VIEW_TRANSFORM_NAMES } from '../src/view-transform-names.js';
import { resetSharedWebGpuDevice, sharedWebGpuDevice } from '../src/webgpu-device.js';

function createMockWebGpuEnvironment() {
  const created = {
    buffers: [],
    textures: [],
    pipelines: [],
    renderPasses: [],
    submittedCommands: 0,
    unconfigured: 0,
  };
  const device = {
    limits: {
      maxStorageBuffersPerShaderStage: 16,
      maxStorageBufferBindingSize: 1 << 30,
      maxBufferSize: 1 << 30,
    },
    lost: new Promise(() => {}),
    queue: {
      writeBuffer() {},
      writeTexture() {},
      submit(commands) {
        created.submittedCommands += commands.length;
      },
    },
    createBuffer(descriptor) {
      const buffer = { ...descriptor, destroyed: false, destroy() { this.destroyed = true; } };
      created.buffers.push(buffer);
      return buffer;
    },
    createTexture(descriptor) {
      const texture = {
        ...descriptor,
        destroyed: false,
        destroy() { this.destroyed = true; },
        createView() { return { textureLabel: descriptor.label }; },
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
      const pipeline = { ...descriptor };
      created.pipelines.push(pipeline);
      return pipeline;
    },
    createCommandEncoder(descriptor) {
      return {
        label: descriptor?.label,
        beginRenderPass(passDescriptor) {
          const passRecord = {
            label: passDescriptor.label,
            resolveTarget: passDescriptor.colorAttachments?.[0]?.resolveTarget ?? null,
            drawCalls: 0,
            indexedDraws: 0,
          };
          created.renderPasses.push(passRecord);
          return {
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            draw() { passRecord.drawCalls += 1; },
            drawIndexed() { passRecord.indexedDraws += 1; },
            end() {},
          };
        },
        finish() {
          return { encoded: true };
        },
      };
    },
  };
  const adapter = {
    info: { vendor: 'nvidia', architecture: 'ampere' },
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

test('WebGPU shaders cover shadow, sky, and all view transforms with uniform alignment', () => {
  assert.equal(FRAME_UNIFORM_BYTES % 16, 0);
  const shadow = createWebGpuShadowShader();
  assert.match(shadow, /clipPosition\.z = 0\.5 \* \(clipPosition\.z \+ clipPosition\.w\)/);
  assert.match(shadow, /@builtin\(instance_index\)/);
  const sky = createWebGpuSkyShader();
  assert.match(sky, /frame\.skyTopAndTime/);
  for (const name of VIEW_TRANSFORM_NAMES) {
    const shader = createWebGpuOpaqueShader({ viewTransform: name });
    assert.match(shader, /textureSampleCompareLevel/);
    assert.match(shader, /selectedViewTransform/);
    assert.match(shader, /0\.5 - ndc\.y \* 0\.5/);
  }
  assert.throws(() => createWebGpuOpaqueShader({ viewTransform: 'unknown' }), RangeError);
});

test('supportsWebGpuGlazeScene accepts opaque PBR scenes and rejects unsupported passes cleanly', () => {
  const opaquePart = {
    geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) },
    matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { color: [0.8, 0.2, 0.2], roughness: 0.4, metallic: 0.1 },
  };
  assert.deepEqual(supportsWebGpuGlazeScene([opaquePart]), { supported: true, reason: null });
  assert.equal(supportsWebGpuGlazeScene([{ ...opaquePart, material: { ...opaquePart.material, alphaMode: 'blend' } }]).supported, false);
  assert.equal(supportsWebGpuGlazeScene([opaquePart], { hdr: true }).supported, false);
  assert.equal(supportsWebGpuGlazeScene([opaquePart], { environment: { volumeFog: { density: 0.02 } } }).supported, false);
});

test('createPreferredGlazeBackend falls back to WebGL2 cleanly and enforces explicit WebGPU errors', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  try {
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    const fakeGl = { marker: 'webgl2-ok' };
    const fakeCanvas = {
      getContext(kind) {
        return kind === 'webgl2' ? fakeGl : null;
      },
    };
    const autoBackend = await createPreferredGlazeBackend(fakeCanvas, { backend: 'auto' });
    assert.equal(autoBackend.name, 'webgl2');
    assert.equal(autoBackend.context, fakeGl);
    await assert.rejects(
      createPreferredGlazeBackend(fakeCanvas, { backend: 'webgpu' }),
      /navigator\.gpu.*webgl2/i,
    );
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer shares GPUDevice, encodes shadow + 4x MSAA passes, resizes, and disposes cleanly', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        gpu: {
          async requestAdapter() { return mock.adapter; },
          getPreferredCanvasFormat() { return 'bgra8unorm'; },
        },
      },
      configurable: true,
    });
    const boxPart = {
      name: 'crate',
      geometry: {
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
      matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]),
      material: { color: [0.8, 0.4, 0.2], metallic: 0, roughness: 0.4 },
    };
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [boxPart], { samples: 4, ground: true });
    assert.ok(renderer instanceof WebGPUGlazeRenderer);
    assert.equal(renderer.device, mock.device);
    assert.equal(sharedWebGpuDevice().device, renderer.device);

    renderer.render({ eye: [0, 2, 5], target: [0, 0.5, 0], fov: 45 });
    assert.equal(mock.created.submittedCommands, 1);
    assert.equal(mock.created.renderPasses.length, 2);
    assert.equal(mock.created.renderPasses[0].label, 'glaze-webgpu-shadow-pass');
    assert.equal(mock.created.renderPasses[0].indexedDraws, 1);
    assert.equal(mock.created.renderPasses[1].label, 'glaze-webgpu-opaque-pass');
    assert.deepEqual(mock.created.renderPasses[1].resolveTarget, { swapView: true });
    assert.equal(mock.created.renderPasses[1].indexedDraws, 2);
    assert.equal(renderer.stats.backend, 'webgpu');
    assert.equal(renderer.stats.drawCalls, 3);
    assert.equal(renderer.stats.trianglesDrawn, 3);

    renderer.resize(800, 600);
    assert.equal(renderer.targetWidth, 800);
    assert.equal(renderer.targetHeight, 600);

    renderer.dispose();
    assert.equal(mock.created.unconfigured, 1);
    assert.equal(sharedWebGpuDevice().device, mock.device);
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});
