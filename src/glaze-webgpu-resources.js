import { mat3, mat4 } from 'gl-matrix';
import { glassShadowTransmission } from './glaze-webgpu-glass.js';
import { geometryBoundingSphere } from './render-culling.js';
import { materialTags } from './shader-registry.js';
import { COAT_INSTANCE_OFFSET, coatLobeValues } from './glaze-webgpu-surface-lobes.js';
import { SHEEN_INSTANCE_OFFSET, sheenLobeValues } from './glaze-webgpu-sheen.js';
import { LIGHT_LINK_INSTANCE_OFFSET, lightLinkValues } from './glaze-webgpu-light-links.js';
import { SUBSURFACE_INSTANCE_FLOATS, SUBSURFACE_INSTANCE_OFFSET, subsurfaceLobeValues } from './glaze-webgpu-subsurface.js';
import { HAIR_TAG_CODE } from './glaze-webgpu-tags.js';
import { IMPOSTOR_TAG_CODE } from './glaze-webgpu-foliage.js';

const DEFAULT_MOSS_COLOR = [0.05, 0.085, 0.02];
export const MOSS_INSTANCE_OFFSET = SUBSURFACE_INSTANCE_OFFSET + SUBSURFACE_INSTANCE_FLOATS;
export const ASSEMBLY_INSTANCE_OFFSET = MOSS_INSTANCE_OFFSET + 4;
export const WEBGPU_INSTANCE_FLOATS = ASSEMBLY_INSTANCE_OFFSET + 8;
export const WEBGPU_INSTANCE_BYTES = WEBGPU_INSTANCE_FLOATS * 4;
export const ALPHA_MODE_CODES = Object.freeze({ opaque: 0, mask: 1, blend: 2, add: 3 });

/**
 * The opacity an instance record carries: the product of WebGL2's material and instance opacity (`materialAlphaState` and
 * `instanceOpacity` in src/renderer.js). Blended and additive parts take (opacity + opacityBias) times the part's
 * `opacityScale`, a mask part (opacity + opacityBias) alone, and an opaque part 1.
 */
export function webGpuInstanceOpacity(material, part) {
  const alphaMode = material.alphaMode ?? 'opaque';
  if (alphaMode === 'opaque') return 1;
  const opacity = (material.opacity ?? 1) + (material.opacityBias ?? 0);
  if (alphaMode !== 'blend' && alphaMode !== 'add') return opacity;
  return opacity * (part.opacityScale?.value ?? 1);
}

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

const SCRATCH_NORMAL_MATRIX = mat3.create();

export function createBufferWithData(device, typedArray, usage, label, minimumBytes = 4) {
  const paddedByteLength = Math.max(minimumBytes, alignBytes4(typedArray.byteLength));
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

// Match dielectricReflectance without allocating an RGB array per instance.
function dielectricChannel(reflectance, weight, tint = 1) {
  return Math.min(reflectance * tint, 1) * weight;
}

function writeInstanceSlot(target, index, value) {
  const previous = target[index];
  target[index] = value;
  return target[index] !== previous;
}

/** Packs one part into `target` at `instanceIndex` and returns true when any scalar changed. */
export function packWebGpuInstance(target, instanceIndex, part, hasBaseMap) {
  const offset = instanceIndex * WEBGPU_INSTANCE_FLOATS;
  const visible = part.visible !== false && part.visibility?.visible !== false && part.opacityScale?.value !== 0;
  const material = part.material ?? {};
  let changed = false;
  if (!visible) {
    for (let slot = 0; slot < 28; slot++) {
      if (writeInstanceSlot(target, offset + slot, 0)) changed = true;
    }
  } else {
    for (let slot = 0; slot < 16; slot++) {
      if (writeInstanceSlot(target, offset + slot, part.matrix[slot])) changed = true;
    }
    if (mat3.normalFromMat4(SCRATCH_NORMAL_MATRIX, part.matrix)) {
      changed = writeInstanceSlot(target, offset + 16, SCRATCH_NORMAL_MATRIX[0]) || changed;
      changed = writeInstanceSlot(target, offset + 17, SCRATCH_NORMAL_MATRIX[1]) || changed;
      changed = writeInstanceSlot(target, offset + 18, SCRATCH_NORMAL_MATRIX[2]) || changed;
      changed = writeInstanceSlot(target, offset + 19, material.doubleSided ? 1 : 0) || changed;
      changed = writeInstanceSlot(target, offset + 20, SCRATCH_NORMAL_MATRIX[3]) || changed;
      changed = writeInstanceSlot(target, offset + 21, SCRATCH_NORMAL_MATRIX[4]) || changed;
      changed = writeInstanceSlot(target, offset + 22, SCRATCH_NORMAL_MATRIX[5]) || changed;
      changed = writeInstanceSlot(target, offset + 23, glassShadowTransmission(material)) || changed;
      changed = writeInstanceSlot(target, offset + 24, SCRATCH_NORMAL_MATRIX[6]) || changed;
      changed = writeInstanceSlot(target, offset + 25, SCRATCH_NORMAL_MATRIX[7]) || changed;
      changed = writeInstanceSlot(target, offset + 26, SCRATCH_NORMAL_MATRIX[8]) || changed;
      changed = writeInstanceSlot(target, offset + 27, material.windScale ?? 1) || changed;
    }
  }
  const color = material.color ?? [0.8, 0.8, 0.8];
  const emissiveColor = material.emissiveColor ?? color;
  changed = writeInstanceSlot(target, offset + 28, color[0]) || changed;
  changed = writeInstanceSlot(target, offset + 29, color[1]) || changed;
  changed = writeInstanceSlot(target, offset + 30, color[2]) || changed;
  changed = writeInstanceSlot(target, offset + 31, material.metallic ?? 0) || changed;
  changed = writeInstanceSlot(target, offset + 32, material.roughness ?? 0.5) || changed;
  changed = writeInstanceSlot(target, offset + 33, material.emission ?? 0) || changed;
  changed = writeInstanceSlot(target, offset + 34, materialTags[material.tag] ?? (material.tag === 'hair' ? HAIR_TAG_CODE : (material.tag === 'impostor' ? IMPOSTOR_TAG_CODE : 0))) || changed;
  changed = writeInstanceSlot(target, offset + 35, part.receiveShadow === false ? 1 : 0) || changed;
  changed = writeInstanceSlot(target, offset + 36, emissiveColor[0]) || changed;
  changed = writeInstanceSlot(target, offset + 37, emissiveColor[1]) || changed;
  changed = writeInstanceSlot(target, offset + 38, emissiveColor[2]) || changed;
  changed = writeInstanceSlot(target, offset + 39, hasBaseMap ? 1 : 0) || changed;
  changed = writeInstanceSlot(target, offset + 40, webGpuInstanceOpacity(material, part)) || changed;
  changed = writeInstanceSlot(target, offset + 41, material.alphaCutoff ?? 0.5) || changed;
  changed = writeInstanceSlot(target, offset + 42, ALPHA_MODE_CODES[material.alphaMode ?? 'opaque'] ?? 0) || changed;
  // Pack dielectric RGB in the spare coat and link slots to keep the instance stride unchanged.
  const ior = material.ior ?? 1.5;
  const reflectance = ((ior - 1) / (ior + 1)) ** 2;
  const weight = material.specular ?? 1;
  const tint = material.specularColor;
  changed = writeInstanceSlot(target, offset + 43, Math.min(weight, 1)) || changed;
  changed = writeInstanceSlot(target, offset + COAT_INSTANCE_OFFSET + 2, dielectricChannel(reflectance, weight, tint?.[0])) || changed;
  changed = writeInstanceSlot(target, offset + COAT_INSTANCE_OFFSET + 3, dielectricChannel(reflectance, weight, tint?.[1])) || changed;
  changed = writeInstanceSlot(target, offset + LIGHT_LINK_INSTANCE_OFFSET + 2, dielectricChannel(reflectance, weight, tint?.[2])) || changed;
  const [coatStrength, coatRoughness] = coatLobeValues(material);
  changed = writeInstanceSlot(target, offset + COAT_INSTANCE_OFFSET, coatStrength) || changed;
  changed = writeInstanceSlot(target, offset + COAT_INSTANCE_OFFSET + 1, coatRoughness) || changed;
  const sheen = sheenLobeValues(material);
  for (let channel = 0; channel < sheen.length; channel += 1) {
    changed = writeInstanceSlot(target, offset + SHEEN_INSTANCE_OFFSET + channel, sheen[channel]) || changed;
  }
  const [maskLow, maskHigh] = lightLinkValues(material);
  changed = writeInstanceSlot(target, offset + LIGHT_LINK_INSTANCE_OFFSET, maskLow) || changed;
  changed = writeInstanceSlot(target, offset + LIGHT_LINK_INSTANCE_OFFSET + 1, maskHigh) || changed;
  const subsurface = subsurfaceLobeValues(material);
  for (let slot = 0; slot < subsurface.length; slot += 1) {
    changed = writeInstanceSlot(target, offset + SUBSURFACE_INSTANCE_OFFSET + slot, subsurface[slot]) || changed;
  }
  const moss = material.moss ?? 0;
  const mossColor = material.mossColor ?? DEFAULT_MOSS_COLOR;
  changed = writeInstanceSlot(target, offset + MOSS_INSTANCE_OFFSET, moss) || changed;
  for (let channel = 0; channel < 3; channel++) {
    changed = writeInstanceSlot(target, offset + MOSS_INSTANCE_OFFSET + 1 + channel, moss ? mossColor[channel] : 0) || changed;
  }
  const assemblyOffset = part.assembly?.offset;
  const assemblyDetail = part.assembly?.detailOffset;
  const retroSnap = material.retro?.vertexSnap;
  for (let axis = 0; axis < 3; axis++) {
    changed = writeInstanceSlot(target, offset + ASSEMBLY_INSTANCE_OFFSET + axis, assemblyOffset ? assemblyOffset[axis] : 0) || changed;
    changed = writeInstanceSlot(target, offset + ASSEMBLY_INSTANCE_OFFSET + 4 + axis, assemblyDetail ? assemblyDetail[axis] : 0) || changed;
  }
  changed = writeInstanceSlot(target, offset + ASSEMBLY_INSTANCE_OFFSET + 3, retroSnap ? retroSnap[0] : 0) || changed;
  changed = writeInstanceSlot(target, offset + ASSEMBLY_INSTANCE_OFFSET + 7, retroSnap ? retroSnap[1] : 0) || changed;
  return changed;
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

// A part given as `ground` (the agent preview's fitted floor) is drawn as given, as on WebGL2. `true` draws the studio floor.
export function groundPartFor(ground, world, parts) {
  if (ground && typeof ground === 'object') return ground;
  return ground && !world ? createStudioFloorPart(computeStudioFloorHeight(parts)) : null;
}
