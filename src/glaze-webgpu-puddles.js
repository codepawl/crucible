// Standing water puddles on WebGPU (#4363, #4364): ports the standing-water half of src/wetness-shader.js,
// keep-out boxes from src/wetness-keep-out.js and cavity/mask sources from src/wetness-puddles.js.
import {
  SOAKED_ROAD_ROUGHNESS_SCALE,
  WATER_BED_COLOUR_KEPT,
  WATER_BED_GRIT_VISIBLE,
  WATER_BED_TRANSMITTANCE,
  WATER_RIM_MIRROR_START,
  WATER_SURFACE_ROUGHNESS,
  WET_BED_FLATTEN_SHARE,
  WET_DETAIL_FADE,
  WET_EDGE_STRIP_FROM,
  WET_EDGE_STRIP_TO,
  WET_FRINGE_DARKENING,
  WET_FRINGE_GLINT_STONE,
  WET_FRINGE_GLINT_STRENGTH,
  WET_FRINGE_WIDTH,
  WET_SHORE_BAND_HOLD,
  WET_SHORE_BAND_REACH,
  WET_SHORE_BAND_STONE_SHARE,
  WET_SHORE_MINIMUM_SOFTNESS,
  WET_SHORE_STONE_BREAK,
  WET_SOAK_BAND_DARKENING,
} from './wetness-shader.js';
import { KEEP_OUT_LIMIT, wetnessGroundHeight, wetnessKeepOutBoxes } from './wetness-keep-out.js';
import { groundMaskBounds, resolvePuddleMaskDescriptor } from './puddle-mask-registry.js';
import { uploadMaterialMapTexture } from './glaze-webgpu-material-maps.js';
import { LOCAL_SHADOW_ATLAS_BINDING, LOCAL_SHADOW_UNIFORM_BINDING } from './glaze-webgpu-local-shadows.js';
import { PROBE_BINDING } from './glaze-webgpu-probe-wgsl.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags } from './glaze-webgpu-resources.js';
import { WEAR_NOISE_WGSL } from './glaze-webgpu-wetness-wgsl.js';

export const WATER_MIRROR_TEXTURE_BINDING = 13;
export const WATER_MIRROR_SAMPLER_BINDING = 14;
export const WATER_MIRROR_UNIFORM_BINDING = 15;
export const WATER_MIRROR_UNIFORM_BYTES = 80;
export const PUDDLE_UNIFORM_BINDING = 16;
export const PUDDLE_MASK_BINDING = 17;
// state (4) + maskBounds (4) + params (4) + keepOut[24] (96) = 108 floats (432 bytes).
export const PUDDLE_UNIFORM_FLOATS = (3 + KEEP_OUT_LIMIT) * 4;
export const PUDDLE_UNIFORM_BYTES = PUDDLE_UNIFORM_FLOATS * 4;

const PUDDLE_SOURCE_IDS = Object.freeze({ height: 0, cavity: 1, mask: 2 });
const LUMINANCE = 'vec3<f32>(0.2126, 0.7152, 0.0722)';

/** True when the frame carries standing-water puddles (wetness > 0 and puddles.coverage > 0). */
export function hasActivePuddles(environment, wetness = environment?.wetness ?? 0) {
  return wetness > 0 && (environment?.puddles?.coverage ?? 0) > 0;
}

/** True when the frame reads a catalog/texture puddle mask (`from: "mask"`). */
export function hasPuddleMask(environment, wetness = environment?.wetness ?? 0) {
  return hasActivePuddles(environment, wetness) && environment?.puddles?.from === 'mask' && environment?.puddles?.mask !== undefined;
}

/** Fill level matching src/wetness.js and src/wetness-puddles.js (`from: "mask"` overrides the basin curve). */
export function puddleFillLevelFor(environment, lighting) {
  const puddles = environment?.puddles;
  const from = puddles?.from ?? 'height';
  if (from === 'mask') {
    const wetness = environment?.wetness ?? 0;
    const coverage = puddles?.coverage ?? 0;
    return wetness > 0 && coverage > 0 ? 0.95 - 0.8 * coverage * wetness * wetness : 0;
  }
  return lighting.wetnessState[1];
}

const PUDDLE_BINDINGS_WGSL = `struct WetPuddleUniforms {
  state: vec4<f32>,
  maskBounds: vec4<f32>,
  params: vec4<f32>,
  keepOut: array<vec4<f32>, ${KEEP_OUT_LIMIT}>,
};
@group(0) @binding(${PUDDLE_UNIFORM_BINDING}) var<uniform> wetPuddles: WetPuddleUniforms;
`;

const PUDDLE_MASK_BINDING_WGSL = `@group(0) @binding(${PUDDLE_MASK_BINDING}) var puddleMaskTexture: texture_2d<f32>;
`;

const PUDDLE_FUNCTIONS_WGSL = WEAR_NOISE_WGSL + `
fn wetBasin(position: vec3<f32>, detailFade: f32) -> f32 {
  let warp = vec2<f32>(
    wetNoise(vec3<f32>(position.x * 1.1, 9.3, position.z * 1.1)),
    wetNoise(vec3<f32>(position.x * 1.1 + 31.0, 2.7, position.z * 1.1)),
  ) - vec2<f32>(0.5);
  let plane = vec3<f32>((position.x + 0.9 * warp.x) * 0.55, 3.7, (position.z + 0.9 * warp.y) * 0.55);
  let broad = 0.8 * wetNoise(plane) + 0.2 * wetNoise(plane * 2.3 + vec3<f32>(17.0));
  let fine = wetNoise(vec3<f32>(position.x * 6.0, 1.9, position.z * 6.0)) - 0.5;
  return broad + 0.1 * fine * detailFade;
}

fn wetStone(position: vec3<f32>, fades: vec3<f32>) -> f32 {
  var height = 0.5;
  if (fades.x > 0.0) {
    height += 0.35 * (wetNoise(vec3<f32>(position.x * 0.8 - position.z * 0.6, position.y, position.x * 0.6 + position.z * 0.8) * 30.0) - 0.5) * fades.x;
  }
  if (fades.y > 0.0) {
    height += 0.45 * (wetNoise(vec3<f32>(position.x * 0.485 - position.z * 0.875, position.y, position.x * 0.875 + position.z * 0.485) * 70.0 + vec3<f32>(11.0)) - 0.5) * fades.y;
  }
  if (fades.z > 0.0) {
    height += 0.6 * (wetNoise(vec3<f32>(position.x * 0.96 + position.z * 0.28, position.y, position.z * 0.96 - position.x * 0.28) * 160.0 + vec3<f32>(23.0)) - 0.5) * fades.z;
  }
  return height;
}

fn wetKeepOutDistance(position: vec3<f32>) -> f32 {
  var nearest = 1000.0;
  for (var index = 0u; index < ${KEEP_OUT_LIMIT}u; index += 1u) {
    if (f32(index) >= wetPuddles.state.z) {
      break;
    }
    let box = wetPuddles.keepOut[index];
    let outside = max(max(box.xy - position.xz, position.xz - box.zw), vec2<f32>(0.0));
    nearest = min(nearest, length(outside));
  }
  return nearest;
}
`;

const PUDDLE_FOOTPRINT_WGSL = `  let wetPositionDx = dpdx(input.worldPosition);
  let wetPositionDy = dpdy(input.worldPosition);
  let wetPixelSize = sqrt(length(wetPositionDx) * length(wetPositionDy));
  let wetMaxFootprint = max(length(wetPositionDx), length(wetPositionDy));
`;

function stoneHeightWgsl({ hasBaseMap, height }) {
  const procedural = `stoneHeight = wetStone(input.worldPosition, stoneFades);
      stoneSlopeU = (wetStone(input.worldPosition + groundTangent * 0.003, stoneFades) - stoneHeight) / 0.003;
      stoneSlopeV = (wetStone(input.worldPosition + groundBitangent * 0.003, stoneFades) - stoneHeight) / 0.003;`;
  if (!hasBaseMap) {
    return `    {
      ${procedural}
    }
`;
  }
  const meanUv = height ? 'shiftedUv' : 'input.textureUv';
  return `    if (hasBaseMapFlag && mapParameters.box.x <= 0.0) {
      scannedRoad = 1.0;
      let scanTone = dot(sampledBase.rgb, ${LUMINANCE});
      let scanMeanTone = dot(textureSampleLevel(baseMap, baseSampler, ${meanUv}, 10.0).rgb, ${LUMINANCE});
      stoneHeight = clamp(0.5 + 0.8 * (scanTone / max(scanMeanTone, 0.0001) - 1.0), 0.0, 1.0);
      scanToneRatio = clamp(scanMeanTone / max(scanTone, 0.0001), 0.5, 2.0);
    } else {
      ${procedural}
    }
`;
}

function puddleSignalWgsl({ hasBaseMap, groundVisibility, hasMask }) {
  const skyRead = groundVisibility ? 'input.groundSky' : '1.0';
  const occBranch = hasBaseMap
    ? `if (mapParameters.flags.z > 0.5) {
          let aoSample = mix(1.0, occlusionSample.r, mapParameters.scales.z);
          let aoCavity = smoothstep(0.05, 0.65, 1.0 - aoSample);
          let macroBasin = wetBasin(input.worldPosition, detailFade) - 0.5;
          puddleSignal = mix(0.25, 0.95, aoCavity) + 0.14 * macroBasin;
          puddleEdgeCap = 0.12;
        } else {`
    : '{';
  const maskBranch = hasMask
    ? `if (wetPuddles.params.x > 1.5) {
        let maskUv = clamp((input.worldPosition.xz - wetPuddles.maskBounds.xy) / max(wetPuddles.maskBounds.zw - wetPuddles.maskBounds.xy, vec2<f32>(0.0001)), vec2<f32>(0.0), vec2<f32>(1.0));
        puddleSignal = textureSample(puddleMaskTexture, environmentClampSampler, maskUv).r;
        puddleEdgeCap = 0.12;
      } else `
    : '';
  return `      var puddleSignal = 0.0;
      var puddleEdgeCap = 1.0;
      ${maskBranch}if (wetPuddles.params.x > 0.5 && wetPuddles.params.x < 1.5) {
        ${occBranch}
          let stoneCrevice = smoothstep(0.62, 0.25, stoneHeight);
          let skyCrevice = smoothstep(0.95, 0.55, ${skyRead});
          puddleSignal = 0.75 * wetBasin(input.worldPosition, detailFade) + 0.35 * stoneCrevice + 0.35 * skyCrevice - 0.12;
        }
      } else {
        puddleSignal = wetBasin(input.worldPosition, detailFade);
      }
`;
}

function puddleSurfaceWgsl(options) {
  return `  var wetCavity = 1.0;
  var wetStanding = 0.0;
  var wetGroundFacing = 0.0;
  let wetResponse = frame.environmentBounce.w;
  let wetSkipped = (tag > 2.5 && tag < 3.5) || (tag > 7.5 && tag < 9.5);
  if (!wetSkipped && wetResponse > 0.0) {
    let wetSoak = wetResponse * wetResponse;
    let paintGuard = mix(1.0, 0.15, smoothstep(0.35, 0.65, max(color.r, max(color.g, color.b))));
    let wetPorosity = wetResponse * (1.0 - metallic) * mix(0.35, 1.0, roughness) * paintGuard;
    var wetGloss = wetSoak * (1.0 - metallic) * mix(0.5, 1.0, paintGuard);
    let gritGround = smoothstep(0.85, 0.92, geometricNormal.y) * smoothstep(0.55, 0.65, roughness) * smoothstep(0.5, 0.9, paintGuard) * (1.0 - metallic);
    wetGroundFacing = smoothstep(0.85, 0.92, geometricNormal.y) * (1.0 - metallic);
    let stoneFades = vec3<f32>(1.0) - vec3<f32>(smoothstep(0.009, 0.03, wetPixelSize), smoothstep(0.0055, 0.016, wetPixelSize), smoothstep(0.0018, 0.0049, wetPixelSize));
    let grainFade = stoneFades.x;
    let wallGrainFade = 1.0 - smoothstep(0.006, 0.03, wetPixelSize);
    let wetGrit = wetResponse * sqrt(wetResponse);
    var scannedRoad = 0.0;
    var stoneHeight = 0.5;
    var scanToneRatio = 1.0;
    var stoneSlopeU = 0.0;
    var stoneSlopeV = 0.0;
    let groundTangent = normalize(cross(geometricNormal, select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(geometricNormal.y) < 0.99)));
    let groundBitangent = cross(geometricNormal, groundTangent);
${stoneHeightWgsl(options)}    let stoneTop = smoothstep(0.44, 0.60, stoneHeight);
    var wetGrain = 0.0;
    if (gritGround < 0.999) {
      wetGrain = 0.7 * (wetNoise(input.worldPosition * 38.0) - 0.5) * wallGrainFade;
    }
    let wetPosition = input.worldPosition;
    var wetPatch = 0.6 * (wetNoise(vec3<f32>(wetPosition.x * 0.9 + 4.1, 6.3, wetPosition.z * 0.9 - 2.7)) - 0.5) + 0.4 * (wetNoise(vec3<f32>(wetPosition.x * 5.5, 8.1, wetPosition.z * 5.5 + 13.0)) - 0.5);
    wetPatch *= (1.0 - smoothstep(0.05, 0.2, wetPixelSize)) * wetGroundFacing;
    let patchyPorosity = clamp(wetPorosity * (1.0 + 0.9 * wetPatch), 0.0, 1.0);
    wetGloss = clamp(wetGloss * (1.0 + 0.6 * wetPatch), 0.0, 1.0);
    color *= 1.0 - 0.6 * patchyPorosity;
    let gritTone = 1.0 + 1.0 * (stoneHeight - 0.5) * wetGrit * gritGround * (1.0 - scannedRoad);
    color *= gritTone;
    let soakedRoughness = mix(roughness, roughness * ${SOAKED_ROAD_ROUGHNESS_SCALE.toFixed(2)}, wetGloss);
    let softRoughness = mix(roughness, mix(0.58, 0.46, wetSoak), wetGloss) + wetGrain * 0.14 * wetGloss;
    var stoneRoughness = soakedRoughness * mix(1.0, 0.72, stoneTop * wetGloss * grainFade);
    stoneRoughness = sqrt(stoneRoughness * stoneRoughness + ((1.0 - stoneFades.x) * 0.015 + (1.0 - stoneFades.y) * 0.02 + (1.0 - stoneFades.z) * 0.03) * wetGloss);
    roughness = clamp(mix(softRoughness, stoneRoughness, gritGround), 0.075, 1.0);
    var standing = 0.0;
    var soakBand = 0.0;
    var fringe = 0.0;
    var shoreDarkening = 0.0;
    var interior = 0.0;
    if (wetPuddles.state.y > 0.0) {
      let clearance = wetKeepOutDistance(input.worldPosition);
      let detailFade = 1.0 - smoothstep(${WET_DETAIL_FADE[0]}, ${WET_DETAIL_FADE[1]}, wetMaxFootprint);
${puddleSignalWgsl(options)}      let puddleDepth = puddleSignal - wetPuddles.state.y - 6.0 * (input.worldPosition.y - wetPuddles.state.w) - 0.3 * (1.0 - smoothstep(0.2, 1.0, clearance));
      let stoneDepth = puddleDepth - ${WET_SHORE_STONE_BREAK} * (stoneHeight - 0.5);
      let gate = smoothstep(0.996, 0.9995, geometricNormal.y) * (1.0 - metallic) * smoothstep(0.18, 0.45, clearance) * paintGuard;
      let edgeWidth = clamp(2.0 * fwidth(puddleDepth), ${WET_SHORE_MINIMUM_SOFTNESS}, puddleEdgeCap);
      standing = smoothstep(-edgeWidth, edgeWidth, stoneDepth) * gate;
      interior = smoothstep(0.012, 0.06, puddleDepth);
      fringe = smoothstep(-${WET_FRINGE_WIDTH}, 0.0, stoneDepth) * gate * (1.0 - standing);
      shoreDarkening = pow(smoothstep(-${WET_SHORE_BAND_REACH}, 0.0, stoneDepth), 1.5) * gate * (1.0 - smoothstep(${WET_SHORE_BAND_HOLD}, 1.0, standing));
      soakBand = smoothstep(-0.10, 0.0, puddleDepth) * gate * (1.0 - standing);
    }
    wetStanding = standing;
    let grazingShare = smoothstep(0.06, 0.4, dot(geometricNormal, viewDirection));
    let stoneTilt = clamp(vec2<f32>(stoneSlopeU, stoneSlopeV) * 0.003, vec2<f32>(-0.35), vec2<f32>(0.35)) * wetGrit * gritGround * (1.0 - standing) * mix(0.15, 1.0, grazingShare);
    roughness = sqrt(roughness * roughness + 0.045 * (1.0 - grazingShare) * gritGround * wetGloss * (1.0 - standing));
    normal = normalize(normal - groundTangent * stoneTilt.x - groundBitangent * stoneTilt.y);
    let wetLuminance = dot(color, ${LUMINANCE});
    color = mix(vec3<f32>(wetLuminance), color, mix(1.0, 1.2, wetPorosity * gritGround * (1.0 - standing)));
    color *= (1.0 - ${WET_SOAK_BAND_DARKENING} * soakBand) * (1.0 - ${WET_FRINGE_DARKENING} * shoreDarkening * ${WET_SHORE_BAND_STONE_SHARE});
    let fringeGlint = fringe * grainFade * smoothstep(${WET_FRINGE_GLINT_STONE[0]}, ${WET_FRINGE_GLINT_STONE[1]}, stoneHeight) * smoothstep(0.55, 0.2, dot(geometricNormal, viewDirection));
    roughness = mix(roughness, 0.26, fringeGlint * ${WET_FRINGE_GLINT_STRENGTH});
    color *= mix(1.0, mix(${WATER_BED_TRANSMITTANCE.shore.toFixed(2)}, ${WATER_BED_TRANSMITTANCE.deep.toFixed(2)}, interior), standing);
    let bedFlatten = smoothstep(${WET_BED_FLATTEN_SHARE[0]}, ${WET_BED_FLATTEN_SHARE[1]}, standing);
    color *= mix(1.0, scanToneRatio / gritTone, bedFlatten * (1.0 - ${WATER_BED_GRIT_VISIBLE.toFixed(2)}));
    let bedTone = dot(color, ${LUMINANCE});
    color = mix(vec3<f32>(bedTone), color, mix(1.0, ${WATER_BED_COLOUR_KEPT.toFixed(2)}, bedFlatten));
    roughness = mix(roughness, ${WATER_SURFACE_ROUGHNESS.toFixed(2)}, standing);
    wetCavity = 1.0 - 0.4 * wetPorosity * (1.0 - standing);
    let wetTime = frame.skyTopAndTime.w;
    let wetRipple = vec2<f32>(
      sin(wetPosition.x * 2.3 + wetPosition.z * 1.3 + wetTime * 0.5) + 0.6 * sin(wetPosition.x * 5.9 - wetPosition.z * 4.1 - wetTime * 0.8),
      sin(wetPosition.z * 2.1 - wetPosition.x * 0.9 + wetTime * 0.45) + 0.6 * sin(wetPosition.z * 6.3 + wetPosition.x * 3.7 - wetTime * 0.7),
    ) * 0.005;
    normal = normalize(mix(normal, normalize(vec3<f32>(wetRipple.x, 1.0, wetRipple.y)), standing));
  }
`;
}

function puddleWorldLightWgsl(hasWaterReflection) {
  const mirrorFlags = hasWaterReflection
    ? `  waterMirrorSharpness = select(0.0, 1.0, wetGroundFacing > 0.5);
  waterBedFresnelShare = select(0.0, 1.0, wetGroundFacing > 0.5);
  waterEdgeCover = select(0.0, smoothstep(${WET_EDGE_STRIP_FROM}, ${WET_EDGE_STRIP_TO}, wetStanding), wetGroundFacing > 0.5);
`
    : '';
  return `  if (wetGroundFacing > 0.5) {
    roughness = mix(0.5, ${WATER_SURFACE_ROUGHNESS.toFixed(2)}, smoothstep(${WATER_RIM_MIRROR_START}, 1.0, wetStanding));
  }
${mirrorFlags}`;
}

/** Extended group 0 bind group layout adding mirror texture/sampler/uniforms, puddle uniforms and optional puddle mask. */
export function createWaterMirrorFrameLayout(device, { hasPuddleMask = false } = {}) {
  const stage = gpuShaderStageFlags();
  const entries = [
    { binding: 0, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'uniform' } },
    { binding: 1, visibility: stage.FRAGMENT, texture: { sampleType: 'depth' } },
    { binding: 2, visibility: stage.FRAGMENT, sampler: { type: 'comparison' } },
    { binding: 3, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
    { binding: 4, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    { binding: 5, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
    { binding: 6, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    { binding: 7, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
    { binding: 8, visibility: stage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
    { binding: 9, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
    { binding: PROBE_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
    { binding: LOCAL_SHADOW_ATLAS_BINDING, visibility: stage.FRAGMENT, texture: { sampleType: 'depth' } },
    { binding: LOCAL_SHADOW_UNIFORM_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
    { binding: WATER_MIRROR_TEXTURE_BINDING, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
    { binding: WATER_MIRROR_SAMPLER_BINDING, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    { binding: WATER_MIRROR_UNIFORM_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
    { binding: PUDDLE_UNIFORM_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
  ];
  if (hasPuddleMask) {
    entries.push({ binding: PUDDLE_MASK_BINDING, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } });
  }
  return device.createBindGroupLayout({
    label: hasPuddleMask ? 'glaze-webgpu-puddle-mask-frame-layout' : 'glaze-webgpu-water-mirror-frame-layout',
    entries,
  });
}

/** WGSL blocks for standing-water puddles spliced into createWebGpuOpaqueShader in place of dry-road wetness. */
export function puddleShaderParts({ hasMask = false, hasWaterReflection = false } = {}) {
  return {
    header: 'diagnostic(off, derivative_uniformity);\n',
    bindings: PUDDLE_BINDINGS_WGSL + (hasMask ? PUDDLE_MASK_BINDING_WGSL : ''),
    functions: PUDDLE_FUNCTIONS_WGSL,
    footprint: PUDDLE_FOOTPRINT_WGSL,
    surface: options => puddleSurfaceWgsl({ ...options, hasMask }),
    occlusion: '  occlusion *= wetCavity;\n',
    worldLight: puddleWorldLightWgsl(hasWaterReflection),
  };
}

/** Owns the WebGPU puddle uniform buffer, keep-out cache and optional mask texture for one WebGPUGlazeRenderer. */
export class WebGpuPuddles {
  constructor(renderer) {
    this.renderer = renderer;
    this.device = renderer.device;
    this.uniformBuffer = this.device.createBuffer({
      label: 'glaze-webgpu-puddles-uniforms',
      size: PUDDLE_UNIFORM_BYTES,
      usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
    });
    this.floats = new Float32Array(PUDDLE_UNIFORM_FLOATS);
    this.partsCache = null;
    this.keepOut = { boxes: new Float32Array(KEEP_OUT_LIMIT * 4), count: 0 };
    this.groundHeight = 0;
    this.maskBounds = [-1, -1, 1, 1];
    this.maskDescriptor = null;
    this.maskUpload = null;
    this.maskTexture = null;
    this.maskViewTexture = null;
  }

  invalidateParts() {
    this.partsCache = null;
  }

  /** Updates keep-out boxes, puddle uniforms and optional mask texture for the frame; returns true if the mask view changed. */
  update(environment) {
    const renderer = this.renderer;
    const parts = renderer.sceneParts ?? renderer.fitParts ?? [];
    if (this.partsCache !== parts) {
      this.partsCache = parts;
      this.keepOut = wetnessKeepOutBoxes(parts);
      this.groundHeight = wetnessGroundHeight(parts);
      this.maskBounds = groundMaskBounds(parts);
    }
    const puddles = environment?.puddles;
    const from = puddles?.from ?? 'height';
    const fillLevel = puddleFillLevelFor(environment, renderer.lighting);
    const floats = this.floats;
    floats.fill(0);
    floats[0] = renderer.lighting.wetness;
    floats[1] = fillLevel;
    floats[2] = this.keepOut.count;
    floats[3] = this.groundHeight;
    floats[4] = this.maskBounds[0];
    floats[5] = this.maskBounds[1];
    floats[6] = this.maskBounds[2];
    floats[7] = this.maskBounds[3];
    floats[8] = PUDDLE_SOURCE_IDS[from] ?? 0;
    floats[9] = from === 'mask' && puddles?.mask !== undefined ? 1 : 0;
    floats.set(this.keepOut.boxes, 12);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, floats);

    let viewChanged = false;
    if (from === 'mask' && puddles?.mask !== undefined) {
      const descriptor = resolvePuddleMaskDescriptor(puddles.mask);
      if (descriptor !== this.maskDescriptor) {
        this.maskTexture?.destroy?.();
        const upload = uploadMaterialMapTexture(this.device, descriptor, { isNormalMap: false, maxAnisotropy: 1 });
        this.maskDescriptor = descriptor;
        this.maskUpload = upload;
        this.maskTexture = upload?.texture ?? null;
        this.maskViewTexture = upload?.texture?.createView() ?? null;
        viewChanged = true;
      }
    } else if (this.maskDescriptor !== null) {
      this.maskTexture?.destroy?.();
      this.maskDescriptor = null;
      this.maskUpload = null;
      this.maskTexture = null;
      this.maskViewTexture = null;
      viewChanged = true;
    }
    return viewChanged;
  }

  get maskView() {
    return this.maskViewTexture ?? this.renderer.whiteTexture.createView();
  }

  dispose() {
    this.uniformBuffer?.destroy?.();
    this.maskTexture?.destroy?.();
    this.uniformBuffer = null;
    this.maskTexture = null;
    this.maskViewTexture = null;
    this.maskUpload = null;
    this.maskDescriptor = null;
  }
}
