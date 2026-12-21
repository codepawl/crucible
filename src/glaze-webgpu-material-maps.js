// Material texture maps on the WebGPU Glaze renderer (#4360): the descriptors a material carries, the sampler and format each one
// needs, and the upload with its mip chain. The WebGL2 renderer (src/renderer.js, configureTexture) is the reference: the colour
// texture is `map` (WebGPU also reads the older `baseMap`), every map follows its own `colorSpace` (sRGB unless it says linear),
// the filters and wrap modes are glTF enums, and a normal map keeps the spread of each mip level in its alpha channel.
import { gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

export const MATERIAL_MAP_COUNT = 5;
/** Bindings of group 2: texture then sampler for each map in this order, then one uniform buffer. */
export const MATERIAL_MAP_PARAMETER_BINDING = 10;
/** 12 floats of scales and flags (packMaterialMapParameters), 4 of the height block (src/glaze-webgpu-height-map.js), 8 of the detail block, then 4 of the light block (src/glaze-webgpu-light-map.js). */
export const MATERIAL_MAP_PARAMETER_FLOATS = 28;
/** The detail normal map takes floats 16 to 23 (see packDetailParameters). */
export const DETAIL_PARAMETER_OFFSET = 16;
const MAXIMUM_ANISOTROPY = 16;
const LINEAR_MIPMAP_NEAREST = 9985;
const NEAREST = 9728;
const MAXIMUM_BAKED_ALPHA = 254;
const COMPRESSED_BLOCK_SIZE = 4;

/** WebGPU formats and optional device features for precompressed KTX2 images (src/compressed-texture.js). */
export const WEBGPU_COMPRESSED_FORMATS = Object.freeze({
  bc7: Object.freeze({ feature: 'texture-compression-bc', linear: 'bc7-rgba-unorm', srgb: 'bc7-rgba-unorm-srgb', blockBytes: 16 }),
  'bc1-rgba': Object.freeze({ feature: 'texture-compression-bc', linear: 'bc1-rgba-unorm', srgb: 'bc1-rgba-unorm-srgb', blockBytes: 8 }),
  bc3: Object.freeze({ feature: 'texture-compression-bc', linear: 'bc3-rgba-unorm', srgb: 'bc3-rgba-unorm-srgb', blockBytes: 16 }),
  'etc2-rgb': Object.freeze({ feature: 'texture-compression-etc2', linear: 'etc2-rgb8unorm', srgb: 'etc2-rgb8unorm-srgb', blockBytes: 8 }),
  'etc2-rgba': Object.freeze({ feature: 'texture-compression-etc2', linear: 'etc2-rgba8unorm', srgb: 'etc2-rgba8unorm-srgb', blockBytes: 16 }),
  'astc-4x4': Object.freeze({ feature: 'texture-compression-astc', linear: 'astc-4x4-unorm', srgb: 'astc-4x4-unorm-srgb', blockBytes: 16 }),
});

const WRAP_MODES = Object.freeze({ 10497: 'repeat', 33071: 'clamp-to-edge', 33648: 'mirror-repeat' });
// glTF filter enum: [minFilter, mipmapFilter]; null means the texture has one level.
const MIN_FILTERS = Object.freeze({
  9728: ['nearest', null],
  9729: ['linear', null],
  9984: ['nearest', 'nearest'],
  9985: ['linear', 'nearest'],
  9986: ['nearest', 'linear'],
  9987: ['linear', 'linear'],
});

const isEmpty = value => value === undefined || value === null;

/** The five maps in the order of the shader bindings: colour, normal, metallic-roughness, occlusion, emissive. */
export function materialMapDescriptors(material) {
  return [
    material?.map ?? material?.baseMap ?? null,
    material?.normalMap ?? null,
    material?.metallicRoughnessMap ?? null,
    material?.occlusionMap ?? null,
    material?.emissiveMap ?? null,
  ];
}

/** True when the material takes the textured path: any of the five maps, or a detail normal map (which needs the UVs and the frame). */
export function hasMaterialMaps(material) {
  return materialMapDescriptors(material).some(Boolean) || Boolean(material?.detailNormalMap) || Boolean(material?.lightMap);
}

function compressedDescriptorInfo(descriptor) {
  const compressed = descriptor?.image?.compressed;
  if (!compressed) return null;
  const format = WEBGPU_COMPRESSED_FORMATS[compressed.name];
  const { width, height } = descriptorSize(descriptor);
  const levels = compressed.levels;
  if (
    !format
    || !(width > 0 && height > 0)
    || width % COMPRESSED_BLOCK_SIZE !== 0
    || height % COMPRESSED_BLOCK_SIZE !== 0
    || !Array.isArray(levels)
    || !levels.length
  ) {
    return { unsupported: true };
  }
  return { compressed, format, width, height, levels };
}

function effectiveMinFilter(descriptor) {
  const filter = descriptor?.minFilter ?? 9987;
  const compressed = descriptor?.image?.compressed;
  return compressed?.minFilter ? compressed.minFilter(filter) : filter;
}

/** The reason one descriptor cannot be drawn exactly as WebGL2 draws it, or null. */
export function materialMapRefusal(descriptor, maxAnisotropy = MAXIMUM_ANISOTROPY, secondUv = false, deviceFeatures = null) {
  if (isEmpty(descriptor)) return null;
  const compressed = compressedDescriptorInfo(descriptor);
  if (compressed && (compressed.unsupported || (deviceFeatures && !deviceFeatures.has?.(compressed.format.feature)))) {
    return 'precompressed (KTX2) texture images require WebGL2 when the format, size or device feature is unsupported (WebGPU limit)';
  }
  if ((descriptor.uvChannel ?? 0) !== 0 && !(secondUv && descriptor.uvChannel === 1)) return 'this texture cannot use UV channel 1 on WebGPU (WebGPU limit)';
  if (!isEmpty(descriptor.minFilter) && (!Number.isInteger(descriptor.minFilter) || !MIN_FILTERS[descriptor.minFilter])) return 'an unknown minFilter requires WebGL2 (WebGPU limit)';
  if (!isEmpty(descriptor.magFilter) && ![9728, 9729].includes(descriptor.magFilter)) return 'an unknown magFilter requires WebGL2 (WebGPU limit)';
  for (const wrap of [descriptor.wrapS, descriptor.wrapT]) {
    if (!isEmpty(wrap) && (!Number.isInteger(wrap) || !WRAP_MODES[wrap])) return 'an unknown texture wrap mode requires WebGL2 (WebGPU limit)';
  }
  // WebGL2 applies anisotropy only when both spatial filters are linear.
  // WebGPU also requires a linear mip filter for anisotropy above one.
  if (effectiveMinFilter(descriptor) === LINEAR_MIPMAP_NEAREST && descriptor.magFilter !== NEAREST && maxAnisotropy > 1) {
    return 'LINEAR_MIPMAP_NEAREST with linear magnification needs maxAnisotropy 1 on WebGPU (WebGPU limit)';
  }
  return null;
}

/** GPUSamplerDescriptor of a texture descriptor. A smoothly filtered, mipmapped texture gets the same anisotropy WebGL2 applies. */
export function textureSamplerDescriptor(descriptor, maxAnisotropy = MAXIMUM_ANISOTROPY) {
  const [minFilter, mipmapFilter] = MIN_FILTERS[effectiveMinFilter(descriptor)];
  const magFilter = (descriptor?.magFilter ?? 9729) === 9728 ? 'nearest' : 'linear';
  const smooth = minFilter === 'linear' && magFilter === 'linear' && mipmapFilter === 'linear';
  return {
    addressModeU: WRAP_MODES[descriptor?.wrapS ?? 10497],
    addressModeV: WRAP_MODES[descriptor?.wrapT ?? 10497],
    magFilter,
    minFilter,
    mipmapFilter: mipmapFilter ?? 'nearest',
    ...(smooth ? { maxAnisotropy } : {}),
  };
}

export function textureHasMipmaps(descriptor) {
  if (descriptor?.image?.compressed) return (descriptor.image.compressed.levels?.length ?? 1) > 1;
  return MIN_FILTERS[descriptor?.minFilter ?? 9987][1] !== null;
}

/** Colour data is sRGB unless the descriptor says linear, in every slot (as WebGL2 chooses SRGB8_ALPHA8 or RGBA8). */
export function textureFormatFor(descriptor) {
  const compressed = descriptor?.image?.compressed;
  if (compressed) {
    const format = WEBGPU_COMPRESSED_FORMATS[compressed.name];
    if (format) return descriptor.colorSpace === 'linear' ? format.linear : format.srgb;
  }
  return descriptor?.colorSpace === 'linear' ? 'rgba8unorm' : 'rgba8unorm-srgb';
}

export function mipLevelCount(width, height) {
  return Math.floor(Math.log2(Math.max(width, height))) + 1;
}

/** Normal maps of linear data get the baked spread, exactly when WebGL2 bakes it (src/normal-map-variance.js). */
export function bakesNormalSpread(descriptor, isNormalMap) {
  return isNormalMap && !descriptor?.image?.compressed && descriptor?.colorSpace === 'linear' && textureHasMipmaps(descriptor) && !descriptor.mipLevels;
}

/**
 * [normalScale x, normalScale y, occlusionStrength, baseUvChannel, hasNormalMap, hasMetallicRoughnessMap, hasOcclusionMap, hasEmissiveMap,
 * boxMapScale, boxMapAxis, 0, 0, then 4 height floats and 8 detail floats]. A boxMapScale above 0 projects the colour, normal, metallic-roughness and emissive maps along
 * the object axes instead of reading UVs, as the WebGL2 shader does (src/shaders.js, sampleBox); pattern materials use it.
 */
export function packMaterialMapParameters(material, target = new Float32Array(MATERIAL_MAP_PARAMETER_FLOATS)) {
  const [color, normal, metallicRoughness, occlusion, emissive] = materialMapDescriptors(material);
  const normalScale = material?.normalScale ?? [1, 1];
  target[0] = normalScale[0];
  target[1] = normalScale[1];
  target[2] = material?.occlusionStrength ?? 1;
  // The spare scale component selects the base UV. The four other flags match WebGL2: 0 absent, 1 UV0, 2 UV1.
  target[3] = color?.uvChannel ?? 0;
  target[4] = normal ? 1 + (normal.uvChannel ?? 0) : 0;
  target[5] = metallicRoughness ? 1 + (metallicRoughness.uvChannel ?? 0) : 0;
  target[6] = occlusion ? 1 + (occlusion.uvChannel ?? 0) : 0;
  target[7] = emissive ? 1 + (emissive.uvChannel ?? 0) : 0;
  target[8] = material?.boxMapScale ?? 0;
  target[9] = material?.boxMapAxis ?? 1;
  target[10] = 0;
  target[11] = 0;
  packDetailParameters(material, target);
  return target;
}

const pairOf = (value, fallback) => (Array.isArray(value) ? value : [value ?? fallback, value ?? fallback]);

/**
 * Floats 16 to 23: [detailNormalScale x, y, detailUvScale u, v, hasDetailNormalMap, detailRoughnessStrength, 0, 0]. A material
 * without a detail map leaves them zero, which the shader reads as no detail.
 */
function packDetailParameters(material, target) {
  target.fill(0, DETAIL_PARAMETER_OFFSET, DETAIL_PARAMETER_OFFSET + 8);
  if (!material?.detailNormalMap) return;
  const [scaleX, scaleY] = pairOf(material.detailNormalScale, 1);
  const [uvScaleX, uvScaleY] = pairOf(material.detailUvScale, 1);
  target.set([scaleX, scaleY, uvScaleX, uvScaleY, 1 + (material.detailNormalMap.uvChannel ?? 0), material.detailRoughnessStrength ?? 0], DETAIL_PARAMETER_OFFSET);
}

function descriptorSize(descriptor) {
  const source = descriptor.image ?? descriptor;
  return { width: source.naturalWidth ?? source.displayWidth ?? source.width, height: source.naturalHeight ?? source.displayHeight ?? source.height };
}

function flippedRows(bytes, width, height) {
  const flipped = new Uint8Array(bytes.length);
  const stride = width * 4;
  for (let row = 0; row < height; row++) flipped.set(bytes.subarray((height - 1 - row) * stride, (height - row) * stride), row * stride);
  return flipped;
}

function writeLevelBytes(device, texture, level, bytes, width, height) {
  device.queue.writeTexture({ texture, mipLevel: level }, bytes, { bytesPerRow: width * 4, rowsPerImage: height }, [width, height, 1]);
}

const MIP_SHADER = `
@group(0) @binding(0) var source: texture_2d<f32>;

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  let corner = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
}

fn texelAt(texel: vec2<i32>) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(source, 0));
  return textureLoad(source, min(texel, size - vec2<i32>(1)), 0);
}

@fragment
fn boxMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let first = vec2<i32>(position.xy) * 2;
  return 0.25 * (texelAt(first) + texelAt(first + vec2<i32>(1, 0)) + texelAt(first + vec2<i32>(0, 1)) + texelAt(first + vec2<i32>(1, 1)));
}

// The mean vector of the normals one texel stands for: its direction times (1 - spread). A level 0 texel has spread 0.
fn meanVector(texel: vec2<i32>, fromBase: bool) -> vec3<f32> {
  let stored = texelAt(texel);
  var direction = stored.xyz * 2.0 - 1.0;
  let directionLength = length(direction);
  direction = select(direction / directionLength, vec3<f32>(0.0, 0.0, 1.0), directionLength < 1e-6);
  let spreadCode = select(stored.w, 0.0, fromBase);
  return direction * (1.0 - spreadCode * spreadCode);
}

fn spreadLevel(position: vec4<f32>, fromBase: bool) -> vec4<f32> {
  let first = vec2<i32>(position.xy) * 2;
  let mean = 0.25 * (meanVector(first, fromBase) + meanVector(first + vec2<i32>(1, 0), fromBase) + meanVector(first + vec2<i32>(0, 1), fromBase) + meanVector(first + vec2<i32>(1, 1), fromBase));
  let meanLength = length(mean);
  let direction = select(mean / meanLength, vec3<f32>(0.0, 0.0, 1.0), meanLength < 1e-6);
  let spread = clamp(1.0 - meanLength, 0.0, 1.0);
  return vec4<f32>(direction * 0.5 + 0.5, min(round(255.0 * sqrt(spread)), ${MAXIMUM_BAKED_ALPHA}.0) / 255.0);
}

@fragment
fn spreadFromBaseMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  return spreadLevel(position, true);
}

@fragment
fn spreadMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  return spreadLevel(position, false);
}

@fragment
fn clearAlphaMain() -> @location(0) vec4<f32> {
  return vec4<f32>(0.0);
}
`;

const mipPipelinesByDevice = new WeakMap();

function mipPipeline(device, entryPoint, format) {
  let cache = mipPipelinesByDevice.get(device);
  if (!cache) {
    cache = { module: device.createShaderModule({ label: 'glaze-webgpu-mip', code: MIP_SHADER }), pipelines: new Map() };
    mipPipelinesByDevice.set(device, cache);
  }
  const key = `${entryPoint}:${format}`;
  if (!cache.pipelines.has(key)) {
    const alphaOnly = entryPoint === 'clearAlphaMain';
    cache.pipelines.set(key, device.createRenderPipeline({
      label: `glaze-webgpu-mip-${entryPoint}`,
      layout: 'auto',
      vertex: { module: cache.module, entryPoint: 'vertexMain' },
      fragment: { module: cache.module, entryPoint, targets: [{ format, ...(alphaOnly ? { writeMask: globalThis.GPUColorWrite?.ALPHA ?? 0x8 } : {}) }] },
      primitive: { topology: 'triangle-list' },
    }));
  }
  return cache.pipelines.get(key);
}

function drawLevel(encoder, pipeline, targetView, sourceView, device) {
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: targetView, loadOp: 'load', storeOp: 'store' }] });
  pass.setPipeline(pipeline);
  if (sourceView) {
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: sourceView }] }));
  }
  pass.draw(3);
  pass.end();
}

function generateMipChain(device, texture, format, width, height, spread) {
  const encoder = device.createCommandEncoder({ label: 'glaze-webgpu-mips' });
  const levels = mipLevelCount(width, height);
  if (spread) drawLevel(encoder, mipPipeline(device, 'clearAlphaMain', format), texture.createView({ baseMipLevel: 0, mipLevelCount: 1 }), null, device);
  for (let level = 1; level < levels; level++) {
    const entry = !spread ? 'boxMain' : level === 1 ? 'spreadFromBaseMain' : 'spreadMain';
    drawLevel(
      encoder,
      mipPipeline(device, entry, format),
      texture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
      texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }),
      device,
    );
  }
  device.queue.submit([encoder.finish()]);
}

/** Hardware box-filtered mip chain for a 2D texture array (used by splat terrain layers, #4363). */
export function generateTextureArrayMipChain(device, texture, format, size, layerCount) {
  const levels = mipLevelCount(size, size);
  if (levels <= 1) return;
  const encoder = device.createCommandEncoder({ label: 'glaze-webgpu-array-mips' });
  const pipeline = mipPipeline(device, 'boxMain', format);
  for (let layer = 0; layer < layerCount; layer++) {
    for (let level = 1; level < levels; level++) {
      drawLevel(
        encoder,
        pipeline,
        texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: level, mipLevelCount: 1 }),
        texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: level - 1, mipLevelCount: 1 }),
        device,
      );
    }
  }
  device.queue.submit([encoder.finish()]);
}

function uploadCompressedTexture(device, descriptor, info, maxAnisotropy) {
  if (info.unsupported) {
    throw new Error('WebGPU cannot upload this compressed texture format or size. Use BC7, BC1-RGBA, BC3, ASTC 4x4 or ETC2 with multiple-of-4 dimensions, or transcode to RGBA8.');
  }
  if (device.features && !device.features.has(info.format.feature)) {
    throw new Error(`WebGPU device lacks ${info.format.feature} for ${info.compressed.name} texture. Use WebGL2 or transcode KTX2 to RGBA8.`);
  }
  const usage = gpuTextureUsageFlags();
  const format = descriptor.colorSpace === 'linear' ? info.format.linear : info.format.srgb;
  const texture = device.createTexture({
    label: 'glaze-webgpu-material-map',
    size: [info.width, info.height, 1],
    format,
    mipLevelCount: info.levels.length,
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  info.levels.forEach((level, index) => {
    const blocksX = Math.ceil(level.width / COMPRESSED_BLOCK_SIZE);
    const blocksY = Math.ceil(level.height / COMPRESSED_BLOCK_SIZE);
    device.queue.writeTexture(
      { texture, mipLevel: index },
      level.data,
      { bytesPerRow: blocksX * info.format.blockBytes, rowsPerImage: blocksY },
      [blocksX * COMPRESSED_BLOCK_SIZE, blocksY * COMPRESSED_BLOCK_SIZE, 1],
    );
  });
  return { texture, sampler: device.createSampler(textureSamplerDescriptor(descriptor, maxAnisotropy)), bytes: info.compressed.bytes };
}

/**
 * Uploads one material map descriptor: `{ image, colorSpace, wrapS, wrapT, minFilter, magFilter, flipY, mipLevels }` as WebGL2 reads it
 * (`image` is a canvas, bitmap, image element, precompressed KTX2 image or `{ width, height, data }`), or the older `{ width, height, data }` base map.
 * Returns `{ texture, sampler, bytes }` or null when the descriptor holds no pixels.
 */
export function uploadMaterialMapTexture(device, descriptor, { isNormalMap = false, maxAnisotropy } = {}) {
  const compressed = compressedDescriptorInfo(descriptor);
  if (compressed) return uploadCompressedTexture(device, descriptor, compressed, maxAnisotropy);
  const { width, height } = descriptorSize(descriptor);
  if (!(width > 0 && height > 0)) return null;
  const format = textureFormatFor(descriptor);
  const mipmapped = textureHasMipmaps(descriptor);
  const levels = mipmapped ? mipLevelCount(width, height) : 1;
  const usage = gpuTextureUsageFlags();
  const texture = device.createTexture({
    label: 'glaze-webgpu-material-map',
    size: [width, height, 1],
    format,
    mipLevelCount: levels,
    usage: usage.TEXTURE_BINDING | usage.COPY_DST | usage.RENDER_ATTACHMENT,
  });
  const source = descriptor.image ?? descriptor;
  if (source.data) {
    const bytes = source.data instanceof Uint8Array ? source.data : new Uint8Array(source.data.buffer ?? source.data, source.data.byteOffset ?? 0, source.data.byteLength);
    writeLevelBytes(device, texture, 0, descriptor.flipY ? flippedRows(bytes, width, height) : bytes, width, height);
  } else {
    device.queue.copyExternalImageToTexture({ source, flipY: Boolean(descriptor.flipY) }, { texture, premultipliedAlpha: false }, [width, height]);
  }
  if (levels > 1) {
    if (descriptor.mipLevels) descriptor.mipLevels.forEach((level, index) => writeLevelBytes(device, texture, index + 1, level.data, level.width, level.height));
    else generateMipChain(device, texture, format, width, height, bakesNormalSpread(descriptor, isNormalMap));
  }
  const bytes = Math.round(width * height * 4 * (levels > 1 ? 4 / 3 : 1));
  return { texture, sampler: device.createSampler(textureSamplerDescriptor(descriptor, maxAnisotropy)), bytes };
}
