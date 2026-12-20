// WGSL of the tiled detail normal map (#4360), a port of src/detail-normal-shader.js. A second tangent-space normal, sampled at
// `detailUvScale` times the surface UVs, is blended into the primary normal with Reoriented Normal Mapping, or stands alone when the
// material has no normalMap. Its slope also adds micro-roughness. The variants of the opaque shader that draw a detail map swap their
// normal block and add a roughness step; the others do not contain any of this.

/** Bindings of group 2 after the five maps (0 to 9) and their parameters (10); 11 and 12 belong to the height map. */
export const DETAIL_TEXTURE_BINDING = 13;
export const DETAIL_SAMPLER_BINDING = 14;
/** The lowest roughness the micro-roughness step writes (DETAIL_ROUGHNESS_MIN of src/detail-normal-shader.js). */
const DETAIL_ROUGHNESS_FLOOR = '0.04';

export const DETAIL_BINDINGS_WGSL = `@group(2) @binding(${DETAIL_TEXTURE_BINDING}) var detailNormalMap: texture_2d<f32>;
@group(2) @binding(${DETAIL_SAMPLER_BINDING}) var detailSampler: sampler;

struct DetailMappedNormal {
  normal: vec3<f32>,
  variance: f32,
  spread: f32,
  roughnessDelta: f32,
};

fn reorientNormal(baseNormal: vec3<f32>, detailNormal: vec3<f32>) -> vec3<f32> {
  var reorientedBase = baseNormal + vec3<f32>(0.0, 0.0, 1.0);
  reorientedBase.z = max(reorientedBase.z, 1e-4);
  let reorientedDetail = detailNormal * vec3<f32>(-1.0, -1.0, 1.0);
  let blended = reorientedBase * dot(reorientedBase, reorientedDetail) - reorientedDetail * reorientedBase.z;
  return select(baseNormal, normalize(blended), dot(blended, blended) > 1e-12);
}

// The primary map and the detail map share one tangent frame. A material with no normalMap starts from the flat normal, which the
// blend turns into the detail normal itself, so the two cases take the same path as the WebGL2 shader. With no detail flag the detail terms are neutral, because an empty upload reads as white.
fn detailMappedNormal(normal: vec3<f32>, texel: vec4<f32>, hasPrimary: bool, hasDetail: bool, detailTexel: vec4<f32>, frame: TangentFrame, scale: vec2<f32>, detailScale: vec2<f32>) -> DetailMappedNormal {
  if (!frame.valid) {
    return DetailMappedNormal(normal, 0.0, 0.0, 0.0);
  }
  var primary = vec3<f32>(0.0, 0.0, 1.0);
  var variance = 0.0;
  var spread = 0.0;
  if (hasPrimary) {
    let stored = texel.xyz * 2.0 - 1.0;
    primary = vec3<f32>(stored.xy * scale, stored.z);
    variance = normalTexelVariance(texel);
    spread = normalTexelSpread(texel);
  }
  let detailStored = detailTexel.xyz * 2.0 - 1.0;
  let detailSampled = vec3<f32>(detailStored.xy * detailScale, detailStored.z);
  let detailNormal = select(vec3<f32>(0.0, 0.0, 1.0), normalize(detailSampled), hasDetail && dot(detailSampled, detailSampled) > 1e-12);
  let detailVariance = select(0.0, normalTexelVariance(detailTexel), hasDetail);
  let detailSpread = select(0.0, normalTexelSpread(detailTexel), hasDetail);
  var blended = detailNormal;
  if (hasPrimary) {
    variance += detailVariance;
    spread = max(spread, detailSpread);
    let primaryUnit = select(vec3<f32>(0.0, 0.0, 1.0), normalize(primary), dot(primary, primary) > 1e-12);
    blended = reorientNormal(primaryUnit, detailNormal);
  } else {
    variance = detailVariance;
    spread = detailSpread;
  }
  let mapped = frame.tangent * blended.x + frame.bitangent * blended.y + normal * blended.z;
  let usable = dot(mapped, mapped) > 1e-12;
  return DetailMappedNormal(select(normal, normalize(mapped), usable), variance, spread, clamp(length(detailNormal.xy), 0.0, 1.0));
}
`;

// With a height map the maps are read at the shifted UV with the gradients of the unshifted one, and so is the detail map (src/detail-normal-shader.js, parallaxed).
export function detailSampleWgsl(parallaxed, secondUv) {
  const uv = secondUv ? 'select(input.textureUv, input.lightUv, mapParameters.detailState.x > 1.5)' : 'input.textureUv';
  if (!parallaxed) return '  let detailSample = textureSample(detailNormalMap, detailSampler, ' + uv + ' * mapParameters.detail.zw);\n';
  return '  let detailSample = textureSampleGrad(detailNormalMap, detailSampler, shiftedUv * mapParameters.detail.zw, textureGradientX * mapParameters.detail.zw, textureGradientY * mapParameters.detail.zw);\n';
}

// The same block as MATERIAL_MAP_NORMAL_WGSL with the detail blend. A box-mapped material is refused with a detail map, so no box branch.
export function detailNormalWgsl(tangents) {
  const derived = 'tangentFrame(normal, positionDeltaX, positionDeltaY, uvDeltaX, uvDeltaY)';
  const frame = tangents ? `var frame = suppliedFrame(normal, input.worldNormal, input.worldTangent);
    if (!frame.valid) {
      frame = ${derived};
    }` : `let frame = ${derived};`;
  return `  let positionDeltaX = dpdx(input.worldPosition);
  let positionDeltaY = dpdy(input.worldPosition);
  let uvDeltaX = dpdx(input.textureUv);
  let uvDeltaY = dpdy(input.textureUv);
  var normalVariance = 0.0;
  var normalSpread = 0.0;
  var detailRoughnessDelta = 0.0;
  let hasPrimaryNormal = mapParameters.flags.x > 0.5;
  let hasDetailNormal = mapParameters.detailState.x > 0.5;
  let usesNormalMap = hasPrimaryNormal || hasDetailNormal;
  if (usesNormalMap) {
    ${frame}
    let detailed = detailMappedNormal(normal, normalSample, hasPrimaryNormal, hasDetailNormal, detailSample, frame, mapParameters.scales.xy, mapParameters.detail.xy);
    normal = ensureValidReflection(geometricNormal, viewDirection, detailed.normal);
    normalVariance = detailed.variance;
    normalSpread = detailed.spread;
    detailRoughnessDelta = detailed.roughnessDelta;
  }
`;
}

// The WebGL2 shader adds the micro-roughness after the specular widening, so this goes right after it.
export const DETAIL_ROUGHNESS_WGSL = `  if (hasDetailNormal && mapParameters.detailState.y > 0.0) {
    roughness = clamp(roughness + mapParameters.detailState.y * detailRoughnessDelta, ${DETAIL_ROUGHNESS_FLOOR}, 1.0);
  }
`;
