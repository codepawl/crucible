// Material layers and layer textures on WebGPU (#4363): anisotropy, iridescence, emissionFresnel, emissionMask, softEdge,
// normalMap.uvTransform, and material.layerMaps (clearcoatTexture, clearcoatRoughnessTexture, clearcoatNormalTexture,
// sheenColorTexture, sheenRoughnessTexture, anisotropyTexture). Mirrors src/material-layer-shaders.js and src/material-layers.js.
import { isWebGpuGlass } from './glaze-webgpu-glass.js';
import { materialMapRefusal } from './glaze-webgpu-material-maps.js';
import { gpuShaderStageFlags } from './glaze-webgpu-resources.js';
import { EMISSION_FRESNEL_IOR_RANGE, validateMaterialLayers } from './material-layers.js';
import { surfaceCoverBlock } from './glaze-webgpu-surface-cover.js';
import { materialSnippetExtraFloatCount } from './glaze-webgpu-snippet-support.js';
import { wearBlock } from './glaze-webgpu-wear.js';

export const LAYER_MAP_NAMES = Object.freeze([
  'clearcoatTexture',
  'clearcoatRoughnessTexture',
  'clearcoatNormalTexture',
  'sheenColorTexture',
  'sheenRoughnessTexture',
  'anisotropyTexture',
]);

export const MAX_LAYER_TEXTURES = 3;
export const LAYER_MAP_FIRST_BINDING = 17;

/** Sorted [name, descriptor] entries of a material's layerMaps object. */
export function layerMapEntries(material) {
  const maps = material?.layerMaps;
  if (!maps || typeof maps !== 'object' || Array.isArray(maps)) return [];
  return Object.entries(maps)
    .filter(([, descriptor]) => descriptor !== undefined && descriptor !== null)
    .sort(([left], [right]) => left.localeCompare(right));
}

/** Sorted layer texture names active on a material. */
export function layerMapNamesOf(material) {
  return layerMapEntries(material).map(([name]) => name);
}

/** True when a material binds one or more layerMaps textures. */
export function hasLayerMaps(material) {
  return layerMapEntries(material).length > 0;
}

/** Per-batch boolean flags describing which optional layer shaders are needed. */
export function layerFeatureFlags(material) {
  const names = layerMapNamesOf(material);
  const hasAnisoTex = names.includes('anisotropyTexture');
  const anisotropy = Boolean((material?.anisotropy ?? 0) > 0 || hasAnisoTex);
  const iridescence = Boolean((material?.iridescence ?? 0) > 0);
  const emissionFresnel = Boolean((material?.emissionFresnel ?? 0) > 0);
  const emissionMask = Boolean(material?.emissionMask && 'xyz'.includes(material.emissionMask.axis));
  const softEdge = Boolean((material?.softEdge ?? 0) > 0);
  const normalMapTransform = Boolean(material?.normalMap?.uvTransform);
  return {
    anisotropy,
    iridescence,
    emissionFresnel,
    emissionMask,
    softEdge,
    normalMapTransform,
    layerMapNames: names,
    any: anisotropy || iridescence || emissionFresnel || emissionMask || softEdge || normalMapTransform || names.length > 0,
  };
}

/** Key identifying the compiled shader features for layers and layerMaps. */
export function layerPipelineKey(flags) {
  if (!flags?.any) return '';
  const bits = [
    flags.anisotropy ? 'an' : '',
    flags.iridescence ? 'ir' : '',
    flags.emissionFresnel ? 'ef' : '',
    flags.emissionMask ? 'em' : '',
    flags.softEdge ? 'se' : '',
    flags.normalMapTransform ? 'nt' : '',
    flags.layerMapNames.length ? `lm(${flags.layerMapNames.join(',')})` : '',
  ].filter(Boolean);
  return bits.length ? `:lay[${bits.join('+')}]` : '';
}

function isValidEmissionMask(mask) {
  if (mask === undefined || mask === null) return true;
  return typeof mask === 'object'
    && !Array.isArray(mask)
    && 'xyz'.includes(mask.axis)
    && Number.isFinite(mask.from ?? 0)
    && Number.isFinite(mask.to ?? 1)
    && (mask.to ?? 1) !== (mask.from ?? 0);
}

function isValidNormalMapTransform(transform) {
  if (transform === undefined || transform === null) return true;
  return Array.isArray(transform) && transform.length === 4 && transform.every(Number.isFinite);
}

/** Refusal reason for layer fields or layerMaps on WebGPU, or null when WebGPU draws them. */
export function layersRefusal(part, maxAnisotropy, secondUv, deviceFeatures) {
  const material = part?.material;
  if (!material || typeof material !== 'object') return null;
  if (material.layerMaps !== undefined && material.layerMaps !== null) {
    if (typeof material.layerMaps !== 'object' || Array.isArray(material.layerMaps)) {
      return 'layerMaps must be an object of named layer texture descriptors';
    }
    const entries = layerMapEntries(material);
    if (entries.length > MAX_LAYER_TEXTURES) {
      return `more than ${MAX_LAYER_TEXTURES} layerMaps textures exceed the layer texture slot limit`;
    }
    if (entries.length > 0 && isWebGpuGlass(material)) {
      return 'layerMaps need a material without transmission';
    }
    if (entries.length > 0 && (material.layers || material.splat)) {
      return 'layerMaps cannot combine with splat layers';
    }
    for (const [name, descriptor] of entries) {
      if (!LAYER_MAP_NAMES.includes(name)) {
        return `unknown layerMaps texture "${name}"`;
      }
      const mapReason = materialMapRefusal(descriptor, maxAnisotropy, secondUv, deviceFeatures);
      if (mapReason) return mapReason;
    }
    const extraTextures = Number(Boolean(material.heightMap && material.heightScale > 0))
      + Number(Boolean(material.detailNormalMap))
      + Number(Boolean(material.lightMap))
      + entries.length;
    if (5 + extraTextures > 10) {
      return 'combining 3 layerMaps with height, detail and light maps exceeds texture slots';
    }
  }
  const hasScalarLayer = material.anisotropy !== undefined
    || material.anisotropyRotation !== undefined
    || material.iridescence !== undefined
    || material.iridescenceIor !== undefined
    || material.iridescenceThickness !== undefined
    || material.softEdge !== undefined;
  if (hasScalarLayer) {
    try {
      validateMaterialLayers(material);
    } catch {
      return 'material layer parameters must stay within valid ranges';
    }
    if (isWebGpuGlass(material) && ((material.anisotropy ?? 0) > 0 || (material.iridescence ?? 0) > 0)) {
      return 'anisotropy or iridescence needs a material without transmission';
    }
  }
  if (material.emissionFresnel !== undefined && material.emissionFresnel !== 0) {
    const [minimum, maximum] = EMISSION_FRESNEL_IOR_RANGE;
    if (typeof material.emissionFresnel !== 'number' || !Number.isFinite(material.emissionFresnel) || material.emissionFresnel < minimum || material.emissionFresnel > maximum) {
      return 'emissionFresnel must stay within its valid IOR range';
    }
  }
  if (!isValidEmissionMask(material.emissionMask)) {
    return 'emissionMask needs axis x, y or z and distinct finite bounds';
  }
  if (!isValidNormalMapTransform(material.normalMap?.uvTransform)) {
    return 'normalMap.uvTransform needs four finite numbers';
  }
  return null;
}

/** Batch key covering layer scalars and layerMaps so distinct settings never share a uniform block. */
export function layerBatchKey(material, idFor) {
  const flags = layerFeatureFlags(material);
  if (!flags.any) return '';
  const maps = layerMapEntries(material).map(([name, descriptor]) => `${name}=${idFor(descriptor)}`).join(',');
  const mask = material.emissionMask ? `${material.emissionMask.axis}:${material.emissionMask.from ?? 0}:${material.emissionMask.to ?? 1}` : '';
  const normalUv = material.normalMap?.uvTransform ? material.normalMap.uvTransform.join(',') : '';
  return [
    material.anisotropy ?? 0,
    material.anisotropyRotation ?? 0,
    material.iridescence ?? 0,
    material.iridescenceIor ?? 1.3,
    material.iridescenceThickness ?? 400,
    material.emissionFresnel ?? 0,
    material.softEdge ?? 0,
    mask,
    normalUv,
    maps,
  ].join('|');
}

function layerMapFlag(material, name) {
  const descriptor = material?.layerMaps?.[name];
  return descriptor ? 1 + (descriptor.uvChannel ?? 0) : 0;
}

/** Twenty-four floats (6 vec4s) for the batch uniform block when any layer feature is active, or null. */
export function layerUniformBlock(material) {
  const flags = layerFeatureFlags(material);
  if (!flags.any) return null;
  const normalUv = material.normalMap?.uvTransform ?? [1, 1, 0, 0];
  const mask = material.emissionMask;
  const maskAxis = mask ? 'xyz'.indexOf(mask.axis) : -1;
  return [
    material.anisotropy ?? 0, material.anisotropyRotation ?? 0, layerMapFlag(material, 'anisotropyTexture'), 0,
    material.iridescence ?? 0, material.iridescenceIor ?? 1.3, material.iridescenceThickness ?? 400, 0,
    material.emissionFresnel ?? 0, material.softEdge ?? 0, maskAxis, mask?.from ?? 0,
    mask?.to ?? 1, layerMapFlag(material, 'clearcoatTexture'), layerMapFlag(material, 'clearcoatRoughnessTexture'), layerMapFlag(material, 'clearcoatNormalTexture'),
    layerMapFlag(material, 'sheenColorTexture'), layerMapFlag(material, 'sheenRoughnessTexture'), 0, 0,
    normalUv[0], normalUv[1], normalUv[2], normalUv[3],
  ];
}

/** Number of extra floats preceding a material snippet's uniform slots in group 1 binding 2. */
export function batchSnippetOffsetFloats(material) {
  return (wearBlock(material?.wear ?? null)?.length ?? 0)
    + (surfaceCoverBlock(material?.surfaceCover ?? null)?.length ?? 0)
    + (layerUniformBlock(material)?.length ?? 0);
}

/** Combines wear, surfaceCover, layer and snippet uniform blocks appended after ClipBlock in group 1 binding 2. */
export function batchExtraUniforms(material) {
  const wear = wearBlock(material?.wear ?? null);
  const cover = surfaceCoverBlock(material?.surfaceCover ?? null);
  const layers = layerUniformBlock(material);
  const snippetFloats = materialSnippetExtraFloatCount(material);
  if (!wear && !cover && !layers && !snippetFloats) return null;
  return [...(wear ?? []), ...(cover ?? []), ...(layers ?? []), ...(snippetFloats ? new Array(snippetFloats).fill(0) : [])];
}

/** Struct fields appended to ClipBlock when layer features are active on the batch. */
export const LAYER_FIELDS_WGSL = `
  layerAniso: vec4<f32>,
  layerIrid: vec4<f32>,
  layerEmission: vec4<f32>,
  layerMaskAndCoat: vec4<f32>,
  layerSheen: vec4<f32>,
  layerNormalUv: vec4<f32>,`;

/** Creates a Group 2 bind group layout for a material that binds 1..3 layerMaps textures (keeping total textures <= 16). */
export function getOrCreateLayerMaterialLayout(renderer, { hasHeight, hasDetail, hasLightMap, layerCount }) {
  const cache = renderer.layouts.layerMaterialLayouts ??= new Map();
  const key = `${hasHeight ? 1 : 0}:${hasDetail ? 1 : 0}:${hasLightMap ? 1 : 0}:${layerCount}`;
  if (cache.has(key)) return cache.get(key);
  const stage = gpuShaderStageFlags();
  const entries = [];
  for (let slot = 0; slot < 5; slot++) {
    entries.push(
      { binding: slot * 2, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: slot * 2 + 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    );
  }
  entries.push({ binding: 10, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } });
  if (hasHeight) {
    entries.push(
      { binding: 11, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 12, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    );
  }
  if (hasDetail) {
    entries.push(
      { binding: 13, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 14, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    );
  }
  if (hasLightMap) {
    entries.push(
      { binding: 15, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 16, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    );
  }
  for (let slot = 0; slot < layerCount; slot++) {
    entries.push(
      { binding: LAYER_MAP_FIRST_BINDING + slot * 2, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: LAYER_MAP_FIRST_BINDING + slot * 2 + 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    );
  }
  const layout = renderer.device.createBindGroupLayout({ label: `glaze-webgpu-layer-material-${key}`, entries });
  cache.set(key, layout);
  return layout;
}

/** WGSL texture/sampler declarations for active layerMaps textures in Group 2. */
export function layerMapBindingsWgsl(layerMapNames) {
  if (!layerMapNames?.length) return '';
  return layerMapNames.map((name, slot) => {
    const textureBinding = LAYER_MAP_FIRST_BINDING + slot * 2;
    const samplerBinding = textureBinding + 1;
    return `@group(2) @binding(${textureBinding}) var ${name}: texture_2d<f32>;\n@group(2) @binding(${samplerBinding}) var ${name}Sampler: sampler;\n`;
  }).join('');
}

function layerMapUvExpr(flagField, hasLightMap) {
  return hasLightMap ? `select(input.textureUv, input.lightUv, ${flagField} > 1.5)` : 'input.textureUv';
}

/** Uniform-control-flow texture samples for active layerMaps, placed at top of fragmentMain after base maps. */
export function layerMapSamplesWgsl(layerMapNames, hasLightMap) {
  if (!layerMapNames?.length) return '';
  const lines = [];
  for (const name of layerMapNames) {
    if (name === 'clearcoatTexture') {
      const uv = layerMapUvExpr('clip.layerMaskAndCoat.y', hasLightMap);
      lines.push(`  let clearcoatTexSample = select(textureSample(clearcoatTexture, clearcoatTextureSampler, ${uv}), sampleBox(clearcoatTexture, clearcoatTextureSampler, boxCoordinates, boxWeight), boxScale > 0.0);`);
    } else if (name === 'clearcoatRoughnessTexture') {
      const uv = layerMapUvExpr('clip.layerMaskAndCoat.z', hasLightMap);
      lines.push(`  let clearcoatRoughnessTexSample = textureSample(clearcoatRoughnessTexture, clearcoatRoughnessTextureSampler, ${uv});`);
    } else if (name === 'clearcoatNormalTexture') {
      const uv = layerMapUvExpr('clip.layerMaskAndCoat.w', hasLightMap);
      lines.push(`  let clearcoatNormalUv = ${uv};`);
      lines.push(`  let clearcoatNormalTexSample = textureSample(clearcoatNormalTexture, clearcoatNormalTextureSampler, clearcoatNormalUv);`);
      lines.push(`  let clearcoatNormalUvDx = dpdx(clearcoatNormalUv);`);
      lines.push(`  let clearcoatNormalUvDy = dpdy(clearcoatNormalUv);`);
    } else if (name === 'sheenColorTexture') {
      const uv = layerMapUvExpr('clip.layerSheen.x', hasLightMap);
      lines.push(`  let sheenColorTexSample = textureSample(sheenColorTexture, sheenColorTextureSampler, ${uv});`);
    } else if (name === 'sheenRoughnessTexture') {
      const uv = layerMapUvExpr('clip.layerSheen.y', hasLightMap);
      lines.push(`  let sheenRoughnessTexSample = textureSample(sheenRoughnessTexture, sheenRoughnessTextureSampler, ${uv});`);
    } else if (name === 'anisotropyTexture') {
      const uv = layerMapUvExpr('clip.layerAniso.z', hasLightMap);
      lines.push(`  let anisotropyTexSample = textureSample(anisotropyTexture, anisotropyTextureSampler, ${uv});`);
    }
  }
  return lines.join('\n') + '\n';
}

const ANISOTROPY_FUNCTIONS_WGSL = `
var<private> anisotropyStrength: f32 = 0.0;
var<private> anisotropyTangent: vec3<f32> = vec3<f32>(1.0, 0.0, 0.0);
var<private> anisotropyBitangent: vec3<f32> = vec3<f32>(0.0, 0.0, 1.0);
var<private> anisotropyFrameTangent: vec3<f32> = vec3<f32>(1.0, 0.0, 0.0);
var<private> anisotropyFrameBitangent: vec3<f32> = vec3<f32>(0.0, 0.0, 1.0);

fn anisotropicSpecular(normal: vec3<f32>, viewDirection: vec3<f32>, lightDirection: vec3<f32>, halfway: vec3<f32>, alpha: f32) -> f32 {
  let alphaTangent = mix(alpha, 1.0, anisotropyStrength * anisotropyStrength);
  let alphaBitangent = alpha;
  let normalLight = max(dot(normal, lightDirection), 0.0001);
  let normalView = max(dot(normal, viewDirection), 0.001);
  let normalHalf = max(dot(normal, halfway), 0.0);
  let tangentHalf = dot(anisotropyTangent, halfway) / alphaTangent;
  let bitangentHalf = dot(anisotropyBitangent, halfway) / alphaBitangent;
  let shape = tangentHalf * tangentHalf + bitangentHalf * bitangentHalf + normalHalf * normalHalf;
  let distribution = 1.0 / (PI * alphaTangent * alphaBitangent * shape * shape);
  let viewScaled = vec3<f32>(alphaTangent * dot(anisotropyTangent, viewDirection), alphaBitangent * dot(anisotropyBitangent, viewDirection), normalView);
  let lightScaled = vec3<f32>(alphaTangent * dot(anisotropyTangent, lightDirection), alphaBitangent * dot(anisotropyBitangent, lightDirection), normalLight);
  let visibility = 0.5 / max(normalLight * length(viewScaled) + normalView * length(lightScaled), 0.00001);
  return distribution * visibility;
}

fn setAnisotropyFrame(normal: vec3<f32>, posDx: vec3<f32>, posDy: vec3<f32>, uvDxIn: vec2<f32>, uvDyIn: vec2<f32>, rotation: f32) {
  var tangent = vec3<f32>(0.0);
  let uvScale = max(max(abs(uvDxIn.x), abs(uvDxIn.y)), max(abs(uvDyIn.x), abs(uvDyIn.y)));
  if (uvScale > 0.0) {
    let uvX = uvDxIn / uvScale;
    let uvY = uvDyIn / uvScale;
    let determinant = uvX.x * uvY.y - uvX.y * uvY.x;
    if (abs(determinant) > 1e-4 * length(uvX) * length(uvY)) {
      tangent = (posDx * uvY.y - posDy * uvX.y) / determinant;
    }
  }
  tangent -= normal * dot(normal, tangent);
  var tangentScale = max(max(abs(tangent.x), abs(tangent.y)), abs(tangent.z));
  if (tangentScale == 0.0) {
    let ringAxis = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(normal.y) > 0.99);
    tangent = cross(ringAxis, normal);
    tangentScale = 1.0;
  }
  tangent = normalize(tangent / tangentScale);
  let bitangent = cross(normal, tangent);
  anisotropyFrameTangent = tangent;
  anisotropyFrameBitangent = bitangent;
  anisotropyTangent = tangent * cos(rotation) + bitangent * sin(rotation);
  anisotropyBitangent = cross(normal, anisotropyTangent);
}
`;

const IRIDESCENCE_FUNCTIONS_WGSL = `
fn filmSensitivity(pathDifference: f32, phaseShift: vec3<f32>) -> vec3<f32> {
  let phase = 2.0 * PI * pathDifference * 1.0e-9;
  let amplitude = vec3<f32>(5.4856e-13, 4.4201e-13, 5.2481e-13);
  let position = vec3<f32>(1.6810e+06, 1.7953e+06, 2.2084e+06);
  let variance = vec3<f32>(4.3278e+09, 9.3046e+09, 6.6121e+09);
  var xyz = amplitude * sqrt(2.0 * PI * variance) * cos(position * phase + phaseShift) * exp(-phase * phase * variance);
  xyz.x += 9.7470e-14 * sqrt(2.0 * PI * 4.5282e+09) * cos(2.2399e+06 * phase + phaseShift.x) * exp(-4.5282e+09 * phase * phase);
  xyz /= 1.0685e-7;
  let xyzToLinearRgb = mat3x3<f32>(
    vec3<f32>(3.2404542, -0.9692660, 0.0556434),
    vec3<f32>(-1.5371385, 1.8760108, -0.2040259),
    vec3<f32>(-0.4985314, 0.0415560, 1.0572252),
  );
  return xyzToLinearRgb * xyz;
}

fn filmReflectance(filmIor: f32, cosineView: f32, thickness: f32, baseReflectance: vec3<f32>) -> vec3<f32> {
  let outsideIor = 1.0;
  let filmIndex = mix(outsideIor, filmIor, smoothstep(0.0, 0.03, thickness));
  let sineFilmSquared = pow(outsideIor / filmIndex, 2.0) * (1.0 - cosineView * cosineView);
  if (sineFilmSquared > 1.0) {
    return vec3<f32>(1.0);
  }
  let cosineFilm = sqrt(1.0 - sineFilmSquared);
  let topNormal = pow((filmIndex - outsideIor) / (filmIndex + outsideIor), 2.0);
  let topFresnel = topNormal + (1.0 - topNormal) * pow(1.0 - cosineView, 5.0);
  let topTransmission = 1.0 - topFresnel;
  let topPhase = select(0.0, PI, filmIndex < outsideIor);
  let clampedBase = clamp(baseReflectance, vec3<f32>(0.0), vec3<f32>(0.9999));
  let baseIor = (vec3<f32>(1.0) + sqrt(clampedBase)) / (vec3<f32>(1.0) - sqrt(clampedBase));
  let bottomNormal = pow((baseIor - vec3<f32>(filmIndex)) / (baseIor + vec3<f32>(filmIndex)), vec3<f32>(2.0));
  let bottomFresnel = bottomNormal + (vec3<f32>(1.0) - bottomNormal) * pow(1.0 - cosineFilm, 5.0);
  let bottomPhase = vec3<f32>(
    select(0.0, PI, baseIor.x < filmIndex),
    select(0.0, PI, baseIor.y < filmIndex),
    select(0.0, PI, baseIor.z < filmIndex),
  );
  let pathDifference = 2.0 * filmIndex * thickness * cosineFilm;
  let phase = vec3<f32>(PI - topPhase) + bottomPhase;
  let roundTrip = clamp(vec3<f32>(topFresnel) * bottomFresnel, vec3<f32>(1e-5), vec3<f32>(0.9999));
  let roundTripRoot = sqrt(roundTrip);
  let multiple = vec3<f32>(topTransmission * topTransmission) * bottomFresnel / (vec3<f32>(1.0) - roundTrip);
  var total = vec3<f32>(topFresnel) + multiple;
  var term = multiple - vec3<f32>(topTransmission);
  for (var order = 1; order <= 2; order += 1) {
    term *= roundTripRoot;
    total += term * 2.0 * filmSensitivity(f32(order) * pathDifference, f32(order) * phase);
  }
  return max(total, vec3<f32>(0.0));
}

fn filmReflectanceAtNormal(filmFresnel: vec3<f32>, cosineView: f32) -> vec3<f32> {
  let power = clamp(pow(1.0 - cosineView, 5.0), 0.0, 0.9999);
  return clamp((filmFresnel - vec3<f32>(power)) / (1.0 - power), vec3<f32>(0.0), vec3<f32>(1.0));
}
`;

const COAT_NORMAL_FUNCTION_WGSL = `
fn coatMappedNormal(worldNormal: vec3<f32>, frontFacing: bool, doubleSided: f32, texel: vec4<f32>, posDx: vec3<f32>, posDy: vec3<f32>, uvDx: vec2<f32>, uvDy: vec2<f32>) -> vec3<f32> {
  var normal = normalize(worldNormal);
  if (doubleSided > 0.5 && !frontFacing) {
    normal = -normal;
  }
  let frame = tangentFrame(normal, posDx, posDy, uvDx, uvDy);
  if (!frame.valid) {
    return normal;
  }
  let sampled = texel.xyz * 2.0 - 1.0;
  let mapped = frame.tangent * sampled.x + frame.bitangent * sampled.y + normal * sampled.z;
  return select(normal, normalize(mapped), dot(mapped, mapped) > 1e-12);
}
`;

/** WGSL helper functions for anisotropy, iridescence and clearcoat normal mapping. */
export function layerFunctionsWgsl(flags) {
  if (!flags?.any) return '';
  return (flags.anisotropy ? ANISOTROPY_FUNCTIONS_WGSL : '')
    + (flags.iridescence ? IRIDESCENCE_FUNCTIONS_WGSL : '')
    + (flags.layerMapNames.includes('clearcoatNormalTexture') ? COAT_NORMAL_FUNCTION_WGSL : '');
}

/** Emission and soft-edge hooks matching emissionFresnel, emissionMask and softEdge in src/material-layer-shaders.js. */
export function layerEmissionHookWgsl(flags) {
  if (!flags?.any) return '';
  let code = '';
  if (flags.emissionFresnel) {
    code += `  if (clip.layerEmission.x > 0.0) {
    var emissionNormalIncidence = (clip.layerEmission.x - 1.0) / (clip.layerEmission.x + 1.0);
    emissionNormalIncidence *= emissionNormalIncidence;
    emission *= emissionNormalIncidence + (1.0 - emissionNormalIncidence) * pow(1.0 - clamp(dot(normal, viewDirection), 0.0, 1.0), 5.0);
  }
`;
  }
  if (flags.softEdge) {
    code += `  if (clip.layerEmission.y > 0.0) {
    alpha *= pow(clamp(abs(dot(normal, viewDirection)), 0.0, 1.0), clip.layerEmission.y);
  }
`;
  }
  if (flags.emissionMask) {
    code += `  if (clip.layerEmission.z > -0.5) {
    let maskCoordinate = select(select(input.boxPosition.z, input.boxPosition.y, clip.layerEmission.z < 1.5), input.boxPosition.x, clip.layerEmission.z < 0.5);
    let maskRamp = clamp((maskCoordinate - clip.layerEmission.w) / (clip.layerMaskAndCoat.x - clip.layerEmission.w), 0.0, 1.0);
    emission *= maskRamp * maskRamp * (3.0 - 2.0 * maskRamp);
  }
`;
  }
  return code;
}

/** Main setup for anisotropy (bent specularNormal + optional anisotropyTexture) and iridescence (baseReflectance mix). */
export function layerMainSetupWgsl(flags) {
  if (!flags?.any) return '';
  let code = '';
  if (flags.anisotropy) {
    const texApply = flags.layerMapNames.includes('anisotropyTexture')
      ? `    if (clip.layerAniso.z > 0.5) {
      let direction = anisotropyTexSample.rg * 2.0 - 1.0;
      let cosine = cos(clip.layerAniso.y);
      let sine = sin(clip.layerAniso.y);
      let rotated = vec2<f32>(cosine * direction.x - sine * direction.y, sine * direction.x + cosine * direction.y);
      anisotropyStrength = clip.layerAniso.x * anisotropyTexSample.b;
      if (dot(rotated, rotated) > 1e-8) {
        anisotropyTangent = normalize(anisotropyFrameTangent * rotated.x + anisotropyFrameBitangent * rotated.y);
        anisotropyBitangent = cross(normal, anisotropyTangent);
      }
    }
`
      : '';
    code += `  anisotropyStrength = 0.0;
  if (clip.layerAniso.x > 0.0) {
    anisotropyStrength = clip.layerAniso.x;
    setAnisotropyFrame(normal, positionDeltaX, positionDeltaY, uvDeltaX, uvDeltaY, clip.layerAniso.y);
${texApply}    let grainSide = cross(anisotropyBitangent, viewDirection);
    let grainNormal = cross(grainSide, anisotropyBitangent);
    let bentNormal = mix(normal, grainNormal, anisotropyStrength * clamp(5.0 * roughness, 0.0, 1.0));
    if (dot(bentNormal, bentNormal) > 1e-12) {
      specularNormal = normalize(bentNormal);
    }
  }
`;
  }
  if (flags.iridescence) {
    code += `  if (clip.layerIrid.x > 0.0) {
    let cosineView = clamp(dot(normal, viewDirection), 0.001, 1.0);
    let filmFresnel = filmReflectance(clip.layerIrid.y, cosineView, clip.layerIrid.z, baseReflectance);
    let iridescentReflectance = filmReflectanceAtNormal(filmFresnel, cosineView);
    baseReflectance = mix(baseReflectance, iridescentReflectance, clip.layerIrid.x);
  }
`;
  }
  return code;
}

/** Sheen lobe call applying sheenColorTexture and sheenRoughnessTexture when bound. */
export function layerSheenCallWgsl(flags) {
  const hasColor = flags?.layerMapNames?.includes('sheenColorTexture');
  const hasRough = flags?.layerMapNames?.includes('sheenRoughnessTexture');
  if (!hasColor && !hasRough) return null;
  const colorExpr = hasColor ? 'instance.sheenLobe.xyz * select(vec3<f32>(1.0), sheenColorTexSample.rgb, clip.layerSheen.x > 0.5)' : 'instance.sheenLobe.xyz';
  const roughExpr = hasRough ? 'instance.sheenLobe.w * select(1.0, sheenRoughnessTexSample.a, clip.layerSheen.y > 0.5)' : 'instance.sheenLobe.w';
  return `  let effectiveSheenColor = ${colorExpr};
  if (any(effectiveSheenColor != vec3<f32>(0.0))) {
    radiance = sheenLayer(radiance, normal, viewDirection, visibility, effectiveSheenColor, ${roughExpr});
  }
`;
}

/** Clearcoat lobe call applying clearcoatTexture, clearcoatRoughnessTexture, clearcoatNormalTexture and anisotropy reset. */
export function layerClearCoatCallWgsl(flags, hasCoatKept) {
  const hasStrength = flags?.layerMapNames?.includes('clearcoatTexture');
  const hasRough = flags?.layerMapNames?.includes('clearcoatRoughnessTexture');
  const hasNormal = flags?.layerMapNames?.includes('clearcoatNormalTexture');
  const hasAniso = Boolean(flags?.anisotropy);
  if (!hasStrength && !hasRough && !hasNormal && !hasAniso) return null;
  const strengthExpr = `instance.coatLobe.x${hasCoatKept ? ' * coatKept' : ''}${hasStrength ? ' * select(1.0, clearcoatTexSample.r, clip.layerMaskAndCoat.y > 0.5)' : ''}`;
  const roughExpr = `instance.coatLobe.y${hasRough ? ' * select(1.0, clearcoatRoughnessTexSample.g, clip.layerMaskAndCoat.z > 0.5)' : ''}`;
  const normalLine = hasNormal
    ? '    let coatNormal = select(normal, coatMappedNormal(input.worldNormal, frontFacing, instance.normalColumn0.w, clearcoatNormalTexSample, positionDeltaX, positionDeltaY, clearcoatNormalUvDx, clearcoatNormalUvDy), clip.layerMaskAndCoat.w > 0.5);\n'
    : '    let coatNormal = normal;\n';
  return `  let effectiveCoatStrength = ${strengthExpr};
  if (effectiveCoatStrength > 0.0) {
${hasAniso ? '    anisotropyStrength = 0.0;\n' : ''}${normalLine}    let coatTerm = clearCoatLayer(radiance, coatNormal, viewDirection, visibility, effectiveCoatStrength, ${roughExpr}, directSpecularGain);
    radiance = coatTerm.radiance;
    blendSpecular += coatTerm.specular;
  }
`;
}
