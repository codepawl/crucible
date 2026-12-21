// Lazy WebGPU material.snippet runtime (#4363): translates materialHook (4-arg and 5-arg with time) and waterHook
// (WaterInputs), packs snippet uniforms into the batch clip uniform buffer, splices WGSL into lit, shadow, object-ID
// and render-pass shaders, and updates uniform values in place on updateParts().
import { CLIP_BLOCK_FLOATS } from './glaze-webgpu-clip-planes.js';
import { createWebGpuShadowShader, createWebGpuTintShadowShader } from './glaze-webgpu-shaders.js';
import { WATER_INPUTS_WGSL, translateMaterialSnippet } from './glaze-webgpu-snippet-support.js';

const POSITION_VERTEX_LAYOUT = { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] };
const UV_VERTEX_LAYOUT = { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] };

function writeSnippetUniformBytes(snippet, translated, floatView, intView, viewport = null) {
  floatView.fill(0);
  const uniforms = snippet.uniforms ?? {};
  translated.uniformNames.forEach((name, index) => {
    const base = index * 4;
    const entry = uniforms[name];
    const type = translated.uniformTypes[name];
    const value = entry?.value;
    if (type === 'float') {
      floatView[base] = Number(value ?? 0);
    } else if (type === 'int') {
      intView[base] = (value ?? 0) | 0;
    } else if (Array.isArray(value)) {
      for (let channel = 0; channel < value.length && channel < 4; channel++) {
        floatView[base + channel] = Number(value[channel] ?? 0);
      }
    }
  });
  if (translated.usesFragCoord && viewport) {
    const viewportBase = translated.uniformNames.length * 4;
    floatView[viewportBase] = viewport[0];
    floatView[viewportBase + 1] = viewport[1];
  }
}

function sameBytes(left, right) {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/** Builds WGSL splice pieces for lit, shadow, object-ID and render-pass shaders. */
export function buildSnippetShaderParts(translated, padVec4Count = 0) {
  const fragCoordDecl = translated.usesFragCoord ? 'var<private> u67_fragCoord: vec4<f32>;\n' : '';
  const waterStruct = translated.hasWaterHook ? WATER_INPUTS_WGSL : '';
  const declarations = `${fragCoordDecl}${waterStruct}${translated.code}\n`;
  const padField = padVec4Count > 0 ? `\n  u67_snipPad: array<vec4<f32>, ${padVec4Count}>,` : '';
  const shadowClipFields = `${padField}${translated.clipFields}`;
  const timeArgument = translated.takesTime ? ', frame.skyTopAndTime.w' : '';
  const initFragCoord = translated.usesFragCoord
    ? '  u67_fragCoord = vec4<f32>(input.clipPosition.x, clip.u67_snipViewport.y - input.clipPosition.y, input.clipPosition.z, input.clipPosition.w);\n'
    : '';
  const initShadowFragCoord = translated.usesFragCoord
    ? '  u67_fragCoord = input.clipPosition;\n'
    : '';
  return Object.freeze({
    key: `${translated.key}:p${padVec4Count}`,
    hasMaterialHook: translated.hasMaterialHook,
    hasWaterHook: translated.hasWaterHook,
    takesTime: translated.takesTime,
    usesFragCoord: translated.usesFragCoord,
    clipFields: translated.clipFields,
    shadowClipFields,
    declarations,
    initFragCoord,
    initShadowFragCoord,
    litHookCall: translated.hasMaterialHook
      ? `  u67_materialHook(&color, &textureAlpha, input.textureUv, input.worldPosition${timeArgument});\n`
      : '',
    shadowHookCall: translated.hasMaterialHook
      ? `  u67_materialHook(&hookColor, &hookAlpha, input.textureUv, input.worldPosition${timeArgument});\n`
      : '',
    waterHookCall: translated.hasWaterHook
      ? '  u67_waterHook(&radiance, WaterInputs(normal, viewDirection, waterFoam, 0.0, frame.skyTopAndTime.w, clamp(dot(normal, normalize(lightDirection)), 0.0, 1.0) * visibility));\n'
      : '',
  });
}

/** Creates per-batch snippet uniform state and writes initial uniform values into `batch.clipBuffer`. */
export function createBatchSnippet(renderer, material, clipBuffer, precedingExtraFloats) {
  const snippet = material?.snippet;
  if (!snippet) return null;
  const translated = translateMaterialSnippet(snippet);
  if (!translated.ok) {
    throw new Error(`WebGPUGlazeRenderer: material snippet failed to translate: ${translated.reason}`);
  }
  const padVec4Count = Math.floor(precedingExtraFloats / 4);
  const byteOffset = (CLIP_BLOCK_FLOATS + precedingExtraFloats) * 4;
  const floatCount = translated.floatCount;
  let backingBuffer = null;
  let floatView = null;
  let intView = null;
  let byteView = null;
  let lastBytes = null;
  if (floatCount > 0) {
    backingBuffer = new ArrayBuffer(floatCount * 4);
    floatView = new Float32Array(backingBuffer);
    intView = new Int32Array(backingBuffer);
    byteView = new Uint8Array(backingBuffer);
    const viewport = translated.usesFragCoord ? [Math.max(1, renderer.targetWidth || 300), Math.max(1, renderer.targetHeight || 150)] : null;
    writeSnippetUniformBytes(snippet, translated, floatView, intView, viewport);
    renderer.device.queue.writeBuffer(clipBuffer, byteOffset, backingBuffer);
    lastBytes = byteView.slice();
  }
  const shaderParts = buildSnippetShaderParts(translated, padVec4Count);
  return {
    feature: snippet.feature ?? translated.key,
    shaderKey: shaderParts.key,
    hasMaterialHook: translated.hasMaterialHook,
    hasWaterHook: translated.hasWaterHook,
    takesTime: translated.takesTime,
    usesFragCoord: translated.usesFragCoord,
    translated,
    shaderParts,
    clipBuffer,
    byteOffset,
    viewportByteOffset: byteOffset + translated.uniformNames.length * 16,
    backingBuffer,
    floatView,
    intView,
    byteView,
    lastBytes,
    lastViewportWidth: renderer.targetWidth || 0,
    lastViewportHeight: renderer.targetHeight || 0,
  };
}

/** Validates same snippet feature and uploads changed uniform values in place during `updateParts`. Returns true if shadows need redraw. */
export function updateBatchSnippet(renderer, batch) {
  const part = batch.parts[0];
  const incoming = part?.material?.snippet ?? null;
  const existing = batch.snippet;
  if (!existing && !incoming) return false;
  if (!existing || !incoming || (incoming.feature ?? null) !== existing.feature) {
    throw new Error(`Material snippet changes require a new renderer: ${part?.name ?? 'part'}. Fix: build a new WebGPUGlazeRenderer when adding, removing or editing snippet code.`);
  }
  if (existing.floatView === null) return false;
  const viewport = existing.usesFragCoord ? [existing.lastViewportWidth || renderer.targetWidth || 300, existing.lastViewportHeight || renderer.targetHeight || 150] : null;
  writeSnippetUniformBytes(incoming, existing.translated, existing.floatView, existing.intView, viewport);
  if (sameBytes(existing.byteView, existing.lastBytes)) return false;
  existing.lastBytes.set(existing.byteView);
  renderer.device.queue.writeBuffer(existing.clipBuffer, existing.byteOffset, existing.backingBuffer);
  return existing.hasMaterialHook && !batch.floor && (batch.castShadow || batch.castsTintedShadow);
}

/** Updates snippet viewport uniforms (when `gl_FragCoord` is used) and marks shadows dirty when animated snippet time changes. */
export function syncSnippetFrame(renderer, frame, width, height) {
  const frameTime = frame.time ?? 0;
  let hasTimedShadowCaster = false;
  for (const batch of renderer.batches) {
    const snippet = batch.snippet;
    if (!snippet) continue;
    if (snippet.hasMaterialHook && snippet.takesTime && !batch.floor && (batch.castShadow || batch.castsTintedShadow)) {
      hasTimedShadowCaster = true;
    }
    if (snippet.usesFragCoord && (snippet.lastViewportWidth !== width || snippet.lastViewportHeight !== height)) {
      snippet.lastViewportWidth = width;
      snippet.lastViewportHeight = height;
      const viewport = new Float32Array([width, height, 0, 0]);
      renderer.device.queue.writeBuffer(snippet.clipBuffer, snippet.viewportByteOffset, viewport);
    }
  }
  if (hasTimedShadowCaster && renderer.lastSnippetShadowTime !== frameTime) {
    renderer.lastSnippetShadowTime = frameTime;
    renderer.shadowsDirty = true;
  }
}

/** Looks up or lazily compiles a shadow pipeline variant for a batch carrying a `materialHook` snippet. */
export function getOrCreateSnippetShadowPipeline(device, pipelines, layouts, { snippet, deformed, canopy = 0, depthBias, depthBiasSlopeScale, clip = false }) {
  const cache = pipelines.snippetShadowPipelines ??= new Map();
  const sway = canopy === 1 || canopy === 2;
  const impostor = canopy >= 3;
  const key = `${snippet.shaderKey}:${deformed ? 1 : 0}:${sway ? 1 : 0}:${impostor ? 1 : 0}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const bindGroupLayouts = [
    layouts.shadowFrameBindGroupLayout,
    layouts.instanceBindGroupLayout,
    layouts.materialBindGroupLayout,
    ...(deformed ? [layouts.deformBindGroupLayout] : []),
  ];
  const module = device.createShaderModule({
    label: `glaze-webgpu-snippet-shadow-${key}`,
    code: createWebGpuShadowShader({ alphaMask: true, deformed, clip, sway, impostor, snippet: snippet.shaderParts }),
  });
  const pipeline = device.createRenderPipeline({
    label: `glaze-webgpu-snippet-shadow-pipeline-${key}`,
    layout: device.createPipelineLayout({ bindGroupLayouts }),
    vertex: { module, entryPoint: 'vertexMain', buffers: [POSITION_VERTEX_LAYOUT, UV_VERTEX_LAYOUT] },
    fragment: { module, entryPoint: 'fragmentMaskMain', targets: [] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias, depthBiasSlopeScale },
  });
  cache.set(key, pipeline);
  return pipeline;
}

/** Looks up or lazily compiles a translucent tint-shadow pipeline variant for a batch carrying a `materialHook` snippet. */
export function getOrCreateSnippetTintShadowPipeline(device, pipelines, layouts, { snippet, deformed, clip = false }) {
  const cache = pipelines.snippetTintShadowPipelines ??= new Map();
  const key = `${snippet.shaderKey}:${deformed ? 1 : 0}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const bindGroupLayouts = [
    layouts.tintFrameBindGroupLayout,
    layouts.instanceBindGroupLayout,
    layouts.materialBindGroupLayout,
    ...(deformed ? [layouts.deformBindGroupLayout] : []),
  ];
  const module = device.createShaderModule({
    label: `glaze-webgpu-snippet-tint-shadow-${key}`,
    code: createWebGpuTintShadowShader({ deformed, clip, snippet: snippet.shaderParts }),
  });
  const pipeline = device.createRenderPipeline({
    label: `glaze-webgpu-snippet-tint-shadow-pipeline-${key}`,
    layout: device.createPipelineLayout({ bindGroupLayouts }),
    vertex: { module, entryPoint: 'vertexMain', buffers: [POSITION_VERTEX_LAYOUT, UV_VERTEX_LAYOUT] },
    fragment: {
      module,
      entryPoint: 'fragmentMain',
      targets: [{
        format: 'rgba16float',
        blend: {
          color: { srcFactor: 'zero', dstFactor: 'src', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'min' },
        },
      }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  cache.set(key, pipeline);
  return pipeline;
}
