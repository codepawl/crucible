// Material tags (`armor`, `hair`, `fire`, `smoke`), `retro` (PS1 vertex snap and affine UVs), `inspection`,
// `explosionProgress` and `part.assembly` on the WebGPU Glaze renderer (#4363). Mirrors src/hair-shader.js,
// src/retro-shader.js, src/world-material-shader.js (fire/smoke), src/assembly.js and src/shaders.js.

import { MAX_POINT_LIGHTS } from './light-limits.js';
import { writeWindAndLoopUniforms } from './glaze-webgpu-foliage.js';

export const HAIR_TAG_CODE = 14;
export const DEFAULT_ARMOR_COLOR = Object.freeze([0.53, 0.39, 0.24]);
export const DEFAULT_ARMOR_SURFACE = Object.freeze([0.88, 0.32]);
export const TAG_UNIFORM_FLOATS = 12;

const RETRO_MIN_SNAP = 16;
const RETRO_MAX_SNAP = 4096;

function isFiniteVector3(value) {
  return Array.isArray(value) || ArrayBuffer.isView(value)
    ? value.length === 3 && Number.isFinite(value[0]) && Number.isFinite(value[1]) && Number.isFinite(value[2])
    : false;
}

/** True when `value` matches normalizeMaterialRetro in src/retro-shader.js. */
export function isValidRetro(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  for (const key of keys) {
    if (key !== 'vertexSnap' && key !== 'affineUV') return false;
  }
  const hasSnap = value.vertexSnap !== undefined;
  const hasAffine = value.affineUV !== undefined;
  if (!hasSnap && !hasAffine) return false;
  if (hasSnap) {
    const snap = value.vertexSnap;
    if (!Array.isArray(snap) || snap.length !== 2 || !snap.every(cells => Number.isInteger(cells) && cells >= RETRO_MIN_SNAP && cells <= RETRO_MAX_SNAP)) {
      return false;
    }
  }
  if (hasAffine && typeof value.affineUV !== 'boolean') return false;
  if (!hasSnap && value.affineUV !== true) return false;
  return true;
}

/** 0 = normal, 1 = vertexSnap only, 2 = affineUV (with or without vertexSnap). */
export function retroModeOf(material) {
  const retro = material?.retro;
  if (!retro) return 0;
  return retro.affineUV ? 2 : 1;
}

/** Batch key fragment for material.retro, matching WebGL2's batch split. */
export function retroKeyOf(material) {
  const retro = material?.retro;
  if (!retro) return '';
  const snap = retro.vertexSnap;
  return `${snap ? `${snap[0]}x${snap[1]}` : ''}:${retro.affineUV ? 1 : 0}`;
}

/** True when `value` carries valid finite 3D assembly offset vectors (or omits them). */
export function isValidAssembly(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.offset !== undefined && !isFiniteVector3(value.offset)) return false;
  if (value.detailOffset !== undefined && !isFiniteVector3(value.detailOffset)) return false;
  return true;
}

/** Refusal string for part.assembly combinations WebGL2 throws on, or null when WebGPU draws it. */
export function assemblyRefusal(part) {
  if (!part?.assembly) return null;
  if (!isValidAssembly(part.assembly)) return 'assembly needs finite offset and detailOffset vectors (#4363)';
  if (part.lods?.length || part.shadowLods?.length) return 'assembly with lods or shadowLods requires WebGL2 (#4363)';
  return null;
}

/** Writes armor, inspection, explosion, assembly, wind and loop uniforms into the frame uniform block. */
export function writeTagAndDeformUniforms(floats, offsets, frame, environment, assemblyAmount, renderer = null) {
  const armorColor = frame.armorColor ?? DEFAULT_ARMOR_COLOR;
  const armorSurface = frame.armorSurface ?? DEFAULT_ARMOR_SURFACE;
  const explosionCenter = environment.explosionCenter ?? [0, 0, 0];
  floats[offsets.armorColorAndInspection] = armorColor[0];
  floats[offsets.armorColorAndInspection + 1] = armorColor[1];
  floats[offsets.armorColorAndInspection + 2] = armorColor[2];
  floats[offsets.armorColorAndInspection + 3] = frame.inspection ? 1 : 0;

  floats[offsets.armorSurfaceAndDeform] = armorSurface[0];
  floats[offsets.armorSurfaceAndDeform + 1] = armorSurface[1];
  floats[offsets.armorSurfaceAndDeform + 2] = frame.explosionProgress ?? 1;
  floats[offsets.armorSurfaceAndDeform + 3] = assemblyAmount;

  floats[offsets.explosionCenter] = explosionCenter[0];
  floats[offsets.explosionCenter + 1] = explosionCenter[1];
  floats[offsets.explosionCenter + 2] = explosionCenter[2];
  writeWindAndLoopUniforms(floats, offsets, frame, renderer);
}

export const TAG_UNIFORMS_STRUCT_WGSL = `  armorColorAndInspection: vec4<f32>,
  armorSurfaceAndDeform: vec4<f32>,
  explosionCenter: vec4<f32>,
`;

export const ASSEMBLY_VERTEX_WGSL = `  let assemblyAmount = frame.armorSurfaceAndDeform.w;
  let assembledWorld = select(
    rawWorld,
    vec4<f32>(rawWorld.xyz + instance.assemblyOffset.xyz * assemblyAmount + instance.assemblyDetailOffset.xyz * smoothstep(0.3, 1.0, assemblyAmount), rawWorld.w),
    assemblyAmount > 0.0,
  );
`;

export const EXPLOSION_VERTEX_WGSL = `  let instanceTag = instance.surfaceAndFlags.z;
  let explodedWorld = select(
    assembledWorld,
    vec4<f32>(mix(frame.explosionCenter.xyz, assembledWorld.xyz, 0.03 + frame.armorSurfaceAndDeform.z * 0.97), assembledWorld.w),
    instanceTag > 7.5 && instanceTag < 9.5,
  );
`;

/** World position binding plus assembly and explosion deformations; keeps `var world = ...` for water batches. */
export function worldDeformVertexWgsl(modelExpr, mutable, windExpr = '') {
  if (mutable) {
    return `  var world = ${modelExpr};
  let assemblyAmount = frame.armorSurfaceAndDeform.w;
  world = select(
    world,
    vec4<f32>(world.xyz + instance.assemblyOffset.xyz * assemblyAmount + instance.assemblyDetailOffset.xyz * smoothstep(0.3, 1.0, assemblyAmount), world.w),
    assemblyAmount > 0.0,
  );
  let instanceTag = instance.surfaceAndFlags.z;
  world = select(
    world,
    vec4<f32>(mix(frame.explosionCenter.xyz, world.xyz, 0.03 + frame.armorSurfaceAndDeform.z * 0.97), world.w),
    instanceTag > 7.5 && instanceTag < 9.5,
  );
`;
  }
  const finalWorld = windExpr ? `vec4<f32>(explodedWorld.xyz + ${windExpr}, explodedWorld.w)` : 'explodedWorld';
  return `  let rawWorld = ${modelExpr};
${ASSEMBLY_VERTEX_WGSL}${EXPLOSION_VERTEX_WGSL}  let world = ${finalWorld};
`;
}

export const RETRO_VERTEX_SNAP_WGSL = `  let retroSnap = vec2<f32>(instance.assemblyOffset.w, instance.assemblyDetailOffset.w);
  if (retroSnap.x > 0.0 && clipPosition.w > 0.0) {
    let halfCells = retroSnap * 0.5;
    clipPosition = vec4<f32>(round(clipPosition.xy / clipPosition.w * halfCells) / halfCells * clipPosition.w, clipPosition.zw);
  }
`;

export const FIRE_SMOKE_FRAGMENT_WGSL = `  if (tag > 7.5 && tag < 8.5) {
    let turbulence = sin(input.worldPosition.x * 3.0 + frame.skyTopAndTime.w * 4.0) * sin(input.worldPosition.y * 4.2 - frame.skyTopAndTime.w * 3.0) * sin(input.worldPosition.z * 3.7);
    let heat = pow(clamp(0.55 + turbulence * 0.5 - frame.armorSurfaceAndDeform.z * 0.12, 0.0, 1.0), 3.0);
    radiance = mix(vec3<f32>(0.22, 0.003, 0.0002), vec3<f32>(8.0, 2.8, 0.15), heat) * max(0.2, instance.surfaceAndFlags.y * 0.10);
  }
  if (tag > 8.5 && tag < 9.5) {
    let turbulence = sin(input.worldPosition.x * 2.0 + frame.skyTopAndTime.w) * sin(input.worldPosition.y * 3.3 - frame.skyTopAndTime.w * 0.6);
    radiance = color * (0.22 + turbulence * 0.12) + vec3<f32>(0.35, 0.05, 0.005) * max(0.0, 1.0 - frame.armorSurfaceAndDeform.z) * max(0.0, -normal.y);
  }
`;

/** WGSL port of src/hair-shader.js (Kajiya-Kay diffuse + Scheuermann R/TRT specular + TT backlit transmission). */
export function hairFunctionsWgsl(cascaded) {
  const shadowCall = cascaded
    ? 'cascadeVisibility(worldPosition, across, fragmentPosition)'
    : 'shadowVisibility(worldPosition, across, shadowBlind)';
  return `
fn strandSpecular(tangent: vec3<f32>, halfway: vec3<f32>, exponent: f32) -> f32 {
  let along = dot(tangent, halfway);
  let sine = sqrt(max(1.0 - along * along, 0.0));
  return pow(sine, exponent) * smoothstep(-1.0, 0.0, along);
}

fn hairLight(tangent: vec3<f32>, across: vec3<f32>, viewDirection: vec3<f32>, toLight: vec3<f32>, lightRadiance: vec3<f32>, color: vec3<f32>, roughness: f32) -> vec3<f32> {
  let tangentLight = dot(tangent, toLight);
  let facing = clamp(dot(across, toLight) * 0.5 + 0.5, 0.0, 1.0);
  let diffuse = sqrt(max(1.0 - tangentLight * tangentLight, 0.0)) * mix(0.35, 1.0, facing);
  let halfway = normalize(toLight + viewDirection);
  let lobeWidth = max(roughness * roughness, 0.04);
  let exponentR = 1.0 / (lobeWidth * lobeWidth);
  let exponentTRT = exponentR * 0.3;
  let specularR = strandSpecular(normalize(tangent - across * 0.08), halfway, exponentR) * sqrt(exponentR / (2.0 * PI));
  let specularTRT = strandSpecular(normalize(tangent + across * 0.14), halfway, exponentTRT) * sqrt(exponentTRT / (2.0 * PI));
  let specular = vec3<f32>(0.0115) * specularR + color * 0.07 * specularTRT;
  let backlit = pow(clamp(dot(-viewDirection, toLight), 0.0, 1.0), 5.0);
  let transmission = sqrt(color) * color * backlit * 0.9;
  return (color / PI * diffuse + specular * facing + transmission) * lightRadiance;
}

fn hairRadiance(worldPosition: vec3<f32>, worldNormal: vec3<f32>, color: vec3<f32>, roughness: f32, shadowBlind: bool, fragmentPosition: vec2<f32>) -> vec3<f32> {
  let tangent = normalize(worldNormal);
  let viewDirection = normalize(frame.eyeAndExposure.xyz - worldPosition);
  let rawAcross = viewDirection - tangent * dot(viewDirection, tangent);
  let across = select(vec3<f32>(0.0, 1.0, 0.0), normalize(rawAcross), dot(rawAcross, rawAcross) > 1e-8);
  let toLight = normalize(frame.lightDirectionAndBias.xyz);
  let visibility = select(${shadowCall}, 1.0, shadowBlind || frame.lightCounts.w == 0u);
  var radiance = hairLight(tangent, across, viewDirection, toLight, frame.keyColorAndFill.xyz * visibility, color, roughness);
  let fillIntensity = frame.keyColorAndFill.w;
  let worldMode = frame.ambientAndWorld.y;
  let daylight = frame.ambientAndWorld.z;
  if (fillIntensity > 0.0) {
    let fill0 = mix(frame.fillColor0.xyz, vec3<f32>(0.12, 0.17, 0.20) * daylight, worldMode) * fillIntensity;
    let fill1 = frame.fillColor1.xyz * mix(1.0, 0.25 * daylight, worldMode) * fillIntensity;
    radiance += hairLight(tangent, across, viewDirection, normalize(vec3<f32>(4.0, 2.0, -3.0)), fill0, color, roughness);
    radiance += hairLight(tangent, across, viewDirection, normalize(vec3<f32>(1.0, 2.0, 5.0)), fill1, color, roughness);
  }
  let pointCount = min(frame.lightCounts.x, ${MAX_POINT_LIGHTS}u);
  for (var index = 0u; index < pointCount; index += 1u) {
    let offset = frame.pointPositions[index].xyz - worldPosition;
    let distanceSquared = dot(offset, offset);
    if (distanceSquared < 1e-12 || frame.pointColors[index].w == 0.0) {
      continue;
    }
    let attenuation = localAttenuation(distanceSquared, frame.pointPositions[index].w, pointLightRadiusAt(index));
    radiance += hairLight(tangent, across, viewDirection, offset * inverseSqrt(distanceSquared), frame.pointColors[index].rgb * frame.pointColors[index].w * attenuation, color, roughness);
  }
  let environmentEnabled = frame.hdrAndEnvironment.y > 0.5;
  let fallbackAmbient = mix(vec3<f32>(0.16, 0.20, 0.22), vec3<f32>(0.19, 0.25, 0.30) * max(daylight, 0.08), worldMode);
  let ambientLight = select(fallbackAmbient, environmentDiffuse(across) + frame.ambientSkyAndMix.xyz * 0.5, environmentEnabled);
  return radiance + color * ambientLight * frame.ambientAndWorld.x;
}
`;
}

export const HAIR_BRANCH_WGSL = `  if (tag > ${HAIR_TAG_CODE - 0.5} && tag < ${HAIR_TAG_CODE + 0.5}) {
    let hairColor = displayRadiance(hairRadiance(input.worldPosition, input.worldNormal, color, roughness, shadowBlind, input.clipPosition.xy) + emission, exposure, hdrEnabled);
    return blendedOutput(hairColor, hairColor, alpha, clamp(textureAlpha, 0.0, 1.0), alphaMode);
  }
`;
