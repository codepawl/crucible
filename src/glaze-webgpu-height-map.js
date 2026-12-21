// Parallax relief from a height map on the WebGPU Glaze renderer (#4360). The WebGL2 renderer is the reference (src/height-parallax-shader.js):
// a material with a `heightMap` and a `heightScale` above 0 shifts every UV-0 map along the eye ray. This module holds what the support check
// and the renderer share: which materials draw the relief, the texture slot, the packed parameters and the constants of the march. It imports no
// GLSL, so the WebGPU bundle does not pull in the WebGL2 shader; a test keeps the constants equal to the WebGL2 ones.
import { HEIGHT_PARALLAX_DEFAULTS, HEIGHT_PARALLAX_LIMITS } from './texture-set-fields.js';
import { materialMapRefusal } from './glaze-webgpu-material-maps.js';

/** Bindings of group 2 after the five maps and the map parameters: the height texture, then its sampler. */
export const HEIGHT_MAP_TEXTURE_BINDING = 11;
export const HEIGHT_MAP_SAMPLER_BINDING = 12;
/** The first float of the height block in the map parameters: [depth in metres, fade distance in metres, ray steps, 1 when drawn]. */
export const HEIGHT_PARAMETER_OFFSET = 12;
export const MAXIMUM_PARALLAX_STEPS = HEIGHT_PARALLAX_LIMITS.steps[1];
export const MINIMUM_PARALLAX_STEPS = HEIGHT_PARALLAX_LIMITS.steps[0];
export const MINIMUM_PARALLAX_VIEW_COSINE = 0.08;
export const HEAD_ON_STEP_SHARE = 0.5;
export const PARALLAX_REFINE_STEPS = 4;

// Tags WebGL2 treats as procedural (src/renderer.js, PROCEDURAL_MATERIAL_TAGS); heightParallaxState throws for them and for unlit.
const NON_STANDARD_TAGS = Object.freeze(['water', 'foliage', 'grass', 'terrain', 'floor', 'fire', 'smoke', 'liquid', 'foam', 'unlit']);

const isEmpty = value => value === undefined || value === null;
const withinRange = (value, [minimum, maximum]) => typeof value === 'number' && value >= minimum && value <= maximum;

/** WebGL2 draws the relief when the material has a map and a heightScale above 0, and ignores a heightMap without one. */
export function drawsHeightParallax(material) {
  return material?.heightScale > 0 && Boolean(material.heightMap);
}

/**
 * The reason a material's relief is not drawn as WebGL2 draws it, or null. Where WebGL2 throws (box mapping, a tag with its own surface, a
 * non-linear map, alphaMode mask, a value out of range) the scene cannot draw there either, so WebGPU refuses it and the error stays WebGL2's.
 */
export function heightParallaxRefusal(material, maxAnisotropy, deviceFeatures = null) {
  if (isEmpty(material)) return null;
  const hasHeightFields = !isEmpty(material.heightMap) || !isEmpty(material.heightScale) || !isEmpty(material.heightFade) || !isEmpty(material.heightSteps);
  if (!hasHeightFields) return null;
  if (!drawsHeightParallax(material)) return null;
  const { scale, fade, steps } = HEIGHT_PARALLAX_LIMITS;
  const fadeDistance = material.heightFade ?? HEIGHT_PARALLAX_DEFAULTS.fade;
  const stepCount = material.heightSteps ?? HEIGHT_PARALLAX_DEFAULTS.steps;
  if (!withinRange(material.heightScale, scale)) return 'heightScale outside its range is an error on WebGL2 (WebGPU limit)';
  if (!withinRange(fadeDistance, fade)) return 'heightFade outside its range is an error on WebGL2 (WebGPU limit)';
  if (!Number.isInteger(stepCount) || !withinRange(stepCount, steps)) return 'heightSteps outside its range is an error on WebGL2 (WebGPU limit)';
  if (material.boxMapScale > 0 || NON_STANDARD_TAGS.includes(material.tag)) return 'a height map on a box-mapped, unlit or procedural material is an error on WebGL2 (WebGPU limit)';
  if (material.heightMap.colorSpace !== 'linear') return 'a height map that is not a linear texture is an error on WebGL2 (WebGPU limit)';
  if (material.alphaMode === 'mask') return 'a height map with alphaMode mask is an error on WebGL2 (WebGPU limit)';
  return materialMapRefusal(material.heightMap, maxAnisotropy, false, deviceFeatures);
}

/** The four floats of the height block: [depth, fade distance, steps, flag]; the flag is 0 when the material draws no relief. */
export function packHeightParameters(material, target, offset = HEIGHT_PARAMETER_OFFSET) {
  const drawn = drawsHeightParallax(material);
  target[offset] = drawn ? material.heightScale : 0;
  target[offset + 1] = material?.heightFade ?? HEIGHT_PARALLAX_DEFAULTS.fade;
  target[offset + 2] = material?.heightSteps ?? HEIGHT_PARALLAX_DEFAULTS.steps;
  target[offset + 3] = drawn ? 1 : 0;
  return target;
}
