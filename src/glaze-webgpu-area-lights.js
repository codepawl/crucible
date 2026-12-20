import { MAX_AREA_LIGHTS, MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS } from './light-limits.js';
import { AREA_FIRST_BIT, lightLinkSkipWgsl } from './glaze-webgpu-light-links.js';

// Area lights on WebGPU (#4362): the frame uniform block holds the four vec4 lists WebGL2 uploads, and the lit shader
// loops over them with the same representative point math as src/shaders.js.

const AREA_LIST_FLOATS = MAX_AREA_LIGHTS * 4;

/** Where the four area light lists start in the frame uniform block, after `blockStart` floats. */
export function areaLightOffsets(blockStart) {
  return Object.freeze({
    areaPositions: blockStart,
    areaColors: blockStart + AREA_LIST_FLOATS,
    areaNormals: blockStart + AREA_LIST_FLOATS * 2,
    areaTangents: blockStart + AREA_LIST_FLOATS * 3,
  });
}

export const AREA_LIGHT_FLOATS = AREA_LIST_FLOATS * 4;

export const AREA_LIGHT_STRUCT_WGSL = `  areaPositions: array<vec4<f32>, ${MAX_AREA_LIGHTS}>,
  areaColors: array<vec4<f32>, ${MAX_AREA_LIGHTS}>,
  areaNormals: array<vec4<f32>, ${MAX_AREA_LIGHTS}>,
  areaTangents: array<vec4<f32>, ${MAX_AREA_LIGHTS}>,
`;

/**
 * The fragment code of the area light loop. A rectangle stands in for its closest point to the surface, and the area / pi
 * term keeps the falloff finite at the surface, as in the WebGL2 shader.
 */
export const AREA_LIGHT_LOOP_WGSL = `  let areaCount = min(frame.lightCounts.z, ${MAX_AREA_LIGHTS}u);
  for (var index = 0u; index < areaCount; index += 1u) {
${lightLinkSkipWgsl(AREA_FIRST_BIT)}    let lightNormal = frame.areaNormals[index].xyz;
    let widthAxis = frame.areaTangents[index].xyz;
    let heightAxis = cross(lightNormal, widthAxis);
    let halfSize = vec2<f32>(frame.areaNormals[index].w, frame.areaTangents[index].w) * 0.5;
    let fromCenter = input.worldPosition - frame.areaPositions[index].xyz;
    let closest = frame.areaPositions[index].xyz
      + widthAxis * clamp(dot(fromCenter, widthAxis), -halfSize.x, halfSize.x)
      + heightAxis * clamp(dot(fromCenter, heightAxis), -halfSize.y, halfSize.y);
    let offset = closest - input.worldPosition;
    let distanceSquared = dot(offset, offset);
    let toLight = offset * inverseSqrt(max(distanceSquared, 1e-12));
    let emission = max(dot(-toLight, lightNormal), 0.0);
    let area = 4.0 * halfSize.x * halfSize.y;
    let attenuation = emission / (distanceSquared + area / PI);
    var lightRadiance = frame.areaColors[index].rgb * frame.areaColors[index].w * attenuation * lightProfileGain(${MAX_SPOT_LIGHTS}u + index, emission);
    if (localShadows.viewportAndFlags.y > 0.5 && frame.areaPositions[index].w >= 0.0 && !shadowBlind) {
      lightRadiance *= softLocalShadow(i32(frame.areaPositions[index].w), input.worldPosition, normal, length(fromCenter), max(halfSize.x, halfSize.y), input.clipPosition.xy);
    }
    let areaTerm = illuminate(normal, viewDirection, toLight, lightRadiance, color, metallic, roughness, baseReflectance, grazingReflectance, directSpecularGain);
    radiance += areaTerm.radiance;
    blendSpecular += areaTerm.specular;
  }

`;

/** Copies the point, spot and area light lists of the lighting state into the frame floats, and their counts into the integer view. */
export function writeLocalLights(floats, uints, offsets, lighting, shadowEnabled) {
  uints[offsets.lightCounts] = lighting.pointCount;
  uints[offsets.lightCounts + 1] = lighting.spotCount;
  uints[offsets.lightCounts + 2] = lighting.areaCount;
  uints[offsets.lightCounts + 3] = shadowEnabled ? 1 : 0;
  if (lighting.pointCount > 0) {
    floats.set(lighting.positions.subarray(0, MAX_POINT_LIGHTS * 4), offsets.pointPositions);
    floats.set(lighting.colors.subarray(0, MAX_POINT_LIGHTS * 4), offsets.pointColors);
    floats.set(lighting.radii.subarray(0, MAX_POINT_LIGHTS), offsets.pointRadiiPacked);
  }
  if (lighting.spotCount > 0) {
    floats.set(lighting.spotPositions.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotPositions);
    floats.set(lighting.spotColors.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotColors);
    floats.set(lighting.spotDirections.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotDirections);
    floats.set(lighting.spotParameters.subarray(0, MAX_SPOT_LIGHTS * 4), offsets.spotParameters);
  }
  if (lighting.areaCount > 0) {
    floats.set(lighting.areaPositions.subarray(0, AREA_LIST_FLOATS), offsets.areaPositions);
    floats.set(lighting.areaColors.subarray(0, AREA_LIST_FLOATS), offsets.areaColors);
    floats.set(lighting.areaNormals.subarray(0, AREA_LIST_FLOATS), offsets.areaNormals);
    floats.set(lighting.areaTangents.subarray(0, AREA_LIST_FLOATS), offsets.areaTangents);
  }
}
