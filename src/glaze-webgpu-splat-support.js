// Lightweight WebGPU support check for splat terrain materials (src/splat.js, #4363).
// Kept apart from src/glaze-webgpu-splat.js so scenes without splat materials never load the WGSL shader.
import { isWebGpuGlass } from './glaze-webgpu-glass.js';
import { materialMapRefusal } from './glaze-webgpu-material-maps.js';
import { validateSplatMaterial } from './splat.js';

/** True when a material carries splat terrain layers. */
export function hasSplatLayers(material) {
  return Boolean(material?.layers);
}

/** Why a part's splat terrain settings stay on WebGL2, or null when WebGPU draws them. */
export function splatRefusal(part, maxAnisotropy, deviceFeatures) {
  const material = part?.material;
  if (!material?.layers && !material?.splat) return null;
  if (isWebGpuGlass(material)) return 'splat materials need a material without transmission';
  if (material.tag === 'water') return 'splat materials need a non-water material';
  if (material.layerMaps && Object.keys(material.layerMaps).length > 0) return 'splat materials cannot combine with layerMaps';
  if (material.heightMap || material.detailNormalMap || material.lightMap) return 'splat materials cannot combine with height, detail or light maps';
  try {
    validateSplatMaterial(material);
  } catch {
    return 'splat materials need valid layer and rule settings';
  }
  if (material.splat?.maskMap) {
    const maskReason = materialMapRefusal(material.splat.maskMap, maxAnisotropy, false, deviceFeatures);
    if (maskReason) return maskReason;
  }
  if (material.emissiveMap) {
    return 'splat materials cannot combine with emissiveMap';
  }
  return null;
}
