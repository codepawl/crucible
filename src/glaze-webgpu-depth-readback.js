// Scene depth target readback on the WebGPU Glaze renderer (#4361). Resolves sample 0 of the renderer's depth32float target
// into an r32float texture and returns bottom-to-top Float32Array depth values in [0, 1].
import { validateReadRegion } from './glaze-webgpu-float-output.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

const MAP_MODE_READ = 0x0001;
const BYTES_PER_PIXEL = 4;

function paddedBytesPerRow(byteWidth) {
  return Math.ceil(byteWidth / 256) * 256;
}

/** WGSL fullscreen pass that copies sample 0 of the scene depth texture into an r32float render target. */
export function createWebGpuDepthResolveShader({ multisampled }) {
  return `@group(0) @binding(0) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) f32 {
  let pixel = vec2<i32>(input.clipPosition.xy);
  return textureLoad(sceneDepth, pixel, 0);
}`;
}

function ensureDepthReadbackResources(renderer, width, height) {
  const multisampled = renderer.samples > 1;
  const existing = renderer.depthReadback;
  if (
    existing
    && existing.width === width
    && existing.height === height
    && existing.multisampled === multisampled
    && existing.depthView === renderer.msaaDepthView
  ) {
    return existing;
  }
  existing?.dispose?.();
  const device = renderer.device;
  const stage = gpuShaderStageFlags();
  const usage = gpuTextureUsageFlags();
  const layout = device.createBindGroupLayout({
    label: 'glaze-webgpu-depth-resolve-layout',
    entries: [{
      binding: 0,
      visibility: stage.FRAGMENT,
      texture: { sampleType: 'depth', multisampled },
    }],
  });
  const module = device.createShaderModule({
    label: 'glaze-webgpu-depth-resolve',
    code: createWebGpuDepthResolveShader({ multisampled }),
  });
  const pipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-depth-resolve-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: 'r32float' }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  const texture = device.createTexture({
    label: 'glaze-webgpu-depth-resolve-texture',
    size: [width, height, 1],
    format: 'r32float',
    usage: usage.RENDER_ATTACHMENT | (usage.COPY_SRC ?? 0x01),
  });
  const bindGroup = device.createBindGroup({
    label: 'glaze-webgpu-depth-resolve-bind-group',
    layout,
    entries: [{ binding: 0, resource: renderer.msaaDepthView }],
  });
  const resources = {
    width,
    height,
    multisampled,
    depthView: renderer.msaaDepthView,
    texture,
    view: texture.createView(),
    pipeline,
    bindGroup,
    dispose() {
      texture.destroy?.();
    },
  };
  renderer.depthReadback = resources;
  return resources;
}

/**
 * Reads back the stored scene depth buffer of the last frame as a bottom-to-top Float32Array of length
 * `region.width * region.height` (values in [0, 1]). Requires `depth: true` on the renderer.
 */
export async function readWebGpuDepth(renderer, region) {
  if (!renderer.depth) {
    throw new Error('readDepth requires depth: true on the WebGPU renderer.');
  }
  const width = renderer.targetWidth;
  const height = renderer.targetHeight;
  const targetRegion = validateReadRegion(width, height, region);
  const resources = ensureDepthReadbackResources(renderer, width, height);
  const device = renderer.device;
  const bytesPerRow = paddedBytesPerRow(targetRegion.width * BYTES_PER_PIXEL);
  const readback = device.createBuffer({
    label: 'glaze-webgpu-depth-readback',
    size: bytesPerRow * targetRegion.height,
    usage: 0x0001 | 0x0008,
  });
  const encoder = device.createCommandEncoder({ label: 'glaze-webgpu-depth-readback' });
  const pass = encoder.beginRenderPass({
    label: 'glaze-webgpu-depth-resolve-pass',
    colorAttachments: [{
      view: resources.view,
      clearValue: { r: renderer.reversedDepth ? 0 : 1, g: 0, b: 0, a: 1 },
      loadOp: 'clear',
      storeOp: 'store',
    }],
  });
  pass.setPipeline(resources.pipeline);
  pass.setBindGroup(0, resources.bindGroup);
  pass.draw(3);
  pass.end();
  encoder.copyTextureToBuffer(
    { texture: resources.texture, origin: [targetRegion.x, targetRegion.y, 0] },
    { buffer: readback, bytesPerRow, rowsPerImage: targetRegion.height },
    [targetRegion.width, targetRegion.height, 1],
  );
  device.queue.submit([encoder.finish()]);
  try {
    await readback.mapAsync(MAP_MODE_READ);
    const floats = new Float32Array(readback.getMappedRange());
    const rowFloats = bytesPerRow / 4;
    const result = new Float32Array(targetRegion.width * targetRegion.height);
    for (let row = 0; row < targetRegion.height; row++) {
      const sourceOffset = row * rowFloats;
      const destinationOffset = (targetRegion.height - 1 - row) * targetRegion.width;
      result.set(floats.subarray(sourceOffset, sourceOffset + targetRegion.width), destinationOffset);
    }
    readback.unmap();
    return result;
  } finally {
    readback.destroy?.();
  }
}
