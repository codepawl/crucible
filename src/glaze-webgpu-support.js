import { supportsLightProfile } from './glaze-webgpu-light-profiles.js';
// What the WebGPU Glaze renderer can draw (#4357). The check is an allowlist: a renderer option, material field, part
// field or frame field that is not named here sends the scene to WebGL2 with a reason, so `auto` never drops an effect
// without a word. A field is either drawn (`drawn`), harmless to ignore (`ignored`) or refused unless its value is the
// neutral default (`reason`). Tests parse the WebGL2 renderer and fail until a new field is classified here.

import { WEAR_LIMITS } from './material-wear.js';
import { hasCrowdSampler, canCaptureCrowd } from './flush-crowd.js';
import { frameFlushes } from './depth-layer.js';
import { isWebGpuGlass, webGpuGlassOptionRefusals, webGpuGlassRefusals } from './glaze-webgpu-glass.js';
import { heightParallaxRefusal } from './glaze-webgpu-height-map.js';
import { materialMapRefusal } from './glaze-webgpu-material-maps.js';
import { detailNormalRefusal } from './glaze-webgpu-detail-normal.js';
import { lightMapRefusal } from './glaze-webgpu-light-map.js';
import { vertexColorRefusal } from './glaze-webgpu-vertex-colors.js';
import { webGpuTranslucentRefusals, webGpuTranslucentSceneRefusals } from './glaze-webgpu-translucent.js';
import { webGpuSubsurfaceOptionRefusals } from './glaze-webgpu-subsurface.js';
import { assemblyRefusal, isValidAssembly, isValidRetro } from './glaze-webgpu-tags.js';
import { layersRefusal } from './glaze-webgpu-layers.js';
import { splatRefusal } from './glaze-webgpu-splat-support.js';
import { surfaceCoverRefusal } from './glaze-webgpu-surface-cover.js';
import { irradianceGridRefusal } from './glaze-webgpu-irradiance-grid.js';
import { isValidLoop, isValidWindNumber } from './glaze-webgpu-foliage.js';
import { materialSnippetRefusal } from './glaze-webgpu-snippet-support.js';
import { supportsWebGpuPasses } from './glaze-webgpu-installed-passes.js';
import { sharedWebGpuDevice } from './webgpu-device.js';

const isEmpty = value => value === undefined || value === null;
const isOff = value => isEmpty(value) || value === false;
const isEmptyList = value => isEmpty(value) || (Array.isArray(value) && value.length === 0);

const DRAWN = Object.freeze({ drawn: true });
const IGNORED = Object.freeze({ ignored: true });

function refuse(reason, neutral = isOff) {
  return Object.freeze({ reason, neutral });
}

// A texture map is drawn when its descriptor holds only what the WebGPU upload reproduces (#4360); the reason names the first thing it cannot.
const TEXTURE_MAP = Object.freeze({
  reason: 'this texture map requires WebGL2 (WebGPU limit)',
  neutral: (value, maxAnisotropy, secondUv, deviceFeatures) => materialMapRefusal(value, maxAnisotropy, secondUv, deviceFeatures) === null,
  describe: materialMapRefusal,
});

// A reflection probe is drawn when it is a well formed environment map the prefilter can read (#4363); anything else stays on WebGL2.
function reflectionProbeIsDrawable(value) {
  if (isEmpty(value)) return true;
  const isSize = size => Number.isInteger(size) && size > 0;
  if (value.kind !== 'environment-map' || !isSize(value.width) || !isSize(value.height)) return false;
  if (value.channels !== 3 && value.channels !== 4) return false;
  return value.data instanceof Float32Array && value.data.length >= value.width * value.height * value.channels;
}

const REFLECTION_PROBE = Object.freeze({
  reason: 'this reflection probe is not a well formed environment map (WebGPU limit)',
  neutral: reflectionProbeIsDrawable,
});

export const WEBGPU_OPTION_RULES =Object.freeze({
  world: DRAWN,
  ground: DRAWN,
  hdr: DRAWN,
  compactColor: DRAWN,
  culling: DRAWN,
  environment: DRAWN,
  shadowBounds: DRAWN,
  background: DRAWN,
  viewTransform: DRAWN,
  pixelRatio: DRAWN,
  gpuTimestamps: DRAWN,
  samples: refuse('MSAA sample counts other than 1 and 4 require WebGL2 (WebGPU limit)', value => isEmpty(value) || value === 1 || value === 4),
  batching: IGNORED,
  memoryBudgetMiB: IGNORED,
  maximumMemoryBudgetMiB: IGNORED,
  createGpuTimer: IGNORED,
  skyOpenness: DRAWN,
  fogSkyVisibility: DRAWN,
  deferProgramLink: IGNORED,
  deferEnvironmentPrefilter: IGNORED,
  denseSamples: refuse('denseSamples other than 1 or 4 requires WebGL2 (WebGPU limit)', value => isEmpty(value) || value === 1 || value === 4),
  maxAnisotropy: refuse('maxAnisotropy must be a whole number from 1 to 16 (WebGPU limit)', value => value === undefined || (Number.isInteger(value) && value >= 1 && value <= 16)),
  lodPixelError: DRAWN,
  depth: DRAWN,
  transparent: DRAWN,
  benchmark: DRAWN,
  // The WebGPU renderer reuses the slice fit of createCascadedShadows and draws the slices itself (src/glaze-webgpu-cascades.js).
  shadowCascades: DRAWN,
  // Planes cut the colour, shadow and object ID passes (src/glaze-webgpu-clip-planes.js).
  clipPlanes: DRAWN,
  shading: refuse('WebGPU shading must be full or light (WebGPU limit)', value => isEmpty(value) || value === 'full' || value === 'light'),
  look: DRAWN,
  resolveCoplanar: DRAWN,
  reversedDepth: DRAWN,
  // The WebGPU renderer builds every pipeline with the synchronous createRenderPipeline, so no frame draws with a stand-in.
  exactFrames: IGNORED,
  // Passes that declare `backends` including `'webgpu'` run through WebGPUGlazeRenderer (#4364); undeclared or WebGL2-only passes stay on WebGL2.
  passes: refuse('installed render passes require WebGL2 unless each pass declares backends including "webgpu" (WebGL2 only)', supportsWebGpuPasses),
});

export const WEBGPU_MATERIAL_RULES = Object.freeze({
  color: DRAWN,
  emissiveColor: DRAWN,
  emission: DRAWN,
  metallic: DRAWN,
  roughness: DRAWN,
  opacity: DRAWN,
  alphaCutoff: DRAWN,
  // Blended and additive parts draw in WebGL2's order and blend state (src/glaze-webgpu-translucent.js).
  alphaMode: refuse('alphaMode requires WebGL2 unless it is opaque, mask, blend or add (WebGPU limit)', value => isEmpty(value) || ['opaque', 'mask', 'blend', 'add'].includes(value)),
  tag: refuse('material tags other than surface, gltf, floor, unlit, terrain, water, armor, hair, fire, smoke, foliage, grass, impostor, liquid and foam require WebGL2 (WebGPU limit)', value => isEmpty(value) || ['surface', 'gltf', 'floor', 'unlit', 'terrain', 'water', 'armor', 'hair', 'fire', 'smoke', 'foliage', 'grass', 'impostor', 'liquid', 'foam'].includes(value)),
  doubleSided: DRAWN,
  name: IGNORED,
  id: IGNORED,
  label: IGNORED,
  userData: IGNORED,
  extras: IGNORED,
  specular: DRAWN,
  specularColor: DRAWN,
  baseMap: refuse('material.baseMap is read only by WebGPU, so the two renderers would differ (WebGPU limit)'),
  map: TEXTURE_MAP,
  normalMap: TEXTURE_MAP,
  metallicRoughnessMap: TEXTURE_MAP,
  occlusionMap: TEXTURE_MAP,
  emissiveMap: TEXTURE_MAP,
  // Transmissive glass, liquid and foam draw in the WebGPU glass/liquid pass (src/glaze-webgpu-glass-pass.js, #4363).
  transmission: DRAWN,
  ior: DRAWN,
  thickness: DRAWN,
  attenuationColor: DRAWN,
  attenuationDistance: DRAWN,
  glassBoundary: DRAWN,
  dielectricPriority: DRAWN,
  mediumContinues: DRAWN,
  // WebGL2 validates dispersion in material-layers.js and does not read it in GLSL (agent-scene-capabilities.js).
  dispersion: IGNORED,
  // The coat strength and roughness ride in the instance record (src/glaze-webgpu-surface-lobes.js).
  clearcoat: DRAWN,
  clearcoatRoughness: DRAWN,
  // The sheen colour and roughness ride in the instance record (src/glaze-webgpu-sheen.js).
  sheenColor: DRAWN,
  sheenRoughness: DRAWN,
  // Anisotropy, iridescence, emissionFresnel, emissionMask, softEdge and layerMaps (src/glaze-webgpu-layers.js).
  anisotropy: DRAWN,
  anisotropyRotation: DRAWN,
  iridescence: DRAWN,
  iridescenceIor: DRAWN,
  iridescenceThickness: DRAWN,
  emissionFresnel: DRAWN,
  emissionMask: DRAWN,
  softEdge: DRAWN,
  snippet: DRAWN,
  opacityBias: DRAWN,
  // Auxiliary pass value and texture bound during the `aov` pass (src/glaze-webgpu-passes.js, #4364).
  aov: DRAWN,
  aovMap: DRAWN,
  // Box mapping projects the colour, normal, metallic-roughness and emissive maps along the object axes (#4360).
  boxMapAxis: refuse('box mapping needs boxMapAxis 0, 1 or 2 (WebGPU limit)', value => isEmpty(value) || [0, 1, 2].includes(value)),
  boxMapScale: DRAWN,
  // The pattern description itself draws nothing: it is baked into the texture fields (map, normalMap, layerMaps and the others,
  // src/material-patterns.js) and box mapping, and each of those is checked on its own.
  pattern: IGNORED,
  // Contact foam on blended water reads the resolved opaque scene (src/glaze-webgpu-water.js, #4364).
  contactFoam: DRAWN,
  depthTest: refuse('depthTest must be true or false (WebGPU limit)', value => isEmpty(value) || typeof value === 'boolean'),
  detailNormalMap: DRAWN,
  detailNormalScale: DRAWN,
  detailRoughnessStrength: DRAWN,
  detailUvScale: DRAWN,
  environmentProbe: REFLECTION_PROBE,
  // Opaque water is drawn (src/glaze-webgpu-water.js, #4364). Its fields act on the water tag only, as in the WebGL2 shader.
  foamColor: DRAWN,
  foamEdge: DRAWN,
  foamVeins: DRAWN,
  foamWidth: DRAWN,
  waterPreset: DRAWN,
  absorption: DRAWN,
  turbidity: DRAWN,
  caustics: DRAWN,
  // Parallax relief (src/glaze-webgpu-height-map.js): checkPart refuses the combinations WebGL2 throws on.
  heightMap: DRAWN,
  heightScale: DRAWN,
  heightFade: DRAWN,
  heightSteps: DRAWN,
  irradianceGrid: DRAWN,
  layerMaps: DRAWN,
  layers: DRAWN,
  // A baked light map (src/glaze-webgpu-light-map.js): checkPart refuses the geometry and values WebGL2 throws on.
  lightMap: TEXTURE_MAP,
  lightMapScale: DRAWN,
  // Light linking (src/glaze-webgpu-light-links.js): the lit shader tests the mask bit of the sun and of every point, spot and area light.
  lightMask: DRAWN,
  moss: DRAWN,
  mossColor: DRAWN,
  normalScale: DRAWN,
  occlusionStrength: DRAWN,
  retro: refuse('retro shading requires a valid { vertexSnap, affineUV } object (WebGPU limit)', value => isEmpty(value) || isValidRetro(value)),
  ripples: DRAWN,
  splat: DRAWN,
  subsurface: DRAWN,
  surfaceCover: DRAWN,
  throughGlass: DRAWN,
  // Bound during the `transmission` render pass (src/glaze-webgpu-passes.js, #4364).
  transmissionMap: DRAWN,
  waterGlint: DRAWN,
  waterRamp: DRAWN,
  // Planar water reflection mirror pass (src/glaze-webgpu-water-reflection.js, #4364).
  waterReflection: DRAWN,
  wear: DRAWN,
  windScale: refuse('windScale requires a finite number (WebGPU limit)', value => isEmpty(value) || isValidWindNumber(value)),
});

export const WEBGPU_PART_RULES = Object.freeze({
  geometry: DRAWN,
  depthLayer: DRAWN,
  decal: DRAWN,
  matrix: DRAWN,
  material: DRAWN,
  castShadow: DRAWN,
  receiveShadow: DRAWN,
  lods: DRAWN,
  morph: DRAWN,
  skin: DRAWN,
  opacityScale: DRAWN,
  // Placement owner for picking, overlays and exports. Both backends draw the same part regardless of its owner.
  group: IGNORED,
  visible: DRAWN,
  visibility: DRAWN,
  name: IGNORED,
  id: IGNORED,
  label: IGNORED,
  userData: IGNORED,
  extras: IGNORED,
  assembly: refuse('assembly needs finite offset and detailOffset vectors (WebGPU limit)', value => isEmpty(value) || isValidAssembly(value)),
  blend: DRAWN,
  clipPlanes: DRAWN,
  crowd: DRAWN,
  holdout: DRAWN,
  shadowCatcher: DRAWN,
  shadowLods: DRAWN,
  shadowOnly: DRAWN,
});

// Depth of field (src/glaze-webgpu-depth-of-field.js), camera motion blur (src/glaze-webgpu-motion-blur.js), ambient occlusion (src/glaze-webgpu-ambient-occlusion.js), bloom, saturation, contrast, temperature, vignette, grain and dither are drawn by the WebGPU post chain (#4361); the rest of
// the effects are refused unless they hold their neutral value. A drawn effect needs an hdr renderer (the post pass reads the HDR target).
const EFFECT_RULES = Object.freeze({
  bloom: DRAWN,
  ambientOcclusion: DRAWN,
  ambientOcclusionRadius: DRAWN,
  vignette: DRAWN,
  grain: DRAWN,
  autoExposure: DRAWN,
  saturation: DRAWN,
  contrast: DRAWN,
  temperature: DRAWN,
  // Camera and per-object motion blur (src/glaze-webgpu-motion-blur.js, #4361, #4364).
  motionBlur: DRAWN,
  depthOfField: DRAWN,
  dither: DRAWN,
  // Callers copy effects.exposure to frame.exposure, which both renderers draw; the copy inside effects is not read.
  exposure: DRAWN,
});

export const WEBGPU_EFFECT_NAMES = Object.freeze(Object.keys(EFFECT_RULES));

const POST_PASS_EFFECTS = Object.freeze({
  bloom: bloom => bloom?.strength > 0,
  vignette: value => value !== undefined && value !== 0,
  grain: value => value !== undefined && value !== 0,
  saturation: value => value !== undefined && value !== 1,
  contrast: value => value !== undefined && value !== 1,
  temperature: value => value !== undefined && value !== 0,
  dither: value => value === true,
  depthOfField: blur => blur?.blur > 0,
  motionBlur: blur => blur?.shutter > 0,
  autoExposure: value => value !== undefined,
  ambientOcclusion: value => value > 0,
});

function checkEffects(effects, hdr, reasons) {
  if (isEmpty(effects)) return;
  if (typeof effects !== 'object') {
    reasons.push('effects must be an object (WebGPU limit)');
    return;
  }
  for (const [name, value] of Object.entries(effects)) {
    const rule = EFFECT_RULES[name];
    if (rule === undefined) {
      if (!isEmpty(value)) reasons.push(`effects.${name} is not on the WebGPU allowlist, so this frame needs WebGL2 until it is classified (WebGPU limit)`);
    } else if (rule.reason && !rule.neutral(value)) {
      reasons.push(rule.reason);
    } else if (hdr === false && POST_PASS_EFFECTS[name]?.(value)) {
      reasons.push(`effects.${name} is drawn by the WebGPU post pass, which needs hdr: true (WebGPU limit)`);
    }
  }
}

export const WEBGPU_FRAME_RULES = Object.freeze({
  eye: DRAWN,
  target: DRAWN,
  up: DRAWN,
  projection: DRAWN,
  fov: DRAWN,
  focalLength: DRAWN,
  sensorWidth: DRAWN,
  near: DRAWN,
  far: DRAWN,
  shift: DRAWN,
  frameFit: DRAWN,
  orthographicHeight: DRAWN,
  orthoScale: DRAWN,
  exposure: DRAWN,
  time: DRAWN,
  passTime: DRAWN,
  // The camera at the start of the shutter interval, which the motion blur and velocity passes compare with.
  previousCamera: DRAWN,
  previousViewProjection: DRAWN,
  previousMatrices: DRAWN,
  // Per-object motion deltas for object motion blur and the velocity pass (src/glaze-webgpu-motion-blur.js, #4364).
  objectMotion: DRAWN,
  environment: DRAWN,
  effects: DRAWN,
  // Built-in render passes (src/glaze-webgpu-passes.js, #4364).
  pass: DRAWN,
  passDepthRange: DRAWN,
  passFloat: DRAWN,
  emissionMaskPass: DRAWN,
  fade: DRAWN,
  wind: refuse('wind requires a finite number (WebGPU limit)', value => isEmpty(value) || isValidWindNumber(value)),
  loop: refuse('frame.loop requires a valid { seconds, effects } object (WebGPU limit)', value => isEmpty(value) || isValidLoop(value)),
  // Planar water reflection target drawn by attachWaterReflection (src/glaze-webgpu-water-reflection.js, #4364).
  reflectionTarget: DRAWN,
  outputFramebuffer: refuse('output framebuffers require WebGL2 (WebGL2 only)', isEmpty),
  linearOutput: DRAWN,
  monochrome: DRAWN,
  cinematic: DRAWN,
  armorColor: DRAWN,
  armorSurface: DRAWN,
  inspection: DRAWN,
  waterRipple: DRAWN,
  rippleTime: DRAWN,
  // The thin lens fields reach the renderer through effects.depthOfField (effectsWithFStop folds fStop and focusDistance into
  // it), which both backends draw. Neither backend reads these four off the frame: the polygonal blades belong to resolveThinLens,
  // which no Glaze draw path calls, so the round blur is what WebGL2 draws too.
  apertureBlades: IGNORED,
  apertureRotation: IGNORED,
  fStop: IGNORED,
  focusDistance: IGNORED,
  volumeExplosion: DRAWN,
  // A timeline shot's stage background: a clear colour that replaces the sky (#4382).
  flatBackground: DRAWN,
  explosionProgress: DRAWN,
  assemblyAmount: DRAWN,
  liquid: DRAWN,
  lines: DRAWN,
  rain: DRAWN,
});

// Every environment key the WebGL2 renderer, src/lighting.js and the recipe resolver (ENVIRONMENT_FIELDS) read. Drawn keys
// reach the frame uniforms. Ignored keys are resolved into the environment map, lights, parts or frame fields before the renderer
// sees the environment, and those are classified on their own tables. Refused keys need a WebGL2-only effect.
export const WEBGPU_ENVIRONMENT_RULES = Object.freeze({
  map: DRAWN,
  world: DRAWN,
  ground: DRAWN,
  lightDirection: DRAWN,
  keyColor: DRAWN,
  keyIntensity: DRAWN,
  fillIntensity: DRAWN,
  fillColor: DRAWN,
  ambientIntensity: DRAWN,
  ambientColor: DRAWN,
  ambientMix: DRAWN,
  environmentDiffuseScale: DRAWN,
  specularAntiAliasing: DRAWN,
  daylight: DRAWN,
  skyTop: DRAWN,
  skyBottom: DRAWN,
  fogColor: DRAWN,
  fogDensity: DRAWN,
  fogStart: DRAWN,
  fogUnlit: DRAWN,
  sunAngularRadius: DRAWN,
  // Only spots and area lights have an emission axis for an IES profile; local shadows draw from the WebGPU atlas.
  pointLights: refuse('point lights with an ies profile require WebGL2 (WebGPU limit)', lights => isEmptyList(lights) || lights.every(light => light?.ies === undefined)),
  spotLights: refuse('spot lights with an invalid ies profile require WebGL2 (WebGPU limit)', lights => isEmptyList(lights) || lights.every(supportsLightProfile)),
  viewTransform: DRAWN,
  setup: IGNORED,
  hdri: IGNORED,
  reflectionHdri: IGNORED,
  keyFromHdri: IGNORED,
  environmentIntensity: IGNORED,
  environmentRotation: IGNORED,
  skybox: IGNORED,
  sky: IGNORED,
  sunBounce: IGNORED,
  objectReflections: IGNORED,
  floorSkyTrace: IGNORED,
  liquid: DRAWN,
  lines: IGNORED,
  clay: IGNORED,
  wind: IGNORED,
  // Camera-local rain streaks, ground splashes and paired wetness draw on WebGPU (src/glaze-webgpu-rain.js).
  rain: DRAWN,
  referenceImages: IGNORED,
  // Title type and a catalog image painted on a 2D canvas and composited over the finished frame by the preview (src/glaze-webgpu-overlay.js).
  frameOverlay: IGNORED,
  volumeTime: DRAWN,
  volumeShutter: DRAWN,
  explosionCenter: IGNORED,
  resolveCoplanar: DRAWN,
  look: DRAWN,
  volumeFog: DRAWN,
  localVolumes: DRAWN,
  areaLights: refuse('area lights with an invalid ies profile require WebGL2 (WebGPU limit)', lights => isEmptyList(lights) || lights.every(supportsLightProfile)),
  // The count is read before the renderer exists, by effectiveShadowCascades, to build the shadowCascades renderer option.
  shadowCascades: IGNORED,
  // The agent scene turns keyAffects and each light's `affects` into material.lightMask before the renderer sees the parts; WebGL2 reads no more.
  keyAffects: IGNORED,
  // Wet ground and standing-water puddles draw on WebGPU (src/glaze-webgpu-wetness-wgsl.js, src/glaze-webgpu-puddles.js, #4363, #4364).
  wetness: DRAWN,
  puddles: DRAWN,
});

function checkFields(subject, rules, kind, reasons, label, maxAnisotropy, secondUv, deviceFeatures) {
  if (!subject || typeof subject !== 'object') return;
  for (const [name, value] of Object.entries(subject)) {
    const rule = rules[name];
    if (rule === undefined) {
      if (!isEmpty(value)) reasons.push(`${label} "${name}" is not on the WebGPU allowlist, so ${kind} needs WebGL2 until it is classified (WebGPU limit)`);
    } else if (rule.reason && !rule.neutral(value, maxAnisotropy, secondUv, deviceFeatures)) {
      reasons.push(rule.describe?.(value, maxAnisotropy, secondUv, deviceFeatures) ?? rule.reason);
    }
  }
}

function checkEnvironment(environment, reasons) {
  checkFields(environment, WEBGPU_ENVIRONMENT_RULES, 'this environment', reasons, 'environment key');
}

function hasSecondUv(geometry) {
  return Boolean(geometry?.lightUvs?.length) && geometry.lightUvs.length === geometry.positions?.length / 3 * 2;
}

// Water uses the same vertex slot for sky visibility. Parallax shifts UV0 only.
function canReadSecondUv(part) {
  const material = part?.material;
  if (material?.tag === 'water' || material?.heightMap || material?.boxMapScale) return false;
  if (part?.shadowLods && material?.map?.uvChannel === 1) return false;
  return hasSecondUv(part?.geometry) && !part.lods?.some(level => !hasSecondUv(level?.geometry));
}

function groundDetailRefusal(material) {
  if (!material) return null;
  const { tag, moss, mossColor } = material;
  if (moss !== undefined && !(Number.isFinite(moss) && moss >= 0 && moss <= 1)) {
    return 'moss needs an amount from zero to one';
  }
  if (mossColor !== undefined && !(Array.isArray(mossColor) && mossColor.length === 3 && mossColor.every(Number.isFinite))) {
    return 'mossColor needs three finite RGB numbers';
  }
  if (tag === 'terrain' && (material.normalMap || material.metallicRoughnessMap || material.occlusionMap || material.emissiveMap)) {
    return 'terrain accepts only a base map among the PBR texture maps';
  }
  if (isWebGpuGlass(material) && (tag === 'terrain' || moss > 0)) return 'terrain or moss with transmission needs the glass shader to support ground detail';
  if (moss > 0 && ['floor', 'terrain', 'water'].includes(tag)) return 'moss needs a standard PBR material';
  return null;
}

// Scene construction supplies normalized wear (material-wear.js), including defaults for both layers.
function readyWearLayer(layer, mask) {
  const unit = value => Number.isFinite(value) && value >= 0 && value <= 1;
  const [minimum, maximum] = WEAR_LIMITS.softness;
  return Array.isArray(layer?.color) && layer.color.length === 3 && layer.color.every(unit)
    && unit(layer.roughness) && unit(mask.threshold) && Number.isFinite(mask.softness) && mask.softness >= minimum && mask.softness <= maximum;
}

function wearRefusal(part) {
  const material = part?.material;
  const wear = material?.wear;
  if (!wear) return null;
  if (isWebGpuGlass(material) || material.tag === 'water') return 'wear needs a material without water or transmission';
  if (!readyWearLayer(wear.metal, wear) || !Number.isFinite(wear.metal.metallic) || wear.metal.metallic < 0 || wear.metal.metallic > 1) {
    return 'wear needs normalized metal and mask settings';
  }
  if (wear.dirt && !readyWearLayer(wear.dirt, wear.dirt)) return 'wear needs normalized dirt and mask settings';
  const geometries = [part.geometry, ...(part.lods ?? []).map(level => level?.geometry)];
  for (const geometry of geometries) {
    if (!geometry?.surfaceMasks || geometry.surfaceMasks.length * 3 !== geometry.positions?.length) return 'wear needs one packed surface mask per vertex';
    if (geometry.skyVisibility) return 'wear needs geometry without a sky bake';
  }
  return null;
}

const LAYERED_LIGHT_RULES = Object.freeze({ ...WEBGPU_MATERIAL_RULES, alphaMode: DRAWN, throughGlass: DRAWN });

function sampledCrowd(part) {
  return (hasCrowdSampler(part) || canCaptureCrowd(part)) && !part.skin && !part.morph && !part.lods?.length && !part.shadowLods?.length;
}

function crowdRefusal(part) {
  if (!part?.crowd) return null;
  if (part.skin || part.morph || part.lods?.length || part.shadowLods?.length) {
    return 'crowd deformation with skin, morph or lods needs a plain crowd mesh';
  }
  return sampledCrowd(part) ? null : 'crowd deformation needs a valid joint palette or sampler';
}

function pushLimitReason(reasons, reason) {
  if (reason) reasons.push(reason.endsWith(')') ? reason : `${reason} (WebGPU limit)`);
}

function checkPart(part, reasons, mode, maxAnisotropy, deviceFeatures) {
  pushLimitReason(reasons, wearRefusal(part));
  pushLimitReason(reasons, groundDetailRefusal(part?.material));
  const heightReason = heightParallaxRefusal(part?.material, maxAnisotropy, deviceFeatures);
  if (heightReason) reasons.push(heightReason);
  const secondUv = canReadSecondUv(part);
  const detailReason = detailNormalRefusal(part?.material, maxAnisotropy, secondUv, deviceFeatures);
  if (detailReason) reasons.push(detailReason);
  const lightMapReason = lightMapRefusal(part, maxAnisotropy, deviceFeatures);
  if (lightMapReason) reasons.push(lightMapReason);
  const vertexColorReason = vertexColorRefusal(part);
  if (vertexColorReason) reasons.push(vertexColorReason);
  const assemblyReason = assemblyRefusal(part);
  if (assemblyReason) reasons.push(assemblyReason);
  pushLimitReason(reasons, surfaceCoverRefusal(part));
  pushLimitReason(reasons, layersRefusal(part, maxAnisotropy, secondUv, deviceFeatures));
  pushLimitReason(reasons, splatRefusal(part, maxAnisotropy, deviceFeatures));
  pushLimitReason(reasons, irradianceGridRefusal(part));
  pushLimitReason(reasons, materialSnippetRefusal(part));
  pushLimitReason(reasons, crowdRefusal(part));
  reasons.push(...webGpuGlassRefusals(part, Boolean(mode)), ...webGpuTranslucentRefusals(part));
  checkFields(part, WEBGPU_PART_RULES, 'this part', reasons, 'part field');
  // The layer pipeline implements additive light, including explicit through-glass lights.
  const rules = mode && part?.material?.alphaMode === 'add' ? LAYERED_LIGHT_RULES : WEBGPU_MATERIAL_RULES;
  checkFields(part?.material, rules, 'this material', reasons, 'material field', maxAnisotropy, secondUv, deviceFeatures);
}

function requestedDepthMode(parts, options) {
  const registered = frameFlushes.get(parts)?.mode;
  if (registered || options?.resolveCoplanar !== undefined) return registered ?? options.resolveCoplanar?.mode;
  const mode = options?.environment?.resolveCoplanar;
  return mode === 'accurate' || mode === 'realtime' ? mode : undefined;
}

export async function withDepthMode(parts, options) {
  const mode = requestedDepthMode(parts, options);
  if (!mode || frameFlushes.get(parts)?.mode || options.resolveCoplanar !== undefined) return options;
  const { coplanarMode } = await import('./flush-mode.js');
  return { ...options, resolveCoplanar: coplanarMode(mode) };
}

// The synchronous WebGPU frame records all passes up front. A triangle can contribute at
// most one fragment per sample. Larger accurate scenes use WebGL2's coverage readback.
export function webGpuDepthRefusal(parts, mode) {
  if (!mode) return null;
  let triangles = 0;
  for (const part of parts) {
    const material = part?.material;
    if (material?.transmission > 0 || material?.alphaMode === 'blend' || material?.alphaMode === 'add') {
      triangles += (part.geometry?.indices?.length ?? 0) / 3;
    }
  }
  if (mode === 'accurate' && triangles > 262144) return 'accurate depth above 262144 translucent triangles requires WebGL2 (WebGPU limit)';
  return null;
}

function verdict(reasons) {
  const unique = [...new Set(reasons)];
  return { supported: unique.length === 0, reasons: unique, reason: unique[0] ?? null };
}

/**
 * Reports whether the WebGPU renderer draws `parts` and renderer `options` exactly as WebGL2 would. Returns
 * `{ supported, reasons, reason }`; `reasons` lists every cause and `reason` is the first one (or null).
 */
export function supportsWebGpuGlazeScene(parts, options = {}) {
  if (!Array.isArray(parts)) return verdict(['parts must be an array']);
  const reasons = [];
  const mode = requestedDepthMode(parts, options);
  const depthReason = webGpuDepthRefusal(parts, mode);
  if (depthReason) reasons.push(depthReason);
  checkFields(options, WEBGPU_OPTION_RULES, 'this option', reasons, 'renderer option');
  checkEnvironment(options?.environment, reasons);
  if (!options?.benchmark && options?.hdr === false && (options?.look || options?.environment?.look || (options?.environment?.volumeFog?.density ?? 0) > 0 || options?.environment?.localVolumes?.length > 0)) {
    reasons.push('look, volumeFog and localVolumes use the WebGPU post pass, which needs hdr: true (WebGPU limit)');
  }
  reasons.push(...webGpuGlassOptionRefusals(parts, options ?? {}, Boolean(mode)));
  if (!mode) reasons.push(...webGpuTranslucentSceneRefusals(parts));
  const deviceFeatures = sharedWebGpuDevice()?.device?.features ?? null;
  for (const part of parts) checkPart(part, reasons, mode, options?.maxAnisotropy, deviceFeatures);
  reasons.push(...webGpuSubsurfaceOptionRefusals(parts, options ?? {}));
  return verdict(reasons);
}

/**
 * Same verdict for one frame description: a frame field the WebGPU renderer does not read is refused, not dropped.
 * Pass the renderer options as `options` and a frame with post effects on a renderer without `hdr` is refused too.
 */
export function supportsWebGpuGlazeFrame(frame, options = {}) {
  if (!frame || typeof frame !== 'object') return verdict(['frame must be an object']);
  const reasons = [];
  checkFields(frame, WEBGPU_FRAME_RULES, 'this frame field', reasons, 'frame field');
  if (options?.hdr === false && (frame.fade || frame.monochrome || frame.cinematic || frame.linearOutput || frame.volumeExplosion || frame.environment?.look || (frame.environment?.volumeFog?.density ?? 0) > 0 || frame.environment?.localVolumes?.length > 0)) {
    reasons.push('fade, monochrome, cinematic, linearOutput, volumeExplosion, volumeFog, localVolumes and look use the WebGPU post pass, which needs hdr: true (WebGPU limit)');
  }
  checkEffects(frame.effects, options?.hdr, reasons);
  checkEnvironment(frame.environment, reasons);
  return verdict(reasons);
}
