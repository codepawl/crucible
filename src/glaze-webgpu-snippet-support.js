// Lightweight WebGPU support check and shared GLSL->WGSL translation cache for material.snippet (#4363).
// Imported by src/glaze-webgpu-support.js; heavy pipeline/uniform runtime stays in lazy src/glaze-webgpu-material-snippet.js.
import { isWebGpuGlass } from './glaze-webgpu-glass.js';
import { translateGlslSnippetToWgsl } from './glaze-webgpu-glsl-to-wgsl.js';

export const WATER_INPUTS_FIELDS = Object.freeze({
  normal: 'vec3',
  view: 'vec3',
  foam: 'float',
  depthBelow: 'float',
  time: 'float',
  lit: 'float',
});

export const WATER_INPUTS_WGSL = `struct WaterInputs {
  normal: vec3<f32>,
  view: vec3<f32>,
  foam: f32,
  depthBelow: f32,
  time: f32,
  lit: f32,
};
`;

const MATERIAL_HOOK_PATTERN = /\bvoid\s+materialHook\s*\(\s*inout\s+vec3\s+[A-Za-z_]\w*\s*,\s*inout\s+float\s+[A-Za-z_]\w*\s*,\s*vec2\s+[A-Za-z_]\w*\s*,\s*vec3\s+[A-Za-z_]\w*\s*(?:,\s*float\s+[A-Za-z_]\w*\s*)?\)\s*\{/;
const MATERIAL_HOOK_TIME_PATTERN = /\bvoid\s+materialHook\s*\([^)]*,\s*float\s+[A-Za-z_]\w*\s*\)\s*\{/;
const WATER_HOOK_PATTERN = /\bvoid\s+waterHook\s*\(\s*inout\s+vec3\s+[A-Za-z_]\w*\s*,\s*WaterInputs\s+[A-Za-z_]\w*\s*\)\s*\{/;
const SUPPORTED_UNIFORM_TYPES = new Set(['float', 'int', 'vec2', 'vec3', 'vec4']);
const UNIFORM_SUFFIX = Object.freeze({ float: '.x', int: '.x', vec2: '.xy', vec3: '.xyz', vec4: '' });
const UNIFORM_WGSL_SLOT = Object.freeze({ float: 'vec4<f32>', int: 'vec4<i32>', vec2: 'vec4<f32>', vec3: 'vec4<f32>', vec4: 'vec4<f32>' });

const TRANSLATION_CACHE_LIMIT = 64;
const translationCache = new Map();

function uniformEntriesOf(snippet) {
  const uniforms = snippet?.uniforms;
  if (!uniforms || typeof uniforms !== 'object' || Array.isArray(uniforms)) return [];
  return Object.entries(uniforms).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

function snippetCacheKey(snippet, entries) {
  const signature = entries.map(([name, entry]) => `${name}:${entry?.type ?? ''}`).join(',');
  return `${snippet.feature ?? ''}|${snippet.mask ?? ''}|${signature}|${snippet.fragment}`;
}

/**
 * Translates a normalized material snippet into WGSL and caches the result.
 * Returns `{ ok: true, code, hasMaterialHook, hasWaterHook, takesTime, usesFragCoord, uniformNames, uniformTypes, key, clipFields }`
 * or `{ ok: false, reason }`.
 */
export function translateMaterialSnippet(snippet) {
  if (!snippet || typeof snippet !== 'object' || Array.isArray(snippet) || typeof snippet.fragment !== 'string' || snippet.fragment.trim() === '') {
    return { ok: false, reason: 'material snippet needs a normalized snippet with fragment source' };
  }
  if (snippet.mask !== undefined && snippet.mask !== 'map') {
    return { ok: false, reason: 'material snippet mask must be "map"' };
  }
  const entries = uniformEntriesOf(snippet);
  if (snippet.uniforms !== undefined && (typeof snippet.uniforms !== 'object' || snippet.uniforms === null || Array.isArray(snippet.uniforms))) {
    return { ok: false, reason: 'material snippet uniforms must be an object' };
  }
  for (const [name, entry] of entries) {
    if (!entry || typeof entry !== 'object' || !SUPPORTED_UNIFORM_TYPES.has(entry.type)) {
      return { ok: false, reason: `material snippet uniform "${name}" has an unsupported type` };
    }
  }
  const hasMaterialHook = MATERIAL_HOOK_PATTERN.test(snippet.fragment);
  const hasWaterHook = WATER_HOOK_PATTERN.test(snippet.fragment);
  if (!hasMaterialHook && !hasWaterHook) {
    return { ok: false, reason: 'material snippet must define materialHook or waterHook' };
  }
  const cacheKey = snippetCacheKey(snippet, entries);
  const cached = translationCache.get(cacheKey);
  if (cached) return cached;

  const uniforms = {};
  for (const [name, entry] of entries) {
    uniforms[name] = { type: entry.type, expr: `clip.u67_u_${name}${UNIFORM_SUFFIX[entry.type]}` };
  }
  const samplers = snippet.mask === 'map'
    ? { snippetMask: { texture: 'baseMap', sampler: 'baseSampler' } }
    : {};
  const structs = hasWaterHook ? { WaterInputs: WATER_INPUTS_FIELDS } : {};
  const translated = translateGlslSnippetToWgsl(snippet.fragment, {
    uniforms,
    samplers,
    structs,
    builtins: { gl_FragCoord: 'u67_fragCoord' },
    entryRewrite: { materialHook: 'u67_materialHook', waterHook: 'u67_waterHook' },
    prefix: 'u67_snip_',
  });
  let result;
  if (!translated.ok) {
    result = { ok: false, reason: translated.reason };
  } else {
    const uniformNames = entries.map(([name]) => name);
    const uniformTypes = Object.fromEntries(entries.map(([name, entry]) => [name, entry.type]));
    const clipFields = [
      ...entries.map(([name, entry]) => `\n  u67_u_${name}: ${UNIFORM_WGSL_SLOT[entry.type]},`),
      ...(translated.usesFragCoord ? ['\n  u67_snipViewport: vec4<f32>,'] : []),
    ].join('');
    result = Object.freeze({
      ok: true,
      code: translated.code,
      hasMaterialHook,
      hasWaterHook,
      takesTime: hasMaterialHook && MATERIAL_HOOK_TIME_PATTERN.test(snippet.fragment),
      usesFragCoord: translated.usesFragCoord,
      uniformNames,
      uniformTypes,
      key: snippet.feature ?? cacheKey,
      clipFields,
      floatCount: (uniformNames.length + (translated.usesFragCoord ? 1 : 0)) * 4,
    });
  }
  if (translationCache.size >= TRANSLATION_CACHE_LIMIT) {
    translationCache.delete(translationCache.keys().next().value);
  }
  translationCache.set(cacheKey, result);
  return result;
}

/** Refusal reason for `material.snippet` on WebGPU, or null when WebGPU draws it. */
export function materialSnippetRefusal(part) {
  const material = part?.material;
  const snippet = material?.snippet;
  if (snippet === undefined || snippet === null) return null;
  if (isWebGpuGlass(material)) return 'material snippets on transmissive glass need the glass shader';
  if (material.layers && snippet?.mask === 'map') return 'material snippet mask cannot combine with splat layers';
  const translated = translateMaterialSnippet(snippet);
  if (!translated.ok) return `material snippet cannot translate to WGSL: ${translated.reason}`;
  return null;
}

/** Batch key for material.snippet: separates different snippets and different uniform values into distinct batches. */
export function materialSnippetBatchKey(material) {
  const snippet = material?.snippet;
  if (!snippet) return '';
  const values = uniformEntriesOf(snippet).map(([name, entry]) => `${name}=${JSON.stringify(entry?.value ?? null)}`).join(',');
  return `${snippet.feature ?? ''}:${snippet.mask ?? ''}:${values}`;
}

/** Number of float32 slots appended to ClipBlock for this material's snippet uniforms (0 when absent). */
export function materialSnippetExtraFloatCount(material) {
  const snippet = material?.snippet;
  if (!snippet) return 0;
  const translated = translateMaterialSnippet(snippet);
  return translated.ok ? translated.floatCount : 0;
}
