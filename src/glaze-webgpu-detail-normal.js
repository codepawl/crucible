// The detail normal map on the WebGPU Glaze renderer (#4360): what the renderer draws like WebGL2, its bind group entries and the
// flag it clears when the upload holds no pixels. The shader is src/glaze-webgpu-detail-wgsl.js; the WebGL2 reference is
// src/detail-normal-shader.js, whose validation this file repeats so a material WebGL2 would throw on stays on WebGL2.
import { DETAIL_PARAMETER_OFFSET, materialMapRefusal } from './glaze-webgpu-material-maps.js';
import { DETAIL_SAMPLER_BINDING, DETAIL_TEXTURE_BINDING } from './glaze-webgpu-detail-wgsl.js';

const DETAIL_UV_SCALE_MAX = 1024;
const DETAIL_FLAG_OFFSET = DETAIL_PARAMETER_OFFSET + 4;
// WebGL2 throws for these (detailNormalState), so the frame falls back and WebGL2 reports the error.
const TAGS_WITHOUT_DETAIL = Object.freeze(['water', 'foliage', 'grass', 'terrain', 'floor', 'fire', 'smoke', 'liquid', 'foam', 'unlit']);

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
const components = value => (Array.isArray(value) ? value : [value, value]);
const isFiniteScale = value => (Array.isArray(value) ? value.length === 2 : true) && components(value).every(isFiniteNumber);
const isUvScale = value => (Array.isArray(value) ? value.length === 2 : true) && components(value).every(part => isFiniteNumber(part) && part > 0 && part <= DETAIL_UV_SCALE_MAX);

/** The reason this material's detail normal map cannot be drawn exactly as WebGL2 draws it, or null. */
export function detailNormalRefusal(material, maxAnisotropy, secondUv = false, deviceFeatures = null) {
  const { detailNormalMap, detailNormalScale, detailUvScale, detailRoughnessStrength } = material ?? {};
  if (!detailNormalMap) {
    const orphan = [detailNormalScale, detailUvScale, detailRoughnessStrength].some(value => value !== undefined);
    return orphan ? 'detailNormalScale, detailUvScale and detailRoughnessStrength need a detailNormalMap (WebGPU limit)' : null;
  }
  if (typeof detailNormalMap !== 'object' || !detailNormalMap.image) return 'detailNormalMap must be a texture descriptor with an image (WebGPU limit)';
  if (detailNormalMap.colorSpace !== 'linear') return 'detailNormalMap needs a linear texture descriptor (WebGPU limit)';
  if (material.boxMapScale > 0 || TAGS_WITHOUT_DETAIL.includes(material.tag)) return 'detailNormalMap needs a surface material with UVs and no box mapping (WebGPU limit)';
  if (detailNormalScale !== undefined && !isFiniteScale(detailNormalScale)) return 'detailNormalScale must be a finite number or [x, y] (WebGPU limit)';
  if (detailUvScale !== undefined && !isUvScale(detailUvScale)) return `detailUvScale must be within (0, ${DETAIL_UV_SCALE_MAX}] (WebGPU limit)`;
  const strength = detailRoughnessStrength;
  if (strength !== undefined && !(isFiniteNumber(strength) && strength >= 0 && strength <= 1)) return 'detailRoughnessStrength must be between 0 and 1 (WebGPU limit)';
  return materialMapRefusal(detailNormalMap, maxAnisotropy, secondUv, deviceFeatures);
}

/** Group 2 entries 13 and 14: the detail texture and sampler, or the white texture and the default sampler when there is none. */
export function detailBindEntries(upload, whiteTexture, defaultSampler) {
  return [
    { binding: DETAIL_TEXTURE_BINDING, resource: (upload?.texture ?? whiteTexture).createView() },
    { binding: DETAIL_SAMPLER_BINDING, resource: upload?.sampler ?? defaultSampler },
  ];
}

/** Clears the flag of every map whose upload came back empty, so the shader never reads the white stand-in as data. */
export function clearEmptyMapFlags(parameters, uploads, detailUpload) {
  uploads.forEach((upload, slot) => {
    if (!upload && slot > 0) parameters[4 + slot - 1] = 0;
  });
  if (!detailUpload) parameters[DETAIL_FLAG_OFFSET] = 0;
}
