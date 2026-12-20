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
  if (isWebGpuGlass(material)) return 'splat materials with transmission require WebGL2 (#4363)';
  if (material.tag === 'water') return 'splat materials on water require WebGL2 (#4363)';
  if (material.layerMaps && Object.keys(material.layerMaps).length > 0) return 'splat materials beside layerMaps require WebGL2 (#4363)';
  if (material.heightMap || material.detailNormalMap || material.lightMap) return 'splat materials beside height, detail or light maps require WebGL2 (#4363)';
  try {
    validateSplatMaterial(material);
  } catch {
    return 'invalid splat material settings require WebGL2 validation (#4363)';
  }
  if (material.splat?.maskMap) {
    const maskReason = materialMapRefusal(material.splat.maskMap, maxAnisotropy, false, deviceFeatures);
    if (maskReason) return maskReason;
  }
  if (material.emissiveMap) {
    return 'emissiveMap on splat materials requires WebGL2 (#4363)';
  }
  return null;
}
