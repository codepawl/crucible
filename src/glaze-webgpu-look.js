// 3D look LUT support on the WebGPU Glaze renderer (#4361). Matches src/view-transform-shader.js: resolves a built-in look
// name, a registered .cube catalog look or a parsed { size, data } table, then uploads it as an RGBA8 3D texture.
import { catalogLook } from './look-catalog.js';
import { resolveNamedLook } from './view-transform.js';
import { LOOK_NAMES } from './view-transform-names.js';
import { gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

const LOOK_FORMAT = 'rgba8unorm';

/** Resolves a look input (null/undefined, a LOOK_NAMES entry, a registered catalog .cube name or a parsed { size, data } LUT). */
export function resolveWebGpuLook(look) {
  if (look === undefined || look === null || look === false) return null;
  if (typeof look === 'string') {
    return LOOK_NAMES.includes(look) ? resolveNamedLook(look) : catalogLook(look);
  }
  const size = look?.size;
  const data = look?.data;
  if (!Number.isInteger(size) || size < 2 || !data || data.length < size ** 3 * 3) {
    throw new TypeError('look must be a look name or a parsed .cube table ({ size, data } from parseCube).');
  }
  return look;
}

/** Packs a parsed { size, data } 3D LUT into RGBA8 bytes with R fastest, then G, then B, matching createLookTexture in view-transform-shader.js. */
export function packLookTextureBytes(look) {
  const { size, data } = look;
  const count = size ** 3;
  const bytes = new Uint8Array(count * 4);
  for (let index = 0; index < count; index++) {
    for (let channel = 0; channel < 3; channel++) {
      const value = Math.min(1, Math.max(0, data[index * 3 + channel]));
      bytes[index * 4 + channel] = Math.round(value * 255);
    }
    bytes[index * 4 + 3] = 255;
  }
  return bytes;
}

/** 1x1x1 placeholder 3D texture bound at the post pass look slot when no look is active. */
export function createFallbackLookTexture(device) {
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label: 'glaze-webgpu-look-fallback',
    size: [1, 1, 1],
    dimension: '3d',
    format: LOOK_FORMAT,
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    new Uint8Array([255, 255, 255, 255]),
    { bytesPerRow: 4, rowsPerImage: 1 },
    [1, 1, 1],
  );
  return texture;
}

/** Uploads a resolved { size, data } 3D LUT into a size^3 RGBA8 3D texture. */
export function createWebGpuLookTexture(device, look) {
  const usage = gpuTextureUsageFlags();
  const { size } = look;
  const bytes = packLookTextureBytes(look);
  const texture = device.createTexture({
    label: 'glaze-webgpu-look',
    size: [size, size, size],
    dimension: '3d',
    format: LOOK_FORMAT,
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    bytes,
    { bytesPerRow: size * 4, rowsPerImage: size },
    [size, size, size],
  );
  return texture;
}
