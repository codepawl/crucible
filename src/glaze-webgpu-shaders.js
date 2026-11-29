import { AGX_CONSTANTS, NEUTRAL_CONSTANTS } from './view-transform.js';
import { VIEW_TRANSFORM_NAMES } from './view-transform-names.js';
import { MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS } from './light-limits.js';

export const WEBGPU_INSTANCE_FLOATS = 40;
export const WEBGPU_INSTANCE_BYTES = WEBGPU_INSTANCE_FLOATS * 4;
// Offsets inside FrameUniforms (vec4-aligned floats matching FRAME_UNIFORMS_WGSL).
export const FRAME_UNIFORM_OFFSETS = Object.freeze({
  viewProjection: 0,
  lightProjection: 16,
  inverseViewProjection: 32,
  eyeAndExposure: 48,
  lightDirectionAndBias: 52,
  keyColorAndFill: 56,
  ambientAndWorld: 60,
  fogAndFloor: 64,
  skyTopAndTime: 68,
  skyBottomAndDaylight: 72,
  fillColor0: 76,
  fillColor1: 80,
  ambientSkyAndMix: 84,
  ambientGroundDelta: 88,
  lightCounts: 92,
  pointPositions: 96,
  pointColors: 96 + MAX_POINT_LIGHTS * 4,
  pointRadiiPacked: 96 + MAX_POINT_LIGHTS * 8,
  spotPositions: 96 + MAX_POINT_LIGHTS * 8 + MAX_POINT_LIGHTS,
  spotColors: 96 + MAX_POINT_LIGHTS * 8 + MAX_POINT_LIGHTS + MAX_SPOT_LIGHTS * 4,
  spotDirections: 96 + MAX_POINT_LIGHTS * 8 + MAX_POINT_LIGHTS + MAX_SPOT_LIGHTS * 8,
  spotParameters: 96 + MAX_POINT_LIGHTS * 8 + MAX_POINT_LIGHTS + MAX_SPOT_LIGHTS * 12,
});
export const FRAME_UNIFORM_FLOATS = 96 + MAX_POINT_LIGHTS * 8 + MAX_POINT_LIGHTS + MAX_SPOT_LIGHTS * 16;
export const FRAME_UNIFORM_BYTES = FRAME_UNIFORM_FLOATS * 4;

const FORMAT_NUMBER = value => (Number.isInteger(value) ? `${value}.0` : String(value));
const WGSL_VECTOR3 = values => `vec3<f32>(${values.map(FORMAT_NUMBER).join(', ')})`;
const WGSL_MATRIX3 = columns => `mat3x3<f32>(${columns.map(WGSL_VECTOR3).join(', ')})`;

const AGX_TOE = {
  scale: FORMAT_NUMBER(AGX_CONSTANTS.toe.scale),
  power: FORMAT_NUMBER(AGX_CONSTANTS.toe.power),
  inversePower: FORMAT_NUMBER(1 / AGX_CONSTANTS.toe.power),
};
const AGX_SHOULDER = {
  scale: FORMAT_NUMBER(AGX_CONSTANTS.shoulder.scale),
  power: FORMAT_NUMBER(AGX_CONSTANTS.shoulder.power),
  inversePower: FORMAT_NUMBER(1 / AGX_CONSTANTS.shoulder.power),
};

const VIEW_TRANSFORM_WGSL = {
  aces: `fn selectedViewTransform(color: vec3<f32>) -> vec3<f32> {
  let clampedInput = max(color, vec3<f32>(0.0));
  return clamp((clampedInput * (2.51 * clampedInput + 0.03)) / (clampedInput * (2.43 * clampedInput + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}`,
  agx: `const agxInset: mat3x3<f32> = ${WGSL_MATRIX3(AGX_CONSTANTS.inset)};
const agxOutset: mat3x3<f32> = ${WGSL_MATRIX3(AGX_CONSTANTS.outset)};
fn agxCurve(value: vec3<f32>) -> vec3<f32> {
  let distanceFromPivot = ${FORMAT_NUMBER(AGX_CONSTANTS.slope)} * (value - ${FORMAT_NUMBER(AGX_CONSTANTS.pivot[0])});
  let above = max(distanceFromPivot, vec3<f32>(0.0)) / ${AGX_SHOULDER.scale};
  let below = max(-distanceFromPivot, vec3<f32>(0.0)) / ${AGX_TOE.scale};
  let rise = ${AGX_SHOULDER.scale} * above / pow(vec3<f32>(1.0) + pow(above, vec3<f32>(${AGX_SHOULDER.power})), vec3<f32>(${AGX_SHOULDER.inversePower}));
  let fall = ${AGX_TOE.scale} * below / pow(vec3<f32>(1.0) + pow(below, vec3<f32>(${AGX_TOE.power})), vec3<f32>(${AGX_TOE.inversePower}));
  return vec3<f32>(${FORMAT_NUMBER(AGX_CONSTANTS.pivot[1])}) + rise - fall;
}
fn selectedViewTransform(inputColor: vec3<f32>) -> vec3<f32> {
  var working = agxInset * max(inputColor, vec3<f32>(0.0));
  working = clamp((log2(max(working, vec3<f32>(1e-10))) - ${FORMAT_NUMBER(AGX_CONSTANTS.minimumEv)}) / ${FORMAT_NUMBER(AGX_CONSTANTS.maximumEv - AGX_CONSTANTS.minimumEv)}, vec3<f32>(0.0), vec3<f32>(1.0));
  working = pow(max(agxCurve(working), vec3<f32>(0.0)), vec3<f32>(${FORMAT_NUMBER(AGX_CONSTANTS.encodingPower)}));
  return clamp(agxOutset * working, vec3<f32>(0.0), vec3<f32>(1.0));
}`,
  neutral: `fn selectedViewTransform(inputColor: vec3<f32>) -> vec3<f32> {
  var color = max(inputColor, vec3<f32>(0.0));
  let lowest = min(color.r, min(color.g, color.b));
  let offset = select(0.04, lowest - 6.25 * lowest * lowest, lowest < 0.08);
  color -= vec3<f32>(offset);
  let peak = max(color.r, max(color.g, color.b));
  if (peak < ${FORMAT_NUMBER(NEUTRAL_CONSTANTS.startCompression)}) {
    return clamp(color, vec3<f32>(0.0), vec3<f32>(1.0));
  }
  let compressionDistance = ${FORMAT_NUMBER(1 - NEUTRAL_CONSTANTS.startCompression)};
  let newPeak = 1.0 - compressionDistance * compressionDistance / (peak + compressionDistance - ${FORMAT_NUMBER(NEUTRAL_CONSTANTS.startCompression)});
  color *= newPeak / peak;
  let desaturate = 1.0 - 1.0 / (${FORMAT_NUMBER(NEUTRAL_CONSTANTS.desaturation)} * (peak - newPeak) + 1.0);
  return clamp(mix(color, vec3<f32>(newPeak), desaturate), vec3<f32>(0.0), vec3<f32>(1.0));
}`,
  standard: `fn selectedViewTransform(inputColor: vec3<f32>) -> vec3<f32> {
  let clipped = clamp(inputColor, vec3<f32>(0.0), vec3<f32>(1.0));
  let encoded = mix(clipped * 12.92, 1.055 * pow(clipped, vec3<f32>(1.0 / 2.4)) - 0.055, step(vec3<f32>(0.0031308), clipped));
  return pow(encoded, vec3<f32>(2.2));
}`,
};

const INSTANCE_STRUCT_WGSL = `struct InstanceRecord {
  modelMatrix: mat4x4<f32>,
  normalColumn0: vec4<f32>,
  normalColumn1: vec4<f32>,
  normalColumn2: vec4<f32>,
  colorAndMetallic: vec4<f32>,
  surfaceAndFlags: vec4<f32>,
  emissiveAndBaseMap: vec4<f32>,
};`;

const FRAME_UNIFORMS_WGSL = `struct FrameUniforms {
  viewProjection: mat4x4<f32>,
  lightProjection: mat4x4<f32>,
  inverseViewProjection: mat4x4<f32>,
  eyeAndExposure: vec4<f32>,
  lightDirectionAndBias: vec4<f32>,
  keyColorAndFill: vec4<f32>,
  ambientAndWorld: vec4<f32>,
  fogAndFloor: vec4<f32>,
  skyTopAndTime: vec4<f32>,
  skyBottomAndDaylight: vec4<f32>,
  fillColor0: vec4<f32>,
  fillColor1: vec4<f32>,
  ambientSkyAndMix: vec4<f32>,
  ambientGroundDelta: vec4<f32>,
  lightCounts: vec4<u32>,
  pointPositions: array<vec4<f32>, ${MAX_POINT_LIGHTS}>,
  pointColors: array<vec4<f32>, ${MAX_POINT_LIGHTS}>,
  pointRadiiPacked: array<vec4<f32>, ${MAX_POINT_LIGHTS / 4}>,
  spotPositions: array<vec4<f32>, ${MAX_SPOT_LIGHTS}>,
  spotColors: array<vec4<f32>, ${MAX_SPOT_LIGHTS}>,
  spotDirections: array<vec4<f32>, ${MAX_SPOT_LIGHTS}>,
  spotParameters: array<vec4<f32>, ${MAX_SPOT_LIGHTS}>,
};`;

/** WGSL fullscreen procedural sky shader matching `skyFragment` in `src/post.js`. */
export function createWebGpuSkyShader() {
  return `${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;

struct SkyVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> SkyVertexOutput {
  let cornerX = f32(i32(vertexIndex & 1u) * 4 - 1);
  let cornerY = f32(i32(vertexIndex >> 1u) * 4 - 1);
  var output: SkyVertexOutput;
  output.clipPosition = vec4<f32>(cornerX, cornerY, 1.0, 1.0);
  output.ndc = vec2<f32>(cornerX, cornerY);
  return output;
}

fn skyNoise(position: vec2<f32>) -> f32 {
  return sin(position.x * 2.1 + sin(position.y * 1.3)) * 0.5 + sin(position.y * 2.8 - position.x * 0.8) * 0.3;
}

@fragment
fn fragmentMain(input: SkyVertexOutput) -> @location(0) vec4<f32> {
  let world = frame.inverseViewProjection * vec4<f32>(input.ndc, 1.0, 1.0);
  let direction = normalize(world.xyz / world.w - frame.eyeAndExposure.xyz);
  let height = clamp(direction.y * 1.3 + 0.12, 0.0, 1.0);
  let skyTop = frame.skyTopAndTime.xyz;
  let skyBottom = frame.skyBottomAndDaylight.xyz;
  let daylight = frame.skyBottomAndDaylight.w;
  var color = mix(skyBottom, skyTop, pow(height, 0.6));
  let sun = max(dot(direction, normalize(frame.lightDirectionAndBias.xyz)), 0.0);
  color += vec3<f32>(1.0, 0.72, 0.35) * pow(sun, 300.0) * 0.7 * daylight;
  color += vec3<f32>(0.30, 0.22, 0.12) * pow(sun, 8.0) * daylight;
  let cloudPosition = direction.xz / max(0.08, direction.y) * 0.5 + vec2<f32>(frame.skyTopAndTime.w * 0.006, 0.0);
  var cloud = smoothstep(0.1, 0.55, skyNoise(cloudPosition) + skyNoise(cloudPosition * 2.4) * 0.25);
  cloud *= smoothstep(0.02, 0.22, direction.y) * (1.0 - smoothstep(0.5, 0.95, direction.y));
  color = mix(color, mix(skyBottom, vec3<f32>(0.94, 0.93, 0.85), 0.7), cloud * 0.28 * daylight);
  return vec4<f32>(color, 1.0);
}`;
}

/** WGSL vertex + depth-only shadow pass shader reading instanced transforms from `@group(1)`. */
export function createWebGpuShadowShader() {
  return `${FRAME_UNIFORMS_WGSL}
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;

@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
  @builtin(instance_index) instanceIndex: u32,
) -> @builtin(position) vec4<f32> {
  let instance = instances[instanceIndex];
  let world = instance.modelMatrix * vec4<f32>(position, 1.0);
  var clipPosition = frame.lightProjection * world;
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);
  return clipPosition;
}`;
}

/** WGSL opaque PBR + directional shadow shader matching `src/shaders.js` for the chosen view transform. */
export function createWebGpuOpaqueShader({ viewTransform = 'aces' } = {}) {
  if (!VIEW_TRANSFORM_NAMES.includes(viewTransform)) {
    throw new RangeError(`viewTransform must be one of ${VIEW_TRANSFORM_NAMES.join(', ')}.`);
  }
  return `${FRAME_UNIFORMS_WGSL}
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var shadowMap: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;
@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;
@group(2) @binding(0) var baseMap: texture_2d<f32>;
@group(2) @binding(1) var baseSampler: sampler;

const PI: f32 = 3.14159265359;

struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) worldPosition: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) textureUv: vec2<f32>,
  @location(3) shadowPosition: vec4<f32>,
  @location(4) baseColor: vec3<f32>,
  @location(5) emissiveColor: vec3<f32>,
  @location(6) surfaceData: vec4<f32>,
  @location(7) @interpolate(flat) flags: vec2<f32>,
};

@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @builtin(instance_index) instanceIndex: u32,
) -> VertexOutput {
  let instance = instances[instanceIndex];
  let normalMatrix = mat3x3<f32>(
    instance.normalColumn0.xyz,
    instance.normalColumn1.xyz,
    instance.normalColumn2.xyz,
  );
  let world = instance.modelMatrix * vec4<f32>(position, 1.0);
  var clipPosition = frame.viewProjection * world;
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);
  var output: VertexOutput;
  output.clipPosition = clipPosition;
  output.worldPosition = world.xyz;
  output.worldNormal = normalize(normalMatrix * normal);
  output.textureUv = uv;
  output.shadowPosition = frame.lightProjection * world;
  output.baseColor = instance.colorAndMetallic.rgb;
  output.emissiveColor = instance.emissiveAndBaseMap.rgb;
  output.surfaceData = vec4<f32>(
    instance.colorAndMetallic.w,
    instance.surfaceAndFlags.x,
    instance.surfaceAndFlags.y,
    instance.surfaceAndFlags.z,
  );
  output.flags = vec2<f32>(instance.surfaceAndFlags.w, instance.emissiveAndBaseMap.w);
  return output;
}

fn fresnel(cosine: f32, reflectance: vec3<f32>) -> vec3<f32> {
  return reflectance + (vec3<f32>(1.0) - reflectance) * pow(1.0 - cosine, 5.0);
}

fn illuminate(
  normal: vec3<f32>,
  viewDirection: vec3<f32>,
  lightDirection: vec3<f32>,
  radiance: vec3<f32>,
  color: vec3<f32>,
  metallic: f32,
  roughness: f32,
) -> vec3<f32> {
  let normalLight = max(dot(normal, lightDirection), 0.0);
  if (normalLight == 0.0) {
    return vec3<f32>(0.0);
  }
  let halfway = normalize(viewDirection + lightDirection);
  let normalView = max(dot(normal, viewDirection), 0.001);
  let normalHalf = max(dot(normal, halfway), 0.0);
  let alpha = roughness * roughness;
  let denominator = normalHalf * normalHalf * (alpha * alpha - 1.0) + 1.0;
  let distribution = alpha * alpha / max(PI * denominator * denominator, 0.00001);
  let masking = pow(roughness + 1.0, 2.0) / 8.0;
  var geometry = normalView / (normalView * (1.0 - masking) + masking);
  geometry *= normalLight / (normalLight * (1.0 - masking) + masking);
  let visibilityDenominator = max(4.0 * normalView * normalLight, 0.001);
  let baseReflectance = mix(vec3<f32>(0.04), color, metallic);
  let reflectance = fresnel(max(dot(halfway, viewDirection), 0.0), baseReflectance);
  let specular = distribution * geometry * reflectance / visibilityDenominator;
  let diffuse = (vec3<f32>(1.0) - reflectance) * (1.0 - metallic) * color / PI;
  return (diffuse + specular) * radiance * normalLight;
}

fn shadowVisibility(shadowPosition: vec4<f32>, normal: vec3<f32>, shadowBlind: bool) -> f32 {
  let ndc = shadowPosition.xyz / shadowPosition.w;
  // OpenGL shadow ortho maps z in [-1, 1] -> [0, 1]; WebGPU render-to-texture flips Y so top NDC (+1) is v = 0.
  let projectedUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let projectedZ = ndc.z * 0.5 + 0.5;
  let cosine = max(dot(normal, normalize(frame.lightDirectionAndBias.xyz)), 0.05);
  let bias = frame.lightDirectionAndBias.w * clamp(sqrt(1.0 - cosine * cosine) / cosine, 0.25, 4.0);
  let mapSize = vec2<f32>(textureDimensions(shadowMap, 0));
  let texel = vec2<f32>(1.0) / max(mapSize, vec2<f32>(1.0));
  let clampedUv = clamp(projectedUv, vec2<f32>(0.0), vec2<f32>(1.0));
  var visibilitySum = 0.0;
  for (var row = -1; row <= 1; row += 1) {
    for (var column = -1; column <= 1; column += 1) {
      let tapUv = clamp(clampedUv + vec2<f32>(f32(column), -f32(row)) * texel * 2.5, vec2<f32>(0.0), vec2<f32>(1.0));
      visibilitySum += textureSampleCompareLevel(shadowMap, shadowSampler, tapUv, projectedZ - bias);
    }
  }
  let inBounds = projectedZ >= 0.0 && projectedZ <= 1.0 && all(projectedUv >= vec2<f32>(0.0)) && all(projectedUv <= vec2<f32>(1.0));
  let enabled = !shadowBlind && frame.lightCounts.w != 0u && inBounds;
  return select(1.0, visibilitySum / 9.0, enabled);
}

fn localAttenuation(distanceSquared: f32, range: f32, radius: f32) -> f32 {
  var cutoff = 1.0;
  if (range > 0.0) {
    let squaredRatio = distanceSquared / (range * range);
    let fade = max(1.0 - squaredRatio * squaredRatio, 0.0);
    cutoff = fade * fade;
  }
  return cutoff / max(distanceSquared, radius * radius);
}

fn studioEnvironment(direction: vec3<f32>, roughness: f32) -> vec3<f32> {
  var color = mix(vec3<f32>(0.025, 0.035, 0.045), vec3<f32>(0.22, 0.25, 0.27), smoothstep(-0.3, 0.8, direction.y));
  let blur = roughness * 0.35;
  let keyHighlight = smoothstep(0.80 - blur, 0.87, dot(direction, normalize(vec3<f32>(-3.0, 5.0, 4.0))));
  let rimHighlight = smoothstep(0.90 - blur, 0.97, dot(direction, normalize(vec3<f32>(4.0, 2.0, -3.0))));
  let strip = exp(-pow((direction.x + 0.6) / (0.035 + blur), 2.0)) * smoothstep(-0.1, 0.6, direction.y);
  return color + keyHighlight * vec3<f32>(2.8, 2.2, 1.6) + rimHighlight * vec3<f32>(0.5, 1.6, 1.5) + strip * vec3<f32>(0.7);
}

${VIEW_TRANSFORM_WGSL[viewTransform]}

fn displayRadiance(radiance: vec3<f32>, exposure: f32) -> vec3<f32> {
  return pow(selectedViewTransform(radiance * exposure), vec3<f32>(1.0 / 2.2));
}

fn pointLightRadiusAt(index: u32) -> f32 {
  let packed = frame.pointRadiiPacked[index / 4u];
  let lane = index % 4u;
  if (lane == 0u) { return packed.x; }
  if (lane == 1u) { return packed.y; }
  if (lane == 2u) { return packed.z; }
  return packed.w;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  let sampledBase = textureSample(baseMap, baseSampler, input.textureUv);
  let normal = normalize(input.worldNormal);
  let eye = frame.eyeAndExposure.xyz;
  let exposure = frame.eyeAndExposure.w;
  let viewDirection = normalize(eye - input.worldPosition);

  var color = input.baseColor;
  if (input.flags.y > 0.5) {
    color *= sampledBase.rgb;
  }
  let emission = input.emissiveColor * input.surfaceData.z;
  let tag = input.surfaceData.w;
  if (tag > 9.5 && tag < 10.5) {
    let unlitRadiance = color * exposure + emission;
    return vec4<f32>(pow(max(unlitRadiance, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
  }

  let metallic = input.surfaceData.x;
  let roughness = clamp(input.surfaceData.y, 0.075, 1.0);
  let worldMode = frame.ambientAndWorld.y;
  let daylight = frame.ambientAndWorld.z;
  let ambientIntensity = frame.ambientAndWorld.x;
  let fillIntensity = frame.keyColorAndFill.w;
  let keyColor = frame.keyColorAndFill.xyz;
  let lightDirection = frame.lightDirectionAndBias.xyz;
  let shadowBlind = input.flags.x > 0.5 || frame.ambientAndWorld.w > 0.5;
  let visibility = shadowVisibility(input.shadowPosition, normal, shadowBlind);

  var radiance = illuminate(normal, viewDirection, normalize(lightDirection), keyColor * visibility, color, metallic, roughness);
  let fill0 = mix(frame.fillColor0.xyz, vec3<f32>(0.12, 0.17, 0.20) * daylight, worldMode) * fillIntensity;
  let fill1 = frame.fillColor1.xyz * mix(1.0, 0.25 * daylight, worldMode) * fillIntensity;
  radiance += illuminate(normal, viewDirection, normalize(vec3<f32>(4.0, 2.0, -3.0)), fill0, color, metallic, roughness);
  radiance += illuminate(normal, viewDirection, normalize(vec3<f32>(1.0, 2.0, 5.0)), fill1, color, metallic, roughness);

  let pointCount = min(frame.lightCounts.x, ${MAX_POINT_LIGHTS}u);
  for (var index = 0u; index < pointCount; index += 1u) {
    let offset = frame.pointPositions[index].xyz - input.worldPosition;
    let distanceSquared = dot(offset, offset);
    if (distanceSquared < 1e-12 || frame.pointColors[index].w == 0.0) {
      continue;
    }
    let attenuation = localAttenuation(distanceSquared, frame.pointPositions[index].w, pointLightRadiusAt(index));
    if (attenuation == 0.0) {
      continue;
    }
    let lightRadiance = frame.pointColors[index].rgb * frame.pointColors[index].w * attenuation;
    radiance += illuminate(normal, viewDirection, offset * inverseSqrt(distanceSquared), lightRadiance, color, metallic, roughness);
  }

  let spotCount = min(frame.lightCounts.y, ${MAX_SPOT_LIGHTS}u);
  for (var index = 0u; index < spotCount; index += 1u) {
    let offset = frame.spotPositions[index].xyz - input.worldPosition;
    let distanceSquared = dot(offset, offset);
    if (distanceSquared < 1e-12 || frame.spotColors[index].w == 0.0) {
      continue;
    }
    let toLight = offset * inverseSqrt(distanceSquared);
    let coneCosine = dot(-toLight, frame.spotDirections[index].xyz);
    let cone = smoothstep(frame.spotDirections[index].w, frame.spotParameters[index].y, coneCosine);
    let attenuation = localAttenuation(distanceSquared, frame.spotPositions[index].w, frame.spotParameters[index].x) * cone;
    if (attenuation == 0.0) {
      continue;
    }
    let lightRadiance = frame.spotColors[index].rgb * frame.spotColors[index].w * attenuation;
    radiance += illuminate(normal, viewDirection, toLight, lightRadiance, color, metallic, roughness);
  }

  let baseReflectance = mix(vec3<f32>(0.04), color, metallic);
  let reflectance = fresnel(max(dot(normal, viewDirection), 0.0), baseReflectance);
  let reflected = reflect(-viewDirection, normal);
  let fogColor = frame.fogAndFloor.xyz;
  let surroundings = select(
    studioEnvironment(reflected, roughness),
    mix(fogColor * 0.8, vec3<f32>(0.20, 0.38, 0.52) * 1.6, smoothstep(-0.15, 0.7, reflected.y)),
    worldMode > 0.5,
  );
  radiance += surroundings * reflectance * (1.0 - roughness * 0.55) * mix(1.0, 0.5 * daylight, worldMode) * ambientIntensity;
  radiance += color * (1.0 - metallic) * mix(vec3<f32>(0.16, 0.20, 0.22), vec3<f32>(0.19, 0.25, 0.30) * max(daylight, 0.08), worldMode) * (0.45 + 0.55 * max(normal.y, 0.0)) * ambientIntensity;
  radiance += emission;

  var outputColor = vec4<f32>(displayRadiance(radiance, exposure), 1.0);
  if (tag > 1.5 && tag < 2.5) {
    let distanceFade = exp(-length(input.worldPosition.xz) * 0.08);
    let contact = 1.0 - 0.1 * exp(-dot(input.worldPosition.xz, input.worldPosition.xz) * 1.4);
    var floorColor = mix(vec3<f32>(0.145, 0.162, 0.177), vec3<f32>(0.17, 0.19, 0.205), distanceFade);
    floorColor = clamp(floorColor * color / vec3<f32>(0.04, 0.05, 0.06), vec3<f32>(0.0), vec3<f32>(1.0));
    outputColor = vec4<f32>(floorColor * (0.72 + 0.28 * visibility) * contact, 1.0);
  }
  return outputColor;
}`;
}
