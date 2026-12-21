// Pixel-art grid on the WebGPU Glaze renderer (#4364): ports src/pixel-grid.js.
// Draws the padded grid at 1x MSAA into an offscreen target of `backend.format` and crops, shifts and enlarges it
// with nearest-neighbour texel loads onto the swap chain in the same command encoder.
import {
  blockLatticeOrigin,
  createRenderSurface,
  normalizePixelGrid,
  paddedGridSize,
  snapFrameToGrid,
} from './pixel-grid-math.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

// gridAndPad (4: gridWidth, gridHeight, pad, 0), remainder (4: remX, remY, 0, 0).
const BLIT_UNIFORM_FLOATS = 8;

/** Nearest-neighbour crop+shift blit matching `blitFragment` in src/pixel-grid.js. */
export const PIXEL_GRID_BLIT_WGSL = `struct PixelGridBlit {
  gridAndPad: vec4<f32>,
  remainder: vec4<f32>,
};
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var<uniform> params: PixelGridBlit;
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let glUv = vec2<f32>(input.textureCoordinate.x, 1.0 - input.textureCoordinate.y);
  let gridSize = params.gridAndPad.xy;
  let pad = params.gridAndPad.z;
  let sourceTexel = vec2<f32>(pad) + glUv * gridSize + params.remainder.xy;
  let size = vec2<i32>(textureDimensions(sourceTexture));
  let paddedSize = min(size, vec2<i32>(gridSize + vec2<f32>(2.0 * pad)));
  let clamped = clamp(vec2<i32>(floor(sourceTexel)), vec2<i32>(0), paddedSize - vec2<i32>(1));
  let gpuTexel = vec2<i32>(clamped.x, size.y - 1 - clamped.y);
  return textureLoad(sourceTexture, gpuTexel, 0);
}`;

/** Installs the pixel-art grid on a WebGPUGlazeRenderer, matching `installPixelGrid` in src/pixel-grid.js. */
export function installWebGpuPixelGrid(renderer) {
  if (renderer.pixelGrid) return renderer;
  const device = renderer.device;
  const realCanvas = renderer.canvas;
  const stageFlags = gpuShaderStageFlags();
  const bufferUsage = gpuBufferUsageFlags();
  const textureUsage = gpuTextureUsageFlags();

  const state = {
    grid: null,
    size: { width: 1, height: 1 },
    remainder: [0, 0],
    passRemainder: [0, 0],
    texel: [0, 0],
    saved: null,
  };
  let surface = null;
  let gridTexture = null;
  let gridView = null;
  let gridTextureSize = { width: 0, height: 0 };
  let blitLayout = null;
  let blitModule = null;
  const blitPipelines = new Map();
  let blitUniformBuffer = null;
  const blitUniformFloats = new Float32Array(BLIT_UNIFORM_FLOATS);

  function releaseBlitResources() {
    gridTexture?.destroy?.();
    gridTexture = null;
    gridView = null;
    gridTextureSize = { width: 0, height: 0 };
  }

  function disposeBlitResources() {
    releaseBlitResources();
    blitUniformBuffer?.destroy?.();
    blitUniformBuffer = null;
    blitLayout = null;
    blitModule = null;
    blitPipelines.clear();
  }

  function ensureBlitPipeline(format) {
    if (!blitLayout) {
      blitLayout = device.createBindGroupLayout({
        label: 'glaze-webgpu-pixel-grid-layout',
        entries: [
          { binding: 0, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: stageFlags.FRAGMENT, buffer: { type: 'uniform' } },
        ],
      });
      blitModule = device.createShaderModule({ label: 'glaze-webgpu-pixel-grid-blit', code: PIXEL_GRID_BLIT_WGSL });
      blitUniformBuffer = device.createBuffer({
        label: 'glaze-webgpu-pixel-grid-uniforms',
        size: BLIT_UNIFORM_FLOATS * 4,
        usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
      });
    }
    let pipeline = blitPipelines.get(format);
    if (!pipeline) {
      pipeline = device.createRenderPipeline({
        label: `glaze-webgpu-pixel-grid-pipeline-${format}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [blitLayout] }),
        vertex: { module: blitModule, entryPoint: 'vertexMain' },
        fragment: { module: blitModule, entryPoint: 'fragmentMain', targets: [{ format }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      blitPipelines.set(format, pipeline);
    }
    return pipeline;
  }

  function ensureGridTarget(width, height) {
    if (gridTexture && gridTextureSize.width === width && gridTextureSize.height === height) return gridView;
    releaseBlitResources();
    gridTexture = device.createTexture({
      label: 'glaze-webgpu-pixel-grid-target',
      size: [width, height, 1],
      format: renderer.backend.format,
      usage: textureUsage.RENDER_ATTACHMENT | textureUsage.TEXTURE_BINDING,
    });
    gridView = gridTexture.createView();
    gridTextureSize = { width, height };
    return gridView;
  }

  function recordBlit(encoder, sourceView, destinationView, targetFormat, remainder) {
    const pipeline = ensureBlitPipeline(targetFormat);
    blitUniformFloats[0] = state.grid.width;
    blitUniformFloats[1] = state.grid.height;
    blitUniformFloats[2] = state.grid.pad;
    blitUniformFloats[3] = 0;
    blitUniformFloats[4] = remainder[0];
    blitUniformFloats[5] = remainder[1];
    blitUniformFloats[6] = 0;
    blitUniformFloats[7] = 0;
    device.queue.writeBuffer(blitUniformBuffer, 0, blitUniformFloats);
    const bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-pixel-grid-bg',
      layout: blitLayout,
      entries: [
        { binding: 0, resource: sourceView },
        { binding: 1, resource: { buffer: blitUniformBuffer } },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-pixel-grid-present',
      colorAttachments: [{ view: destinationView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    return 1;
  }

  const baseResize = renderer.resize?.bind(renderer);
  renderer.resize = function resizeForPixelGrid(width, height) {
    if (!state.grid) return baseResize?.(width, height);
    const clientWidth = width ?? (realCanvas.clientWidth || realCanvas.width);
    const clientHeight = height ?? (realCanvas.clientHeight || realCanvas.height);
    const ratio = width !== undefined ? 1 : state.saved.pixelRatio;
    const outputWidth = Math.max(1, Math.round(clientWidth * ratio));
    const outputHeight = Math.max(1, Math.round(clientHeight * ratio));
    if (outputWidth < state.size.width || outputHeight < state.size.height) {
      throw new RangeError(`The canvas is ${outputWidth}x${outputHeight} but the pixel grid with its pad needs ${state.size.width}x${state.size.height}. Fix: make the canvas at least that large, or lower pixelGrid width, height or pad.`);
    }
    if (realCanvas.width !== outputWidth) realCanvas.width = outputWidth;
    if (realCanvas.height !== outputHeight) realCanvas.height = outputHeight;
  };

  const baseRender = renderer.render.bind(renderer);
  renderer.render = function renderOnPixelGrid(frame, postTarget = null) {
    if (!state.grid) return baseRender(frame, postTarget);
    const snapped = snapFrameToGrid(frame, state.grid);
    if (frame.pass === undefined && !frame.reflectionTarget) {
      state.remainder = snapped.remainder;
      state.texel = snapped.texel;
    }
    const shouldPresent = !postTarget && !frame.reflectionTarget && !frame.emissionMaskPass && !this.benchmark;
    if (!shouldPresent) return baseRender(snapped.frame, postTarget);
    if (frame.pass !== undefined) state.passRemainder = snapped.remainder;
    const targetView = ensureGridTarget(state.size.width, state.size.height);
    return baseRender(snapped.frame, {
      view: targetView,
      present: encoder => recordBlit(encoder, targetView, this.backend.context.getCurrentTexture().createView(), this.backend.format, snapped.remainder),
    });
  };

  renderer.postStages ??= [];
  renderer.postStages.push({
    name: 'Pixel grid',
    releaseTargets: releaseBlitResources,
    dispose: disposeBlitResources,
  });

  function applyGrid(grid) {
    if (grid && !state.saved) {
      state.saved = { pixelRatio: renderer.pixelRatio, baseSamples: renderer.baseSamples, denseSamples: renderer.denseSamples };
    }
    if (!grid && state.saved) {
      renderer.pixelRatio = state.saved.pixelRatio;
      renderer.baseSamples = state.saved.baseSamples;
      renderer.denseSamples = state.saved.denseSamples;
    }
    state.grid = grid;
    if (grid) {
      state.size = paddedGridSize(grid);
      renderer.pixelRatio = 1;
      renderer.baseSamples = 1;
      renderer.denseSamples = null;
      surface ??= createRenderSurface(realCanvas, state);
      renderer.canvas = surface;
      renderer.resize();
      if (!renderer.benchmark) {
        renderer.createColorDepthTargets(state.size.width, state.size.height);
      }
    } else {
      renderer.canvas = realCanvas;
      state.saved = null;
      releaseBlitResources();
      renderer.resize();
      if (!renderer.benchmark) {
        renderer.createColorDepthTargets(Math.max(1, realCanvas.width || 300), Math.max(1, realCanvas.height || 150));
      }
    }
  }

  renderer.pixelGrid = {
    set(input) {
      const grid = normalizePixelGrid(input);
      if (JSON.stringify(grid) === JSON.stringify(state.grid)) return;
      applyGrid(grid);
    },
    recordBlitToTarget(encoder, { sourceView, destinationView, format, source = 'frame' }) {
      if (!state.grid) throw new Error('recordBlitToTarget needs a pixel grid. Fix: call it only while renderer.pixelGrid.active is true.');
      return recordBlit(encoder, sourceView, destinationView, format, source === 'pass' ? state.passRemainder : state.remainder);
    },
    get active() {
      return state.grid !== null;
    },
    get grid() {
      return state.grid ? { ...state.grid } : null;
    },
    get outputSize() {
      return { width: realCanvas.width, height: realCanvas.height };
    },
    latticeOrigin(blockSize) {
      return state.grid ? blockLatticeOrigin(state.texel, blockSize) : [0, 0];
    },
  };
  return renderer;
}
