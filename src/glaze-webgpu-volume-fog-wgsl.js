// WGSL shaders for WebGPU volume fog, local volumes, closed mesh volume pass, mipmap downsample and volumetric explosion (#4363).
// Mirrors src/fog-shader.js, src/mesh-volume-pass.js, src/explosion-shader.js and the FXAA/AO/bloom prelude of src/post.js.
import { CLOUD_MAXIMUM_STEPS } from './local-volume-grid.js';
import { LOCAL_VOLUME_RAMP_STOPS } from './local-volume-ramp.js';
import {
  LOCAL_VOLUME_BLUR_PIXELS,
  LOCAL_VOLUME_BLUR_RATE,
  LOCAL_VOLUME_DETAIL_SHADOW_TAPS,
  LOCAL_VOLUME_EDGE_WARP,
  LOCAL_VOLUME_GRID_MAXIMUM_STEPS,
  LOCAL_VOLUME_GRID_SHADOW_TAPS,
  LOCAL_VOLUME_KEY_GAIN,
  LOCAL_VOLUME_LIGHT_DEPTH_SATURATION,
  LOCAL_VOLUME_MAXIMUM_NOISE_OCTAVES,
  LOCAL_VOLUME_MAXIMUM_OCTAVE_STEPS,
  LOCAL_VOLUME_MAXIMUM_SCATTER_OCTAVES,
  LOCAL_VOLUME_MAXIMUM_STEPS,
  LOCAL_VOLUME_MULTI_ANISOTROPY,
  LOCAL_VOLUME_MULTI_EXTINCTION,
  LOCAL_VOLUME_MULTI_SCATTER,
  LOCAL_VOLUME_SHADOW_STRENGTH,
  LOCAL_VOLUME_SKY_GAIN,
  LOCAL_VOLUME_STEPS_PER_NOISE_CELL,
  LOCAL_VOLUME_SUN_FLATTEN,
  LOCAL_VOLUME_SURFACE_SHADOW_TAPS,
  MAX_LOCAL_VOLUMES,
} from './local-volumes.js';
import {
  BLACKBODY_RADIANCE_SCALE,
  BLACKBODY_TABLE_COUNT,
  BLACKBODY_TABLE_FIRST_KELVIN,
  BLACKBODY_TABLE_STEP_KELVIN,
  GRID_BORDER_VOXELS,
  GRID_MOTION_TIME_STEP,
} from './volume-grid.js';
import { STEP_INTEGRAL_WGSL } from './volume-step-integral.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';

export const VOLUME_UNIFORM_FLOATS = 224;
export const VOLUME_UNIFORM_BYTES = VOLUME_UNIFORM_FLOATS * 4;
export const LOCAL_VOLUME_UNIFORM_FLOATS = 584;
export const LOCAL_VOLUME_UNIFORM_BYTES = LOCAL_VOLUME_UNIFORM_FLOATS * 4;
export const MESH_VOLUME_UNIFORM_FLOATS = 56;
export const MESH_VOLUME_UNIFORM_BYTES = MESH_VOLUME_UNIFORM_FLOATS * 4;
export const EXPLOSION_UNIFORM_FLOATS = 24;
export const EXPLOSION_UNIFORM_BYTES = EXPLOSION_UNIFORM_FLOATS * 4;

const GRID_LIGHT_DEPTH_TAPS = 3;
const GRID_DETAIL_CONTRAST = 1.1;
const CLOUD_SLICE_RATIO = 3;
const FOG_LIGHT_SUBSEGMENTS = 3;

export const MIP_DOWNSAMPLE_WGSL = `@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  return textureSampleLevel(sourceTexture, sourceSampler, input.textureCoordinate, 0.0);
}
`;

function depthSampleWgsl(multisampled, reversedDepth, depthBindingName = 'sceneDepth') {
  if (multisampled) {
    if (reversedDepth) {
      return `  var nearest = 0.0;
  for (var sampleIndex = 0u; sampleIndex < textureNumSamples(${depthBindingName}); sampleIndex += 1u) {
    nearest = max(nearest, textureLoad(${depthBindingName}, pixel, i32(sampleIndex)));
  }
  return 1.0 - nearest;`;
    }
    return `  var nearest = 1.0;
  for (var sampleIndex = 0u; sampleIndex < textureNumSamples(${depthBindingName}); sampleIndex += 1u) {
    nearest = min(nearest, textureLoad(${depthBindingName}, pixel, i32(sampleIndex)));
  }
  return nearest;`;
  }
  return reversedDepth
    ? `  return 1.0 - textureLoad(${depthBindingName}, pixel, 0);`
    : `  return textureLoad(${depthBindingName}, pixel, 0);`;
}

export function createMeshVolumeShader({ multisampled = true, reversedDepth = false } = {}) {
  return `struct MeshVolumeUniforms {
  viewProjection: mat4x4<f32>,
  model: mat4x4<f32>,
  inverseViewProjection: mat4x4<f32>,
  eyeAndOrthographic: vec4<f32>,
  resolutionAndParams: vec4<f32>,
};
@group(0) @binding(0) var<uniform> meshUniforms: MeshVolumeUniforms;
@group(0) @binding(1) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};

struct MeshVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) worldPosition: vec3<f32>,
};

@vertex
fn vertexMain(@location(0) position: vec3<f32>) -> MeshVertexOutput {
  let world = meshUniforms.model * vec4<f32>(position, 1.0);
  var clip = meshUniforms.viewProjection * world;
  clip.z = 0.5 * (clip.z + clip.w);
  var output: MeshVertexOutput;
  output.clipPosition = clip;
  output.worldPosition = world.xyz;
  return output;
}

fn loadDepthAtPixel(rawPixel: vec2<i32>, size: vec2<i32>) -> f32 {
  let pixel = clamp(rawPixel, vec2<i32>(0), size - vec2<i32>(1));
${depthSampleWgsl(multisampled, reversedDepth)}
}

@fragment
fn fragmentMain(input: MeshVertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  let resolution = meshUniforms.resolutionAndParams.xy;
  let layerOffset = meshUniforms.resolutionAndParams.z;
  let entryPass = meshUniforms.resolutionAndParams.w;
  let pixelTopDown = vec2<f32>(input.clipPosition.x, input.clipPosition.y - layerOffset);
  let glUv = vec2<f32>(pixelTopDown.x / resolution.x, 1.0 - pixelTopDown.y / resolution.y);
  let clipXY = glUv * 2.0 - 1.0;
  let farPoint = meshUniforms.inverseViewProjection * vec4<f32>(clipXY, 1.0, 1.0);
  let nearPoint = meshUniforms.inverseViewProjection * vec4<f32>(clipXY, -1.0, 1.0);
  let origin = select(meshUniforms.eyeAndOrthographic.xyz, nearPoint.xyz / nearPoint.w, meshUniforms.eyeAndOrthographic.w > 0.5);
  let direction = normalize(farPoint.xyz - origin * farPoint.w);
  let depth = loadDepthAtPixel(vec2<i32>(floor(pixelTopDown)), vec2<i32>(resolution));
  let surfacePoint = meshUniforms.inverseViewProjection * vec4<f32>(clipXY, depth * 2.0 - 1.0, 1.0);
  var surfaceDistance = 1e30;
  if (surfacePoint.w > 0.0) {
    surfaceDistance = max(0.0, dot(surfacePoint.xyz - origin * surfacePoint.w, direction) / surfacePoint.w);
  }
  let distanceAlongRay = clamp(dot(input.worldPosition - origin, direction), 0.0, surfaceDistance);
  if (entryPass > 0.5) {
    let noEntry = select(1e30, 60000.0, entryPass > 1.5);
    return vec4<f32>(0.0, select(noEntry, distanceAlongRay, frontFacing), 0.0, 0.0);
  }
  return vec4<f32>(select(distanceAlongRay, -distanceAlongRay, frontFacing), 0.0, 0.0, 0.0);
}
`;
}

export const EXPLOSION_POST_WGSL = Object.freeze({
  bindings: `struct ExplosionUniforms {
  inverseViewProjection: mat4x4<f32>,
  eyeAndProgress: vec4<f32>,
  timeAndUnused: vec4<f32>,
};
@group(1) @binding(0) var<uniform> explosionUniforms: ExplosionUniforms;
`,
  functions: `fn explosionHash(position: vec3<f32>) -> f32 {
  return fract(sin(dot(position, vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
}

fn explosionCloudNoise(position: vec3<f32>) -> f32 {
  let cell = floor(position);
  var fraction = fract(position);
  fraction = fraction * fraction * (3.0 - 2.0 * fraction);
  let lower = mix(
    mix(explosionHash(cell), explosionHash(cell + vec3<f32>(1.0, 0.0, 0.0)), fraction.x),
    mix(explosionHash(cell + vec3<f32>(0.0, 1.0, 0.0)), explosionHash(cell + vec3<f32>(1.0, 1.0, 0.0)), fraction.x),
    fraction.y,
  );
  let upper = mix(
    mix(explosionHash(cell + vec3<f32>(0.0, 0.0, 1.0)), explosionHash(cell + vec3<f32>(1.0, 0.0, 1.0)), fraction.x),
    mix(explosionHash(cell + vec3<f32>(0.0, 1.0, 1.0)), explosionHash(cell + vec3<f32>(1.0, 1.0, 1.0)), fraction.x),
    fraction.y,
  );
  return mix(lower, upper, fraction.z);
}

fn applyVolumeExplosion(background: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
  let glUv = vec2<f32>(uv.x, 1.0 - uv.y);
  let eye = explosionUniforms.eyeAndProgress.xyz;
  let explosionProgress = explosionUniforms.eyeAndProgress.w;
  let explosionTime = explosionUniforms.timeAndUnused.x;
  let endpoint = explosionUniforms.inverseViewProjection * vec4<f32>(glUv * 2.0 - 1.0, 1.0, 1.0);
  let direction = normalize(endpoint.xyz / endpoint.w - eye);
  let scale = 0.03 + explosionProgress * 0.97;
  let center = vec3<f32>(0.0, 12.0, 0.0) * scale;
  let radius = 15.0 * scale;
  let relative = eye - center;
  let projected = dot(relative, direction);
  let discriminant = projected * projected - dot(relative, relative) + radius * radius;
  if (discriminant <= 0.0) {
    return background;
  }
  let entry = max(0.0, -projected - sqrt(discriminant));
  let exitDistance = -projected + sqrt(discriminant);
  let stepSize = (exitDistance - entry) / 36.0;
  var accumulated = vec3<f32>(0.0);
  var transmittance = 1.0;
  for (var stepIndex = 0; stepIndex < 36; stepIndex += 1) {
    let position = (eye + direction * (entry + (f32(stepIndex) + 0.5) * stepSize)) / scale;
    if (position.y < 0.0) {
      continue;
    }
    let flow = position * 0.56 - vec3<f32>(0.0, explosionTime * 0.55, 0.0);
    let noise = explosionCloudNoise(flow) * 0.68 + explosionCloudNoise(flow * 2.1 + vec3<f32>(5.4, 1.7, 9.1)) * 0.32;
    let fireShape = 1.0 - length((position - vec3<f32>(0.0, 7.0, 0.0)) / vec3<f32>(7.0, 7.6, 7.0));
    let capShape = 1.0 - length((position - vec3<f32>(0.0, 18.0, 0.0)) / vec3<f32>(9.4, 5.7, 9.4));
    let stemShape = min(1.0 - length(position.xz) / 3.5, min((position.y - 8.0) / 3.0, (19.0 - position.y) / 3.0));
    let fireDensity = smoothstep(0.0, 0.32, fireShape + (noise - 0.5) * 0.6);
    let smokeDensity = smoothstep(0.0, 0.3, max(capShape, stemShape) + (noise - 0.5) * 0.45);
    let density = max(fireDensity * 0.7, smokeDensity * 1.2);
    let opacity = 1.0 - exp(-density * stepSize / scale * 0.30);
    let temperature = clamp(fireShape * 0.9 + noise * 0.65, 0.0, 1.0);
    var fireColor = mix(vec3<f32>(0.45, 0.018, 0.001), vec3<f32>(2.5, 0.9, 0.09), smoothstep(0.25, 0.95, temperature));
    fireColor = mix(fireColor, vec3<f32>(4.0, 2.8, 1.5), smoothstep(0.92, 1.0, temperature));
    var smokeColor = vec3<f32>(0.11, 0.085, 0.062) * (0.4 + noise * 0.8);
    smokeColor += vec3<f32>(0.18, 0.028, 0.002) * max(0.0, 1.0 - abs(position.y - 11.0) / 7.0);
    let color = mix(smokeColor, fireColor, fireDensity / max(0.001, fireDensity + smokeDensity));
    accumulated += color * opacity * transmittance;
    transmittance *= 1.0 - opacity;
    if (transmittance < 0.02) {
      break;
    }
  }
  accumulated = accumulated / (accumulated + 0.5);
  return accumulated + background * transmittance;
}
`,
  call: '  color = applyVolumeExplosion(color, uv);\n',
});

const VOLUME_STRUCTS_WGSL = `struct VolumeUniforms {
  inverseViewProjection: mat4x4<f32>,
  volumeLightProjection: mat4x4<f32>,
  eyeAndTime: vec4<f32>,
  resolutionAndFlags: vec4<f32>,
  postParams: vec4<f32>,
  volumeLightDirectionAndDensity: vec4<f32>,
  volumeLightColorAndSteps: vec4<f32>,
  volumeMinimumAndAnisotropy: vec4<f32>,
  volumeMaximumAndShadowAmbient: vec4<f32>,
  volumeColorAndGridFog: vec4<f32>,
  volumeAmbientAndNoiseAmount: vec4<f32>,
  volumeDriftAndNoiseScale: vec4<f32>,
  volumeRangeParams: vec4<f32>,
  volumeFlowParams: vec4<f32>,
  volumeDetailParams: vec4<f32>,
  volumeMultiParams: vec4<f32>,
  volumeBeamParams: vec4<f32>,
  volumeLightMeta: vec4<f32>,
  volumeLightPositions: array<vec4<f32>, 8>,
  volumeLightColors: array<vec4<f32>, 8>,
  volumeLightDirections: array<vec4<f32>, 8>,
  volumeLightCones: array<vec4<f32>, 8>,
};

struct LocalVolumeUniforms {
  localMeta: vec4<f32>,
  localSkyAmbientAndUnused: vec4<f32>,
  localVolumeCenters: array<vec4<f32>, 8>,
  localVolumeExtents: array<vec4<f32>, 8>,
  localVolumeAbsorption: array<vec4<f32>, 8>,
  localVolumeEmission: array<vec4<f32>, 8>,
  localVolumeSteps: array<vec4<f32>, 8>,
  localVolumeAxes: array<vec4<f32>, 24>,
  localVolumeGrid: array<vec4<f32>, 8>,
  localVolumeRampSetup: array<vec4<f32>, 8>,
  localVolumeRamp: array<vec4<f32>, ${MAX_LOCAL_VOLUMES * LOCAL_VOLUME_RAMP_STOPS}>,
};
`;

function localDepthFunctionsWgsl(kind) {
  const isGrid = kind === 'Grid';
  const maxTaps = isGrid ? GRID_LIGHT_DEPTH_TAPS : LOCAL_VOLUME_DETAIL_SHADOW_TAPS;
  const profileCall = isGrid
    ? 'localVolumeGridProfile(index, position + direction * (exitDistance * (f32(tap) + 0.5) / f32(taps)))'
    : 'localVolumeShapeProfile(index, position + direction * (exitDistance * (f32(tap) + 0.5) / f32(taps)), withNoise)';
  const singleProfileCall = isGrid
    ? 'localVolumeGridProfile(index, position + direction * (exitDistance * 0.5))'
    : 'localVolumeShapeProfile(index, position + direction * (exitDistance * 0.5), false)';
  return `fn localVolumeDepth${kind}(index: i32, position: vec3<f32>, direction: vec3<f32>, taps: i32, withNoise: bool) -> vec3<f32> {
  let exitDistance = max(localVolumeInterval(index, position, direction).y, 0.0);
  var profileSum = 0.0;
  for (var tap = 0; tap < ${maxTaps}; tap += 1) {
    if (tap >= taps) {
      break;
    }
    profileSum += min(${profileCall} * ${LOCAL_VOLUME_LIGHT_DEPTH_SATURATION.toFixed(3)}, 1.0);
  }
  return localUniforms.localVolumeAbsorption[index].rgb * (profileSum * exitDistance / f32(taps));
}

fn localVolumeDepthOnce${kind}(index: i32, position: vec3<f32>, direction: vec3<f32>) -> vec3<f32> {
  let exitDistance = max(localVolumeInterval(index, position, direction).y, 0.0);
  let profile = ${singleProfileCall};
  return localUniforms.localVolumeAbsorption[index].rgb * (min(profile * ${LOCAL_VOLUME_LIGHT_DEPTH_SATURATION.toFixed(3)}, 1.0) * exitDistance);
}

fn localVolumeSkyLight${kind}(index: i32, position: vec3<f32>) -> vec3<f32> {
  var open = vec3<f32>(0.0);
  for (var side = 0; side < 5; side += 1) {
    var direction = vec3<f32>(0.0, 0.0, -1.0);
    if (side == 0) {
      direction = vec3<f32>(0.0, 1.0, 0.0);
    } else if (side == 1) {
      direction = vec3<f32>(1.0, 0.0, 0.0);
    } else if (side == 2) {
      direction = vec3<f32>(-1.0, 0.0, 0.0);
    } else if (side == 3) {
      direction = vec3<f32>(0.0, 0.0, 1.0);
    }
    open += exp(-localVolumeDepthOnce${kind}(index, position, direction));
  }
  return localUniforms.localSkyAmbientAndUnused.rgb * (open * ${(0.2 * LOCAL_VOLUME_SKY_GAIN).toFixed(3)});
}
`;
}

function localScatterFunctionsWgsl(kind, isCloud, hasGridDetail) {
  return `${isCloud ? '' : localDepthFunctionsWgsl(kind)}
fn localVolumeInScatter${kind}(index: i32, position: vec3<f32>, direction: vec3<f32>) -> vec3<f32> {
  let towardSun = normalize(volumeUniforms.volumeLightDirectionAndDensity.xyz);
  let visibility = keyVisibility(position);
  var sunLight = vec3<f32>(0.0);
${isCloud ? `  var columns = localGridTexel(index, position).ga;
${hasGridDetail ? `  let tuft = localGridDetail(index, position) - 1.0;
  columns = max(vec2<f32>(0.0), columns + min(columns, vec2<f32>(1.0 / localUniforms.localVolumeEmission[index].w)) * tuft * 0.65);` : ''}` : ''}
  if (visibility > 0.001) {
${isCloud ? '    let lightDepth = localUniforms.localVolumeAbsorption[index].rgb * columns.y;' : `    let lightDirection = normalize(vec3<f32>(towardSun.x, towardSun.y * ${LOCAL_VOLUME_SUN_FLATTEN.toFixed(3)}, towardSun.z));
    let detailShadow = localUniforms.localVolumeGrid[index].y > 0.5 && localUniforms.localVolumeGrid[index].x < 0.5;
    let lightDepth = localVolumeDepth${kind}(index, position, lightDirection, select(3, ${LOCAL_VOLUME_DETAIL_SHADOW_TAPS}, detailShadow), detailShadow) * ${LOCAL_VOLUME_SHADOW_STRENGTH.toFixed(3)};`}
    let cosine = dot(direction, towardSun);
    let octaves = 1 + i32(localUniforms.localVolumeAxes[index * 3].w + 0.5);
    var phaseSum = vec3<f32>(0.0);
    var weight = 1.0;
    var extinction = 1.0;
    var anisotropy = localUniforms.localVolumeGrid[index].w;
    for (var octave = 0; octave < ${LOCAL_VOLUME_MAXIMUM_SCATTER_OCTAVES}; octave += 1) {
      if (octave >= octaves) {
        break;
      }
      phaseSum += weight * henyeyGreenstein(cosine, anisotropy) * exp(-lightDepth * extinction);
      weight *= ${LOCAL_VOLUME_MULTI_SCATTER.toFixed(3)};
      extinction *= ${LOCAL_VOLUME_MULTI_EXTINCTION.toFixed(3)};
      anisotropy *= ${LOCAL_VOLUME_MULTI_ANISOTROPY.toFixed(3)};
    }
    sunLight = volumeUniforms.volumeLightColorAndSteps.rgb * (visibility * ${LOCAL_VOLUME_KEY_GAIN.toFixed(3)}) * phaseSum;
  }
${isCloud ? `  let skyDepth = localUniforms.localVolumeAbsorption[index].rgb * columns.x;
  return sunLight + localUniforms.localSkyAmbientAndUnused.rgb * (0.085 + 0.75 * exp(-0.52 * skyDepth));` : `  return localVolumeSkyLight${kind}(index, position) + sunLight;`}
}
`;
}

function localVolumesWgsl({ localKind, hasMotion, hasNoiseOctaves, hasGridDetail, isCloud, preBloom }) {
  const withGrid = localKind !== 'shape';
  const withShape = localKind !== 'grid';
  const withGridDetail = hasGridDetail && withGrid;
  const profileSelection = withGrid && withShape
    ? '  return select(localVolumeShapeProfile(index, position, withNoise), localVolumeGridProfile(index, position), localUniforms.localVolumeGrid[index].x > 0.5);'
    : (withGrid
      ? '  return localVolumeGridProfile(index, position);'
      : '  return localVolumeShapeProfile(index, position, withNoise);');
  const motionFunction = hasMotion ? `fn localGridMotionPosition(index: i32, position: vec3<f32>, timeFraction: f32) -> vec3<f32> {
  let size = localUniforms.localVolumeExtents[index].xyz * 2.0;
  let unit = (position - localUniforms.localVolumeCenters[index].xyz) / size + 0.5;
  let paddedSize = vec3<f32>(textureDimensions(localGridVelocityTexture, 0));
  let sampleCoord = (unit * (paddedSize - ${2 * GRID_BORDER_VOXELS}.0) + ${GRID_BORDER_VOXELS}.0) / paddedSize;
  let velocity = textureSampleLevel(localGridVelocityTexture, linearClampSampler, sampleCoord, 0.0).rgb;
  return position - velocity * size * (localUniforms.localMeta.y * timeFraction);
}
` : '';
  return `fn localVolumeJitter(glFragCoord: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(glFragCoord, vec2<f32>(0.06711056, 0.00583715))));
}

${withShape || withGridDetail ? `fn localVolumeCellHash(cell: vec3<f32>) -> f32 {
  var scrambled = fract(cell * 0.1031);
  scrambled += dot(scrambled, scrambled.zyx + 31.32);
  return fract((scrambled.x + scrambled.y) * scrambled.z);
}

fn localVolumeNoise(position: vec3<f32>) -> f32 {
  let cell = floor(position);
  var fraction = fract(position);
  fraction = fraction * fraction * (3.0 - 2.0 * fraction);
  let lower = mix(
    mix(localVolumeCellHash(cell), localVolumeCellHash(cell + vec3<f32>(1.0, 0.0, 0.0)), fraction.x),
    mix(localVolumeCellHash(cell + vec3<f32>(0.0, 1.0, 0.0)), localVolumeCellHash(cell + vec3<f32>(1.0, 1.0, 0.0)), fraction.x),
    fraction.y,
  );
  let upper = mix(
    mix(localVolumeCellHash(cell + vec3<f32>(0.0, 0.0, 1.0)), localVolumeCellHash(cell + vec3<f32>(1.0, 0.0, 1.0)), fraction.x),
    mix(localVolumeCellHash(cell + vec3<f32>(0.0, 1.0, 1.0)), localVolumeCellHash(cell + vec3<f32>(1.0, 1.0, 1.0)), fraction.x),
    fraction.y,
  );
  return mix(lower, upper, fraction.z);
}

${hasNoiseOctaves ? `fn localVolumeFractalNoise(position: vec3<f32>, octaves: i32) -> f32 {
  var sum = 0.0;
  var weight = 1.0;
  var weightSum = 0.0;
  var frequency = 1.0;
  for (var octave = 0; octave < ${LOCAL_VOLUME_MAXIMUM_NOISE_OCTAVES}; octave += 1) {
    if (octave >= octaves) {
      break;
    }
    sum += weight * localVolumeNoise(position * frequency);
    weightSum += weight;
    weight *= 0.5;
    frequency *= 2.0;
  }
  return sum / weightSum;
}
` : ''}` : ''}fn localVolumeLocal(index: i32, vector: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    dot(localUniforms.localVolumeAxes[index * 3].xyz, vector),
    dot(localUniforms.localVolumeAxes[index * 3 + 1].xyz, vector),
    dot(localUniforms.localVolumeAxes[index * 3 + 2].xyz, vector),
  );
}

fn localVolumeInterval(index: i32, origin: vec3<f32>, direction: vec3<f32>) -> vec2<f32> {
  let center = localUniforms.localVolumeCenters[index].xyz;
  let halfSize = localUniforms.localVolumeExtents[index].xyz;
  if (localUniforms.localVolumeCenters[index].w > 0.5) {
    let offset = origin - center;
    let along = dot(offset, direction);
    let discriminant = along * along - (dot(offset, offset) - halfSize.x * halfSize.x);
    if (discriminant <= 0.0) {
      return vec2<f32>(0.0);
    }
    let root = sqrt(discriminant);
    return vec2<f32>(-along - root, -along + root);
  }
  let localOrigin = localVolumeLocal(index, origin - center);
  let localDirection = localVolumeLocal(index, direction);
  var entry = -1e30;
  var exitDistance = 1e30;
  for (var axis = 0; axis < 3; axis += 1) {
    let relative = -localOrigin[axis];
    if (localDirection[axis] == 0.0) {
      if (abs(relative) > halfSize[axis]) {
        return vec2<f32>(0.0);
      }
    } else {
      let first = (relative - halfSize[axis]) / localDirection[axis];
      let second = (relative + halfSize[axis]) / localDirection[axis];
      entry = max(entry, min(first, second));
      exitDistance = min(exitDistance, max(first, second));
    }
  }
  return vec2<f32>(entry, exitDistance);
}

${withShape ? `fn localVolumeWarpedFade(position: f32, noiseAmount: f32, noise: f32) -> f32 {
  let clamped = clamp(position, 0.0, 1.0);
  return clamped + (0.5 - noise) * noiseAmount * ${LOCAL_VOLUME_EDGE_WARP.toFixed(3)} * 4.0 * clamped * (1.0 - clamped);
}
` : ''}${withGrid ? `${withGridDetail ? `${isCloud ? 'var<private> cloudDetailWeight: f32 = 1.0;\n' : ''}var<private> localGridDetailPosition: vec3<f32> = vec3<f32>(1e30);
var<private> localGridDetailIndex: i32 = -1;
var<private> localGridDetailValue: f32 = 1.0;

fn localGridDetail(index: i32, position: vec3<f32>) -> f32 {
  let noiseAmount = localUniforms.localVolumeAbsorption[index].w;
  if (noiseAmount <= 0.0) {
    return 1.0;
  }
  if (index == localGridDetailIndex && all(position == localGridDetailPosition)) {
    return localGridDetailValue;
  }
  let point = ${isCloud ? 'position - localUniforms.localVolumeCenters[index].xyz' : 'position'};
  let noise = ${hasNoiseOctaves ? 'localVolumeFractalNoise(point * localUniforms.localVolumeEmission[index].w, 1 + i32(localUniforms.localVolumeAxes[index * 3 + 1].w + 0.5))' : 'localVolumeNoise(point * localUniforms.localVolumeEmission[index].w)'};
  let stretched = clamp((noise - 0.5) * ${GRID_DETAIL_CONTRAST.toFixed(1)} + 0.5, 0.0, 1.0);
  localGridDetailIndex = index;
  localGridDetailPosition = position;
  localGridDetailValue = 1.0 + (2.0 * (stretched * stretched * (3.0 - 2.0 * stretched)) - 1.0) * noiseAmount${isCloud ? ' * cloudDetailWeight' : ''};
  return localGridDetailValue;
}
` : ''}fn localGridTexel(index: i32, position: vec3<f32>) -> vec4<f32> {
  let unit = (position - localUniforms.localVolumeCenters[index].xyz) / (localUniforms.localVolumeExtents[index].xyz * 2.0) + 0.5;
  let paddedSize = vec3<f32>(textureDimensions(localGridTexture, 0));
  let sampleCoord = (unit * (paddedSize - ${2 * GRID_BORDER_VOXELS}.0) + ${GRID_BORDER_VOXELS}.0) / paddedSize;
  return textureSampleLevel(localGridTexture, linearClampSampler, sampleCoord, 0.0);
}

fn localGridSample(index: i32, position: vec3<f32>) -> vec3<f32> {
  let cell = localGridTexel(index, position).rgb;
${withGridDetail ? `  if (cell.x == 0.0 && cell.z == 0.0) {
    return cell;
  }
  var detail = localGridDetail(index, position);
${isCloud ? '  detail *= smoothstep(0.0, 0.6, cell.x + (detail - 1.0) * 0.55);' : ''}
  return vec3<f32>(cell.x * detail, cell.y, cell.z * detail);` : '  return cell;'}
}

fn localGridBlackbody(index: i32, position: vec3<f32>) -> vec3<f32> {
  let kelvin = localGridTexel(index, position).a * localUniforms.localVolumeGrid[index].y;
  if (kelvin <= 0.0) {
    return vec3<f32>(0.0);
  }
  let tableU = (clamp((kelvin - ${BLACKBODY_TABLE_FIRST_KELVIN}.0) / ${BLACKBODY_TABLE_STEP_KELVIN}.0, 0.0, ${BLACKBODY_TABLE_COUNT - 1}.0) + 0.5) / ${BLACKBODY_TABLE_COUNT}.0;
  let kilo = kelvin * 0.001;
  let kilo2 = kilo * kilo;
  let radiance = textureSampleLevel(localGridBlackbodyTable, linearClampSampler, vec2<f32>(tableU, 0.5), 0.0).rgb * (${(BLACKBODY_RADIANCE_SCALE * 1e12).toFixed(8)} * kilo2 * kilo2);
  ${withGridDetail ? 'return radiance * localGridDetail(index, position);' : 'return radiance;'}
}
` : ''}${motionFunction}${STEP_INTEGRAL_WGSL}
fn localVolumeRampLight(index: i32, value: f32) -> vec3<f32> {
  let setup = localUniforms.localVolumeRampSetup[index];
  if (setup.y < 0.5) {
    return vec3<f32>(0.0);
  }
  let position = clamp((value - setup.z) / (setup.w - setup.z), 0.0, 1.0);
  let scaled = position * (setup.y - 1.0);
  let lower = i32(floor(scaled));
  let upper = min(lower + 1, i32(setup.y) - 1);
  return mix(
    localUniforms.localVolumeRamp[index * ${LOCAL_VOLUME_RAMP_STOPS} + lower].rgb,
    localUniforms.localVolumeRamp[index * ${LOCAL_VOLUME_RAMP_STOPS} + upper].rgb,
    scaled - f32(lower),
  ) * position;
}

${withGrid ? `fn localVolumeGridProfile(index: i32, position: vec3<f32>) -> f32 {
  let gridOffset = abs(position - localUniforms.localVolumeCenters[index].xyz);
  let gridHalf = localUniforms.localVolumeExtents[index].xyz;
  if (gridOffset.x > gridHalf.x || gridOffset.y > gridHalf.y || gridOffset.z > gridHalf.z) {
    return 0.0;
  }
  return localGridSample(index, position).x;
}
` : ''}${withShape ? `fn localVolumeShapeProfile(index: i32, position: vec3<f32>, withNoise: bool) -> f32 {
  var offset = position - localUniforms.localVolumeCenters[index].xyz;
  if (localUniforms.localVolumeCenters[index].w < 0.5) {
    offset = localVolumeLocal(index, offset);
  }
  let halfSize = localUniforms.localVolumeExtents[index].xyz;
  let falloff = localUniforms.localVolumeExtents[index].w;
  let noiseAmount = select(0.0, localUniforms.localVolumeAbsorption[index].w, withNoise);
  let noise = select(0.5, ${hasNoiseOctaves ? 'localVolumeFractalNoise(position * localUniforms.localVolumeEmission[index].w, 1 + i32(localUniforms.localVolumeAxes[index * 3 + 1].w + 0.5))' : 'localVolumeNoise(position * localUniforms.localVolumeEmission[index].w)'}, noiseAmount > 0.0);
  var profile = 0.0;
  if (localUniforms.localVolumeCenters[index].w > 0.5) {
    let distanceRatio = length(offset) / halfSize.x;
    let fade = localVolumeWarpedFade((distanceRatio - (1.0 - falloff)) / max(falloff, 1e-6), noiseAmount, noise);
    profile = select(1.0 - step(1.0, distanceRatio), 1.0 - smoothstep(0.0, 1.0, fade), falloff > 0.0);
    if (distanceRatio >= 1.0) {
      profile = 0.0;
    }
  } else {
    let ratios = abs(offset) / halfSize;
    let fadeDistance = length(max(ratios - (1.0 - falloff), vec3<f32>(0.0)));
    let fade = localVolumeWarpedFade(fadeDistance / max(falloff, 1e-6), noiseAmount, noise);
    let peakRatio = max(max(ratios.x, ratios.y), ratios.z);
    profile = select(1.0 - step(1.0, peakRatio), 1.0 - smoothstep(0.0, 1.0, fade), falloff > 0.0);
    if (peakRatio >= 1.0) {
      profile = 0.0;
    }
  }
  if (noiseAmount > 0.0) {
    profile *= mix(1.0, noise * 2.0, noiseAmount);
  }
  return profile;
}
` : ''}fn localVolumeProfile(index: i32, position: vec3<f32>, withNoise: bool) -> f32 {
${profileSelection}
}

${withGrid ? localScatterFunctionsWgsl('Grid', isCloud, withGridDetail) : ''}${withShape ? localScatterFunctionsWgsl('Shape', false, false) : ''}
fn localVolumeSurfaceShadow(position: vec3<f32>, towardSun: vec3<f32>, glFragCoord: vec2<f32>) -> vec3<f32> {
  var depthSum = vec3<f32>(0.0);
  var gridDepth = vec3<f32>(0.0);
  let volumeCount = i32(localUniforms.localMeta.x + 0.5);
  for (var index = 0; index < 8; index += 1) {
    if (index >= volumeCount) {
      break;
    }
    let isGrid = localUniforms.localVolumeGrid[index].x > 0.5;
    let casts = select(localUniforms.localVolumeGrid[index].z > 0.5, localUniforms.localVolumeGrid[index].x > 1.5, isGrid);
    if (!casts || localUniforms.localVolumeCenters[index].w > 1.5) {
      continue;
    }
    let span = localVolumeInterval(index, position, towardSun);
    let entry = max(span.x, 0.0);
    if (span.y <= entry) {
      continue;
    }
    var profileSum = 0.0;
    let taps = select(${LOCAL_VOLUME_SURFACE_SHADOW_TAPS}.0, ${LOCAL_VOLUME_GRID_SHADOW_TAPS}.0, isGrid);
    for (var tap = 0; tap < ${LOCAL_VOLUME_GRID_SHADOW_TAPS}; tap += 1) {
      if (!isGrid && tap >= ${LOCAL_VOLUME_SURFACE_SHADOW_TAPS}) {
        break;
      }
      var tapPosition = position + towardSun * (entry + (span.y - entry) * (f32(tap) + 0.5) / taps);
${hasMotion ? `      if (isGrid) {
        tapPosition = localGridMotionPosition(index, tapPosition, fract(localVolumeJitter(glFragCoord) + f32(tap) * ${GRID_MOTION_TIME_STEP}));
      }` : ''}
      let profile = localVolumeProfile(index, tapPosition, true);
      profileSum += select(min(profile * ${LOCAL_VOLUME_LIGHT_DEPTH_SATURATION.toFixed(3)}, 1.0), profile, isGrid);
    }
    let opticalDepth = localUniforms.localVolumeAbsorption[index].rgb * (profileSum * (span.y - entry) / taps);
    if (isGrid) {
      gridDepth += opticalDepth;
    } else {
      depthSum += opticalDepth;
    }
  }
  return exp(-(depthSum * ${LOCAL_VOLUME_SHADOW_STRENGTH.toFixed(3)} + gridDepth));
}

fn localVolumeBlurred(background: vec3<f32>, opticalDepth: f32, firstEntry: f32, origin: vec3<f32>, direction: vec3<f32>, glUv: vec2<f32>) -> vec3<f32> {
  let resolution = volumeUniforms.resolutionAndFlags.xy;
  let radiusPixels = ${LOCAL_VOLUME_BLUR_PIXELS.toFixed(1)} * (resolution.y / 540.0) * (1.0 - exp(-${LOCAL_VOLUME_BLUR_RATE.toFixed(2)} * opticalDepth));
  if (radiusPixels < 0.05) {
    return background;
  }
  let lod = max(0.0, log2(radiusPixels * 0.5) - 1.0);
  let footprint = exp2(lod) + 1.0;
  var sum = background;
  var weight = 1.0;
  for (var tap = 0; tap < 12; tap += 1) {
    let tapIndex = f32(tap) + 0.5;
    let offsetPixels = vec2<f32>(cos(tapIndex * 2.4), sin(tapIndex * 2.4)) * (radiusPixels * sqrt(tapIndex / 12.0));
    let coordinate = glUv + offsetPixels / resolution;
    var nearestTap = 1e30;
    for (var side = 0; side < 5; side += 1) {
      var shift = vec2<f32>(0.0, -footprint);
      if (side == 0) {
        shift = vec2<f32>(0.0);
      } else if (side == 1) {
        shift = vec2<f32>(footprint, 0.0);
      } else if (side == 2) {
        shift = vec2<f32>(-footprint, 0.0);
      } else if (side == 3) {
        shift = vec2<f32>(0.0, footprint);
      }
      let sideCoordinate = coordinate + shift / resolution;
      let sideDepth = depthAtGlUv(sideCoordinate);
      let sidePoint = volumeUniforms.inverseViewProjection * vec4<f32>(sideCoordinate * 2.0 - 1.0, sideDepth * 2.0 - 1.0, 1.0);
      let sideDistance = select(1e30, dot(sidePoint.xyz - origin * sidePoint.w, direction) / sidePoint.w, sidePoint.w > 0.0);
      nearestTap = min(nearestTap, sideDistance);
    }
    if (nearestTap < firstEntry) {
      continue;
    }
    sum += sampleFrameGl(coordinate, lod);
    weight += 1.0;
  }
  return mix(background, sum / weight, min(radiusPixels, 1.0));
}

${withShape ? `fn localVolumeShapeSteps(index: i32, chordLength: f32) -> i32 {
  var steps = i32(localUniforms.localVolumeSteps[index].x);
${hasNoiseOctaves ? `  let octaves = 1 + i32(localUniforms.localVolumeAxes[index * 3 + 1].w + 0.5);
  if (localUniforms.localVolumeAbsorption[index].w > 0.0 && octaves > 1) {
    return max(steps, min(${LOCAL_VOLUME_MAXIMUM_OCTAVE_STEPS}, i32(ceil(chordLength * localUniforms.localVolumeEmission[index].w * exp2(f32(octaves - 1)) * ${LOCAL_VOLUME_STEPS_PER_NOISE_CELL.toFixed(1)}))));
  }
` : ''}  if (localUniforms.localVolumeAbsorption[index].w > 0.0) {
    steps = min(${LOCAL_VOLUME_MAXIMUM_STEPS}, max(steps, i32(ceil(chordLength * localUniforms.localVolumeEmission[index].w * ${LOCAL_VOLUME_STEPS_PER_NOISE_CELL.toFixed(1)}))));
  }
  return steps;
}
` : ''}
fn applyLocalVolumes(inputBackground: vec3<f32>, bloomLight: vec3<f32>, glUv: vec2<f32>, glFragCoord: vec2<f32>, topDownPixel: vec2<i32>) -> vec3<f32> {
  var background = inputBackground;
  let resolution = volumeUniforms.resolutionAndFlags.xy;
  let clipXY = glUv * 2.0 - 1.0;
  let farPoint = volumeUniforms.inverseViewProjection * vec4<f32>(clipXY, 1.0, 1.0);
  let nearPoint = volumeUniforms.inverseViewProjection * vec4<f32>(clipXY, -1.0, 1.0);
  let origin = select(volumeUniforms.eyeAndTime.xyz, nearPoint.xyz / nearPoint.w, volumeUniforms.resolutionAndFlags.z > 0.5);
  let direction = normalize(farPoint.xyz - origin * farPoint.w);
  let depth = depthAtGlUv(glUv);
  let surfacePoint = volumeUniforms.inverseViewProjection * vec4<f32>(clipXY, depth * 2.0 - 1.0, 1.0);
  var surfaceDistance = 1e30;
  if (surfacePoint.w > 0.0) {
    surfaceDistance = max(0.0, dot(surfacePoint.xyz - origin * surfacePoint.w, direction) / surfacePoint.w);
  }
  let volumeCount = i32(localUniforms.localMeta.x + 0.5);
  let meshNoEntry = localUniforms.localMeta.w;
  var entries: array<f32, 8>;
  var exits: array<f32, 8>;
  for (var index = 0; index < 8; index += 1) {
    entries[index] = 1e30;
    exits[index] = 0.0;
    if (index >= volumeCount) {
      continue;
    }
    if (localUniforms.localVolumeCenters[index].w > 1.5) {
      let meshCoord = topDownPixel + vec2<i32>(0, i32(localUniforms.localVolumeSteps[index].y) * i32(resolution.y));
      let inside = textureLoad(localMeshVolumes, meshCoord, 0).rg;
      let insideLength = select(inside.x, inside.x + surfaceDistance, inside.x < -1e-5 * surfaceDistance);
      if (insideLength > 0.0) {
        entries[index] = select(0.0, inside.y, inside.y < meshNoEntry);
        exits[index] = entries[index] + insideLength;
      }
      continue;
    }
    let span = localVolumeInterval(index, origin, direction);
    let entry = max(span.x, 0.0);
    let exitDistance = min(span.y, surfaceDistance);
    if (exitDistance > entry) {
      entries[index] = entry;
      exits[index] = exitDistance;
    }
  }
  var transmittance = vec3<f32>(1.0);
  var radiance = vec3<f32>(0.0);
  var blurDepth = 0.0;
  var blurEntry = 1e30;
  for (var passIndex = 0; passIndex < 16; passIndex += 1) {
    var nearest = -1;
    var nearestEntry = 1e29;
    for (var index = 0; index < 8; index += 1) {
      if (entries[index] < nearestEntry) {
        nearestEntry = entries[index];
        nearest = index;
      }
    }
    if (nearest < 0) {
      break;
    }
    let entry = entries[nearest];
    let exitDistance = exits[nearest];
    entries[nearest] = 1e30;
    if (localUniforms.localVolumeCenters[nearest].w > 1.5) {
      let insideLength = exitDistance - entry;
      let absorption = localUniforms.localVolumeAbsorption[nearest].rgb;
      let factor = exp(-absorption * insideLength);
      let gain = mix(vec3<f32>(insideLength), (1.0 - factor) / max(absorption, vec3<f32>(1e-6)), step(vec3<f32>(1e-6), absorption));
      radiance += transmittance * localUniforms.localVolumeEmission[nearest].rgb * gain;
      transmittance *= factor;
      blurDepth += localUniforms.localVolumeSteps[nearest].w * dot(absorption, vec3<f32>(0.3333)) * insideLength;
      blurEntry = min(blurEntry, entry);
      continue;
    }
${withGrid ? `    if (localUniforms.localVolumeGrid[nearest].x > 0.5) {
      var gridSteps = i32(localUniforms.localVolumeSteps[nearest].x);
${isCloud ? `      let boxSize = 2.0 * localUniforms.localVolumeExtents[nearest].xyz;
      let shortest = min(boxSize.x, min(boxSize.y, boxSize.z));
      let longest = max(boxSize.x, max(boxSize.y, boxSize.z));
      let span = max(shortest, longest / ${CLOUD_SLICE_RATIO}.0);
      let spacing = min(boxSize, vec3<f32>(span)) / f32(gridSteps);
      let rate = direction / spacing;
      let speed = abs(rate);
      let axis = select(select(1, 0, speed.x >= speed.y), 2, speed.z >= max(speed.x, speed.y));
      let stride = 1.0 / speed[axis];
      let start = origin - localUniforms.localVolumeCenters[nearest].xyz + direction * entry;
      let phase = sign(rate[axis]) * start[axis] / spacing[axis];
      var first = 1.0 - fract(phase);
      if (first == 0.0) {
        first = 1.0;
      }
      let gridSpan = exitDistance - entry;
      gridSteps = ${CLOUD_SLICE_RATIO} * gridSteps + 2;
      var gridCursor = 0.0;` : `      let gridStepSize = (exitDistance - entry) / f32(gridSteps);
      let gridJitter = fract(localVolumeJitter(glFragCoord) + f32(nearest) * 0.618034);`}
      let gridScatter = localUniforms.localVolumeSteps[nearest].z;
      for (var stepIndex = 0; stepIndex < ${isCloud ? CLOUD_SLICE_RATIO * CLOUD_MAXIMUM_STEPS + 2 : LOCAL_VOLUME_GRID_MAXIMUM_STEPS}; stepIndex += 1) {
        if (stepIndex >= gridSteps) {
          break;
        }
${isCloud ? `        if (all(transmittance < vec3<f32>(0.0001))) {
          break;
        }
        let nextDistance = min(gridSpan, (first + f32(stepIndex)) * stride);
        let gridStepSize = nextDistance - gridCursor;
        if (gridStepSize <= 0.0) {
          break;
        }
        let position = origin + direction * (entry + gridCursor + 0.5 * gridStepSize);
        gridCursor = nextDistance;
${withGridDetail ? `        let footprint = stride * localUniforms.localVolumeEmission[nearest].w;
        cloudDetailWeight = inverseSqrt(1.0 + footprint * footprint);` : ''}` : `        let position = origin + direction * (entry + (f32(stepIndex) + gridJitter) * gridStepSize);`}
${hasMotion ? `        let samplePosition = localGridMotionPosition(nearest, position, fract(gridJitter + f32(stepIndex) * ${GRID_MOTION_TIME_STEP}));
        let cell = localGridSample(nearest, samplePosition);` : `        let samplePosition = position;
        let cell = localGridSample(nearest, position);`}
${isCloud ? `        if (cell.x == 0.0 && localUniforms.localVolumeRampSetup[nearest].y < 0.5) {
          continue;
        }` : ''}
        let extinction = localUniforms.localVolumeAbsorption[nearest].rgb * (cell.x * gridStepSize);
        var gridStepLight = (localUniforms.localVolumeEmission[nearest].rgb * cell.z${isCloud ? '' : ' + localGridBlackbody(nearest, samplePosition) * localUniforms.localVolumeGrid[nearest].z'}) * gridStepSize;
        if (localUniforms.localVolumeRampSetup[nearest].y > 0.5) {
          let rampSource = select(select(cell.z, cell.y, localUniforms.localVolumeRampSetup[nearest].x < 2.5), cell.x, localUniforms.localVolumeRampSetup[nearest].x < 1.5);
          gridStepLight += localVolumeRampLight(nearest, rampSource) * gridStepSize;
        }
        radiance += transmittance * gridStepLight * volumeStepIntegral(extinction);
        if (gridScatter > 0.0 && cell.x > 0.0) {
          radiance += transmittance * (gridScatter * (1.0 - exp(-extinction))) * localVolumeInScatterGrid(nearest, position, direction);
        }
        transmittance *= exp(-extinction);
        blurDepth += localUniforms.localVolumeSteps[nearest].w * dot(extinction, vec3<f32>(0.3333));
      }
${isCloud && withGridDetail ? '      cloudDetailWeight = 1.0;\n      localGridDetailIndex = -1;' : ''}
      blurEntry = min(blurEntry, entry);
      continue;
    }
` : ''}${withShape ? `    var partner = -1;
    var segmentEnd = exitDistance;
    for (var other = 0; other < 8; other += 1) {
      if (other >= volumeCount || entries[other] > 1e29 || localUniforms.localVolumeCenters[other].w > 1.5 || localUniforms.localVolumeGrid[other].x > 0.5) {
        continue;
      }
      if (entries[other] <= entry) {
        if (partner < 0) {
          partner = other;
        }
      } else {
        segmentEnd = min(segmentEnd, entries[other]);
      }
    }
    if (partner >= 0) {
      segmentEnd = min(segmentEnd, exits[partner]);
    }
    var steps = localVolumeShapeSteps(nearest, segmentEnd - entry);
    if (partner >= 0) {
      steps = max(steps, localVolumeShapeSteps(partner, segmentEnd - entry));
    }
    let stepSize = (segmentEnd - entry) / f32(steps);
    let jitter = fract(localVolumeJitter(glFragCoord) + f32(nearest) * 0.618034);
    let jitterSecond = fract(localVolumeJitter(glFragCoord) + f32(partner) * 0.618034);
    for (var stepIndex = 0; stepIndex < ${hasNoiseOctaves ? LOCAL_VOLUME_MAXIMUM_OCTAVE_STEPS : 32}; stepIndex += 1) {
      if (stepIndex >= steps) {
        break;
      }
      var stepExtinction = vec3<f32>(0.0);
      var stepLight = vec3<f32>(0.0);
      for (var lane = 0; lane < 2; lane += 1) {
        let member = select(partner, nearest, lane == 0);
        if (member < 0) {
          break;
        }
        let laneJitter = select(jitterSecond, jitter, lane == 0);
        let position = origin + direction * (entry + (f32(stepIndex) + laneJitter) * stepSize);
        let profile = localVolumeProfile(member, position, true);
        stepLight += localUniforms.localVolumeEmission[member].rgb * (profile * stepSize);
        if (localUniforms.localVolumeRampSetup[member].y > 0.5) {
          stepLight += localVolumeRampLight(member, profile) * stepSize;
        }
        let extinction = localUniforms.localVolumeAbsorption[member].rgb * (profile * stepSize);
        if (localUniforms.localVolumeSteps[member].z > 0.0 && profile > 0.0) {
          radiance += transmittance * (localUniforms.localVolumeSteps[member].z * (1.0 - exp(-extinction))) * localVolumeInScatterShape(member, position, direction);
        }
        stepExtinction += extinction;
        blurDepth += localUniforms.localVolumeSteps[member].w * dot(extinction, vec3<f32>(0.3333));
      }
      radiance += transmittance * stepLight * volumeStepIntegral(stepExtinction);
      transmittance *= exp(-stepExtinction);
    }
    blurEntry = min(blurEntry, entry);
    if (segmentEnd < exitDistance) {
      entries[nearest] = segmentEnd;
    }
    if (partner >= 0) {
      entries[partner] = select(1e30, segmentEnd, segmentEnd < exits[partner]);
    }
` : ''}  }
  if (blurDepth > 0.0) {
    background = localVolumeBlurred(background - bloomLight, blurDepth, blurEntry, origin, direction, glUv) + bloomLight;
  }
  let keyColor = volumeUniforms.volumeLightColorAndSteps.rgb;
  if (depth < 1.0 && surfacePoint.w > 0.0 && max(keyColor.r, max(keyColor.g, keyColor.b)) > 0.0) {
    let surfaceWorld = surfacePoint.xyz / surfacePoint.w;
    let shade = mix(vec3<f32>(1.0), localVolumeSurfaceShadow(surfaceWorld, normalize(volumeUniforms.volumeLightDirectionAndDensity.xyz), glFragCoord), keyVisibility(surfaceWorld));
    let maskEmission = select(vec3<f32>(0.0), textureLoad(localEmissionMask, topDownPixel, 0).rgb, localUniforms.localMeta.z > 0.5);
    let glow = ${preBloom ? 'maskEmission' : 'bloomLight + maskEmission'};
    background = glow + max(background - glow, vec3<f32>(0.0)) * shade;
  }
  return background * transmittance + radiance;
}
`;
}

function volumeFogWgsl({ hasField, hasDetail, hasLights, hasSky }) {
  return `fn glslMod(value: f32, period: f32) -> f32 {
  return value - period * floor(value / period);
}

fn fogHash(position: vec3<f32>) -> f32 {
  return fract(sin(dot(position, vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
}

fn cloudNoise(position: vec3<f32>) -> f32 {
  let cell = floor(position);
  var fraction = fract(position);
  fraction = fraction * fraction * (3.0 - 2.0 * fraction);
  let lower = mix(
    mix(fogHash(cell), fogHash(cell + vec3<f32>(1.0, 0.0, 0.0)), fraction.x),
    mix(fogHash(cell + vec3<f32>(0.0, 1.0, 0.0)), fogHash(cell + vec3<f32>(1.0, 1.0, 0.0)), fraction.x),
    fraction.y,
  );
  let upper = mix(
    mix(fogHash(cell + vec3<f32>(0.0, 0.0, 1.0)), fogHash(cell + vec3<f32>(1.0, 0.0, 1.0)), fraction.x),
    mix(fogHash(cell + vec3<f32>(0.0, 1.0, 1.0)), fogHash(cell + vec3<f32>(1.0, 1.0, 1.0)), fraction.x),
    fraction.y,
  );
  return mix(lower, upper, fraction.z);
}

${hasLights ? `fn fogLightRangeCutoff(distanceSquared: f32, range: f32) -> f32 {
  if (range <= 0.0) {
    return 1.0;
  }
  let squaredRatio = distanceSquared / (range * range);
  let fade = max(1.0 - squaredRatio * squaredRatio, 0.0);
  return fade * fade;
}

fn fogRadialIntegralHalf(u: f32, closest: f32, radius: f32) -> f32 {
  let innerReach = sqrt(max(radius * radius - closest * closest, 0.0));
  let reach = max(closest, 1e-3);
  var result = min(u, innerReach) / (radius * radius);
  if (u > innerReach) {
    result += atan((u - innerReach) * reach / (reach * reach + u * innerReach)) / reach;
  }
  return result;
}

fn fogRadialHalfSigned(u: f32, closest: f32, radius: f32) -> f32 {
  return sign(u) * fogRadialIntegralHalf(abs(u), closest, radius);
}

var<private> fogChordStart: array<f32, 8>;
var<private> fogChordEnd: array<f32, 8>;
var<private> fogClosestAlong: array<f32, 8>;
var<private> fogClosest: array<f32, 8>;

fn fogLightChords(origin: vec3<f32>, direction: vec3<f32>, rayStart: f32, rayEnd: f32) {
  let lightCount = i32(volumeUniforms.volumeLightMeta.x + 0.5);
  for (var index = 0; index < 8; index += 1) {
    fogChordStart[index] = rayStart;
    fogChordEnd[index] = rayEnd;
    if (index >= lightCount) {
      break;
    }
    let rayToLight = origin - volumeUniforms.volumeLightPositions[index].xyz;
    fogClosestAlong[index] = -dot(rayToLight, direction);
    fogClosest[index] = sqrt(max(dot(rayToLight, rayToLight) - fogClosestAlong[index] * fogClosestAlong[index], 0.0));
    let cosine = volumeUniforms.volumeLightDirections[index].w;
    if (volumeUniforms.volumeLightCones[index].y < 0.5 || cosine <= 0.001) {
      continue;
    }
    let axis = normalize(volumeUniforms.volumeLightDirections[index].xyz);
    let toOrigin = rayToLight;
    let axisOrigin = dot(toOrigin, axis);
    let axisDirection = dot(direction, axis);
    let squaredCosine = cosine * cosine;
    let quadratic = axisDirection * axisDirection - squaredCosine;
    let crossTerm = axisOrigin * axisDirection - squaredCosine * dot(toOrigin, direction);
    let apexTerm = axisOrigin * axisOrigin - squaredCosine * dot(toOrigin, toOrigin);
    var points: array<f32, 4>;
    var count = 0;
    points[count] = rayStart;
    count += 1;
    var roots: array<f32, 2>;
    var rootCount = 0;
    if (abs(quadratic) < 1e-7) {
      if (abs(crossTerm) > 1e-9) {
        roots[rootCount] = -apexTerm / (2.0 * crossTerm);
        rootCount += 1;
      }
    } else {
      let discriminant = crossTerm * crossTerm - quadratic * apexTerm;
      if (discriminant >= 0.0) {
        let root = sqrt(discriminant);
        let first = (-crossTerm - root) / quadratic;
        let second = (-crossTerm + root) / quadratic;
        roots[rootCount] = min(first, second);
        rootCount += 1;
        roots[rootCount] = max(first, second);
        rootCount += 1;
      }
    }
    for (var rootIndex = 0; rootIndex < 2; rootIndex += 1) {
      if (rootIndex >= rootCount) {
        break;
      }
      let root = roots[rootIndex];
      if (root > rayStart && root < rayEnd) {
        points[count] = root;
        count += 1;
      }
    }
    points[count] = rayEnd;
    count += 1;
    var chordStart = 1e30;
    var chordEnd = -1e30;
    for (var piece = 0; piece < 3; piece += 1) {
      if (piece + 1 >= count) {
        break;
      }
      let middle = 0.5 * (points[piece] + points[piece + 1]);
      let axisDepth = axisOrigin + middle * axisDirection;
      let inside = axisDepth >= 0.0 && quadratic * middle * middle + 2.0 * crossTerm * middle + apexTerm >= 0.0;
      if (!inside) {
        continue;
      }
      chordStart = min(chordStart, points[piece]);
      chordEnd = max(chordEnd, points[piece + 1]);
    }
    fogChordStart[index] = chordStart;
    fogChordEnd[index] = chordEnd;
  }
}

fn fogLightScattering(origin: vec3<f32>, direction: vec3<f32>, segmentStart: f32, segmentEnd: f32) -> vec3<f32> {
  let lightCount = i32(volumeUniforms.volumeLightMeta.x + 0.5);
  let volumeAnisotropy = volumeUniforms.volumeMinimumAndAnisotropy.w;
  var total = vec3<f32>(0.0);
  for (var index = 0; index < 8; index += 1) {
    if (index >= lightCount) {
      break;
    }
    let start = max(segmentStart, fogChordStart[index]);
    let end = min(segmentEnd, fogChordEnd[index]);
    if (end <= start) {
      continue;
    }
    let lightPosition = volumeUniforms.volumeLightPositions[index].xyz;
    let closestAlong = fogClosestAlong[index];
    let closest = fogClosest[index];
    let radius = volumeUniforms.volumeLightColors[index].w;
    let width = (end - start) / f32(${FOG_LIGHT_SUBSEGMENTS});
    var weighted = 0.0;
    var previousIntegral = fogRadialHalfSigned(start - closestAlong, closest, radius);
    for (var piece = 0; piece < ${FOG_LIGHT_SUBSEGMENTS}; piece += 1) {
      let pieceStart = start + width * f32(piece);
      let middle = pieceStart + 0.5 * width;
      let nextIntegral = fogRadialHalfSigned(pieceStart + width - closestAlong, closest, radius);
      let radial = nextIntegral - previousIntegral;
      previousIntegral = nextIntegral;
      let offset = lightPosition - (origin + direction * middle);
      let distanceSquared = dot(offset, offset);
      if (distanceSquared < 1e-12) {
        continue;
      }
      let toLight = offset * inverseSqrt(distanceSquared);
      var weight = fogLightRangeCutoff(distanceSquared, volumeUniforms.volumeLightPositions[index].w);
      if (volumeUniforms.volumeLightCones[index].y > 0.5) {
        weight *= smoothstep(volumeUniforms.volumeLightDirections[index].w, volumeUniforms.volumeLightCones[index].x, dot(-toLight, volumeUniforms.volumeLightDirections[index].xyz));
      }
      if (weight <= 0.0) {
        continue;
      }
      let denominator = 1.0 + volumeAnisotropy * volumeAnisotropy - 2.0 * volumeAnisotropy * dot(direction, toLight);
      let phase = (1.0 - volumeAnisotropy * volumeAnisotropy) / (12.5663706 * denominator * sqrt(denominator));
      weighted += weight * phase * radial;
    }
    total += volumeUniforms.volumeLightColors[index].rgb * weighted;
  }
  return total / max(segmentEnd - segmentStart, 1e-6);
}
` : ''}
${hasField ? `fn flowedNoise(samplePosition: vec3<f32>, velocity: vec2<f32>, noiseScale: f32) -> f32 {
  let flowTime = volumeUniforms.eyeAndTime.w;
  let flowPeriod = volumeUniforms.volumeFlowParams.y;
  let firstPhase = fract(flowTime / flowPeriod);
  let secondPhase = fract(flowTime / flowPeriod + 0.5);
  let travel = vec3<f32>(velocity.x, 0.0, velocity.y) * volumeUniforms.volumeFlowParams.x * flowPeriod;
  let first = cloudNoise((samplePosition - travel * firstPhase) * noiseScale);
  let second = cloudNoise((samplePosition - travel * secondPhase) * noiseScale);
  return mix(first, second, abs(2.0 * firstPhase - 1.0));
}

fn fogNoiseAt(samplePosition: vec3<f32>, velocity: vec2<f32>, noiseScale: f32) -> f32 {
  return flowedNoise(samplePosition, velocity, noiseScale);
}
` : `fn fogNoiseAt(samplePosition: vec3<f32>, velocity: vec2<f32>, noiseScale: f32) -> f32 {
  return cloudNoise(samplePosition * noiseScale);
}
`}
fn fogDensityNoise(samplePosition: vec3<f32>, velocity: vec2<f32>) -> f32 {
  let volumeNoiseScale = volumeUniforms.volumeDriftAndNoiseScale.w;
  var warped = samplePosition;
${hasDetail ? `  let volumeWarp = volumeUniforms.volumeDetailParams.z;
  if (volumeWarp > 0.0) {
    let seed = samplePosition * volumeNoiseScale * 0.5;
    let offset = vec3<f32>(cloudNoise(seed + 17.0), cloudNoise(seed + 43.0), cloudNoise(seed + 71.0)) - 0.5;
    warped += offset * (2.0 * volumeWarp / volumeNoiseScale);
  }` : ''}
  var lookup = fogNoiseAt(warped, velocity, volumeNoiseScale);
${hasDetail ? `  var total = 1.0;
  var sum = lookup;
  let detailOctaves = i32(volumeUniforms.volumeDetailParams.x + 0.5);
  let detailAmount = volumeUniforms.volumeDetailParams.y;
  if (detailOctaves > 1) {
    let weight = 0.5 * detailAmount;
    sum += weight * fogNoiseAt(warped, velocity, volumeNoiseScale * 2.0);
    total += weight;
  }
  if (detailOctaves > 2) {
    let weight = 0.25 * detailAmount;
    sum += weight * fogNoiseAt(warped, velocity, volumeNoiseScale * 4.0);
    total += weight;
  }
  lookup = clamp(0.5 + (sum / total - 0.5) * volumeUniforms.volumeDetailParams.w, 0.0, 1.0);` : ''}
  return lookup;
}

${hasField ? `fn fogLayerProfile(relativeHeight: f32) -> f32 {
  return select(exp(-relativeHeight), 1.0 - smoothstep(volumeUniforms.volumeFlowParams.z, 1.0, relativeHeight), volumeUniforms.volumeRangeParams.w > 0.5);
}
` : ''}
fn fogDensityFactor(position: vec3<f32>) -> f32 {
  var noise = 1.0;
  let volumeMinimum = volumeUniforms.volumeMinimumAndAnisotropy.xyz;
  let volumeMaximum = volumeUniforms.volumeMaximumAndShadowAmbient.xyz;
  let field = ${hasField ? 'textureSampleLevel(volumeField, linearClampSampler, (position.xz - volumeMinimum.xz) / (volumeMaximum.xz - volumeMinimum.xz), 0.0)' : 'vec4<f32>(1.0)'};
  let volumeNoiseAmount = volumeUniforms.volumeAmbientAndNoiseAmount.w;
  if (volumeNoiseAmount > 0.0) {
    let volumeDrift = volumeUniforms.volumeDriftAndNoiseScale.xyz;
    let frameTime = volumeUniforms.eyeAndTime.w;
    let volumeLoopSeconds = volumeUniforms.volumeRangeParams.z;
    var lookup = 0.0;
    if (volumeLoopSeconds > 0.0) {
      let folded = glslMod(frameTime, volumeLoopSeconds);
      let share = folded / volumeLoopSeconds;
      let weight = share * share * (3.0 - 2.0 * share);
      let later = fogDensityNoise(position - volumeDrift * (folded + volumeLoopSeconds), field.zw);
      let blended = mix(later, fogDensityNoise(position - volumeDrift * folded, field.zw), weight);
      lookup = clamp(0.5 + (blended - 0.5) / sqrt(weight * weight + (1.0 - weight) * (1.0 - weight)), 0.0, 1.0);
    } else {
      lookup = fogDensityNoise(position - volumeDrift * frameTime, field.zw);
    }
    noise = mix(1.0, lookup * 2.0, volumeNoiseAmount);
  }
${hasField
  ? '  noise *= field.r * fogLayerProfile((position.y - volumeMinimum.y) / max(field.g, 0.0001));'
  : `  let heightFalloff = volumeUniforms.volumeRangeParams.y;
  if (heightFalloff > 0.0) {
    noise *= exp((volumeMinimum.y - position.y) / heightFalloff);
  }`}
  return noise;
}

fn fogSunOpticalDepth(position: vec3<f32>, towardSun: vec3<f32>) -> f32 {
  let volumeMinimum = volumeUniforms.volumeMinimumAndAnisotropy.xyz;
  let volumeMaximum = volumeUniforms.volumeMaximumAndShadowAmbient.xyz;
  var exitDistance = volumeUniforms.volumeRangeParams.x;
  for (var axis = 0; axis < 3; axis += 1) {
    if (towardSun[axis] == 0.0) {
      continue;
    }
    let first = (volumeMinimum[axis] - position[axis]) / towardSun[axis];
    let second = (volumeMaximum[axis] - position[axis]) / towardSun[axis];
    exitDistance = min(exitDistance, max(first, second));
  }
  exitDistance = max(exitDistance, 0.0);
  var sum = 0.0;
  for (var tap = 0; tap < 3; tap += 1) {
    sum += fogDensityFactor(position + towardSun * (exitDistance * (f32(tap) + 0.5) / 3.0));
  }
  return volumeUniforms.volumeLightDirectionAndDensity.w * sum * exitDistance / 3.0;
}

fn fogBeamShare(position: vec3<f32>, towardSun: vec3<f32>) -> f32 {
  let referenceAxis = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(towardSun.y) < 0.9);
  let across = normalize(cross(towardSun, referenceAxis));
  let upward = cross(towardSun, across);
  let radius = volumeUniforms.volumeBeamParams.w;
  return 0.25 * (
    keyVisibility(position + across * radius) +
    keyVisibility(position - across * radius) +
    keyVisibility(position + upward * radius) +
    keyVisibility(position - upward * radius)
  );
}

fn fogKeyInScatter(cosine: f32, opticalDepth: f32, octaveShare: f32) -> f32 {
  var total = 0.0;
  var weight = 1.0;
  var extinction = 1.0;
  var anisotropy = volumeUniforms.volumeMinimumAndAnisotropy.w;
  let scatterOctaves = i32(volumeUniforms.volumeMultiParams.y + 0.5);
  let keyTransmittance = volumeUniforms.volumeBeamParams.y;
  for (var octave = 0; octave < 4; octave += 1) {
    if (octave >= scatterOctaves) {
      break;
    }
    total += weight * henyeyGreenstein(cosine, anisotropy) * exp(-opticalDepth * keyTransmittance * extinction);
    weight *= volumeUniforms.volumeMultiParams.z * octaveShare;
    extinction *= volumeUniforms.volumeMultiParams.w;
    anisotropy *= volumeUniforms.volumeBeamParams.x;
  }
  return total;
}

fn applyVolumeFog(background: vec3<f32>, glUv: vec2<f32>, glFragCoord: vec2<f32>) -> vec3<f32> {
  let resolution = volumeUniforms.resolutionAndFlags.xy;
  let clipXY = glUv * 2.0 - 1.0;
  let farPoint = volumeUniforms.inverseViewProjection * vec4<f32>(clipXY, 1.0, 1.0);
  let nearPoint = volumeUniforms.inverseViewProjection * vec4<f32>(clipXY, -1.0, 1.0);
  let origin = select(volumeUniforms.eyeAndTime.xyz, nearPoint.xyz / nearPoint.w, volumeUniforms.resolutionAndFlags.z > 0.5);
  let direction = normalize(farPoint.xyz - origin * farPoint.w);
  let depth = depthAtGlUv(glUv);
  let surfacePoint = volumeUniforms.inverseViewProjection * vec4<f32>(clipXY, depth * 2.0 - 1.0, 1.0);
  let volumeMaxDistance = volumeUniforms.volumeRangeParams.x;
  var surfaceDistance = volumeMaxDistance;
  if (surfacePoint.w > 0.0) {
    surfaceDistance = max(0.0, dot(surfacePoint.xyz - origin * surfacePoint.w, direction) / surfacePoint.w);
  }
  let volumeMinimum = volumeUniforms.volumeMinimumAndAnisotropy.xyz;
  let volumeMaximum = volumeUniforms.volumeMaximumAndShadowAmbient.xyz;
  var exitDistance = min(volumeMaxDistance, surfaceDistance);
  var boxExit = volumeMaxDistance;
  var entry = 0.0;
  for (var axis = 0; axis < 3; axis += 1) {
    if (direction[axis] == 0.0) {
      if (origin[axis] < volumeMinimum[axis] || origin[axis] > volumeMaximum[axis]) {
        return background;
      }
    } else {
      let first = (volumeMinimum[axis] - origin[axis]) / direction[axis];
      let second = (volumeMaximum[axis] - origin[axis]) / direction[axis];
      entry = max(entry, min(first, second));
      exitDistance = min(exitDistance, max(first, second));
      boxExit = min(boxExit, max(first, second));
    }
  }
  if (entry >= exitDistance) {
    return background;
  }
  let volumeSteps = i32(volumeUniforms.volumeLightColorAndSteps.w + 0.5);
  let stepSize = (exitDistance - entry) / f32(volumeSteps);
  let towardSun = normalize(volumeUniforms.volumeLightDirectionAndDensity.xyz);
  let cosine = dot(direction, towardSun);
  let volumeDensity = volumeUniforms.volumeLightDirectionAndDensity.w;
  let volumeColor = volumeUniforms.volumeColorAndGridFog.rgb;
  let volumeGridFog = volumeUniforms.volumeColorAndGridFog.w;
  let volumeAmbient = volumeUniforms.volumeAmbientAndNoiseAmount.rgb;
  let volumeShadowAmbient = volumeUniforms.volumeMaximumAndShadowAmbient.w;
  let volumeLightColor = volumeUniforms.volumeLightColorAndSteps.rgb;
  let volumeKeyScattering = volumeUniforms.volumeFlowParams.w;
  let volumeGlow = volumeUniforms.volumeMultiParams.x;
  let scatterOctaves = i32(volumeUniforms.volumeMultiParams.y + 0.5);
  let keyTransmittance = volumeUniforms.volumeBeamParams.y;
  let surfaceTransmittance = volumeUniforms.volumeBeamParams.z;
  let beamRadius = volumeUniforms.volumeBeamParams.w;
  let sunTransmittance = keyTransmittance > 0.0 || scatterOctaves > 1;
  let jitter = fogHash(vec3<f32>(glFragCoord, 0.0));
${hasLights ? '  fogLightChords(origin, direction, entry, exitDistance);' : ''}
  var transmittance = 1.0;
  var accumulated = vec3<f32>(0.0);
  for (var index = 0; index < 48; index += 1) {
    if (index >= volumeSteps) {
      break;
    }
    let position = origin + direction * (entry + (f32(index) + jitter) * stepSize);
    let noise = fogDensityFactor(position);
    let opacity = 1.0 - exp(-volumeDensity * noise * stepSize);
    let visibility = keyVisibility(position);
    let skyCell = ${hasSky ? 'textureSampleLevel(fogSkyVisibility, linearClampSampler, (position - volumeMinimum) / (volumeMaximum - volumeMinimum), 0.0)' : 'vec4<f32>(0.0)'};
    let shadowShare = ${hasSky ? '0.1 + 0.9 * min(1.0, 30.0 * skyCell.r)' : 'volumeShadowAmbient'};
    var ambientShare = mix(shadowShare, 1.0, visibility);
    if (volumeGridFog > 0.5) {
      ambientShare = min(1.0, 30.0 * skyCell.r);
    }
    var opticalDepth = 0.0;
    if (sunTransmittance && visibility > 0.001) {
      opticalDepth = fogSunOpticalDepth(position, towardSun);
    }
    var octaveShare = 1.0;
    if (beamRadius > 0.0 && scatterOctaves > 1 && visibility > 0.001) {
      octaveShare = fogBeamShare(position, towardSun);
    }
    let phase = fogKeyInScatter(cosine, opticalDepth, octaveShare);
    var scattering = volumeColor * (volumeAmbient * ambientShare + 0.6 * skyCell.gba + volumeLightColor * (phase * visibility * volumeKeyScattering));
${hasLights ? '    scattering += volumeColor * fogLightScattering(origin, direction, entry + f32(index) * stepSize, entry + f32(index + 1) * stepSize);' : ''}
    accumulated += transmittance * opacity * scattering;
    transmittance *= 1.0 - opacity;
    if (transmittance < 0.001) {
      break;
    }
  }
  if (volumeGlow > 0.0) {
    for (var tap = 0; tap < 24; tap += 1) {
      let tapIndex = f32(tap) + 0.5;
      let radius = 0.03 + 0.0002 * tapIndex * tapIndex;
      let offset = vec2<f32>(cos(tapIndex * 2.4) * resolution.y / resolution.x, sin(tapIndex * 2.4)) * radius;
      let glowLod = log2(0.7 * radius * resolution.y);
      accumulated += sampleFrameGl(glUv + offset, glowLod) * volumeColor * (0.009 * volumeGlow * (1.0 - transmittance) / (1.0 + 0.04 * tapIndex));
    }
  }
  var surfaceSun = 1.0;
  if (surfaceTransmittance > 0.0 && surfacePoint.w > 0.0 && surfaceDistance <= boxExit) {
    let surfacePosition = origin + direction * surfaceDistance + towardSun * 0.05;
    let surfaceVisibility = keyVisibility(surfacePosition);
    if (surfaceVisibility > 0.001) {
      surfaceSun = mix(1.0, exp(-fogSunOpticalDepth(surfacePosition, towardSun) * surfaceTransmittance), surfaceVisibility);
    }
  }
  return accumulated + background * transmittance * surfaceSun;
}
`;
}

export function createWebGpuVolumeShader({
  multisampled = true,
  reversedDepth = false,
  hasVolumeFog = false,
  hasField = false,
  hasDetail = false,
  hasLights = false,
  hasSky = false,
  hasLocal = false,
  localKind = 'both',
  hasMotion = false,
  hasNoiseOctaves = false,
  hasGridDetail = false,
  isCloud = false,
  preBloom = false,
} = {}) {
  const localBlock = hasLocal
    ? localVolumesWgsl({ localKind, hasMotion, hasNoiseOctaves, hasGridDetail, isCloud, preBloom })
    : '';
  const fogBlock = hasVolumeFog && !preBloom
    ? volumeFogWgsl({ hasField, hasDetail, hasLights, hasSky })
    : '';
  const mainBody = preBloom
    ? `  let source = textureSampleLevel(frameTexture, linearMipSampler, uv, 0.0);
  let outputRgb = applyLocalVolumes(source.rgb, vec3<f32>(0.0), glUv, glFragCoord, topDownPixel);
  return vec4<f32>(outputRgb, source.a);`
    : `  let texel = vec2<f32>(1.0) / resolution;
  let center = sampleFrameTopDown(uv);
  let northwest = sampleFrameTopDown(uv + vec2<f32>(-1.0, -1.0) * texel);
  let northeast = sampleFrameTopDown(uv + vec2<f32>(1.0, -1.0) * texel);
  let southwest = sampleFrameTopDown(uv + vec2<f32>(-1.0, 1.0) * texel);
  let southeast = sampleFrameTopDown(uv + vec2<f32>(1.0, 1.0) * texel);
  let centerLuma = volumeLuminance(center);
  let northwestLuma = volumeLuminance(northwest);
  let northeastLuma = volumeLuminance(northeast);
  let southwestLuma = volumeLuminance(southwest);
  let southeastLuma = volumeLuminance(southeast);
  let minimumLuma = min(centerLuma, min(min(northwestLuma, northeastLuma), min(southwestLuma, southeastLuma)));
  let maximumLuma = max(centerLuma, max(max(northwestLuma, northeastLuma), max(southwestLuma, southeastLuma)));
  var direction = vec2<f32>(
    -((northwestLuma + northeastLuma) - (southwestLuma + southeastLuma)),
    (northwestLuma + southwestLuma) - (northeastLuma + southeastLuma),
  );
  let reduction = max((northwestLuma + northeastLuma + southwestLuma + southeastLuma) * 0.03125, 0.0078125);
  direction = clamp(direction / (min(abs(direction.x), abs(direction.y)) + reduction), vec2<f32>(-6.0), vec2<f32>(6.0)) * texel;
  let first = 0.5 * (sampleFrameTopDown(uv + direction * (-1.0 / 6.0)) + sampleFrameTopDown(uv + direction * (1.0 / 6.0)));
  let second = first * 0.5 + 0.25 * (sampleFrameTopDown(uv - direction * 0.5) + sampleFrameTopDown(uv + direction * 0.5));
  let secondLuma = volumeLuminance(second);
  var color = select(second, first, secondLuma < minimumLuma || secondLuma > maximumLuma);
  if (maximumLuma - minimumLuma < max(0.03, maximumLuma * 0.125)) {
    color = center;
  }
  if (volumeUniforms.postParams.x > 0.0) {
    var visibility = 0.0;
    let occlusionTexel = volumeUniforms.postParams.yz;
    for (var row = -1; row <= 1; row += 1) {
      for (var column = -1; column <= 1; column += 1) {
        visibility += textureSampleLevel(occlusionTexture, linearMipSampler, uv + vec2<f32>(f32(column), f32(row)) * occlusionTexel, 0.0).r;
      }
    }
    let directShare = 1.0 / (1.0 + 0.4 * volumeLuminance(color));
    color = color * mix(1.0, visibility / 9.0, volumeUniforms.postParams.x * directShare);
  }
  var bloomLight = vec3<f32>(0.0);
  if (volumeUniforms.postParams.w > 0.0) {
    bloomLight = textureSampleLevel(bloomTexture, linearMipSampler, uv, 0.0).rgb * volumeUniforms.postParams.w;
    color += bloomLight;
  }
${hasLocal ? '  color = applyLocalVolumes(color, bloomLight, glUv, glFragCoord, topDownPixel);\n' : ''}${hasVolumeFog ? '  color = applyVolumeFog(color, glUv, glFragCoord);\n' : ''}  return vec4<f32>(color, 1.0);`;

  return `${VOLUME_STRUCTS_WGSL}
@group(0) @binding(0) var frameTexture: texture_2d<f32>;
@group(0) @binding(1) var linearMipSampler: sampler;
@group(0) @binding(2) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(0) @binding(3) var bloomTexture: texture_2d<f32>;
@group(0) @binding(4) var occlusionTexture: texture_2d<f32>;
@group(0) @binding(5) var volumeShadowMap: texture_depth_2d;
@group(0) @binding(6) var shadowSampler: sampler_comparison;
@group(0) @binding(7) var volumeField: texture_2d<f32>;
@group(0) @binding(8) var fogSkyVisibility: texture_3d<f32>;
@group(0) @binding(9) var<uniform> volumeUniforms: VolumeUniforms;

@group(1) @binding(0) var<uniform> localUniforms: LocalVolumeUniforms;
@group(1) @binding(1) var localMeshVolumes: texture_2d<f32>;
@group(1) @binding(2) var localGridTexture: texture_3d<f32>;
@group(1) @binding(3) var localGridBlackbodyTable: texture_2d<f32>;
@group(1) @binding(4) var localGridVelocityTexture: texture_3d<f32>;
@group(1) @binding(5) var localEmissionMask: texture_2d<f32>;
@group(1) @binding(6) var linearClampSampler: sampler;
${FULLSCREEN_TRIANGLE_WGSL}
fn volumeLuminance(color: vec3<f32>) -> f32 {
  return dot(color, vec3<f32>(0.299, 0.587, 0.114));
}

fn sampleFrameTopDown(uv: vec2<f32>) -> vec3<f32> {
  return textureSampleLevel(frameTexture, linearMipSampler, uv, 0.0).rgb;
}

fn sampleFrameGl(glCoordinate: vec2<f32>, lod: f32) -> vec3<f32> {
  return textureSampleLevel(frameTexture, linearMipSampler, vec2<f32>(glCoordinate.x, 1.0 - glCoordinate.y), lod).rgb;
}

fn depthAtGlUv(glCoordinate: vec2<f32>) -> f32 {
  let size = vec2<i32>(volumeUniforms.resolutionAndFlags.xy);
  let texel = clamp(vec2<i32>(floor(glCoordinate * volumeUniforms.resolutionAndFlags.xy)), vec2<i32>(0), size - vec2<i32>(1));
  let pixel = vec2<i32>(texel.x, size.y - 1 - texel.y);
${depthSampleWgsl(multisampled, reversedDepth)}
}

fn henyeyGreenstein(cosine: f32, anisotropy: f32) -> f32 {
  return (1.0 - anisotropy * anisotropy) / (12.5663706 * pow(1.0 + anisotropy * anisotropy - 2.0 * anisotropy * cosine, 1.5));
}

fn keyVisibility(position: vec3<f32>) -> f32 {
  let lightPosition = volumeUniforms.volumeLightProjection * vec4<f32>(position, 1.0);
  let ndc = lightPosition.xyz / lightPosition.w;
  let projectedUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let projectedZ = ndc.z * 0.5 + 0.5;
  if (projectedZ >= 0.0 && projectedZ <= 1.0 && all(projectedUv >= vec2<f32>(0.0)) && all(projectedUv <= vec2<f32>(1.0))) {
    return textureSampleCompareLevel(volumeShadowMap, shadowSampler, projectedUv, projectedZ - 0.0008);
  }
  return 1.0;
}

${localBlock}
${fogBlock}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let resolution = volumeUniforms.resolutionAndFlags.xy;
  let uv = input.textureCoordinate;
  let glUv = vec2<f32>(uv.x, 1.0 - uv.y);
  let glFragCoord = vec2<f32>(input.clipPosition.x, resolution.y - input.clipPosition.y);
  let topDownPixel = clamp(vec2<i32>(floor(input.clipPosition.xy)), vec2<i32>(0), vec2<i32>(resolution) - vec2<i32>(1));
${mainBody}
}
`;
}
