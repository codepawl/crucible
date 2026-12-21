// What the WebGPU renderer builds for a material's map group (group 2): the packed parameters, the bind group and the height relief
// and light map pieces (#4360). Kept out of glaze-backend-webgpu.js, which may not grow (#3381).
import {
  HEIGHT_MAP_SAMPLER_BINDING,
  HEIGHT_MAP_TEXTURE_BINDING,
  HEIGHT_PARAMETER_OFFSET,
  drawsHeightParallax,
  packHeightParameters,
} from './glaze-webgpu-height-map.js';
import { clearEmptyMapFlags, detailBindEntries } from './glaze-webgpu-detail-normal.js';
import { lightBindEntries, lightMapOf, packLightParameters, uploadLightMap } from './glaze-webgpu-light-map.js';
import { MATERIAL_MAP_COUNT, MATERIAL_MAP_PARAMETER_BINDING, hasMaterialMaps, materialMapDescriptors, packMaterialMapParameters } from './glaze-webgpu-material-maps.js';
import {
  LAYER_MAP_FIRST_BINDING,
  getOrCreateLayerMaterialLayout,
  layerBatchKey,
  layerFeatureFlags,
  layerMapEntries,
} from './glaze-webgpu-layers.js';
import { surfaceCoverKeyOf } from './glaze-webgpu-surface-cover.js';
import { materialSnippetBatchKey } from './glaze-webgpu-snippet-support.js';
import {
  getOrCreateIrradianceMaterialLayout,
  irradianceGridBindEntries,
  irradianceGridLayoutEntries,
  uploadWebGpuIrradianceGrid,
} from './glaze-webgpu-irradiance-grid.js';
import { createBufferWithData } from './glaze-webgpu-resources.js';

/** Batch key for all material maps, layers, layerMaps, splat, surfaceCover and irradianceGrid state. */
export function materialBatchKey(material, idFor) {
  const descriptors = materialMapDescriptors(material);
  const baseKey = `${[...descriptors, material?.detailNormalMap].map(idFor).join(':')}:${idFor(heightMapOf(material))}:${idFor(lightMapOf(material))}:${packMaterialParameters(material).join(',')}`;
  const splatKey = material?.layers ? `${idFor(material.layers)}:${idFor(material.splat)}:${JSON.stringify(material.splat ?? {})}` : '';
  return `${baseKey}:${idFor(material?.wear)}:${surfaceCoverKeyOf(material)}:${layerBatchKey(material, idFor)}:${splatKey}:${idFor(material?.irradianceGrid)}:${materialSnippetBatchKey(material)}`;
}

/** The map scales and flags, then the height and light blocks of the same uniform buffer. */
export function packMaterialParameters(material) {
  return packLightParameters(material, packHeightParameters(material, packMaterialMapParameters(material)));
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
export function createMaterialBindGroup(renderer, uploads, parametersBuffer, heightUpload = null, detailUpload = null, lightUpload = null) {
  const entries = baseMapEntries(renderer, uploads, parametersBuffer);
  entries.push({ binding: HEIGHT_MAP_TEXTURE_BINDING, resource: (heightUpload?.texture ?? renderer.whiteTexture).createView() });
  entries.push({ binding: HEIGHT_MAP_SAMPLER_BINDING, resource: heightUpload?.sampler ?? renderer.baseSampler });
  entries.push(...detailBindEntries(detailUpload, renderer.whiteTexture, renderer.baseSampler));
  entries.push(...lightBindEntries(lightUpload, renderer.whiteTexture, renderer.baseSampler));
  return renderer.device.createBindGroup({ layout: renderer.layouts.materialBindGroupLayout, entries });
}

function baseMapEntries(renderer, uploads, parametersBuffer) {
  const entries = uploads.flatMap((upload, slot) => [
    { binding: slot * 2, resource: (upload?.texture ?? renderer.whiteTexture).createView() },
    { binding: slot * 2 + 1, resource: upload?.sampler ?? renderer.baseSampler },
  ]);
  entries.push({ binding: MATERIAL_MAP_PARAMETER_BINDING, resource: { buffer: parametersBuffer } });
  return entries;
}

function glassMaps(renderer, uploads, parametersBuffer) {
  return renderer.device.createBindGroup({
    layout: renderer.layouts.glassMaterialBindGroupLayout,
    entries: baseMapEntries(renderer, uploads, parametersBuffer),
  });
}

function createLayerMaterialBindGroup(renderer, uploads, parametersBuffer, { heightUpload, detailUpload, lightUpload, layerUploads, hasHeight, hasDetail, hasLightMap, irradianceUpload = null }) {
  const layout = irradianceUpload
    ? getOrCreateIrradianceMaterialLayout(renderer, { hasBaseMap: true, hasHeight, hasDetail, hasLightMap, layerCount: layerUploads.length })
    : getOrCreateLayerMaterialLayout(renderer, { hasHeight, hasDetail, hasLightMap, layerCount: layerUploads.length });
  const entries = baseMapEntries(renderer, uploads, parametersBuffer);
  if (hasHeight) {
    entries.push({ binding: HEIGHT_MAP_TEXTURE_BINDING, resource: (heightUpload?.texture ?? renderer.whiteTexture).createView() });
    entries.push({ binding: HEIGHT_MAP_SAMPLER_BINDING, resource: heightUpload?.sampler ?? renderer.baseSampler });
  }
  if (hasDetail) entries.push(...detailBindEntries(detailUpload, renderer.whiteTexture, renderer.baseSampler));
  if (hasLightMap) entries.push(...lightBindEntries(lightUpload, renderer.whiteTexture, renderer.baseSampler));
  layerUploads.forEach((upload, slot) => {
    entries.push(
      { binding: LAYER_MAP_FIRST_BINDING + slot * 2, resource: (upload?.texture ?? renderer.whiteTexture).createView() },
      { binding: LAYER_MAP_FIRST_BINDING + slot * 2 + 1, resource: upload?.sampler ?? renderer.baseSampler },
    );
  });
  if (irradianceUpload) entries.push(...irradianceGridBindEntries(irradianceUpload));
  return { bindGroup: renderer.device.createBindGroup({ layout, entries }), layout };
}

/** What the renderer needs of one material: its bind group (the shared default when it has no maps) and which optional shader parts the group carries. */
export function materialBinding(renderer, material, uploadMap, uniformUsage) {
  const usesGlassMaps = Boolean(renderer.layouts?.glassMaterialBindGroupLayout)
    && (material?.transmission > 0 || material?.tag === 'liquid' || material?.tag === 'foam');
  const hasAuxMap = Boolean(material?.aovMap || material?.transmissionMap);
  const irradianceUpload = material?.irradianceGrid && !usesGlassMaps
    ? uploadWebGpuIrradianceGrid(renderer, material.irradianceGrid)
    : null;
  const irradianceBytes = irradianceUpload?.bytes ?? 0;
  if (material?.layers) {
    const splatExtra = irradianceUpload
      ? { layoutEntries: irradianceGridLayoutEntries(), bindEntries: irradianceGridBindEntries(irradianceUpload) }
      : null;
    const splatBinding = renderer.splatModule.createWebGpuSplatBinding(renderer, material, uploadMap, splatExtra);
    return {
      bindGroup: renderer.defaultMaterialBindGroup,
      litMaterialBindGroup: splatBinding.bindGroup,
      litMaterialLayout: splatBinding.layout,
      glassBindGroup: null,
      auxSource: null,
      hasMaterialMaps: false,
      hasColorMap: false,
      hasHeight: false,
      hasDetail: false,
      hasLightMap: false,
      hasIrradianceGrid: Boolean(irradianceUpload),
      splat: true,
      splatBytes: splatBinding.bytes + irradianceBytes,
    };
  }
  const layerFlags = layerFeatureFlags(material);
  const layerEntries = layerMapEntries(material);
  const needsBaseMapStream = hasMaterialMaps(material) || layerEntries.length > 0 || layerFlags.anisotropy || layerFlags.emissionMask || Boolean(material?.snippet);
  if (!hasMaterialMaps(material) && layerEntries.length === 0) {
    const glassBindGroup = usesGlassMaps
      ? renderer.defaultGlassMaps ??= glassMaps(renderer, Array(MATERIAL_MAP_COUNT).fill(null), renderer.defaultMaterialParameters)
      : null;
    const auxSource = hasAuxMap
      ? { uploads: Array(MATERIAL_MAP_COUNT).fill(null), parametersBuffer: renderer.defaultMaterialParameters, heightUpload: null, detailUpload: null, lightUpload: null }
      : null;
    let litMaterialBindGroup = null;
    let litMaterialLayout = null;
    if (irradianceUpload) {
      litMaterialLayout = getOrCreateIrradianceMaterialLayout(renderer, {
        hasBaseMap: needsBaseMapStream,
        hasHeight: false,
        hasDetail: false,
        hasLightMap: false,
        layerCount: 0,
      });
      const entries = needsBaseMapStream
        ? baseMapEntries(renderer, Array(MATERIAL_MAP_COUNT).fill(null), renderer.defaultMaterialParameters)
        : [];
      entries.push(...irradianceGridBindEntries(irradianceUpload));
      litMaterialBindGroup = renderer.device.createBindGroup({ layout: litMaterialLayout, entries });
    }
    return {
      bindGroup: renderer.defaultMaterialBindGroup,
      litMaterialBindGroup,
      litMaterialLayout,
      glassBindGroup,
      auxSource,
      hasMaterialMaps: needsBaseMapStream,
      hasColorMap: false,
      hasHeight: false,
      hasDetail: false,
      hasLightMap: false,
      hasIrradianceGrid: Boolean(irradianceUpload),
      splat: false,
      splatBytes: irradianceBytes,
    };
  }
  const descriptors = materialMapDescriptors(material);
  const uploads = descriptors.map((descriptor, slot) => uploadMap(descriptor, slot === 1));
  const parameters = packMaterialParameters(material);
  const heightUpload = uploadHeightMap(material, uploadMap, parameters);
  const detailUpload = uploadMap(material.detailNormalMap, true);
  const lightUpload = uploadLightMap(material, uploadMap, parameters);
  clearEmptyMapFlags(parameters, uploads, detailUpload);
  const parametersBuffer = createBufferWithData(renderer.device, parameters, uniformUsage, 'glaze-webgpu-material-maps');
  renderer.gpuBuffers.push(parametersBuffer);
  const bindGroup = createMaterialBindGroup(renderer, uploads, parametersBuffer, heightUpload, detailUpload, lightUpload);
  const hasHeight = Boolean(heightUpload);
  const hasDetail = Boolean(detailUpload);
  const hasLightMap = Boolean(lightUpload)
    || material.detailNormalMap?.uvChannel === 1
    || descriptors.some(map => map?.uvChannel === 1)
    || layerEntries.some(([, descriptor]) => descriptor?.uvChannel === 1);
  let litMaterialBindGroup = null;
  let litMaterialLayout = null;
  if (layerEntries.length > 0 || irradianceUpload) {
    const layerUploads = layerEntries.map(([name, descriptor]) => uploadMap(descriptor, name === 'clearcoatNormalTexture'));
    const built = createLayerMaterialBindGroup(renderer, uploads, parametersBuffer, {
      heightUpload,
      detailUpload,
      lightUpload,
      layerUploads,
      hasHeight,
      hasDetail,
      hasLightMap,
      irradianceUpload,
    });
    litMaterialBindGroup = built.bindGroup;
    litMaterialLayout = built.layout;
  }
  return {
    bindGroup,
    litMaterialBindGroup,
    litMaterialLayout,
    glassBindGroup: usesGlassMaps ? glassMaps(renderer, uploads, parametersBuffer) : null,
    auxSource: hasAuxMap ? { uploads, parametersBuffer, heightUpload, detailUpload, lightUpload } : null,
    hasMaterialMaps: true,
    hasColorMap: Boolean(uploads[0]),
    hasHeight,
    hasDetail,
    // The light map pipeline already binds the second UV stream. Its radiance flag stays off without a bake.
    hasLightMap,
    hasIrradianceGrid: Boolean(irradianceUpload),
    splat: false,
    splatBytes: irradianceBytes,
  };
}
