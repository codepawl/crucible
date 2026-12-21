// Baked 3D irradiance grid on WebGPU (#4363): uploads spherical-harmonic L1 diffuse irradiance and sky occlusion
// into an rgba16float 3D texture and evaluates it with the same x-axis interpolation and yz hardware filtering as
// src/irradiance-grid.js.
import {
  DETAIL_SAMPLER_BINDING,
  DETAIL_TEXTURE_BINDING,
} from './glaze-webgpu-detail-wgsl.js';
import {
  HEIGHT_MAP_SAMPLER_BINDING,
  HEIGHT_MAP_TEXTURE_BINDING,
} from './glaze-webgpu-height-map.js';
import {
  LAYER_MAP_FIRST_BINDING,
  layerMapEntries,
} from './glaze-webgpu-layers.js';
import {
  LIGHT_MAP_SAMPLER_BINDING,
  LIGHT_MAP_TEXTURE_BINDING,
} from './glaze-webgpu-light-map.js';
import {
  MATERIAL_MAP_COUNT,
  MATERIAL_MAP_PARAMETER_BINDING,
  hasMaterialMaps,
} from './glaze-webgpu-material-maps.js';
import {
  createBufferWithData,
  gpuBufferUsageFlags,
  gpuShaderStageFlags,
  gpuTextureUsageFlags,
} from './glaze-webgpu-resources.js';

export const IRRADIANCE_GRID_UNIFORM_BINDING = 23;
export const IRRADIANCE_GRID_TEXTURE_BINDING = 24;
export const IRRADIANCE_GRID_SAMPLER_BINDING = 25;

const COEFFICIENTS_PER_NODE = 16;
const MAXIMUM_TEXTURE_3D_DIMENSION = 2048;
const MAXIMUM_GROUP2_TEXTURES = 10;
const FLOAT_SCRATCH = new Float32Array(1);
const UINT_SCRATCH = new Uint32Array(FLOAT_SCRATCH.buffer);

/** Converts a finite JS number to signed IEEE 754 binary16 bits (clamped to [-65504, 65504]). */
export function floatToSignedHalf(value) {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(-65504, Math.min(65504, value));
  FLOAT_SCRATCH[0] = clamped;
  const bits = UINT_SCRATCH[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 112;
  const mantissa = bits & 0x007fffff;
  if (exponent <= 0) {
    if (exponent < -10) return sign;
    const shifted = (mantissa | 0x00800000) >>> (1 - exponent);
    return sign | ((shifted + 0x00001000 + ((shifted >>> 13) & 1)) >>> 13);
  }
  if (exponent >= 31) return sign | 0x7bff;
  const rounded = mantissa + 0x00000fff + ((mantissa >>> 13) & 1);
  if (rounded & 0x00800000) return sign | ((exponent + 1) << 10);
  return sign | (exponent << 10) | (rounded >>> 13);
}

/** Encodes a Float32Array of SH coefficients into a Uint16Array of signed binary16 values. */
export function packIrradianceGridHalfData(data, expectedLength) {
  const packed = new Uint16Array(expectedLength);
  for (let index = 0; index < expectedLength; index += 1) {
    packed[index] = floatToSignedHalf(data[index]);
  }
  return packed;
}

/** True when `grid` holds valid dimensions, origin, cellSize and coefficient data for WebGPU 3D upload. */
export function isValidIrradianceGrid(grid) {
  if (!grid || typeof grid !== 'object') return false;
  const { size, origin, cellSize, data } = grid;
  if (!Array.isArray(size) || size.length !== 3) return false;
  const [nodesX, nodesY, nodesZ] = size;
  if (![nodesX, nodesY, nodesZ].every(value => Number.isInteger(value) && value >= 1)) return false;
  if (nodesX * 4 > MAXIMUM_TEXTURE_3D_DIMENSION || nodesY > MAXIMUM_TEXTURE_3D_DIMENSION || nodesZ > MAXIMUM_TEXTURE_3D_DIMENSION) return false;
  if (!Array.isArray(origin) || origin.length !== 3 || !origin.every(Number.isFinite)) return false;
  if (typeof cellSize !== 'number' || !Number.isFinite(cellSize) || cellSize <= 0) return false;
  const required = nodesX * nodesY * nodesZ * COEFFICIENTS_PER_NODE;
  return data instanceof Float32Array && data.length >= required;
}

/** Plain refusal reason for material.irradianceGrid on WebGPU, or null when WebGPU draws it identically to WebGL2. */
export function irradianceGridRefusal(part) {
  const material = part?.material;
  const grid = material?.irradianceGrid;
  if (grid === undefined || grid === null) return null;
  if (!isValidIrradianceGrid(grid)) return 'irradianceGrid needs finite origin, positive cellSize, integer size and Float32Array data';
  if (material.layers) return null;
  const layerCount = layerMapEntries(material).length;
  const usesMaps = hasMaterialMaps(material) || layerCount > 0;
  if (usesMaps) {
    const totalTextures = MATERIAL_MAP_COUNT
      + Number(Boolean(material.heightMap && material.heightScale > 0))
      + Number(Boolean(material.detailNormalMap))
      + Number(Boolean(material.lightMap))
      + layerCount
      + 1;
    if (totalTextures > MAXIMUM_GROUP2_TEXTURES) {
      return 'combining irradianceGrid with that many material maps exceeds texture slots';
    }
  }
  return null;
}

/** Layout entries for Group 2 bindings 23..25 carrying the irradiance grid uniform, 3D texture and sampler. */
export function irradianceGridLayoutEntries() {
  const visibility = gpuShaderStageFlags().FRAGMENT;
  return [
    { binding: IRRADIANCE_GRID_UNIFORM_BINDING, visibility, buffer: { type: 'uniform' } },
    { binding: IRRADIANCE_GRID_TEXTURE_BINDING, visibility, texture: { sampleType: 'float', viewDimension: '3d' } },
    { binding: IRRADIANCE_GRID_SAMPLER_BINDING, visibility, sampler: { type: 'filtering' } },
  ];
}

/** Bind group entries for Group 2 bindings 23..25 from an uploaded irradiance grid record. */
export function irradianceGridBindEntries(uploaded) {
  return [
    { binding: IRRADIANCE_GRID_UNIFORM_BINDING, resource: { buffer: uploaded.uniformBuffer } },
    { binding: IRRADIANCE_GRID_TEXTURE_BINDING, resource: uploaded.view },
    { binding: IRRADIANCE_GRID_SAMPLER_BINDING, resource: uploaded.sampler },
  ];
}

/** Uploads one 3D rgba16float irradiance grid texture and uniform block, cached per grid object on the renderer. */
export function uploadWebGpuIrradianceGrid(renderer, grid) {
  const cache = renderer.irradianceGridCache ??= new WeakMap();
  if (cache.has(grid)) return { ...cache.get(grid), bytes: 0 };
  const device = renderer.device;
  const [nodesX, nodesY, nodesZ] = grid.size;
  const width = nodesX * 4;
  const expectedLength = nodesX * nodesY * nodesZ * COEFFICIENTS_PER_NODE;
  const packed = packIrradianceGridHalfData(grid.data, expectedLength);
  const textureUsage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label: 'glaze-webgpu-irradiance-grid',
    dimension: '3d',
    size: [width, nodesY, nodesZ],
    format: 'rgba16float',
    usage: textureUsage.TEXTURE_BINDING | textureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    packed,
    { bytesPerRow: width * 8, rowsPerImage: nodesY },
    [width, nodesY, nodesZ],
  );
  const sampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    addressModeW: 'clamp-to-edge',
  });
  const uniformValues = new Float32Array([
    grid.origin[0], grid.origin[1], grid.origin[2], grid.cellSize,
    nodesX, nodesY, nodesZ, 0,
  ]);
  const uniformBuffer = createBufferWithData(
    device,
    uniformValues,
    gpuBufferUsageFlags().UNIFORM,
    'glaze-webgpu-irradiance-grid-uniforms',
  );
  renderer.gpuTextures.push(texture);
  renderer.gpuBuffers.push(uniformBuffer);
  const record = { texture, view: texture.createView({ dimension: '3d' }), sampler, uniformBuffer };
  cache.set(grid, record);
  return { ...record, bytes: packed.byteLength };
}

/** Cached Group 2 bind group layout for an untextured or textured material that carries an irradianceGrid. */
export function getOrCreateIrradianceMaterialLayout(renderer, { hasBaseMap, hasHeight, hasDetail, hasLightMap, layerCount }) {
  const key = `${hasBaseMap ? 1 : 0}:${hasHeight ? 1 : 0}:${hasDetail ? 1 : 0}:${hasLightMap ? 1 : 0}:${layerCount}`;
  const cache = renderer.irradianceMaterialLayouts ??= new Map();
  if (cache.has(key)) return cache.get(key);
  const visibility = gpuShaderStageFlags().FRAGMENT;
  const entries = [];
  if (hasBaseMap) {
    for (let slot = 0; slot < MATERIAL_MAP_COUNT; slot += 1) {
      entries.push(
        { binding: slot * 2, visibility, texture: { sampleType: 'float' } },
        { binding: slot * 2 + 1, visibility, sampler: { type: 'filtering' } },
      );
    }
    entries.push({ binding: MATERIAL_MAP_PARAMETER_BINDING, visibility, buffer: { type: 'uniform' } });
    if (hasHeight) {
      entries.push(
        { binding: HEIGHT_MAP_TEXTURE_BINDING, visibility, texture: { sampleType: 'float' } },
        { binding: HEIGHT_MAP_SAMPLER_BINDING, visibility, sampler: { type: 'filtering' } },
      );
    }
    if (hasDetail) {
      entries.push(
        { binding: DETAIL_TEXTURE_BINDING, visibility, texture: { sampleType: 'float' } },
        { binding: DETAIL_SAMPLER_BINDING, visibility, sampler: { type: 'filtering' } },
      );
    }
    if (hasLightMap) {
      entries.push(
        { binding: LIGHT_MAP_TEXTURE_BINDING, visibility, texture: { sampleType: 'float' } },
        { binding: LIGHT_MAP_SAMPLER_BINDING, visibility, sampler: { type: 'filtering' } },
      );
    }
    for (let slot = 0; slot < layerCount; slot += 1) {
      entries.push(
        { binding: LAYER_MAP_FIRST_BINDING + slot * 2, visibility, texture: { sampleType: 'float' } },
        { binding: LAYER_MAP_FIRST_BINDING + slot * 2 + 1, visibility, sampler: { type: 'filtering' } },
      );
    }
  }
  entries.push(...irradianceGridLayoutEntries());
  const layout = renderer.device.createBindGroupLayout({
    label: `glaze-webgpu-irradiance-layout-${key}`,
    entries,
  });
  cache.set(key, layout);
  return layout;
}

export const IRRADIANCE_GRID_BINDINGS_WGSL = `struct IrradianceGridUniforms {
  originAndCell: vec4<f32>,
  size: vec4<f32>,
};
@group(2) @binding(${IRRADIANCE_GRID_UNIFORM_BINDING}) var<uniform> irradianceGrid: IrradianceGridUniforms;
@group(2) @binding(${IRRADIANCE_GRID_TEXTURE_BINDING}) var irradianceGridTexture: texture_3d<f32>;
@group(2) @binding(${IRRADIANCE_GRID_SAMPLER_BINDING}) var irradianceGridSampler: sampler;
`;

export const IRRADIANCE_GRID_FUNCTIONS_WGSL = `
fn irradianceGridSample(position: vec3<f32>, normal: vec3<f32>) -> vec4<f32> {
  let grid = clamp(
    (position + normal * irradianceGrid.originAndCell.w * 0.5 - irradianceGrid.originAndCell.xyz) / irradianceGrid.originAndCell.w,
    vec3<f32>(0.0),
    irradianceGrid.size.xyz - vec3<f32>(1.0),
  );
  let left = floor(grid.x);
  let right = min(left + 1.0, irradianceGrid.size.x - 1.0);
  let blend = grid.x - left;
  let across = (grid.yz + vec2<f32>(0.5)) / irradianceGrid.size.yz;
  let rowWidth = 4.0 * irradianceGrid.size.x;
  let direction = vec4<f32>(1.0, normal);
  var result = vec4<f32>(0.0);
  for (var channel = 0u; channel < 4u; channel += 1u) {
    let slot = f32(channel) + 0.5;
    let first = textureSampleLevel(irradianceGridTexture, irradianceGridSampler, vec3<f32>((4.0 * left + slot) / rowWidth, across.x, across.y), 0.0);
    let second = textureSampleLevel(irradianceGridTexture, irradianceGridSampler, vec3<f32>((4.0 * right + slot) / rowWidth, across.x, across.y), 0.0);
    result[channel] = dot(mix(first, second, blend), direction);
  }
  return max(result, vec4<f32>(0.0));
}
`;

export const IRRADIANCE_GRID_OCCLUSION_WGSL = `  let irradianceGridValue = irradianceGridSample(input.worldPosition, normal);
  occlusion *= min(irradianceGridValue.a, 1.0);
`;

export const IRRADIANCE_GRID_RADIANCE_WGSL = `  radiance += color * (1.0 - metallic) * irradianceGridValue.rgb;
`;
