import assert from 'node:assert/strict';
import test from 'node:test';

import { WebGPUGlazeRenderer, supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from '../src/glaze-backend-webgpu.js';
import { createWebGpuMeshBlendShader, installWebGpuMeshBlend } from '../src/glaze-webgpu-mesh-blend.js';
import { PIXEL_GRID_BLIT_WGSL, installWebGpuPixelGrid } from '../src/glaze-webgpu-pixel-grid.js';
import { createWebGpuOutlineShader, createWebGpuPolylineShader, installWebGpuLineArt } from '../src/glaze-webgpu-line-art.js';
import { supportsWebGpuPass, supportsWebGpuPasses } from '../src/glaze-webgpu-installed-passes.js';
import { installMeshBlend } from '../src/mesh-blend.js';
import { installPixelGrid } from '../src/pixel-grid.js';
import { installLineArt, resolveLineArt } from '../src/line-art.js';
import { installRenderPasses } from '../src/render-passes.js';
import { installObjectMotionBlur } from '../src/object-motion-blur.js';
import { installCameraEffects } from '../src/camera-effects.js';
import { installUserPasses } from '../src/user-pass.js';

function createMockGpu() {
  const calls = [];
  const createPassRecorder = label => ({
    label,
    setPipeline(pipeline) { calls.push(['setPipeline', label, pipeline.label]); },
    setBindGroup(index, group, offsets) { calls.push(['setBindGroup', label, index, offsets]); },
    setVertexBuffer(slot, buffer, offset) { calls.push(['setVertexBuffer', label, slot, offset]); },
    setIndexBuffer() {},
    draw(vertices, instances) { calls.push(['draw', label, vertices, instances]); },
    drawIndexed(indices, instances) { calls.push(['drawIndexed', label, indices, instances]); },
    end() { calls.push(['endPass', label]); },
  });
  const device = {
    features: new Set(['rg11b10ufloat-renderable']),
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeBuffer() {},
      writeTexture() {},
      submit(commands) { calls.push(['submit', commands.length]); },
    },
    createBuffer(descriptor) { return { label: descriptor?.label, size: descriptor?.size ?? 0, destroy() { calls.push(['destroyBuffer', descriptor?.label]); } }; },
    createTexture(descriptor) {
      return {
        label: descriptor?.label,
        size: descriptor?.size,
        format: descriptor?.format,
        createView() { return { label: `${descriptor?.label}-view` }; },
        destroy() { calls.push(['destroyTexture', descriptor?.label]); },
      };
    },
    createSampler(descriptor) { return { label: descriptor?.label }; },
    createBindGroupLayout(descriptor) { return { label: descriptor?.label }; },
    createBindGroup(descriptor) { return { label: descriptor?.label }; },
    createPipelineLayout(descriptor) { return { label: descriptor?.label }; },
    createShaderModule(descriptor) { calls.push(['shaderModule', descriptor?.label]); return { label: descriptor?.label, code: descriptor?.code }; },
    createRenderPipeline(descriptor) { calls.push(['renderPipeline', descriptor?.label]); return { label: descriptor?.label }; },
    createCommandEncoder(descriptor) {
      return {
        beginRenderPass(passDescriptor) {
          calls.push(['beginPass', passDescriptor?.label]);
          return createPassRecorder(passDescriptor?.label);
        },
        copyTextureToTexture(source, destination) {
          calls.push(['copyTextureToTexture', source?.texture?.label, destination?.texture?.label]);
        },
        finish() { return { label: descriptor?.label }; },
      };
    },
  };
  const canvas = { width: 320, height: 180, clientWidth: 320, clientHeight: 180 };
  const backend = {
    device,
    gpu: 'mock-gpu',
    format: 'bgra8unorm',
    canvas,
    context: {
      getCurrentTexture() {
        return { createView() { return { label: 'swap-view' }; } };
      },
    },
    resize(width, height) {
      if (width !== undefined) canvas.width = width;
      if (height !== undefined) canvas.height = height;
    },
    dispose() {},
  };
  return { backend, calls, canvas };
}

const samplePart = {
  name: 'cube',
  geometry: {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  },
  matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  material: { color: [0.7, 0.3, 0.2], roughness: 0.4, metallic: 0.1 },
};

const passModules = {
  meshBlend: { installWebGpuMeshBlend },
  pixelGrid: { installWebGpuPixelGrid },
  lineArt: { installWebGpuLineArt },
};

test('built-in installers declare accurate backends metadata and undeclared passes fail closed', () => {
  for (const installer of [installRenderPasses, installObjectMotionBlur, installCameraEffects, installMeshBlend, installPixelGrid, installLineArt, installUserPasses]) {
    assert.equal(supportsWebGpuPass(installer), true, installer.name);
    assert.equal(supportsWebGpuGlazeScene([samplePart], { passes: [installer] }).supported, true, installer.name);
  }
  const webGl2OnlyPass = Object.assign(() => {}, { backends: ['webgl2'] });
  assert.equal(supportsWebGpuPass(webGl2OnlyPass), false);
  assert.equal(supportsWebGpuGlazeScene([samplePart], { passes: [webGl2OnlyPass] }).supported, false);
  assert.match(supportsWebGpuGlazeScene([samplePart], { passes: [webGl2OnlyPass] }).reason, /\(WebGL2 only\)$/);
  assert.equal(supportsWebGpuPasses(null), true);
  assert.equal(supportsWebGpuPasses([]), true);
  assert.equal(supportsWebGpuPasses('bad'), false);
});

test('WebGPUGlazeRenderer runs options.passes installers and custom WebGPU postStages with lifecycle cleanup', () => {
  const { backend, calls } = createMockGpu();
  let stageCalls = 0;
  let released = 0;
  let disposed = 0;
  const customPass = Object.assign(renderer => {
    renderer.postStages.push({
      name: 'Custom WebGPU test pass',
      isActive: (_r, frame) => Boolean(frame.exposure),
      needsDepth: () => true,
      record(_r, ctx) {
        stageCalls += 1;
        assert.ok(ctx.encoder && ctx.sourceView && ctx.targetView);
        assert.equal(ctx.width, 320);
        assert.equal(ctx.height, 180);
        return { applied: true, drawCalls: 1 };
      },
      releaseTargets() { released += 1; },
      dispose() { disposed += 1; },
    });
  }, { backends: ['webgpu'] });

  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: true, ground: false, passes: [customPass] }, { passModules });
  assert.equal(renderer.postStages.length, 1);
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], exposure: 1 });
  assert.equal(stageCalls, 1);
  assert.ok(calls.some(entry => entry[0] === 'copyTextureToTexture' && entry[2] === 'glaze-webgpu-hdr-resolve'));

  renderer.releasePostTargets();
  assert.ok(released >= 1);
  renderer.dispose();
  assert.equal(disposed, 1);
});

test('WebGPUGlazeRenderer rejects undeclared passes in options.passes', () => {
  const { backend } = createMockGpu();
  assert.throws(
    () => new WebGPUGlazeRenderer(backend, [samplePart], { hdr: true, ground: false, passes: [() => {}] }, { passModules }),
    /\(WebGL2 only\)/,
  );
});

test('installMeshBlend runs on WebGPUGlazeRenderer and records part ID + blend passes', () => {
  const { backend, calls } = createMockGpu();
  const blendedPart = { ...samplePart, blend: { radius: 0.2 } };
  const renderer = new WebGPUGlazeRenderer(backend, [blendedPart], { hdr: true, ground: false, passes: [installMeshBlend] }, { passModules });
  assert.ok(renderer.meshBlend);
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0] });
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-pass-objectId'));
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-mesh-blend-pass'));
  assert.ok(createWebGpuMeshBlendShader({ multisampled: true, reversedDepth: true }).includes('texture_depth_multisampled_2d'));
  assert.ok(createWebGpuMeshBlendShader({ multisampled: false, reversedDepth: false }).includes('texture_depth_2d'));
  renderer.dispose();
});

test('installPixelGrid proxies canvas, forces 1x MSAA, snaps ortho frames and blits to swap chain on WebGPU', () => {
  const { backend, calls, canvas } = createMockGpu();
  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: true, ground: false, samples: 4, pixelRatio: 1, passes: [installPixelGrid] }, { passModules });
  assert.equal(renderer.pixelGrid.active, false);
  renderer.pixelGrid.set({ width: 120, height: 68, pad: 2 });
  assert.equal(renderer.pixelGrid.active, true);
  assert.equal(renderer.samples, 1);
  assert.equal(renderer.canvas.width, 124);
  assert.equal(renderer.canvas.height, 72);
  assert.equal(canvas.width, 320);
  assert.equal(canvas.height, 180);

  renderer.render({ eye: [0.13, 1.2, 4], target: [0, 0.5, 0], projection: 'orthographic', orthographicHeight: 4 });
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-pixel-grid-present'));
  assert.ok(PIXEL_GRID_BLIT_WGSL.includes('textureLoad(sourceTexture, gpuTexel, 0)'));
  calls.length = 0;
  renderer.render({ eye: [0.13, 1.2, 4], target: [0, 0.5, 0], projection: 'orthographic', orthographicHeight: 4, pass: 'depth' });
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-pixel-grid-present'), 'render passes present through pixel grid too');

  renderer.pixelGrid.set(null);
  assert.equal(renderer.pixelGrid.active, false);
  assert.equal(renderer.samples, 4);
  assert.equal(renderer.canvas, canvas);
  renderer.dispose();
});

test('WebGPUGlazeRenderer runs custom postStages on non-HDR renderers too', () => {
  const { backend, calls } = createMockGpu();
  let ran = 0;
  const nonHdrPass = Object.assign(renderer => {
    renderer.postStages.push({
      name: 'Non-HDR test pass',
      isActive: () => true,
      record() { ran += 1; return { applied: true, drawCalls: 1 }; },
    });
  }, { backends: ['webgpu'] });
  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: false, ground: false, passes: [nonHdrPass] }, { passModules });
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0] });
  assert.equal(ran, 1);
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-post-stage-nonhdr-copy'));
  renderer.dispose();
});

test('installLineArt runs outlines, polylines and toonDefault on WebGPUGlazeRenderer', () => {
  const { backend, calls } = createMockGpu();
  const renderer = new WebGPUGlazeRenderer(backend, [samplePart], { hdr: true, ground: false, passes: [installRenderPasses, installLineArt] }, { passModules });
  assert.ok(renderer.lineArt);
  const lines = resolveLineArt({
    width: 2,
    toon: 3,
    hatch: { density: 14, angle: 45, width: 1, cross: true, threshold: 0.5 },
    nodes: { cube: { silhouetteOnly: true, color: [0.8, 0.1, 0.1] } },
    polylines: [
      { points: [[-1, 0, 0], [1, 1, 0]], style: 'dashed', dashLength: 8, gapLength: 4 },
      { points: [[0, 0, 0], [0, 1, 0]], style: 'double', gapLength: 3 },
    ],
  });
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 4], lines }).supported, true);
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], lines });
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-pass-normal'));
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-pass-objectId'));
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-line-art-outlines'));
  assert.ok(calls.some(entry => entry[0] === 'beginPass' && entry[1] === 'glaze-webgpu-line-art-polylines'));
  assert.equal(renderer.toonDefault, 0, 'toonDefault resets after frame');
  assert.ok(createWebGpuOutlineShader({ multisampled: true, reversedDepth: true }).includes('hatchCoverage'));
  assert.ok(createWebGpuPolylineShader({ multisampled: false, reversedDepth: false }).includes('glMod'));
  renderer.dispose();
});
