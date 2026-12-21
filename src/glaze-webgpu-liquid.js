// Full glass, liquid and foam shading, back-face exit pass, depth march and scene copy helpers for WebGPU (#4363).
// Loaded only through src/glaze-webgpu-glass-pass.js so scenes without glass, liquid or foam never download it.

import { mat4 } from 'gl-matrix';
import {
  BACK_IDENTIFIER_COUNT,
  BACK_REACH_PER_THICKNESS,
  drawsBackFaces,
  glassShellsNested,
  planGlassRefractionLayers,
} from './glass-back-face.js';
import {
  BEVEL_RADIUS_SHARE_HIGH,
  BEVEL_RADIUS_SHARE_LOW,
  BODY_REACH_PER_THICKNESS,
  MAXIMUM_RADIUS_PER_THICKNESS,
  MINIMUM_RADIUS_PER_THICKNESS,
  SCENE_REACH_PER_THICKNESS,
  SPHERE_SLAB_BLEND_BAND,
} from './glass-ball-lens.js';
import { MARCH_REACH_PER_THICKNESS, MARCH_STEPS, REFINE_STEPS } from './glass-depth-march.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { createWebGpuOpaqueShader, FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { COLOR_VERTEX_LAYOUT } from './glaze-webgpu-vertex-colors.js';
import { LIGHT_UV_VERTEX_LAYOUT } from './glaze-webgpu-light-map.js';
import { geometryBoundingSphere } from './render-culling.js';
import { BLUR_IOR_FULL, BLUR_IOR_START } from './transmission-blur.js';

export { glassShellsNested, planGlassRefractionLayers };

const LARGEST_ATTENUATION_DISTANCE = 1e6;

export const LIQUID_UNIFORM_FLOATS = 20;
export const LIQUID_UNIFORM_BYTES = LIQUID_UNIFORM_FLOATS * 4;
export const DYNAMIC_UNIFORM_STRIDE = 256;
export const DYNAMIC_UNIFORM_FLOATS = DYNAMIC_UNIFORM_STRIDE / 4;

const POSITION_LAYOUT = { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] };
const NORMAL_LAYOUT = { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] };
const UV_LAYOUT = { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] };

export const LIQUID_PREMULTIPLIED_BLEND = Object.freeze({
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
});

export const FOAM_ALPHA_BLEND = Object.freeze({
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
});

/** Mean axis scale of a 4x4 column-major transform, matching partScale in src/liquid-renderer.js. */
export function partScale(matrix) {
  if (!matrix) return 1;
  const columnLength = column => Math.hypot(matrix[column * 4], matrix[column * 4 + 1], matrix[column * 4 + 2]);
  return (columnLength(0) + columnLength(1) + columnLength(2)) / 3;
}

import { glassBatchOpacity } from './glaze-webgpu-glass.js';
export { glassBatchOpacity };

/** Packs one draw's LiquidUniforms block into `target` at float offset `offset`. */
export function packLiquidUniforms(target, offset, {
  material,
  partMatrix = null,
  coverage = 1,
  backEnabled = false,
  backFarEnabled = false,
  backFirst = 0,
  optics,
  hasMetallicRoughnessMap = 0,
}) {
  const attenuationColor = material?.attenuationColor ?? [1, 1, 1];
  const scale = partScale(partMatrix);
  target[offset] = material?.transmission ?? 0;
  target[offset + 1] = material?.ior ?? 1.5;
  target[offset + 2] = (material?.thickness ?? 0) * scale;
  target[offset + 3] = Math.min(material?.attenuationDistance ?? Infinity, LARGEST_ATTENUATION_DISTANCE);
  target[offset + 4] = attenuationColor[0];
  target[offset + 5] = attenuationColor[1];
  target[offset + 6] = attenuationColor[2];
  target[offset + 7] = coverage;
  target[offset + 8] = backEnabled ? 1 : 0;
  target[offset + 9] = backFarEnabled ? 1 : 0;
  target[offset + 10] = backFirst;
  target[offset + 11] = material?.mediumContinues === true ? 1 : 0;
  target[offset + 12] = optics.thickness;
  target[offset + 13] = optics.ior;
  target[offset + 14] = optics.refraction;
  target[offset + 15] = optics.scattering;
  target[offset + 16] = optics.foamOpacity;
  target[offset + 17] = optics.foamSoftness;
  target[offset + 18] = hasMetallicRoughnessMap;
  target[offset + 19] = 0;
  return target;
}

/** Vertex buffer layouts for a liquid/glass/foam pipeline matching its enabled streams. */
export function liquidVertexLayouts({ hasBaseMap = false, lightMap = false, vertexColors = false } = {}) {
  const layouts = [POSITION_LAYOUT, NORMAL_LAYOUT];
  if (hasBaseMap) {
    layouts.push(UV_LAYOUT);
    if (lightMap) layouts.push(LIGHT_UV_VERTEX_LAYOUT);
  }
  if (vertexColors) layouts.push(COLOR_VERTEX_LAYOUT);
  return layouts;
}

/** Stream flags for drawIndexedGeometry matching `liquidVertexLayouts`. */
export function liquidVertexStreams(batch) {
  return {
    withNormal: true,
    withUv: Boolean(batch.hasBaseMap),
    withLightMap: Boolean(batch.hasBaseMap && batch.hasLightMap),
    withColor: Boolean(batch.hasVertexColors),
  };
}

function batchDrawsBackFaces(batch) {
  if (!batch.glass) return false;
  const part = batch.parts[0];
  const material = part.material;
  return drawsBackFaces({
    transmission: material.transmission ?? 0,
    thickness: (material.thickness ?? 0) * partScale(part.matrix),
    mediumContinues: material.mediumContinues,
  });
}

function firstInstanceOfEachBatch(closedBatches) {
  const firstInstances = new Map();
  let next = 0;
  for (const batch of closedBatches) {
    firstInstances.set(batch, next);
    next += batch.instanceCount;
  }
  return firstInstances;
}

/** World and oriented bounds for every closed glass instance, matching closedGlassShells in src/liquid-renderer.js. */
export function closedGlassShells(closedBatches) {
  const shells = [];
  for (const batch of closedBatches) {
    batch.parts.forEach((part, instanceIndex) => {
      const { minimum, maximum } = geometryBoundingSphere(part.geometry);
      const matrix = part.matrix;
      const low = [Infinity, Infinity, Infinity];
      const high = [-Infinity, -Infinity, -Infinity];
      for (let corner = 0; corner < 8; corner++) {
        const local = [
          corner & 1 ? maximum[0] : minimum[0],
          corner & 2 ? maximum[1] : minimum[1],
          corner & 4 ? maximum[2] : minimum[2],
        ];
        for (let axis = 0; axis < 3; axis++) {
          const world = matrix[axis] * local[0] + matrix[4 + axis] * local[1] + matrix[8 + axis] * local[2] + matrix[12 + axis];
          low[axis] = Math.min(low[axis], world);
          high[axis] = Math.max(high[axis], world);
        }
      }
      const inverseMatrix = mat4.invert(new Float32Array(16), matrix);
      shells.push({
        minimum: low,
        maximum: high,
        localMinimum: minimum,
        localMaximum: maximum,
        matrix,
        inverseMatrix,
        batch,
        instanceIndex,
      });
    });
  }
  return shells;
}

/** Resolves closed glass batches, back-face identifiers, shell bounds and nesting flag. */
export function resolveClosedGlassMetadata(liquids) {
  const closedBatches = liquids.filter(batchDrawsBackFaces);
  const firstInstances = closedBatches.length > 0 ? firstInstanceOfEachBatch(closedBatches) : null;
  const shells = closedBatches.length > 0 ? closedGlassShells(closedBatches) : [];
  const farLayer = shells.length > 0 ? glassShellsNested(shells) : false;
  return { closedBatches, firstInstances, shells, farLayer };
}

/** Additive batches wholly behind every transmissive shell, matching additiveBatchesBehindShells in src/renderer.js. */
export function webGpuAdditiveBehindShells(renderer, additiveBatches, shells) {
  if (additiveBatches.length === 0 || shells.length === 0) return [];
  const order = renderer.translucentOrder;
  const range = renderer.translucentRange ??= [0, 0];
  const view = renderer.view;
  let farthestShellDepth = Infinity;
  for (const shell of shells) {
    farthestShellDepth = Math.min(farthestShellDepth, order.depthRange(shell, view, range)[0]);
  }
  return additiveBatches.filter(batch => {
    if (batch.throughGlass) return false;
    return order.depthRange(batch, view, range)[1] < farthestShellDepth;
  });
}

// Moves skinning/morph bindings from @group(3) @binding(0..3) to @binding(6..9) so liquid uniforms and textures keep 0..4.
function remapDeformBindings(source) {
  return source
    .replace('@group(3) @binding(0) var<uniform> deform:', '@group(3) @binding(6) var<uniform> deform:')
    .replace('@group(3) @binding(1) var<storage, read> skinInfluences:', '@group(3) @binding(7) var<storage, read> skinInfluences:')
    .replace('@group(3) @binding(2) var<storage, read> jointPalette:', '@group(3) @binding(8) var<storage, read> jointPalette:')
    .replace('@group(3) @binding(3) var<storage, read> morphDeltas:', '@group(3) @binding(9) var<storage, read> morphDeltas:');
}

const LIQUID_UNIFORMS_STRUCT_WGSL = `
struct LiquidUniforms {
  // x: transmission, y: index of refraction, z: thickness in metres, w: attenuation distance
  state: vec4<f32>,
  // rgb: attenuation colour, a: coverage
  tint: vec4<f32>,
  // x: glassBackEnabled, y: glassBackFarEnabled, z: glassBackFirst, w: glassMediumContinues
  flags: vec4<f32>,
  // x: thickness, y: ior, z: refraction, w: scattering
  liquidOptics: vec4<f32>,
  // x: foamOpacity, y: foamSoftness, z: hasMetallicRoughnessMap (0=none, 1=UV0, 2=UV1), w: reserved
  foamShape: vec4<f32>,
};
@group(3) @binding(0) var<uniform> liquid: LiquidUniforms;
`;

function liquidBodyWgsl({ hasBaseMap = false, lightMap = false, vertexColors = false, clip = false, reversedDepth = false } = {}) {
  const projectClip = reversedDepth
    ? 'let clip = frame.viewProjection * vec4<f32>(point - frame.eyeAndExposure.xyz, 1.0);'
    : 'let clip = frame.viewProjection * vec4<f32>(point, 1.0);';
  const depthFromNdc = reversedDepth ? 'ndc.z' : 'ndc.z * 0.5 + 0.5';
  const behindOp = reversedDepth ? '<' : '>';
  const foregroundTest = reversedDepth
    ? 'storedDepth > nearestDepth + tolerance'
    : 'storedDepth < nearestDepth - tolerance';
  const nearestDepthExpr = reversedDepth
    ? 'max(previousDepth, currentDepth)'
    : 'min(previousDepth, currentDepth)';
  const toleranceExpr = reversedDepth
    ? 'max(abs(previousDepth - currentDepth) * 2.0, nearestDepth * 0.04)'
    : 'max(abs(previousDepth - currentDepth) * 2.0, (1.0 - nearestDepth) * 0.04)';
  const mrSampleLine = hasBaseMap
    ? `  let metallicRoughnessSample = textureSample(metallicRoughnessMap, metallicRoughnessSampler, ${lightMap ? 'select(input.textureUv, input.lightUv, liquid.foamShape.z > 1.5)' : 'input.textureUv'});\n`
    : '';
  const mrApplyLine = hasBaseMap
    ? '  if (glass && liquid.foamShape.z > 0.5) {\n    metallic *= metallicRoughnessSample.b;\n  }\n'
    : '';
  const clipLine = clip ? '  discardClipped(input.worldPosition);\n' : '';
  const colorExpr = vertexColors ? 'instance.colorAndMetallic.rgb * input.vertexTint.rgb' : 'instance.colorAndMetallic.rgb';
  const projectedExpr = reversedDepth
    ? 'frame.viewProjection * vec4<f32>(samplePosition - frame.eyeAndExposure.xyz, 1.0)'
    : 'frame.viewProjection * vec4<f32>(samplePosition, 1.0)';

  return `${LIQUID_UNIFORMS_STRUCT_WGSL}
@group(3) @binding(1) var glassSceneColor: texture_2d<f32>;
@group(3) @binding(2) var glassSceneSampler: sampler;
@group(3) @binding(3) var solidDepth: texture_2d<f32>;
@group(3) @binding(4) var glassBackExits: texture_2d_array<f32>;

fn liquidEnvironmentColor(direction: vec3<f32>, roughness: f32, worldPosition: vec3<f32>) -> vec3<f32> {
  if (probeActive()) {
    return environmentRadiance(probeSampleDirection(direction, worldPosition), roughness * specularLevelMax());
  }
  if (frame.hdrAndEnvironment.y > 0.5) {
    return environmentRadiance(direction, roughness * specularLevelMax());
  }
  if (frame.ambientAndWorld.y > 0.5) {
    let zenith = vec3<f32>(0.20, 0.38, 0.52) * max(frame.ambientAndWorld.z, 0.08);
    return mix(frame.fogAndFloor.xyz * 0.75, zenith, smoothstep(-0.15, 0.7, direction.y));
  }
  return studioEnvironment(direction, roughness);
}

fn liquidSpecularLobe(normal: vec3<f32>, viewDirection: vec3<f32>, light: vec3<f32>, roughness: f32) -> f32 {
  let normalLight = max(dot(normal, light), 0.0);
  if (normalLight == 0.0) {
    return 0.0;
  }
  let halfway = normalize(viewDirection + light);
  let normalView = max(dot(normal, viewDirection), 0.001);
  let normalHalf = max(dot(normal, halfway), 0.0);
  let alpha = roughness * roughness;
  let denominator = normalHalf * normalHalf * (alpha * alpha - 1.0) + 1.0;
  let distribution = alpha * alpha / max(PI * denominator * denominator, 0.00001);
  let masking = pow(roughness + 1.0, 2.0) / 8.0;
  let geometry = normalView / (normalView * (1.0 - masking) + masking) * normalLight / (normalLight * (1.0 - masking) + masking);
  return distribution * geometry / max(4.0 * normalView * normalLight, 0.001) * normalLight;
}

fn liquidAmbientLight(normal: vec3<f32>) -> vec3<f32> {
  let daylight = max(frame.ambientAndWorld.z, 0.08);
  let facingUp = 0.45 + 0.55 * max(normal.y, 0.0);
  let studioAmbient = vec3<f32>(0.16, 0.20, 0.22) * facingUp;
  let worldAmbient = vec3<f32>(0.19, 0.25, 0.30) * daylight * facingUp;
  return mix(studioAmbient, worldAmbient, frame.ambientAndWorld.y) * frame.ambientAndWorld.x;
}

fn liquidToneMap(color: vec3<f32>) -> vec3<f32> {
  return clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn liquidDisplayed(radiance: vec3<f32>) -> vec3<f32> {
  let scaled = radiance * frame.eyeAndExposure.w;
  if (frame.hdrAndEnvironment.x > 0.5) {
    return clamp(scaled, vec3<f32>(0.0), vec3<f32>(65504.0));
  }
  return pow(liquidToneMap(scaled), vec3<f32>(1.0 / 2.2));
}

fn liquidTransmissionBlurLevel(roughness: f32, indexOfRefraction: f32, size: vec2<f32>) -> f32 {
  let share = clamp((indexOfRefraction - ${BLUR_IOR_START.toFixed(1)}) / ${(BLUR_IOR_FULL - BLUR_IOR_START).toFixed(1)}, 0.0, 1.0);
  return log2(max(max(size.x, size.y), 1.0)) * roughness * roughness * share;
}

fn liquidOutputCoverage(alpha: f32, transmissionShare: f32) -> f32 {
  return alpha + (1.0 - alpha) * transmissionShare;
}

fn liquidBevelSlabShare(radius: f32, bodyDepth: f32) -> f32 {
  if (bodyDepth <= 0.0) {
    return 0.0;
  }
  return 1.0 - smoothstep(${BEVEL_RADIUS_SHARE_LOW.toFixed(2)}, ${BEVEL_RADIUS_SHARE_HIGH.toFixed(2)}, radius / bodyDepth);
}

fn liquidCurvatureRadius(positionStep: f32, normalStep: f32, thickness: f32) -> f32 {
  let radius = positionStep / max(normalStep, 1e-5);
  return clamp(radius, thickness * ${MINIMUM_RADIUS_PER_THICKNESS.toFixed(1)}, thickness * ${MAXIMUM_RADIUS_PER_THICKNESS.toFixed(1)});
}

struct LiquidRayResult {
  origin: vec3<f32>,
  direction: vec3<f32>,
  valid: bool,
};

fn liquidBallLensRay(position: vec3<f32>, normal: vec3<f32>, viewDirection: vec3<f32>, indexOfRefraction: f32, radius: f32, thickness: f32, bodyDepth: f32) -> LiquidRayResult {
  let incident = -viewDirection;
  var inside = refract(incident, normal, 1.0 / indexOfRefraction);
  if (dot(inside, inside) < 0.5) {
    inside = incident;
  }
  let cosineInside = max(-dot(inside, normal), 1e-3);
  let sphereChord = 2.0 * radius * cosineInside;
  let slabChord = thickness / cosineInside;
  let slabShare = max(smoothstep(1.0, ${(1 + SPHERE_SLAB_BLEND_BAND).toFixed(1)}, sphereChord / slabChord), liquidBevelSlabShare(radius, bodyDepth));
  let sphereExit = position + inside * sphereChord;
  let slabExit = position + inside * slabChord;
  var sphereDirection = refract(inside, -normalize(sphereExit - (position - normal * radius)), indexOfRefraction);
  if (dot(sphereDirection, sphereDirection) < 0.5) {
    sphereDirection = inside;
  }
  var slabDirection = refract(inside, normal, indexOfRefraction);
  if (dot(slabDirection, slabDirection) < 0.5) {
    slabDirection = inside;
  }
  return LiquidRayResult(
    mix(sphereExit, slabExit, slabShare),
    normalize(mix(sphereDirection, slabDirection, slabShare)),
    true,
  );
}

fn liquidBackIdentifier(instanceId: u32) -> f32 {
  let total = liquid.flags.z + f32(instanceId);
  return total - ${BACK_IDENTIFIER_COUNT}.0 * floor(total / ${BACK_IDENTIFIER_COUNT}.0) + 1.0;
}

fn liquidProjectPoint(point: vec3<f32>) -> vec4<f32> {
  ${projectClip}
  if (clip.w <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let ndc = clip.xyz / clip.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let onScreen = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  return vec4<f32>(uv, ${depthFromNdc}, select(0.0, 1.0, onScreen));
}

fn liquidDepthTexel(uv: vec2<f32>, size: vec2<u32>) -> vec2<i32> {
  return clamp(vec2<i32>(uv * vec2<f32>(size)), vec2<i32>(0), vec2<i32>(size) - vec2<i32>(1));
}

// targetKind: -1 = solidDepth, 0 = nearest back face layer, 1 = farthest back face layer.
// Returns (uv xy, 1 if behind / 0 otherwise, stored depth; w < -0.5 means off-screen).
fn liquidMarchIsBehind(point: vec3<f32>, targetKind: i32) -> vec4<f32> {
  let projected = liquidProjectPoint(point);
  if (projected.w < 0.5) {
    return vec4<f32>(0.0, 0.0, 0.0, -1.0);
  }
  var stored = 0.0;
  if (targetKind < 0) {
    let pixel = liquidDepthTexel(projected.xy, textureDimensions(solidDepth, 0));
    stored = textureLoad(solidDepth, pixel, 0).r;
  } else {
    let pixel = liquidDepthTexel(projected.xy, textureDimensions(glassBackExits, 0));
    stored = textureLoad(glassBackExits, pixel, targetKind, 0).w;
  }
  let behind = projected.z ${behindOp} stored;
  return vec4<f32>(projected.xy, select(0.0, 1.0, behind), stored);
}

fn liquidForegroundOccluder(previousDepth: f32, currentDepth: f32, storedDepth: f32) -> bool {
  let nearestDepth = ${nearestDepthExpr};
  let tolerance = ${toleranceExpr};
  return ${foregroundTest};
}

// Returns (hit uv xy, 1 for hit / 0.5 for miss / 0 off-screen, travelled distance).
fn liquidMarchDepth(origin: vec3<f32>, direction: vec3<f32>, maximumDistance: f32, targetKind: i32) -> vec4<f32> {
  var previousDistance = 0.0;
  let originProjected = liquidProjectPoint(origin);
  var hasPrevious = originProjected.w > 0.5;
  var previousDepth = originProjected.z;
  var lastOnScreen = vec4<f32>(0.0);
  for (var stepIndex = 1; stepIndex <= ${MARCH_STEPS}; stepIndex += 1) {
    let fraction = f32(stepIndex) / ${MARCH_STEPS}.0;
    let rayDistance = maximumDistance * fraction * fraction;
    let sampleWorld = origin + direction * rayDistance;
    let sampleProjected = liquidProjectPoint(sampleWorld);
    if (sampleProjected.w < 0.5) {
      return lastOnScreen;
    }
    let probe = liquidMarchIsBehind(sampleWorld, targetKind);
    if (probe.z > 0.5) {
      if (targetKind < 0 && hasPrevious && liquidForegroundOccluder(previousDepth, sampleProjected.z, probe.w)) {
        previousDistance = rayDistance;
        previousDepth = sampleProjected.z;
        continue;
      }
      var nearDistance = previousDistance;
      var farDistance = rayDistance;
      var hitUv = probe.xy;
      var hitDepth = sampleProjected.z;
      var hitStored = probe.w;
      for (var refine = 0; refine < ${REFINE_STEPS}; refine += 1) {
        let middleDistance = (nearDistance + farDistance) * 0.5;
        let middleWorld = origin + direction * middleDistance;
        let middleProjected = liquidProjectPoint(middleWorld);
        let middle = liquidMarchIsBehind(middleWorld, targetKind);
        if (middle.z > 0.5) {
          farDistance = middleDistance;
          hitUv = middle.xy;
          hitDepth = middleProjected.z;
          hitStored = middle.w;
        } else {
          nearDistance = middleDistance;
        }
      }
      if (targetKind < 0 && hasPrevious && liquidForegroundOccluder(previousDepth, hitDepth, hitStored)) {
        previousDistance = rayDistance;
        previousDepth = sampleProjected.z;
        continue;
      }
      return vec4<f32>(hitUv, 1.0, farDistance);
    }
    previousDistance = rayDistance;
    previousDepth = sampleProjected.z;
    hasPrevious = true;
    lastOnScreen = vec4<f32>(probe.xy, 0.5, rayDistance);
  }
  return lastOnScreen;
}

fn liquidBodyDepth(position: vec3<f32>, normal: vec3<f32>, thickness: f32, pixelCoord: vec2<i32>) -> f32 {
  let backSize = vec2<i32>(textureDimensions(glassBackExits, 0));
  let clampedPixel = clamp(pixelCoord, vec2<i32>(0), backSize - vec2<i32>(1));
  let encoded = textureLoad(glassBackExits, clampedPixel, 0, 0);
  if (abs(encoded.z) < 0.5) {
    return 0.0;
  }
  let reach = thickness * ${BODY_REACH_PER_THICKNESS.toFixed(1)};
  let hit = liquidMarchDepth(position, -normal, reach, 0);
  return select(reach, hit.w, hit.z > 0.75);
}

fn liquidDecodeBackNormal(encoded: vec4<f32>) -> vec3<f32> {
  let nzSign = select(-1.0, 1.0, encoded.z >= 0.0);
  let nz = nzSign * sqrt(max(1.0 - encoded.x * encoded.x - encoded.y * encoded.y, 0.0));
  return normalize(vec3<f32>(encoded.x, encoded.y, nz));
}

fn liquidBackFaceRay(position: vec3<f32>, normal: vec3<f32>, viewDirection: vec3<f32>, indexOfRefraction: f32, thickness: f32, instanceId: u32) -> LiquidRayResult {
  let incident = -viewDirection;
  var inside = refract(incident, normal, 1.0 / indexOfRefraction);
  if (dot(inside, inside) < 0.5) {
    inside = incident;
  }
  let reach = thickness * ${BACK_REACH_PER_THICKNESS.toFixed(1)};
  let own = liquidBackIdentifier(instanceId);
  let backSize = textureDimensions(glassBackExits, 0);
  var hit = liquidMarchDepth(position, inside, reach, 0);
  if (hit.z < 0.75) {
    return LiquidRayResult(position, inside, false);
  }
  var encoded = textureLoad(glassBackExits, liquidDepthTexel(hit.xy, backSize), 0, 0);
  if (abs(encoded.z) < 0.5) {
    return LiquidRayResult(position, inside, false);
  }
  if (liquid.flags.y > 0.5 && abs(abs(encoded.z) - own) > 0.5) {
    hit = liquidMarchDepth(position, inside, reach, 1);
    if (hit.z < 0.75) {
      return LiquidRayResult(position, inside, false);
    }
    encoded = textureLoad(glassBackExits, liquidDepthTexel(hit.xy, backSize), 1, 0);
    if (abs(encoded.z) < 0.5 || abs(abs(encoded.z) - own) > 0.5) {
      return LiquidRayResult(position, inside, false);
    }
  }
  let outward = liquidDecodeBackNormal(encoded);
  let exitPosition = position + inside * hit.w;
  let direction = refract(inside, -outward, indexOfRefraction);
  if (dot(direction, direction) < 0.5) {
    return LiquidRayResult(exitPosition, inside, false);
  }
  return LiquidRayResult(exitPosition, normalize(direction), true);
}

@fragment
fn glassFragmentMain(input: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  var normal = normalize(input.worldNormal);
  let positionStep = length(fwidth(input.worldPosition));
  let normalStep = length(fwidth(normal));
${mrSampleLine}${clipLine}  let instance = instances[input.instanceId];
  if (!frontFacing) {
    normal = -normal;
  }
  let eye = frame.eyeAndExposure.xyz;
  let viewDirection = normalize(eye - input.worldPosition);
  let facing = max(dot(normal, viewDirection), 0.0);
  let light = normalize(frame.lightDirectionAndBias.xyz);
  let keyColor = frame.keyColorAndFill.xyz;
  let color = ${colorExpr};
  let fog = (1.0 - exp(-max(length(input.worldPosition - eye) - frame.fillColor1.w, 0.0) * frame.fogAndFloor.w)) * frame.ambientAndWorld.y;

  if (instance.surfaceAndFlags.z == 12.0) {
    let alpha = liquid.foamShape.x * smoothstep(0.0, max(liquid.foamShape.y, 0.001), facing);
    if (alpha < 0.004) {
      discard;
    }
    let wrapped = max(dot(normal, light) * 0.5 + 0.5, 0.0);
    var foamRadiance = color * (liquidAmbientLight(normal) * 1.6 + keyColor * wrapped * 0.32);
    foamRadiance = mix(foamRadiance, frame.fogAndFloor.xyz, fog);
    return vec4<f32>(liquidDisplayed(foamRadiance), alpha);
  }

  let roughness = clamp(instance.surfaceAndFlags.x, 0.02, 1.0);
  let sceneSize = vec2<f32>(textureDimensions(glassSceneColor, 0));
  let screenUv = input.clipPosition.xy / sceneSize;
  let glass = liquid.state.x > 0.0;
  var metallic = select(0.0, instance.colorAndMetallic.w, glass);
${mrApplyLine}  let transmissionShare = liquid.state.x * (1.0 - metallic);
  let indexOfRefraction = select(liquid.liquidOptics.y, liquid.state.y, glass);
  let thickness = select(liquid.liquidOptics.x * mix(0.15, 1.0, facing), liquid.state.z, glass);
  let bent = refract(-viewDirection, normal, 1.0 / indexOfRefraction);
  var samplePosition = input.worldPosition + bent * thickness;
  var depthHit = vec4<f32>(0.0);
  if (glass && thickness > 0.0) {
    var rayOrigin = input.worldPosition;
    var rayDirection = bent;
    var reach = thickness;
    if (liquid.flags.w < 0.5) {
      let bodyDepth = select(0.0, liquidBodyDepth(input.worldPosition, normal, thickness, vec2<i32>(input.clipPosition.xy)), liquid.flags.x > 0.5);
      let radius = liquidCurvatureRadius(positionStep, normalStep, thickness);
      let ball = liquidBallLensRay(input.worldPosition, normal, viewDirection, indexOfRefraction, radius, thickness, bodyDepth);
      rayOrigin = ball.origin;
      rayDirection = ball.direction;
      reach = thickness * ${SCENE_REACH_PER_THICKNESS.toFixed(2)};
      if (liquid.flags.x > 0.5) {
        let back = liquidBackFaceRay(input.worldPosition, normal, viewDirection, indexOfRefraction, thickness, input.instanceId);
        if (back.valid) {
          rayOrigin = back.origin;
          rayDirection = back.direction;
        }
      }
    }
    samplePosition = rayOrigin + rayDirection * reach;
    depthHit = liquidMarchDepth(rayOrigin, rayDirection, thickness * ${MARCH_REACH_PER_THICKNESS.toFixed(1)}, -1);
  }
  let projected = ${projectedExpr};
  var refractedUv = select(screenUv, vec2<f32>(projected.x / projected.w * 0.5 + 0.5, 0.5 - projected.y / projected.w * 0.5), projected.w > 0.0);
  if (depthHit.z > 0.25) {
    refractedUv = depthHit.xy;
  }
  refractedUv = clamp(mix(screenUv, refractedUv, select(liquid.liquidOptics.z, 1.0, glass)), vec2<f32>(0.001), vec2<f32>(0.999));
  let blurLevel = select(0.0, liquidTransmissionBlurLevel(roughness, indexOfRefraction, sceneSize), glass);
  let behind = textureSampleLevel(glassSceneColor, glassSceneSampler, refractedUv, blurLevel).rgb;
  let absorption = pow(clamp(select(color, liquid.tint.rgb, glass), vec3<f32>(0.001), vec3<f32>(1.0)), vec3<f32>(select(thickness, thickness / liquid.state.w, glass)));
  let transmittance = select(absorption, color * absorption, glass);
  let surfaceReflectance = pow((indexOfRefraction - 1.0) / (indexOfRefraction + 1.0), 2.0);
  let reflectance = mix(surfaceReflectance + (1.0 - surfaceReflectance) * pow(1.0 - facing, 5.0), 1.0, metallic);
  let reflectionTint = mix(vec3<f32>(1.0), color, metallic);
  let inScatter = color * (liquidAmbientLight(normal) + keyColor * max(dot(normal, light), 0.0) * 0.2) * select(liquid.liquidOptics.w, 0.0, glass) * (vec3<f32>(1.0) - transmittance);
  let coverage = liquid.tint.a;
  let diffuseShare = select(vec3<f32>(0.0), color * (1.0 - transmissionShare) * (1.0 - metallic) * coverage * (liquidAmbientLight(normal) + keyColor * max(dot(normal, light), 0.0) / PI), glass);
  let reflection = liquidEnvironmentColor(reflect(-viewDirection, normal), roughness, input.worldPosition) * frame.ambientAndWorld.x;
  let highlight = keyColor * liquidSpecularLobe(normal, viewDirection, light, roughness);
  var surfaceLight = (inScatter + diffuseShare) * (1.0 - reflectance) + reflection * reflectionTint * reflectance + highlight * reflectionTint;
  surfaceLight += instance.emissiveAndBaseMap.rgb * instance.surfaceAndFlags.y;
  surfaceLight = mix(surfaceLight, frame.fogAndFloor.xyz, fog);
  let transmitted = select(1.0, transmissionShare, glass);
  let passed = behind * transmittance * transmitted * (1.0 - reflectance) * (1.0 - fog);
  return vec4<f32>(passed + liquidDisplayed(surfaceLight), select(1.0, liquidOutputCoverage(coverage, transmissionShare), glass));
}
`;
}

/** Full glass/liquid/foam WGSL module matching src/liquid-shader.js. */
export function createWebGpuLiquidShader(options = {}) {
  const base = createWebGpuOpaqueShader({
    viewTransform: options.viewTransform ?? 'aces',
    lightShading: Boolean(options.lightShading),
    deformed: Boolean(options.deformed),
    hasBaseMap: Boolean(options.hasBaseMap),
    lightMap: Boolean(options.hasBaseMap && options.lightMap),
    vertexColors: Boolean(options.vertexColors),
    cascades: options.cascades ?? null,
    clip: Boolean(options.clip),
    reversedDepth: Boolean(options.reversedDepth),
  });
  const remapped = options.deformed ? remapDeformBindings(base) : base;
  return remapped + liquidBodyWgsl(options);
}

/** Back-face exit shader packing outward normal + signed shell identifier + hardware depth into rgba32float. */
export function createWebGpuLiquidExitShader(options = {}) {
  const base = createWebGpuOpaqueShader({
    viewTransform: options.viewTransform ?? 'aces',
    lightShading: Boolean(options.lightShading),
    deformed: Boolean(options.deformed),
    hasBaseMap: false,
    cascades: options.cascades ?? null,
    clip: Boolean(options.clip),
    reversedDepth: Boolean(options.reversedDepth),
  });
  const remapped = options.deformed ? remapDeformBindings(base) : base;
  const clipLine = options.clip ? '  discardClipped(input.worldPosition);\n' : '';
  return remapped + `${LIQUID_UNIFORMS_STRUCT_WGSL}
@fragment
fn exitSurface(input: VertexOutput) -> @location(0) vec4<f32> {
${clipLine}  let normal = normalize(input.worldNormal);
  let total = liquid.flags.z + f32(input.instanceId);
  let identifier = total - ${BACK_IDENTIFIER_COUNT}.0 * floor(total / ${BACK_IDENTIFIER_COUNT}.0) + 1.0;
  let signedId = select(-identifier, identifier, normal.z >= 0.0);
  return vec4<f32>(normal.x, normal.y, signedId, input.clipPosition.z);
}
`;
}

/** Fullscreen colour copy pipeline used for samples: 1 opaque scene copies and multi-layer resolves. */
export function createSceneCopyPipeline(device, format) {
  const stage = gpuShaderStageFlags();
  const layout = device.createBindGroupLayout({
    label: 'glaze-webgpu-liquid-copy-layout',
    entries: [
      { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const module = device.createShaderModule({
    label: 'glaze-webgpu-liquid-copy-shader',
    code: FULLSCREEN_TRIANGLE_WGSL + `
@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
@fragment
fn copyFragment(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  return textureSampleLevel(sourceColor, sourceSampler, input.textureCoordinate, 0.0);
}`,
  });
  const pipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-liquid-copy-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'copyFragment', targets: [{ format }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  return { layout, pipeline };
}

/** Fullscreen depth resolve pipeline copying sample 0 of the scene depth into a single-sample r32float texture. */
export function createDepthResolvePipeline(device, samples) {
  const stage = gpuShaderStageFlags();
  const multisampled = samples > 1;
  const layout = device.createBindGroupLayout({
    label: 'glaze-webgpu-liquid-depth-resolve-layout',
    entries: [{ binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'depth', multisampled } }],
  });
  const module = device.createShaderModule({
    label: 'glaze-webgpu-liquid-depth-resolve-shader',
    code: FULLSCREEN_TRIANGLE_WGSL + `
@group(0) @binding(0) var sourceDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@fragment
fn resolveDepth(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let depth = textureLoad(sourceDepth, vec2<i32>(input.clipPosition.xy), 0);
  return vec4<f32>(depth, 0.0, 0.0, 0.0);
}`,
  });
  const pipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-liquid-depth-resolve-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'resolveDepth', targets: [{ format: 'r32float' }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  return { layout, pipeline };
}

/** Owns the 2-layer rgba32float back-face exit array (layer 0 nearest, layer 1 farthest) and its pipelines. */
export class WebGpuGlassBackFaces {
  constructor(renderer, uniformEntriesFor) {
    this.renderer = renderer;
    this.device = renderer.device;
    this.uniformEntriesFor = uniformEntriesFor;
    const stage = gpuShaderStageFlags();
    const usage = gpuTextureUsageFlags();
    const baseEntries = [{ binding: 0, visibility: stage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } }];
    const deformEntries = [
      { binding: 6, visibility: stage.VERTEX, buffer: { type: 'uniform' } },
      { binding: 7, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 8, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 9, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
    ];
    this.rigidLayout = this.device.createBindGroupLayout({ label: 'glaze-webgpu-glass-exit-rigid-layout', entries: baseEntries });
    this.deformedLayout = this.device.createBindGroupLayout({ label: 'glaze-webgpu-glass-exit-deform-layout', entries: [...baseEntries, ...deformEntries] });
    this.rigidPipelineLayout = this.device.createPipelineLayout({
      bindGroupLayouts: [renderer.layouts.frameBindGroupLayout, renderer.layouts.instanceBindGroupLayout, renderer.layouts.glassMaterialBindGroupLayout, this.rigidLayout],
    });
    this.deformedPipelineLayout = this.device.createPipelineLayout({
      bindGroupLayouts: [renderer.layouts.frameBindGroupLayout, renderer.layouts.instanceBindGroupLayout, renderer.layouts.glassMaterialBindGroupLayout, this.deformedLayout],
    });
    this.modules = new Map();
    this.pipelines = new Map();
    this.fallbackTexture = this.device.createTexture({
      label: 'glaze-webgpu-glass-exit-fallback',
      size: [1, 1, 2],
      format: 'rgba32float',
      usage: usage.TEXTURE_BINDING | usage.RENDER_ATTACHMENT,
    });
    this.fallbackView = this.fallbackTexture.createView({ dimension: '2d-array', arrayLayerCount: 2 });
    this.exitTexture = null;
    this.exitArrayView = null;
    this.layerViews = null;
    this.depthTexture = null;
    this.depthView = null;
    this.width = 0;
    this.height = 0;
  }

  ensureTargets(width, height) {
    if (this.exitTexture && this.width === width && this.height === height) return false;
    this.exitTexture?.destroy?.();
    this.depthTexture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    this.exitTexture = this.device.createTexture({
      label: 'glaze-webgpu-glass-exits',
      size: [width, height, 2],
      format: 'rgba32float',
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.exitArrayView = this.exitTexture.createView({ dimension: '2d-array', arrayLayerCount: 2 });
    this.layerViews = [
      this.exitTexture.createView({ dimension: '2d', baseArrayLayer: 0, arrayLayerCount: 1 }),
      this.exitTexture.createView({ dimension: '2d', baseArrayLayer: 1, arrayLayerCount: 1 }),
    ];
    this.depthTexture = this.device.createTexture({
      label: 'glaze-webgpu-glass-exit-depth',
      size: [width, height, 1],
      format: 'depth32float',
      usage: usage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTexture.createView();
    this.width = width;
    this.height = height;
    return true;
  }

  pipelineFor(batch, far) {
    const renderer = this.renderer;
    const reversed = Boolean(renderer.reversedDepth);
    const deformed = Boolean(batch.deformed);
    const key = `${deformed ? 1 : 0}:${batch.frontFace}:${far ? 1 : 0}:${reversed ? 1 : 0}`;
    if (this.pipelines.has(key)) return this.pipelines.get(key);
    const moduleKey = `${deformed ? 1 : 0}:${reversed ? 1 : 0}`;
    let shaderModule = this.modules.get(moduleKey);
    if (!shaderModule) {
      shaderModule = this.device.createShaderModule({
        label: `glaze-webgpu-glass-exit-${moduleKey}`,
        code: createWebGpuLiquidExitShader({
          viewTransform: renderer.viewTransform,
          lightShading: renderer.shading === 'light',
          deformed,
          cascades: renderer.cascadeShader,
          clip: renderer.clip.enabled,
          reversedDepth: reversed,
        }),
      });
      this.modules.set(moduleKey, shaderModule);
    }
    const depthCompare = far ? (reversed ? 'less' : 'greater') : (reversed ? 'greater' : 'less');
    const pipeline = this.device.createRenderPipeline({
      label: `glaze-webgpu-glass-exit-${key}`,
      layout: deformed ? this.deformedPipelineLayout : this.rigidPipelineLayout,
      vertex: { module: shaderModule, entryPoint: 'vertexMain', buffers: [POSITION_LAYOUT, NORMAL_LAYOUT] },
      fragment: { module: shaderModule, entryPoint: 'exitSurface', targets: [{ format: 'rgba32float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: batch.frontFace },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare },
    });
    this.pipelines.set(key, pipeline);
    return pipeline;
  }

  /** Renders one layer (0 = nearest, 1 = farthest) of closed glass back faces. */
  drawLayer(encoder, items, far, bindGroupFor, claimOffset) {
    const renderer = this.renderer;
    const reversed = Boolean(renderer.reversedDepth);
    const clearDepth = far ? (reversed ? 1.0 : 0.0) : (reversed ? 0.0 : 1.0);
    const pass = encoder.beginRenderPass({
      label: far ? 'glaze-webgpu-glass-back-far' : 'glaze-webgpu-glass-back-near',
      colorAttachments: [{
        view: this.layerViews[far ? 1 : 0],
        clearValue: { r: 0, g: 0, b: 0, a: clearDepth },
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: clearDepth,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    let drawCalls = 0;
    let trianglesDrawn = 0;
    for (const item of items) {
      const batch = item.batch ?? item;
      const instanceIndex = item.batch ? item.instanceIndex : null;
      const offset = claimOffset(batch, instanceIndex);
      const count = instanceIndex === null ? batch.instanceCount : 1;
      const first = instanceIndex ?? 0;
      pass.setPipeline(this.pipelineFor(batch, far));
      pass.setBindGroup(0, renderer.frameBindGroupFor(batch));
      pass.setBindGroup(1, batch.identityInstanceBindGroup);
      pass.setBindGroup(2, batch.glassBindGroup ?? batch.materialBindGroup);
      pass.setBindGroup(3, bindGroupFor(batch), [offset]);
      drawIndexedGeometry(pass, batch, count, first, { withNormal: true, withUv: false });
      drawCalls += 1;
      trianglesDrawn += (batch.indexCount / 3) * count;
    }
    pass.end();
    return { drawCalls, trianglesDrawn };
  }

  dispose() {
    this.fallbackTexture?.destroy?.();
    this.exitTexture?.destroy?.();
    this.depthTexture?.destroy?.();
    this.fallbackTexture = null;
    this.exitTexture = null;
    this.depthTexture = null;
  }
}
