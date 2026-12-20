import { TERRAIN_NOISE_WGSL } from './glaze-webgpu-terrain-noise.js';
import { LOOP_FUNCTIONS_WGSL } from './glaze-webgpu-foliage.js';
// WGSL of the water tag on WebGPU (#4364): ports `worldMaterialSlots` in src/world-material-shader.js for opaque,
// additive and blended (refractive) water, contact foam, underwater absorption/caustics, wind ripples, foam veins,
// ramps and glint. Spliced into src/glaze-webgpu-shaders.js in the same order as WebGL2.

export const WATER_VOLUME_COUNT = 8;
// Binding 2 of the instance group is the clip plane block (CLIP_BINDING in src/glaze-webgpu-clip-planes.js).
export const WATER_BINDING = 3;
// Binding 6 of the refractive water surface instance group holds the resolved opaque scene texture.
export const WATER_SCENE_BINDING = 6;
// Vec4s of the water uniform block, in the order of WaterUniforms below (29 base + 2 contact + 4 viewProjection).
export const WATER_UNIFORM_VEC4S = 35;

const WATER_BINDINGS = `struct WaterUniforms {
  body: vec4<f32>,
  absorption: vec4<f32>,
  volumes: array<vec4<f32>, ${WATER_VOLUME_COUNT}>,
  volumeLevels: array<vec4<f32>, ${WATER_VOLUME_COUNT / 4}>,
  ripples: vec4<f32>,
  foamStyle: vec4<f32>,
  foamColor: vec4<f32>,
  rampHead: vec4<f32>,
  rampWeights: vec4<f32>,
  rampHeightRange: vec4<f32>,
  rampCrest: vec4<f32>,
  rampColors: array<vec4<f32>, 5>,
  glintEdge: vec4<f32>,
  glintSparkle: vec4<f32>,
  glintLook: vec4<f32>,
  rippleSource: vec4<f32>,
  caustics: vec4<f32>,
  contact: vec4<f32>,
  contactColor: vec4<f32>,
  viewProjection: mat4x4<f32>,
};
@group(1) @binding(${WATER_BINDING}) var<uniform> water: WaterUniforms;
`;

const WATER_SCENE_BINDING_WGSL = `@group(1) @binding(${WATER_SCENE_BINDING}) var waterSceneTexture: texture_2d<f32>;
`;

// Match the GLSL in water-caustics.js, including its column-major rotation and the direction of refraction.
const CAUSTIC_FUNCTIONS = `
fn causticPoint(cell: vec2<f32>, seconds: f32) -> vec2<f32> {
  var seed = fract(cell * vec2<f32>(0.1031, 0.1030));
  seed += vec2<f32>(dot(seed, seed.yx + vec2<f32>(33.33)));
  let phase = fract((seed.xx + seed.yx) * seed.yx);
  return vec2<f32>(0.5) + 0.42 * sin(vec2<f32>(seconds) + 6.2831853 * phase);
}

fn causticEdge(position: vec2<f32>, seconds: f32) -> f32 {
  let cell = floor(position);
  var nearest = 8.0;
  var second = 8.0;
  for (var row = -1; row <= 1; row += 1) {
    for (var column = -1; column <= 1; column += 1) {
      let neighbour = cell + vec2<f32>(f32(column), f32(row));
      let gap = distance(position, neighbour + causticPoint(neighbour, seconds));
      second = min(second, max(gap, nearest));
      nearest = min(nearest, gap);
    }
  }
  return 1.0 - smoothstep(0.0, 0.3, second - nearest);
}

fn causticGain(position: vec3<f32>, depth: f32, sun: vec3<f32>) -> f32 {
  let bent = sun.xz / 1.33;
  let vertical = sqrt(max(1.0 - dot(bent, bent), 0.0025));
  let scaled = (position.xz + bent / vertical * depth) / water.caustics.x;
  let pan = frame.skyTopAndTime.w * water.caustics.y;
  let warp = 0.3 * vec2<f32>(sin(scaled.y * 1.7 + pan * 0.9), cos(scaled.x * 1.9 + pan * 1.1));
  let rotation = mat2x2<f32>(0.8253, -0.5646, 0.5646, 0.8253);
  let turned = rotation * (scaled * 1.37 + warp) + vec2<f32>(7.3, 2.1);
  let first = causticEdge(scaled + warp, pan);
  let other = causticEdge(turned, pan * 0.8 + 3.0);
  return 1.0 + water.caustics.z * sqrt(first * other) * exp(-water.caustics.w * depth);
}
`;

// body is (level, turbidity, 1 when a body is active, volume count); absorption.w is 1 when refractive water is active.
const BODY_FUNCTIONS = `
fn waterLevelAt(point: vec3<f32>) -> f32 {
  var level = -1.0e9;
  let count = i32(water.body.w);
  for (var index = 0; index < ${WATER_VOLUME_COUNT}; index += 1) {
    if (index >= count) {
      break;
    }
    let extent = water.volumes[index];
    let volumeLevel = water.volumeLevels[index / 4][index % 4];
    let inside = point.x >= extent.x && point.x <= extent.z && point.z >= extent.y && point.z <= extent.w;
    if (inside && point.y < volumeLevel) {
      level = max(level, volumeLevel);
    }
  }
  return level;
}
`;

const SOFT_SHADOW_FUNCTION = `
fn softShadowVisibility(worldPosition: vec3<f32>, normal: vec3<f32>, radiusTexels: f32) -> f32 {
  let shadowPosition = frame.lightProjection * vec4<f32>(worldPosition, 1.0);
  let ndc = shadowPosition.xyz / shadowPosition.w;
  let projectedUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let projectedZ = ndc.z * 0.5 + 0.5;
  if (projectedZ > 1.0 || projectedZ < 0.0 || any(projectedUv < vec2<f32>(0.0)) || any(projectedUv > vec2<f32>(1.0))) {
    return 1.0;
  }
  let cosine = max(dot(normal, normalize(frame.lightDirectionAndBias.xyz)), 0.05);
  let bias = frame.lightDirectionAndBias.w * clamp(sqrt(1.0 - cosine * cosine) / cosine, 0.25, 4.0);
  let texel = vec2<f32>(1.0) / max(vec2<f32>(textureDimensions(shadowMap, 0)), vec2<f32>(1.0));
  var lit = 0.0;
  for (var tap = 0; tap < 12; tap += 1) {
    let angle = f32(tap) * 2.39996;
    let offset = vec2<f32>(cos(angle), sin(angle)) * sqrt((f32(tap) + 0.5) / 12.0) * radiusTexels;
    lit += textureSampleCompareLevel(shadowMap, shadowSampler, projectedUv + offset * texel, projectedZ - bias);
  }
  return lit / 12.0;
}
`;

const REFRACTION_AND_CONTACT_FUNCTIONS = `
fn waterDecode(encoded: vec3<f32>, exposure: f32, hdrEnabled: f32) -> vec3<f32> {
  var linear = encoded;
  if (hdrEnabled < 0.5) {
    let curve = pow(max(encoded, vec3<f32>(0.0)), vec3<f32>(2.2));
    let quadratic = vec3<f32>(2.51) - 2.43 * curve;
    let slope = vec3<f32>(0.03) - 0.59 * curve;
    linear = (-slope + sqrt(max(slope * slope + 4.0 * quadratic * 0.14 * curve, vec3<f32>(0.0)))) / (2.0 * quadratic);
  }
  return linear / max(exposure, 0.0001);
}

fn waterStoredDepth(stored: f32) -> f32 {
  return select(-1.0, (stored - 0.5) / 0.498 * 8.0, stored > 0.5 && stored < 0.999);
}

fn waterEdgeFade(uv: vec2<f32>, margin: f32) -> f32 {
  let inner = smoothstep(vec2<f32>(0.0), vec2<f32>(margin), uv) * smoothstep(vec2<f32>(0.0), vec2<f32>(margin), vec2<f32>(1.0) - uv);
  return inner.x * inner.y;
}

fn refractedBackground(fallback: vec3<f32>, surfacePosition: vec3<f32>, normal: vec3<f32>, viewDirection: vec3<f32>, exposure: f32, hdrEnabled: f32, fragCoord: vec2<f32>) -> vec3<f32> {
  let size = vec2<f32>(textureDimensions(waterSceneTexture, 0));
  let bent = refract(-viewDirection, normal, 0.7519);
  let baseUv = fragCoord / size;
  let baseSample = textureSampleLevel(waterSceneTexture, environmentClampSampler, baseUv, 0.0);
  let baseDepth = waterStoredDepth(baseSample.a);
  let edgeFallback = select(fallback, waterDecode(baseSample.rgb, exposure, hdrEnabled), baseDepth >= 0.0);
  var uv = baseUv;
  var depth = max(baseDepth, 0.0);
  for (var stepIndex = 0; stepIndex < 2; stepIndex += 1) {
    let clip = water.viewProjection * vec4<f32>(surfacePosition + bent * (depth / max(-bent.y, 0.1)), 1.0);
    if (clip.w <= 0.0001) {
      uv = baseUv;
      depth = max(baseDepth, 0.0);
      break;
    }
    let candidateUv = vec2<f32>(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5);
    let candidateDepth = waterStoredDepth(textureSampleLevel(waterSceneTexture, environmentClampSampler, clamp(candidateUv, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).a);
    if (candidateDepth < 0.0) {
      break;
    }
    if (baseDepth >= 0.0 && candidateDepth < depth * 0.65 - 0.08) {
      uv = baseUv;
      depth = baseDepth;
      break;
    }
    depth = candidateDepth;
    uv = candidateUv;
  }
  let edgeWeight = waterEdgeFade(uv, 0.06);
  let sampleUv = mix(baseUv, clamp(uv, vec2<f32>(0.001), vec2<f32>(0.999)), edgeWeight);
  let radius = min(water.body.y * depth * 0.02 * size.y, 48.0) * edgeWeight;
  let minTapDepth = depth * 0.65 - 0.08;
  var seenColor = vec3<f32>(0.0);
  var seen = 0.0;
  for (var tap = 0; tap < 16; tap += 1) {
    let angle = f32(tap) * 2.39996;
    let position = sampleUv + vec2<f32>(cos(angle), sin(angle)) * sqrt((f32(tap) + 0.5) / 16.0) * radius / size;
    let inside = waterEdgeFade(position, 0.01);
    let sampled = textureSampleLevel(waterSceneTexture, environmentClampSampler, clamp(position, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0);
    let tapDepth = select(-1.0, waterStoredDepth(sampled.a), sampled.a > 0.5 && sampled.a < 0.999);
    let depthOk = select(0.0, inside, tapDepth >= 0.0 && (baseDepth < 0.0 || tapDepth >= minTapDepth));
    seenColor += waterDecode(sampled.rgb, exposure, hdrEnabled) * depthOk;
    seen += depthOk;
  }
  let refracted = select(edgeFallback, seenColor / max(seen, 0.0001), seen > 0.001);
  return mix(edgeFallback, refracted, smoothstep(0.0, 1.0, seen) * edgeWeight);
}

fn waterContactDepthFoam(surfacePosition: vec3<f32>, pixelsPerMetre: f32, edge: f32, softness: f32, stored: f32) -> f32 {
  if (stored < 0.5 || stored >= 0.999) {
    return 0.0;
  }
  let sceneDepth = max(stored - 0.5, 0.0) / 0.498 * 8.0;
  let gap = abs(surfacePosition.y - water.body.x + sceneDepth);
  if (gap > 0.5) {
    return 0.0;
  }
  let gapPixels = gap * pixelsPerMetre;
  return 1.0 - smoothstep(edge - softness, edge + softness, gapPixels);
}

fn waterSceneEmergent(coord: vec2<i32>, minY: f32) -> vec2<f32> {
  let sampleAlpha = textureLoad(waterSceneTexture, coord, 0).a;
  if (sampleAlpha >= 0.999) {
    return vec2<f32>(0.0, 0.0);
  }
  let sceneY = water.body.x + (0.5 - sampleAlpha) / 0.498 * 8.0;
  return vec2<f32>(select(0.0, 1.0, sceneY >= minY), sceneY);
}

fn waterContactEdgeFoam(surfacePosition: vec3<f32>, pixelsPerMetre: f32, edge: f32, softness: f32, texSize: vec2<i32>, fragCoord: vec2<f32>) -> f32 {
  let reach = min(min(max(edge + softness, 1.0), max(4.0 * pixelsPerMetre, 2.0)), 80.0);
  let maxAbove = clamp(3.0 / pixelsPerMetre, 0.35, 1.0);
  let minY = surfacePosition.y - 0.08;
  let center = vec2<i32>(fragCoord);
  var closest = reach + 1.0;
  let stepCount = clamp(i32(ceil(reach)), 1, 6);
  for (var direction = 0; direction < 16; direction += 1) {
    let angle = f32(direction) * 0.392699082;
    let stepVector = vec2<f32>(cos(angle), sin(angle));
    var previousDistance = 0.0;
    for (var stepIndex = 0; stepIndex < 6; stepIndex += 1) {
      if (stepIndex >= stepCount) {
        break;
      }
      let fraction = f32(stepIndex + 1) / f32(stepCount);
      let distancePixels = mix(1.0, reach, fraction * sqrt(fraction));
      if (distancePixels >= closest) {
        break;
      }
      let coord = center + vec2<i32>(round(stepVector * distancePixels));
      if (coord.x < 0 || coord.y < 0 || coord.x >= texSize.x || coord.y >= texSize.y) {
        break;
      }
      let hit = waterSceneEmergent(coord, minY);
      if (hit.x > 0.5) {
        var low = previousDistance;
        var high = distancePixels;
        var hitCoord = coord;
        var hitSceneY = hit.y;
        if (stepIndex > 0) {
          for (var refine = 0; refine < 2; refine += 1) {
            let middle = 0.5 * (low + high);
            let midCoord = clamp(center + vec2<i32>(round(stepVector * middle)), vec2<i32>(0), texSize - vec2<i32>(1));
            let midHit = waterSceneEmergent(midCoord, minY);
            if (midHit.x > 0.5) {
              high = middle;
              hitCoord = midCoord;
              hitSceneY = midHit.y;
            } else {
              low = middle;
            }
          }
        }
        if (hitSceneY <= surfacePosition.y + maxAbove) {
          var peakNeighborY = hitSceneY;
          for (var axis = 0; axis < 4; axis += 1) {
            var side = vec2<i32>(0, -1);
            if (axis == 0) {
              side = vec2<i32>(1, 0);
            } else if (axis == 1) {
              side = vec2<i32>(-1, 0);
            } else if (axis == 2) {
              side = vec2<i32>(0, 1);
            }
            let sideAlpha = textureLoad(waterSceneTexture, clamp(hitCoord + side, vec2<i32>(0), texSize - vec2<i32>(1)), 0).a;
            if (sideAlpha < 0.999) {
              peakNeighborY = max(peakNeighborY, water.body.x + (0.5 - sideAlpha) / 0.498 * 8.0);
            }
          }
          if (peakNeighborY <= surfacePosition.y + maxAbove * 1.5) {
            closest = min(closest, length(vec2<f32>(hitCoord - center)));
          }
        }
        break;
      }
      previousDistance = distancePixels;
    }
  }
  if (closest > reach) {
    return 0.0;
  }
  return 1.0 - smoothstep(edge - softness, edge + softness, closest);
}

fn waterContactFoam(surfacePosition: vec3<f32>, noiseValue: f32, fragCoord: vec2<f32>) -> f32 {
  if (water.contact.w < 0.5 || water.absorption.w < 0.5) {
    return 0.0;
  }
  let texSize = vec2<i32>(textureDimensions(waterSceneTexture, 0));
  let stored = textureLoad(waterSceneTexture, clamp(vec2<i32>(fragCoord), vec2<i32>(0), texSize - vec2<i32>(1)), 0).a;
  let above = water.viewProjection * vec4<f32>(surfacePosition + vec3<f32>(0.0, 1.0, 0.0), 1.0);
  let here = water.viewProjection * vec4<f32>(surfacePosition, 1.0);
  let pixelsPerMetre = max(abs(above.y / above.w - here.y / here.w) * 0.5 * f32(texSize.y), 0.001);
  let edge = water.contact.x * (1.0 + (noiseValue - 0.5) * 2.0 * water.contact.z);
  let softness = mix(0.6 * water.contact.x, 0.0, water.contact.y) + 1.0;
  let depthFoam = waterContactDepthFoam(surfacePosition, pixelsPerMetre, edge, softness, stored);
  if (depthFoam >= 0.999) {
    return 1.0;
  }
  return max(depthFoam, waterContactEdgeFoam(surfacePosition, pixelsPerMetre, edge, softness, texSize, fragCoord));
}
`;

const SURFACE_FUNCTIONS = `
${LOOP_FUNCTIONS_WGSL}${TERRAIN_NOISE_WGSL}// How much of a wave one pixel still shows: sinc of the pixel's size in wavelengths.
fn waterWaveVisibility(footprint: f32, wavenumber: f32) -> f32 {
  let phaseSpan = clamp(footprint * wavenumber * 0.5, 0.0001, 3.14159265);
  return sin(phaseSpan) / phaseSpan;
}

fn waterDetailSlope(position: vec2<f32>, positionDx: vec2<f32>, positionDy: vec2<f32>, time: f32) -> vec3<f32> {
  var slope = vec2<f32>(0.0);
  var lostVariance = 0.0;
  var wavenumber = 2.1;
  var angle = 0.4;
  for (var index = 0; index < 8; index += 1) {
    if (water.ripples.z > 0.5) {
      angle = water.ripples.w + 3.14159265 + (fract(f32(index) * 0.618034) - 0.5) * 1.4;
    }
    let direction = vec2<f32>(cos(angle), sin(angle));
    let footprint = abs(dot(positionDx, direction)) + abs(dot(positionDy, direction));
    let visible = waterWaveVisibility(footprint, wavenumber);
    let drift = terrainNoise(position * wavenumber * 0.09 + vec2<f32>(f32(index) * 9.17)).x - 0.5;
    let strength = 0.15 + 1.7 * terrainNoise(position * wavenumber * 0.06 + vec2<f32>(f32(index) * 23.9 + 4.0)).x;
    let waterLoop = frame.windAndLoop.z;
    let turned = select(time * water.ripples.y * sqrt(9.81 * wavenumber), loopClock(time, waterLoop) * loopRate(water.ripples.y * sqrt(9.81 * wavenumber), waterLoop, 1.0), waterLoop > 0.0);
    let phase = dot(position, direction) * wavenumber + turned + f32(index) * 1.7 + drift * 5.0;
    let amplitude = 0.085 * pow(wavenumber / 2.1, -0.3) * strength * water.ripples.x;
    slope += direction * cos(phase) * amplitude * visible;
    lostVariance += 0.5 * amplitude * amplitude * (1.0 - visible * visible);
    wavenumber *= 1.7320508;
    angle += 2.399963;
  }
  return vec3<f32>(slope, lostVariance);
}

fn waterRampTone(height: f32, facing: f32, sun: f32) -> vec3<f32> {
  let count = water.rampHead.x;
  let heightFraction = clamp((height - water.rampHeightRange.x) / (water.rampHeightRange.y - water.rampHeightRange.x), 0.0, 1.0);
  let driven = dot(water.rampWeights.xyz, vec3<f32>(heightFraction, facing, sun)) / dot(water.rampWeights.xyz, vec3<f32>(1.0));
  if (water.rampHead.y > 0.5) {
    let blendPosition = clamp(driven, 0.0, 1.0) * (count - 1.0);
    let lower = i32(floor(min(blendPosition, count - 1.001)));
    return mix(water.rampColors[lower].xyz, water.rampColors[lower + 1].xyz, blendPosition - f32(lower));
  }
  let position = clamp(driven, 0.0, 0.9999) * count;
  let band = i32(floor(position));
  let edge = smoothstep(0.0, max(fwidth(position), 0.0001), fract(position));
  return select(mix(water.rampColors[max(band - 1, 0)].xyz, water.rampColors[band].xyz, edge), water.rampColors[0].xyz, band == 0);
}

fn waterRampRadianceFor(asked: vec3<f32>, exposure: f32) -> vec3<f32> {
  let encoded = mix(asked * 12.92, 1.055 * pow(max(asked, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055), step(vec3<f32>(0.0031308), asked));
  let wanted = pow(clamp(encoded, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(2.2));
  var guess = wanted;
  for (var iteration = 0; iteration < 24; iteration += 1) {
    let here = selectedViewTransform(guess);
    let slope = (selectedViewTransform(guess + vec3<f32>(0.002)) - here) / 0.002;
    guess = max(guess + (wanted - here) / max(slope, vec3<f32>(0.05)), vec3<f32>(0.0));
  }
  return guess / max(exposure, 0.0001);
}

fn waterGlintHash(cell: vec2<f32>, salt: f32) -> f32 {
  var seed = fract(vec3<f32>(cell.x + salt, cell.y + salt, cell.x + salt) * 0.1031);
  seed += vec3<f32>(dot(seed, seed.yzx + vec3<f32>(33.33)));
  return fract((seed.x + seed.y) * seed.z);
}

fn waterGlintLobe(surfaceNormal: vec3<f32>, viewDirection: vec3<f32>, sunDirection: vec3<f32>, lostVariance: f32) -> f32 {
  let halfVector = normalize(sunDirection + viewDirection);
  let sharpness = 1.0 / (1.0 / 500.0 + 0.35 * lostVariance);
  return pow(max(dot(surfaceNormal, halfVector), 0.0), sharpness);
}

fn waterGlintSparkles(surfaceNormal: vec3<f32>, viewDirection: vec3<f32>, sunDirection: vec3<f32>, positionDx: vec2<f32>, positionDy: vec2<f32>, worldXz: vec2<f32>, time: f32) -> f32 {
  let footprint = length(abs(positionDx) + abs(positionDy));
  let cellSize = water.glintSparkle.y;
  let cellPixels = cellSize / max(footprint, 0.00001);
  let visible = smoothstep(1.5, 4.0, cellPixels);
  let scaled = worldXz / cellSize;
  let edgeWidth = max(fwidth(scaled.x) + fwidth(scaled.y), 0.0001);
  if (visible <= 0.0) {
    return 0.0;
  }
  let cell = floor(scaled);
  if (waterGlintHash(cell, 0.0) < 1.0 - water.glintSparkle.x) {
    return 0.0;
  }
  let offset = (vec2<f32>(waterGlintHash(cell, 1.0), waterGlintHash(cell, 2.0)) - vec2<f32>(0.5)) * 0.4;
  let local = fract(scaled) - vec2<f32>(0.5) - offset;
  var shape: f32;
  if (water.glintLook.x > 0.5) {
    let arm = min(abs(local.x), abs(local.y));
    let reach = 1.0 - smoothstep(0.1, 0.28 + edgeWidth, length(local));
    shape = reach * (1.0 - smoothstep(0.012, 0.03 + edgeWidth, arm));
    shape = max(shape, 1.0 - smoothstep(0.05 - edgeWidth, 0.05 + edgeWidth, length(local)));
  } else {
    shape = 1.0 - smoothstep(0.2 - edgeWidth, 0.2 + edgeWidth, length(local));
  }
  if (shape <= 0.0) {
    return 0.0;
  }
  let centre = (cell + vec2<f32>(0.5) + offset) * cellSize;
  let slope = waterDetailSlope(centre, positionDx, positionDy, time).xy;
  let pixelSlope = waterDetailSlope(worldXz, positionDx, positionDy, time).xy;
  let smoothNormal = normalize(surfaceNormal - vec3<f32>(pixelSlope.x, 0.0, pixelSlope.y));
  let turn = 6.2831853 * (waterGlintHash(cell, 3.0) + time * water.glintLook.y * (0.4 + waterGlintHash(cell, 4.0)));
  let tilt = 0.3 * sqrt(waterGlintHash(cell, 5.0));
  let facet = normalize(smoothNormal + vec3<f32>(slope.x, 0.0, slope.y) + vec3<f32>(cos(turn), 0.0, sin(turn)) * tilt);
  let alignment = dot(reflect(-viewDirection, facet), sunDirection);
  let lit = step(water.glintSparkle.z, alignment);
  return shape * lit * visible * (0.6 + 0.4 * waterGlintHash(cell, 6.0));
}
`;

const VERTEX_SWELL = `
  {
    let waterLoop = frame.windAndLoop.z;
    let swellClock = select(frame.skyTopAndTime.w, frame.skyTopAndTime.w - waterLoop * floor(frame.skyTopAndTime.w / waterLoop), waterLoop > 0.0);
    let swellTurn = 6.2831853 / max(waterLoop, 1e-6);
    let rateX = select(0.8, max(1.0, floor(0.8 / swellTurn + 0.5)) * swellTurn, waterLoop > 0.0);
    let rateZ = select(1.0, max(1.0, floor(1.0 / swellTurn + 0.5)) * swellTurn, waterLoop > 0.0);
    world = vec4<f32>(world.x, world.y + sin(world.x * 1.4 + swellClock * rateX) * 0.025 + sin(world.z * 1.8 - swellClock * rateZ) * 0.02, world.z, world.w);
  }`;

const STATE = `  var waterFoam = 0.0;
  var waterContactShare = 0.0;
  var waterRampRadiance = vec3<f32>(0.0);
  var waterRampOwns = 0.0;
  var waterLostVariance = 0.0;
  var waterDepth = 0.0;
  var waterTransmittance = vec3<f32>(1.0);
  var waterSunTransmittance = vec3<f32>(1.0);
  var waterScatterShare = 0.0;
  var waterShadowVisibility = 1.0;
  let waterTime = frame.skyTopAndTime.w;
  let waterPositionDx = dpdx(input.worldPosition.xz);
  let waterPositionDy = dpdy(input.worldPosition.xz);
`;

const STATE_BODY_ONLY = `  var waterDepth = 0.0;
  var waterTransmittance = vec3<f32>(1.0);
  var waterSunTransmittance = vec3<f32>(1.0);
  var waterScatterShare = 0.0;
  var waterShadowVisibility = 1.0;
`;

function surfaceBlock(refractive) {
  const contactCode = refractive
    ? `    var contactNoise = terrainNoise(worldPosition.xz * 1.7 + vec2<f32>(11.3)).x;
    var contactTear = 1.0;
    if (water.contactColor.w > 0.0) {
      contactNoise = terrainNoise(worldPosition.xz * 1.7 + vec2<f32>(11.3) + vec2<f32>(waterTime * 0.35, waterTime * 0.2)).x;
      let tearNoise = terrainNoise(worldPosition.xz * vec2<f32>(1.1, 2.3) + vec2<f32>(-waterTime * 0.3, waterTime * 0.12) + vec2<f32>(41.7)).x;
      contactTear = mix(1.0, smoothstep(0.32, 0.55, tearNoise), water.contactColor.w);
    }
    waterContactShare = waterContactFoam(worldPosition, contactNoise, input.clipPosition.xy) * contactTear;
    waterFoam = max(waterFoam, waterContactShare);
`
    : '';
  return `  {
    let worldPosition = input.worldPosition;
    let positionDx = waterPositionDx;
    let positionDy = waterPositionDy;
    let swellVisibleX = waterWaveVisibility(abs(positionDx.x) + abs(positionDy.x), 1.4);
    let swellVisibleZ = waterWaveVisibility(abs(positionDx.y) + abs(positionDy.y), 1.8);
    let waterLoop = frame.windAndLoop.z;
    let swellClock = loopClock(waterTime, waterLoop);
    var rippleTilt = vec3<f32>(-cos(worldPosition.x * 1.4 + swellClock * loopRate(0.8, waterLoop, 1.0)) * 0.035 * swellVisibleX, 0.0, -cos(worldPosition.z * 1.8 - swellClock * loopRate(1.0, waterLoop, 1.0)) * 0.036 * swellVisibleZ);
    let rippleOrigin = water.rippleSource.xyz;
    let radius = length(worldPosition.xz - rippleOrigin.xz);
    let age = waterTime - water.rippleSource.w;
    let rippleWave = sin(radius * 11.0 - age * 8.0) * exp(-abs(radius - age * 1.4) * 1.5) * exp(-age * 0.7) * step(0.0, age);
    let rippleOut = normalize(worldPosition.xz - rippleOrigin.xz + vec2<f32>(0.001)) * rippleWave * 0.07;
    rippleTilt = vec3<f32>(rippleTilt.x + rippleOut.x, rippleTilt.y, rippleTilt.z + rippleOut.y);
    let detail = waterDetailSlope(worldPosition.xz, positionDx, positionDy, waterTime);
    waterLostVariance = detail.z;
    rippleTilt = vec3<f32>(rippleTilt.x + detail.x, rippleTilt.y, rippleTilt.z + detail.y);
    let crestNormal = normal;
    normal = normalize(normal + rippleTilt);
    let crestAcross = normalize(crestNormal.xz + vec2<f32>(0.0001));
    let crestAlong = vec2<f32>(-crestAcross.y, crestAcross.x);
    let crestPosition = vec2<f32>(dot(worldPosition.xz, crestAlong), dot(worldPosition.xz, crestAcross));
    let crestSteadiness = smoothstep(0.01, 0.05, length(crestNormal.xz));
    let broadLace = mix(terrainNoise(worldPosition.xz * vec2<f32>(0.45, 2.4)).x, terrainNoise(crestPosition * vec2<f32>(0.45, 2.4)).x, crestSteadiness);
    let midLace = mix(terrainNoise(worldPosition.xz * vec2<f32>(1.3, 6.5) + vec2<f32>(7.3)).x, terrainNoise(crestPosition * vec2<f32>(1.3, 6.5) + vec2<f32>(7.3)).x, crestSteadiness);
    let fineLace = mix(terrainNoise(worldPosition.xz * vec2<f32>(3.1, 14.0) + vec2<f32>(3.9)).x, terrainNoise(crestPosition * vec2<f32>(3.1, 14.0) + vec2<f32>(3.9)).x, crestSteadiness);
    let lace = broadLace * 0.5 + midLace * 0.3 + fineLace * 0.2;
    let foamMask = clamp(2.0 * (1.0 - input.skyVisibility) - 1.0, 0.0, 1.0);
    let foamHard = water.foamStyle.x;
    let foamDensity = foamMask * 1.25 * water.foamStyle.y + (lace - 0.5) * mix(0.9, 0.3, foamHard);
    let foamBand = mix(0.13, 0.0, foamHard) + 1.5 * fwidth(foamDensity);
    let foamBody = smoothstep(0.5 - foamBand, 0.5 + foamBand, foamDensity) * smoothstep(0.03, 0.25, foamMask);
    let foamVeinLines = pow(1.0 - abs(2.0 * midLace - 1.0), 3.0) * smoothstep(0.45, 0.9, foamMask) * (1.0 - foamBody) * 0.32 * (1.0 - foamHard);
    waterFoam = mix(max(foamBody * mix(0.5, 1.0, smoothstep(0.3, 0.95, foamMask)) * (0.78 + 0.22 * smoothstep(0.25, 0.75, fineLace * 0.6 + midLace * 0.4)), foamVeinLines), foamBody, foamHard);
${contactCode}    let veinPosition = worldPosition.xz * 4.0 * water.foamStyle.w;
    let veinWarp = terrainNoise(veinPosition * 0.7 + vec2<f32>(17.1)).xy - vec2<f32>(0.5);
    let veinRidge = 1.0 - abs(2.0 * terrainNoise(veinPosition * 1.6 + veinWarp * 0.9 + vec2<f32>(5.7)).x - 1.0);
    let veinTrail = smoothstep(0.0, 0.8, clamp(1.0 - input.skyVisibility, 0.0, 1.0));
    let veinPatch = terrainNoise(veinPosition * 0.3 + vec2<f32>(41.7)).x;
    let veinFade = smoothstep(0.0, 0.6, veinTrail * 1.3 - 0.8 * (1.0 - veinPatch));
    let veinWidth = fwidth(veinRidge);
    let veinLine = smoothstep(1.0 - 0.3 * sqrt(veinTrail) - 0.02 - veinWidth, 1.0 - 0.3 * sqrt(veinTrail) + veinWidth, veinRidge);
    if (water.foamStyle.z > 0.0) {
      waterFoam = max(waterFoam, veinLine * veinFade * water.foamStyle.z);
    }
    let grazing = pow(1.0 - max(dot(normal, viewDirection), 0.0), 4.0);
    color = mix(color, color * exp(-water.absorption.xyz * 2.0), grazing * 0.8);
    color = mix(color, mix(vec3<f32>(0.92, 0.95, 0.97) * (0.68 + 0.32 * (fineLace * 0.5 + midLace * 0.5)), water.contactColor.xyz, waterContactShare), waterFoam);
    roughness = mix(0.16, 0.8, waterFoam);
    if (water.rampHead.x > 0.5) {
      let rampSun = clamp(dot(normal, normalize(frame.lightDirectionAndBias.xyz)), 0.0, 1.0);
      let rampTone = waterRampTone(worldPosition.y, 1.0 - max(dot(normal, viewDirection), 0.0), rampSun);
      let crestEdge = select(max(1.5 * fwidth(foamMask), 0.0001), 0.15, water.rampHead.y > 0.5);
      let crestAmount = water.rampCrest.w * smoothstep(0.2 - crestEdge, 0.2 + crestEdge, foamMask);
      waterRampRadiance = waterRampRadianceFor(mix(rampTone, water.rampCrest.xyz, crestAmount), exposure);
      waterRampOwns = 1.0;
    }
  }
`;
}

function visibilityBlock(surface, cascaded) {
  if (surface) {
    return `  visibility = mix(visibility, 1.0, 0.7 + 0.2 * water.body.y);
`;
  }
  const murky = cascaded ? '' : `    if (water.body.y * waterDepth > 0.03) {
      visibility = softShadowVisibility(input.worldPosition, normal, 1.5 + min(water.body.y * waterDepth * 6.0, 8.0));
    }
`;
  return `  let waterSurfaceLevel = select(-1.0e9, waterLevelAt(input.worldPosition), water.body.z > 0.5);
  if (input.worldPosition.y < waterSurfaceLevel) {
    waterDepth = waterSurfaceLevel - input.worldPosition.y;
    waterTransmittance = exp(-water.absorption.xyz * waterDepth);
${murky}    waterShadowVisibility = visibility;
    let sunSine = sqrt(max(1.0 - pow(normalize(lightDirection).y, 2.0), 0.0)) / 1.33;
    waterSunTransmittance = exp(-(water.absorption.xyz + vec3<f32>(0.9 * water.body.y * (1.0 - water.body.y))) * waterDepth / sqrt(1.0 - sunSine * sunSine));
    if (water.caustics.z > 0.0) {
      waterSunTransmittance *= causticGain(input.worldPosition, waterDepth, normalize(lightDirection));
    }
    waterScatterShare = water.body.y * (1.0 - exp(-0.4 * water.body.y * waterDepth));
  }
  keyColor = keyColor * waterSunTransmittance;
`;
}

const KEY_RESPONSE = `  let waterKeyResponse = keyColor / mix(vec3<f32>(5.2, 4.7, 4.1), vec3<f32>(3.7, 3.4, 2.9), worldMode) * mix(daylight, 1.0, worldMode);
`;

const AFTER_EMISSION_COLUMN = `  if (waterDepth > 0.0) {
    let scatteredLight = (keyColor * max(normalize(lightDirection).y, 0.0) * 0.1 + vec3<f32>(0.04) * ambientIntensity) * exp(-water.absorption.xyz * 1.5);
    radiance = radiance * waterTransmittance + scatteredLight * (vec3<f32>(1.0) - waterTransmittance) * (0.25 + water.body.y);
    radiance += color * waterKeyResponse / max(waterSunTransmittance, vec3<f32>(0.0001)) * max(dot(normal, normalize(lightDirection)), 0.0) * waterShadowVisibility * waterScatterShare * 3.4 * exp(-water.absorption.xyz);
  }
`;

function afterEmissionSurface(refractive) {
  const refractCode = refractive
    ? `    if (water.absorption.w > 0.5 && alphaMode > 1.5) {
      radiance = radiance * alpha + refractedBackground(radiance, input.worldPosition, normal, viewDirection, exposure, hdrEnabled, input.clipPosition.xy) * (1.0 - alpha);
      alpha = 1.0;
    }
`
    : '';
  return `  {
    let cosine = max(dot(normal, viewDirection), 0.0);
    let reflectivity = (0.02 + 0.98 * pow(1.0 - cosine, 5.0)) * (1.0 - waterFoam);
    var mirrorDirection = reflect(-viewDirection, normal);
    mirrorDirection.y = max(mirrorDirection.y, 0.02);
    var skyColor = mix(frame.fogAndFloor.xyz, vec3<f32>(0.40, 0.63, 0.78) * daylight, smoothstep(0.0, 0.65, mirrorDirection.y));
    if (environmentEnabled) {
      skyColor = environmentRadiance(mirrorDirection, 0.05 * specularLevelMax());
    }
    radiance = mix(radiance * 0.08 * cosine + color * exp(-water.absorption.xyz * 1.2) * (0.28 + 0.38 * water.body.y) * ambientIntensity * daylight, skyColor * ambientIntensity, clamp(reflectivity, 0.0, 1.0));
    if (waterRampOwns > 0.5) {
      radiance = waterRampRadiance * (1.0 - waterFoam);
    }
    let sunDirection = normalize(lightDirection);
    let halfVector = normalize(sunDirection + viewDirection);
    let glintSharpness = 1.0 / (1.0 / 500.0 + 0.35 * waterLostVariance);
    let glintShape = pow(max(dot(normal, halfVector), 0.0), glintSharpness);
    let glintFresnel = 0.02 + 0.98 * pow(1.0 - max(dot(halfVector, viewDirection), 0.0), 5.0);
    radiance += vec3<f32>(1.0, 0.9, 0.7) * glintShape * (0.5 + 40.0 * glintFresnel) * 6.0 * waterKeyResponse * (1.0 - waterFoam);
    radiance *= 1.0 - waterFoam;
    radiance += mix(vec3<f32>(0.85, 0.9, 0.95), water.contactColor.xyz, waterContactShare) * waterFoam * (max(dot(normal, sunDirection), 0.0) * waterKeyResponse + 0.35 * daylight * ambientIntensity);
    radiance *= vec3<f32>(1.0) + (water.foamColor.xyz - vec3<f32>(1.0)) * waterFoam * (1.0 - waterContactShare);
    if (water.glintEdge.x > 0.0 || water.glintSparkle.w > 0.0) {
      let glintTint = vec3<f32>(1.0, 0.92, 0.78) * waterKeyResponse * (1.0 - waterFoam) * step(0.0, sunDirection.y);
      if (water.glintEdge.x > 0.0) {
        let lobe = waterGlintLobe(normal, viewDirection, sunDirection, waterLostVariance);
        let edgeWidth = 1.5 * fwidth(lobe) + 0.01;
        let edgeFresnel = 0.02 + 0.98 * pow(1.0 - max(dot(normalize(sunDirection + viewDirection), viewDirection), 0.0), 5.0);
        radiance = max(radiance - vec3<f32>(1.0, 0.9, 0.7) * lobe * (0.5 + 40.0 * edgeFresnel) * 6.0 * waterKeyResponse * (1.0 - waterFoam), vec3<f32>(0.0));
        radiance += glintTint * smoothstep(water.glintEdge.x - edgeWidth, water.glintEdge.x + edgeWidth, lobe) * water.glintEdge.y * 4.0;
      }
      if (water.glintSparkle.w > 0.0) {
        radiance += glintTint * waterGlintSparkles(normal, viewDirection, sunDirection, waterPositionDx, waterPositionDy, input.worldPosition.xz, waterTime) * water.glintSparkle.w * 12.0 * visibility;
      }
    }
${refractCode}  }
`;
}

// Opaque and masked non-water surfaces store their signed height relative to water.body.x in alpha for refractive water & contact foam.
const FINAL_BODY_ALPHA = `  if (water.absorption.w > 0.5 && alphaMode < 1.5) {
    if (waterDepth > 0.0) {
      alpha = 0.5 + 0.498 * clamp(waterDepth / 8.0, 0.0, 1.0);
    } else if (input.worldPosition.y >= water.body.x - 0.02) {
      alpha = 0.5 - 0.498 * clamp(max(input.worldPosition.y - water.body.x, 0.0) / 8.0, 0.0, 1.0);
    }
  }
`;

/**
 * The WGSL pieces `createWebGpuOpaqueShader` splices in. `surface` is true for a batch of water parts and false for batches
 * under a water body. `refractive` enables opaque-scene refraction and contact foam on blended water surfaces.
 */
export function waterShaderParts({ surface, cascaded = false, refractive = false, compositeMode = 0 }) {
  const surfaceRefract = Boolean(surface && refractive);
  return {
    surface,
    header: 'diagnostic(off, derivative_uniformity);\n',
    bindings: WATER_BINDINGS + (surfaceRefract ? WATER_SCENE_BINDING_WGSL : ''),
    functions: `${BODY_FUNCTIONS}${surface ? SURFACE_FUNCTIONS : CAUSTIC_FUNCTIONS}${surfaceRefract ? REFRACTION_AND_CONTACT_FUNCTIONS : ''}${cascaded ? '' : SOFT_SHADOW_FUNCTION}`,
    vertexInput: surface ? '\n  @location(6) skyVisibility: f32,' : '',
    vertexOutputField: surface ? '\n  @location(6) skyVisibility: f32,' : '',
    vertexAssign: surface ? '\n  output.skyVisibility = skyVisibility;' : '',
    vertexDisplace: surface ? VERTEX_SWELL : '',
    state: surface ? STATE : STATE_BODY_ONLY,
    surfaceBlock: surface ? surfaceBlock(surfaceRefract) : '',
    visibility: visibilityBlock(surface, cascaded),
    afterEmission: `${KEY_RESPONSE}${surface ? afterEmissionSurface(surfaceRefract) : AFTER_EMISSION_COLUMN}`,
    finalBlock: !surface && compositeMode === 0 ? FINAL_BODY_ALPHA : '',
    fogOwned: surface ? 'waterRampOwns' : '0.0',
  };
}
