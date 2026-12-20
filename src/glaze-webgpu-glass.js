// Glass, liquid and foam checks and batch keys for WebGPU (#4363). The pass itself is src/glaze-webgpu-glass-pass.js,
// which the renderer loads only for a scene with transmissive, liquid or foam parts.

/** Whether a material transmits light, which sends its part through the glass/liquid pass instead of the lit pass. */
export function isWebGpuGlass(material) {
  return material?.transmission > 0;
}

/** Whether a material is tagged as a liquid body drawn by the glass/liquid pass. */
export function isWebGpuLiquid(material) {
  return material?.tag === 'liquid';
}

/** Whether a material is tagged as liquid foam drawn at the end of the glass/liquid pass. */
export function isWebGpuFoam(material) {
  return material?.tag === 'foam';
}

/** Whether a part is routed to WebGPU's glass/liquid/foam pass (matching WebGL2's renderPass === 'liquid'). */
export function isWebGpuLiquidPass(material) {
  return isWebGpuGlass(material) || isWebGpuLiquid(material) || isWebGpuFoam(material);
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

/**
 * The reasons a part's transmission fields keep the scene on WebGL2, or an empty list.
 * Standard WebGPU now draws full glass, liquid and foam parity; layered depth modes still stay on WebGL2 for height/detail
 * maps or blended glass coverage.
 */
export function webGpuGlassRefusals(part, layered = false) {
  const material = part?.material;
  if (!material || typeof material !== 'object') return [];
  if (!layered || !isWebGpuGlass(material)) return [];
  const reasons = [];
  if ((material.alphaMode ?? 'opaque') !== 'opaque') reasons.push('transmission with alphaMode mask or blend in depth modes requires WebGL2 (#4363)');
  if (material.heightMap || material.detailNormalMap) reasons.push('transmission with texture maps requires WebGL2 (#4363)');
  return reasons;
}

/** Standard glass, liquid and foam draw across hdr/non-hdr, samples 1/4, shading full/light and clipPlanes. */
export function webGpuGlassOptionRefusals() {
  return [];
}

/** The glass/liquid pass module for a scene with glass, liquid or foam, or null so other scenes never download it. */
export function loadWebGpuGlassModule(parts) {
  return parts.some(part => isWebGpuLiquidPass(part?.material)) ? import('./glaze-webgpu-glass-pass.js') : null;
}

/** The glass/liquid pass module the renderer was given, checked against its parts: null for scenes without them. */
export function requireWebGpuGlassModule(parts, glassModule) {
  const hasLiquidPass = parts.some(part => isWebGpuLiquidPass(part?.material));
  if (hasLiquidPass && !glassModule) {
    throw new TypeError('WebGPUGlazeRenderer: parts with transmission, liquid or foam need the glass module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
  }
  return hasLiquidPass ? glassModule : null;
}

/** How a batch casts its shadow and which pass draws it: glass and blend parts cast a tinted shadow, the rest a depth shadow. */
export function webGpuBatchShadowFlags({ castShadow, alphaMode, parts }) {
  const material = parts[0].material;
  const glass = isWebGpuGlass(material);
  const liquid = isWebGpuLiquid(material);
  const foam = isWebGpuFoam(material);
  const inLiquidPass = glass || liquid || foam;
  const tinted = alphaMode === 'blend' || glass;
  return { castShadow: castShadow && !tinted, castsTintedShadow: castShadow && tinted, glass, liquid, foam, inLiquidPass };
}

/** The per-batch glass/liquid/foam values, which parts may share only when they agree, as WebGL2 batches its liquid pass. */
export function webGpuGlassBatchKey(material) {
  if (!isWebGpuLiquidPass(material)) return '';
  if (isWebGpuLiquid(material)) return 'liquid';
  if (isWebGpuFoam(material)) return 'foam';
  const attenuationColor = material.attenuationColor ?? [1, 1, 1];
  const alphaMode = material.alphaMode ?? 'opaque';
  const opacity = alphaMode === 'mask' || alphaMode === 'blend' ? (material.opacity ?? 1) + (material.opacityBias ?? 0) : 1;
  return `glass:${material.transmission}:${material.ior ?? 1.5}:${material.thickness ?? 0}:${material.attenuationDistance ?? Infinity}:${attenuationColor.join(',')}:${material.mediumContinues === true ? 1 : 0}:${opacity}`;
}
