// Baked light maps on the WebGPU Glaze renderer (#4360). The WebGL2 renderer is the reference (src/shaders.js, USES_LIGHT_MAP): a material
// with a `lightMap` adds `surface colour * (1 - metallic) * lightMap.rgb * lightMapScale` to the radiance, reading the texture at the
// second UV set of the geometry (`geometry.lightUvs`). This module holds what the support check and the renderer share: the texture
// slot, the packed parameters, the vertex stream of the second UV set and the refusals for what WebGL2 throws on. It imports no GLSL.
import { materialMapRefusal } from './glaze-webgpu-material-maps.js';

/** Bindings of group 2 after the height map: the light texture, then its sampler. */
export const LIGHT_MAP_TEXTURE_BINDING = 15;
export const LIGHT_MAP_SAMPLER_BINDING = 16;
/** The first float of the light block in the map parameters: [scale, 1 when drawn, 0, 0]. */
export const LIGHT_PARAMETER_OFFSET = 24;
/** The vertex buffer slot and shader location of `geometry.lightUvs`, after position, normal and the first UV set. */
export const LIGHT_UV_LOCATION = 3;

export const LIGHT_UV_VERTEX_LAYOUT = {
  arrayStride: 8,
  attributes: [{ shaderLocation: LIGHT_UV_LOCATION, offset: 0, format: 'float32x2' }],
};

const isEmpty = value => value === undefined || value === null;

/** The light map descriptor a material draws, or null. It keys the batches, because the bind group holds the texture. */
export function lightMapOf(material) {
  return material?.lightMap ?? null;
}

/**
 * The reason a part's light map is not drawn as WebGL2 draws it, or null. Where WebGL2 throws (a texture that is not sRGB, a scale that is
 * not a nonnegative number, skinned or morphed geometry, geometry without a second UV set) the scene cannot draw there either, so WebGPU
 * refuses it and the error stays WebGL2's.
 */
export function lightMapRefusal(part, maxAnisotropy, deviceFeatures = null) {
  const material = part?.material;
  if (isEmpty(material) || !lightMapOf(material)) return null;
  const scale = material.lightMapScale ?? 1;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0) return 'lightMapScale that is not a nonnegative number is an error on WebGL2 (WebGPU limit)';
  if ((material.lightMap.colorSpace ?? 'srgb') !== 'srgb') return 'a light map that is not an sRGB texture is an error on WebGL2 (WebGPU limit)';
  const geometry = part.geometry;
  if (part.skin || part.morph || !geometry?.lightUvs) return 'a light map on skinned or morphed geometry, or on geometry without lightUvs, is an error on WebGL2 (WebGPU limit)';
  if (geometry.lightUvs.length !== geometry.positions.length / 3 * 2) return 'geometry lightUvs that do not match the vertex count are an error on WebGL2 (WebGPU limit)';
  for (const level of part.lods ?? []) {
    const levelGeometry = level?.geometry;
    if (levelGeometry?.lightUvs && levelGeometry.lightUvs.length !== levelGeometry.positions.length / 3 * 2) {
      return 'geometry lightUvs that do not match the vertex count are an error on WebGL2 (WebGPU limit)';
    }
  }
  return materialMapRefusal(material.lightMap, maxAnisotropy, false, deviceFeatures);
}

/** Ensures every level of a light-mapped batch carries a light UV buffer, filling missing LODs with zeros like WebGL2. */
export function attachLightUvs(renderer, geometries, levels, createBuffer, vertexUsage) {
  let bytes = 0;
  geometries.forEach((geometry, index) => {
    if (levels[index].lightUvBuffer) return;
    const vertexCount = Math.floor(geometry.positions.length / 3);
    const values = new Float32Array(vertexCount * 2);
    levels[index].lightUvBuffer = createBuffer(renderer.device, values, vertexUsage, 'glaze-webgpu-light-uv-zero');
    renderer.gpuBuffers.push(levels[index].lightUvBuffer);
    bytes += values.byteLength;
  });
  return bytes;
}

/** The four floats of the light block: [scale, flag, 0, 0]; the flag is 0 when the material has no light map. */
export function packLightParameters(material, target, offset = LIGHT_PARAMETER_OFFSET) {
  const drawn = Boolean(lightMapOf(material));
  target[offset] = drawn ? material.lightMapScale ?? 1 : 0;
  target[offset + 1] = drawn ? 1 : 0;
  target[offset + 2] = 0;
  target[offset + 3] = 0;
  return target;
}

/** Uploads the light texture of a material and clears the flag in `parameters` when the upload is missing. */
export function uploadLightMap(material, uploadMap, parameters) {
  const upload = lightMapOf(material) ? uploadMap(material.lightMap, false) : null;
  if (!upload) parameters[LIGHT_PARAMETER_OFFSET + 1] = 0;
  return upload;
}

/** The bind group entries of the light texture and its sampler (white and the default sampler for a material without one). */
export function lightBindEntries(upload, whiteTexture, defaultSampler) {
  return [
    { binding: LIGHT_MAP_TEXTURE_BINDING, resource: (upload?.texture ?? whiteTexture).createView() },
    { binding: LIGHT_MAP_SAMPLER_BINDING, resource: upload?.sampler ?? defaultSampler },
  ];
}

// The vertex stage passes the second UV set on; the fragment stage samples it where control flow is uniform and adds the term where
// WebGL2 does, after the ambient light and before the clear coat and sheen layers.
export const LIGHT_BINDINGS_WGSL = `@group(2) @binding(${LIGHT_MAP_TEXTURE_BINDING}) var lightMap: texture_2d<f32>;
@group(2) @binding(${LIGHT_MAP_SAMPLER_BINDING}) var lightSampler: sampler;
`;
export const LIGHT_VERTEX_OUTPUT_WGSL = '\n  @location(10) lightUv: vec2<f32>,';
export const LIGHT_VERTEX_INPUT_WGSL = `\n  @location(${LIGHT_UV_LOCATION}) lightUv: vec2<f32>,`;
export const LIGHT_VERTEX_ASSIGN_WGSL = '\n  output.lightUv = lightUv;';
export const LIGHT_SAMPLE_WGSL = '  let lightSample = textureSample(lightMap, lightSampler, input.lightUv);\n';
export const LIGHT_RADIANCE_WGSL = '  if (mapParameters.light.y > 0.5) {\n    radiance += color * (1.0 - metallic) * lightSample.rgb * mapParameters.light.x;\n  }\n';
