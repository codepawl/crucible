import { uploadCrowdPoses } from './glaze-webgpu-crowd-pose.js';
// Object ID readback on WebGPU (#4364). It draws the same ID image as the WebGL2 object ID pass: one ID per part, numbered
// by `objectIdOrder`, written as red + 256 * green + 65536 * blue into an 8-bit target without multisampling, background 0.
// The pixels come back as `gl.readPixels` returns them, so a caller decodes both backends with the same code.

import { drawRanked, rankedPositionWgsl, updateWaterRanks, writeReversedViewProjection } from './glaze-webgpu-flush.js';
import { applyProjection } from './camera.js';
import { mat4 } from 'gl-matrix';
import { CLIP_BINDING, CLIP_BINDINGS_WGSL, batchBindingsWgsl } from './glaze-webgpu-clip-planes.js';
import { COLOR_VERTEX_LAYOUT } from './glaze-webgpu-vertex-colors.js';
import { FRAME_UNIFORMS_WGSL, FRAME_UNIFORM_OFFSETS, INSTANCE_STRUCT_WGSL, vertexDeformConfig } from './glaze-webgpu-shaders.js';
import { ASSEMBLY_VERTEX_WGSL, EXPLOSION_VERTEX_WGSL } from './glaze-webgpu-tags.js';
import { DEFAULT_WIND_STRENGTH, IMPOSTOR_VERTEX_FUNCTIONS_WGSL, WIND_FUNCTIONS_WGSL } from './glaze-webgpu-foliage.js';
import { loopSecondsOf } from './seamless-loop.js';
import { gpuBufferUsageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { OBJECT_ID_BLEND_CUTOFF, bottomUpPixels, idPassAlphaFactor, objectIdOrder, partTakesObjectId, objectNamesOf, objectNodesOf, paddedBytesPerRow } from './object-id-order.js';

const MAP_MODE_READ = 0x0001;
const POSITION_LAYOUT = { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] };
const UV_LAYOUT = { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] };

/** WGSL for the object ID pass: the alpha-mask shadow shader's vertex path, a cutout test and the ID as colour. */
export function createWebGpuObjectIdShader({ deformed = false, clip = false, swell = '', reversedDepth = false, vertexAlpha = false, sway = false, impostor = false, snippet = null } = {}) {
  const { deformHead, vertexIndexArg, worldExpr } = vertexDeformConfig(deformed);
  const canopyHead = impostor ? IMPOSTOR_VERTEX_FUNCTIONS_WGSL : (sway ? WIND_FUNCTIONS_WGSL : '');
  const needsWorldPosition = clip || Boolean(snippet);
  const clipBindings = snippet?.shadowClipFields
    ? batchBindingsWgsl(snippet.shadowClipFields)
    : (clip ? CLIP_BINDINGS_WGSL : '');
  const snippetHeader = snippet ? 'diagnostic(off, derivative_uniformity);\n' : '';
  const worldStep = impostor
    ? `  let card = impostorCard(position, uv, instance.modelMatrix, frame.inverseViewProjection * vec4<f32>(0.0, 0.0, 1.0, 0.0), frame.skyTopAndTime.w, frame.windAndLoop.x * instance.normalColumn2.w);
  let world = vec4<f32>(card.worldPosition, 1.0);
  let idUv = card.atlasUv + step(vec2<f32>(0.5), card.viewBlend.xy) * card.viewBlend.zw;`
    : (sway
      ? `${ASSEMBLY_VERTEX_WGSL}${EXPLOSION_VERTEX_WGSL}  let world = vec4<f32>(explodedWorld.xyz + windOffset(position, explodedWorld.xyz, uv, instance.surfaceAndFlags.z, frame.skyTopAndTime.w, frame.windAndLoop.x * instance.normalColumn2.w, frame.windAndLoop.y, frame.explosionCenter.w), explodedWorld.w);
  let idUv = uv;`
      : `${ASSEMBLY_VERTEX_WGSL}${EXPLOSION_VERTEX_WGSL}  ${swell ? 'var' : 'let'} world = explodedWorld;${swell}
  let idUv = uv;`);
  return `${snippetHeader}${FRAME_UNIFORMS_WGSL}
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;
@group(1) @binding(1) var<storage, read> objectIds: array<vec2<f32>>;
@group(2) @binding(0) var baseMap: texture_2d<f32>;
@group(2) @binding(1) var baseSampler: sampler;
${clipBindings}${deformHead}${canopyHead}${snippet?.declarations ?? ''}
struct IdVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) textureUv: vec2<f32>,
  @location(1) @interpolate(flat) identifier: u32,
  @location(2) @interpolate(flat) alphaFlags: vec4<f32>,${needsWorldPosition ? '\n  @location(3) worldPosition: vec3<f32>,' : ''}${vertexAlpha ? '\n  @location(4) vertexAlpha: f32,' : ''}${snippet ? '\n  @location(5) @interpolate(flat) baseColor: vec3<f32>,' : ''}
};

@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
  @location(2) uv: vec2<f32>,${vertexAlpha ? '\n  @location(8) vertexColor: vec4<f32>,' : ''}
  @builtin(instance_index) drawIndex: u32,
${vertexIndexArg}) -> IdVertexOutput {
  let instanceIndex = drawIndex & 0xffffffu;
  let instance = instances[instanceIndex];
  ${worldExpr}
${worldStep}
${rankedPositionWgsl(reversedDepth)}
  var output: IdVertexOutput;
  output.clipPosition = clipPosition;
  output.textureUv = idUv;
  output.identifier = u32(objectIds[instanceIndex].x);
  output.alphaFlags = vec4<f32>(instance.alphaAndMaterial.y, instance.alphaAndMaterial.z, instance.emissiveAndBaseMap.w, objectIds[instanceIndex].y);${needsWorldPosition ? '\n  output.worldPosition = world.xyz;' : ''}${vertexAlpha ? '\n  output.vertexAlpha = vertexColor.a;' : ''}${snippet ? '\n  output.baseColor = instance.colorAndMetallic.rgb;' : ''}
  return output;
}

@fragment
fn fragmentMain(input: IdVertexOutput) -> @location(0) vec4<f32> {${clip ? '\n  discardClipped(input.worldPosition);' : ''}${snippet?.initFragCoord ? `\n${snippet.initFragCoord}` : ''}
  let alphaMode = input.alphaFlags.y;
  let sampledBase = textureSample(baseMap, baseSampler, input.textureUv);${snippet ? `
  let hasBaseMap = input.alphaFlags.z > 0.5;
  var hookColor = input.baseColor * select(vec3<f32>(1.0), sampledBase.rgb, hasBaseMap);
  var hookAlpha = select(1.0, sampledBase.a, hasBaseMap);
${snippet.shadowHookCall}  if (alphaMode > 0.5 && alphaMode < 2.5) {
    let textureAlpha = hookAlpha * input.alphaFlags.w${vertexAlpha ? ' * input.vertexAlpha' : ''};
    let cutoff = select(${OBJECT_ID_BLEND_CUTOFF.toFixed(1)}, input.alphaFlags.x, alphaMode < 1.5);
    if (textureAlpha < cutoff) {
      discard;
    }
  }` : `
  let sampledAlpha = sampledBase.a;
  if (alphaMode > 0.5 && alphaMode < 2.5) {
    let textureAlpha = select(1.0, sampledAlpha, input.alphaFlags.z > 0.5) * input.alphaFlags.w${vertexAlpha ? ' * input.vertexAlpha' : ''};
    let cutoff = select(${OBJECT_ID_BLEND_CUTOFF.toFixed(1)}, input.alphaFlags.x, alphaMode < 1.5);
    if (textureAlpha < cutoff) {
      discard;
    }
  }`}
  let identifier = input.identifier;
  return vec4<f32>(f32(identifier & 255u), f32((identifier >> 8u) & 255u), f32((identifier >> 16u) & 255u), 255.0) / 255.0;
}`;
}

function objectIdPipeline(renderer, batch) {
  const { deformed, frontFace, cullMode } = batch;
  const surface = batch.water?.surface === true;
  const vertexAlpha = batch.hasVertexAlpha === true;
  const sway = batch.canopy === 1 || batch.canopy === 2;
  const impostor = batch.canopy >= 3;
  const reversed = Boolean(renderer.reversedDepth);
  const snippet = batch.snippet?.hasMaterialHook ? batch.snippet.shaderParts : null;
  const key = `${surface}:${deformed ? 1 : 0}:${vertexAlpha ? 1 : 0}:${sway ? 1 : 0}:${impostor ? 1 : 0}:${frontFace}:${cullMode}:${reversed ? 1 : 0}:${snippet?.key ?? ''}`;
  const cache = renderer.objectIdPipelines ??= new Map();
  if (cache.has(key)) return cache.get(key);
  const device = renderer.device;
  const layouts = renderer.layouts;
  const bindGroupLayouts = [layouts.skyFrameBindGroupLayout, layouts.instanceBindGroupLayout, layouts.materialBindGroupLayout];
  if (deformed) bindGroupLayouts.push(layouts.deformBindGroupLayout);
  const swell = surface ? renderer.waterModule.waterShaderParts({ surface }).vertexDisplace : '';
  const module = device.createShaderModule({ label: `glaze-webgpu-object-id-${deformed ? 'deformed' : 'static'}`, code: createWebGpuObjectIdShader({ deformed, clip: renderer.clip.enabled, swell, reversedDepth: reversed, vertexAlpha, sway, impostor, snippet }) });
  const buffers = vertexAlpha ? [POSITION_LAYOUT, UV_LAYOUT, COLOR_VERTEX_LAYOUT] : [POSITION_LAYOUT, UV_LAYOUT];
  const pipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-object-id-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts }),
    vertex: { module, entryPoint: 'vertexMain', buffers },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: 'rgba8unorm' }] },
    // As WebGL2: single-sided batches cull back faces, and a mirrored batch winds clockwise.
    primitive: { topology: 'triangle-list', cullMode, frontFace },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: reversed ? 'greater' : 'less' },
  });
  cache.set(key, pipeline);
  return pipeline;
}

/** Numbers the parts like WebGL2 and uploads one ID per instance of each batch. Loads the WebGL2 grouping on first use. */
async function ensureObjectIds(renderer) {
  if (renderer.objectIdCache?.parts === renderer.sceneParts.length && renderer.objectIdCache.batches === renderer.batches) return renderer.objectIdCache;
  const { groupParts } = await import('./renderer.js');
  const order = objectIdOrder(renderer.sceneParts, groupParts, renderer.batching !== false).filter(index => {
    const material = renderer.sceneParts[index].material;
    return material?.alphaMode !== 'add' && !(renderer.frameFlush?.mode && material?.transmission > 0);
  });
  const idByScene = new Map(order.map((sceneIndex, index) => [sceneIndex, index + 1]));
  const orderedParts = order.map(sceneIndex => renderer.sceneParts[sceneIndex]);
  const usage = gpuBufferUsageFlags();
  for (const batch of renderer.batches) {
    batch.objectIdBuffer?.destroy?.();
    const identifiers = new Float32Array(batch.partIndices.length * 2);
    batch.partIndices.forEach((sceneIndex, slot) => { identifiers[slot * 2] = idByScene.get(sceneIndex) ?? 0; });
    batch.objectIdValues = identifiers;
    batch.objectIdBuffer = renderer.device.createBuffer({ label: 'glaze-webgpu-object-ids', size: Math.max(4, identifiers.byteLength), usage: usage.STORAGE | usage.COPY_DST });
    renderer.device.queue.writeBuffer(batch.objectIdBuffer, 0, identifiers);
    batch.objectIdBindGroup = renderer.device.createBindGroup({
      layout: renderer.layouts.instanceBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: batch.instanceBuffer } },
        { binding: 1, resource: { buffer: batch.objectIdBuffer } },
        { binding: CLIP_BINDING, resource: { buffer: batch.clipBuffer } },
      ],
    });
  }
  renderer.objectIdCache = { parts: renderer.sceneParts.length, batches: renderer.batches, orderedParts };
  return renderer.objectIdCache;
}

/** The names and node entries of the last object ID numbering, as `passSupport.objectNames()` and `objectNodes()` give on WebGL2. */
export async function webGpuObjectIdTable(renderer) {
  const { orderedParts } = await ensureObjectIds(renderer);
  return { names: objectNamesOf(orderedParts), nodes: objectNodesOf(orderedParts), parts: orderedParts };
}

/**
 * Draws the object ID image for `frame` (a camera: eye, target, up and projection fields) and resolves to RGBA8 bytes,
 * `canvas.width * canvas.height * 4`, bottom row first, as `gl.readPixels` returns the WebGL2 object ID target.
 */
export async function readWebGpuObjectIds(renderer, frame) {
  await ensureObjectIds(renderer);
  uploadCrowdPoses(renderer, frame);
  if (renderer.waterModule || renderer.frameFlush?.mode) updateWaterRanks(renderer, frame);
  // The planes reach the GPU in render() and here, whichever comes first; a moved plane also changes the next frame's shadow map.
  if (renderer.clip.update(renderer.batches)) renderer.shadowsDirty = true;
  const device = renderer.device;
  const width = Math.max(1, renderer.canvas.width || 300);
  const height = Math.max(1, renderer.canvas.height || 150);
  renderer.materialSnippetModule?.syncSnippetFrame(renderer, frame, width, height);
  const view = mat4.lookAt(mat4.create(), frame.eye, frame.target ?? [0, 1.2, 0], frame.up ?? [0, 1, 0]);
  const projection = mat4.create();
  applyProjection(projection, renderer.withFittedNear({ projection: 'perspective', ...frame }), width / height, { world: renderer.world });
  const reversed = Boolean(renderer.reversedDepth);
  const standardViewProjection = mat4.multiply(mat4.create(), projection, view);
  const viewProjection = reversed
    ? writeReversedViewProjection(mat4.create(), mat4.create(), projection, view)
    : standardViewProjection;
  const inverseViewProjection = mat4.invert(mat4.create(), standardViewProjection) ?? mat4.create();
  device.queue.writeBuffer(renderer.frameUniformBuffer, 0, new Float32Array(viewProjection));
  device.queue.writeBuffer(renderer.frameUniformBuffer, FRAME_UNIFORM_OFFSETS.inverseViewProjection * 4, new Float32Array(inverseViewProjection));
  if (reversed) device.queue.writeBuffer(renderer.frameUniformBuffer, FRAME_UNIFORM_OFFSETS.eyeAndExposure * 4, new Float32Array([frame.eye[0], frame.eye[1], frame.eye[2], 1]));
  device.queue.writeBuffer(renderer.frameUniformBuffer, (FRAME_UNIFORM_OFFSETS.skyTopAndTime + 3) * 4, new Float32Array([frame.time ?? 0]));
  const assemblyAmount = Math.max(0, Math.min(1, frame.assemblyAmount ?? 0));
  const explosionProgress = frame.explosionProgress ?? 1;
  const explosionCenter = frame.environment?.explosionCenter ?? renderer.environment?.explosionCenter ?? [0, 0, 0];
  device.queue.writeBuffer(renderer.frameUniformBuffer, (FRAME_UNIFORM_OFFSETS.armorSurfaceAndDeform + 2) * 4, new Float32Array([explosionProgress, assemblyAmount]));
  device.queue.writeBuffer(renderer.frameUniformBuffer, FRAME_UNIFORM_OFFSETS.explosionCenter * 4, new Float32Array([explosionCenter[0], explosionCenter[1], explosionCenter[2], renderer.windHeading ?? 0]));
  device.queue.writeBuffer(renderer.frameUniformBuffer, FRAME_UNIFORM_OFFSETS.windAndLoop * 4, new Float32Array([frame.wind ?? DEFAULT_WIND_STRENGTH, loopSecondsOf(frame, 'wind'), loopSecondsOf(frame, 'water'), loopSecondsOf(frame, 'sky')]));

  const textureUsage = gpuTextureUsageFlags();
  const color = device.createTexture({ label: 'glaze-webgpu-object-id-color', size: [width, height, 1], format: 'rgba8unorm', usage: textureUsage.RENDER_ATTACHMENT | (textureUsage.COPY_SRC ?? 0x01) });
  const depth = device.createTexture({ label: 'glaze-webgpu-object-id-depth', size: [width, height, 1], format: 'depth32float', usage: textureUsage.RENDER_ATTACHMENT });
  const bytesPerRow = paddedBytesPerRow(width);
  const readback = device.createBuffer({ label: 'glaze-webgpu-object-id-readback', size: bytesPerRow * height, usage: 0x0001 | 0x0008 });
  device.pushErrorScope('validation');
  const encoder = device.createCommandEncoder({ label: 'glaze-webgpu-object-id' });
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: color.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    depthStencilAttachment: { view: depth.createView(), depthClearValue: reversed ? 0 : 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
  });
  pass.setBindGroup(0, renderer.skyFrameBindGroup);
  for (const batch of renderer.rankedBatches ?? renderer.batches) {
    if ((renderer.frameFlush?.mode && batch.glass) || !batch.parts.some(partTakesObjectId)) continue;
    batch.parts.forEach((part, slot) => { batch.objectIdValues[slot * 2 + 1] = idPassAlphaFactor(part); });
    device.queue.writeBuffer(batch.objectIdBuffer, 0, batch.objectIdValues);
    pass.setPipeline(objectIdPipeline(renderer, batch));
    pass.setBindGroup(1, batch.objectIdBindGroup);
    pass.setBindGroup(2, batch.materialBindGroup);
    if (batch.deformed) pass.setBindGroup(3, batch.deform.bindGroup);
    pass.setVertexBuffer(0, batch.positionBuffer);
    pass.setVertexBuffer(1, batch.secondBaseUv ? batch.lightUvBuffer : batch.uvBuffer);
    if (batch.hasVertexAlpha) pass.setVertexBuffer(2, batch.colorBuffer);
    pass.setIndexBuffer(batch.indexBuffer, 'uint32');
    drawRanked(pass, batch, batch.instanceCount, 0);
  }
  pass.end();
  encoder.copyTextureToBuffer({ texture: color }, { buffer: readback, bytesPerRow }, [width, height, 1]);
  device.queue.submit([encoder.finish()]);
  const validationError = await device.popErrorScope();
  try {
    if (validationError) throw new Error(`The WebGPU object ID pass failed validation: ${validationError.message}`);
    await readback.mapAsync(globalThis.GPUMapMode?.READ ?? MAP_MODE_READ);
    const padded = new Uint8Array(readback.getMappedRange().slice(0));
    readback.unmap();
    return bottomUpPixels(padded, width, height, bytesPerRow);
  } finally {
    color.destroy?.();
    depth.destroy?.();
    readback.destroy?.();
  }
}
