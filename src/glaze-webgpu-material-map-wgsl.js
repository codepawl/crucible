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
  box: vec4<f32>,
  height: vec4<f32>,
  // The detail normal map: scale x and y, then UV scale u and v. detailState holds its flag and roughness strength.
  detail: vec4<f32>,
  detailState: vec4<f32>,
  light: vec4<f32>,
};
@group(2) @binding(10) var<uniform> mapParameters: MapParameters;

struct MappedNormal {
  normal: vec3<f32>,
  variance: f32,
  spread: f32,
};

// Box projection (src/shaders.js, sampleBox): three lookups along the object axes, blended by the normal, so a surface needs no UVs.
// Swapping two axes makes the texture's V direction, and with it a grain, run along the chosen axis. The swap is its own inverse.
fn boxAxisSwap(value: vec3<f32>, axis: i32) -> vec3<f32> {
  if (axis == 0) {
    return value.yxz;
  }
  if (axis == 2) {
    return value.xzy;
  }
  return value;
}

fn boxWeights(direction: vec3<f32>) -> vec3<f32> {
  let weights = pow(abs(direction), vec3<f32>(8.0));
  return weights / max(weights.x + weights.y + weights.z, 1e-5);
}

fn sampleBox(source: texture_2d<f32>, sourceSampler: sampler, coordinates: vec3<f32>, weights: vec3<f32>) -> vec4<f32> {
  return textureSample(source, sourceSampler, coordinates.zy) * weights.x
    + textureSample(source, sourceSampler, coordinates.xz) * weights.y
    + textureSample(source, sourceSampler, coordinates.xy) * weights.z;
}

fn normalTexelSpread(texel: vec4<f32>) -> f32 {
  return select(texel.w * texel.w, 0.0, texel.w > 0.999);
}

fn normalTexelVariance(texel: vec4<f32>) -> f32 {
  let storedLength = clamp(length(texel.xyz * 2.0 - 1.0), 0.05, 1.0);
  return (1.0 - storedLength) / storedLength;
}

// The box-projected normal of src/shaders.js (boxMappedNormal): each projection's tangent-space sample is swizzled onto the
// object normal (a whiteout blend), the three are weighted like the colour lookups, then the instance normal matrix takes the
// result to world space. It keeps the side of the shading normal, so a back face flipped for double-sided drawing stays flipped.
fn boxMappedNormal(normal: vec3<f32>, texelX: vec4<f32>, texelY: vec4<f32>, texelZ: vec4<f32>, objectNormal: vec3<f32>, weights: vec3<f32>, normalMatrix: mat3x3<f32>, scale: vec2<f32>, axis: i32) -> MappedNormal {
  let variance = normalTexelVariance(texelX) * weights.x + normalTexelVariance(texelY) * weights.y + normalTexelVariance(texelZ) * weights.z;
  let spread = normalTexelSpread(texelX) * weights.x + normalTexelSpread(texelY) * weights.y + normalTexelSpread(texelZ) * weights.z;
  let sampleX = texelX.xyz * 2.0 - 1.0;
  let sampleY = texelY.xyz * 2.0 - 1.0;
  let sampleZ = texelZ.xyz * 2.0 - 1.0;
  let blendX = vec3<f32>(sampleX.xy * scale + objectNormal.zy, abs(sampleX.z) * objectNormal.x);
  let blendY = vec3<f32>(sampleY.xy * scale + objectNormal.xz, abs(sampleY.z) * objectNormal.y);
  let blendZ = vec3<f32>(sampleZ.xy * scale + objectNormal.xy, abs(sampleZ.z) * objectNormal.z);
  let blended = blendX.zyx * weights.x + blendY.xzy * weights.y + blendZ * weights.z;
  let world = normalMatrix * boxAxisSwap(blended, axis);
  let usable = dot(world, world) > 1e-12;
  let unit = select(normal, normalize(world), usable);
  return MappedNormal(select(unit, -unit, dot(unit, normal) < 0.0), variance, spread);
}

struct TangentFrame {
  tangent: vec3<f32>,
  bitangent: vec3<f32>,
  valid: bool,
};

// The frame of a glTF normal map, built from the screen derivatives of the position and the texture coordinates. Degenerate texture
// coordinates have no frame, and the geometric normal stays.
fn tangentFrame(normal: vec3<f32>, positionX: vec3<f32>, positionY: vec3<f32>, uvDeltaX: vec2<f32>, uvDeltaY: vec2<f32>) -> TangentFrame {
  let uvScale = max(max(abs(uvDeltaX.x), abs(uvDeltaX.y)), max(abs(uvDeltaY.x), abs(uvDeltaY.y)));
  if (uvScale == 0.0) {
    return TangentFrame(vec3<f32>(0.0), vec3<f32>(0.0), false);
  }
  let uvX = uvDeltaX / uvScale;
  let uvY = uvDeltaY / uvScale;
  let determinant = uvX.x * uvY.y - uvX.y * uvY.x;
  if (abs(determinant) < 1e-7) {
    return TangentFrame(vec3<f32>(0.0), vec3<f32>(0.0), false);
  }
  var tangent = (positionX * uvY.y - positionY * uvX.y) / determinant;
  let bitangentSource = (positionY * uvX.x - positionX * uvY.x) / determinant;
  tangent -= normal * dot(normal, tangent);
  let tangentScale = max(max(abs(tangent.x), abs(tangent.y)), abs(tangent.z));
  if (tangentScale == 0.0) {
    return TangentFrame(vec3<f32>(0.0), vec3<f32>(0.0), false);
  }
  tangent = normalize(tangent / tangentScale);
  let handedness = select(1.0, -1.0, dot(cross(normal, tangent), bitangentSource) < 0.0);
  return TangentFrame(tangent, normalize(cross(normal, tangent)) * handedness, true);
}

// A glTF normal map decoded in that frame. The texel alpha holds the baked spread of the normals its mip level averages; an unbaked
// texture (alpha 1) reads as spread 0.
fn mappedNormal(normal: vec3<f32>, texel: vec4<f32>, positionX: vec3<f32>, positionY: vec3<f32>, uvDeltaX: vec2<f32>, uvDeltaY: vec2<f32>, scale: vec2<f32>) -> MappedNormal {
  let frame = tangentFrame(normal, positionX, positionY, uvDeltaX, uvDeltaY);
  if (!frame.valid) {
    return MappedNormal(normal, 0.0, 0.0);
  }
  var sampled = texel.xyz * 2.0 - 1.0;
  let spread = normalTexelSpread(texel);
  let variance = normalTexelVariance(texel);
  sampled = vec3<f32>(sampled.xy * scale, sampled.z);
  let mapped = frame.tangent * sampled.x + frame.bitangent * sampled.y + normal * sampled.z;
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

// The box branch reads a uniform, so every textureSample in it stays in uniform control flow. The occlusion map reads UVs in
// both branches, as WebGL2 does.
// `read(map, sampler)` is the expression that reads a map at the pixel's own UV; the height variant reads at the shifted UV instead.
export function materialMapSamplesWgsl(read = (map, sampler) => `textureSample(${map}, ${sampler}, input.textureUv)`) {
  return `  let boxScale = mapParameters.box.x;
  let boxAxis = i32(round(mapParameters.box.y));
  let boxCoordinates = boxAxisSwap(input.boxPosition, boxAxis) * boxScale;
  let boxDirection = boxAxisSwap(normalize(input.boxNormal), boxAxis);
  let boxWeight = boxWeights(boxDirection);
  var sampledBase: vec4<f32>;
  var normalSample: vec4<f32>;
  var normalSampleY: vec4<f32>;
  var normalSampleZ: vec4<f32>;
  var metallicRoughnessSample: vec4<f32>;
  var emissiveSample: vec4<f32>;
  if (boxScale > 0.0) {
    sampledBase = sampleBox(baseMap, baseSampler, boxCoordinates, boxWeight);
    normalSample = textureSample(normalMap, normalSampler, boxCoordinates.zy);
    normalSampleY = textureSample(normalMap, normalSampler, boxCoordinates.xz);
    normalSampleZ = textureSample(normalMap, normalSampler, boxCoordinates.xy);
    metallicRoughnessSample = sampleBox(metallicRoughnessMap, metallicRoughnessSampler, boxCoordinates, boxWeight);
    emissiveSample = sampleBox(emissiveMap, emissiveSampler, boxCoordinates, boxWeight);
  } else {
    sampledBase = ${read('baseMap', 'baseSampler')};
    normalSample = ${read('normalMap', 'normalSampler')};
    metallicRoughnessSample = ${read('metallicRoughnessMap', 'metallicRoughnessSampler')};
    emissiveSample = ${read('emissiveMap', 'emissiveSampler')};
  }
  let occlusionSample = ${read('occlusionMap', 'occlusionSampler')};
`;
}

export const MATERIAL_MAP_SAMPLES_WGSL = materialMapSamplesWgsl();

const SECOND_UV = {
  baseMap: 'mapParameters.scales.w > 0.5',
  normalMap: 'mapParameters.flags.x > 1.5',
  metallicRoughnessMap: 'mapParameters.flags.y > 1.5',
  occlusionMap: 'mapParameters.flags.z > 1.5',
  emissiveMap: 'mapParameters.flags.w > 1.5',
};

export const SECOND_UV_SAMPLES_WGSL = materialMapSamplesWgsl((map, sampler) =>
  `textureSample(${map}, ${sampler}, select(input.textureUv, input.lightUv, ${SECOND_UV[map]}))`);

export function normalUvWgsl(block, secondUv, detail) {
  if (!secondUv) return block;
  // The primary map defines the frame when both maps contribute (src/detail-normal-shader.js).
  const useSecond = detail ? 'select(mapParameters.detailState.x, mapParameters.flags.x, mapParameters.flags.x > 0.5) > 1.5' : SECOND_UV.normalMap;
  return block.replaceAll('input.textureUv', 'select(input.textureUv, input.lightUv, ' + useSecond + ')');
}


export const MATERIAL_MAP_NO_NORMAL_WGSL = '  let normalVariance = 0.0;\n';

export const MATERIAL_MAP_NORMAL_WGSL = `  let positionDeltaX = dpdx(input.worldPosition);
  let positionDeltaY = dpdy(input.worldPosition);
  let uvDeltaX = dpdx(input.textureUv);
  let uvDeltaY = dpdy(input.textureUv);
  var normalVariance = 0.0;
  var normalSpread = 0.0;
  let usesNormalMap = mapParameters.flags.x > 0.5;
  if (usesNormalMap) {
    var mapped: MappedNormal;
    if (boxScale > 0.0) {
      let boxNormalMatrix = mat3x3<f32>(instance.normalColumn0.xyz, instance.normalColumn1.xyz, instance.normalColumn2.xyz);
      mapped = boxMappedNormal(normal, normalSample, normalSampleY, normalSampleZ, boxDirection, boxWeight, boxNormalMatrix, mapParameters.scales.xy, boxAxis);
    } else {
      mapped = mappedNormal(normal, normalSample, positionDeltaX, positionDeltaY, uvDeltaX, uvDeltaY, mapParameters.scales.xy);
    }
    normal = ensureValidReflection(geometricNormal, viewDirection, mapped.normal);
    normalVariance = mapped.variance;
    normalSpread = mapped.spread;
  }
`;

// WebGL2 clamps after the wear layers, so a worn pixel can start below the minimum roughness.
export function materialMapRoughnessWgsl(wear) {
  return `  if (mapParameters.flags.y > 0.5) {
    metallic *= metallicRoughnessSample.b;
    roughness = ${wear ? 'roughness * metallicRoughnessSample.g' : 'clamp(roughness * metallicRoughnessSample.g, 0.075, 1.0)'};
  }
`;
}

export const MATERIAL_MAP_ROUGHNESS_WGSL = materialMapRoughnessWgsl(false);

// Detail finer than a pixel lowers the direct and environment specular (the same fade as the WebGL2 shader, #3142).
export const MATERIAL_MAP_FADE_WGSL = `  normalMapSpecularFade = 1.0;
  if (usesNormalMap && specularAntiAliasing > 0.0) {
    let fadeVariance = specularAntiAliasing * (0.5 * (dot(normalDeltaX, normalDeltaX) + dot(normalDeltaY, normalDeltaY)) + ${SPREAD_GAIN}.0 * normalSpread);
    normalMapSpecularFade = 1.0 / (1.0 + ${FADE_STRENGTH}.0 * fadeVariance + pow(fadeVariance / ${FADE_KNEE}, 3.0));
  }
`;

export const MATERIAL_MAP_OCCLUSION_WGSL = `  if (mapParameters.flags.z > 0.5) {
    occlusion = mix(1.0, occlusionSample.r, mapParameters.scales.z);
  }
  if (usesNormalMap) {
    occlusion *= pow(0.5 + 0.5 * dot(normal, geometricNormal), 2.0);
  }
`;
