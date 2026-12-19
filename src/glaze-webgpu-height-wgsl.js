// WGSL of the parallax relief (#4360), a port of src/height-parallax-shader.js. Only a renderer that has a part with a height map loads it, so
// the shader of every other scene is the one it compiled before. The relief shifts every UV-0 map: the march finds where the eye ray meets the
// surface the height map describes (texel 1 on top, texel 0 `depth` metres below), and the maps are then read at the shifted UV with the mip
// gradients of the unshifted one. The tangent frame of the normal map keeps the unshifted UV, which the shader already reads from the vertex UV.
import { materialMapSamplesWgsl } from './glaze-webgpu-material-map-wgsl.js';
import {
  HEAD_ON_STEP_SHARE,
  HEIGHT_MAP_SAMPLER_BINDING,
  HEIGHT_MAP_TEXTURE_BINDING,
  MAXIMUM_PARALLAX_STEPS,
  MINIMUM_PARALLAX_STEPS,
  MINIMUM_PARALLAX_VIEW_COSINE,
  PARALLAX_REFINE_STEPS,
} from './glaze-webgpu-height-map.js';

const HEIGHT_BINDINGS_WGSL = `@group(2) @binding(${HEIGHT_MAP_TEXTURE_BINDING}) var heightMap: texture_2d<f32>;
@group(2) @binding(${HEIGHT_MAP_SAMPLER_BINDING}) var heightSampler: sampler;
`;

// The march runs on the unshifted UV. The derivatives come in as arguments because they must be taken in uniform control flow, before this
// function's early returns; the height reads use textureSampleGrad, which is allowed inside the data dependent loop.
const HEIGHT_FUNCTIONS_WGSL = `
fn parallaxUvShift(surfaceNormal: vec3<f32>, worldPosition: vec3<f32>, uv: vec2<f32>, uvX: vec2<f32>, uvY: vec2<f32>, positionX: vec3<f32>, positionY: vec3<f32>) -> vec2<f32> {
  let toEye = frame.eyeAndExposure.xyz - worldPosition;
  let eyeDistance = length(toEye);
  let fade = 1.0 - smoothstep(0.5 * mapParameters.height.y, mapParameters.height.y, eyeDistance);
  let determinant = uvX.x * uvY.y - uvX.y * uvY.x;
  if (fade <= 0.0 || abs(determinant) < 1e-14) {
    return vec2<f32>(0.0);
  }
  let tangent = (positionX * uvY.y - positionY * uvX.y) / determinant;
  let bitangent = (positionY * uvX.x - positionX * uvY.x) / determinant;
  let view = toEye / eyeDistance;
  let facing = select(surfaceNormal, -surfaceNormal, dot(surfaceNormal, view) < 0.0);
  let viewCosine = max(dot(view, facing), ${MINIMUM_PARALLAX_VIEW_COSINE});
  // The world offset of the ray's exit at full depth, then the same offset in UV units: solve offset = tangent * a + bitangent * b.
  let offset = (view - facing * dot(view, facing)) / viewCosine * (mapParameters.height.x * fade);
  let tangentTangent = dot(tangent, tangent);
  let tangentBitangent = dot(tangent, bitangent);
  let bitangentBitangent = dot(bitangent, bitangent);
  let gram = tangentTangent * bitangentBitangent - tangentBitangent * tangentBitangent;
  if (gram <= 0.0) {
    return vec2<f32>(0.0);
  }
  let projected = vec2<f32>(dot(offset, tangent), dot(offset, bitangent));
  let fullShift = vec2<f32>(bitangentBitangent * projected.x - tangentBitangent * projected.y, tangentTangent * projected.y - tangentBitangent * projected.x) / gram;
  let steps = mix(mapParameters.height.z, max(mapParameters.height.z * ${HEAD_ON_STEP_SHARE.toFixed(1)}, ${MINIMUM_PARALLAX_STEPS}.0), viewCosine);
  let stepDepth = 1.0 / steps;
  var rayDepth = 0.0;
  var previousRayDepth = 0.0;
  var surfaceDepth = 1.0 - textureSampleGrad(heightMap, heightSampler, uv, uvX, uvY).r;
  var previousSurfaceDepth = surfaceDepth;
  for (var stepIndex = 0; stepIndex < ${MAXIMUM_PARALLAX_STEPS}; stepIndex += 1) {
    if (f32(stepIndex) >= steps || rayDepth >= surfaceDepth) {
      break;
    }
    previousRayDepth = rayDepth;
    previousSurfaceDepth = surfaceDepth;
    rayDepth += stepDepth;
    surfaceDepth = 1.0 - textureSampleGrad(heightMap, heightSampler, uv - fullShift * rayDepth, uvX, uvY).r;
  }
  // Halve the interval the ray crossed the surface in, then join the two samples left by a straight line.
  for (var refineIndex = 0; refineIndex < ${PARALLAX_REFINE_STEPS}; refineIndex += 1) {
    if (rayDepth <= previousRayDepth || rayDepth < surfaceDepth) {
      break;
    }
    let middleDepth = 0.5 * (previousRayDepth + rayDepth);
    let middleSurface = 1.0 - textureSampleGrad(heightMap, heightSampler, uv - fullShift * middleDepth, uvX, uvY).r;
    if (middleDepth >= middleSurface) {
      rayDepth = middleDepth;
      surfaceDepth = middleSurface;
    } else {
      previousRayDepth = middleDepth;
      previousSurfaceDepth = middleSurface;
    }
  }
  let above = max(previousSurfaceDepth - previousRayDepth, 0.0);
  let below = max(rayDepth - surfaceDepth, 0.0);
  let crossing = previousRayDepth + (rayDepth - previousRayDepth) * above / max(above + below, 1e-6);
  return -fullShift * min(crossing, rayDepth);
}
`;

// Taken at the top of the fragment function, where control flow is uniform: the UV and position derivatives, then the shift.
const HEIGHT_SHIFT_WGSL = `  let textureGradientX = dpdx(input.textureUv);
  let textureGradientY = dpdy(input.textureUv);
  let heightPositionX = dpdx(input.worldPosition);
  let heightPositionY = dpdy(input.worldPosition);
  var parallaxShift = vec2<f32>(0.0);
  if (mapParameters.height.w > 0.5) {
    parallaxShift = parallaxUvShift(normalize(input.worldNormal), input.worldPosition, input.textureUv, textureGradientX, textureGradientY, heightPositionX, heightPositionY);
  }
  let shiftedUv = input.textureUv + parallaxShift;
`;

const readShifted = (map, sampler) => `textureSampleGrad(${map}, ${sampler}, shiftedUv, textureGradientX, textureGradientY)`;

/** `{ bindings, functions, samples }` for createWebGpuOpaqueShader: the height texture, the march, and the map reads through the shifted UV. */
export function heightShaderSource() {
  return { bindings: HEIGHT_BINDINGS_WGSL, functions: HEIGHT_FUNCTIONS_WGSL, samples: HEIGHT_SHIFT_WGSL + materialMapSamplesWgsl(readShifted) };
}
