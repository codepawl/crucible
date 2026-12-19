// Subsurface scattering of the WebGPU lit shader: a port of `subsurfaceLight` in src/subsurface-shader.js, so skin, wax and
// leaves look the same on both backends (#4363). Its per-part numbers sit in two vec4s of the instance record, because
// batches group by geometry and state, not by material, and two parts of one batch can scatter differently.

import { subsurfaceUniformValues } from './subsurface-limits.js';

/**
 * Float offset of the subsurface vec4s in an instance record: weight and mean free path, then colour. Floats 52 to 55,
 * after the sheen vec4, belong to light linking (#4362).
 */
export const SUBSURFACE_INSTANCE_OFFSET = 56;
export const SUBSURFACE_INSTANCE_FLOATS = 8;

const NO_SUBSURFACE = Object.freeze([0, 0, 0, 0, -1, -1, -1, 0]);

/**
 * The weight, the mean free path in metres of red, green and blue, the colour (red -1 for the base colour) and a spare 0,
 * as `layerTextureSupport.bind` in src/subsurface-shader.js sets them for WebGL2. A weight of 0 draws no subsurface.
 */
export function subsurfaceLobeValues(material) {
  const block = material?.subsurface;
  if (!(block?.weight > 0)) return NO_SUBSURFACE;
  return [...subsurfaceUniformValues(block), 0];
}

/** Why a scene with subsurface stays on WebGL2, or nothing. */
export function webGpuSubsurfaceOptionRefusals(parts, options) {
  if (!options.shadowCascades || !parts.some(part => part?.material?.subsurface?.weight > 0)) return [];
  // WebGL2 keeps the full single sun map for the thickness when cascades light the scene; WebGPU shrinks it to one texel.
  return ['subsurface with shadowCascades requires WebGL2 (#4363)'];
}

/**
 * The sun's diffuse light wrapped past the terminator by a width that grows with the mean free path, plus the light that
 * passes through the part from behind, attenuated by its thickness along the sun. The thickness comes from five comparison
 * fetches of the sun shadow map at growing depths, as in WebGL2. It reads `frame`, `PI`, `shadowMap` and `shadowSampler`
 * of the lit shader.
 */
export const SUBSURFACE_WGSL = `
fn subsurfaceSunThickness(worldPosition: vec3<f32>, reference: f32) -> f32 {
  if (frame.lightCounts.w == 0u) {
    return 0.0;
  }
  let shadowPosition = frame.lightProjection * vec4<f32>(worldPosition, 1.0);
  let ndc = shadowPosition.xyz / shadowPosition.w;
  let projectedUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let projectedZ = ndc.z * 0.5 + 0.5;
  if (projectedZ < 0.0 || projectedZ > 1.0 || any(projectedUv < vec2<f32>(0.0)) || any(projectedUv > vec2<f32>(1.0))) {
    return 0.0;
  }
  let unit = reference * abs(frame.lightProjection[2][2]) * 0.5;
  let depth = projectedZ - frame.lightDirectionAndBias.w;
  var thickness = 0.0;
  thickness += (1.0 - textureSampleCompareLevel(shadowMap, shadowSampler, projectedUv, depth - 0.25 * unit)) * 0.25;
  thickness += (1.0 - textureSampleCompareLevel(shadowMap, shadowSampler, projectedUv, depth - 0.5 * unit)) * 0.25;
  thickness += (1.0 - textureSampleCompareLevel(shadowMap, shadowSampler, projectedUv, depth - unit)) * 0.5;
  thickness += 1.0 - textureSampleCompareLevel(shadowMap, shadowSampler, projectedUv, depth - 2.0 * unit);
  thickness += (1.0 - textureSampleCompareLevel(shadowMap, shadowSampler, projectedUv, depth - 4.0 * unit)) * 2.0;
  return thickness * reference;
}

fn subsurfaceLight(
  normal: vec3<f32>,
  baseColor: vec3<f32>,
  visibility: f32,
  worldPosition: vec3<f32>,
  lobe: vec4<f32>,
  lobeColor: vec3<f32>,
) -> vec3<f32> {
  let mean = lobe.yzw;
  let tint = select(lobeColor, baseColor, lobeColor.x < 0.0);
  let facing = dot(normal, normalize(frame.lightDirectionAndBias.xyz));
  let wrap = mean / (mean + 0.1);
  let spread = max((facing + wrap) / ((1.0 + wrap) * (1.0 + wrap)), vec3<f32>(0.0)) + max(-facing, 0.0);
  var thickness = 0.0;
  if (visibility < 1.0) {
    thickness = subsurfaceSunThickness(worldPosition, max(mean.x, max(mean.y, mean.z)));
  }
  let reach = max(vec3<f32>(visibility), exp(-thickness / max(mean, vec3<f32>(0.0001))));
  let gained = tint * reach * spread - baseColor * visibility * max(facing, 0.0);
  return lobe.x * gained * frame.keyColorAndFill.xyz / PI;
}
`;

/** The statement the lit shader runs after the ambient light and before the sheen, as WebGL2 runs its worldLight hook. */
export const SUBSURFACE_CALL_WGSL = `  if (instance.subsurfaceLobe.x > 0.0) {
    radiance = max(radiance + (1.0 - metallic) * subsurfaceLight(normal, color, visibility, input.worldPosition, instance.subsurfaceLobe, instance.subsurfaceColor.xyz), vec3<f32>(0.0));
  }
`;
