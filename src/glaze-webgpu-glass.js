// Which transmissive parts the WebGPU renderer draws (#4363). It draws thin glass: transmission with no thickness, so the
// ray reads the opaque scene straight behind the pixel as WebGL2's liquid pass does (src/liquid-shader.js). A thick body
// needs the depth march and the back-face layers, and rough glass needs the blurred mip chain, so those stay on WebGL2.
// This module holds only the checks and the batch key: the pass itself is src/glaze-webgpu-glass-pass.js, which the
// renderer loads only for a scene with glass.

import { MINIMUM_BLUR_LEVEL, transmissionBlurLevel } from './transmission-blur.js';

/** The largest canvas side the roughness check assumes, so a check made before the canvas exists holds at any size. */
const LARGEST_CANVAS_SIDE = 8192;

const MATERIAL_MAP_FIELDS = Object.freeze(['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap']);

/** Whether a material transmits light, which sends its part through the glass pass instead of the lit pass. */
export function isWebGpuGlass(material) {
  return material?.transmission > 0;
}

/**
 * The share of the sun a glass part lets through to its shadow: the transmission times what one face passes, as WebGL2's
 * tint pass multiplies tintTransmission by glassFaceTransmittance (src/glass-shadow.js). Thin glass absorbs nothing, so the
 * face passes all but its normal-incidence reflectance. 0 for any other part, whose shadow passes no light.
 */
export function glassShadowTransmission(material) {
  if (!isWebGpuGlass(material)) return 0;
  const indexOfRefraction = material.ior ?? 1.5;
  const reflectance = ((indexOfRefraction - 1) / (indexOfRefraction + 1)) ** 2;
  return material.transmission * (1 - reflectance);
}

function roughGlass(material) {
  const roughness = material.roughness ?? 0.5;
  const indexOfRefraction = material.ior ?? 1.5;
  return transmissionBlurLevel(roughness, indexOfRefraction, LARGEST_CANVAS_SIDE, LARGEST_CANVAS_SIDE) >= MINIMUM_BLUR_LEVEL;
}

function glassMaterialRefusals(part, material) {
  const reasons = [];
  if (material.thickness > 0) reasons.push('transmission through a thick body (thickness above 0) requires WebGL2 (#4363)');
  if (roughGlass(material)) reasons.push('rough transmission (roughness above about 0.14 at ior 1.5) requires WebGL2 (#4363)');
  if ((material.alphaMode ?? 'opaque') !== 'opaque') reasons.push('transmission with alphaMode mask or blend requires WebGL2 (#4363)');
  if (MATERIAL_MAP_FIELDS.some(field => material[field])) reasons.push('transmission with texture maps requires WebGL2 (#4363)');
  if (material.environmentProbe) reasons.push('transmission with a reflection probe requires WebGL2 (#4363)');
  if (part.skin || part.morph) reasons.push('skinned or morphed transmission requires WebGL2 (#4363)');
  if (part.clipPlanes?.length > 0) reasons.push('transmission with clip planes requires WebGL2 (#4363)');
  return reasons;
}

/**
 * The reasons a part's transmission fields keep the scene on WebGL2, or an empty list. `ior` sets the reflectance of a
 * material without transmission too, which the WebGPU lit pass does not read, so there it is refused unless it is 1.5.
 */
export function webGpuGlassRefusals(part) {
  const material = part?.material;
  if (!material || typeof material !== 'object') return [];
  if (isWebGpuGlass(material)) return glassMaterialRefusals(part, material);
  if (material.ior !== undefined && material.ior !== 1.5) return ['ior other than 1.5 without transmission requires WebGL2 (#4363)'];
  if (material.thickness > 0) return ['thickness without transmission requires WebGL2 (#4363)'];
  return [];
}

/** Glass is drawn from the resolved HDR scene of a multisampled pass, so it needs hdr: true and the default 4 samples. */
export function webGpuGlassOptionRefusals(parts, options = {}) {
  if (!parts.some(part => isWebGpuGlass(part?.material))) return [];
  const reasons = [];
  if (!options.hdr) reasons.push('transmission needs hdr: true on WebGPU, so this scene uses WebGL2 (#4363)');
  if (options.samples === 1 || options.denseSamples === 1) reasons.push('transmission with samples: 1 or denseSamples: 1 requires WebGL2 (#4363)');
  if (options.clipPlanes?.length > 0) reasons.push('transmission with clip planes requires WebGL2 (#4363)');
  return reasons;
}

/** The glass pass module for a scene with glass, or null, so a scene without glass never downloads it. */
export function loadWebGpuGlassModule(parts) {
  return parts.some(part => isWebGpuGlass(part?.material)) ? import('./glaze-webgpu-glass-pass.js') : null;
}

/** The glass pass module the renderer was given, checked against its parts: null for a scene without glass. */
export function requireWebGpuGlassModule(parts, glassModule) {
  const hasGlass = parts.some(part => isWebGpuGlass(part?.material));
  if (hasGlass && !glassModule) {
    throw new TypeError('WebGPUGlazeRenderer: parts with transmission need the glass module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
  }
  return hasGlass ? glassModule : null;
}

/** How a batch casts its shadow and which pass draws it: glass and blend parts cast a tinted shadow, the rest a depth shadow. */
export function webGpuBatchShadowFlags({ castShadow, alphaMode, parts }) {
  const glass = isWebGpuGlass(parts[0].material);
  const tinted = alphaMode === 'blend' || glass;
  return { castShadow: castShadow && !tinted, castsTintedShadow: castShadow && tinted, glass };
}

/** The per-batch glass values, which parts may share only when they agree, as WebGL2 batches its layer state. */
export function webGpuGlassBatchKey(material) {
  if (!isWebGpuGlass(material)) return '';
  const attenuationColor = material.attenuationColor ?? [1, 1, 1];
  return `glass:${material.transmission}:${material.ior ?? 1.5}:${material.thickness ?? 0}:${material.attenuationDistance ?? Infinity}:${attenuationColor.join(',')}`;
}
