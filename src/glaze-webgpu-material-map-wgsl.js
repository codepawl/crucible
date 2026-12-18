// WGSL pieces of the material texture maps (#4360), spliced into the opaque shader of src/glaze-webgpu-shaders.js. They port the
// WebGL2 fragment code of src/shaders.js: the screen-derivative tangent frame, the Toksvig variance and spread of a normal map,
// ensureValidReflection, the metallic-roughness channels (G roughness, B metal), the occlusion channel (R) and the emissive colour.
// The textures are sampled at the top of the fragment function, where control flow is uniform, and the per-material flags and
// scales come from one uniform buffer (src/glaze-webgpu-material-maps.js, packMaterialMapParameters).

const SPREAD_GAIN = 100;
const FADE_STRENGTH = 32;
const FADE_KNEE = 0.05;

export const MATERIAL_MAP_BINDINGS_WGSL = `@group(2) @binding(0) var baseMap: texture_2d<f32>;
@group(2) @binding(1) var baseSampler: sampler;
@group(2) @binding(2) var normalMap: texture_2d<f32>;
@group(2) @binding(3) var normalSampler: sampler;
@group(2) @binding(4) var metallicRoughnessMap: texture_2d<f32>;
@group(2) @binding(5) var metallicRoughnessSampler: sampler;
@group(2) @binding(6) var occlusionMap: texture_2d<f32>;
@group(2) @binding(7) var occlusionSampler: sampler;
@group(2) @binding(8) var emissiveMap: texture_2d<f32>;
@group(2) @binding(9) var emissiveSampler: sampler;
struct MapParameters {
  scales: vec4<f32>,
  flags: vec4<f32>,
};
@group(2) @binding(10) var<uniform> mapParameters: MapParameters;

struct MappedNormal {
  normal: vec3<f32>,
  variance: f32,
  spread: f32,
};

// A glTF normal map decoded in a frame built from the screen derivatives of the position and the texture coordinates. The texel
// alpha holds the baked spread of the normals its mip level averages; an unbaked texture (alpha 1) reads as spread 0.
fn mappedNormal(normal: vec3<f32>, texel: vec4<f32>, positionX: vec3<f32>, positionY: vec3<f32>, uvDeltaX: vec2<f32>, uvDeltaY: vec2<f32>, scale: vec2<f32>) -> MappedNormal {
  let uvScale = max(max(abs(uvDeltaX.x), abs(uvDeltaX.y)), max(abs(uvDeltaY.x), abs(uvDeltaY.y)));
  if (uvScale == 0.0) {
    return MappedNormal(normal, 0.0, 0.0);
  }
  let uvX = uvDeltaX / uvScale;
  let uvY = uvDeltaY / uvScale;
  let determinant = uvX.x * uvY.y - uvX.y * uvY.x;
  if (abs(determinant) < 1e-7) {
    return MappedNormal(normal, 0.0, 0.0);
  }
  var tangent = (positionX * uvY.y - positionY * uvX.y) / determinant;
  let bitangentSource = (positionY * uvX.x - positionX * uvY.x) / determinant;
  tangent -= normal * dot(normal, tangent);
  let tangentScale = max(max(abs(tangent.x), abs(tangent.y)), abs(tangent.z));
  if (tangentScale == 0.0) {
    return MappedNormal(normal, 0.0, 0.0);
  }
  tangent = normalize(tangent / tangentScale);
  let handedness = select(1.0, -1.0, dot(cross(normal, tangent), bitangentSource) < 0.0);
  let bitangent = normalize(cross(normal, tangent)) * handedness;
  var sampled = texel.xyz * 2.0 - 1.0;
  let spread = select(texel.w * texel.w, 0.0, texel.w > 0.999);
  let storedLength = clamp(length(sampled), 0.05, 1.0);
  let variance = (1.0 - storedLength) / storedLength;
  sampled = vec3<f32>(sampled.xy * scale, sampled.z);
  let mapped = tangent * sampled.x + bitangent * sampled.y + normal * sampled.z;
  let usable = dot(mapped, mapped) > 1e-12;
  return MappedNormal(select(normal, normalize(mapped), usable), variance, spread);
}

// A mapped normal can turn the reflected view ray below the geometric surface. The normal bends toward the geometric one until the
// reflection just clears it (Cycles' ensure_valid_reflection); a normal that already reflects above the surface comes back unchanged.
fn ensureValidReflection(geometricNormal: vec3<f32>, viewDirection: vec3<f32>, mappedValue: vec3<f32>) -> vec3<f32> {
  let geometricView = dot(geometricNormal, viewDirection);
  if (geometricView <= 0.0) {
    let grazingNormal = geometricNormal - geometricView * viewDirection;
    return select(viewDirection, normalize(grazingNormal), dot(grazingNormal, grazingNormal) > 1e-12);
  }
  var normal = mappedValue;
  let normalHeight = dot(normal, geometricNormal);
  if (normalHeight < 0.0) {
    normal -= 2.0 * normalHeight * geometricNormal;
  }
  let reflected = 2.0 * dot(normal, viewDirection) * normal - viewDirection;
  let threshold = min(0.9 * dot(geometricNormal, viewDirection), 0.01);
  if (dot(geometricNormal, reflected) >= threshold) {
    return normal;
  }
  let tangentPart = normal - dot(normal, geometricNormal) * geometricNormal;
  if (dot(tangentPart, tangentPart) < 1e-12) {
    return normal;
  }
  let axisX = normalize(tangentPart);
  let viewX = dot(viewDirection, axisX);
  let viewZ = dot(viewDirection, geometricNormal);
  let lengthSquared = viewX * viewX + viewZ * viewZ;
  let root = sqrt(max(viewX * viewX * (lengthSquared - threshold * threshold), 0.0));
  let offset = viewZ * threshold + lengthSquared;
  let firstZ2 = 0.5 * (root + offset) / lengthSquared;
  let secondZ2 = 0.5 * (offset - root) / lengthSquared;
  let firstValid = firstZ2 > 1e-5 && firstZ2 <= 1.00001;
  let secondValid = secondZ2 > 1e-5 && secondZ2 <= 1.00001;
  if (!firstValid && !secondValid) {
    return geometricNormal;
  }
  let first = vec2<f32>(sqrt(max(1.0 - firstZ2, 0.0)), sqrt(firstZ2));
  let second = vec2<f32>(sqrt(max(1.0 - secondZ2, 0.0)), sqrt(secondZ2));
  var bent = select(second, first, firstValid);
  if (firstValid && secondValid) {
    let firstHeight = 2.0 * dot(first, vec2<f32>(viewX, viewZ)) * first.y - viewZ;
    let secondHeight = 2.0 * dot(second, vec2<f32>(viewX, viewZ)) * second.y - viewZ;
    let firstClears = firstHeight >= 1e-5;
    let secondClears = secondHeight >= 1e-5;
    if (firstClears && secondClears) {
      bent = select(second, first, firstHeight < secondHeight);
    } else {
      bent = select(second, first, firstHeight > secondHeight);
    }
  }
  return normalize(axisX * bent.x + geometricNormal * bent.y);
}
`;

export const MATERIAL_MAP_SAMPLES_WGSL = `  let sampledBase = textureSample(baseMap, baseSampler, input.textureUv);
  let normalSample = textureSample(normalMap, normalSampler, input.textureUv);
  let metallicRoughnessSample = textureSample(metallicRoughnessMap, metallicRoughnessSampler, input.textureUv);
  let occlusionSample = textureSample(occlusionMap, occlusionSampler, input.textureUv);
  let emissiveSample = textureSample(emissiveMap, emissiveSampler, input.textureUv);
`;

export const MATERIAL_MAP_NO_NORMAL_WGSL = '  let normalVariance = 0.0;\n';

export const MATERIAL_MAP_NORMAL_WGSL = `  let positionDeltaX = dpdx(input.worldPosition);
  let positionDeltaY = dpdy(input.worldPosition);
  let uvDeltaX = dpdx(input.textureUv);
  let uvDeltaY = dpdy(input.textureUv);
  var normalVariance = 0.0;
  var normalSpread = 0.0;
  if (mapParameters.flags.x > 0.5) {
    let mapped = mappedNormal(normal, normalSample, positionDeltaX, positionDeltaY, uvDeltaX, uvDeltaY, mapParameters.scales.xy);
    normal = ensureValidReflection(geometricNormal, viewDirection, mapped.normal);
    normalVariance = mapped.variance;
    normalSpread = mapped.spread;
  }
`;

export const MATERIAL_MAP_ROUGHNESS_WGSL = `  if (mapParameters.flags.y > 0.5) {
    metallic *= metallicRoughnessSample.b;
    roughness = clamp(roughness * metallicRoughnessSample.g, 0.075, 1.0);
  }
`;

// Detail finer than a pixel lowers the direct and environment specular (the same fade as the WebGL2 shader, #3142).
export const MATERIAL_MAP_FADE_WGSL = `  normalMapSpecularFade = 1.0;
  if (mapParameters.flags.x > 0.5 && specularAntiAliasing > 0.0) {
    let fadeVariance = specularAntiAliasing * (0.5 * (dot(normalDeltaX, normalDeltaX) + dot(normalDeltaY, normalDeltaY)) + ${SPREAD_GAIN}.0 * normalSpread);
    normalMapSpecularFade = 1.0 / (1.0 + ${FADE_STRENGTH}.0 * fadeVariance + pow(fadeVariance / ${FADE_KNEE}, 3.0));
  }
`;

export const MATERIAL_MAP_OCCLUSION_WGSL = `  if (mapParameters.flags.z > 0.5) {
    occlusion = mix(1.0, occlusionSample.r, mapParameters.scales.z);
  }
  if (mapParameters.flags.x > 0.5) {
    occlusion *= pow(0.5 + 0.5 * dot(normal, geometricNormal), 2.0);
  }
`;
