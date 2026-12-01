import { mat3, mat4 } from 'gl-matrix';
import { WEBGPU_INSTANCE_FLOATS } from './glaze-webgpu-shaders.js';
import { geometryBoundingSphere } from './render-culling.js';
import { materialTags } from './shader-registry.js';

export const ALPHA_MODE_CODES = Object.freeze({ opaque: 0, mask: 1, blend: 2, add: 3 });

export function gpuBufferUsageFlags() {
  return globalThis.GPUBufferUsage ?? {
    VERTEX: 0x0020,
    INDEX: 0x0010,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
    COPY_DST: 0x0008,
  };
}

export function gpuTextureUsageFlags() {
  return globalThis.GPUTextureUsage ?? {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    RENDER_ATTACHMENT: 0x10,
  };
}

export function gpuShaderStageFlags() {
  return globalThis.GPUShaderStage ?? {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
    COMPUTE: 0x4,
  };
}

export function isMirroredMatrix(matrix) {
  const determinant = matrix[0] * (matrix[5] * matrix[10] - matrix[6] * matrix[9])
    - matrix[4] * (matrix[1] * matrix[10] - matrix[2] * matrix[9])
    + matrix[8] * (matrix[1] * matrix[6] - matrix[2] * matrix[5]);
  return determinant < 0;
}

export function computeStudioFloorHeight(parts) {
  let bottom = Infinity;
  let top = -Infinity;
  for (const part of parts) {
    if (!part.geometry?.positions?.length || !part.matrix) continue;
    const { minimum, maximum } = geometryBoundingSphere(part.geometry);
    let low = part.matrix[13];
    let spread = 0;
    for (let axis = 0; axis < 3; axis++) {
      const scale = part.matrix[1 + axis * 4];
      low += Math.min(scale * minimum[axis], scale * maximum[axis]);
      spread += Math.abs(scale) * (maximum[axis] - minimum[axis]);
    }
    bottom = Math.min(bottom, low);
    top = Math.max(top, low + spread);
  }
  const height = top - bottom;
  return 0.019 - bottom > height * 0.1 ? bottom + height * 0.02 : 0.019;
}

export function createStudioFloorPart(height) {
  return {
    name: 'Studio floor',
    geometry: {
      positions: new Float32Array([-100, height, -100, -100, height, 100, 100, height, 100, 100, height, -100]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    },
    matrix: mat4.create(),
    material: { color: [0.04, 0.05, 0.06], metallic: 0, roughness: 1, emission: 0, tag: 'floor' },
  };
}

export function alignBytes4(byteLength) {
  return Math.max(4, Math.ceil(byteLength / 4) * 4);
}

export function createBufferWithData(device, typedArray, usage, label) {
  const paddedByteLength = alignBytes4(typedArray.byteLength);
  const buffer = device.createBuffer({
    label,
    size: paddedByteLength,
    usage: usage | gpuBufferUsageFlags().COPY_DST,
  });
  device.queue.writeBuffer(buffer, 0, typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  return buffer;
}

export function ensureFloat32Buffer(value, vertexCount, components) {
  if (value instanceof Float32Array && value.length >= vertexCount * components) return value;
  const filled = new Float32Array(vertexCount * components);
  if (value && value.length) filled.set(value.subarray ? value.subarray(0, filled.length) : value.slice(0, filled.length));
  return filled;
}

export function ensureUint32Indices(geometry) {
  const indices = geometry.indices;
  if (indices instanceof Uint32Array) return indices;
  if (indices instanceof Uint16Array || Array.isArray(indices)) return Uint32Array.from(indices);
  const vertexCount = Math.floor((geometry.positions?.length ?? 0) / 3);
  const sequential = new Uint32Array(vertexCount);
  for (let index = 0; index < vertexCount; index++) sequential[index] = index;
  return sequential;
}

export function packWebGpuInstance(target, instanceIndex, part, hasBaseMap) {
  const offset = instanceIndex * WEBGPU_INSTANCE_FLOATS;
  const visible = part.visible !== false && part.visibility?.visible !== false && part.opacityScale?.value !== 0;
  const material = part.material ?? {};
  if (!visible) {
    target.fill(0, offset, offset + 28);
  } else {
    target.set(part.matrix, offset);
    const normalMatrix = mat3.create();
    if (mat3.normalFromMat4(normalMatrix, part.matrix)) {
      target[offset + 16] = normalMatrix[0];
      target[offset + 17] = normalMatrix[1];
      target[offset + 18] = normalMatrix[2];
      target[offset + 19] = material.doubleSided ? 1 : 0;
      target[offset + 20] = normalMatrix[3];
      target[offset + 21] = normalMatrix[4];
      target[offset + 22] = normalMatrix[5];
      target[offset + 23] = 0;
      target[offset + 24] = normalMatrix[6];
      target[offset + 25] = normalMatrix[7];
      target[offset + 26] = normalMatrix[8];
      target[offset + 27] = 0;
    }
  }
  const color = material.color ?? [0.8, 0.8, 0.8];
  const emissiveColor = material.emissiveColor ?? color;
  target[offset + 28] = color[0];
  target[offset + 29] = color[1];
  target[offset + 30] = color[2];
  target[offset + 31] = material.metallic ?? 0;
  target[offset + 32] = material.roughness ?? 0.5;
  target[offset + 33] = material.emission ?? 0;
  target[offset + 34] = materialTags[material.tag] ?? 0;
  target[offset + 35] = part.receiveShadow === false ? 1 : 0;
  target[offset + 36] = emissiveColor[0];
  target[offset + 37] = emissiveColor[1];
  target[offset + 38] = emissiveColor[2];
  target[offset + 39] = hasBaseMap ? 1 : 0;
  const opacityScale = part.opacityScale?.value ?? 1;
  target[offset + 40] = (material.opacity ?? 1) * opacityScale;
  target[offset + 41] = material.alphaCutoff ?? 0.5;
  target[offset + 42] = ALPHA_MODE_CODES[material.alphaMode ?? 'opaque'] ?? 0;
  target[offset + 43] = Math.min(material.specular ?? 1, 1);
}

export function createSolidWhiteFloat16Texture(device, label) {
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label,
    size: [1, 1, 1],
    format: 'rgba16float',
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    new Uint16Array([0x3c00, 0x3c00, 0x3c00, 0x3c00]),
    { bytesPerRow: 8, rowsPerImage: 1 },
    [1, 1, 1],
  );
  return texture;
}

export function createSolidWhiteTexture(device) {
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label: 'glaze-webgpu-white',
    size: [1, 1, 1],
    format: 'rgba8unorm',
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

export function uploadBaseMapTexture(device, mapDescriptor) {
  if (!mapDescriptor?.data) return null;
  const width = mapDescriptor.width;
  const height = mapDescriptor.height;
  if (!(width > 0 && height > 0)) return null;
  const bytes = mapDescriptor.data instanceof Uint8Array ? mapDescriptor.data : new Uint8Array(mapDescriptor.data);
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label: 'glaze-webgpu-basemap',
    size: [width, height, 1],
    format: 'rgba8unorm',
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    bytes,
    { bytesPerRow: width * 4, rowsPerImage: height },
    [width, height, 1],
  );
  return { texture, bytes: bytes.byteLength };
}
