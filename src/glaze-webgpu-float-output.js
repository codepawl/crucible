// Float target readback for WebGPU frames, including linearOutput radiance above 1 (#4361). Mirrors createFloatOutput and
// readFloatPixels in src/float-output.js: renders the final post pass into an rgba16float target and returns bottom-to-top Float32Array RGBA.
import { createWebGpuPostShader } from './glaze-webgpu-shaders.js';
import { gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

const MAP_MODE_READ = 0x0001;
const FLOAT_OUTPUT_FORMAT = 'rgba16float';
const BYTES_PER_PIXEL = 8;

function paddedBytesPerRow(byteWidth) {
  return Math.ceil(byteWidth / 256) * 256;
}

/** Decodes an IEEE 754 binary16 bit pattern to a JavaScript number. */
export function float16ToFloat32(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x03ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/** Validates the region against frame dimensions with the same checks as src/float-output.js. */
export function validateReadRegion(frameWidth, frameHeight, region) {
  if (!Number.isInteger(frameWidth) || frameWidth < 1 || !Number.isInteger(frameHeight) || frameHeight < 1) {
    throw new RangeError('Frame size must be positive integers.');
  }
  const resolved = region ?? { x: 0, y: 0, width: frameWidth, height: frameHeight };
  if (!resolved || typeof resolved !== 'object' || ![resolved.x, resolved.y, resolved.width, resolved.height].every(Number.isInteger)) {
    throw new RangeError('The region must use integer x, y, width and height.');
  }
  if (resolved.x < 0 || resolved.y < 0 || resolved.width < 1 || resolved.height < 1 || resolved.x + resolved.width > frameWidth || resolved.y + resolved.height > frameHeight) {
    throw new RangeError('The region lies outside the rendered frame.');
  }
  return resolved;
}

function ensureFloatOutputResources(renderer, width, height) {
  const existing = renderer.floatOutput;
  if (existing && existing.width === width && existing.height === height && existing.viewTransform === renderer.viewTransform) {
    return existing;
  }
  existing?.dispose?.();
  const device = renderer.device;
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label: 'glaze-webgpu-float-output',
    size: [width, height, 1],
    format: FLOAT_OUTPUT_FORMAT,
    usage: usage.RENDER_ATTACHMENT | (usage.COPY_SRC ?? 0x01),
  });
  const module = device.createShaderModule({
    label: 'glaze-webgpu-float-post',
    code: createWebGpuPostShader({ viewTransform: renderer.viewTransform, transparent: renderer.transparent }),
  });
  const pipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-float-post-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [renderer.layouts.postBindGroupLayout] }),
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: FLOAT_OUTPUT_FORMAT }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  const resources = {
    width,
    height,
    viewTransform: renderer.viewTransform,
    texture,
    view: texture.createView(),
    pipeline,
    dispose() {
      texture.destroy?.();
    },
  };
  renderer.floatOutput = resources;
  return resources;
}

/**
 * Draws `frame` through the WebGPU post pass into an rgba16float target (preserving linear radiance above 1 when
 * `frame.linearOutput` is true) and resolves to RGBA Float32Array rows ordered bottom to top, matching src/float-output.js.
 */
export async function readWebGpuFloatPixels(renderer, frame, region) {
  const isPass = frame?.pass !== undefined;
  if (!isPass && !renderer.hdr) {
    throw new Error('readFloatPixels needs hdr: true on the WebGPU renderer; pass hdr: true or use PNG output.');
  }
  const width = Math.max(1, renderer.canvas.width || 300);
  const height = Math.max(1, renderer.canvas.height || 150);
  const targetRegion = validateReadRegion(width, height, region);
  let sourceTexture;
  if (isPass) {
    renderer.render({ ...frame, passFloat: true }, { skipCopy: true });
    sourceTexture = renderer.webGpuPasses.colorTexture;
  } else {
    const resources = ensureFloatOutputResources(renderer, width, height);
    renderer.render(frame, { view: resources.view, pipeline: resources.pipeline });
    sourceTexture = resources.texture;
  }

  const device = renderer.device;
  const bytesPerRow = paddedBytesPerRow(targetRegion.width * BYTES_PER_PIXEL);
  const readback = device.createBuffer({
    label: 'glaze-webgpu-float-readback',
    size: bytesPerRow * targetRegion.height,
    usage: 0x0001 | 0x0008,
  });
  const encoder = device.createCommandEncoder({ label: 'glaze-webgpu-float-copy' });
  encoder.copyTextureToBuffer(
    { texture: sourceTexture, origin: [targetRegion.x, targetRegion.y, 0] },
    { buffer: readback, bytesPerRow, rowsPerImage: targetRegion.height },
    [targetRegion.width, targetRegion.height, 1],
  );
  device.queue.submit([encoder.finish()]);
  try {
    await readback.mapAsync(MAP_MODE_READ);
    const halfWords = new Uint16Array(readback.getMappedRange());
    const rowWords = bytesPerRow / 2;
    const pixels = new Float32Array(targetRegion.width * targetRegion.height * 4);
    for (let row = 0; row < targetRegion.height; row++) {
      const sourceOffset = row * rowWords;
      const destinationOffset = (targetRegion.height - 1 - row) * targetRegion.width * 4;
      for (let index = 0; index < targetRegion.width * 4; index++) {
        pixels[destinationOffset + index] = float16ToFloat32(halfWords[sourceOffset + index]);
      }
    }
    readback.unmap();
    return pixels;
  } finally {
    readback.destroy?.();
  }
}
