import { groundMaskBounds, registerMaskFromPool, registerPuddleMask, resolvePuddleMaskDescriptor } from './puddle-mask-registry.js';
import { HEIGHT_MAP_UNIT, lightShapeSupport, registerShaderFeatureCode, shaderTransforms } from './shader-registry.js';
import { WET_SHORE_MINIMUM_SOFTNESS } from './wetness-shader.js';

export { groundMaskBounds, registerMaskFromPool, registerPuddleMask, resolvePuddleMaskDescriptor };

// Cavity and mask puddle sources (extension of src/wetness.js). Kept out of the core bundle so scenes that stay dry
// or use only `from: "height"` pay zero bytes and compile the exact same shader as before.

export const PUDDLE_MASK_UNIT = HEIGHT_MAP_UNIT + 1;
export const PUDDLE_CAVITY_FEATURE = 'puddleCavity';
export const PUDDLE_MASK_FEATURE = 'puddleMask';

const PUDDLE_SOURCE_IDS = Object.freeze({ height: 0, cavity: 1, mask: 2 });

const programLocations = new WeakMap();
const rendererBoundsCache = new WeakMap();

const PUDDLE_DEPTH_ANCHOR = '      float puddleDepth = wetBasin(worldPosition, detailFade) - wetnessState.y - 6.0 * (worldPosition.y - wetnessState.w) - 0.3 * (1.0 - smoothstep(0.2, 1.0, clearance));';
const EDGE_WIDTH_ANCHOR = `      float edgeWidth = max(2.0 * fwidth(puddleDepth), ${WET_SHORE_MINIMUM_SOFTNESS});`;

function cachedMaskBounds(renderer) {
  const parts = renderer.fitParts ?? [];
  const cached = rendererBoundsCache.get(renderer);
  if (cached && cached.parts === parts) return cached.bounds;
  const bounds = groundMaskBounds(parts);
  rendererBoundsCache.set(renderer, { parts, bounds });
  return bounds;
}

function locationsFor(context, program) {
  let locations = programLocations.get(program);
  if (!locations) {
    locations = {
      source: context.getUniformLocation(program, 'puddleSource'),
      mask: context.getUniformLocation(program, 'puddleMask'),
      bounds: context.getUniformLocation(program, 'puddleMaskBounds'),
    };
    programLocations.set(program, locations);
  }
  return locations;
}

function bindPuddleSource(renderer, environment) {
  if (!renderer.shaderFeatures?.has(PUDDLE_CAVITY_FEATURE) && !renderer.shaderFeatures?.has(PUDDLE_MASK_FEATURE)) return;
  const context = renderer.context;
  const locations = locationsFor(context, renderer.program);
  const from = environment.puddles?.from ?? 'height';
  if (locations.source !== null) {
    context.uniform1f(locations.source, PUDDLE_SOURCE_IDS[from] ?? 0);
  }
  if (locations.mask !== null) {
    const activeMask = from === 'mask' && environment.puddles?.mask !== undefined;
    const texture = activeMask ? renderer.createTexture(resolvePuddleMaskDescriptor(environment.puddles.mask)) : renderer.whiteTexture;
    context.uniform1i(locations.mask, PUDDLE_MASK_UNIT);
    context.activeTexture(context.TEXTURE0 + PUDDLE_MASK_UNIT);
    context.bindTexture(context.TEXTURE_2D, texture);
    context.activeTexture(context.TEXTURE0);
    if (locations.bounds !== null) {
      const [minX, minZ, maxX, maxZ] = cachedMaskBounds(renderer);
      context.uniform4f(locations.bounds, minX, minZ, maxX, maxZ);
    }
  }
}

function cavitySnippet(parallaxed) {
  const aoSampleRead = parallaxed
    ? 'mappedSample(occlusionMap, hasOcclusionMap).r'
    : '(BOX_MAPPED ? sampleBox(occlusionMap) : texture(occlusionMap, mapUV(hasOcclusionMap))).r';
  return `        if (USES_OCCLUSION_MAP) {
          float aoSample = mix(1.0, ${aoSampleRead}, occlusionStrength);
          float aoCavity = smoothstep(0.05, 0.65, 1.0 - aoSample);
          float macroBasin = wetBasin(worldPosition, detailFade) - 0.5;
          puddleSignal = mix(0.25, 0.95, aoCavity) + 0.14 * macroBasin;
          puddleEdgeCap = 0.12;
        } else {
          float stoneCrevice = smoothstep(0.62, 0.25, stoneHeight);
          float splatCrevice = smoothstep(0.95, 0.60, splatCavity);
          float skyCrevice = smoothstep(0.95, 0.55, vertexSkyVisibility);
          float fallbackCrevice = max(splatCrevice, skyCrevice);
          puddleSignal = 0.75 * wetBasin(worldPosition, detailFade) + 0.35 * stoneCrevice + 0.35 * fallbackCrevice - 0.12;
        }`;
}

function puddleDepthReplacement(hasCavity, hasMask, parallaxed) {
  const branches = [];
  if (hasMask) {
    branches.push(`      if (puddleSource > 1.5) {
        vec2 maskUv = clamp((worldPosition.xz - puddleMaskBounds.xy) / max(puddleMaskBounds.zw - puddleMaskBounds.xy, vec2(0.0001)), 0.0, 1.0);
        puddleSignal = texture(puddleMask, maskUv).r;
        puddleEdgeCap = 0.12;
      }`);
  }
  if (hasCavity) {
    const head = branches.length > 0 ? ' else if (puddleSource > 0.5) {' : '      if (puddleSource > 0.5) {';
    branches.push(`${head}\n${cavitySnippet(parallaxed)}\n      }`);
  }
  const heightBranch = `${branches.length > 0 ? ' else {\n' : ''}        puddleSignal = wetBasin(worldPosition, detailFade);${branches.length > 0 ? '\n      }' : ''}`;
  return `      float puddleSignal = 0.0;
      float puddleEdgeCap = 1.0;
${branches.join('')}${heightBranch}
      float puddleDepth = puddleSignal - wetnessState.y - 6.0 * (worldPosition.y - wetnessState.w) - 0.3 * (1.0 - smoothstep(0.2, 1.0, clearance));`;
}

/** Rewrites a compiled fragment shader that carries `puddleCavity` or `puddleMask` to dispatch across puddle sources. */
export function rewriteWetnessPuddles(source) {
  const hasCavity = source.includes('#define PUDDLE_CAVITY');
  const hasMask = source.includes('uniform sampler2D puddleMask;');
  if ((!hasCavity && !hasMask) || !source.includes(PUDDLE_DEPTH_ANCHOR)) return source;
  const parallaxed = source.includes('vec4 mappedSample(');
  const withUniform = source.replace('uniform vec4 wetnessState;', () => 'uniform vec4 wetnessState;\nuniform float puddleSource;');
  const withDepth = withUniform.replace(PUDDLE_DEPTH_ANCHOR, () => puddleDepthReplacement(hasCavity, hasMask, parallaxed));
  return withDepth.replace(EDGE_WIDTH_ANCHOR, () => `      float edgeWidth = clamp(2.0 * fwidth(puddleDepth), ${WET_SHORE_MINIMUM_SOFTNESS}, puddleEdgeCap);`);
}

function updatePuddleSource(state, environment) {
  const puddles = environment?.puddles;
  const from = puddles?.from ?? 'height';
  if (from === 'mask') {
    const wetness = environment.wetness ?? 0;
    const coverage = puddles?.coverage ?? 0;
    state.wetnessState[1] = wetness > 0 && coverage > 0 ? 0.95 - 0.8 * coverage * wetness * wetness : 0;
  }
  const previousFeatures = state.extraFeatures ?? [];
  const previousBind = state.bind;
  if (state.wetness > 0 && state.wetnessState[1] > 0) {
    const feature = from === 'cavity' ? PUDDLE_CAVITY_FEATURE : from === 'mask' ? PUDDLE_MASK_FEATURE : null;
    if (feature && !previousFeatures.includes(feature)) {
      state.extraFeatures = [...previousFeatures, feature];
    }
  }
  state.bind = renderer => {
    previousBind?.(renderer);
    bindPuddleSource(renderer, environment);
  };
}

let baseLightUpdate = lightShapeSupport.update;

function combinedLightUpdate(state, spotLights, areaLights, environment) {
  if (baseLightUpdate) {
    baseLightUpdate(state, spotLights, areaLights, environment);
  } else {
    state.extraFeatures = undefined;
    state.bind = undefined;
  }
  updatePuddleSource(state, environment);
}

registerShaderFeatureCode(PUDDLE_CAVITY_FEATURE, Object.freeze({
  declarations: '#define PUDDLE_CAVITY 1\n',
}));
registerShaderFeatureCode(PUDDLE_MASK_FEATURE, Object.freeze({
  declarations: 'uniform sampler2D puddleMask;\nuniform vec4 puddleMaskBounds;\n',
}));
shaderTransforms.push(rewriteWetnessPuddles);
Object.defineProperty(lightShapeSupport, 'update', {
  configurable: true,
  enumerable: true,
  get() {
    return combinedLightUpdate;
  },
  set(value) {
    if (value !== combinedLightUpdate) baseLightUpdate = value;
  },
});
