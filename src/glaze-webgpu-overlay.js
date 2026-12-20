// 2D overlay canvas compositing over the WebGPU swap chain (#4361). Matches drawOverlayCanvas in scripts/frame-compositor.js:
// uploads the premultiplied 2D canvas and blends it over the finished frame with optional dip brightness toward dipColour.
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

const OVERLAY_UNIFORM_BYTES = 16;

function encodeDisplayColour(linearColour) {
  return linearColour.map(channel => (channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055));
}

/** WGSL fullscreen premultiplied overlay shader matching scripts/frame-compositor.js (premultiplied > 0.5). */
export function createWebGpuOverlayShader() {
  return `struct OverlayUniforms {
  solidColorAndAlpha: vec4<f32>,
};
@group(0) @binding(0) var overlayTexture: texture_2d<f32>;
@group(0) @binding(1) var overlaySampler: sampler;
@group(0) @binding(2) var<uniform> overlayParams: OverlayUniforms;
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let overlay = textureSampleLevel(overlayTexture, overlaySampler, input.textureCoordinate, 0.0);
  let alpha = overlayParams.solidColorAndAlpha.w;
  return vec4<f32>(overlay.rgb * alpha + overlayParams.solidColorAndAlpha.xyz * overlay.a * (1.0 - alpha), overlay.a);
}`;
}

class WebGpuOverlayCompositor {
  constructor(device, format) {
    this.device = device;
    this.format = format;
    const stage = gpuShaderStageFlags();
    const bufferUsage = gpuBufferUsageFlags();
    this.layout = device.createBindGroupLayout({
      label: 'glaze-webgpu-overlay-layout',
      entries: [
        { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'non-filtering' } },
        { binding: 2, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const module = device.createShaderModule({ label: 'glaze-webgpu-overlay', code: createWebGpuOverlayShader() });
    this.pipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-overlay-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [{
          format,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.sampler = device.createSampler({
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.uniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-overlay-uniforms',
      size: OVERLAY_UNIFORM_BYTES,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    this.uniformScratch = new Float32Array(4);
    this.texture = null;
    this.bindGroup = null;
    this.width = 0;
    this.height = 0;
  }

  ensureTexture(width, height) {
    if (this.texture && this.width === width && this.height === height) return;
    this.texture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    this.texture = this.device.createTexture({
      label: 'glaze-webgpu-overlay-texture',
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: usage.TEXTURE_BINDING | usage.COPY_DST | usage.RENDER_ATTACHMENT,
    });
    this.width = width;
    this.height = height;
    this.bindGroup = this.device.createBindGroup({
      label: 'glaze-webgpu-overlay-bind-group',
      layout: this.layout,
      entries: [
        { binding: 0, resource: this.texture.createView() },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: this.uniformBuffer } },
      ],
    });
  }

  draw(backend, overlayCanvas, { brightness = 1, dipColour = [0, 0, 0] } = {}) {
    const width = Math.max(1, overlayCanvas.width || backend.canvas.width || 1);
    const height = Math.max(1, overlayCanvas.height || backend.canvas.height || 1);
    this.ensureTexture(width, height);
    const encoded = encodeDisplayColour(dipColour);
    this.uniformScratch[0] = encoded[0];
    this.uniformScratch[1] = encoded[1];
    this.uniformScratch[2] = encoded[2];
    this.uniformScratch[3] = brightness;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformScratch);
    this.device.queue.copyExternalImageToTexture(
      { source: overlayCanvas },
      { texture: this.texture, premultipliedAlpha: true },
      [width, height],
    );
    const encoder = this.device.createCommandEncoder({ label: 'glaze-webgpu-overlay-pass' });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-overlay-pass',
      colorAttachments: [{
        view: backend.context.getCurrentTexture().createView(),
        loadOp: 'load',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  dispose() {
    this.texture?.destroy?.();
    this.uniformBuffer?.destroy?.();
    this.texture = null;
    this.bindGroup = null;
  }
}

/** Composites a 2D overlay canvas onto the WebGPU renderer's current swap-chain texture. */
export function compositeWebGpuOverlay(renderer, overlayCanvas, options = {}) {
  renderer.overlayCompositor ??= new WebGpuOverlayCompositor(renderer.device, renderer.backend.format);
  renderer.overlayCompositor.draw(renderer.backend, overlayCanvas, options);
}
