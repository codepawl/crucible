// Multi-layer splat terrain on WebGPU (#4363): 2D texture arrays (colour, normal, roughness+height), optional 2D mask map,
// and the WGSL port of src/splat-shader.js. Lazily imported by WebGPUGlazeRenderer.create only when a scene uses material.layers.
import { generateTextureArrayMipChain, mipLevelCount } from './glaze-webgpu-material-maps.js';
import { createBufferWithData, gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { buildSplatPixels, packSplatParameters, resolveSplatSize } from './splat.js';

export const SPLAT_UNIFORM_FLOATS = 88;

const SPLAT_BINDINGS_WGSL = `@group(2) @binding(0) var splatColor: texture_2d_array<f32>;
@group(2) @binding(1) var splatNormal: texture_2d_array<f32>;
@group(2) @binding(2) var splatPacked: texture_2d_array<f32>;
@group(2) @binding(3) var splatSampler: sampler;
@group(2) @binding(4) var splatMask: texture_2d<f32>;
@group(2) @binding(5) var splatMaskSampler: sampler;
struct SplatUniforms {
  layer: array<vec4<f32>, 4>,
  tint: array<vec4<f32>, 4>,
  slope: array<vec4<f32>, 4>,
  heightRange: array<vec4<f32>, 4>,
  maskChannel: vec4<f32>,
  maskInvert: vec4<f32>,
  blend: vec4<f32>,
  options: vec4<f32>,
  maskBounds: vec4<f32>,
  variation: vec4<f32>,
};
@group(2) @binding(6) var<uniform> splat: SplatUniforms;
@group(2) @binding(7) var splatEmissiveMap: texture_2d<f32>;
@group(2) @binding(8) var splatEmissiveSampler: sampler;
`;

const SPLAT_FUNCTIONS_WGSL = `
const SPLAT_ROTATION: mat2x2<f32> = mat2x2<f32>(vec2<f32>(0.8253, 0.5646), vec2<f32>(-0.5646, 0.8253));
const SPLAT_SECOND_SCALE: f32 = 0.58;
const SPLAT_SECOND_OFFSET: vec2<f32> = vec2<f32>(0.37, 0.71);

struct SplatPlane {
  uv: vec2<f32>,
  dx: vec2<f32>,
  dy: vec2<f32>,
  tangent: vec3<f32>,
  bitangent: vec3<f32>,
  face: vec3<f32>,
};

struct SplatResult {
  color: vec3<f32>,
  normal: vec3<f32>,
  roughness: f32,
  cavity: f32,
};

fn splatRange(value: f32, minimum: f32, maximum: f32, softness: f32) -> f32 {
  let width = max(softness, 0.0001);
  return smoothstep(minimum - width, minimum + width, value) * (1.0 - smoothstep(maximum - width, maximum + width, value));
}

fn splatOctaves(position: vec2<f32>) -> f32 {
  return terrainNoise(position).x * 0.5 + terrainNoise(position * 2.03 + vec2<f32>(7.1)).x * 0.3 + terrainNoise(position * 4.11 + vec2<f32>(13.7)).x * 0.2;
}

fn splatVariationTint(worldPosition: vec3<f32>, footprint: f32) -> vec3<f32> {
  let amount = splat.variation.x;
  if (amount < 0.001) {
    return vec3<f32>(1.0);
  }
  let fieldScale = splatOctaves(worldPosition.xz * 0.008 + vec2<f32>(3.7)) - 0.5;
  let patchScale = splatOctaves(worldPosition.xz * 0.05 + vec2<f32>(21.0)) - 0.5;
  let clumpScale = splatOctaves(worldPosition.xz * 0.35 + vec2<f32>(41.0)) - 0.5;
  let distant = smoothstep(0.02, 0.2, footprint);
  let brightness = 1.0 + (fieldScale * 0.8 + patchScale * 0.9 + clumpScale * mix(0.35, 0.7, distant)) * amount;
  let dryness = smoothstep(0.4, 0.68, splatOctaves(worldPosition.xz * 0.02 + vec2<f32>(11.0)));
  let lush = smoothstep(0.48, 0.75, splatOctaves(worldPosition.xz * 0.04 + vec2<f32>(57.0)));
  var hue = mix(vec3<f32>(1.0), vec3<f32>(1.3, 1.05, 0.55), dryness * 0.8);
  hue = mix(hue, vec3<f32>(0.72, 0.92, 0.8), lush * 0.7);
  return mix(vec3<f32>(1.0), hue, min(amount, 1.0)) * max(brightness, 0.35);
}

fn splatMaskValue(layerIndex: i32, weights: vec4<f32>) -> f32 {
  let channel = splat.maskChannel[layerIndex];
  if (channel < -0.5) {
    return 1.0;
  }
  let value = select(
    select(select(weights.a, weights.b, channel < 2.5), weights.g, channel < 1.5),
    weights.r,
    channel < 0.5,
  );
  return select(value, 1.0 - value, splat.maskInvert[layerIndex] > 0.5);
}

fn splatContrastDivisor(blend: f32) -> f32 {
  return sqrt(blend * blend + (1.0 - blend) * (1.0 - blend));
}

fn splatTapTwoScale(source: texture_2d_array<f32>, plane: SplatPlane, layer: i32, blend: f32) -> vec4<f32> {
  let first = textureSampleGrad(source, splatSampler, plane.uv, layer, plane.dx, plane.dy);
  if (blend < 0.003) {
    return first;
  }
  let secondUv = SPLAT_ROTATION * plane.uv * SPLAT_SECOND_SCALE + SPLAT_SECOND_OFFSET;
  let secondDx = SPLAT_ROTATION * plane.dx * SPLAT_SECOND_SCALE;
  let secondDy = SPLAT_ROTATION * plane.dy * SPLAT_SECOND_SCALE;
  let mixed = mix(first, textureSampleGrad(source, splatSampler, secondUv, layer, secondDx, secondDy), blend);
  let mean = textureSampleLevel(source, splatSampler, vec2<f32>(0.5, 0.5), layer, 12.0);
  return mean + (mixed - mean) / splatContrastDivisor(blend);
}

fn splatNormalTwoScale(plane: SplatPlane, layer: i32, blend: f32) -> vec3<f32> {
  let first = textureSampleGrad(splatNormal, splatSampler, plane.uv, layer, plane.dx, plane.dy).xyz * 2.0 - 1.0;
  if (blend < 0.003) {
    return first;
  }
  let secondUv = SPLAT_ROTATION * plane.uv * SPLAT_SECOND_SCALE + SPLAT_SECOND_OFFSET;
  let secondDx = SPLAT_ROTATION * plane.dx * SPLAT_SECOND_SCALE;
  let secondDy = SPLAT_ROTATION * plane.dy * SPLAT_SECOND_SCALE;
  var second = textureSampleGrad(splatNormal, splatSampler, secondUv, layer, secondDx, secondDy).xyz * 2.0 - 1.0;
  let rotatedXy = second.xy * SPLAT_ROTATION;
  second = vec3<f32>(rotatedXy.x, rotatedXy.y, second.z);
  var mixed = mix(first, second, blend);
  let divisor = splatContrastDivisor(blend);
  return vec3<f32>(mixed.xy / divisor, mixed.z);
}

fn splatParallaxOffset(top: SplatPlane, layer: i32, viewSlope: vec2<f32>, depthInUv: f32) -> vec2<f32> {
  var offset = vec2<f32>(0.0);
  for (var refinement = 0; refinement < 3; refinement += 1) {
    let height = textureSampleGrad(splatPacked, splatSampler, top.uv + offset, layer, top.dx, top.dy).y;
    offset = -viewSlope * depthInUv * (1.0 - height);
  }
  return offset;
}

fn splatPlane(worldCoordinates: vec2<f32>, worldDx: vec2<f32>, worldDy: vec2<f32>, scale: f32, tangent: vec3<f32>, bitangent: vec3<f32>, face: vec3<f32>) -> SplatPlane {
  return SplatPlane(worldCoordinates / scale, worldDx / scale, worldDy / scale, tangent, bitangent, face);
}

fn splatPackedSample(layer: i32, top: SplatPlane, sideX: SplatPlane, sideZ: SplatPlane, projection: vec3<f32>, blend: f32) -> vec2<f32> {
  var result = vec2<f32>(0.0);
  if (projection.y > 0.002) {
    result += splatTapTwoScale(splatPacked, top, layer, blend).xy * projection.y;
  }
  if (projection.x > 0.002) {
    result += splatTapTwoScale(splatPacked, sideX, layer, blend).xy * projection.x;
  }
  if (projection.z > 0.002) {
    result += splatTapTwoScale(splatPacked, sideZ, layer, blend).xy * projection.z;
  }
  return result;
}

fn splatTilt(tangentNormal: vec3<f32>, plane: SplatPlane, strength: f32) -> vec3<f32> {
  return (plane.tangent * tangentNormal.x + plane.bitangent * tangentNormal.y) * strength;
}

struct SplatLayerSample {
  color: vec3<f32>,
  tilt: vec3<f32>,
};

fn splatColorSample(layer: i32, top: SplatPlane, sideX: SplatPlane, sideZ: SplatPlane, projection: vec3<f32>, blend: f32) -> SplatLayerSample {
  let strength = splat.layer[layer].y;
  var color = vec3<f32>(0.0);
  var tilt = vec3<f32>(0.0);
  if (projection.y > 0.002) {
    color += splatTapTwoScale(splatColor, top, layer, blend).rgb * projection.y;
    tilt += splatTilt(splatNormalTwoScale(top, layer, blend), top, strength) * projection.y;
  }
  if (projection.x > 0.002) {
    color += splatTapTwoScale(splatColor, sideX, layer, blend).rgb * projection.x;
    tilt += splatTilt(splatNormalTwoScale(sideX, layer, blend), sideX, strength) * projection.x;
  }
  if (projection.z > 0.002) {
    color += splatTapTwoScale(splatColor, sideZ, layer, blend).rgb * projection.z;
    tilt += splatTilt(splatNormalTwoScale(sideZ, layer, blend), sideZ, strength) * projection.z;
  }
  color *= splat.tint[layer].rgb;
  return SplatLayerSample(color, tilt);
}

fn applySplat(baseColor: vec3<f32>, geometric: vec3<f32>, worldPosition: vec3<f32>, eye: vec3<f32>, vertexMaskRgb: vec3<f32>, sampledMask: vec4<f32>, topDx: vec2<f32>, topDy: vec2<f32>, worldDxY: f32, worldDyY: f32, xzFootprint: f32) -> SplatResult {
  let layerCount = i32(splat.options.z);
  let slope = degrees(acos(clamp(geometric.y, -1.0, 1.0)));
  let zSign = select(1.0, -1.0, geometric.z < 0.0);
  let xSign = select(1.0, -1.0, geometric.x < 0.0);
  let topCoordinates = worldPosition.xz;
  let sideXCoordinates = vec2<f32>(-xSign * worldPosition.z, -worldPosition.y);
  let sideXDx = vec2<f32>(-xSign * topDx.y, -worldDxY);
  let sideXDy = vec2<f32>(-xSign * topDy.y, -worldDyY);
  let sideZCoordinates = vec2<f32>(zSign * worldPosition.x, -worldPosition.y);
  let sideZDx = vec2<f32>(zSign * topDx.x, -worldDxY);
  let sideZDy = vec2<f32>(zSign * topDy.x, -worldDyY);
  let up = vec3<f32>(0.0, 1.0, 0.0);
  let topTangent = vec3<f32>(1.0, 0.0, 0.0);
  let topBitangent = vec3<f32>(0.0, 0.0, -1.0);
  let sideXTangent = vec3<f32>(0.0, 0.0, -xSign);
  let sideZTangent = vec3<f32>(zSign, 0.0, 0.0);

  let lowFrequency = terrainNoise(worldPosition.xz * 0.045).x;
  let blend = select(0.0, mix(0.5, lowFrequency, 0.7), splat.options.x > 0.0);
  let variationTint = splatVariationTint(worldPosition, xzFootprint);
  let edgeJitter = (splatOctaves(worldPosition.xz * 0.3 + vec2<f32>(71.0)) - 0.5) * 2.0 * splat.variation.y;
  let ruleSlope = slope + edgeJitter * 9.0;
  let ruleHeight = worldPosition.y + edgeJitter * 1.6;
  let maskWeights = select(vec4<f32>(vertexMaskRgb, 1.0), sampledMask, splat.options.y > 0.5);

  var weights = array<f32, 4>(0.0, 0.0, 0.0, 0.0);
  var covered = 0.0;
  for (var index = 0; index < 4; index += 1) {
    if (index >= layerCount) {
      break;
    }
    if (splat.layer[index].w < 0.5) {
      continue;
    }
    var weight = 1.0;
    if (splat.slope[index].w > 0.5) {
      weight *= splatRange(ruleSlope, splat.slope[index].x, splat.slope[index].y, splat.slope[index].z);
    }
    if (splat.heightRange[index].w > 0.5) {
      weight *= splatRange(ruleHeight, splat.heightRange[index].x, splat.heightRange[index].y, splat.heightRange[index].z);
    }
    weight *= splatMaskValue(index, maskWeights);
    weights[index] = weight;
    covered = max(covered, weight);
  }
  for (var index = 0; index < 4; index += 1) {
    if (index >= layerCount) {
      break;
    }
    if (splat.layer[index].w < 0.5) {
      weights[index] = 1.0 - covered;
    }
  }

  let horizontalFourth = pow(max(1.0 - geometric.y * geometric.y, 0.0), 2.0);
  let verticalFourth = pow(geometric.y, 4.0);
  let stretchLimit = horizontalFourth / max(horizontalFourth + verticalFourth, 0.0001);
  let triplanarAmount = min(smoothstep(splat.blend.z, splat.blend.w, slope), stretchLimit);
  var sideShare = pow(abs(geometric.xz), vec2<f32>(4.0));
  sideShare /= max(sideShare.x + sideShare.y, 0.0001);

  let toEye = normalize(eye - worldPosition);
  let viewSlope = toEye.xz / max(toEye.y, 0.35);
  let parallaxFade = 1.0 - smoothstep(0.004, 0.03, xzFootprint);
  var topOffsets = array<vec2<f32>, 4>(vec2<f32>(0.0), vec2<f32>(0.0), vec2<f32>(0.0), vec2<f32>(0.0));
  var packedSamples = array<vec2<f32>, 4>(vec2<f32>(0.5), vec2<f32>(0.5), vec2<f32>(0.5), vec2<f32>(0.5));
  var projections = array<vec3<f32>, 4>(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 1.0, 0.0));
  var scores = array<f32, 4>(-1.0, -1.0, -1.0, -1.0);
  var highestScore = -1.0;
  for (var index = 0; index < 4; index += 1) {
    if (index >= layerCount) {
      break;
    }
    if (weights[index] < 0.002) {
      continue;
    }
    let scale = splat.layer[index].x;
    let tri = select(0.0, triplanarAmount, splat.layer[index].z > 0.5);
    let projection = vec3<f32>(tri * sideShare.x, 1.0 - tri, tri * sideShare.y);
    var top = splatPlane(topCoordinates, topDx, topDy, scale, topTangent, topBitangent, up);
    let sideX = splatPlane(sideXCoordinates, sideXDx, sideXDy, scale, sideXTangent, up, vec3<f32>(xSign, 0.0, 0.0));
    let sideZ = splatPlane(sideZCoordinates, sideZDx, sideZDy, scale, sideZTangent, up, vec3<f32>(0.0, 0.0, zSign));
    let parallaxDepth = splat.variation.z * parallaxFade * projection.y / scale;
    if (parallaxDepth > 0.0001) {
      topOffsets[index] = splatParallaxOffset(top, index, viewSlope, parallaxDepth);
    }
    top.uv += topOffsets[index];
    projections[index] = projection;
    packedSamples[index] = splatPackedSample(index, top, sideX, sideZ, projection, blend);
    scores[index] = weights[index] + packedSamples[index].y * splat.blend.y;
    highestScore = max(highestScore, scores[index]);
  }

  var total = 0.0;
  for (var index = 0; index < 4; index += 1) {
    if (index >= layerCount) {
      break;
    }
    let weight = select(max(scores[index] - (highestScore - splat.blend.x), 0.0) * step(0.002, weights[index]), 0.0, scores[index] < 0.0);
    weights[index] = weight;
    total += weight;
  }
  total = max(total, 0.0001);

  var blendedColor = vec3<f32>(0.0);
  var blendedTilt = vec3<f32>(0.0);
  var blendedRoughness = 0.0;
  var blendedHeight = 0.0;
  for (var index = 0; index < 4; index += 1) {
    if (index >= layerCount) {
      break;
    }
    let weight = weights[index] / total;
    if (weight < 0.004) {
      continue;
    }
    let scale = splat.layer[index].x;
    var top = splatPlane(topCoordinates, topDx, topDy, scale, topTangent, topBitangent, up);
    let sideX = splatPlane(sideXCoordinates, sideXDx, sideXDy, scale, sideXTangent, up, vec3<f32>(xSign, 0.0, 0.0));
    let sideZ = splatPlane(sideZCoordinates, sideZDx, sideZDy, scale, sideZTangent, up, vec3<f32>(0.0, 0.0, zSign));
    top.uv += topOffsets[index];
    let layerSample = splatColorSample(index, top, sideX, sideZ, projections[index], blend);
    blendedColor += layerSample.color * weight;
    blendedTilt += layerSample.tilt * weight;
    blendedRoughness += packedSamples[index].x * weight;
    blendedHeight += packedSamples[index].y * weight;
  }

  return SplatResult(
    baseColor * blendedColor * variationTint,
    normalize(geometric + blendedTilt),
    blendedRoughness,
    mix(1.0, mix(0.55, 1.0, smoothstep(0.1, 0.85, blendedHeight)), splat.options.w),
  );
}
`;

/** WGSL pieces for a splat material shader. */
export function splatShaderParts(vertexColors) {
  return {
    bindings: SPLAT_BINDINGS_WGSL,
    functions: SPLAT_FUNCTIONS_WGSL,
    samples: `  let splatMaskUv = clamp((input.worldPosition.xz - splat.maskBounds.xy) / (splat.maskBounds.zw - splat.maskBounds.xy), vec2<f32>(0.0), vec2<f32>(1.0));
  let splatSampledMask = textureSample(splatMask, splatMaskSampler, splatMaskUv);
  let splatTopDx = dpdx(input.worldPosition.xz);
  let splatTopDy = dpdy(input.worldPosition.xz);
  let splatWorldDxY = dpdx(input.worldPosition.y);
  let splatWorldDyY = dpdy(input.worldPosition.y);
  let splatXzFootprint = length(fwidth(input.worldPosition.xz));
`,
    preNormal: `  let splatResult = applySplat(vec3<f32>(1.0), normal, input.worldPosition, eye, ${vertexColors ? 'input.vertexTint.rgb' : 'vec3<f32>(1.0)'}, splatSampledMask, splatTopDx, splatTopDy, splatWorldDxY, splatWorldDyY, splatXzFootprint);
  normal = splatResult.normal;
  let splatCavity = splatResult.cavity;
`,
    colorApply: '  color *= splatResult.color;\n',
    roughnessApply: '  roughness = splatResult.roughness;\n',
  };
}

/** Creates the Group 2 bind group layout for splat terrain batches. */
export function createSplatBindGroupLayout(device, extraEntries = []) {
  const stage = gpuShaderStageFlags();
  return device.createBindGroupLayout({
    label: extraEntries.length ? 'glaze-webgpu-splat-irradiance-layout' : 'glaze-webgpu-splat-material-layout',
    entries: [
      { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
      { binding: 1, visibility: stage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
      { binding: 2, visibility: stage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
      { binding: 3, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 4, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 5, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 6, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 7, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 8, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
      ...extraEntries,
    ],
  });
}

function createTextureArray(device, format, size, layerCount, pixels, label) {
  const usage = gpuTextureUsageFlags();
  const levels = mipLevelCount(size, size);
  const texture = device.createTexture({
    label,
    size: [size, size, layerCount],
    format,
    mipLevelCount: levels,
    usage: usage.TEXTURE_BINDING | usage.COPY_DST | usage.RENDER_ATTACHMENT,
  });
  const layerBytes = size * size * 4;
  for (let layer = 0; layer < layerCount; layer++) {
    device.queue.writeTexture(
      { texture, mipLevel: 0, origin: [0, 0, layer] },
      pixels.subarray(layer * layerBytes, (layer + 1) * layerBytes),
      { bytesPerRow: size * 4, rowsPerImage: size },
      [size, size, 1],
    );
  }
  generateTextureArrayMipChain(device, texture, format, size, layerCount);
  return { texture, bytes: Math.round(size * size * 4 * layerCount * (levels > 1 ? 4 / 3 : 1)) };
}

/** Packs the uniform buffer matching SplatUniforms (88 floats = 352 bytes). */
export function packSplatUniformFloats(material, hasEmissiveMap = false) {
  const parameters = packSplatParameters(material);
  const floats = new Float32Array(SPLAT_UNIFORM_FLOATS);
  floats.set(parameters.layer, 0);
  floats.set(parameters.tint, 16);
  floats.set(parameters.slope, 32);
  floats.set(parameters.height, 48);
  floats.set(parameters.mask, 64);
  floats.set(parameters.maskInvert, 68);
  floats.set(parameters.blend, 72);
  floats.set(parameters.options, 76);
  floats.set(parameters.maskBounds, 80);
  floats.set(parameters.variation, 84);
  floats[87] = hasEmissiveMap ? 1 : 0;
  return floats;
}

/** Uploads the 3 splat texture arrays, optional mask/emissive maps and uniform buffer, returning a cached Group 2 bind group. */
export function createWebGpuSplatBinding(renderer, material, uploadMap, extra = null) {
  const device = renderer.device;
  const layout = extra
    ? (renderer.layouts.splatIrradianceBindGroupLayout ??= createSplatBindGroupLayout(device, extra.layoutEntries))
    : (renderer.layouts.splatMaterialBindGroupLayout ??= createSplatBindGroupLayout(device));
  const cache = renderer.splatBindingCache ??= new Map();
  const maxTextureSize = device.limits?.maxTextureDimension2D ?? 8192;
  const size = resolveSplatSize(material, maxTextureSize);
  const layerCount = material.layers.length;

  let arrayResources = cache.get(material.layers);
  if (!arrayResources) {
    const pixels = buildSplatPixels(material.layers, size);
    const color = createTextureArray(device, 'rgba8unorm-srgb', size, layerCount, pixels.color, 'glaze-webgpu-splat-color');
    const normal = createTextureArray(device, 'rgba8unorm', size, layerCount, pixels.normal, 'glaze-webgpu-splat-normal');
    const packed = createTextureArray(device, 'rgba8unorm', size, layerCount, pixels.packed, 'glaze-webgpu-splat-packed');
    const sampler = device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: renderer.maxAnisotropy ?? 16,
    });
    renderer.gpuTextures.push(color.texture, normal.texture, packed.texture);
    arrayResources = {
      colorView: color.texture.createView({ dimension: '2d-array', arrayLayerCount: layerCount }),
      normalView: normal.texture.createView({ dimension: '2d-array', arrayLayerCount: layerCount }),
      packedView: packed.texture.createView({ dimension: '2d-array', arrayLayerCount: layerCount }),
      sampler,
      bytes: color.bytes + normal.bytes + packed.bytes,
    };
    cache.set(material.layers, arrayResources);
  }

  const maskUpload = material.splat?.maskMap ? uploadMap(material.splat.maskMap, false) : null;
  const emissiveUpload = material.emissiveMap ? uploadMap(material.emissiveMap, false) : null;
  const uniformFloats = packSplatUniformFloats(material, Boolean(emissiveUpload));
  const uniformBuffer = createBufferWithData(device, uniformFloats, gpuBufferUsageFlags().UNIFORM, 'glaze-webgpu-splat-uniforms');
  renderer.gpuBuffers.push(uniformBuffer);

  const bindGroup = device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: arrayResources.colorView },
      { binding: 1, resource: arrayResources.normalView },
      { binding: 2, resource: arrayResources.packedView },
      { binding: 3, resource: arrayResources.sampler },
      { binding: 4, resource: (maskUpload?.texture ?? renderer.whiteTexture).createView() },
      { binding: 5, resource: maskUpload?.sampler ?? renderer.postSampler },
      { binding: 6, resource: { buffer: uniformBuffer } },
      { binding: 7, resource: (emissiveUpload?.texture ?? renderer.whiteTexture).createView() },
      { binding: 8, resource: emissiveUpload?.sampler ?? renderer.baseSampler },
      ...(extra ? extra.bindEntries : []),
    ],
  });
  return { bindGroup, layout, bytes: arrayResources.bytes, hasEmissiveMap: Boolean(emissiveUpload) };
}
