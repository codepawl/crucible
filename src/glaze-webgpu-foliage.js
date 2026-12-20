// Foliage, grass and impostor material tags, wind sway (`windScale`, `frame.wind`) and seamless loops (`frame.loop`)
// on the WebGPU Glaze renderer (#4363). Mirrors src/impostor-shader.js, src/leaf-transmission.js,
// src/world-material-shader.js (foliage/grass/wind), src/seamless-loop.js and src/post.js (sky cloud loop).

import { loopSecondsOf } from './seamless-loop.js';

export const FOLIAGE_TAG_CODE = 4;
export const GRASS_TAG_CODE = 7;
export const IMPOSTOR_TAG_CODE = 13;
export const IMPOSTOR_FRAMES = 8;
export const SWAY_REACH_PER_STRENGTH = 0.56;
export const DEFAULT_WIND_STRENGTH = 0.3;
export const FOLIAGE_UNIFORM_FLOATS = 4;

export const FOLIAGE_SHADOW_BIAS_SCALE = 8;
export const FOLIAGE_SUN_SPECULAR_SCALE = 0.08;
export const FOLIAGE_MIN_SKY_VISIBILITY = 0.4;

const WORLD_MATERIAL_TAGS = new Set(['water', 'foliage', 'grass', 'terrain', 'fire', 'smoke']);

/** True when any part in `parts` enables WebGL2's WORLD_MATERIAL_FEATURES (worldSurface/worldLight). */
export function sceneHasWorldMaterials(parts) {
  return Array.isArray(parts) && parts.some(part => WORLD_MATERIAL_TAGS.has(part?.material?.tag) || (part?.material?.moss ?? 0) > 0 || Boolean(part?.material?.splat));
}

/** 0 = standard, 1 = grass, 2 = foliage, 3 = standalone impostor, 4 = impostor with worldMaterials in scene. */
export function canopyModeOf(material, hasWorldMaterials = false) {
  const tag = material?.tag;
  if (tag === 'grass') return 1;
  if (tag === 'foliage') return 2;
  if (tag === 'impostor') return hasWorldMaterials ? 4 : 3;
  return 0;
}

/** True when `tag` sways with wind (foliage or grass). */
export function isSwayingTag(tag) {
  return tag === 'foliage' || tag === 'grass';
}

/** True when `value` is a finite wind strength or scale number. */
export function isValidWindNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** True when `value` passes loopSecondsOf validation in src/seamless-loop.js. */
export function isValidLoop(value) {
  if (value === undefined || value === null) return true;
  try {
    loopSecondsOf({ loop: value });
    return true;
  } catch {
    return false;
  }
}

/** Returns (-1, -1) UV filler when a swaying mesh omits UVs, matching WebGL2's setConstantAttribute(13, -1, -1). */
export function foliageNoUvData(geometry, vertexCount) {
  if (geometry.uvs) return null;
  const filled = new Float32Array(vertexCount * 2);
  filled.fill(-1);
  return filled;
}

/** Replaces missing UVs on swaying foliage/grass levels with (-1, -1) buffers without mutating shared GPU geometry records. */
export function attachFoliageUvs(renderer, geometries, levels, createBuffer, vertexUsage) {
  let bytes = 0;
  const patched = levels.map((level, index) => {
    const geometry = geometries[index];
    if (geometry.uvs) return level;
    if (!level.noUvBuffer) {
      const filled = foliageNoUvData(geometry, Math.floor(geometry.positions.length / 3));
      level.noUvBuffer = createBuffer(renderer.device, filled, vertexUsage, 'glaze-webgpu-no-uv');
      renderer.gpuBuffers.push(level.noUvBuffer);
      bytes += filled.byteLength;
    }
    return { ...level, uvBuffer: level.noUvBuffer };
  });
  return { levels: patched, uvBuffer: patched[0].uvBuffer, bytes };
}

/** Builds batch canopy fields (`canopy`, `swayReach`, and patched `levels`/`uvBuffer` for UV-less swaying meshes). */
export function canopyBatchState(renderer, material, geometries, levels, createBuffer, vertexUsage) {
  const canopy = canopyModeOf(material, sceneHasWorldMaterials(renderer.sceneParts));
  if (canopy === 0) return { canopy: 0, swayReach: 0, levels, bytes: 0 };
  if (canopy >= 3) return { canopy, swayReach: 0, levels, bytes: 0 };
  const patched = attachFoliageUvs(renderer, geometries, levels, createBuffer, vertexUsage);
  return { canopy, swayReach: SWAY_REACH_PER_STRENGTH, levels: patched.levels, uvBuffer: patched.uvBuffer, bytes: patched.bytes };
}

/** Updates renderer.windState and marks shadows dirty when swaying shadow casters move. */
export function syncWindState(renderer, frame) {
  const next = {
    time: frame.time ?? 0,
    strength: frame.wind ?? DEFAULT_WIND_STRENGTH,
    loopSeconds: loopSecondsOf(frame, 'wind'),
    heading: renderer.windHeading ?? 0,
  };
  const previous = renderer.windState;
  renderer.windState = next;
  if (previous && previous.time === next.time && previous.strength === next.strength
    && previous.loopSeconds === next.loopSeconds && previous.heading === next.heading) {
    return false;
  }
  const hasSwayingCasters = renderer.batches?.some(batch => batch.castShadow && batch.canopy > 0) ?? false;
  if (hasSwayingCasters) renderer.shadowsDirty = true;
  return hasSwayingCasters;
}

/** Writes wind strength, seamless loop periods (wind, water, sky) and wind heading into the frame uniform block. */
export function writeWindAndLoopUniforms(floats, offsets, frame, renderer) {
  const wind = frame.wind ?? DEFAULT_WIND_STRENGTH;
  floats[offsets.windAndLoop] = wind;
  floats[offsets.windAndLoop + 1] = loopSecondsOf(frame, 'wind');
  floats[offsets.windAndLoop + 2] = loopSecondsOf(frame, 'water');
  floats[offsets.windAndLoop + 3] = loopSecondsOf(frame, 'sky');
  floats[offsets.explosionCenter + 3] = renderer?.windHeading ?? 0;
}

/** World-space bounding-sphere culling margin for swaying batches, matching renderer.js. */
export function swayCullMargin(batch, renderer) {
  return (batch.swayReach ?? 0) * Math.abs(renderer.windState?.strength ?? DEFAULT_WIND_STRENGTH);
}

export const WIND_UNIFORMS_STRUCT_WGSL = '  windAndLoop: vec4<f32>,\n';

/** WGSL twin of LOOP_SHADER_FUNCTIONS in src/seamless-loop.js (uses Euclidean mod to match GLSL mod). */
export const LOOP_FUNCTIONS_WGSL = `fn loopClock(seconds: f32, period: f32) -> f32 {
  return select(seconds, seconds - period * floor(seconds / period), period > 0.0);
}

fn loopRate(rate: f32, period: f32, least: f32) -> f32 {
  if (period <= 0.0 || rate == 0.0) {
    return rate;
  }
  let turn = 6.2831853 / period;
  return sign(rate) * max(least, floor(abs(rate) / turn + 0.5)) * turn;
}
`;

/** WGSL twin of driftedNoise + loopedCloudCover in src/post.js. */
export const SKY_LOOP_FUNCTIONS_WGSL = `${LOOP_FUNCTIONS_WGSL}
fn skyDriftedNoise(position: vec2<f32>, firstPhase: f32, secondPhase: f32) -> f32 {
  return sin(position.x * 2.1 + firstPhase + sin(position.y * 1.3)) * 0.5 + sin(position.y * 2.8 - position.x * 0.8 - secondPhase) * 0.3;
}

fn loopedCloudCover(direction: vec3<f32>, seconds: f32, period: f32) -> f32 {
  let cloudPosition = direction.xz / max(0.08, direction.y) * 0.5;
  let clock = loopClock(seconds, period);
  var cover = skyDriftedNoise(cloudPosition, clock * loopRate(0.006 * 2.1, period, 0.0), clock * loopRate(0.006 * 0.8, period, 0.0));
  cover += skyDriftedNoise(cloudPosition * 2.4, clock * loopRate(0.006 * 2.4 * 2.1, period, 0.0), clock * loopRate(0.006 * 2.4 * 0.8, period, 0.0)) * 0.25;
  return smoothstep(0.1, 0.55, cover);
}
`;

/** WGSL twin of worldVertexWind in src/world-material-shader.js. */
export const WIND_FUNCTIONS_WGSL = `${LOOP_FUNCTIONS_WGSL}
const GRASS_WIND_REFERENCE_LENGTH: f32 = 0.6;

fn grassWind(worldPoint: vec3<f32>, leafUv: vec2<f32>, seconds: f32, strength: f32, loopSeconds: f32, windHeading: f32) -> vec3<f32> {
  let tip = clamp(1.0 - leafUv.y, 0.0, 1.0);
  let lengthShare = select(floor(leafUv.x * 0.5) * 0.001 / GRASS_WIND_REFERENCE_LENGTH, 1.0, leafUv.x < 2.0);
  let bendWeight = tip * tip * lengthShare;
  let headingCos = cos(windHeading);
  let headingSin = sin(windHeading);
  let windDirection = vec2<f32>(0.94 * headingCos - 0.34 * headingSin, 0.94 * headingSin + 0.34 * headingCos);
  let along = dot(worldPoint.xz, windDirection);
  let clock = loopClock(seconds, loopSeconds);
  let gust = 0.5 + 0.5 * sin(along * 0.32 - clock * loopRate(1.7, loopSeconds, 1.0) + 2.0 * sin(worldPoint.x * 0.05 - worldPoint.z * 0.04 + clock * loopRate(0.23, loopSeconds, 0.0)));
  let push = (0.3 + 0.7 * gust * gust) * strength;
  let flutter = sin(clock * loopRate(4.7, loopSeconds, 1.0) + worldPoint.x * 2.3 + worldPoint.z * 1.9) * strength;
  let offset = windDirection * (push * 0.42 + flutter * 0.05) + vec2<f32>(-windDirection.y, windDirection.x) * flutter * 0.04;
  return vec3<f32>(offset.x, -push * 0.14, offset.y) * bendWeight;
}

fn windOffset(localPosition: vec3<f32>, worldPoint: vec3<f32>, leafUv: vec2<f32>, surfaceTag: f32, seconds: f32, strength: f32, loopSeconds: f32, windHeading: f32) -> vec3<f32> {
  if (surfaceTag > 6.5 && surfaceTag < 7.5 && leafUv.x > -0.5) {
    return grassWind(worldPoint, leafUv, seconds, strength, loopSeconds, windHeading);
  }
  if ((surfaceTag < 3.5 || surfaceTag > 4.5) && (surfaceTag < 6.5 || surfaceTag > 7.5)) {
    return vec3<f32>(0.0);
  }
  let heightReach = min(max(localPosition.y + 0.5, 0.0), 2.5);
  let branchReach = 1.0 + 0.3 * min(length(localPosition.xz), 3.0);
  let clock = loopClock(seconds, loopSeconds);
  let sway = sin(clock * loopRate(1.2, loopSeconds, 1.0) + worldPoint.z * 0.31 + worldPoint.x * 0.17) * strength * 0.10 * heightReach * branchReach;
  let tip = clamp(1.0 - leafUv.y, 0.0, 1.0);
  let flutter = sin(clock * loopRate(3.1, loopSeconds, 1.0) + worldPoint.x * 1.7 + worldPoint.z * 1.3 + localPosition.y * 2.0) * strength * 0.08 * tip;
  let heading = vec2<f32>(cos(windHeading), sin(windHeading));
  let push = heading * (sway + flutter) + vec2<f32>(-heading.y, heading.x) * (flutter * 0.6);
  return vec3<f32>(push.x, 0.0, push.y);
}
`;

/** Exact column 2 of inverse(matrix) (= inverse(matrix) * vec4(0, 0, 1, 0)) via 3x3 cofactors of row 2. */
export const INVERT_MAT4_COLUMN2_WGSL = `fn determinant3(columnA: vec3<f32>, columnB: vec3<f32>, columnC: vec3<f32>) -> f32 {
  return dot(columnA, cross(columnB, columnC));
}

fn inverseColumn2(matrix: mat4x4<f32>) -> vec4<f32> {
  let reduced0 = vec3<f32>(matrix[0].x, matrix[0].y, matrix[0].w);
  let reduced1 = vec3<f32>(matrix[1].x, matrix[1].y, matrix[1].w);
  let reduced2 = vec3<f32>(matrix[2].x, matrix[2].y, matrix[2].w);
  let reduced3 = vec3<f32>(matrix[3].x, matrix[3].y, matrix[3].w);
  let cofactor = vec4<f32>(
    determinant3(reduced1, reduced2, reduced3),
    -determinant3(reduced0, reduced2, reduced3),
    determinant3(reduced0, reduced1, reduced3),
    -determinant3(reduced0, reduced1, reduced2),
  );
  let determinant = dot(vec4<f32>(matrix[0].z, matrix[1].z, matrix[2].z, matrix[3].z), cofactor);
  return cofactor / select(1.0, determinant, abs(determinant) > 1e-12);
}
`;

/** WGSL twin of impostorCellPosition + impostorCard in src/impostor-shader.js. */
export const IMPOSTOR_VERTEX_FUNCTIONS_WGSL = `struct ImpostorVertex {
  worldPosition: vec3<f32>,
  atlasUv: vec2<f32>,
  viewBlend: vec4<f32>,
  cardNormal: vec3<f32>,
};

fn impostorCellPosition(localDirection: vec3<f32>) -> vec2<f32> {
  var folded = vec3<f32>(localDirection.x, max(localDirection.y, 0.0), localDirection.z);
  folded /= max(abs(folded.x) + folded.y + abs(folded.z), 0.00001);
  let square = vec2<f32>(folded.x + folded.z, folded.x - folded.z) * 0.5 + vec2<f32>(0.5);
  return square * ${IMPOSTOR_FRAMES}.0 - vec2<f32>(0.5);
}

fn impostorCard(localPosition: vec3<f32>, corner: vec2<f32>, modelMatrix: mat4x4<f32>, apex: vec4<f32>, seconds: f32, strength: f32) -> ImpostorVertex {
  let side = vec2<f32>(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0);
  let radius = abs(localPosition.x);
  let centerHeight = localPosition.y - side.y * radius;
  let center = (modelMatrix * vec4<f32>(0.0, centerHeight, 0.0, 1.0)).xyz;
  let toEye = normalize(select(-apex.xyz, apex.xyz / apex.w - center, abs(apex.w) > 0.000001));
  let rawRight = cross(vec3<f32>(0.0, 1.0, 0.0), toEye);
  let rightLength = length(rawRight);
  let right = select(vec3<f32>(1.0, 0.0, 0.0), rawRight / rightLength, rightLength > 0.001);
  let cardUp = cross(toEye, right);
  let scale = length(modelMatrix[0].xyz);
  let modelBasis = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
  let localDirection = normalize(transpose(modelBasis) * toEye);
  let cellPosition = impostorCellPosition(localDirection);
  let firstCell = clamp(floor(cellPosition), vec2<f32>(0.0), vec2<f32>(${IMPOSTOR_FRAMES - 1}.0));
  let secondCell = clamp(floor(cellPosition) + vec2<f32>(1.0), vec2<f32>(0.0), vec2<f32>(${IMPOSTOR_FRAMES - 1}.0));
  let atlasUv = (firstCell + corner) / ${IMPOSTOR_FRAMES}.0;
  let viewBlend = vec4<f32>(cellPosition - floor(cellPosition), (secondCell - firstCell) / ${IMPOSTOR_FRAMES}.0);
  let heightFraction = side.y * 0.5 + 0.5;
  let sway = sin(seconds * 1.2 + center.z * 0.31 + center.x * 0.17) * strength * 0.05 * radius * heightFraction * heightFraction;
  let worldPos = center + (right * (side.x * radius + sway) + cardUp * side.y * radius) * scale;
  return ImpostorVertex(worldPos, atlasUv, viewBlend, toEye);
}
`;

/** WGSL 4-cell coverage-weighted atlas blend matching prepareCardSample and sampleCardNormal in src/impostor-shader.js. */
export const IMPOSTOR_FRAGMENT_BLEND_WGSL = `  let cardDux = dpdx(input.textureUv);
  let cardDuy = dpdy(input.textureUv);
  {
    let fraction = input.cardViewBlend.xy;
    let stepUv = input.cardViewBlend.zw;
    let cell00 = textureSampleGrad(baseMap, baseSampler, input.textureUv, cardDux, cardDuy);
    let cell10 = textureSampleGrad(baseMap, baseSampler, input.textureUv + vec2<f32>(stepUv.x, 0.0), cardDux, cardDuy);
    let cell01 = textureSampleGrad(baseMap, baseSampler, input.textureUv + vec2<f32>(0.0, stepUv.y), cardDux, cardDuy);
    let cell11 = textureSampleGrad(baseMap, baseSampler, input.textureUv + stepUv, cardDux, cardDuy);
    let weights = vec4<f32>((1.0 - fraction.x) * (1.0 - fraction.y), fraction.x * (1.0 - fraction.y), (1.0 - fraction.x) * fraction.y, fraction.x * fraction.y);
    let alphas = vec4<f32>(cell00.a, cell10.a, cell01.a, cell11.a);
    let coverage = weights * alphas;
    let total = coverage.x + coverage.y + coverage.z + coverage.w;
    let blendedRgb = select(vec3<f32>(0.0), (cell00.rgb * coverage.x + cell10.rgb * coverage.y + cell01.rgb * coverage.z + cell11.rgb * coverage.w) / total, total > 1e-4);
    sampledBase = vec4<f32>(blendedRgb, dot(weights, alphas));
    if (total > 1e-4) {
      let normal00 = textureSampleGrad(normalMap, normalSampler, input.textureUv, cardDux, cardDuy).xyz * 2.0 - 1.0;
      let normal10 = textureSampleGrad(normalMap, normalSampler, input.textureUv + vec2<f32>(stepUv.x, 0.0), cardDux, cardDuy).xyz * 2.0 - 1.0;
      let normal01 = textureSampleGrad(normalMap, normalSampler, input.textureUv + vec2<f32>(0.0, stepUv.y), cardDux, cardDuy).xyz * 2.0 - 1.0;
      let normal11 = textureSampleGrad(normalMap, normalSampler, input.textureUv + stepUv, cardDux, cardDuy).xyz * 2.0 - 1.0;
      let blendedNormal = normal00 * coverage.x + normal10 * coverage.y + normal01 * coverage.z + normal11 * coverage.w;
      let unitNormal = select(vec3<f32>(0.0, 0.0, 1.0), normalize(blendedNormal), dot(blendedNormal, blendedNormal) > 1e-8);
      normalSample = vec4<f32>(unitNormal * 0.5 + 0.5, 1.0);
    } else {
      normalSample = textureSampleGrad(normalMap, normalSampler, input.textureUv, cardDux, cardDuy);
    }
  }
`;

/** WGSL IGN dither cross-fade matching ALPHA_COVERAGE in src/impostor-shader.js when opacity > 1.0. */
export const ALPHA_COVERAGE_DITHER_WGSL = `  if (opacity > 1.0) {
    let biased = opacity - 1.0;
    let incoming = biased > 1.0;
    let fadeCoverage = select(biased, biased - 1.0, incoming);
    let threshold = fract(52.9829189 * fract(dot(input.clipPosition.xy, vec2<f32>(0.06711056, 0.00583715))));
    if (textureAlpha < alphaCutoff || select(fadeCoverage <= threshold, fadeCoverage < 1.0 - threshold, incoming)) {
      discard;
    }
    alpha = 1.0;
  } else `;

/** WGSL twin of leafTransmission in src/leaf-transmission.js. */
export const LEAF_TRANSMISSION_FUNCTIONS_WGSL = `const LEAF_TRANSMISSION: f32 = 0.8;
const LEAF_THROUGH_CROWN: f32 = 0.25;
const LEAF_SHADE_GLOW: f32 = 0.015;

fn leafTransmission(normal: vec3<f32>, viewDirection: vec3<f32>, lightDirection: vec3<f32>, sunColor: vec3<f32>, visibility: f32, color: vec3<f32>) -> vec3<f32> {
  let behind = max(-dot(normal, lightDirection), 0.0);
  let towardSun = pow(max(dot(-viewDirection, lightDirection), 0.0), 3.0);
  let filtered = max(color, vec3<f32>(0.0)) * vec3<f32>(1.35, 1.0, 0.6);
  let reach = mix(LEAF_THROUGH_CROWN, 1.0, visibility);
  let rim = pow(1.0 - abs(dot(normal, viewDirection)), 2.5);
  let glow = 0.3 * behind + 0.7 * towardSun * (0.35 + 0.65 * behind + 0.35 * rim);
  let glowColor = filtered * sunColor * (reach * LEAF_TRANSMISSION * glow + (1.0 - visibility) * LEAF_SHADE_GLOW);
  return mix(glowColor, vec3<f32>(dot(glowColor, vec3<f32>(0.2126, 0.7152, 0.0722))), 0.35);
}
`;

/** WGSL twin of CANOPY_TAG in worldSurface (src/world-material-shader.js). */
export const CANOPY_SURFACE_WGSL = `  {
    let leaves = sin(input.worldPosition.x * 13.0 + sin(input.worldPosition.y * 9.0)) * sin(input.worldPosition.z * 11.0 - input.worldPosition.y * 5.0);
    color *= 0.78 + leaves * 0.16;
    normal = normalize(normal + vec3<f32>(sin(input.worldPosition.z * 12.0), sin(input.worldPosition.x * 9.0), cos(input.worldPosition.y * 11.0)) * 0.06);
  }
`;

/** WGSL twin of CANOPY_TAG + TAG_GRASS + TAG_FOLIAGE worldLight and leaf-transmission.js roll-off/glow. */
export function canopyLightWgsl({ canopy, cascades }) {
  const shadowTintExpr = cascades
    ? 'cascadeTintTransmittance(input.worldPosition, normal, shadowBlind, input.clipPosition.xy)'
    : 'tintedShadowTransmittance(input.worldPosition, normal, shadowBlind)';
  const hasWorldCanopy = canopy === 1 || canopy === 2 || canopy === 4;
  const worldBacklit = hasWorldCanopy
    ? `  let canopyKeyResponse = keyColor / mix(vec3<f32>(5.2, 4.7, 4.1), vec3<f32>(3.7, 3.4, 2.9), worldMode) * mix(daylight, 1.0, worldMode);
  radiance += color * max(dot(select(normal, -normal, frontFacing), normalize(lightDirection)), 0.0) * 0.5 * canopyKeyResponse * mix(visibility, 1.0, 0.7);
`
    : '';
  const grassBlock = canopy === 1
    ? `  {
    let towardSun = pow(max(dot(-viewDirection, normalize(lightDirection)), 0.0), 3.0);
    let thinness = select(0.6, 1.0 - input.textureUv.y * 0.8, input.textureUv.x > -0.5);
    radiance += color * vec3<f32>(1.1, 1.25, 0.55) * towardSun * thinness * 1.4 * canopyKeyResponse * visibility;
  }
`
    : '';
  const foliageBlock = canopy >= 2
    ? `  {
    let luma = dot(radiance, vec3<f32>(0.2126, 0.7152, 0.0722));
    radiance = mix(radiance, vec3<f32>(luma), 0.9 * smoothstep(0.1, 0.6, luma));
    let leafTint = select(vec3<f32>(1.0), ${shadowTintExpr}, hasSunKey);
    radiance += leafTransmission(normal, viewDirection, normalize(lightDirection), keyColor * leafTint * f32(lightLinked(linkMask, 0u)), visibility, color);
  }
`
    : '';
  return `${worldBacklit}${grassBlock}${foliageBlock}`;
}
