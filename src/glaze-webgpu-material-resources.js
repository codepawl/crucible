// What the WebGPU renderer builds for a material's map group (group 2): the packed parameters, the bind group and the height relief
// pieces (#4360). Kept out of glaze-backend-webgpu.js, which may not grow (#3381).
import {
  HEIGHT_MAP_SAMPLER_BINDING,
  HEIGHT_MAP_TEXTURE_BINDING,
  HEIGHT_PARAMETER_OFFSET,
  drawsHeightParallax,
  packHeightParameters,
} from './glaze-webgpu-height-map.js';
import { detailBindEntries } from './glaze-webgpu-detail-normal.js';
import { MATERIAL_MAP_PARAMETER_BINDING, packMaterialMapParameters } from './glaze-webgpu-material-maps.js';

/** The map scales and flags, then the height block of the same uniform buffer. */
export function packMaterialParameters(material) {
  return packHeightParameters(material, packMaterialMapParameters(material));
}

/** The descriptor of the height texture a material draws, or null: it keys the batches, because the bind group holds it. */
export function heightMapOf(material) {
  return drawsHeightParallax(material) ? material.heightMap : null;
}

/** Uploads the height texture of a material that draws relief and clears the flag in `parameters` when the upload is missing. */
export function uploadHeightMap(material, uploadMap, parameters) {
  const upload = heightMapOf(material) ? uploadMap(material.heightMap, false) : null;
  if (!upload) parameters[HEIGHT_PARAMETER_OFFSET + 3] = 0;
  return upload;
}

/** Loads the parallax march only for a scene with a height map, so no other scene downloads it. */
export function loadHeightModule(parts) {
  return parts.some(part => drawsHeightParallax(part.material)) ? import('./glaze-webgpu-height-wgsl.js') : null;
}

/** The WGSL the renderer adds to a shader with relief, or null. A scene with relief built without its module is a mistake the error names. */
export function heightShaderFor(parts, heightModule) {
  if (!heightModule && parts.some(part => drawsHeightParallax(part.material))) {
    throw new TypeError('WebGPUGlazeRenderer: parts with a heightMap need the height module. Create the renderer with WebGPUGlazeRenderer.create, which loads it.');
  }
  return heightModule?.heightShaderSource() ?? null;
}

/** Group 2: one texture and sampler per material map (white and the default sampler for a missing one), the map parameters, the height map and the detail normal map. */
export function createMaterialBindGroup(renderer, uploads, parametersBuffer, heightUpload = null, detailUpload = null) {
  const entries = uploads.flatMap((upload, slot) => [
    { binding: slot * 2, resource: (upload?.texture ?? renderer.whiteTexture).createView() },
    { binding: slot * 2 + 1, resource: upload?.sampler ?? renderer.baseSampler },
  ]);
  entries.push({ binding: MATERIAL_MAP_PARAMETER_BINDING, resource: { buffer: parametersBuffer } });
  entries.push({ binding: HEIGHT_MAP_TEXTURE_BINDING, resource: (heightUpload?.texture ?? renderer.whiteTexture).createView() });
  entries.push({ binding: HEIGHT_MAP_SAMPLER_BINDING, resource: heightUpload?.sampler ?? renderer.baseSampler });
  entries.push(...detailBindEntries(detailUpload, renderer.whiteTexture, renderer.baseSampler));
  return renderer.device.createBindGroup({ layout: renderer.layouts.materialBindGroupLayout, entries });
}
