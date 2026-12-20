// What the WebGPU Glaze renderer can draw (#4357). The check is an allowlist: a renderer option, material field, part
// field or frame field that is not named here sends the scene to WebGL2 with a reason, so `auto` never drops an effect
// without a word. A field is either drawn (`drawn`), harmless to ignore (`ignored`) or refused unless its value is the
// neutral default (`reason`). Tests parse the WebGL2 renderer and fail until a new field is classified here.

import { hasCrowdSampler, canCaptureCrowd } from './flush-crowd.js';
import { frameFlushes } from './depth-layer.js';
import { isLiveGeometry } from './live-geometry.js';
import { webGpuGlassOptionRefusals, webGpuGlassRefusals } from './glaze-webgpu-glass.js';
import { heightParallaxRefusal } from './glaze-webgpu-height-map.js';
import { materialMapRefusal } from './glaze-webgpu-material-maps.js';
import { detailNormalRefusal } from './glaze-webgpu-detail-normal.js';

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
  reason: 'this texture map requires WebGL2 (#4360)',
  neutral: value => isEmpty(value) || materialMapRefusal(value) === null,
  describe: value => materialMapRefusal(value),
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
  reason: 'this reflection probe is not a well formed environment map (#4363)',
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
  samples: refuse('MSAA sample counts other than 1 and 4 require WebGL2 (#4359)', value => isEmpty(value) || value === 1 || value === 4),
  batching: IGNORED,
  memoryBudgetMiB: IGNORED,
  maximumMemoryBudgetMiB: IGNORED,
  createGpuTimer: IGNORED,
  skyOpenness: IGNORED,
  fogSkyVisibility: IGNORED,
  deferProgramLink: IGNORED,
  deferEnvironmentPrefilter: IGNORED,
  denseSamples: refuse('denseSamples (dense-scene sample cap) requires WebGL2 (#4359)', isEmpty),
  maxAnisotropy: refuse('maxAnisotropy requires WebGL2 (WebGPU uses one fixed sampler) (#4359)', isEmpty),
  lodPixelError: refuse('lodPixelError other than 1 requires WebGL2 (#4359)', value => isEmpty(value) || value === 1),
  depth: refuse('depth target readback requires WebGL2 (#4361)'),
  transparent: refuse('transparent canvas grading requires WebGL2 (#4361)'),
  benchmark: refuse('benchmark mode requires WebGL2 (#4359)'),
  // The WebGPU renderer reuses the slice fit of createCascadedShadows and draws the slices itself (src/glaze-webgpu-cascades.js).
  shadowCascades: DRAWN,
  // Planes cut the colour, shadow and object ID passes (src/glaze-webgpu-clip-planes.js).
  clipPlanes: DRAWN,
  shading: refuse('shading modes other than "full" require WebGL2 (#4359)', value => isEmpty(value) || value === 'full'),
  look: refuse('look (the look pass) requires WebGL2 (#4361)', isEmpty),
  resolveCoplanar: DRAWN,
  reversedDepth: refuse('reversedDepth requires WebGL2 (#4359)', value => isEmpty(value) || value === 'auto' || value === false),
  // The WebGPU renderer builds every pipeline with the synchronous createRenderPipeline, so no frame draws with a stand-in.
  exactFrames: IGNORED,
  // The WebGPU renderer has no pass hook yet, so any installed pass would be dropped, whatever it declares.
  passes: refuse('installed render passes require WebGL2 until the WebGPU renderer runs them (#4364)', isEmptyList),
});

export const WEBGPU_MATERIAL_RULES = Object.freeze({
  color: DRAWN,
  emissiveColor: DRAWN,
  emission: DRAWN,
  metallic: DRAWN,
  roughness: DRAWN,
  opacity: DRAWN,
  alphaCutoff: DRAWN,
  alphaMode: refuse('alphaMode requires WebGL2 unless it is opaque, mask or blend (#4363)', value => isEmpty(value) || ['opaque', 'mask', 'blend'].includes(value)),
  tag: refuse('material tags other than surface, gltf, floor, unlit and water require WebGL2 (#4363)', value => isEmpty(value) || ['surface', 'gltf', 'floor', 'unlit', 'water'].includes(value)),
  doubleSided: DRAWN,
  name: IGNORED,
  id: IGNORED,
  label: IGNORED,
  userData: IGNORED,
  extras: IGNORED,
  specular: refuse('material.specular is read only by WebGPU, so the two renderers would differ (#4359)', value => isEmpty(value) || value === 1),
  baseMap: refuse('material.baseMap is read only by WebGPU, so the two renderers would differ (#4360)'),
  map: TEXTURE_MAP,
  normalMap: TEXTURE_MAP,
  metallicRoughnessMap: TEXTURE_MAP,
  occlusionMap: TEXTURE_MAP,
  emissiveMap: TEXTURE_MAP,
  // Thin glass is drawn; checkPart refuses the transmissive parts the glass pass does not draw (src/glaze-webgpu-glass.js).
  transmission: DRAWN,
  ior: DRAWN,
  thickness: DRAWN,
  attenuationColor: DRAWN,
  attenuationDistance: DRAWN,
  glassBoundary: DRAWN,
  dielectricPriority: DRAWN,
  mediumContinues: refuse('mediumContinues (a glass cap with no back face) requires WebGL2 (#4363)', value => isEmpty(value) || value === false),
  dispersion: refuse('dispersion requires WebGL2 (#4363)', value => isEmpty(value) || value === 0),
  // The coat strength and roughness ride in the instance record (src/glaze-webgpu-surface-lobes.js). The coat textures
  // (clearcoatTexture and the others) arrive through layerMaps, which stays refused below.
  clearcoat: DRAWN,
  clearcoatRoughness: DRAWN,
  // The sheen colour and roughness ride in the instance record (src/glaze-webgpu-sheen.js). The sheen textures
  // arrive through layerMaps, which stays refused below. The old `sheen` key named no field of the material.
  sheenColor: DRAWN,
  sheenRoughness: DRAWN,
  snippet: refuse('material snippets require WebGL2 (#4363)'),
  opacityBias: refuse('opacityBias requires WebGL2 (#4363)', value => isEmpty(value) || value === 0),
  aov: refuse('aov requires WebGL2 (#4363)'),
  aovMap: refuse('aovMap requires WebGL2 (#4360)'),
  // Box mapping projects the colour, normal, metallic-roughness and emissive maps along the object axes (#4360).
  boxMapAxis: refuse('box mapping needs boxMapAxis 0, 1 or 2 (#4360)', value => isEmpty(value) || [0, 1, 2].includes(value)),
  boxMapScale: DRAWN,
  // The pattern description itself draws nothing: it is baked into the texture fields (map, normalMap, layerMaps and the others,
  // src/material-patterns.js) and box mapping, and each of those is checked on its own.
  pattern: IGNORED,
  contactFoam: refuse('contact foam needs the blended water WebGPU does not draw yet (#4364)'),
  depthTest: refuse('depthTest requires WebGL2 (#4363)', value => isEmpty(value) || value === true),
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
  caustics: refuse('water caustics require WebGL2 (#4364)'),
  // Parallax relief (src/glaze-webgpu-height-map.js): checkPart refuses the combinations WebGL2 throws on.
  heightMap: DRAWN,
  heightScale: DRAWN,
  heightFade: DRAWN,
  heightSteps: DRAWN,
  irradianceGrid: refuse('irradiance grids require WebGL2 (#4363)'),
  layerMaps: refuse('layered materials require WebGL2 (#4363)'),
  layers: refuse('layered materials require WebGL2 (#4363)'),
  lightMap: refuse('light maps require WebGL2 (#4360)'),
  lightMapScale: refuse('light maps require WebGL2 (#4360)'),
  lightMask: refuse('light masks require WebGL2 (#4360)'),
  moss: refuse('moss cover requires WebGL2 (#4363)'),
  mossColor: refuse('moss cover requires WebGL2 (#4363)'),
  normalScale: DRAWN,
  occlusionStrength: DRAWN,
  retro: refuse('retro shading requires WebGL2 (#4363)'),
  ripples: DRAWN,
  splat: refuse('splat materials require WebGL2 (#4363)'),
  subsurface: refuse('subsurface scattering requires WebGL2 (#4363)'),
  surfaceCover: refuse('surface cover requires WebGL2 (#4363)'),
  throughGlass: refuse('throughGlass requires WebGL2 (#4363)'),
  transmissionMap: refuse('transmission maps require WebGL2 (#4360)'),
  waterGlint: DRAWN,
  waterRamp: DRAWN,
  waterReflection: refuse('water reflection needs the mirror pass WebGPU does not draw yet (#4364)'),
  wear: refuse('wear requires WebGL2 (#4363)'),
  windScale: refuse('wind sway requires WebGL2 (#4363)', value => isEmpty(value) || value === 0),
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
  visible: DRAWN,
  visibility: DRAWN,
  name: IGNORED,
  id: IGNORED,
  label: IGNORED,
  userData: IGNORED,
  extras: IGNORED,
  assembly: refuse('assembly animation requires WebGL2 (#4363)'),
  clipPlanes: DRAWN,
  crowd: refuse('crowd deformation requires WebGL2 (#4363)'),
  holdout: DRAWN,
  shadowCatcher: DRAWN,
  shadowLods: DRAWN,
  shadowOnly: DRAWN,
  sortFarthest: refuse('sortFarthest requires WebGL2 (#4363)'),
  sortMeanDepth: refuse('sortMeanDepth requires WebGL2 (#4363)'),
});

// Depth of field (src/glaze-webgpu-depth-of-field.js), bloom, saturation, contrast, temperature, vignette, grain and dither are drawn by the WebGPU post chain (#4361); the rest of
// the effects are refused unless they hold their neutral value. A drawn effect needs an hdr renderer (the post pass reads the HDR target).
const EFFECT_RULES = Object.freeze({
  bloom: refuse('bloom.keepHue requires WebGL2 (#4361)', bloom => isEmpty(bloom) || !bloom.keepHue),
  ambientOcclusion: refuse('ambient occlusion requires WebGL2 (#4361)', value => isEmpty(value) || value === 0),
  ambientOcclusionRadius: refuse('ambient occlusion requires WebGL2 (#4361)', () => true),
  vignette: DRAWN,
  grain: DRAWN,
  autoExposure: refuse('auto exposure requires WebGL2 (#4361)'),
  saturation: DRAWN,
  contrast: DRAWN,
  temperature: DRAWN,
  motionBlur: refuse('motion blur requires WebGL2 (#4361)', blur => isEmpty(blur) || (!(blur.shutter > 0) && !(blur.objects > 0))),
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
});

function checkEffects(effects, hdr, reasons) {
  if (isEmpty(effects)) return;
  if (typeof effects !== 'object') {
    reasons.push('effects must be an object (#4361)');
    return;
  }
  for (const [name, value] of Object.entries(effects)) {
    const rule = EFFECT_RULES[name];
    if (rule === undefined) {
      if (!isEmpty(value)) reasons.push(`effects.${name} is not on the WebGPU allowlist, so this frame needs WebGL2 until it is classified (#4361)`);
    } else if (rule.reason && !rule.neutral(value)) {
      reasons.push(rule.reason);
    } else if (hdr === false && POST_PASS_EFFECTS[name]?.(value)) {
      reasons.push(`effects.${name} is drawn by the WebGPU post pass, which needs hdr: true (#4361)`);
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
  environment: DRAWN,
  effects: DRAWN,
  // render() draws no pass into the canvas, objectId included: read ids with await renderer.readObjectIds(frame) instead.
  pass: refuse('render passes require WebGL2; read object ids with await renderer.readObjectIds(frame) (#4364)', isEmpty),
  passDepthRange: refuse('render passes require WebGL2 (#4364)', isEmpty),
  emissionMaskPass: refuse('render passes require WebGL2 (#4364)'),
  fade: refuse('fade requires WebGL2 (#4361)', value => isEmpty(value) || value === 0),
  wind: refuse('wind requires WebGL2 (#4363)', isEmpty),
  loop: refuse('seamless loops require WebGL2 (#4363)', isEmpty),
  reflectionTarget: refuse('water reflection targets require WebGL2 (#4364)', isEmpty),
  outputFramebuffer: refuse('output framebuffers require WebGL2 (#4364)', isEmpty),
  linearOutput: refuse('linear output requires WebGL2 (#4361)'),
  monochrome: refuse('monochrome requires WebGL2 (#4361)', value => isEmpty(value) || value === 0),
  cinematic: refuse('cinematic grade requires WebGL2 (#4361)'),
  armorColor: refuse('armor shading requires WebGL2 (#4363)', isEmpty),
  armorSurface: refuse('armor shading requires WebGL2 (#4363)', isEmpty),
  inspection: refuse('inspection shading requires WebGL2 (#4363)'),
  waterRipple: DRAWN,
  rippleTime: DRAWN,
  // The thin lens fields reach the renderer through effects.depthOfField (effectsWithFStop folds fStop and focusDistance into
  // it), which both backends draw. Neither backend reads these four off the frame: the polygonal blades belong to resolveThinLens,
  // which no Glaze draw path calls, so the round blur is what WebGL2 draws too.
  apertureBlades: IGNORED,
  apertureRotation: IGNORED,
  fStop: IGNORED,
  focusDistance: IGNORED,
  volumeExplosion: refuse('volume fog requires WebGL2 (#4363)', isEmpty),
  // A timeline shot's stage background: a clear colour that replaces the sky (#4382).
  flatBackground: refuse('a flat stage background colour requires WebGL2 (#4361)', isEmpty),
  explosionProgress: refuse('explosion progress requires WebGL2 (#4363)', value => isEmpty(value) || value === 1),
  assemblyAmount: refuse('assembly animation requires WebGL2 (#4363)', value => isEmpty(value) || value === 0),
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
  sunAngularRadius: DRAWN,
  pointLights: DRAWN,
  spotLights: DRAWN,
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
  liquid: IGNORED,
  lines: IGNORED,
  clay: IGNORED,
  wind: IGNORED,
  rain: IGNORED,
  referenceImages: IGNORED,
  // Title type and a catalog image painted on a 2D canvas and laid over the frame by the WebGL2 frame compositor (#4379).
  frameOverlay: refuse('the frame overlay (title type and image) requires WebGL2 (#4361)', isEmpty),
  volumeTime: IGNORED,
  volumeShutter: IGNORED,
  explosionCenter: IGNORED,
  resolveCoplanar: DRAWN,
  look: refuse('look (the look pass) requires WebGL2 (#4361)', isEmpty),
  volumeFog: refuse('volume fog requires WebGL2 (#4363)', value => !((value?.density ?? 0) > 0)),
  localVolumes: refuse('local volumes require WebGL2 (#4363)', isEmptyList),
  // The rectangle lights draw. Their soft shadow (castShadow) and their IES profile need the local shadow atlas and the profile table.
  areaLights: refuse('area lights with castShadow or an ies profile require WebGL2 (#4362)', lights => isEmptyList(lights) || lights.every(light => light?.castShadow !== true && light?.ies === undefined)),
  // The count is read before the renderer exists, by effectiveShadowCascades, to build the shadowCascades renderer option.
  shadowCascades: IGNORED,
  keyAffects: refuse('light linking (keyAffects) requires WebGL2 (#4362)', isEmpty),
  wetness: refuse('wet surfaces (environment.wetness) require WebGL2 (#4363)', value => isEmpty(value) || value === 0),
  puddles: refuse('puddles require WebGL2 (#4363)', isEmpty),
});

function checkFields(subject, rules, kind, reasons, label) {
  if (!subject || typeof subject !== 'object') return;
  for (const [name, value] of Object.entries(subject)) {
    const rule = rules[name];
    if (rule === undefined) {
      if (!isEmpty(value)) reasons.push(`${label} "${name}" is not on the WebGPU allowlist, so ${kind} needs WebGL2 until it is classified (#4359)`);
    } else if (rule.reason && !rule.neutral(value)) {
      reasons.push(rule.describe?.(value) ?? rule.reason);
    }
  }
}

function checkEnvironment(environment, reasons) {
  checkFields(environment, WEBGPU_ENVIRONMENT_RULES, 'this environment', reasons, 'environment key');
}

// A normal map on geometry that carries glTF tangents is shaded with the supplied tangent frame in WebGL2; WebGPU builds the frame from derivatives.
function hasSuppliedTangents(part) {
  return [part.geometry, ...(part.lods ?? []).map(level => level?.geometry)].some(geometry => Boolean(geometry?.tangents));
}

const LAYERED_LIGHT_RULES = Object.freeze({ ...WEBGPU_MATERIAL_RULES, alphaMode: DRAWN, throughGlass: DRAWN });

const SAMPLED_PART_RULES = Object.freeze({ ...WEBGPU_PART_RULES, crowd: DRAWN });

function sampledCrowd(part) {
  return (hasCrowdSampler(part) || canCaptureCrowd(part)) && !part.skin && !part.morph && !part.lods?.length;
}

function checkPart(part, reasons, mode) {
  if (isLiveGeometry(part?.geometry) && part?.material?.tag !== 'water') reasons.push('live vertex and index updates require WebGL2 (#4364)');
  if ((part?.material?.normalMap || part?.material?.detailNormalMap) && hasSuppliedTangents(part)) reasons.push('normal maps on geometry with glTF tangents require WebGL2 (#4360)');
  // Water blended over the scene refracts what lies behind it and reads the opaque frame; WebGPU draws only opaque water (#4364).
  if (part?.material?.tag === 'water' && part.material.alphaMode === 'blend') reasons.push('blended (refractive) water requires WebGL2 (#4364)');
  if (part?.geometry?.vertexOpacity) reasons.push('glTF vertex alpha (geometry.vertexOpacity) requires WebGL2 (#4364)');
  // The WebGPU shadow and blend passes read texture alpha through UVs, so a box-mapped colour map's alpha would differ.
  if (part?.material?.boxMapScale > 0 && ['mask', 'blend'].includes(part.material.alphaMode)) reasons.push('box mapping with alphaMode mask or blend requires WebGL2 (#4360)');
  const heightReason = heightParallaxRefusal(part?.material);
  if (heightReason) reasons.push(heightReason);
  const detailReason = detailNormalRefusal(part?.material);
  if (detailReason) reasons.push(detailReason);
  reasons.push(...webGpuGlassRefusals(part, Boolean(mode)));
  checkFields(part, mode && part?.crowd && sampledCrowd(part) ? SAMPLED_PART_RULES : WEBGPU_PART_RULES, 'this part', reasons, 'part field');
  // The layer pipeline implements additive light, including explicit through-glass lights.
  const rules = mode && part?.material?.alphaMode === 'add' ? LAYERED_LIGHT_RULES : WEBGPU_MATERIAL_RULES;
  checkFields(part?.material, rules, 'this material', reasons, 'material field');
}

// The synchronous WebGPU frame records all passes up front. A triangle can contribute at
// most one fragment per sample. Larger accurate scenes use WebGL2's coverage readback.
export function webGpuDepthRefusal(parts, mode) {
  if (!mode) return null;
  let triangles = 0;
  for (const part of parts) {
    if ((part?.skin && !part.skin.jointMatrices) || (part?.morph && !part.morph.weights) || (part?.crowd && !sampledCrowd(part)) || part?.assembly) return 'deformed depth modes require WebGL2 (#4378)';
    const material = part?.material;
    if (material?.transmission > 0 || material?.alphaMode === 'blend' || material?.alphaMode === 'add') {
      triangles += (part.geometry?.indices?.length ?? 0) / 3;
    }
  }
  if (mode === 'accurate' && triangles > 262144) return 'accurate depth above 262144 translucent triangles requires WebGL2 (#4378)';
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
  const mode = frameFlushes.get(parts)?.mode ?? options?.resolveCoplanar?.mode;
  const depthReason = webGpuDepthRefusal(parts, mode);
  if (depthReason) reasons.push(depthReason);
  if (!mode && ['accurate', 'realtime'].includes(options?.environment?.resolveCoplanar)) reasons.push('unregistered depth modes require WebGL2 (#4378)');
  checkFields(options, WEBGPU_OPTION_RULES, 'this option', reasons, 'renderer option');
  checkEnvironment(options?.environment, reasons);
  reasons.push(...webGpuGlassOptionRefusals(parts, options ?? {}, Boolean(mode)));
  for (const part of parts) checkPart(part, reasons, mode);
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
  checkEffects(frame.effects, options?.hdr, reasons);
  checkEnvironment(frame.environment, reasons);
  return verdict(reasons);
}
