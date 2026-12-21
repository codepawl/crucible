import { WEAR_NOISE_WGSL } from './glaze-webgpu-wetness-wgsl.js';
import { WEAR_FIELDS_WGSL, WEAR_VERTEX_WGSL, WEAR_SURFACE_WGSL } from './glaze-webgpu-wear.js';
import { SURFACE_COVER_FIELDS_WGSL, SURFACE_COVER_FOOTPRINT_WGSL, SURFACE_COVER_FUNCTIONS_WGSL, surfaceCoverSurfaceWgsl } from './glaze-webgpu-surface-cover.js';
import {
  IRRADIANCE_GRID_BINDINGS_WGSL,
  IRRADIANCE_GRID_FUNCTIONS_WGSL,
  IRRADIANCE_GRID_OCCLUSION_WGSL,
  IRRADIANCE_GRID_RADIANCE_WGSL,
} from './glaze-webgpu-irradiance-grid.js';
import {
  LAYER_FIELDS_WGSL,
  layerClearCoatCallWgsl,
  layerEmissionHookWgsl,
  layerFunctionsWgsl,
  layerMainSetupWgsl,
  layerMapBindingsWgsl,
  layerMapSamplesWgsl,
  layerSheenCallWgsl,
} from './glaze-webgpu-layers.js';
import { rankedPositionWgsl } from './glaze-webgpu-flush.js';
import { PROFILE_FLOATS, PROFILE_TABLE_WGSL, PROFILE_GAIN_WGSL } from './glaze-webgpu-light-profiles.js';
import { GROUND_FOOTPRINT_WGSL, GROUND_SURFACE_WGSL, MOSS_LIGHT_WGSL } from './glaze-webgpu-ground-detail.js';
import { TERRAIN_NOISE_WGSL } from './glaze-webgpu-terrain-noise.js';
import {
  MATERIAL_MAP_BINDINGS_WGSL,
  MATERIAL_MAP_FADE_WGSL,
  MATERIAL_MAP_NORMAL_WGSL,
  MATERIAL_MAP_NO_NORMAL_WGSL,
  MATERIAL_MAP_OCCLUSION_WGSL,
  materialMapRoughnessWgsl,
  MATERIAL_MAP_SAMPLES_WGSL,
  SECOND_UV_SAMPLES_WGSL,
  normalUvWgsl,
} from './glaze-webgpu-material-map-wgsl.js';
import { TANGENT_FRAGMENT_WGSL, TANGENT_VERTEX_INPUT_WGSL, TANGENT_VERTEX_OUTPUT_WGSL, tangentVertexAssignWgsl, withSuppliedTangents } from './glaze-webgpu-tangents.js';
import { LIGHT_BINDINGS_WGSL, LIGHT_RADIANCE_WGSL, LIGHT_SAMPLE_WGSL, LIGHT_VERTEX_ASSIGN_WGSL, LIGHT_VERTEX_INPUT_WGSL, LIGHT_VERTEX_OUTPUT_WGSL } from './glaze-webgpu-light-map.js';
import { DETAIL_BINDINGS_WGSL, detailNormalWgsl, DETAIL_ROUGHNESS_WGSL, detailSampleWgsl } from './glaze-webgpu-detail-wgsl.js';
import {
  ENVIRONMENT_BRDF_SIZE,
  ENVIRONMENT_IRRADIANCE_HEIGHT,
  ENVIRONMENT_IRRADIANCE_WIDTH,
  ENVIRONMENT_LOOKUP_HEIGHT,
  ENVIRONMENT_LOOKUP_WIDTH,
} from './environment-shading.js';
import { AGX_CONSTANTS, FILMIC_CONSTANTS, NEUTRAL_CONSTANTS } from './view-transform.js';
import { VIEW_TRANSFORM_NAMES } from './view-transform-names.js';
import { MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS } from './light-limits.js';
import { WEBGPU_DEFORM_WGSL } from './glaze-webgpu-deformation.js';
import { PROBE_BINDINGS_WGSL, PROBE_FUNCTIONS_WGSL } from './glaze-webgpu-probe-wgsl.js';
import { WEBGPU_INSTANCE_BYTES, WEBGPU_INSTANCE_FLOATS } from './glaze-webgpu-resources.js';
import { CLIP_BINDINGS_WGSL, batchBindingsWgsl } from './glaze-webgpu-clip-planes.js';
import { clearCoatCallWgsl, CLEAR_COAT_WGSL } from './glaze-webgpu-surface-lobes.js';
import { SHEEN_CALL_WGSL, SHEEN_WGSL } from './glaze-webgpu-sheen.js';
import { LIGHT_LINK_WGSL, POINT_FIRST_BIT, SPOT_FIRST_BIT, lightLinkSkipWgsl } from './glaze-webgpu-light-links.js';
import { SUBSURFACE_CALL_WGSL, SUBSURFACE_WGSL } from './glaze-webgpu-subsurface.js';
import { AREA_LIGHT_FLOATS, AREA_LIGHT_LOOP_WGSL, AREA_LIGHT_STRUCT_WGSL, areaLightOffsets } from './glaze-webgpu-area-lights.js';
import { LOCAL_SHADOW_BINDINGS_WGSL, LOCAL_SHADOW_FUNCTIONS_WGSL } from './glaze-webgpu-local-shadows.js';
import {
  ASSEMBLY_VERTEX_WGSL,
  FIRE_SMOKE_FRAGMENT_WGSL,
  HAIR_BRANCH_WGSL,
  RETRO_VERTEX_SNAP_WGSL,
  TAG_UNIFORMS_STRUCT_WGSL,
  hairFunctionsWgsl,
  worldDeformVertexWgsl,
} from './glaze-webgpu-tags.js';
import {
  ALPHA_COVERAGE_DITHER_WGSL,
  CANOPY_SURFACE_WGSL,
  FOLIAGE_MIN_SKY_VISIBILITY,
  FOLIAGE_SHADOW_BIAS_SCALE,
  FOLIAGE_SUN_SPECULAR_SCALE,
  IMPOSTOR_FRAGMENT_BLEND_WGSL,
  IMPOSTOR_VERTEX_FUNCTIONS_WGSL,
  INVERT_MAT4_COLUMN2_WGSL,
  LEAF_TRANSMISSION_FUNCTIONS_WGSL,
  SKY_LOOP_FUNCTIONS_WGSL,
  WIND_FUNCTIONS_WGSL,
  WIND_UNIFORMS_STRUCT_WGSL,
  canopyLightWgsl,
} from './glaze-webgpu-foliage.js';

export { WEBGPU_INSTANCE_BYTES, WEBGPU_INSTANCE_FLOATS };

// Offsets inside FrameUniforms (vec4-aligned floats matching FRAME_UNIFORMS_WGSL).
const LIGHT_BLOCK_START = 96;
const SPOT_BLOCK_START = LIGHT_BLOCK_START + MAX_POINT_LIGHTS * 8 + MAX_POINT_LIGHTS;
const ENV_BLOCK_START = SPOT_BLOCK_START + MAX_SPOT_LIGHTS * 16;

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
  pointPositions: LIGHT_BLOCK_START,
  pointColors: LIGHT_BLOCK_START + MAX_POINT_LIGHTS * 4,
  pointRadiiPacked: LIGHT_BLOCK_START + MAX_POINT_LIGHTS * 8,
  spotPositions: SPOT_BLOCK_START,
  spotColors: SPOT_BLOCK_START + MAX_SPOT_LIGHTS * 4,
  spotDirections: SPOT_BLOCK_START + MAX_SPOT_LIGHTS * 8,
  spotParameters: SPOT_BLOCK_START + MAX_SPOT_LIGHTS * 12,
  hdrAndEnvironment: ENV_BLOCK_START,
  environmentRotationAndBg: ENV_BLOCK_START + 4,
  environmentDiffuseFrame: ENV_BLOCK_START + 8,
  environmentBounce: ENV_BLOCK_START + 12,
  sunMapDirection: ENV_BLOCK_START + 16,
  sunDiscRadiance: ENV_BLOCK_START + 20,
  ...areaLightOffsets(ENV_BLOCK_START + 24),
  profiles: ENV_BLOCK_START + 24 + AREA_LIGHT_FLOATS,
  armorColorAndInspection: ENV_BLOCK_START + 24 + AREA_LIGHT_FLOATS + PROFILE_FLOATS,
  armorSurfaceAndDeform: ENV_BLOCK_START + 24 + AREA_LIGHT_FLOATS + PROFILE_FLOATS + 4,
  explosionCenter: ENV_BLOCK_START + 24 + AREA_LIGHT_FLOATS + PROFILE_FLOATS + 8,
  windAndLoop: ENV_BLOCK_START + 24 + AREA_LIGHT_FLOATS + PROFILE_FLOATS + 12,
});
export const FRAME_UNIFORM_FLOATS = FRAME_UNIFORM_OFFSETS.windAndLoop + 4;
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
  filmic: `const filmicSamples = array<f32, ${FILMIC_CONSTANTS.encodedSamples.length}>(${FILMIC_CONSTANTS.encodedSamples.map(FORMAT_NUMBER).join(', ')});
fn filmicChannel(value: f32) -> f32 {
  let position = clamp((log2(max(value, 1e-10)) - ${FORMAT_NUMBER(FILMIC_CONSTANTS.minimumEv)}) / ${FORMAT_NUMBER(FILMIC_CONSTANTS.evRange)}, 0.0, 1.0) / ${FORMAT_NUMBER(FILMIC_CONSTANTS.lastPosition)};
  if (position >= 1.0) {
    return 1.0;
  }
  let scaled = position * ${FORMAT_NUMBER(FILMIC_CONSTANTS.encodedSamples.length - 1)};
  let index = u32(floor(scaled));
  let encoded = mix(filmicSamples[index], filmicSamples[index + 1u], scaled - f32(index));
  if (encoded <= 0.04045) {
    return encoded / 12.92;
  }
  return pow((encoded + 0.055) / 1.055, 2.4);
}
fn selectedViewTransform(inputColor: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(filmicChannel(inputColor.r), filmicChannel(inputColor.g), filmicChannel(inputColor.b));
}`,
};

function requireViewTransform(viewTransform) {
  if (!VIEW_TRANSFORM_NAMES.includes(viewTransform)) {
    throw new RangeError(`viewTransform must be one of ${VIEW_TRANSFORM_NAMES.join(', ')}.`);
  }
  return VIEW_TRANSFORM_WGSL[viewTransform];
}

export const INSTANCE_STRUCT_WGSL = `struct InstanceRecord {
  modelMatrix: mat4x4<f32>,
  normalColumn0: vec4<f32>,
  normalColumn1: vec4<f32>,
  normalColumn2: vec4<f32>,
  colorAndMetallic: vec4<f32>,
  surfaceAndFlags: vec4<f32>,
  emissiveAndBaseMap: vec4<f32>,
  alphaAndMaterial: vec4<f32>,
  coatLobe: vec4<f32>,
  sheenLobe: vec4<f32>,
  lightLinkingSlot: vec4<f32>,
  subsurfaceLobe: vec4<f32>,
  subsurfaceColor: vec4<f32>,
  moss: vec4<f32>,
  assemblyOffset: vec4<f32>,
  assemblyDetailOffset: vec4<f32>,
};`;

const frameUniforms = extra => `struct FrameUniforms {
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
  hdrAndEnvironment: vec4<f32>,
  environmentRotationAndBg: vec4<f32>,
  environmentDiffuseFrame: vec4<f32>,
  environmentBounce: vec4<f32>,
  sunMapDirection: vec4<f32>,
  sunDiscRadiance: vec4<f32>,
${AREA_LIGHT_STRUCT_WGSL}${PROFILE_TABLE_WGSL}${TAG_UNIFORMS_STRUCT_WGSL}${WIND_UNIFORMS_STRUCT_WGSL}${extra}};`;
export const FRAME_UNIFORMS_WGSL = frameUniforms('');
const LIGHT_FRAME_UNIFORMS_WGSL = frameUniforms('firstOrder: array<vec4<f32>, 4>,');

export const EQUIRECTANGULAR_WGSL = `
fn directionFromEquirectangular(coordinates: vec2<f32>) -> vec3<f32> {
  let azimuth = (coordinates.x - 0.5) * 6.28318530718;
  let polar = coordinates.y * 3.14159265359;
  return vec3<f32>(sin(polar) * sin(azimuth), cos(polar), -sin(polar) * cos(azimuth));
}

fn equirectangularFromDirection(direction: vec3<f32>) -> vec2<f32> {
  return vec2<f32>(
    atan2(direction.x, -direction.z) * 0.15915494309 + 0.5,
    acos(clamp(direction.y, -1.0, 1.0)) * 0.31830988618,
  );
}
`;

function fullscreenTriangleHeader({ structName, depth = '0.0', outputNdc = false }) {
  const varyingName = outputNdc ? 'ndc' : 'textureCoordinate';
  const varyingValue = outputNdc
    ? 'vec2<f32>(cornerX, cornerY)'
    : 'vec2<f32>((cornerX + 1.0) * 0.5, (1.0 - cornerY) * 0.5)';
  return `struct ${structName} {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) ${varyingName}: vec2<f32>,
};

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> ${structName} {
  let cornerX = f32(i32(vertexIndex & 1u) * 4 - 1);
  let cornerY = f32(i32(vertexIndex >> 1u) * 4 - 1);
  var output: ${structName};
  output.clipPosition = vec4<f32>(cornerX, cornerY, ${depth}, 1.0);
  output.${varyingName} = ${varyingValue};
  return output;
}
`;
}

export const FULLSCREEN_TRIANGLE_WGSL = fullscreenTriangleHeader({
  structName: 'FullscreenVertexOutput',
  depth: '0.0',
  outputNdc: false,
});

export function vertexDeformConfig(deformed) {
  return {
    deformHead: deformed ? WEBGPU_DEFORM_WGSL : '',
    vertexIndexArg: deformed ? '  @builtin(vertex_index) vertexIndex: u32,\n' : '',
    worldExpr: deformed
      ? 'let rawWorld = instance.modelMatrix * skinTransform(vertexIndex) * vec4<f32>(morphedPosition(position, vertexIndex), 1.0);'
      : 'let rawWorld = instance.modelMatrix * vec4<f32>(position, 1.0);',
  };
}

// The lit shader reads the rotation and intensity through the probe functions (src/glaze-webgpu-probe-wgsl.js), so a batch that
// has a reflection probe looks up its own room; the background shader reads the frame's map.
function environmentLookupWgsl({ rotation = 'frame.environmentRotationAndBg.xy', intensity = 'frame.hdrAndEnvironment.z' } = {}) {
  return `${EQUIRECTANGULAR_WGSL}
fn environmentDirection(direction: vec3<f32>) -> vec3<f32> {
  let rotationCos = ${rotation}.x;
  let rotationSin = ${rotation}.y;
  return vec3<f32>(
    rotationCos * direction.x - rotationSin * direction.z,
    direction.y,
    rotationSin * direction.x + rotationCos * direction.z,
  );
}

fn environmentRadiance(direction: vec3<f32>, level: f32) -> vec3<f32> {
  let intensity = ${intensity};
  return textureSampleLevel(
    environmentSpecular,
    environmentRepeatSampler,
    equirectangularFromDirection(environmentDirection(direction)),
    level,
  ).rgb * intensity;
}
`;
}

const ENVIRONMENT_LOOKUP_WGSL = environmentLookupWgsl();

/** WGSL fullscreen procedural sky shader matching `skyFragment` in `src/post.js`. */
export function createWebGpuSkyShader({ reversedDepth = false } = {}) {
  return `${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
${fullscreenTriangleHeader({ structName: 'SkyVertexOutput', depth: reversedDepth ? '0.0' : '1.0', outputNdc: true })}
fn skyNoise(position: vec2<f32>) -> f32 {
  return sin(position.x * 2.1 + sin(position.y * 1.3)) * 0.5 + sin(position.y * 2.8 - position.x * 0.8) * 0.3;
}
${SKY_LOOP_FUNCTIONS_WGSL}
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
  if (frame.windAndLoop.w > 0.0) {
    cloud = loopedCloudCover(direction, frame.skyTopAndTime.w, frame.windAndLoop.w);
  }
  cloud *= smoothstep(0.02, 0.22, direction.y) * (1.0 - smoothstep(0.5, 0.95, direction.y));
  let fieldSunRadius = frame.ambientAndWorld.w;
  if (fieldSunRadius > 0.0) {
    let distanceToSun = length(direction - normalize(frame.lightDirectionAndBias.xyz));
    let pixel = max(0.00001, fwidth(distanceToSun));
    let disc = 1.0 - smoothstep(fieldSunRadius - pixel, fieldSunRadius + pixel, distanceToSun);
    let glow = 0.82 / (1.0 + 36.0 * distanceToSun * distanceToSun);
    color += vec3<f32>(1.0, 0.75, 0.46) * daylight * (3.5 * disc + glow);
  } else {
    color = mix(color, mix(skyBottom, vec3<f32>(0.94, 0.93, 0.85), 0.7), cloud * 0.28 * daylight);
  }
  let outputRgb = select(color, pow(max(color, vec3<f32>(0.0)), vec3<f32>(2.2)), frame.hdrAndEnvironment.x > 0.5);
  return vec4<f32>(outputRgb, 1.0);
}`;
}

/** WGSL equirectangular HDR environment background shader matching `environmentBackgroundFragment`. */
export function createWebGpuEnvironmentBackgroundShader({ viewTransform = 'aces', reversedDepth = false } = {}) {
  const transformWgsl = requireViewTransform(viewTransform);
  return `${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var environmentSpecular: texture_2d<f32>;
@group(0) @binding(2) var environmentRepeatSampler: sampler;
${ENVIRONMENT_LOOKUP_WGSL}
${transformWgsl}
${fullscreenTriangleHeader({ structName: 'EnvBackgroundVertexOutput', depth: reversedDepth ? '0.0' : '1.0', outputNdc: true })}
@fragment
fn fragmentMain(input: EnvBackgroundVertexOutput) -> @location(0) vec4<f32> {
  let world = frame.inverseViewProjection * vec4<f32>(input.ndc, 1.0, 1.0);
  let direction = normalize(world.xyz / world.w - frame.eyeAndExposure.xyz);
  let backgroundLevel = frame.environmentRotationAndBg.z;
  let exposure = frame.eyeAndExposure.w;
  let hdrEnabled = frame.hdrAndEnvironment.x;
  let intensity = frame.hdrAndEnvironment.z;
  var radiance = environmentRadiance(direction, backgroundLevel);
  let mapDirection = environmentDirection(direction);
  let sunDirection = frame.sunMapDirection.xyz;
  let sunAngle = atan2(length(cross(mapDirection, sunDirection)), dot(mapDirection, sunDirection));
  let edgeWidth = max(fwidth(sunAngle), 1e-7);
  let sunDiscRadius = frame.environmentRotationAndBg.w;
  let discCoverage = clamp((sunDiscRadius - sunAngle) / edgeWidth + 0.5, 0.0, 1.0)
    * step(0.0, mapDirection.y)
    * (1.0 - clamp(backgroundLevel, 0.0, 1.0));
  radiance += frame.sunDiscRadiance.xyz * intensity * discCoverage;
  let scaled = radiance * exposure;
  let outputRgb = select(
    pow(selectedViewTransform(scaled), vec3<f32>(1.0 / 2.2)),
    min(scaled, vec3<f32>(65504.0)),
    hdrEnabled > 0.5,
  );
  return vec4<f32>(outputRgb, 1.0);
}`;
}

function shadowCanopyConfig(sway, impostor, needsUvOut) {
  if (impostor) {
    return {
      head: `${INVERT_MAT4_COLUMN2_WGSL}${IMPOSTOR_VERTEX_FUNCTIONS_WGSL}`,
      uvArg: '  @location(2) uv: vec2<f32>,\n',
      step: `  let card = impostorCard(position, uv, instance.modelMatrix, inverseColumn2(frame.lightProjection), frame.skyTopAndTime.w, frame.windAndLoop.x * instance.normalColumn2.w);
  let world = vec4<f32>(card.worldPosition, 1.0);${needsUvOut ? '\n  let shadowUv = card.atlasUv + step(vec2<f32>(0.5), card.viewBlend.xy) * card.viewBlend.zw;' : ''}`,
    };
  }
  if (sway) {
    return {
      head: WIND_FUNCTIONS_WGSL,
      uvArg: '  @location(2) uv: vec2<f32>,\n',
      step: `  let world = vec4<f32>(assembledWorld.xyz + windOffset(position, assembledWorld.xyz, uv, instance.surfaceAndFlags.z, frame.skyTopAndTime.w, frame.windAndLoop.x * instance.normalColumn2.w, frame.windAndLoop.y, frame.explosionCenter.w), assembledWorld.w);${needsUvOut ? '\n  let shadowUv = uv;' : ''}`,
    };
  }
  return { head: '', uvArg: '', step: `  let world = assembledWorld;${needsUvOut ? '\n  let shadowUv = uv;' : ''}` };
}

/** WGSL vertex + optional alpha-mask shadow pass shader using indirect visible instance indices. */
export function createWebGpuShadowShader({ alphaMask = false, deformed = false, clip = false, sway = false, impostor = false, snippet = null } = {}) {
  const { deformHead, vertexIndexArg, worldExpr } = vertexDeformConfig(deformed);
  const needsWorldPosition = clip || Boolean(snippet);
  const clipBindings = snippet?.shadowClipFields
    ? batchBindingsWgsl(snippet.shadowClipFields)
    : (clip ? CLIP_BINDINGS_WGSL : '');
  const snippetHeader = snippet ? 'diagnostic(off, derivative_uniformity);\n' : '';
  const canopy = shadowCanopyConfig(sway, impostor, alphaMask);
  if (!alphaMask && clip) {
    // A caster that may be cut needs a fragment stage for the plane test, so the vertex stage also passes the world position.
    return `${FRAME_UNIFORMS_WGSL}
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
${clipBindings}${deformHead}${canopy.head}
struct ClipShadowOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) worldPosition: vec3<f32>,
};

@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
${canopy.uvArg}  @builtin(instance_index) instanceIndex: u32,
${vertexIndexArg}) -> ClipShadowOutput {
  let instance = instances[visibleIndices[instanceIndex]];
  ${worldExpr}
${ASSEMBLY_VERTEX_WGSL}${canopy.step}
  var clipPosition = frame.lightProjection * world;
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);
  return ClipShadowOutput(clipPosition, world.xyz);
}

@fragment
fn fragmentClipMain(input: ClipShadowOutput) {
  discardClipped(input.worldPosition);
}`;
  }
  if (!alphaMask) {
    return `${FRAME_UNIFORMS_WGSL}
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
${deformHead}${canopy.head}
@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
${canopy.uvArg}  @builtin(instance_index) instanceIndex: u32,
${vertexIndexArg}) -> @builtin(position) vec4<f32> {
  let instance = instances[visibleIndices[instanceIndex]];
  ${worldExpr}
${ASSEMBLY_VERTEX_WGSL}${canopy.step}
  var clipPosition = frame.lightProjection * world;
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);
  return clipPosition;
}`;
  }
  return `${snippetHeader}${FRAME_UNIFORMS_WGSL}
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
@group(2) @binding(0) var baseMap: texture_2d<f32>;
@group(2) @binding(1) var baseSampler: sampler;
${clipBindings}${deformHead}${canopy.head}${snippet?.declarations ?? ''}
struct ShadowVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) textureUv: vec2<f32>,
  @location(1) @interpolate(flat) alphaFlags: vec4<f32>,${needsWorldPosition ? '\n  @location(2) worldPosition: vec3<f32>,' : ''}
};

@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @builtin(instance_index) instanceIndex: u32,
${vertexIndexArg}) -> ShadowVertexOutput {
  let instance = instances[visibleIndices[instanceIndex]];
  ${worldExpr}
${ASSEMBLY_VERTEX_WGSL}${canopy.step}
  var clipPosition = frame.lightProjection * world;
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);
  var output: ShadowVertexOutput;
  output.clipPosition = clipPosition;
  output.textureUv = shadowUv;
  output.alphaFlags = vec4<f32>(
    instance.alphaAndMaterial.x,
    instance.alphaAndMaterial.y,
    instance.alphaAndMaterial.z,
    instance.emissiveAndBaseMap.w,
  );${needsWorldPosition ? '\n  output.worldPosition = world.xyz;' : ''}
  return output;
}

@fragment
fn fragmentMaskMain(input: ShadowVertexOutput) {${clip ? '\n  discardClipped(input.worldPosition);' : ''}${snippet?.initShadowFragCoord ? `\n${snippet.initShadowFragCoord}` : ''}
  let sampledAlpha = textureSample(baseMap, baseSampler, input.textureUv).a;${snippet ? `
  var hookColor = vec3<f32>(1.0);
  var hookAlpha = select(1.0, sampledAlpha, input.alphaFlags.w > 0.5);
${snippet.shadowHookCall}  if (input.alphaFlags.z > 0.5 && input.alphaFlags.z < 1.5) {
    if (input.alphaFlags.x * hookAlpha < input.alphaFlags.y) {
      discard;
    }
  }` : `
  if (input.alphaFlags.z > 0.5 && input.alphaFlags.z < 1.5) {
    let textureAlpha = select(1.0, sampledAlpha, input.alphaFlags.w > 0.5);
    if (input.alphaFlags.x * textureAlpha < input.alphaFlags.y) {
      discard;
    }
  }`}
}`;
}

/** WGSL translucent shadow tint pass matching `TINT_FRAGMENT_BRANCH` in `src/shaders.js`. */
export function createWebGpuTintShadowShader({ deformed = false, clip = false, sway = false, impostor = false, snippet = null } = {}) {
  const { deformHead, vertexIndexArg, worldExpr } = vertexDeformConfig(deformed);
  const needsWorldPosition = clip || Boolean(snippet);
  const clipBindings = snippet?.shadowClipFields
    ? batchBindingsWgsl(snippet.shadowClipFields)
    : (clip ? CLIP_BINDINGS_WGSL : '');
  const snippetHeader = snippet ? 'diagnostic(off, derivative_uniformity);\n' : '';
  const canopy = shadowCanopyConfig(sway, impostor, true);
  return `${snippetHeader}${FRAME_UNIFORMS_WGSL}
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var opaqueShadowMap: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;
@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
@group(2) @binding(0) var baseMap: texture_2d<f32>;
@group(2) @binding(1) var baseSampler: sampler;
${clipBindings}${deformHead}${canopy.head}${snippet?.declarations ?? ''}
struct TintVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) textureUv: vec2<f32>,
  @location(1) @interpolate(flat) alphaFlags: vec4<f32>,${needsWorldPosition ? '\n  @location(2) worldPosition: vec3<f32>,' : ''}
  // The colour a caster lets through: its transmission share (normalColumn1.w, 0 unless it is glass) times its colour.
  @location(3) @interpolate(flat) passing: vec3<f32>,
};

@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @builtin(instance_index) instanceIndex: u32,
${vertexIndexArg}) -> TintVertexOutput {
  let instance = instances[visibleIndices[instanceIndex]];
  ${worldExpr}
${ASSEMBLY_VERTEX_WGSL}${canopy.step}
  var clipPosition = frame.lightProjection * world;
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);
  var output: TintVertexOutput;
  output.clipPosition = clipPosition;
  output.textureUv = shadowUv;
  output.alphaFlags = vec4<f32>(
    instance.alphaAndMaterial.x,
    instance.alphaAndMaterial.y,
    instance.alphaAndMaterial.z,
    instance.emissiveAndBaseMap.w,
  );${needsWorldPosition ? '\n  output.worldPosition = world.xyz;' : ''}
  output.passing = instance.normalColumn1.w * instance.colorAndMetallic.rgb;
  return output;
}

@fragment
fn fragmentMain(input: TintVertexOutput) -> @location(0) vec4<f32> {${clip ? '\n  discardClipped(input.worldPosition);' : ''}${snippet?.initShadowFragCoord ? `\n${snippet.initShadowFragCoord}` : ''}
  // Match WebGL2's polygonOffset(1, 1) slope bias in drawTintedShadows so grazing casters do not self-shadow.
  let depthSlope = max(abs(dpdx(input.clipPosition.z)), abs(dpdy(input.clipPosition.z)));
  let biasedDepth = min(input.clipPosition.z + depthSlope, 1.0);
  let sampledBase = textureSample(baseMap, baseSampler, input.textureUv);
  let hasBaseMap = input.alphaFlags.w > 0.5;${snippet ? `
  var hookColor = select(vec3<f32>(1.0), sampledBase.rgb, hasBaseMap);
  var hookAlpha = select(1.0, sampledBase.a, hasBaseMap);
${snippet.shadowHookCall}  let textureAlpha = hookAlpha;
  let baseTint = hookColor;` : `
  let textureAlpha = select(1.0, sampledBase.a, hasBaseMap);
  let baseTint = select(vec3<f32>(1.0), sampledBase.rgb, hasBaseMap);`}
  let coverage = input.alphaFlags.x * textureAlpha;
  let tintMapSize = max(frame.sunMapDirection.w, 1.0);
  let shadowUv = input.clipPosition.xy / vec2<f32>(tintMapSize);
  let opaqueVisibility = textureSampleCompareLevel(
    opaqueShadowMap,
    shadowSampler,
    clamp(shadowUv, vec2<f32>(0.0), vec2<f32>(1.0)),
    biasedDepth - frame.lightDirectionAndBias.w * 2.0,
  );
  if (coverage < 0.02 || opaqueVisibility < 0.5) {
    discard;
  }
  let passing = input.passing * baseTint;
  return vec4<f32>(mix(vec3<f32>(1.0), passing, coverage), biasedDepth);
}`;
}

// The last line of the WebGL2 fragment shader: a holdout (mode 1) writes nothing, not even alpha; a shadow catcher (mode 2) writes black
// whose premultiplied alpha is the shadow it receives. The mode is fixed per batch, so each mode is its own shader.
const COMPOSITE_WGSL = Object.freeze([
  '',
  '  outputColor = vec4<f32>(0.0);\n',
  '  outputColor = vec4<f32>(0.0, 0.0, 0.0, 1.0 - visibility);\n',
]);

const LIGHT_VISIBILITY = `  let geometry = 1.0;
  let lightHalf = max(dot(lightDirection, halfway), 0.001);
  let visibilityDenominator = 4.0 * lightHalf * lightHalf;
`;
const FULL_VISIBILITY = `  let masking = pow(roughness + 1.0, 2.0) / 8.0;
  var geometry = normalView / (normalView * (1.0 - masking) + masking);
  geometry *= normalLight / (normalLight * (1.0 - masking) + masking);
  let visibilityDenominator = max(4.0 * normalView * normalLight, 0.001);
`;

const LIGHT_SHADOW = `  return textureSampleCompareLevel(shadowMap, shadowSampler, projectedUv, projectedZ - bias);`;
const FULL_SHADOW = `  let mapSize = vec2<f32>(textureDimensions(shadowMap, 0));
  let texel = vec2<f32>(1.0) / max(mapSize, vec2<f32>(1.0));
  var visibilitySum = 0.0;
  for (var row = -1; row <= 1; row += 1) {
    for (var column = -1; column <= 1; column += 1) {
      let tapUv = clamp(projectedUv + vec2<f32>(f32(column), -f32(row)) * texel * 2.5, vec2<f32>(0.0), vec2<f32>(1.0));
      visibilitySum += textureSampleCompareLevel(shadowMap, shadowSampler, tapUv, projectedZ - bias);
    }
  }
  return visibilitySum / 9.0;`;

const LIGHT_DIFFUSE = `  let fit = frame.firstOrder[0].xyz + frame.firstOrder[1].xyz * mapped.y + frame.firstOrder[2].xyz * mapped.z + frame.firstOrder[3].xyz * mapped.x;
  return max(fit, vec3<f32>(0.0)) * frame.environmentDiffuseFrame.z;`;
const FULL_DIFFUSE = `  return (environmentIrradianceGrid(mapped) + frame.environmentBounce.xyz) * frame.environmentDiffuseFrame.z;`;

const LIGHT_BRDF = `    let terms = roughness * vec4<f32>(-1.0, -0.0275, -0.572, 0.022) + vec4<f32>(1.0, 0.0425, 1.04, -0.04);
    let edge = min(terms.x * terms.x, exp2(-9.28 * normalView)) * terms.x + terms.y;
    brdfLookup = vec2<f32>(-1.04, 1.04) * edge + terms.zw;`;
const FULL_BRDF = `    brdfLookup = environmentBrdfLookup(normalView, roughness);
    directSpecularGain = multipleScatterGain(brdfLookup, baseReflectance, grazingReflectance);`;

const LIGHT_REFLECTION = `  let irradiance = environmentDiffuse(normal) * occlusion * ambient;
  let specular = irradiance * specularColor;
  let diffuse = irradiance * color * (1.0 - metallic) * (vec3<f32>(1.0) - specularColor);`;
const FULL_REFLECTION = `  let levelMax = specularLevelMax();
  let specular = environmentRadiance(reflected, roughness * levelMax) * specularColor * occlusion * ambient;
  let diffuse = environmentDiffuse(normal) * color * (1.0 - metallic) * (vec3<f32>(1.0) - specularColor) * occlusion * ambient;`;

/** WGSL opaque + alpha mask/blend PBR, HDRI IBL, and directional shadow shader matching `src/shaders.js`. */
/**
 * `cascades` is null for the single sun map, or the cascade WGSL of src/glaze-webgpu-cascades.js (`{ bindings, functions }`),
 * which the renderer loads only when the scene has cascades so other scenes do not download it. `wetness` is null for a dry
 * frame, or WEBGPU_WETNESS_SHADER of src/glaze-webgpu-wetness-wgsl.js, so a dry frame compiles the same shader as before.
 * `compositeMode` is 0 for a normal part, 1 for a holdout and 2 for a shadow catcher.
 */
function withNormalMapTransform(samplesWgsl) {
  return samplesWgsl.replace(
    /normalSample = textureSample\(normalMap, normalSampler, (?!boxCoordinates)([^;]+)\);/,
    'normalSample = textureSample(normalMap, normalSampler, ($1) * clip.layerNormalUv.xy + clip.layerNormalUv.zw);',
  );
}

export function createWebGpuOpaqueShader({ viewTransform = 'aces', lightShading = false, deformed = false, hasBaseMap = true, detail = false, lightMap = false, tangents = false, vertexColors = false, groundVisibility = false, wear = false, surfaceCover = false, layers = null, splat = null, irradianceGrid = false, cascades = null, height = null, clip = false, compositeMode = 0, water = null, groundDetail = false, wetness = null, waterMirror = null, cutout = false, reversedDepth = false, retro = 0, hair = false, canopy = 0, toonDefault = 0, snippet = null, pass = null } = {}) {
  const transformWgsl = requireViewTransform(viewTransform);
  // `water` is the WGSL of src/glaze-webgpu-water-wgsl.js for a batch that is water or lies under a water body, null for every other batch.
  const waterHeader = water?.header || wetness?.header || (snippet ? 'diagnostic(off, derivative_uniformity);\n' : '');
  const visibilityField = groundVisibility ? '\n  @location(9) groundSky: f32,' : '';
  const colorField = vertexColors ? '\n  @location(8) vertexTint: vec4<f32>,' : '';
  const waterVertexInput = water?.vertexInput ?? '';
  const waterVertexField = water?.vertexOutputField ?? '';
  const waterVertexAssign = water?.vertexAssign ?? '';
  const fogScale = water ? ` * (1.0 - ${water.fogOwned})` : '';
  const { deformHead, vertexIndexArg } = vertexDeformConfig(deformed);
  const isImpostor = canopy >= 3;
  const swayHead = canopy === 1 || canopy === 2 ? WIND_FUNCTIONS_WGSL : (isImpostor ? IMPOSTOR_VERTEX_FUNCTIONS_WGSL : '');
  const mutableWorld = Boolean(water?.vertexDisplace);
  const windExpr = canopy === 1 || canopy === 2
    ? 'windOffset(objectPosition, explodedWorld.xyz, uv, instance.surfaceAndFlags.z, frame.skyTopAndTime.w, frame.windAndLoop.x * instance.normalColumn2.w, frame.windAndLoop.y, frame.explosionCenter.w)'
    : '';
  const impostorWorld = `  let card = impostorCard(objectPosition, uv, instance.modelMatrix, frame.inverseViewProjection * vec4<f32>(0.0, 0.0, 1.0, 0.0), frame.skyTopAndTime.w, frame.windAndLoop.x * instance.normalColumn2.w);
  let world = vec4<f32>(card.worldPosition, 1.0);
`;
  const deformVertexBody = deformed
    ? `  let deformation = skinTransform(vertexIndex);
  let objectPosition = morphedPosition(position, vertexIndex);
${isImpostor ? impostorWorld : worldDeformVertexWgsl('instance.modelMatrix * deformation * vec4<f32>(objectPosition, 1.0)', mutableWorld, windExpr)}  let deformedNormal = deformedLinearNormal(deformation, morphedNormal(normal, vertexIndex));${water?.vertexDisplace ?? ''}`
    : `  let objectPosition = position;
${isImpostor ? impostorWorld : worldDeformVertexWgsl('instance.modelMatrix * vec4<f32>(position, 1.0)', mutableWorld, windExpr)}  let deformedNormal = normal;${water?.vertexDisplace ?? ''}`;
  // Box mapping reads metres along the object's own axes, so a pattern follows its node and ignores scale (src/shaders.js).
  const textureUvOutput = retro === 2 ? '\n  @location(3) @interpolate(linear) textureUv: vec2<f32>,' : '\n  @location(3) textureUv: vec2<f32>,';
  const snippetNeedsUv = Boolean(snippet?.hasMaterialHook);
  const uvOutputField = hasBaseMap
    ? textureUvOutput + '\n  @location(4) @interpolate(perspective, centroid) boxPosition: vec3<f32>,\n  @location(5) @interpolate(perspective, centroid) boxNormal: vec3<f32>,' + (lightMap ? LIGHT_VERTEX_OUTPUT_WGSL : '') + (isImpostor ? '\n  @location(11) cardViewBlend: vec4<f32>,' : '')
    : (canopy === 1 || snippetNeedsUv ? textureUvOutput + (isImpostor ? '\n  @location(11) cardViewBlend: vec4<f32>,' : '') : (isImpostor ? '\n  @location(11) cardViewBlend: vec4<f32>,' : ''));
  const uvLocationArg = hasBaseMap || canopy > 0 || snippetNeedsUv ? '\n  @location(2) uv: vec2<f32>,' + (hasBaseMap && lightMap ? LIGHT_VERTEX_INPUT_WGSL : '') : '';
  const uvValueExpr = isImpostor ? 'card.atlasUv' : 'uv';
  const uvAssign = hasBaseMap
    ? `
  output.textureUv = ${uvValueExpr};
  output.boxPosition = objectPosition * vec3<f32>(length(instance.modelMatrix[0].xyz), length(instance.modelMatrix[1].xyz), length(instance.modelMatrix[2].xyz));
  output.boxNormal = deformedNormal;${lightMap ? LIGHT_VERTEX_ASSIGN_WGSL : ''}${isImpostor ? '\n  output.cardViewBlend = card.viewBlend;' : ''}`
    : (canopy === 1 || snippetNeedsUv ? `\n  output.textureUv = ${uvValueExpr};${isImpostor ? '\n  output.cardViewBlend = card.viewBlend;' : ''}` : (isImpostor ? '\n  output.cardViewBlend = card.viewBlend;' : ''));
  if (detail && !hasBaseMap) throw new Error('A detail normal map is drawn by the textured shader. Fix: pass hasBaseMap: true with detail: true.');
  // `height` is the parallax source of src/glaze-webgpu-height-wgsl.js: a renderer without a height map never loads it.
  if (tangents && !hasBaseMap) throw new Error('Supplied tangents need the textured shader. Fix: pass hasBaseMap: true with tangents: true.');
  const clipExtraFields = (wear ? WEAR_FIELDS_WGSL : '') + (surfaceCover ? SURFACE_COVER_FIELDS_WGSL : '') + (layers?.any ? LAYER_FIELDS_WGSL : '') + (snippet?.clipFields ?? '');
  const clipBindings = clipExtraFields ? batchBindingsWgsl(clipExtraFields) : (clip ? CLIP_BINDINGS_WGSL : '');
  const rawBaseSamples = height?.samples ?? (lightMap ? SECOND_UV_SAMPLES_WGSL : MATERIAL_MAP_SAMPLES_WGSL);
  const baseBindings = (splat
    ? splat.bindings
    : (hasBaseMap ? MATERIAL_MAP_BINDINGS_WGSL + (height?.bindings ?? '') + (detail ? DETAIL_BINDINGS_WGSL : '') + (lightMap ? LIGHT_BINDINGS_WGSL : '') + layerMapBindingsWgsl(layers?.layerMapNames) + (tangents ? TANGENT_FRAGMENT_WGSL : '') : ''))
    + (irradianceGrid ? IRRADIANCE_GRID_BINDINGS_WGSL + IRRADIANCE_GRID_FUNCTIONS_WGSL : '');
  const baseSampleLine = splat
    ? splat.samples
    : (hasBaseMap ? (layers?.normalMapTransform ? withNormalMapTransform(rawBaseSamples) : rawBaseSamples) + (detail ? detailSampleWgsl(Boolean(height), lightMap) : '') + (lightMap ? LIGHT_SAMPLE_WGSL : '') + layerMapSamplesWgsl(layers?.layerMapNames, lightMap) : '');
  const normalBlock = detail ? detailNormalWgsl(tangents) : (tangents ? withSuppliedTangents(MATERIAL_MAP_NORMAL_WGSL) : MATERIAL_MAP_NORMAL_WGSL);
  const detailRoughnessStep = detail ? DETAIL_ROUGHNESS_WGSL : '';
  const textureAlphaExpr = hasBaseMap
    ? 'select(1.0, sampledBase.a, hasBaseMapFlag)'
    : '1.0';
  const baseColorMultiply = hasBaseMap
    ? `  if (hasBaseMapFlag) {
    color *= sampledBase.rgb;
  }
`
    : '';
  return `${waterHeader}${lightShading ? LIGHT_FRAME_UNIFORMS_WGSL : FRAME_UNIFORMS_WGSL}
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var shadowMap: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;
@group(0) @binding(3) var environmentSpecular: texture_2d<f32>;
@group(0) @binding(4) var environmentRepeatSampler: sampler;
@group(0) @binding(5) var environmentBrdf: texture_2d<f32>;
@group(0) @binding(6) var environmentClampSampler: sampler;
@group(0) @binding(7) var tintShadowMap: texture_2d<f32>;
${PROBE_BINDINGS_WGSL}${LOCAL_SHADOW_BINDINGS_WGSL}${cascades ? cascades.bindings : ''}${waterMirror?.bindings ?? ''}${wetness?.bindings ?? ''}${pass?.frameBindings ?? ''}@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
${clipBindings}${water?.bindings ?? ''}${pass?.instanceBindings ?? ''}${baseBindings}${hasBaseMap ? (height?.functions ?? '') : ''}${deformHead}${swayHead}${wetness?.functions ?? (wear ? WEAR_NOISE_WGSL : '')}${waterMirror?.functions ?? ''}${pass?.helperFunctions ?? ''}${snippet?.declarations ?? ''}
const PI: f32 = 3.14159265359;
const ENVIRONMENT_LOOKUP_SIZE: vec2<f32> = vec2<f32>(${ENVIRONMENT_LOOKUP_WIDTH}.0, ${ENVIRONMENT_LOOKUP_HEIGHT}.0);
const ENVIRONMENT_IRRADIANCE_SIZE: vec2<f32> = vec2<f32>(${ENVIRONMENT_IRRADIANCE_WIDTH}.0, ${ENVIRONMENT_IRRADIANCE_HEIGHT}.0);
${PROBE_FUNCTIONS_WGSL}${environmentLookupWgsl({ rotation: 'specularRotation()', intensity: 'specularIntensity()' })}

struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) worldPosition: vec3<f32>,
  @location(1) @interpolate(perspective, centroid) worldNormal: vec3<f32>,
  @location(2) @interpolate(flat) instanceId: u32,${uvOutputField}${colorField}${wear ? '\n  @location(9) vertexWear: vec2<f32>,' : visibilityField}${waterVertexField}${tangents ? TANGENT_VERTEX_OUTPUT_WGSL : ''}
};

@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,${uvLocationArg}${colorField}${wear ? '\n  @location(9) surfaceMask: f32,' : visibilityField}${waterVertexInput}${tangents ? TANGENT_VERTEX_INPUT_WGSL : ''}
  @builtin(instance_index) drawIndex: u32,
${vertexIndexArg}) -> VertexOutput {
  let instanceId = visibleIndices[drawIndex & 0xffffffu];
  let instance = instances[instanceId];
  let normalMatrix = mat3x3<f32>(
    instance.normalColumn0.xyz,
    instance.normalColumn1.xyz,
    instance.normalColumn2.xyz,
  );
${deformVertexBody}${rankedPositionWgsl(reversedDepth)}${retro > 0 ? RETRO_VERTEX_SNAP_WGSL : ''}
  var output: VertexOutput;
  output.clipPosition = clipPosition;
  output.worldPosition = world.xyz;
  output.worldNormal = ${isImpostor ? 'card.cardNormal' : 'normalize(normalMatrix * deformedNormal)'};
  output.instanceId = instanceId;${uvAssign}${wear ? WEAR_VERTEX_WGSL : ''}${groundVisibility ? '\n  output.groundSky = groundSky;' : ''}${vertexColors ? '\n  output.vertexTint = vertexTint;' : ''}${waterVertexAssign}${tangents ? tangentVertexAssignWgsl(deformed) : ''}
  return output;
}

fn fresnel(cosine: f32, reflectance: vec3<f32>, grazing: f32) -> vec3<f32> {
  return reflectance + (vec3<f32>(grazing) - reflectance) * ${lightShading ? 'exp2((-5.55473 * cosine - 6.98316) * cosine)' : 'pow(1.0 - cosine, 5.0)'};
}

struct LitContribution {
  radiance: vec3<f32>,
  specular: vec3<f32>,
};

var<private> normalMapSpecularFade: f32 = 1.0;
${layerFunctionsWgsl(layers)}${LIGHT_LINK_WGSL}
fn illuminate(
  normal: vec3<f32>,
  viewDirection: vec3<f32>,
  lightDirection: vec3<f32>,
  radiance: vec3<f32>,
  color: vec3<f32>,
  metallic: f32,
  roughness: f32,
  baseReflectance: vec3<f32>,
  grazingReflectance: f32,
  directSpecularGain: vec3<f32>,
) -> LitContribution {
  var normalLight = max(dot(normal, lightDirection), 0.0);
  if (normalLight == 0.0) {
    return LitContribution(vec3<f32>(0.0), vec3<f32>(0.0));
  }
  let halfway = normalize(viewDirection + lightDirection);
  let normalView = max(dot(normal, viewDirection), 0.001);
  let normalHalf = max(dot(normal, halfway), 0.0);
  let alpha = roughness * roughness;
  let denominator = normalHalf * normalHalf * (alpha * alpha - 1.0) + 1.0;
  let distribution = alpha * alpha / max(PI * denominator * denominator, 0.00001);
${lightShading ? LIGHT_VISIBILITY : FULL_VISIBILITY}  let reflectance = fresnel(max(dot(halfway, viewDirection), 0.0), baseReflectance, grazingReflectance);
  ${layers?.anisotropy ? `var specular = distribution * geometry * reflectance / visibilityDenominator * directSpecularGain * normalMapSpecularFade${canopy >= 2 ? ` * ${FOLIAGE_SUN_SPECULAR_SCALE}` : ''};\n  if (anisotropyStrength > 0.0) {\n    specular = anisotropicSpecular(normal, viewDirection, lightDirection, halfway, max(alpha, 0.002)) * reflectance${canopy >= 2 ? ` * ${FOLIAGE_SUN_SPECULAR_SCALE}` : ''};\n  }` : `let specular = distribution * geometry * reflectance / visibilityDenominator * directSpecularGain * normalMapSpecularFade${canopy >= 2 ? ` * ${FOLIAGE_SUN_SPECULAR_SCALE}` : ''};`}
  let diffuse = (vec3<f32>(1.0) - reflectance) * (1.0 - metallic) * color / PI;
${toonDefault > 0 ? `  let toonScaled = clamp(normalLight, 0.0, 1.0) * f32(${toonDefault});\n  let toonBand = floor(toonScaled);\n  normalLight = (toonBand + smoothstep(0.0, 0.02 * f32(${toonDefault}), toonScaled - toonBand)) / f32(${toonDefault});\n` : ''}  let incident = radiance * normalLight;
  return LitContribution((diffuse + specular) * incident, specular * incident);
}

fn environmentDiffuseDirection(direction: vec3<f32>) -> vec3<f32> {
  let cosRotation = frame.environmentDiffuseFrame.x;
  let sinRotation = frame.environmentDiffuseFrame.y;
  return vec3<f32>(
    cosRotation * direction.x - sinRotation * direction.z,
    direction.y,
    sinRotation * direction.x + cosRotation * direction.z,
  );
}

fn environmentBrdfLookup(normalView: f32, roughness: f32) -> vec2<f32> {
  let texel = clamp(vec2<f32>(normalView, roughness) * ${ENVIRONMENT_BRDF_SIZE}.0, vec2<f32>(0.5), vec2<f32>(${ENVIRONMENT_BRDF_SIZE}.0 - 0.5));
  return textureSampleLevel(environmentBrdf, environmentClampSampler, texel / ENVIRONMENT_LOOKUP_SIZE, 0.0).rg;
}

fn environmentIrradianceGrid(mapped: vec3<f32>) -> vec3<f32> {
  let coordinates = equirectangularFromDirection(mapped);
  // A surface facing straight up or down has no azimuth: the sign of a zero or the rounding of a matrix product picked the
  // column, and the softbox HDRI differs 4 percent across the ring around the pole. Read the same column WebGL2 lands on.
  let nearPole = abs(mapped.x) + abs(mapped.z) < 0.00002;
  let column = select(coordinates.x, 0.5, nearPole) * ENVIRONMENT_IRRADIANCE_SIZE.x + 1.0;
  let row = ${ENVIRONMENT_BRDF_SIZE}.0 + clamp(coordinates.y * ENVIRONMENT_IRRADIANCE_SIZE.y, 0.5, ENVIRONMENT_IRRADIANCE_SIZE.y - 0.5);
  return textureSampleLevel(environmentBrdf, environmentClampSampler, vec2<f32>(column, row) / ENVIRONMENT_LOOKUP_SIZE, 0.0).rgb;
}

fn environmentDiffuse(normal: vec3<f32>) -> vec3<f32> {
  let mapped = environmentDiffuseDirection(normal);
${lightShading ? LIGHT_DIFFUSE : FULL_DIFFUSE}
}

fn multipleScatterGain(lookup: vec2<f32>, baseReflectance: vec3<f32>, grazingReflectance: f32) -> vec3<f32> {
  let missingEnergy = 1.0 - (lookup.x + lookup.y);
  let averageFresnel = baseReflectance + (vec3<f32>(grazingReflectance) - baseReflectance) / 21.0;
  return vec3<f32>(1.0) / (vec3<f32>(1.0) - missingEnergy * averageFresnel);
}

fn environmentLighting(
  normal: vec3<f32>,
  baseReflectance: vec3<f32>,
  reflected: vec3<f32>,
  color: vec3<f32>,
  metallic: f32,
  roughness: f32,
  grazingReflectance: f32,
  occlusion: f32,
  ambient: f32,
  brdfLookup: vec2<f32>,
  directSpecularGain: vec3<f32>,
) -> LitContribution {
  let singleScatter = baseReflectance * brdfLookup.x + grazingReflectance * brdfLookup.y;
  // The fade scales the specular colour itself, as WebGL2 scales specularWeight, so the faded energy goes back to the diffuse term.
  let specularColor = singleScatter * directSpecularGain * normalMapSpecularFade${canopy > 0 ? ' * 0.3' : ''};
${lightShading ? LIGHT_REFLECTION : FULL_REFLECTION}
  return LitContribution(specular + diffuse, specular);
}

fn shadowVisibility(worldPosition: vec3<f32>, normal: vec3<f32>, shadowBlind: bool) -> f32 {
  if (shadowBlind || frame.lightCounts.w == 0u) {
    return 1.0;
  }
  let shadowPosition = frame.lightProjection * vec4<f32>(worldPosition, 1.0);
  let ndc = shadowPosition.xyz / shadowPosition.w;
  let projectedUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let projectedZ = ndc.z * 0.5 + 0.5;
  if (projectedZ < 0.0 || projectedZ > 1.0 || any(projectedUv < vec2<f32>(0.0)) || any(projectedUv > vec2<f32>(1.0))) {
    return 1.0;
  }
  let cosine = max(dot(normal, normalize(frame.lightDirectionAndBias.xyz)), 0.05);
  let bias = frame.lightDirectionAndBias.w * clamp(sqrt(1.0 - cosine * cosine) / cosine, 0.25, 4.0)${canopy === 2 ? ` * ${FOLIAGE_SHADOW_BIAS_SCALE}.0` : ''};
${lightShading ? LIGHT_SHADOW : FULL_SHADOW}
}

fn tintedShadowTransmittance(worldPosition: vec3<f32>, normal: vec3<f32>, shadowBlind: bool) -> vec3<f32> {
  if (shadowBlind || frame.environmentDiffuseFrame.w < 0.5) {
    return vec3<f32>(1.0);
  }
  let shadowPosition = frame.lightProjection * vec4<f32>(worldPosition, 1.0);
  let ndc = shadowPosition.xyz / shadowPosition.w;
  let projectedUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let projectedZ = ndc.z * 0.5 + 0.5;
  if (projectedZ < 0.0 || projectedZ > 1.0 || any(projectedUv < vec2<f32>(0.0)) || any(projectedUv > vec2<f32>(1.0))) {
    return vec3<f32>(1.0);
  }
  let cosine = max(dot(normal, normalize(frame.lightDirectionAndBias.xyz)), 0.05);
  let bias = frame.lightDirectionAndBias.w * clamp(sqrt(1.0 - cosine * cosine) / cosine, 0.25, 4.0)${canopy === 2 ? ` * ${FOLIAGE_SHADOW_BIAS_SCALE}.0` : ''};
  let mapSize = textureDimensions(tintShadowMap, 0);
  let texelCoord = clamp(vec2<i32>(projectedUv * vec2<f32>(mapSize)), vec2<i32>(0), vec2<i32>(mapSize) - vec2<i32>(1));
  let nearestCaster = textureLoad(tintShadowMap, texelCoord, 0).a;
  let sampledTint = textureSampleLevel(tintShadowMap, environmentClampSampler, projectedUv, 0.0).rgb;
  return select(vec3<f32>(1.0), sampledTint, projectedZ - bias > nearestCaster);
}

${cascades ? cascades.functions : ''}${LOCAL_SHADOW_FUNCTIONS_WGSL}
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
  let color = mix(vec3<f32>(0.025, 0.035, 0.045), vec3<f32>(0.22, 0.25, 0.27), smoothstep(-0.3, 0.8, direction.y));
  let blur = roughness * 0.35;
  let keyHighlight = smoothstep(0.80 - blur, 0.87, dot(direction, normalize(vec3<f32>(-3.0, 5.0, 4.0))));
  let rimHighlight = smoothstep(0.90 - blur, 0.97, dot(direction, normalize(vec3<f32>(4.0, 2.0, -3.0))));
  let strip = exp(-pow((direction.x + 0.6) / (0.035 + blur), 2.0)) * smoothstep(-0.1, 0.6, direction.y);
  return color + keyHighlight * vec3<f32>(2.8, 2.2, 1.6) + rimHighlight * vec3<f32>(0.5, 1.6, 1.5) + strip * vec3<f32>(0.7);
}

${CLEAR_COAT_WGSL}
${SHEEN_WGSL}
${SUBSURFACE_WGSL}
${transformWgsl}

fn displayRadiance(radiance: vec3<f32>, exposure: f32, hdrEnabled: f32) -> vec3<f32> {
  let scaled = radiance * exposure;
  return select(
    pow(selectedViewTransform(scaled), vec3<f32>(1.0 / 2.2)),
    clamp(scaled, vec3<f32>(0.0), vec3<f32>(65504.0)),
    hdrEnabled > 0.5,
  );
}

fn blendedOutput(displayed: vec3<f32>, displayedDiffuse: vec3<f32>, alpha: f32, coverage: f32, alphaMode: f32) -> vec4<f32> {
  if (alphaMode > 1.5 && alphaMode < 2.5) {
    return vec4<f32>(displayedDiffuse * alpha + (displayed - displayedDiffuse) * coverage, alpha);
  }
  return vec4<f32>(displayed, alpha);
}

${water?.functions ?? ''}${groundDetail || (splat && !water) ? TERRAIN_NOISE_WGSL : ''}${splat?.functions ?? ''}${surfaceCover ? SURFACE_COVER_FUNCTIONS_WGSL : ''}
${PROFILE_GAIN_WGSL}
fn pointLightRadiusAt(index: u32) -> f32 {
  return frame.pointRadiiPacked[index >> 2u][index & 3u];
}
${hair ? hairFunctionsWgsl(Boolean(cascades)) : ''}${canopy >= 2 ? LEAF_TRANSMISSION_FUNCTIONS_WGSL : ''}
@fragment
fn fragmentMain(input: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
${snippet?.initFragCoord ?? ''}${clip ? '  discardClipped(input.worldPosition);\n' : ''}${waterMirror?.clipDiscard ?? ''}${baseSampleLine}${isImpostor && hasBaseMap ? IMPOSTOR_FRAGMENT_BLEND_WGSL : ''}  let instance = instances[input.instanceId];
  let hasBaseMapFlag = instance.emissiveAndBaseMap.w > 0.5;
  ${snippet?.hasMaterialHook ? 'var' : 'let'} textureAlpha = ${textureAlphaExpr};
  let alphaMode = ${cutout ? '1.0' : 'instance.alphaAndMaterial.z'};
  let opacity = instance.alphaAndMaterial.x;
  let alphaCutoff = ${cutout ? '0.999' : 'instance.alphaAndMaterial.y'};
  var alpha = 1.0;${snippet?.hasMaterialHook ? '' : `
${canopy > 0 ? ALPHA_COVERAGE_DITHER_WGSL : '  '}if (alphaMode > 0.5) {
    let rawAlpha = opacity * textureAlpha${vertexColors ? ' * input.vertexTint.a' : ''};
    if (alphaMode > 1.5) {
${pass ? pass.idBlendCutout : '      alpha = rawAlpha;'}
    } else {
      if (rawAlpha < alphaCutoff) {
        discard;
      }
      alpha = 1.0;
    }
  }`}

  var normal = normalize(input.worldNormal);
${canopy > 0 ? '' : '  if (instance.normalColumn0.w > 0.5 && !frontFacing) {\n    normal = -normal;\n  }\n'}  let eye = frame.eyeAndExposure.xyz;
  let exposure = frame.eyeAndExposure.w;
  let hdrEnabled = frame.hdrAndEnvironment.x;
  let viewDirection = normalize(eye - input.worldPosition);
  let geometricNormal = normal;
${hasBaseMap ? normalUvWgsl(normalBlock, lightMap, detail) : MATERIAL_MAP_NO_NORMAL_WGSL}${splat?.preNormal ?? ''}  // Derivatives must run on uniform control flow before early returns (WGSL requirement).
  let normalDeltaX = dpdx(normal);
  let normalDeltaY = dpdy(normal);
${wetness?.footprint ?? ''}${groundDetail ? GROUND_FOOTPRINT_WGSL : ''}${surfaceCover ? SURFACE_COVER_FOOTPRINT_WGSL : ''}
  let tag = instance.surfaceAndFlags.z;
  var color = instance.colorAndMetallic.rgb${vertexColors && !splat ? ' * input.vertexTint.rgb' : ''};
  if (tag > 0.5 && tag < 1.5) {
    color = frame.armorColorAndInspection.xyz${vertexColors && !splat ? ' * input.vertexTint.rgb' : ''};
  }
${baseColorMultiply}${splat?.colorApply ?? ''}${snippet?.hasMaterialHook ? `${snippet.litHookCall}${canopy > 0 ? ALPHA_COVERAGE_DITHER_WGSL : '  '}if (alphaMode > 0.5) {
    let rawAlpha = opacity * textureAlpha${vertexColors ? ' * input.vertexTint.a' : ''};
    if (alphaMode > 1.5) {
${pass ? pass.idBlendCutout : '      alpha = rawAlpha;'}
    } else {
      if (rawAlpha < alphaCutoff) {
        discard;
      }
      alpha = 1.0;
    }
  }
` : ''}  ${layers?.emissionFresnel || layers?.emissionMask ? 'var' : 'let'} emission = instance.emissiveAndBaseMap.rgb * instance.surfaceAndFlags.y${hasBaseMap ? ' * select(vec3<f32>(1.0), emissiveSample.rgb, mapParameters.flags.w > 0.5)' : ''};
${layerEmissionHookWgsl(layers)}${pass?.rawBranch ?? ''}
  if (tag > 9.5 && tag < 10.5) {
    let unlitRadiance = color * exposure + emission;
    var unlitColor = select(
      pow(max(unlitRadiance, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)),
      unlitRadiance,
      hdrEnabled > 0.5,
    );
    if (frame.fillColor0.w > 0.5) {
      let distanceInFog = max(length(input.worldPosition - eye) - frame.fillColor1.w, 0.0);
      var horizon = frame.fogAndFloor.xyz;
      if (frame.hdrAndEnvironment.y > 1.5) {
        horizon = environmentRadiance(-viewDirection, 0.0);
      }
      let horizonColor = select(displayRadiance(horizon, exposure, hdrEnabled), vec3<f32>(0.0), alphaMode > 2.5);
      unlitColor = mix(unlitColor, horizonColor, (1.0 - exp(-distanceInFog * frame.fogAndFloor.w)) * frame.ambientAndWorld.y);
    }
    return blendedOutput(unlitColor, unlitColor, alpha, clamp(textureAlpha, 0.0, 1.0), alphaMode);
  }

  var metallic = instance.colorAndMetallic.w;
  var roughness = clamp(instance.surfaceAndFlags.x, 0.075, 1.0);
  if (tag > 0.5 && tag < 1.5) {
    metallic = frame.armorSurfaceAndDeform.x;
    roughness = frame.armorSurfaceAndDeform.y;
  }
${hasBaseMap ? materialMapRoughnessWgsl(wear) : ''}${splat?.roughnessApply ?? ''}${wear ? WEAR_SURFACE_WGSL : ''}  let specularAntiAliasing = frame.ambientGroundDelta.w;
  if (specularAntiAliasing > 0.0) {
    let screenVariance = 0.25 * (dot(normalDeltaX, normalDeltaX) + dot(normalDeltaY, normalDeltaY));
    let widening = min(2.0 * screenVariance + 0.5 * normalVariance, 0.25);
    roughness = clamp(sqrt(roughness * roughness + specularAntiAliasing * widening), 0.075, 1.0);
  }
  let shadowBlind = instance.surfaceAndFlags.w > 0.5 || frame.ambientAndWorld.w > 0.5;
${detailRoughnessStep}${hasBaseMap ? MATERIAL_MAP_FADE_WGSL : ''}${hair && !pass ? HAIR_BRANCH_WGSL : ''}${water ? `${water.state}${water.surfaceBlock}` : ''}
${canopy === 1 || canopy === 2 || canopy === 4 ? CANOPY_SURFACE_WGSL : ''}${groundDetail ? GROUND_SURFACE_WGSL : ''}${surfaceCover ? surfaceCoverSurfaceWgsl(wear) : ''}${wetness ? wetness.surface({ hasBaseMap, height, groundVisibility }) : ''}${pass?.lightingSurface ?? ''}  let dielectric = vec3<f32>(instance.coatLobe.zw, instance.lightLinkingSlot.z);
  ${layers?.iridescence ? 'var' : 'let'} baseReflectance = mix(dielectric, color, metallic);
  let grazingReflectance = mix(instance.alphaAndMaterial.w, 1.0, metallic);
${layers?.anisotropy ? '  var specularNormal = normal;\n' : ''}${layerMainSetupWgsl(layers)}  let environmentEnabled = frame.hdrAndEnvironment.y > 0.5;
  let normalView = clamp(dot(normal, viewDirection), 0.001, 1.0);
  var brdfLookup = vec2<f32>(0.0);
  var directSpecularGain = vec3<f32>(1.0);
  if (environmentEnabled) {
${lightShading ? LIGHT_BRDF : FULL_BRDF}
  }

  let worldMode = frame.ambientAndWorld.y;
  let daylight = frame.ambientAndWorld.z;
  let ambientIntensity = frame.ambientAndWorld.x;
  let fillIntensity = frame.keyColorAndFill.w;
  ${water ? 'var' : 'let'} keyColor = frame.keyColorAndFill.xyz;
  let lightDirection = frame.lightDirectionAndBias.xyz;
  let hasSunKey = dot(keyColor, vec3<f32>(1.0)) > 0.0;
  let room = frame.sunDiscRadiance.w;
  let needsVisibility = !shadowBlind && frame.lightCounts.w != 0u && (hasSunKey || (environmentEnabled && room > 0.0) || (tag > 1.5 && tag < 2.5)${compositeMode === 2 ? ' || true' : ''}${pass?.shadowNeedsVisibility ?? ''});
  var visibility = 1.0;
  if (needsVisibility) {
    visibility = ${cascades ? 'cascadeVisibility(input.worldPosition, normal, input.clipPosition.xy)' : 'shadowVisibility(input.worldPosition, normal, shadowBlind)'};
  }

${water?.visibility ?? ''}
  let linkMask = lightLinkMask(instance.lightLinkingSlot);
  var radiance = vec3<f32>(0.0);
  var blendSpecular = vec3<f32>(0.0);

  if (hasSunKey) {
    let shadowTint = ${cascades ? 'cascadeTintTransmittance(input.worldPosition, normal, shadowBlind, input.clipPosition.xy)' : 'tintedShadowTransmittance(input.worldPosition, normal, shadowBlind)'};
    let sunTerm = illuminate(normal, viewDirection, normalize(lightDirection), keyColor * visibility * shadowTint * f32(lightLinked(linkMask, 0u)), color, metallic, roughness, baseReflectance, grazingReflectance, directSpecularGain);
    radiance += sunTerm.radiance;
    blendSpecular += sunTerm.specular;
  }

  if (fillIntensity > 0.0) {
    let fill0 = mix(frame.fillColor0.xyz, vec3<f32>(0.12, 0.17, 0.20) * daylight, worldMode) * fillIntensity${groundVisibility ? ' * mix(1.0, input.groundSky, worldMode)' : ''};
    let fill1 = frame.fillColor1.xyz * mix(1.0, 0.25 * daylight, worldMode) * fillIntensity${groundVisibility ? ' * mix(1.0, input.groundSky, worldMode)' : ''};
    let fillTerm0 = illuminate(normal, viewDirection, normalize(vec3<f32>(4.0, 2.0, -3.0)), fill0, color, metallic, roughness, baseReflectance, grazingReflectance, directSpecularGain);
    let fillTerm1 = illuminate(normal, viewDirection, normalize(vec3<f32>(1.0, 2.0, 5.0)), fill1, color, metallic, roughness, baseReflectance, grazingReflectance, directSpecularGain);
    radiance += fillTerm0.radiance + fillTerm1.radiance;
    blendSpecular += fillTerm0.specular + fillTerm1.specular;
  }

  let pointCount = min(frame.lightCounts.x, ${MAX_POINT_LIGHTS}u);
  for (var index = 0u; index < pointCount; index += 1u) {
${lightLinkSkipWgsl(POINT_FIRST_BIT)}    let offset = frame.pointPositions[index].xyz - input.worldPosition;
    let distanceSquared = dot(offset, offset);
    if (distanceSquared < 1e-12 || frame.pointColors[index].w == 0.0) {
      continue;
    }
    let attenuation = localAttenuation(distanceSquared, frame.pointPositions[index].w, pointLightRadiusAt(index));
    if (attenuation == 0.0) {
      continue;
    }
    var lightRadiance = frame.pointColors[index].rgb * frame.pointColors[index].w * attenuation;
    let pointShadowTile = pointShadowTileAt(index);
    if (localShadows.viewportAndFlags.y > 0.5 && pointShadowTile >= 0.0 && !shadowBlind) {
      let tile = i32(pointShadowTile) + pointShadowFace(-offset);
      lightRadiance *= localShadowVisibility(tile, input.worldPosition, normal, sqrt(distanceSquared));
    }
    let pointTerm = illuminate(normal, viewDirection, offset * inverseSqrt(distanceSquared), lightRadiance, color, metallic, roughness, baseReflectance, grazingReflectance, directSpecularGain);
    radiance += pointTerm.radiance;
    blendSpecular += pointTerm.specular;
  }

  let spotCount = min(frame.lightCounts.y, ${MAX_SPOT_LIGHTS}u);
  for (var index = 0u; index < spotCount; index += 1u) {
${lightLinkSkipWgsl(SPOT_FIRST_BIT)}    let offset = frame.spotPositions[index].xyz - input.worldPosition;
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
    var lightRadiance = frame.spotColors[index].rgb * frame.spotColors[index].w * attenuation * lightProfileGain(index, coneCosine);
    if (localShadows.viewportAndFlags.y > 0.5 && frame.spotParameters[index].z >= 0.0 && !shadowBlind) {
      lightRadiance *= localShadowVisibility(i32(frame.spotParameters[index].z), input.worldPosition, normal, sqrt(distanceSquared));
    }
    let spotTerm = illuminate(normal, viewDirection, toLight, lightRadiance, color, metallic, roughness, baseReflectance, grazingReflectance, directSpecularGain);
    radiance += spotTerm.radiance;
    blendSpecular += spotTerm.specular;
  }

${AREA_LIGHT_LOOP_WGSL}  var occlusion = 1.0;
${hasBaseMap ? MATERIAL_MAP_OCCLUSION_WGSL : ''}${splat ? '  occlusion *= splatCavity;\n' : ''}${groundVisibility ? (canopy >= 2 ? `  occlusion *= mix(input.groundSky, max(input.groundSky, ${FOLIAGE_MIN_SKY_VISIBILITY}), 1.0 - visibility);\n` : '  occlusion *= input.groundSky;\n') : ''}${wetness?.occlusion ?? ''}${pass?.envLightDecl ?? ''}  var reflected = reflect(-viewDirection, ${layers?.anisotropy ? 'specularNormal' : 'normal'});
  reflected = probeSampleDirection(reflected, input.worldPosition);
${irradianceGrid ? IRRADIANCE_GRID_OCCLUSION_WGSL : ''}  if (environmentEnabled) {
    occlusion *= mix(1.0, mix(0.25, 1.0, visibility), room * (1.0 - metallic));
    let ambientMix = frame.ambientSkyAndMix.w;
    let envTerm = environmentLighting(
      normal,
      baseReflectance,
      reflected,
      color * (1.0 - ambientMix),
      metallic,
      roughness,
      grazingReflectance,
      occlusion,
      ambientIntensity,
      brdfLookup,
      directSpecularGain,
    );
    radiance += envTerm.radiance;
    blendSpecular += envTerm.specular;
${pass?.envLightIbl ?? ''}    let keyReach = visibility * smoothstep(0.0, 0.12, dot(normal, normalize(lightDirection))) * step(0.003, dot(keyColor, vec3<f32>(1.0)));
    let flatAmbient = frame.ambientSkyAndMix.xyz + frame.ambientGroundDelta.xyz * (0.5 - 0.5 * normal.y);
    radiance += flatAmbient * color * (1.0 - metallic) * occlusion * ambientIntensity * mix(1.0 - keyReach, 1.0, ambientMix);
  } else {
    let reflectance = fresnel(max(dot(normal, viewDirection), 0.0), baseReflectance, grazingReflectance);
    let fogColor = frame.fogAndFloor.xyz;
    var surroundings = select(
      studioEnvironment(reflected, roughness),
      mix(fogColor * 0.8, vec3<f32>(0.20, 0.38, 0.52) * 1.6, smoothstep(-0.15, 0.7, reflected.y)),
      worldMode > 0.5,
    );
    if (probeActive()) {
      surroundings = environmentRadiance(reflected, roughness * specularLevelMax()) / probeSurroundingsWeight(daylight, worldMode);
    }
    let surroundingsSpecular = surroundings * reflectance${canopy > 0 ? ' * 0.3' : ''} * (1.0 - roughness * 0.55) * mix(1.0, 0.5 * daylight, worldMode) * occlusion * ambientIntensity;
    radiance += surroundingsSpecular;
    blendSpecular += surroundingsSpecular;
${pass?.envLightStudio ? pass.envLightStudio : '    radiance += color * (1.0 - metallic) * mix(vec3<f32>(0.16, 0.20, 0.22), vec3<f32>(0.19, 0.25, 0.30) * max(daylight, 0.08), worldMode) * (0.45 + 0.55 * max(normal.y, 0.0)) * occlusion * ambientIntensity;\n'}  }
${lightMap ? LIGHT_RADIANCE_WGSL : ''}${irradianceGrid ? IRRADIANCE_GRID_RADIANCE_WGSL : ''}${SUBSURFACE_CALL_WGSL}${groundDetail ? MOSS_LIGHT_WGSL : ''}${canopy > 0 ? canopyLightWgsl({ canopy, cascades: Boolean(cascades) }) : ''}${waterMirror?.stateVars ?? ''}${wetness?.worldLight ?? ''}${layerSheenCallWgsl(layers) ?? SHEEN_CALL_WGSL}${layerClearCoatCallWgsl(layers, wear || surfaceCover) ?? clearCoatCallWgsl(wear || surfaceCover)}  radiance += emission;
${waterMirror?.afterEmission ?? ''}${water?.afterEmission ?? ''}${waterMirror?.waterHook ?? ''}${snippet?.hasWaterHook && water?.surface ? snippet.waterHookCall : ''}${water?.finalBlock ?? ''}${FIRE_SMOKE_FRAGMENT_WGSL}${pass?.worldFinal ?? ''}
  // Distance fog, matching the end of the WebGL2 fragment shader. Additive light fades to black instead of glowing.
  let fogDirection = normalize(input.worldPosition - eye);
  let fogAmount = 1.0 - exp(-max(length(input.worldPosition - eye) - frame.fillColor1.w, 0.0) * frame.fogAndFloor.w${fogScale});
  let fogScatter = frame.fogAndFloor.xyz + keyColor * 0.05 * pow(max(dot(fogDirection, normalize(lightDirection)), 0.0), 6.0) * daylight;
  var fogTarget = fogScatter;
  if (frame.hdrAndEnvironment.y > 1.5) {
    let skyDirection = vec3<f32>(fogDirection.x, max(fogDirection.y, 0.01), fogDirection.z);
    fogTarget = mix(fogScatter, environmentRadiance(skyDirection, 0.25 * specularLevelMax()) * ambientIntensity, 0.75 * fogAmount);
  }
  radiance = select(mix(radiance, fogTarget, fogAmount * worldMode), radiance * (1.0 - fogAmount * worldMode), alphaMode > 2.5);
  if (frame.armorColorAndInspection.w > 0.5) {
    radiance = normal * 0.5 + vec3<f32>(0.5);
  }

  let displayedColor = displayRadiance(radiance, exposure, hdrEnabled);
  var outputColor = vec4<f32>(displayedColor, alpha);
  if (alphaMode > 1.5 && alphaMode < 2.5) {
    let displayedDiffuse = displayRadiance(max(radiance - blendSpecular, vec3<f32>(0.0)), exposure, hdrEnabled);
    outputColor = blendedOutput(displayedColor, displayedDiffuse, alpha, clamp(textureAlpha, 0.0, 1.0), alphaMode);
  }
  if (tag > 1.5 && tag < 2.5 && frame.armorColorAndInspection.w < 0.5) {
    let distanceFade = exp(-length(input.worldPosition.xz) * 0.08);
    let contact = 1.0 - 0.1 * exp(-dot(input.worldPosition.xz, input.worldPosition.xz) * 1.4);
    var floorColor = mix(vec3<f32>(0.145, 0.162, 0.177), vec3<f32>(0.17, 0.19, 0.205), distanceFade);
    floorColor = clamp(floorColor * color / vec3<f32>(0.04, 0.05, 0.06), vec3<f32>(0.0), vec3<f32>(1.0));
    let result = floorColor * (0.72 + 0.28 * visibility) * contact;
    outputColor = vec4<f32>(select(result, pow(result, vec3<f32>(2.2)), hdrEnabled > 0.5), alpha);
  }
${COMPOSITE_WGSL[compositeMode]}  return outputColor;
}`;
}

// Grading works on straight colour. Like WebGL2, use the centre texel on a transparent canvas
// so edge filtering never mixes neighbouring colours with a different coverage.
const STRAIGHT_COLOR = `  let center = textureSampleLevel(frameTexture, frameSampler, uv, 0.0);
  let coverage = center.a;
  var color = center.rgb / max(coverage, 0.00001);
`;

const FILTERED_COLOR = `  let texel = vec2<f32>(1.0) / max(post.resolution.xy, vec2<f32>(1.0));
  let center = sampleFrame(uv);
  let northwest = sampleFrame(uv + vec2<f32>(-1.0, -1.0) * texel);
  let northeast = sampleFrame(uv + vec2<f32>(1.0, -1.0) * texel);
  let southwest = sampleFrame(uv + vec2<f32>(-1.0, 1.0) * texel);
  let southeast = sampleFrame(uv + vec2<f32>(1.0, 1.0) * texel);
  let centerLuma = luminance(center);
  let northwestLuma = luminance(northwest);
  let northeastLuma = luminance(northeast);
  let southwestLuma = luminance(southwest);
  let southeastLuma = luminance(southeast);
  let minimumLuma = min(centerLuma, min(min(northwestLuma, northeastLuma), min(southwestLuma, southeastLuma)));
  let maximumLuma = max(centerLuma, max(max(northwestLuma, northeastLuma), max(southwestLuma, southeastLuma)));
  var direction = vec2<f32>(
    -((northwestLuma + northeastLuma) - (southwestLuma + southeastLuma)),
    (northwestLuma + southwestLuma) - (northeastLuma + southeastLuma),
  );
  let reduction = max((northwestLuma + northeastLuma + southwestLuma + southeastLuma) * 0.03125, 0.0078125);
  direction = clamp(direction / (min(abs(direction.x), abs(direction.y)) + reduction), vec2<f32>(-6.0), vec2<f32>(6.0)) * texel;
  let first = 0.5 * (sampleFrame(uv + direction * (-1.0 / 6.0)) + sampleFrame(uv + direction * (1.0 / 6.0)));
  let second = first * 0.5 + 0.25 * (sampleFrame(uv - direction * 0.5) + sampleFrame(uv + direction * 0.5));
  let secondLuma = luminance(second);
  var color = select(second, first, secondLuma < minimumLuma || secondLuma > maximumLuma);
  if (maximumLuma - minimumLuma < max(0.03, maximumLuma * 0.125)) {
    color = center;
  }
`;

/** WGSL fullscreen HDR resolve + FXAA + view transform post shader matching `src/post.js`. */
export function createWebGpuPostShader({ viewTransform = 'aces', transparent = false, explosionWgsl = null } = {}) {
  const transformWgsl = requireViewTransform(viewTransform);
  const explosionBindings = explosionWgsl?.bindings ?? '';
  const explosionFunctions = explosionWgsl?.functions ?? '';
  const explosionCall = explosionWgsl?.call ?? '';
  return `@group(0) @binding(0) var frameTexture: texture_2d<f32>;
@group(0) @binding(1) var frameSampler: sampler;
// resolution: width, height, hasLook (0 or 1), linearOutput (0 or 1). grade: saturation, contrast, temperature, vignette. finish: grain, bloom strength, time, dither (0 or 1).
// occlusion: strength, the texel size of the half-resolution occlusion target, and skipPreVolume (1 when volume pass already ran FXAA/AO/bloom). exposure: the auto exposure scale (1 when off), then monochrome, fade and bloom.keepHue.
struct PostUniforms {
  resolution: vec4<f32>,
  grade: vec4<f32>,
  finish: vec4<f32>,
  occlusion: vec4<f32>,
  exposure: vec4<f32>,
};
@group(0) @binding(2) var<uniform> post: PostUniforms;
@group(0) @binding(3) var bloomTexture: texture_2d<f32>;
@group(0) @binding(4) var occlusionTexture: texture_2d<f32>;
@group(0) @binding(5) var lookTexture: texture_3d<f32>;
${explosionBindings}${transformWgsl}
${FULLSCREEN_TRIANGLE_WGSL}
${explosionFunctions}fn luminance(color: vec3<f32>) -> f32 {
  return dot(color, vec3<f32>(0.299, 0.587, 0.114));
}

// Interleaved gradient noise of one 8-bit step (src/post.js OUTPUT_DITHER_FUNCTION): 64 patterns, one per millisecond of frame time.
fn outputDither(pixel: vec2<f32>, frameTime: f32) -> f32 {
  let rawSlot = floor(frameTime * 1000.0 + 0.5);
  let slot = rawSlot - 64.0 * floor(rawSlot / 64.0);
  return (fract(52.9829189 * fract(dot(pixel + 5.588238 * slot, vec2<f32>(0.06711056, 0.00583715)))) - 0.5) / 255.0;
}

fn sampleFrame(uv: vec2<f32>) -> vec3<f32> {
  return textureSampleLevel(frameTexture, frameSampler, uv, 0.0).rgb;
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let uv = input.textureCoordinate;
  let preVolumeDone = post.occlusion.w > 0.5;
${transparent ? STRAIGHT_COLOR : FILTERED_COLOR}  if (preVolumeDone) {
    color = center;
  }
  if (!preVolumeDone && post.occlusion.x > 0.0) {
    var visibility = 0.0;
    for (var row = -1; row <= 1; row++) {
      for (var column = -1; column <= 1; column++) {
        visibility += textureSampleLevel(occlusionTexture, frameSampler, uv + vec2<f32>(f32(column), f32(row)) * post.occlusion.yz, 0.0).r;
      }
    }
    // Occlusion belongs to indirect light, so pixels already bright from direct light keep less of it.
    let directShare = 1.0 / (1.0 + 0.4 * luminance(color));
    color = color * mix(1.0, visibility / 9.0, post.occlusion.x * directShare);
  }
  let sourcePeak = max(color.r, max(color.g, color.b)) * post.exposure.x;
  var bloomLight = vec3<f32>(0.0);
  if (post.finish.y > 0.0) {
    bloomLight = textureSampleLevel(bloomTexture, frameSampler, uv, 0.0).rgb * post.finish.y;
    if (!preVolumeDone) {
      color += bloomLight;
    }
  }
  // Linear output (#4361, src/linear-output-shader.js): scene radiance after bloom, with no auto exposure, view transform, look or clamp.
  if (post.resolution.w > 0.5) {
    color *= 1.0 - post.exposure.z;
    return vec4<f32>(${transparent ? 'color * coverage, coverage' : 'color, 1.0'});
  }
  // Auto exposure scales the frame, bloom included, before the tone map (src/auto-exposure.js).
  color = color * post.exposure.x;
  var mapped = selectedViewTransform(color);
  if (post.exposure.w > 0.5) {
    // Match bloom-keep-hue.js. Preserve channel ratios on an emissive face and chroma in its halo.
    let low = min(color.r, min(color.g, color.b));
    let high = max(color.r, max(color.g, color.b));
    let mappedHigh = selectedViewTransform(vec3<f32>(high));
    var position = vec3<f32>(0.0);
    if (high - low > 0.00001) {
      position = (color - low) / (high - low);
    }
    let chroma = mix(selectedViewTransform(vec3<f32>(low)), mappedHigh, position);
    var hue = vec3<f32>(0.0);
    if (high > 0.0) {
      hue = color * (mappedHigh.x / high);
    }
    let kept = mix(chroma, hue, smoothstep(0.8, 2.0, sourcePeak));
    let bloomPeak = max(bloomLight.r, max(bloomLight.g, bloomLight.b));
    mapped = mix(mapped, kept, bloomPeak / (bloomPeak + 0.02));
  }
  color = pow(mapped, vec3<f32>(1.0 / 2.2));
${explosionCall}  // The grade runs on the display colour, in the order of the WebGL2 post pass.
  color = mix(color, vec3<f32>(luminance(color)), post.exposure.y);
  if (post.grade.x != 1.0) {
    color = mix(vec3<f32>(luminance(color)), color, post.grade.x);
  }
  if (post.grade.y != 1.0) {
    color = (color - 0.5) * post.grade.y + 0.5;
  }
  if (post.grade.z != 0.0) {
    color = color * vec3<f32>(1.0 + post.grade.z * 0.1, 1.0, 1.0 - post.grade.z * 0.1);
  }
  let centered = uv * 2.0 - 1.0;
  color = color * max(0.0, 1.0 - post.grade.w * dot(centered, centered));
  // WebGL2 counts pixels from the bottom left, so the row is flipped to give the same noise.
  let glPixel = vec2<f32>(input.clipPosition.x, post.resolution.y - input.clipPosition.y);
  let grain = fract(sin(dot(glPixel + floor(post.finish.z * 24.0), vec2<f32>(12.9898, 78.233))) * 43758.5453) - 0.5;
  color = color + grain * post.finish.x;
  // The look LUT runs on display-encoded colour right before alpha, fade and dither (src/view-transform-shader.js).
  if (post.resolution.z > 0.5) {
    let lookSize = f32(textureDimensions(lookTexture, 0).x);
    let lookCoordinate = clamp(color, vec3<f32>(0.0), vec3<f32>(1.0)) * ((lookSize - 1.0) / lookSize) + 0.5 / lookSize;
    color = textureSampleLevel(lookTexture, frameSampler, lookCoordinate, 0.0).rgb;
  }
  color *= 1.0 - post.exposure.z;
  if (post.finish.w > 0.5) {
    color = color + outputDither(glPixel, post.finish.z);
  }
  return vec4<f32>(${transparent ? 'color * coverage, coverage' : 'color, 1.0'});
}`;
}
