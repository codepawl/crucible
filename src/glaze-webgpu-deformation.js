import { MAX_MORPH_TARGETS } from './shader-registry.js';
import { selectMorphSlots } from './morph.js';
import {
  alignBytes4,
  createBufferWithData,
  gpuBufferUsageFlags,
  gpuShaderStageFlags,
} from './glaze-webgpu-resources.js';

const DEFORM_SLOT_VEC4_COUNT = MAX_MORPH_TARGETS / 4;
const DEFORM_UNIFORM_FLOATS = 4 + MAX_MORPH_TARGETS * 2;
const DEFORM_UNIFORM_BYTES = DEFORM_UNIFORM_FLOATS * 4;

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

fn skinMatrixToQuaternion(m: mat4x4<f32>) -> vec4<f32> {
  let m00 = m[0].x; let m10 = m[0].y; let m20 = m[0].z;
  let m01 = m[1].x; let m11 = m[1].y; let m21 = m[1].z;
  let m02 = m[2].x; let m12 = m[2].y; let m22 = m[2].z;
  let trace = m00 + m11 + m22;
  var q: vec4<f32>;
  if (trace > 0.0) {
    let s = sqrt(trace + 1.0) * 2.0;
    q = vec4<f32>((m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s);
  } else if (m00 > m11 && m00 > m22) {
    let s = sqrt(max(1.0 + m00 - m11 - m22, 1e-12)) * 2.0;
    q = vec4<f32>(0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s);
  } else if (m11 > m22) {
    let s = sqrt(max(1.0 + m11 - m00 - m22, 1e-12)) * 2.0;
    q = vec4<f32>((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s);
  } else {
    let s = sqrt(max(1.0 + m22 - m00 - m11, 1e-12)) * 2.0;
    q = vec4<f32>((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s);
  }
  return normalize(q);
}

fn skinTranslationToDual(t: vec3<f32>, r: vec4<f32>) -> vec4<f32> {
  return 0.5 * vec4<f32>(
    t.x * r.w + t.y * r.z - t.z * r.y,
    -t.x * r.z + t.y * r.w + t.z * r.x,
    t.x * r.y - t.y * r.x + t.z * r.w,
    -t.x * r.x - t.y * r.y - t.z * r.z,
  );
}

fn dualQuaternionSkinTransform(joints: vec4<u32>, weights: vec4<f32>) -> mat4x4<f32> {
  let m0 = jointPalette[joints.x];
  let m1 = jointPalette[joints.y];
  let m2 = jointPalette[joints.z];
  let m3 = jointPalette[joints.w];
  let r0 = skinMatrixToQuaternion(m0);
  let r1 = skinMatrixToQuaternion(m1);
  let r2 = skinMatrixToQuaternion(m2);
  let r3 = skinMatrixToQuaternion(m3);
  var anchor = r0;
  var bestWeight = weights.x;
  if (weights.y > bestWeight) { bestWeight = weights.y; anchor = r1; }
  if (weights.z > bestWeight) { bestWeight = weights.z; anchor = r2; }
  if (weights.w > bestWeight) { anchor = r3; }
  let w0 = weights.x * select(1.0, -1.0, dot(anchor, r0) < 0.0);
  let w1 = weights.y * select(1.0, -1.0, dot(anchor, r1) < 0.0);
  let w2 = weights.z * select(1.0, -1.0, dot(anchor, r2) < 0.0);
  let w3 = weights.w * select(1.0, -1.0, dot(anchor, r3) < 0.0);
  var r = r0 * w0 + r1 * w1 + r2 * w2 + r3 * w3;
  var d = skinTranslationToDual(m0[3].xyz, r0) * w0
    + skinTranslationToDual(m1[3].xyz, r1) * w1
    + skinTranslationToDual(m2[3].xyz, r2) * w2
    + skinTranslationToDual(m3[3].xyz, r3) * w3;
  let invLength = 1.0 / max(length(r), 1e-8);
  r *= invLength;
  d *= invLength;
  let xx = r.x * r.x; let yy = r.y * r.y; let zz = r.z * r.z;
  let xy = r.x * r.y; let xz = r.x * r.z; let yz = r.y * r.z;
  let wx = r.w * r.x; let wy = r.w * r.y; let wz = r.w * r.z;
  let t = 2.0 * (-d.w * r.xyz + d.xyz * r.w + cross(r.xyz, d.xyz));
  return mat4x4<f32>(
    vec4<f32>(1.0 - 2.0 * (yy + zz), 2.0 * (xy + wz), 2.0 * (xz - wy), 0.0),
    vec4<f32>(2.0 * (xy - wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz + wx), 0.0),
    vec4<f32>(2.0 * (xz + wy), 2.0 * (yz - wx), 1.0 - 2.0 * (xx + yy), 0.0),
    vec4<f32>(t, 1.0),
  );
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
  if (deform.flags.x == 2u) {
    return dualQuaternionSkinTransform(joints, weights);
  }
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
  const stage = gpuShaderStageFlags().VERTEX;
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

function createDeformBuffer(device, data, usageFlag, label) {
  const byteLength = Math.max(16, alignBytes4(data.byteLength));
  const buffer = createBufferWithData(device, data, usageFlag, label, 16);
  return { buffer, byteLength };
}

/** Allocates tiny placeholder uniform/storage buffers bound when a deformed batch omits skin or morph. */
export function createWebGpuDeformationDefaults(device) {
  const flags = gpuBufferUsageFlags();
  const identityPalette = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  const emptyInfluences = new Float32Array(8);
  const emptyMorphDeltas = new Float32Array(8);
  const emptyUniforms = new Float32Array(DEFORM_UNIFORM_FLOATS);
  const { buffer: uniformBuffer } = createDeformBuffer(device, emptyUniforms, flags.UNIFORM, 'glaze-webgpu-deform-empty-uniform');
  const { buffer: influenceBuffer } = createDeformBuffer(device, emptyInfluences, flags.STORAGE, 'glaze-webgpu-deform-empty-influences');
  const { buffer: paletteBuffer } = createDeformBuffer(device, identityPalette, flags.STORAGE, 'glaze-webgpu-deform-empty-palette');
  const { buffer: morphDeltaBuffer } = createDeformBuffer(device, emptyMorphDeltas, flags.STORAGE, 'glaze-webgpu-deform-empty-morph');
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

const SCRATCH_MORPH_TARGETS = new Float32Array(MAX_MORPH_TARGETS);
const SCRATCH_MORPH_WEIGHTS = new Float32Array(MAX_MORPH_TARGETS);

function packDeformUniforms(targetFloatView, targetUintView, { hasSkin, preserveVolume = false, hasMorph, vertexCount, morph }) {
  let changed = false;
  const setUint = (index, value) => {
    if (targetUintView[index] === value) return;
    targetUintView[index] = value;
    changed = true;
  };
  const setFloat = (index, value) => {
    const previous = targetFloatView[index];
    targetFloatView[index] = value;
    if (targetFloatView[index] !== previous) changed = true;
  };
  setUint(0, hasSkin ? (preserveVolume ? 2 : 1) : 0);
  setUint(1, hasMorph ? 1 : 0);
  setUint(2, vertexCount);
  if (!hasMorph || !morph?.weights?.length) {
    setUint(3, 0);
    return changed;
  }
  const weights = morph.weights;
  if (weights.length > MAX_MORPH_TARGETS) {
    const slotCount = selectMorphSlots(weights, SCRATCH_MORPH_TARGETS, SCRATCH_MORPH_WEIGHTS);
    setUint(3, slotCount);
    for (let slot = 0; slot < MAX_MORPH_TARGETS; slot++) {
      setFloat(4 + slot, slot < slotCount ? SCRATCH_MORPH_WEIGHTS[slot] : 0);
      setUint(4 + MAX_MORPH_TARGETS + slot, slot < slotCount ? SCRATCH_MORPH_TARGETS[slot] : 0);
    }
    return changed;
  }
  setUint(3, weights.length);
  for (let slot = 0; slot < MAX_MORPH_TARGETS; slot++) {
    setFloat(4 + slot, slot < weights.length ? weights[slot] : 0);
    setUint(4 + MAX_MORPH_TARGETS + slot, slot < weights.length ? slot : 0);
  }
  return changed;
}

function typedArraysDiffer(left, right) {
  if (!right || left.length !== right.length) return true;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return true;
  }
  return false;
}

/** Creates and caches `@group(3)` skinning and morph buffers/bind-groups for a deformed batch. */
export function createWebGpuBatchDeformation(device, geometry, part, defaults, bindGroupLayout, cache) {
  const hasSkin = Boolean(part.skin);
  const hasMorph = Boolean(part.morph);
  const vertexCount = Math.floor(geometry.positions.length / 3);
  const flags = gpuBufferUsageFlags();
  let bytesAdded = 0;

  let influenceBuffer = defaults.influenceBuffer;
  if (hasSkin) {
    let cachedInfluence = cache.influences.get(geometry);
    if (!cachedInfluence) {
      const packed = packSkinInfluencesBufferData(geometry);
      cachedInfluence = createDeformBuffer(device, packed, flags.STORAGE, 'glaze-webgpu-skin-influences');
      cache.influences.set(geometry, cachedInfluence);
      cache.buffers.push(cachedInfluence.buffer);
      bytesAdded += cachedInfluence.byteLength;
    }
    influenceBuffer = cachedInfluence.buffer;
  }

  let paletteState = null;
  if (hasSkin) {
    paletteState = cache.palettes.get(part.skin);
    if (!paletteState) {
      const created = createDeformBuffer(device, part.skin.jointMatrices, flags.STORAGE, 'glaze-webgpu-skin-palette');
      paletteState = { ...created, previousMatrices: new Float32Array(part.skin.jointMatrices) };
      cache.palettes.set(part.skin, paletteState);
      cache.buffers.push(created.buffer);
      bytesAdded += created.byteLength;
    }
  }
  const paletteBuffer = paletteState ? paletteState.buffer : defaults.paletteBuffer;

  let morphDeltaBuffer = defaults.morphDeltaBuffer;
  if (hasMorph) {
    let cachedMorph = cache.morphs.get(geometry);
    if (!cachedMorph) {
      const packed = packMorphDeltasBufferData(geometry);
      cachedMorph = createDeformBuffer(device, packed, flags.STORAGE, 'glaze-webgpu-morph-deltas');
      cache.morphs.set(geometry, cachedMorph);
      cache.buffers.push(cachedMorph.buffer);
      bytesAdded += cachedMorph.byteLength;
    }
    morphDeltaBuffer = cachedMorph.buffer;
  }

  const uniformData = new Float32Array(DEFORM_UNIFORM_FLOATS);
  const uniformUintView = new Uint32Array(uniformData.buffer);
  packDeformUniforms(uniformData, uniformUintView, { hasSkin, preserveVolume: Boolean(part.skin?.preserveVolume || part.skin?.mode === 2), hasMorph, vertexCount, morph: part.morph });
  const { buffer: uniformBuffer, byteLength: uniformBytes } = createDeformBuffer(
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
      paletteState,
      uniformData,
      uniformUintView,
      uniformBuffer,
      poseBuffers: [uniformBuffer, influenceBuffer, paletteBuffer, morphDeltaBuffer],
      paletteBuffer,
      bindGroup,
    },
  };
}

/** Uploads changed skin palettes and morph target weights; returns true if anything changed on GPU. */
export function updateWebGpuBatchDeformation(device, deformationState, uploadedSkins) {
  if (!deformationState) return false;
  let dirty = false;
  if (deformationState.hasSkin && deformationState.skin) {
    if (uploadedSkins.has(deformationState.skin)) {
      dirty = uploadedSkins.get(deformationState.skin);
    } else {
      const matrices = deformationState.skin.jointMatrices;
      const previous = deformationState.paletteState?.previousMatrices;
      const skinChanged = typedArraysDiffer(matrices, previous);
      if (skinChanged) {
        previous?.set(matrices);
        device.queue.writeBuffer(
          deformationState.paletteBuffer,
          0,
          matrices.buffer,
          matrices.byteOffset,
          matrices.byteLength,
        );
      }
      uploadedSkins.set(deformationState.skin, skinChanged);
      dirty = skinChanged;
    }
  }
  if ((deformationState.hasMorph && deformationState.morph) || deformationState.hasSkin) {
    const uniformsChanged = packDeformUniforms(deformationState.uniformData, deformationState.uniformUintView, {
      hasSkin: deformationState.hasSkin,
      preserveVolume: Boolean(deformationState.skin?.preserveVolume || deformationState.skin?.mode === 2),
      hasMorph: deformationState.hasMorph,
      vertexCount: deformationState.vertexCount,
      morph: deformationState.morph,
    });
    if (uniformsChanged) {
      device.queue.writeBuffer(
        deformationState.uniformBuffer,
        0,
        deformationState.uniformData.buffer,
        0,
        DEFORM_UNIFORM_BYTES,
      );
      dirty = true;
    }
  }
  return dirty;
}

/** Destroys deformation placeholder buffers when the WebGPU renderer disposes. */
export function disposeWebGpuDeformationDefaults(defaults) {
  if (!defaults) return;
  for (const buffer of defaults.buffers) {
    buffer?.destroy?.();
  }
}
