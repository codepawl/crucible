// User post-process passes (`installUserPasses`, `postPasses`) on WebGPU (#4364).
// Translates validated GLSL ES 3.00 `userPass(vec2 uv)` snippets to WGSL via the shared translator,
// resolves scene depth and optional G-buffer passes (`needs` / `objects`), uploads inline `luts`,
// and runs the pass chain (including `scale`, `offset`, pixel-grid blocks and FXAA) in the same
// command encoder after the stock post pass and before the pixel-grid present blit.
import { translateGlslSnippetToWgsl } from './glaze-webgpu-glsl-to-wgsl.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { alignBytes4, gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { MAXIMUM_MASK_PARTS, objectIdentifierSlots } from './post-mask.js';
import { SNIPPET_LIMITS, validateShaderSnippet } from './shader-snippet-validator.js';
import { lutBytes } from './user-pass-inputs.js';
import {
  enlargedBlockOrigin,
  normalizePostPassesAntialias,
  normalizeUserPasses,
  planUserPassSteps,
} from './user-pass.js';

const ORIGIN = Object.freeze([0, 0, 0]);
const FULL_FRAME_PLACEMENT = Object.freeze({ uvScale: [1, 1], uvOffset: [0, 0] });
const ENTRY_FUNCTION = Object.freeze({
  pattern: /\bvec4\s+userPass\s*\(\s*vec2\s+[A-Za-z_]\w*\s*\)\s*\{/,
  example: 'vec4 userPass(vec2 uv) { return texture(sceneColor, uv); }',
});
const CAPTURED_ORDER = Object.freeze(['normal', 'albedo', 'emission']);
const DEPTH_FUNCTIONS = new Set(['depthAt', 'worldPointAt', 'worldNormalAt', 'pixelFootprintAt', 'worldFootprintAt']);

// RGBA8 display targets: 4 bytes per pixel, matching WebGL2 target-pool accounting.
const TARGET_BYTES_PER_PIXEL = 4;
// U67PassUniforms layout: mat4 (16) + 4 vec4 (16) + objectIds (64) + objectSlots (64) + user (64) = 224 words (896 bytes).
const PASS_UNIFORM_WORDS = 224;
const PASS_UNIFORM_BYTES = PASS_UNIFORM_WORDS * 4;
const PASS_UNIFORM_STRIDE = 1024;
const MAX_PASS_SLOTS = SNIPPET_LIMITS.maxPasses;
// Aux uniform slot (copy offset / block enlarge): 8 floats (32 bytes), aligned to 256-byte slots.
const AUX_UNIFORM_FLOATS = 8;
const AUX_UNIFORM_STRIDE = 256;
const MAX_AUX_SLOTS = SNIPPET_LIMITS.maxPasses + 2;

const PASS_UNIFORMS_STRUCT_WGSL = `struct U67PassUniforms {
  inverseViewProjection: mat4x4<f32>,
  resolutionAndTime: vec4<f32>,
  cameraEyeAndCount: vec4<f32>,
  uvScaleAndOffset: vec4<f32>,
  targetSize: vec4<f32>,
  objectIds: array<vec4<i32>, 16>,
  objectSlots: array<vec4<i32>, 16>,
  user: array<vec4<u32>, 16>,
};`;

const BASE_HELPERS_WGSL = `var<private> u67_glFragCoord: vec4<f32>;

fn u67_sample2D(tex: texture_2d<f32>, samp: sampler, uv: vec2<f32>) -> vec4<f32> {
  return textureSampleLevel(tex, samp, vec2<f32>(uv.x, 1.0 - uv.y), 0.0);
}

fn u67_texelFetch2D(tex: texture_2d<f32>, coord: vec2<i32>) -> vec4<f32> {
  let dims = vec2<i32>(textureDimensions(tex));
  if (coord.x < 0 || coord.y < 0 || coord.x >= dims.x || coord.y >= dims.y) {
    return vec4<f32>(0.0);
  }
  return textureLoad(tex, vec2<i32>(coord.x, dims.y - 1 - coord.y), 0);
}

fn u67_texelOf(uv: vec2<f32>, size: vec2<i32>) -> vec2<i32> {
  return clamp(vec2<i32>(uv * vec2<f32>(size)), vec2<i32>(0), size - vec2<i32>(1));
}

fn u67_sampleDepth(uv: vec2<f32>) -> vec4<f32> {
  let dims = vec2<i32>(textureDimensions(u67_sceneDepth));
  let coord = clamp(vec2<i32>(floor(uv * vec2<f32>(dims))), vec2<i32>(0), dims - vec2<i32>(1));
  let value = textureLoad(u67_sceneDepth, vec2<i32>(coord.x, dims.y - 1 - coord.y), 0).r;
  return vec4<f32>(value, 0.0, 0.0, 1.0);
}

fn u67_depthAt(uv: vec2<f32>) -> f32 {
  return u67_sampleDepth(uv).r;
}

fn u67_worldPointAt(uv: vec2<f32>) -> vec3<f32> {
  let point = u67_frame.inverseViewProjection * vec4<f32>(uv * 2.0 - 1.0, u67_depthAt(uv) * 2.0 - 1.0, 1.0);
  return point.xyz / point.w;
}

fn u67_objectSlotAt(uv: vec2<f32>) -> i32 {
  let objectCount = i32(u67_frame.cameraEyeAndCount.w);
  if (objectCount == 0) {
    return -1;
  }
  let dims = vec2<i32>(textureDimensions(u67_sceneObjectIds));
  let idBytes = floor(u67_texelFetch2D(u67_sceneObjectIds, vec2<i32>(uv * vec2<f32>(dims))).rgb * 255.0 + 0.5);
  let identifier = i32(idBytes.r + idBytes.g * 256.0 + idBytes.b * 65536.0);
  for (var slot: i32 = 0; slot < ${MAXIMUM_MASK_PARTS}; slot++) {
    if (slot >= objectCount) {
      break;
    }
    let uSlot = u32(slot);
    if (u67_frame.objectIds[uSlot >> 2u][uSlot & 3u] == identifier) {
      return u67_frame.objectSlots[uSlot >> 2u][uSlot & 3u];
    }
  }
  return -1;
}

fn u67_worldNormalAt(uv: vec2<f32>) -> vec3<f32> {
  let texel = 1.0 / vec2<f32>(textureDimensions(u67_sceneDepth));
  let center = u67_worldPointAt(uv);
  let right = u67_worldPointAt(uv + vec2<f32>(texel.x, 0.0)) - center;
  let left = center - u67_worldPointAt(uv - vec2<f32>(texel.x, 0.0));
  let up = u67_worldPointAt(uv + vec2<f32>(0.0, texel.y)) - center;
  let down = center - u67_worldPointAt(uv - vec2<f32>(0.0, texel.y));
  let dx = select(left, right, dot(right, right) < dot(left, left));
  let dy = select(down, up, dot(up, up) < dot(down, down));
  let normal = cross(dx, dy);
  let size = length(normal);
  return select(vec3<f32>(0.0, 1.0, 0.0), normal / size, size > 1e-12);
}

fn u67_isSurface(uv: vec2<f32>) -> bool {
  return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0 && u67_depthAt(uv) < 1.0;
}

fn u67_pixelStep(uv: vec2<f32>, pixelOffset: vec2<f32>) -> vec3<f32> {
  let center = u67_worldPointAt(uv);
  let hasForward = u67_isSurface(uv + pixelOffset);
  let hasBackward = u67_isSurface(uv - pixelOffset);
  var forward = vec3<f32>(0.0);
  if (hasForward) {
    forward = u67_worldPointAt(uv + pixelOffset) - center;
  }
  var backward = vec3<f32>(0.0);
  if (hasBackward) {
    backward = center - u67_worldPointAt(uv - pixelOffset);
  }
  if (!hasForward) {
    return backward;
  }
  if (!hasBackward) {
    return forward;
  }
  return select(backward, forward, dot(forward, forward) < dot(backward, backward));
}

fn u67_pixelFootprintAt(uv: vec2<f32>) -> vec2<f32> {
  if (!u67_isSurface(uv)) {
    return vec2<f32>(0.0);
  }
  let pixel = 1.0 / u67_frame.resolutionAndTime.xy;
  return vec2<f32>(
    length(u67_pixelStep(uv, vec2<f32>(pixel.x, 0.0))),
    length(u67_pixelStep(uv, vec2<f32>(0.0, pixel.y))),
  );
}

fn u67_worldFootprintAt(uv: vec2<f32>, direction: vec3<f32>) -> f32 {
  if (!u67_isSurface(uv)) {
    return 0.0;
  }
  let pixel = 1.0 / u67_frame.resolutionAndTime.xy;
  return length(vec2<f32>(
    dot(u67_pixelStep(uv, vec2<f32>(pixel.x, 0.0)), direction),
    dot(u67_pixelStep(uv, vec2<f32>(0.0, pixel.y)), direction),
  ));
}

fn u67_bandLimitedLine(coordinate: f32, pitch: f32, width: f32, footprint: f32) -> f32 {
  let safePitch = max(pitch, 1e-6);
  let filterWidth = max(footprint, 1e-6);
  let distanceToLine = abs(fract(coordinate / safePitch + 0.5) - 0.5) * safePitch;
  let overlap = max(0.0, min(distanceToLine + 0.5 * filterWidth, 0.5 * width) - max(distanceToLine - 0.5 * filterWidth, -0.5 * width));
  let sharp = clamp(overlap / filterWidth, 0.0, 1.0);
  let mean = clamp(width / safePitch, 0.0, 1.0);
  return mix(sharp, mean, smoothstep(0.33, 1.0, filterWidth / safePitch));
}`;

const NEED_HELPERS_WGSL = Object.freeze({
  normal: `fn u67_normalAt(uv: vec2<f32>) -> vec3<f32> {
  let dims = vec2<i32>(textureDimensions(u67_sceneNormal));
  let encoded = u67_texelFetch2D(u67_sceneNormal, u67_texelOf(uv, dims)).rgb;
  if (all(encoded == vec3<f32>(0.0))) {
    return vec3<f32>(0.0);
  }
  return normalize(encoded * 2.0 - 1.0);
}`,
  objectId: `fn u67_objectIdAt(uv: vec2<f32>) -> i32 {
  let dims = vec2<i32>(textureDimensions(u67_sceneObjectIds));
  let idBytes = floor(u67_texelFetch2D(u67_sceneObjectIds, u67_texelOf(uv, dims)).rgb * 255.0 + 0.5);
  return i32(idBytes.r + idBytes.g * 256.0 + idBytes.b * 65536.0);
}`,
  albedo: `fn u67_albedoAt(uv: vec2<f32>) -> vec3<f32> {
  let dims = vec2<i32>(textureDimensions(u67_sceneAlbedo));
  return u67_texelFetch2D(u67_sceneAlbedo, u67_texelOf(uv, dims)).rgb;
}`,
  emission: `fn u67_emissionAt(uv: vec2<f32>) -> vec3<f32> {
  let dims = vec2<i32>(textureDimensions(u67_sceneEmission));
  return u67_texelFetch2D(u67_sceneEmission, u67_texelOf(uv, dims)).rgb;
}`,
});

/** Resolves sample 0 of the scene depth attachment into standard [0, 1] depth in an r32float texture. */
export function createUserPassDepthResolveShader({ multisampled, reversedDepth = false }) {
  const depthRead = reversedDepth
    ? '1.0 - textureLoad(sceneDepth, pixel, 0)'
    : 'textureLoad(sceneDepth, pixel, 0)';
  return `@group(0) @binding(0) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) f32 {
  let pixel = vec2<i32>(input.clipPosition.xy);
  return ${depthRead};
}`;
}

/** Nearest-neighbour copy/enlarge shader with sub-pass pixel offset matching `copyFragment` in src/user-pass.js. */
export const USER_PASS_COPY_WGSL = `struct CopyParams {
  offsetAndSize: vec4<f32>,
  extra: vec4<f32>,
};
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var nearestSampler: sampler;
@group(0) @binding(2) var<uniform> params: CopyParams;
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let glUv = vec2<f32>(input.textureCoordinate.x, 1.0 - input.textureCoordinate.y);
  let dims = vec2<f32>(textureDimensions(sourceTexture));
  let shifted = glUv - params.offsetAndSize.xy / dims;
  return textureSampleLevel(sourceTexture, nearestSampler, vec2<f32>(shifted.x, 1.0 - shifted.y), 0.0);
}`;

/** Block lattice enlargement shader matching `blockEnlargeFragment` in src/user-pass.js. */
export const USER_PASS_BLOCK_ENLARGE_WGSL = `struct EnlargeParams {
  blockOriginAndSize: vec4<f32>,
  targetSize: vec4<f32>,
};
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var<uniform> params: EnlargeParams;
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let glFragCoord = vec2<f32>(input.clipPosition.x, params.targetSize.y - input.clipPosition.y);
  let block = vec2<i32>(floor((floor(glFragCoord) + params.blockOriginAndSize.xy) / params.blockOriginAndSize.z));
  let dims = vec2<i32>(textureDimensions(sourceTexture));
  let clamped = clamp(block, vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(sourceTexture, vec2<i32>(clamped.x, dims.y - 1 - clamped.y), 0);
}`;

/** FXAA 3.11 edge antialias shader matching `antialiasFragment` in src/user-pass.js in bottom-up GL coordinates. */
export const USER_PASS_ANTIALIAS_WGSL = `@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
${FULLSCREEN_TRIANGLE_WGSL}
fn lumaOf(color: vec3<f32>) -> f32 {
  return dot(color, vec3<f32>(0.299, 0.587, 0.114));
}

fn fetchAt(base: vec2<i32>, offset: vec2<i32>, size: vec2<i32>) -> vec4<f32> {
  let clamped = clamp(base + offset, vec2<i32>(0), size - vec2<i32>(1));
  return textureLoad(sourceTexture, vec2<i32>(clamped.x, size.y - 1 - clamped.y), 0);
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let size = vec2<i32>(textureDimensions(sourceTexture));
  let glUv = vec2<f32>(input.textureCoordinate.x, 1.0 - input.textureCoordinate.y);
  let base = vec2<i32>(glUv * vec2<f32>(size));
  let centerSample = fetchAt(base, vec2<i32>(0, 0), size);
  let north = fetchAt(base, vec2<i32>(0, 1), size);
  let south = fetchAt(base, vec2<i32>(0, -1), size);
  let east = fetchAt(base, vec2<i32>(1, 0), size);
  let west = fetchAt(base, vec2<i32>(-1, 0), size);
  let northEast = fetchAt(base, vec2<i32>(1, 1), size);
  let northWest = fetchAt(base, vec2<i32>(-1, 1), size);
  let southEast = fetchAt(base, vec2<i32>(1, -1), size);
  let southWest = fetchAt(base, vec2<i32>(-1, -1), size);
  let lumaCenter = lumaOf(centerSample.rgb);
  let lumaNorth = lumaOf(north.rgb);
  let lumaSouth = lumaOf(south.rgb);
  let lumaEast = lumaOf(east.rgb);
  let lumaWest = lumaOf(west.rgb);
  let lumaHighest = max(lumaCenter, max(max(lumaNorth, lumaSouth), max(lumaEast, lumaWest)));
  let lumaLowest = min(lumaCenter, min(min(lumaNorth, lumaSouth), min(lumaEast, lumaWest)));
  let range = lumaHighest - lumaLowest;
  if (range < max(0.0312, lumaHighest * 0.125)) {
    return centerSample;
  }
  let lumaNorthEast = lumaOf(northEast.rgb);
  let lumaNorthWest = lumaOf(northWest.rgb);
  let lumaSouthEast = lumaOf(southEast.rgb);
  let lumaSouthWest = lumaOf(southWest.rgb);
  let variationAcrossColumns = abs(lumaNorthWest + lumaNorthEast - 2.0 * lumaNorth) + 2.0 * abs(lumaWest + lumaEast - 2.0 * lumaCenter) + abs(lumaSouthWest + lumaSouthEast - 2.0 * lumaSouth);
  let variationAcrossRows = abs(lumaNorthWest + lumaSouthWest - 2.0 * lumaWest) + 2.0 * abs(lumaNorth + lumaSouth - 2.0 * lumaCenter) + abs(lumaNorthEast + lumaSouthEast - 2.0 * lumaEast);
  let horizontalEdge = variationAcrossRows >= variationAcrossColumns;
  let lumaFirst = select(lumaWest, lumaSouth, horizontalEdge);
  let lumaSecond = select(lumaEast, lumaNorth, horizontalEdge);
  let firstIsSteeper = abs(lumaFirst - lumaCenter) >= abs(lumaSecond - lumaCenter);
  let acrossStep = select(
    select(vec2<i32>(1, 0), vec2<i32>(-1, 0), firstIsSteeper),
    select(vec2<i32>(0, 1), vec2<i32>(0, -1), firstIsSteeper),
    horizontalEdge,
  );
  let alongStep = select(vec2<i32>(0, 1), vec2<i32>(1, 0), horizontalEdge);
  let across = fetchAt(base, acrossStep, size);
  let gradient = abs(select(lumaSecond, lumaFirst, firstIsSteeper) - lumaCenter);
  let localAverage = 0.5 * (lumaOf(across.rgb) + lumaCenter);
  let centerBelowAverage = lumaCenter < localAverage;
  var distancePositive = 0.0;
  var distanceNegative = 0.0;
  var endPositive = false;
  var endNegative = false;
  var belowPositive = false;
  var belowNegative = false;
  for (var step: i32 = 1; step <= 16; step++) {
    if (!endPositive) {
      let at = base + alongStep * step;
      let pairAverage = 0.5 * (lumaOf(fetchAt(at, vec2<i32>(0, 0), size).rgb) + lumaOf(fetchAt(at, acrossStep, size).rgb));
      endPositive = abs(pairAverage - localAverage) >= gradient * 0.25;
      belowPositive = pairAverage < localAverage;
      distancePositive = f32(step);
    }
    if (!endNegative) {
      let at = base - alongStep * step;
      let pairAverage = 0.5 * (lumaOf(fetchAt(at, vec2<i32>(0, 0), size).rgb) + lumaOf(fetchAt(at, acrossStep, size).rgb));
      endNegative = abs(pairAverage - localAverage) >= gradient * 0.25;
      belowNegative = pairAverage < localAverage;
      distanceNegative = f32(step);
    }
  }
  let positiveIsNearer = distancePositive < distanceNegative;
  let nearestDistance = min(distancePositive, distanceNegative);
  let nearestEndMatches = select(belowNegative, belowPositive, positiveIsNearer) != centerBelowAverage;
  let edgeLength = distancePositive + distanceNegative;
  let edgeOffset = select(0.0, 0.5 - nearestDistance / edgeLength, nearestEndMatches);
  let average = (2.0 * (north + south + east + west) + northEast + northWest + southEast + southWest + 4.0 * centerSample) / 16.0;
  var subpixel = clamp(abs(lumaOf(average.rgb) - lumaCenter) / range, 0.0, 1.0);
  subpixel = smoothstep(0.0, 1.0, subpixel);
  subpixel = subpixel * subpixel * 0.75;
  return mix(centerSample, across, max(edgeOffset, subpixel));
}`;

function samplerSpec(textureName, samplerName) {
  return {
    texture: textureName,
    sampler: samplerName,
    useSampleLevel: true,
    sampleFn: uv => `u67_sample2D(${textureName}, ${samplerName}, ${uv})`,
    sampleLodFn: uv => `u67_sample2D(${textureName}, ${samplerName}, ${uv})`,
    fetchFn: coord => `u67_texelFetch2D(${textureName}, ${coord})`,
    sizeFn: () => `vec2<i32>(textureDimensions(${textureName}))`,
  };
}

function userUniformExpr(type, slot) {
  if (type === 'float') return `bitcast<f32>(u67_frame.user[${slot}u].x)`;
  if (type === 'int') return `bitcast<i32>(u67_frame.user[${slot}u].x)`;
  if (type === 'vec2') return `bitcast<vec2<f32>>(u67_frame.user[${slot}u].xy)`;
  if (type === 'vec3') return `bitcast<vec3<f32>>(u67_frame.user[${slot}u].xyz)`;
  return `bitcast<vec4<f32>>(u67_frame.user[${slot}u])`;
}

function collectionHas(collection, item) {
  if (!collection) return false;
  if (typeof collection.has === 'function') return collection.has(item);
  if (Array.isArray(collection)) return collection.includes(item);
  return false;
}

function collectionAny(collection, predicate) {
  if (!collection) return false;
  for (const item of collection) {
    if (predicate(item)) return true;
  }
  return false;
}

/** Formats a translation failure with snippet line numbers matching the GLSL compile error style. */
export function formatWebGpuUserPassError(passName, { reason, line, column, snippet }) {
  if (Number.isInteger(line) && line >= 1 && typeof snippet === 'string') {
    const lines = snippet.split('\n');
    const sourceLine = lines[line - 1]?.trim() ?? '';
    const columnPart = Number.isInteger(column) && column >= 1 ? `, column ${column}` : '';
    return new Error(`Post pass "${passName}" failed to translate to WGSL. Line numbers refer to your fragment snippet.\nERROR: snippet line ${line}${columnPart}: ${reason}${sourceLine ? `\n    | ${sourceLine}` : ''}`);
  }
  return new Error(`Post pass "${passName}" failed to translate to WGSL. Line numbers refer to your fragment snippet.\nERROR: ${reason}`);
}

/**
 * Translates one normalized user pass into a full WGSL fragment module and binding layout metadata.
 * Returns `{ ok: true, code, uniformNames, lutNames, capturedNeeds, layoutKey, usesDepth, snippet }`
 * or `{ ok: false, reason, line, column, snippet }`.
 */
export function buildWebGpuUserPassWgsl(pass) {
  const { source: snippet } = validateShaderSnippet(pass.fragment, {
    label: `Post pass "${pass.name}" fragment`,
    requiredFunction: ENTRY_FUNCTION,
    maxBytes: SNIPPET_LIMITS.maxPassBytes,
  });
  const needs = pass.needs ?? [];
  const capturedNeeds = CAPTURED_ORDER.filter(need => needs.includes(need));
  const uniformNames = Object.keys(pass.uniforms ?? {}).sort();
  const lutNames = Object.keys(pass.luts ?? {}).sort();

  const uniforms = {};
  uniformNames.forEach((name, index) => {
    const type = pass.uniforms[name].type;
    uniforms[name] = { type, expr: userUniformExpr(type, index) };
  });

  const samplers = {
    sceneColor: samplerSpec('u67_sceneColor', 'u67_sceneColorSampler'),
    sceneDepth: {
      texture: 'u67_sceneDepth',
      useSampleLevel: true,
      sampleFn: uv => `u67_sampleDepth(${uv})`,
      sampleLodFn: uv => `u67_sampleDepth(${uv})`,
      fetchFn: coord => `u67_texelFetch2D(u67_sceneDepth, ${coord})`,
      sizeFn: () => 'vec2<i32>(textureDimensions(u67_sceneDepth))',
    },
    sceneObjectIds: samplerSpec('u67_sceneObjectIds', 'u67_nearestSampler'),
  };
  for (const need of capturedNeeds) {
    const uniformName = `scene${need[0].toUpperCase()}${need.slice(1)}`;
    samplers[uniformName] = samplerSpec(`u67_${uniformName}`, 'u67_nearestSampler');
  }
  lutNames.forEach((name, index) => {
    samplers[name] = samplerSpec(`u67_lut${index}`, 'u67_nearestSampler');
  });

  const globals = {
    resolution: { type: 'vec2', expr: 'u67_frame.resolutionAndTime.xy' },
    time: { type: 'float', expr: 'u67_frame.resolutionAndTime.z' },
    cameraEye: { type: 'vec3', expr: 'u67_frame.cameraEyeAndCount.xyz' },
  };

  const functions = {
    depthAt: { returnType: 'float', params: ['vec2'], wgslName: 'u67_depthAt' },
    worldPointAt: { returnType: 'vec3', params: ['vec2'], wgslName: 'u67_worldPointAt' },
    worldNormalAt: { returnType: 'vec3', params: ['vec2'], wgslName: 'u67_worldNormalAt' },
    pixelFootprintAt: { returnType: 'vec2', params: ['vec2'], wgslName: 'u67_pixelFootprintAt' },
    worldFootprintAt: { returnType: 'float', params: ['vec2', 'vec3'], wgslName: 'u67_worldFootprintAt' },
    bandLimitedLine: { returnType: 'float', params: ['float', 'float', 'float', 'float'], wgslName: 'u67_bandLimitedLine' },
    objectSlotAt: { returnType: 'int', params: ['vec2'], wgslName: 'u67_objectSlotAt' },
  };
  if (needs.includes('normal')) functions.normalAt = { returnType: 'vec3', params: ['vec2'], wgslName: 'u67_normalAt' };
  if (needs.includes('objectId')) functions.objectIdAt = { returnType: 'int', params: ['vec2'], wgslName: 'u67_objectIdAt' };
  if (needs.includes('albedo')) functions.albedoAt = { returnType: 'vec3', params: ['vec2'], wgslName: 'u67_albedoAt' };
  if (needs.includes('emission')) functions.emissionAt = { returnType: 'vec3', params: ['vec2'], wgslName: 'u67_emissionAt' };

  const translated = translateGlslSnippetToWgsl(snippet, {
    uniforms,
    samplers,
    globals,
    functions,
    builtins: { gl_FragCoord: { type: 'vec4', expr: 'u67_glFragCoord' } },
    entryRewrite: { userPass: 'u67_userPass' },
    prefix: 'u67_u_',
  });
  if (!translated.ok) {
    return {
      ok: false,
      reason: translated.reason,
      line: translated.line ?? null,
      column: translated.column ?? null,
      snippet,
    };
  }

  let binding = 6;
  const extraBindings = [];
  for (const need of capturedNeeds) {
    const uniformName = `scene${need[0].toUpperCase()}${need.slice(1)}`;
    extraBindings.push(`@group(0) @binding(${binding++}) var u67_${uniformName}: texture_2d<f32>;`);
  }
  lutNames.forEach((_name, index) => {
    extraBindings.push(`@group(0) @binding(${binding++}) var u67_lut${index}: texture_2d<f32>;`);
  });

  const needHelpers = needs.map(need => NEED_HELPERS_WGSL[need]).join('\n\n');
  const code = `${PASS_UNIFORMS_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> u67_frame: U67PassUniforms;
@group(0) @binding(1) var u67_sceneColor: texture_2d<f32>;
@group(0) @binding(2) var u67_sceneColorSampler: sampler;
@group(0) @binding(3) var u67_sceneDepth: texture_2d<f32>;
@group(0) @binding(4) var u67_nearestSampler: sampler;
@group(0) @binding(5) var u67_sceneObjectIds: texture_2d<f32>;
${extraBindings.join('\n')}
${FULLSCREEN_TRIANGLE_WGSL}
${BASE_HELPERS_WGSL}
${needHelpers}
${translated.code}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  u67_glFragCoord = vec4<f32>(input.clipPosition.x, u67_frame.targetSize.y - input.clipPosition.y, input.clipPosition.z, input.clipPosition.w);
  let glUv = vec2<f32>(input.textureCoordinate.x, 1.0 - input.textureCoordinate.y);
  return u67_userPass(glUv * u67_frame.uvScaleAndOffset.xy + u67_frame.uvScaleAndOffset.zw);
}`;

  const usesDepth = collectionHas(translated.usedSamplers, 'sceneDepth')
    || collectionAny(translated.usedFunctions, name => DEPTH_FUNCTIONS.has(name));
  const layoutKey = `${capturedNeeds.join(',')}|${lutNames.length}`;
  return {
    ok: true,
    code,
    uniformNames,
    lutNames,
    capturedNeeds,
    layoutKey,
    usesDepth,
    snippet,
  };
}

/** Returns null when every pass in `passes` translates cleanly to WGSL, or the first refusal reason. */
export function webGpuUserPassesRefusal(passes) {
  if (!Array.isArray(passes) || passes.length === 0) return null;
  for (const pass of passes) {
    try {
      const built = buildWebGpuUserPassWgsl(pass);
      if (!built.ok) return `user pass "${pass.name}" requires WebGL2 (${built.reason})`;
    } catch (error) {
      return `user pass "${pass.name}" requires WebGL2 (${error.message})`;
    }
  }
  return null;
}

/** Flips RGBA8 palette rows vertically so WebGPU bottom-up sampling matches WebGL2 texImage2D row order. */
export function flipLutRows(bytes, width, height) {
  if (height <= 1) return bytes;
  const rowBytes = width * 4;
  const flipped = new Uint8Array(bytes.length);
  for (let row = 0; row < height; row++) {
    const sourceStart = row * rowBytes;
    const destinationStart = (height - 1 - row) * rowBytes;
    flipped.set(bytes.subarray(sourceStart, sourceStart + rowBytes), destinationStart);
  }
  return flipped;
}

/** Packs one pass's engine and user uniforms into `buffer` (ArrayBuffer of PASS_UNIFORM_BYTES). */
export function packUserPassUniforms(buffer, {
  inverseViewProjection,
  resolution,
  time,
  cameraEye,
  uvScale,
  uvOffset,
  targetWidth,
  targetHeight,
  identifiers,
  slots,
  uniformNames,
  uniforms,
}) {
  const floats = new Float32Array(buffer);
  const ints = new Int32Array(buffer);
  floats.fill(0);
  floats.set(inverseViewProjection, 0);
  floats[16] = resolution[0];
  floats[17] = resolution[1];
  floats[18] = time;
  floats[19] = 0;
  floats[20] = cameraEye[0];
  floats[21] = cameraEye[1];
  floats[22] = cameraEye[2];
  floats[23] = identifiers.length;
  floats[24] = uvScale[0];
  floats[25] = uvScale[1];
  floats[26] = uvOffset[0];
  floats[27] = uvOffset[1];
  floats[28] = targetWidth;
  floats[29] = targetHeight;
  for (let index = 0; index < identifiers.length; index++) {
    ints[32 + index] = identifiers[index];
    ints[96 + index] = slots[index];
  }
  for (let index = 0; index < uniformNames.length; index++) {
    const entry = uniforms[uniformNames[index]];
    const base = 160 + index * 4;
    if (entry.type === 'float') {
      floats[base] = entry.value;
    } else if (entry.type === 'int') {
      ints[base] = entry.value | 0;
    } else {
      for (let component = 0; component < entry.value.length; component++) {
        floats[base + component] = entry.value[component];
      }
    }
  }
  return floats;
}

function addTextureBytes(renderer, delta) {
  if (renderer.stats && typeof renderer.stats.textureBytes === 'number') {
    renderer.stats.textureBytes = Math.max(0, renderer.stats.textureBytes + delta);
  }
  if (typeof renderer.textureBytes === 'number') {
    renderer.textureBytes = Math.max(0, renderer.textureBytes + delta);
  }
}

/** Installs user post-process passes (`renderer.userPasses`) on a WebGPUGlazeRenderer (#4364). */
export function installWebGpuUserPasses(renderer) {
  if (renderer.userPasses) return renderer;
  const device = renderer.device;
  const stageFlags = gpuShaderStageFlags();
  const bufferUsage = gpuBufferUsageFlags();
  const textureUsage = gpuTextureUsageFlags();
  const outputFormat = renderer.backend.format;

  const state = {
    passes: [],
    key: '[]',
    antialias: 'fxaa',
    entries: [],
    capture: null,
    depthResolved: null,
    pool: [],
    capturedInputs: new Map(),
    paletteTextures: new Map(),
    passLayouts: new Map(),
    depthResolvePipelines: new Map(),
    copyPipeline: null,
    enlargePipeline: null,
    antialiasPipeline: null,
  };
  const builtByPass = new WeakMap();

  const linearClampSampler = device.createSampler({
    label: 'glaze-webgpu-user-pass-linear-clamp',
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });
  const nearestClampSampler = device.createSampler({
    label: 'glaze-webgpu-user-pass-nearest-clamp',
    magFilter: 'nearest',
    minFilter: 'nearest',
    mipmapFilter: 'nearest',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });
  const fallbackRgbaTexture = device.createTexture({
    label: 'glaze-webgpu-user-pass-fallback-rgba',
    size: [1, 1, 1],
    format: 'rgba8unorm',
    usage: textureUsage.TEXTURE_BINDING | (textureUsage.COPY_DST ?? 0x02),
  });
  device.queue.writeTexture(
    { texture: fallbackRgbaTexture },
    new Uint8Array([0, 0, 0, 255]),
    { bytesPerRow: 4, rowsPerImage: 1 },
    [1, 1, 1],
  );
  const fallbackRgbaView = fallbackRgbaTexture.createView();

  const fallbackDepthTexture = device.createTexture({
    label: 'glaze-webgpu-user-pass-fallback-depth',
    size: [1, 1, 1],
    format: 'r32float',
    usage: textureUsage.TEXTURE_BINDING | (textureUsage.COPY_DST ?? 0x02),
  });
  device.queue.writeTexture(
    { texture: fallbackDepthTexture },
    new Float32Array([1.0]),
    { bytesPerRow: 4, rowsPerImage: 1 },
    [1, 1, 1],
  );
  const fallbackDepthView = fallbackDepthTexture.createView();

  const passUniformBuffer = device.createBuffer({
    label: 'glaze-webgpu-user-pass-uniforms',
    size: MAX_PASS_SLOTS * PASS_UNIFORM_STRIDE,
    usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
  });
  const passUniformScratch = new ArrayBuffer(PASS_UNIFORM_BYTES);

  const auxUniformBuffer = device.createBuffer({
    label: 'glaze-webgpu-user-pass-aux-uniforms',
    size: MAX_AUX_SLOTS * AUX_UNIFORM_STRIDE,
    usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
  });
  const auxUniformFloats = new Float32Array(AUX_UNIFORM_FLOATS);

  function createColorTarget(label, width, height) {
    const texture = device.createTexture({
      label,
      size: [width, height, 1],
      format: outputFormat,
      usage: textureUsage.RENDER_ATTACHMENT | textureUsage.TEXTURE_BINDING | (textureUsage.COPY_SRC ?? 0x01) | (textureUsage.COPY_DST ?? 0x02),
    });
    return { texture, view: texture.createView(), width, height };
  }

  function releaseTarget(target) {
    target.texture?.destroy?.();
    addTextureBytes(renderer, -(target.width * target.height * TARGET_BYTES_PER_PIXEL));
  }

  function takeTarget(width, height, ...readTextures) {
    let target = state.pool.find(candidate => candidate.width === width && candidate.height === height && !readTextures.includes(candidate.texture));
    if (!target) {
      target = createColorTarget('glaze-webgpu-user-pass-pool', width, height);
      addTextureBytes(renderer, width * height * TARGET_BYTES_PER_PIXEL);
      state.pool.push(target);
    }
    target.used = true;
    return target;
  }

  function pruneTargets() {
    state.pool = state.pool.filter(target => {
      if (target.used) {
        target.used = false;
        return true;
      }
      releaseTarget(target);
      return false;
    });
  }

  function ensureCaptureTarget(width, height) {
    if (state.capture && state.capture.width === width && state.capture.height === height) return state.capture;
    state.capture?.texture?.destroy?.();
    state.capture = createColorTarget('glaze-webgpu-user-pass-capture', width, height);
    return state.capture;
  }

  function ensureDepthResolvedTarget(width, height) {
    if (state.depthResolved && state.depthResolved.width === width && state.depthResolved.height === height) {
      return state.depthResolved;
    }
    state.depthResolved?.texture?.destroy?.();
    const texture = device.createTexture({
      label: 'glaze-webgpu-user-pass-depth-resolved',
      size: [width, height, 1],
      format: 'r32float',
      usage: textureUsage.RENDER_ATTACHMENT | textureUsage.TEXTURE_BINDING,
    });
    state.depthResolved = { texture, view: texture.createView(), width, height };
    return state.depthResolved;
  }

  function ensureDepthResolvePipeline(multisampled, reversedDepth) {
    const key = `${multisampled ? 'ms' : 'ss'}:${reversedDepth ? 1 : 0}`;
    let cached = state.depthResolvePipelines.get(key);
    if (cached) return cached;
    const layout = device.createBindGroupLayout({
      label: `glaze-webgpu-user-pass-depth-layout-${key}`,
      entries: [{ binding: 0, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'depth', multisampled } }],
    });
    const module = device.createShaderModule({
      label: `glaze-webgpu-user-pass-depth-${key}`,
      code: createUserPassDepthResolveShader({ multisampled, reversedDepth }),
    });
    const pipeline = device.createRenderPipeline({
      label: `glaze-webgpu-user-pass-depth-pipeline-${key}`,
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: 'r32float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    cached = { layout, pipeline };
    state.depthResolvePipelines.set(key, cached);
    return cached;
  }

  function ensureCopyPipeline() {
    if (state.copyPipeline) return state.copyPipeline;
    const layout = device.createBindGroupLayout({
      label: 'glaze-webgpu-user-pass-copy-layout',
      entries: [
        { binding: 0, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: stageFlags.FRAGMENT, sampler: { type: 'non-filtering' } },
        { binding: 2, visibility: stageFlags.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const module = device.createShaderModule({ label: 'glaze-webgpu-user-pass-copy', code: USER_PASS_COPY_WGSL });
    const pipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-user-pass-copy-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: outputFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    state.copyPipeline = { layout, pipeline };
    return state.copyPipeline;
  }

  function ensureEnlargePipeline() {
    if (state.enlargePipeline) return state.enlargePipeline;
    const layout = device.createBindGroupLayout({
      label: 'glaze-webgpu-user-pass-enlarge-layout',
      entries: [
        { binding: 0, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        { binding: 1, visibility: stageFlags.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const module = device.createShaderModule({ label: 'glaze-webgpu-user-pass-enlarge', code: USER_PASS_BLOCK_ENLARGE_WGSL });
    const pipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-user-pass-enlarge-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: outputFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    state.enlargePipeline = { layout, pipeline };
    return state.enlargePipeline;
  }

  function ensureAntialiasPipeline() {
    if (state.antialiasPipeline) return state.antialiasPipeline;
    const layout = device.createBindGroupLayout({
      label: 'glaze-webgpu-user-pass-fxaa-layout',
      entries: [{ binding: 0, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }],
    });
    const module = device.createShaderModule({ label: 'glaze-webgpu-user-pass-fxaa', code: USER_PASS_ANTIALIAS_WGSL });
    const pipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-user-pass-fxaa-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: outputFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    state.antialiasPipeline = { layout, pipeline };
    return state.antialiasPipeline;
  }

  function ensurePassBindGroupLayout(layoutKey, capturedNeeds, lutCount) {
    let layout = state.passLayouts.get(layoutKey);
    if (layout) return layout;
    const entries = [
      { binding: 0, visibility: stageFlags.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: stageFlags.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 3, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 4, visibility: stageFlags.FRAGMENT, sampler: { type: 'non-filtering' } },
      { binding: 5, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'float' } },
    ];
    let binding = 6;
    for (let index = 0; index < capturedNeeds.length; index++) {
      entries.push({ binding: binding++, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'float' } });
    }
    for (let index = 0; index < lutCount; index++) {
      entries.push({ binding: binding++, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'float' } });
    }
    layout = device.createBindGroupLayout({
      label: `glaze-webgpu-user-pass-layout-${layoutKey}`,
      entries,
    });
    state.passLayouts.set(layoutKey, layout);
    return layout;
  }

  function compiledEntries() {
    state.entries.length = Math.min(state.entries.length, state.passes.length);
    state.passes.forEach((pass, index) => {
      if (!builtByPass.has(pass)) builtByPass.set(pass, buildWebGpuUserPassWgsl(pass));
      const built = builtByPass.get(pass);
      if (!built.ok) throw formatWebGpuUserPassError(pass.name, built);
      const existing = state.entries[index];
      if (existing?.code === built.code) {
        existing.pass = pass;
        return;
      }
      const layout = ensurePassBindGroupLayout(built.layoutKey, built.capturedNeeds, built.lutNames.length);
      const module = device.createShaderModule({
        label: `glaze-webgpu-user-pass-${pass.name}`,
        code: built.code,
      });
      const pipeline = device.createRenderPipeline({
        label: `glaze-webgpu-user-pass-pipeline-${pass.name}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: outputFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      state.entries[index] = {
        pass,
        code: built.code,
        layout,
        pipeline,
        uniformNames: built.uniformNames,
        lutNames: built.lutNames,
        capturedNeeds: built.capturedNeeds,
        usesDepth: built.usesDepth,
      };
    });
    return state.entries;
  }

  function ensureCapturedInput(need, width, height) {
    const existing = state.capturedInputs.get(need);
    if (existing && existing.width === width && existing.height === height) return existing;
    existing?.texture?.destroy?.();
    const texture = device.createTexture({
      label: `glaze-webgpu-user-pass-input-${need}`,
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: textureUsage.TEXTURE_BINDING | (textureUsage.COPY_DST ?? 0x02),
    });
    const created = { texture, view: texture.createView(), width, height };
    state.capturedInputs.set(need, created);
    return created;
  }

  function copyPassOutputTo(need, width, height) {
    const passes = renderer.webGpuPasses;
    const sourceTexture = renderer.passSupport?.texture;
    if (!sourceTexture) return false;
    if (passes && (passes.width !== width || passes.height !== height || passes.float)) return false;
    const destination = ensureCapturedInput(need, width, height);
    const copyEncoder = device.createCommandEncoder({ label: `glaze-webgpu-user-pass-copy-${need}` });
    copyEncoder.copyTextureToTexture({ texture: sourceTexture }, { texture: destination.texture }, [width, height, 1]);
    device.queue.submit([copyEncoder.finish()]);
    return true;
  }

  function paletteTextureView(pass, name, lut) {
    const key = `${pass.name}:${name}`;
    const known = state.paletteTextures.get(key);
    if (known && known.signature === lut.pixels) return known.view;
    known?.texture?.destroy?.();
    const bytes = flipLutRows(lutBytes(lut), lut.width, lut.height);
    const texture = device.createTexture({
      label: `glaze-webgpu-user-pass-lut-${key}`,
      size: [lut.width, lut.height, 1],
      format: 'rgba8unorm',
      usage: textureUsage.TEXTURE_BINDING | (textureUsage.COPY_DST ?? 0x02),
    });
    device.queue.writeTexture(
      { texture },
      bytes,
      { bytesPerRow: alignBytes4(lut.width * 4), rowsPerImage: lut.height },
      [lut.width, lut.height, 1],
    );
    const view = texture.createView();
    state.paletteTextures.set(key, { signature: lut.pixels, texture, view });
    return view;
  }

  function prunePalettes() {
    const used = new Set(state.passes.flatMap(pass => Object.keys(pass.luts ?? {}).map(name => `${pass.name}:${name}`)));
    for (const [key, entry] of state.paletteTextures) {
      if (used.has(key)) continue;
      entry.texture?.destroy?.();
      state.paletteTextures.delete(key);
    }
  }

  function effectiveAntialias() {
    return renderer.pixelGrid?.active ? 'off' : state.antialias;
  }

  function gridBlock(pass) {
    if (!renderer.pixelGrid?.active || pass.scale === 1) return null;
    const size = Math.round(1 / pass.scale);
    return size > 1 ? { size, origin: renderer.pixelGrid.latticeOrigin(size) } : null;
  }

  function recordDepthResolve(encoder, width, height) {
    const target = ensureDepthResolvedTarget(width, height);
    const { layout, pipeline } = ensureDepthResolvePipeline(renderer.samples > 1, Boolean(renderer.reversedDepth));
    const bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-user-pass-depth-bg',
      layout,
      entries: [{ binding: 0, resource: renderer.msaaDepthView }],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-user-pass-depth-resolve',
      colorAttachments: [{ view: target.view, clearValue: { r: 1, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    return target.view;
  }

  function recordPassDraw(encoder, entry, passSlot, inputView, inputLinear, depthView, passWidth, passHeight, frame, placement, destinationView) {
    const { pass } = entry;
    const { identifiers, slots } = pass.objects ? objectIdentifierSlots(renderer, pass.objects) : { identifiers: [], slots: [] };
    const readsObjectIds = identifiers.length > 0 || Boolean(pass.needs?.includes('objectId'));
    const objectIdView = readsObjectIds
      ? (state.capturedInputs.get('objectId')?.view ?? renderer.webGpuPasses?.colorView ?? null)
      : fallbackRgbaView;
    if (readsObjectIds && !objectIdView) {
      throw new Error('A user pass with objects or needs: ["objectId"] requires the objectId pass first. Call renderer.render({ ...frame, pass: "objectId" }) before renderer.render(frame).');
    }

    const packed = packUserPassUniforms(passUniformScratch, {
      inverseViewProjection: renderer.inverseViewProjection,
      resolution: placement.resolution ?? [passWidth, passHeight],
      time: frame.passTime ?? frame.time ?? 0,
      cameraEye: frame.eye ?? ORIGIN,
      uvScale: placement.uvScale,
      uvOffset: placement.uvOffset,
      targetWidth: passWidth,
      targetHeight: passHeight,
      identifiers,
      slots,
      uniformNames: entry.uniformNames,
      uniforms: pass.uniforms,
    });
    const uniformOffset = passSlot * PASS_UNIFORM_STRIDE;
    device.queue.writeBuffer(passUniformBuffer, uniformOffset, packed);

    const bindEntries = [
      { binding: 0, resource: { buffer: passUniformBuffer, offset: uniformOffset, size: PASS_UNIFORM_BYTES } },
      { binding: 1, resource: inputView },
      { binding: 2, resource: inputLinear ? linearClampSampler : nearestClampSampler },
      { binding: 3, resource: depthView },
      { binding: 4, resource: nearestClampSampler },
      { binding: 5, resource: objectIdView },
    ];
    let binding = 6;
    for (const need of entry.capturedNeeds) {
      bindEntries.push({ binding: binding++, resource: state.capturedInputs.get(need)?.view ?? fallbackRgbaView });
    }
    for (const lutName of entry.lutNames) {
      bindEntries.push({ binding: binding++, resource: paletteTextureView(pass, lutName, pass.luts[lutName]) });
    }

    const bindGroup = device.createBindGroup({
      label: `glaze-webgpu-user-pass-bg-${pass.name}`,
      layout: entry.layout,
      entries: bindEntries,
    });
    const renderPass = encoder.beginRenderPass({
      label: `glaze-webgpu-user-pass-${pass.name}`,
      colorAttachments: [{ view: destinationView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    renderPass.setPipeline(entry.pipeline);
    renderPass.setBindGroup(0, bindGroup);
    renderPass.draw(3);
    renderPass.end();
    return 1;
  }

  function recordCopy(encoder, sourceView, destinationView, offset, auxSlot) {
    const { layout, pipeline } = ensureCopyPipeline();
    auxUniformFloats.fill(0);
    auxUniformFloats[0] = offset?.[0] ?? 0;
    auxUniformFloats[1] = offset?.[1] ?? 0;
    const uniformOffset = auxSlot * AUX_UNIFORM_STRIDE;
    device.queue.writeBuffer(auxUniformBuffer, uniformOffset, auxUniformFloats);
    const bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-user-pass-copy-bg',
      layout,
      entries: [
        { binding: 0, resource: sourceView },
        { binding: 1, resource: nearestClampSampler },
        { binding: 2, resource: { buffer: auxUniformBuffer, offset: uniformOffset, size: AUX_UNIFORM_FLOATS * 4 } },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-user-pass-copy',
      colorAttachments: [{ view: destinationView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    return 1;
  }

  function recordBlockEnlarge(encoder, sourceView, destinationView, blockSize, effectiveOrigin, width, height, auxSlot) {
    const { layout, pipeline } = ensureEnlargePipeline();
    auxUniformFloats.fill(0);
    auxUniformFloats[0] = effectiveOrigin[0];
    auxUniformFloats[1] = effectiveOrigin[1];
    auxUniformFloats[2] = blockSize;
    auxUniformFloats[4] = width;
    auxUniformFloats[5] = height;
    const uniformOffset = auxSlot * AUX_UNIFORM_STRIDE;
    device.queue.writeBuffer(auxUniformBuffer, uniformOffset, auxUniformFloats);
    const bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-user-pass-enlarge-bg',
      layout,
      entries: [
        { binding: 0, resource: sourceView },
        { binding: 1, resource: { buffer: auxUniformBuffer, offset: uniformOffset, size: AUX_UNIFORM_FLOATS * 4 } },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-user-pass-enlarge',
      colorAttachments: [{ view: destinationView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    return 1;
  }

  function recordAntialias(encoder, sourceView, destinationView) {
    const { layout, pipeline } = ensureAntialiasPipeline();
    const bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-user-pass-fxaa-bg',
      layout,
      entries: [{ binding: 0, resource: sourceView }],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-user-pass-fxaa',
      colorAttachments: [{ view: destinationView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    return 1;
  }

  function recordUserPasses(encoder, entries, frame, capture, width, height, finalOutputView) {
    let drawCalls = 0;
    let auxSlot = 0;
    const needsDepth = entries.some(entry => entry.usesDepth);
    const depthView = needsDepth && renderer.msaaDepthView
      ? recordDepthResolve(encoder, width, height)
      : fallbackDepthView;
    if (needsDepth && renderer.msaaDepthView) drawCalls += 1;

    const steps = planUserPassSteps(entries.map(entry => entry.pass), effectiveAntialias());
    const antialiasLast = steps[steps.length - 1]?.kind === 'antialias';
    let input = capture;
    let inputLinear = !renderer.pixelGrid?.active;
    let drewToOutput = false;
    let finalOffset = null;

    entries.forEach((entry, index) => {
      const isLast = index === entries.length - 1;
      const offset = entry.pass.offset;
      const hasOffset = Boolean(offset && (offset[0] !== 0 || offset[1] !== 0));
      const block = gridBlock(entry.pass);
      if (block) {
        const { size, origin } = block;
        const effectiveOrigin = enlargedBlockOrigin(origin, size, offset);
        const columns = Math.ceil((width + origin[0]) / size);
        const rows = Math.ceil((height + origin[1]) / size);
        const target = takeTarget(columns, rows, input.texture);
        const centring = size % 2 === 0 ? 0.5 : 0;
        drawCalls += recordPassDraw(encoder, entry, index, input.view, inputLinear, depthView, columns, rows, frame, {
          uvScale: [columns * size / width, rows * size / height],
          uvOffset: [-(origin[0] + centring) / width, -(origin[1] + centring) / height],
          resolution: [width / size, height / size],
        }, target.view);
        drewToOutput = isLast && !antialiasLast;
        const enlarged = drewToOutput ? null : takeTarget(width, height, input.texture, target.texture);
        drawCalls += recordBlockEnlarge(encoder, target.view, enlarged ? enlarged.view : finalOutputView, size, effectiveOrigin, width, height, auxSlot++);
        input = enlarged;
        inputLinear = false;
        finalOffset = null;
        return;
      }

      const fullSize = entry.pass.scale === 1 || Boolean(renderer.pixelGrid?.active);
      const directToOutput = isLast && fullSize && !antialiasLast && !hasOffset;
      const passWidth = fullSize ? width : Math.max(1, Math.round(width * entry.pass.scale));
      const passHeight = fullSize ? height : Math.max(1, Math.round(height * entry.pass.scale));
      const target = directToOutput ? null : takeTarget(passWidth, passHeight, input.texture);
      drawCalls += recordPassDraw(encoder, entry, index, input.view, inputLinear, depthView, passWidth, passHeight, frame, FULL_FRAME_PLACEMENT, target ? target.view : finalOutputView);
      if (hasOffset && (!isLast || antialiasLast)) {
        const enlarged = takeTarget(width, height, target.texture);
        drawCalls += recordCopy(encoder, target.view, enlarged.view, offset, auxSlot++);
        input = enlarged;
        finalOffset = null;
      } else {
        input = target;
        finalOffset = hasOffset ? offset : null;
      }
      inputLinear = false;
      drewToOutput = directToOutput;
    });

    if (antialiasLast) drawCalls += recordAntialias(encoder, input.view, finalOutputView);
    else if (!drewToOutput) drawCalls += recordCopy(encoder, input.view, finalOutputView, finalOffset, auxSlot++);

    prunePalettes();
    pruneTargets();
    return drawCalls;
  }

  function releaseTargets() {
    state.capture?.texture?.destroy?.();
    state.capture = null;
    state.depthResolved?.texture?.destroy?.();
    state.depthResolved = null;
    state.pool.forEach(target => releaseTarget(target));
    state.pool = [];
    state.capturedInputs.forEach(entry => entry.texture?.destroy?.());
    state.capturedInputs.clear();
  }

  function dispose() {
    releaseTargets();
    state.paletteTextures.forEach(entry => entry.texture?.destroy?.());
    state.paletteTextures.clear();
    state.entries = [];
    state.passLayouts.clear();
    state.depthResolvePipelines.clear();
    state.copyPipeline = null;
    state.enlargePipeline = null;
    state.antialiasPipeline = null;
    passUniformBuffer?.destroy?.();
    auxUniformBuffer?.destroy?.();
    fallbackRgbaTexture?.destroy?.();
    fallbackDepthTexture?.destroy?.();
  }

  let objectIdDrawn = false;
  const baseRender = renderer.render.bind(renderer);
  renderer.render = function renderWithWebGpuUserPasses(frame, outerPostTarget = null) {
    if (frame?.pass !== undefined) {
      const result = baseRender(frame, outerPostTarget);
      objectIdDrawn = frame.pass === 'objectId';
      return result;
    }
    const active = state.passes.length > 0 && !frame?.reflectionTarget && !frame?.emissionMaskPass && !frame?.linearOutput && !this.benchmark;
    if (!active) return baseRender(frame, outerPostTarget);

    const entries = compiledEntries();
    const allNeeds = new Set(state.passes.flatMap(pass => pass.needs ?? []));
    const capturedNeeds = CAPTURED_ORDER.filter(need => allNeeds.has(need));
    const wantsObjectIds = allNeeds.has('objectId') || state.passes.some(pass => pass.objects);
    const drawsObjectIds = wantsObjectIds && (capturedNeeds.length > 0 || !objectIdDrawn);

    if ((capturedNeeds.length > 0 || wantsObjectIds) && !renderer.passSupport) {
      throw new Error('A pass with needs or objects reads the render passes. Fix: call installRenderPasses(renderer) from crucible/addons/render-passes first.');
    }

    const width = Math.max(1, renderer.canvas.width || 300);
    const height = Math.max(1, renderer.canvas.height || 150);

    try {
      for (const need of capturedNeeds) {
        baseRender({ ...frame, pass: need, previousCamera: undefined }, { skipCopy: true });
        copyPassOutputTo(need, width, height);
      }
      if (drawsObjectIds) {
        baseRender({ ...frame, pass: 'objectId', previousCamera: undefined }, { skipCopy: true });
        copyPassOutputTo('objectId', width, height);
      } else if (wantsObjectIds && objectIdDrawn) {
        if (!copyPassOutputTo('objectId', width, height)) {
          baseRender({ ...frame, pass: 'objectId', previousCamera: undefined }, { skipCopy: true });
          copyPassOutputTo('objectId', width, height);
        }
      }
    } finally {
      objectIdDrawn = false;
    }

    const capture = ensureCaptureTarget(width, height);
    return baseRender(frame, {
      view: capture.view,
      format: outputFormat,
      present: encoder => {
        const finalOutputView = outerPostTarget ? outerPostTarget.view : renderer.backend.context.getCurrentTexture().createView();
        let drawCalls = recordUserPasses(encoder, entries, frame, capture, width, height, finalOutputView);
        if (outerPostTarget?.present) drawCalls += outerPostTarget.present(encoder);
        return drawCalls;
      },
    });
  };

  renderer.postStages ??= [];
  renderer.postStages.push({
    name: 'User passes',
    needsDepth: (_renderer, frame) => state.passes.length > 0 && state.entries.some(entry => entry.usesDepth) && !renderer.benchmark && frame?.pass === undefined && !frame?.reflectionTarget,
    releaseTargets,
    dispose,
  });

  renderer.userPasses = {
    set(passes) {
      const key = JSON.stringify(passes);
      if (key === state.key) return;
      state.passes = normalizeUserPasses(passes);
      state.key = key;
    },
    setAntialias(mode) {
      state.antialias = normalizePostPassesAntialias(mode);
    },
    get passes() {
      return structuredClone(state.passes);
    },
  };
  return renderer;
}
