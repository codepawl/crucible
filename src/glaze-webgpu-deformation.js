import { MAX_MORPH_TARGETS } from './shader-registry.js';
import { selectMorphSlots } from './morph.js';

const DEFORM_SLOT_VEC4_COUNT = MAX_MORPH_TARGETS / 4;
const DEFORM_UNIFORM_FLOATS = 4 + MAX_MORPH_TARGETS * 2;
const DEFORM_UNIFORM_BYTES = DEFORM_UNIFORM_FLOATS * 4;

const FALLBACK_BUFFER_USAGE = {
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
};

const FALLBACK_SHADER_STAGE = {
  VERTEX: 0x1,
};

function bufferUsageFlags() {
  return typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : FALLBACK_BUFFER_USAGE;
}

function shaderStageFlags() {
  return typeof GPUShaderStage !== 'undefined' ? GPUShaderStage : FALLBACK_SHADER_STAGE;
}

export const WEBGPU_DEFORM_WGSL = `
struct DeformUniforms {
  flags: vec4<u32>,
  weights: array<vec4<f32>, ${DEFORM_SLOT_VEC4_COUNT}>,
  targets: array<vec4<u32>, ${DEFORM_SLOT_VEC4_COUNT}>,
};

@group(3) @binding(0) var<uniform> deform: DeformUniforms;
@group(3) @binding(1) var<storage, read> skinInfluences: array<vec4<f32>>;
@group(3) @binding(2) var<storage, read> jointPalette: array<mat4x4<f32>>;
@group(3) @binding(3) var<storage, read> morphDeltas: array<vec4<f32>>;

fn morphDelta(targetIndex: u32, channel: u32, vertexIndex: u32) -> vec3<f32> {
  let vertexCount = deform.flags.z;
  let texelIndex = (targetIndex * vertexCount + vertexIndex) * 2u + channel;
  return morphDeltas[texelIndex].xyz;
}

fn morphedPosition(basePosition: vec3<f32>, vertexIndex: u32) -> vec3<f32> {
  if (deform.flags.y == 0u) {
    return basePosition;
  }
  var result = basePosition;
  let slotCount = min(deform.flags.w, ${MAX_MORPH_TARGETS}u);
  for (var slotIndex = 0u; slotIndex < slotCount; slotIndex += 1u) {
    let vecIndex = slotIndex >> 2u;
    let lane = slotIndex & 3u;
    let weight = deform.weights[vecIndex][lane];
    if (weight != 0.0) {
      let targetIndex = deform.targets[vecIndex][lane];
      result += morphDelta(targetIndex, 0u, vertexIndex) * weight;
    }
  }
  return result;
}

fn morphedNormal(baseNormal: vec3<f32>, vertexIndex: u32) -> vec3<f32> {
  if (deform.flags.y == 0u) {
    return baseNormal;
  }
  var result = baseNormal;
  let slotCount = min(deform.flags.w, ${MAX_MORPH_TARGETS}u);
  for (var slotIndex = 0u; slotIndex < slotCount; slotIndex += 1u) {
    let vecIndex = slotIndex >> 2u;
    let lane = slotIndex & 3u;
    let weight = deform.weights[vecIndex][lane];
    if (weight != 0.0) {
      let targetIndex = deform.targets[vecIndex][lane];
      result += morphDelta(targetIndex, 1u, vertexIndex) * weight;
    }
  }
  let largest = max(max(abs(result.x), abs(result.y)), abs(result.z));
  return select(baseNormal, normalize(result / largest), largest > 0.0);
}

fn skinTransform(vertexIndex: u32) -> mat4x4<f32> {
  if (deform.flags.x == 0u) {
    return mat4x4<f32>(
      vec4<f32>(1.0, 0.0, 0.0, 0.0),
      vec4<f32>(0.0, 1.0, 0.0, 0.0),
      vec4<f32>(0.0, 0.0, 1.0, 0.0),
      vec4<f32>(0.0, 0.0, 0.0, 1.0),
    );
  }
  let joints = vec4<u32>(skinInfluences[vertexIndex * 2u]);
  let weights = skinInfluences[vertexIndex * 2u + 1u];
  return jointPalette[joints.x] * weights.x
    + jointPalette[joints.y] * weights.y
    + jointPalette[joints.z] * weights.z
    + jointPalette[joints.w] * weights.w;
}

fn deformedLinearNormal(deformation: mat4x4<f32>, localNormal: vec3<f32>) -> vec3<f32> {
  if (deform.flags.x == 0u) {
    return localNormal;
  }
  let column0 = deformation[0].xyz;
  let column1 = deformation[1].xyz;
  let column2 = deformation[2].xyz;
  let cofactor0 = cross(column1, column2);
  let cofactor1 = cross(column2, column0);
  let cofactor2 = cross(column0, column1);
  let determinant = dot(column0, cofactor0);
  if (abs(determinant) < 1e-12) {
    return localNormal;
  }
  return (mat3x3<f32>(cofactor0, cofactor1, cofactor2) * localNormal) / determinant;
}
`;

/** Creates the WebGPU bind group layout for `@group(3)` skinning and morph buffers. */
export function createWebGpuDeformationBindGroupLayout(device) {
  const stage = shaderStageFlags().VERTEX;
  return device.createBindGroupLayout({
    label: 'glaze-webgpu-deform-layout',
    entries: [
      { binding: 0, visibility: stage, buffer: { type: 'uniform' } },
      { binding: 1, visibility: stage, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: stage, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: stage, buffer: { type: 'read-only-storage' } },
    ],
  });
}

function createStorageOrUniformBuffer(device, data, usageFlag, label) {
  const usage = bufferUsageFlags().COPY_DST | usageFlag;
  const byteLength = Math.max(16, data.byteLength);
  const buffer = device.createBuffer({ label, size: byteLength, usage });
  device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
  return { buffer, byteLength };
}

/** Allocates tiny placeholder uniform/storage buffers bound when a deformed batch omits skin or morph. */
export function createWebGpuDeformationDefaults(device) {
  const flags = bufferUsageFlags();
  const identityPalette = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  const emptyInfluences = new Float32Array(8);
  const emptyMorphDeltas = new Float32Array(8);
  const emptyUniforms = new Float32Array(DEFORM_UNIFORM_FLOATS);
  const { buffer: uniformBuffer } = createStorageOrUniformBuffer(device, emptyUniforms, flags.UNIFORM, 'glaze-webgpu-deform-empty-uniform');
  const { buffer: influenceBuffer } = createStorageOrUniformBuffer(device, emptyInfluences, flags.STORAGE, 'glaze-webgpu-deform-empty-influences');
  const { buffer: paletteBuffer } = createStorageOrUniformBuffer(device, identityPalette, flags.STORAGE, 'glaze-webgpu-deform-empty-palette');
  const { buffer: morphDeltaBuffer } = createStorageOrUniformBuffer(device, emptyMorphDeltas, flags.STORAGE, 'glaze-webgpu-deform-empty-morph');
  return {
    uniformBuffer,
    influenceBuffer,
    paletteBuffer,
    morphDeltaBuffer,
    buffers: [uniformBuffer, influenceBuffer, paletteBuffer, morphDeltaBuffer],
  };
}

function packSkinInfluencesBufferData(geometry) {
  const vertexCount = Math.floor(geometry.positions.length / 3);
  const data = new Float32Array(vertexCount * 8);
  const { skinIndices, skinWeights } = geometry;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    let weightSum = 0;
    for (let slot = 0; slot < 4; slot++) {
      weightSum += skinWeights[vertex * 4 + slot];
    }
    const scale = weightSum > 0 ? 1 / weightSum : 0;
    for (let slot = 0; slot < 4; slot++) {
      data[vertex * 8 + slot] = skinIndices[vertex * 4 + slot];
      data[vertex * 8 + 4 + slot] = skinWeights[vertex * 4 + slot] * scale;
    }
  }
  return data;
}

function packMorphDeltasBufferData(geometry) {
  const vertexCount = Math.floor(geometry.positions.length / 3);
  const targets = geometry.morphTargets;
  const data = new Float32Array(targets.length * vertexCount * 8);
  for (let target = 0; target < targets.length; target++) {
    const channel = targets[target];
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const offset = (target * vertexCount + vertex) * 8;
      for (let component = 0; component < 3; component++) {
        data[offset + component] = channel.positions?.[vertex * 3 + component] ?? 0;
        data[offset + 4 + component] = channel.normals?.[vertex * 3 + component] ?? 0;
      }
    }
  }
  return data;
}

function packDeformUniforms(targetFloatView, targetUintView, { hasSkin, hasMorph, vertexCount, morph }) {
  targetFloatView.fill(0);
  targetUintView[0] = hasSkin ? 1 : 0;
  targetUintView[1] = hasMorph ? 1 : 0;
  targetUintView[2] = vertexCount;
  if (!hasMorph || !morph?.weights?.length) {
    targetUintView[3] = 0;
    return;
  }
  const weights = morph.weights;
  if (weights.length > MAX_MORPH_TARGETS) {
    const slotTargets = new Float32Array(MAX_MORPH_TARGETS);
    const slotWeights = new Float32Array(MAX_MORPH_TARGETS);
    const slotCount = selectMorphSlots(weights, slotTargets, slotWeights);
    targetUintView[3] = slotCount;
    for (let slot = 0; slot < slotCount; slot++) {
      targetFloatView[4 + slot] = slotWeights[slot];
      targetUintView[4 + MAX_MORPH_TARGETS + slot] = slotTargets[slot];
    }
    return;
  }
  targetUintView[3] = weights.length;
  for (let slot = 0; slot < weights.length; slot++) {
    targetFloatView[4 + slot] = weights[slot];
    targetUintView[4 + MAX_MORPH_TARGETS + slot] = slot;
  }
}

/** Creates and caches `@group(3)` skinning and morph buffers/bind-groups for a deformed batch. */
export function createWebGpuBatchDeformation(device, geometry, part, defaults, bindGroupLayout, cache) {
  const hasSkin = Boolean(part.skin);
  const hasMorph = Boolean(part.morph);
  const vertexCount = Math.floor(geometry.positions.length / 3);
  const flags = bufferUsageFlags();
  let bytesAdded = 0;

  let influenceBuffer = defaults.influenceBuffer;
  if (hasSkin) {
    let cachedInfluence = cache.influences.get(geometry);
    if (!cachedInfluence) {
      const packed = packSkinInfluencesBufferData(geometry);
      cachedInfluence = createStorageOrUniformBuffer(device, packed, flags.STORAGE, 'glaze-webgpu-skin-influences');
      cache.influences.set(geometry, cachedInfluence);
      cache.buffers.push(cachedInfluence.buffer);
      bytesAdded += cachedInfluence.byteLength;
    }
    influenceBuffer = cachedInfluence.buffer;
  }

  let paletteBuffer = defaults.paletteBuffer;
  if (hasSkin) {
    let cachedPalette = cache.palettes.get(part.skin);
    if (!cachedPalette) {
      cachedPalette = createStorageOrUniformBuffer(device, part.skin.jointMatrices, flags.STORAGE, 'glaze-webgpu-skin-palette');
      cache.palettes.set(part.skin, cachedPalette);
      cache.buffers.push(cachedPalette.buffer);
      bytesAdded += cachedPalette.byteLength;
    }
    paletteBuffer = cachedPalette.buffer;
  }

  let morphDeltaBuffer = defaults.morphDeltaBuffer;
  if (hasMorph) {
    let cachedMorph = cache.morphs.get(geometry);
    if (!cachedMorph) {
      const packed = packMorphDeltasBufferData(geometry);
      cachedMorph = createStorageOrUniformBuffer(device, packed, flags.STORAGE, 'glaze-webgpu-morph-deltas');
      cache.morphs.set(geometry, cachedMorph);
      cache.buffers.push(cachedMorph.buffer);
      bytesAdded += cachedMorph.byteLength;
    }
    morphDeltaBuffer = cachedMorph.buffer;
  }

  const uniformData = new Float32Array(DEFORM_UNIFORM_FLOATS);
  const uniformUintView = new Uint32Array(uniformData.buffer);
  packDeformUniforms(uniformData, uniformUintView, { hasSkin, hasMorph, vertexCount, morph: part.morph });
  const { buffer: uniformBuffer, byteLength: uniformBytes } = createStorageOrUniformBuffer(
    device,
    uniformData,
    flags.UNIFORM,
    'glaze-webgpu-deform-uniform',
  );
  cache.buffers.push(uniformBuffer);
  bytesAdded += uniformBytes;

  const bindGroup = device.createBindGroup({
    label: 'glaze-webgpu-deform-bind-group',
    layout: bindGroupLayout,
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: { buffer: influenceBuffer } },
      { binding: 2, resource: { buffer: paletteBuffer } },
      { binding: 3, resource: { buffer: morphDeltaBuffer } },
    ],
  });

  return {
    bytesAdded,
    state: {
      hasSkin,
      hasMorph,
      vertexCount,
      skin: part.skin ?? null,
      morph: part.morph ?? null,
      uniformData,
      uniformUintView,
      uniformBuffer,
      paletteBuffer,
      bindGroup,
    },
  };
}

/** Uploads updated skin palettes and morph target weights for a deformed batch. */
export function updateWebGpuBatchDeformation(device, deformationState, uploadedSkins) {
  if (!deformationState) return;
  if (deformationState.hasSkin && deformationState.skin && !uploadedSkins.has(deformationState.skin)) {
    const matrices = deformationState.skin.jointMatrices;
    device.queue.writeBuffer(
      deformationState.paletteBuffer,
      0,
      matrices.buffer,
      matrices.byteOffset,
      matrices.byteLength,
    );
    uploadedSkins.add(deformationState.skin);
  }
  if (deformationState.hasMorph && deformationState.morph) {
    packDeformUniforms(deformationState.uniformData, deformationState.uniformUintView, {
      hasSkin: deformationState.hasSkin,
      hasMorph: true,
      vertexCount: deformationState.vertexCount,
      morph: deformationState.morph,
    });
    device.queue.writeBuffer(
      deformationState.uniformBuffer,
      0,
      deformationState.uniformData.buffer,
      0,
      DEFORM_UNIFORM_BYTES,
    );
  }
}

/** Creates lazy deformed shadow & tinted-shadow pipelines sharing `@group(3)` deformation layout. */
export function createWebGpuDeformedShadowPipelines(
  device,
  {
    shadowFrameBindGroupLayout,
    tintFrameBindGroupLayout,
    instanceBindGroupLayout,
    materialBindGroupLayout,
    deformBindGroupLayout,
    shadowCode,
    shadowMaskCode,
    tintShadowCode,
    depthBias,
    depthBiasSlopeScale,
  },
) {
  const shadowModule = device.createShaderModule({ label: 'glaze-webgpu-deform-shadow', code: shadowCode });
  const shadowMaskModule = device.createShaderModule({ label: 'glaze-webgpu-deform-shadow-mask', code: shadowMaskCode });
  const shadowPipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-deform-shadow-pipeline',
    layout: device.createPipelineLayout({
      bindGroupLayouts: [shadowFrameBindGroupLayout, instanceBindGroupLayout, materialBindGroupLayout, deformBindGroupLayout],
    }),
    vertex: {
      module: shadowModule,
      entryPoint: 'vertexMain',
      buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias, depthBiasSlopeScale },
  });
  const shadowMaskPipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-deform-shadow-mask-pipeline',
    layout: device.createPipelineLayout({
      bindGroupLayouts: [shadowFrameBindGroupLayout, instanceBindGroupLayout, materialBindGroupLayout, deformBindGroupLayout],
    }),
    vertex: {
      module: shadowMaskModule,
      entryPoint: 'vertexMain',
      buffers: [
        { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
      ],
    },
    fragment: { module: shadowMaskModule, entryPoint: 'fragmentMaskMain', targets: [] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias, depthBiasSlopeScale },
  });
  let tintShadowPipeline = null;
  if (tintShadowCode) {
    const tintModule = device.createShaderModule({ label: 'glaze-webgpu-deform-tint-shadow', code: tintShadowCode });
    tintShadowPipeline = device.createRenderPipeline({
      label: 'glaze-webgpu-deform-tint-shadow-pipeline',
      layout: device.createPipelineLayout({
        bindGroupLayouts: [tintFrameBindGroupLayout, instanceBindGroupLayout, materialBindGroupLayout, deformBindGroupLayout],
      }),
      vertex: {
        module: tintModule,
        entryPoint: 'vertexMain',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
        ],
      },
      fragment: {
        module: tintModule,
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
  }
  return { shadowPipeline, shadowMaskPipeline, tintShadowPipeline };
}

/** Destroys deformation placeholder buffers when the WebGPU renderer disposes. */
export function disposeWebGpuDeformationDefaults(defaults) {
  if (!defaults) return;
  for (const buffer of defaults.buffers) {
    buffer?.destroy?.();
  }
}
