import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bakeHighToLowMaps,
  bakeHighToLowMapsAsync,
  bakeMeshMap,
  bakeMeshMapAsync,
  setMeshMapBakeAccelerator,
} from '../src/mesh-map-bake.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';

const LOW_MESH = {
  positions: Float32Array.from([
    0, 0, 0,
    1, 0, 0,
    1, 1, 0,
    0, 1, 0,
    0.5, 0.5, 0.35,
  ]),
  uvs: Float32Array.from([
    0, 0,
    1, 0,
    1, 1,
    0, 1,
    0.5, 0.5,
  ]),
  indices: Uint32Array.from([
    0, 1, 4,
    1, 2, 4,
    2, 3, 4,
    3, 0, 4,
  ]),
};

const HIGH_MESH = {
  positions: Float32Array.from([
    0, 0, 0,
    1, 0, 0,
    1, 0.5, 0.2,
    0, 0.5, 0.2,
    0, 1, 0,
    1, 1, 0,
  ]),
  normals: Float32Array.from([
    0, 0, 1,
    0, 0, 1,
    0, -0.37139068, 0.9284767,
    0, -0.37139068, 0.9284767,
    0, 0.37139068, 0.9284767,
    0, 0.37139068, 0.9284767,
  ]),
  indices: Uint32Array.from([
    0, 1, 2,
    0, 2, 3,
    3, 2, 5,
    3, 5, 4,
  ]),
};

function installMockWebGpu(testContext, { failAdapter = false, failDevice = false } = {}) {
  const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousUsage = globalThis.GPUBufferUsage;
  const previousMapMode = globalThis.GPUMapMode;
  const previousShaderStage = globalThis.GPUShaderStage;

  testContext.after(() => {
    resetSharedWebGpuDevice();
    if (previousDescriptor) Object.defineProperty(globalThis, 'navigator', previousDescriptor);
    else delete globalThis.navigator;
    if (previousUsage === undefined) delete globalThis.GPUBufferUsage;
    else globalThis.GPUBufferUsage = previousUsage;
    if (previousMapMode === undefined) delete globalThis.GPUMapMode;
    else globalThis.GPUMapMode = previousMapMode;
    if (previousShaderStage === undefined) delete globalThis.GPUShaderStage;
    else globalThis.GPUShaderStage = previousShaderStage;
  });

  globalThis.GPUBufferUsage = { UNIFORM: 1, STORAGE: 2, COPY_DST: 4, COPY_SRC: 8, MAP_READ: 16 };
  globalThis.GPUMapMode = { READ: 1 };
  globalThis.GPUShaderStage = { COMPUTE: 4 };

  const compiledShaders = [];
  const createdBuffers = [];
  const destroyedBuffers = new Set();

  function evaluateRayBoxF32(origin, direction, boundsMin, boundsMax) {
    let entry = 0;
    let exit = 1e30;
    for (let axis = 0; axis < 3; axis++) {
      const component = Math.fround(direction[axis]);
      const low = Math.fround(boundsMin[axis] - origin[axis]);
      const high = Math.fround(boundsMax[axis] - origin[axis]);
      if (component === 0) {
        if (low > 0 || high < 0) return 1e30;
      } else {
        const inverse = Math.fround(1 / component);
        const first = Math.fround(low * inverse);
        const second = Math.fround(high * inverse);
        entry = Math.max(entry, Math.min(first, second));
        exit = Math.min(exit, Math.max(first, second));
      }
    }
    return entry <= exit * 1.000001 + 1e-6 ? entry : 1e30;
  }

  function intersectTriF32(origin, dir, v0, v1, v2) {
    const e1 = [Math.fround(v1[0] - v0[0]), Math.fround(v1[1] - v0[1]), Math.fround(v1[2] - v0[2])];
    const e2 = [Math.fround(v2[0] - v0[0]), Math.fround(v2[1] - v0[1]), Math.fround(v2[2] - v0[2])];
    const pv = [
      Math.fround(dir[1] * e2[2] - dir[2] * e2[1]),
      Math.fround(dir[2] * e2[0] - dir[0] * e2[2]),
      Math.fround(dir[0] * e2[1] - dir[1] * e2[0]),
    ];
    const det = Math.fround(e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2]);
    if (det === 0) return -1;
    const invDet = Math.fround(1 / det);
    const tvec = [Math.fround(origin[0] - v0[0]), Math.fround(origin[1] - v0[1]), Math.fround(origin[2] - v0[2])];
    const u = Math.fround((tvec[0] * pv[0] + tvec[1] * pv[1] + tvec[2] * pv[2]) * invDet);
    if (u < 0 || u > 1) return -1;
    const qv = [
      Math.fround(tvec[1] * e1[2] - tvec[2] * e1[1]),
      Math.fround(tvec[2] * e1[0] - tvec[0] * e1[2]),
      Math.fround(tvec[0] * e1[1] - tvec[1] * e1[0]),
    ];
    const v = Math.fround((dir[0] * qv[0] + dir[1] * qv[1] + dir[2] * qv[2]) * invDet);
    if (v < 0 || u + v > 1) return -1;
    const dist = Math.fround((e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) * invDet);
    return dist >= 0 ? dist : -1;
  }

  function texelTurnU32(texel, seed) {
    let state = (Math.imul(texel + 1, 0x9e3779b1) ^ Math.imul(seed + 1, 0x85ebca6b)) >>> 0;
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) >>> 0;
    state = Math.imul(state ^ (state >>> 12), 0x297a2d39) >>> 0;
    return ((state ^ (state >>> 15)) >>> 0) / 4294967296;
  }

  function executeRayMapShader(bindings) {
    const paramsU32 = new Uint32Array(bindings[0].data.buffer);
    const paramsF32 = new Float32Array(bindings[0].data.buffer);
    const texelCount = paramsU32[0];
    const rays = paramsU32[1];
    const seed = paramsU32[2];
    const mapKind = paramsU32[3];
    const reach = paramsF32[4];
    const startOffset = paramsF32[5];
    const signValue = paramsF32[6];

    const bvhF32 = new Float32Array(bindings[1].data.buffer);
    const bvhI32 = new Int32Array(bindings[1].data.buffer);
    const bvhU32 = new Uint32Array(bindings[1].data.buffer);
    const trisF32 = new Float32Array(bindings[2].data.buffer);
    const triOf = new Int32Array(bindings[3].data.buffer);
    const pointsF32 = new Float32Array(bindings[4].data.buffer);
    const normalsF32 = new Float32Array(bindings[5].data.buffer);
    const outF32 = new Float32Array(bindings[6].data.buffer);

    function firstHit(origin, dir, maxDist) {
      let best = maxDist;
      let hit = false;
      const stack = [0];
      const scores = [0];
      while (stack.length > 0) {
        const node = stack.pop();
        if (scores.pop() > best) continue;
        const right = bvhI32[node * 12 + 3];
        if (right < 0) {
          const start = bvhU32[node * 12 + 7];
          const count = bvhU32[node * 12 + 8];
          for (let slot = start; slot < start + count; slot++) {
            const triBase = slot * 12;
            const hitDistance = intersectTriF32(origin, dir, trisF32.subarray(triBase, triBase + 3), trisF32.subarray(triBase + 4, triBase + 7), trisF32.subarray(triBase + 8, triBase + 11));
            if (hitDistance >= 0 && hitDistance < best) {
              best = hitDistance;
              hit = true;
            }
          }
          continue;
        }
        const left = node + 1;
        const ls = evaluateRayBoxF32(origin, dir, bvhF32.subarray(left * 12, left * 12 + 3), bvhF32.subarray(left * 12 + 4, left * 12 + 7));
        const rs = evaluateRayBoxF32(origin, dir, bvhF32.subarray(right * 12, right * 12 + 3), bvhF32.subarray(right * 12 + 4, right * 12 + 7));
        if (ls <= rs) {
          if (rs <= best) { stack.push(right); scores.push(rs); }
          if (ls <= best) { stack.push(left); scores.push(ls); }
        } else {
          if (ls <= best) { stack.push(left); scores.push(ls); }
          if (rs <= best) { stack.push(right); scores.push(rs); }
        }
      }
      return hit ? best : -1;
    }

    for (let texel = 0; texel < texelCount; texel++) {
      const tri = triOf[texel];
      if (tri < 0) { outF32[texel] = 0; continue; }
      const n = [normalsF32[tri * 4], normalsF32[tri * 4 + 1], normalsF32[tri * 4 + 2]];
      if (n[0] === 0 && n[1] === 0 && n[2] === 0) { outF32[texel] = 0; continue; }
      const origin = [0, 1, 2].map(a => Math.fround(pointsF32[texel * 4 + a] + n[a] * signValue * reach * startOffset));
      const turnOffset = texelTurnU32(texel, seed);
      const helper = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const tx = helper[1] * n[2] - helper[2] * n[1];
      const ty = helper[2] * n[0] - helper[0] * n[2];
      const tz = helper[0] * n[1] - helper[1] * n[0];
      const tlen = Math.hypot(tx, ty, tz);
      const tan = [tx / tlen, ty / tlen, tz / tlen];
      const bitan = [n[1] * tan[2] - n[2] * tan[1], n[2] * tan[0] - n[0] * tan[2], n[0] * tan[1] - n[1] * tan[0]];
      let total = 0;
      for (let ray = 0; ray < rays; ray++) {
        const ringShare = (ray + 0.5) / rays;
        const turnShare = (turnOffset + ray * 0.6180339887498949) % 1;
        const rad = Math.sqrt(ringShare);
        const angle = 2 * Math.PI * turnShare;
        const sw = rad * Math.cos(angle);
        const fw = rad * Math.sin(angle);
        const uw = signValue * Math.sqrt(Math.max(0, 1 - ringShare));
        const dir = [0, 1, 2].map(a => Math.fround(tan[a] * sw + bitan[a] * fw + n[a] * uw));
        const hitDistance = firstHit(origin, dir, reach);
        if (mapKind === 0) total += hitDistance >= 0 ? 1 : 0;
        else total += hitDistance >= 0 ? Math.min(1, hitDistance / reach) : 1;
      }
      outF32[texel] = total / rays;
    }
  }

  function executeCurvatureShader(bindings) {
    const paramsU32 = new Uint32Array(bindings[0].data.buffer);
    const paramsF32 = new Float32Array(bindings[0].data.buffer);
    const texelCount = paramsU32[0];
    const cellCount = paramsU32[1];
    const lowCorner = [paramsF32[4], paramsF32[5], paramsF32[6]];
    const radius = paramsF32[7];
    const gain = paramsF32[8];
    const cellRec = new Uint32Array(bindings[1].data.buffer);
    const samplesF32 = new Float32Array(bindings[2].data.buffer);
    const samplesU32 = new Uint32Array(bindings[2].data.buffer);
    const triOf = new Int32Array(bindings[3].data.buffer);
    const pointsF32 = new Float32Array(bindings[4].data.buffer);
    const normalsF32 = new Float32Array(bindings[5].data.buffer);
    const outF32 = new Float32Array(bindings[6].data.buffer);

    const cellMap = new Map();
    for (let cellSlot = 0; cellSlot < cellCount; cellSlot++) cellMap.set(cellRec[cellSlot * 4], [cellRec[cellSlot * 4 + 1], cellRec[cellSlot * 4 + 2]]);
    const cellIdx = (coordinate, low) => Math.min(1023, Math.max(0, Math.floor((coordinate - low) / radius)));

    for (let texel = 0; texel < texelCount; texel++) {
      const tri = triOf[texel];
      if (tri < 0) { outF32[texel] = 0; continue; }
      const ox = pointsF32[texel * 4];
      const oy = pointsF32[texel * 4 + 1];
      const oz = pointsF32[texel * 4 + 2];
      const nx = normalsF32[tri * 4];
      const ny = normalsF32[tri * 4 + 1];
      const nz = normalsF32[tri * 4 + 2];
      const cx = cellIdx(ox, lowCorner[0]);
      const cy = cellIdx(oy, lowCorner[1]);
      const cz = cellIdx(oz, lowCorner[2]);
      let foldSum = 0;
      let foldWeight = 0;
      let totalWeight = 0;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nxx = cx + dx;
            const nyy = cy + dy;
            const nzz = cz + dz;
            if (nxx < 0 || nyy < 0 || nzz < 0 || nxx >= 1024 || nyy >= 1024 || nzz >= 1024) continue;
            const hit = cellMap.get(nxx + 1024 * (nyy + 1024 * nzz));
            if (!hit) continue;
            for (let slot = hit[0]; slot < hit[0] + hit[1]; slot++) {
              const sBase = slot * 8;
              if (samplesU32[sBase + 3] === texel) continue;
              const rx = samplesF32[sBase] - ox;
              const ry = samplesF32[sBase + 1] - oy;
              const rz = samplesF32[sBase + 2] - oz;
              const d2 = rx * rx + ry * ry + rz * rz;
              if (d2 > radius * radius || d2 < 1e-24) continue;
              const dist = Math.sqrt(d2);
              const onx = samplesF32[sBase + 4];
              const ony = samplesF32[sBase + 5];
              const onz = samplesF32[sBase + 6];
              if (onx * nx + ony * ny + onz * nz < -0.5) continue;
              const falloff = 1 - dist / radius;
              const w = falloff * falloff;
              totalWeight += w;
              const tx = onx - nx;
              const ty = ony - ny;
              const tz = onz - nz;
              if (tx * tx + ty * ty + tz * tz < 0.0004) continue;
              foldSum += (w * (tx * rx + ty * ry + tz * rz)) / dist;
              foldWeight += w;
            }
          }
        }
      }
      if (foldWeight === 0) { outF32[texel] = 0.5; continue; }
      const presence = Math.min(1, foldWeight / totalWeight / 0.04);
      outF32[texel] = 0.5 + 0.5 * Math.min(1, Math.max(-1, (gain * presence * foldSum) / foldWeight));
    }
  }

  function executeHighToLowShader(bindings) {
    const paramsU32 = new Uint32Array(bindings[0].data.buffer);
    const paramsF32 = new Float32Array(bindings[0].data.buffer);
    const texelCount = paramsU32[0];
    const hasHighNormals = paramsU32[1] !== 0;
    const cage = paramsF32[4];
    const reach = paramsF32[5];
    const bvhF32 = new Float32Array(bindings[1].data.buffer);
    const bvhI32 = new Int32Array(bindings[1].data.buffer);
    const bvhU32 = new Uint32Array(bindings[1].data.buffer);
    const highTrisF32 = new Float32Array(bindings[2].data.buffer);
    const lowTexelsF32 = new Float32Array(bindings[3].data.buffer);
    const outF32 = new Float32Array(bindings[4].data.buffer);

    for (let texel = 0; texel < texelCount; texel++) {
      const fBase = texel * 16;
      const oBase = texel * 12;
      if (lowTexelsF32[fBase + 3] < 0.5) {
        outF32[oBase] = 0.5; outF32[oBase + 1] = 0.5; outF32[oBase + 2] = 1; outF32[oBase + 3] = 0;
        continue;
      }
      const lowN = lowTexelsF32.subarray(fBase + 4, fBase + 7);
      const origin = [0, 1, 2].map(a => Math.fround(lowTexelsF32[fBase + a] + lowN[a] * cage));
      const dir = [-lowN[0], -lowN[1], -lowN[2]];
      let bestDist = reach;
      let bestSlot = -1;
      const stack = [0];
      const scores = [0];
      while (stack.length > 0) {
        const node = stack.pop();
        if (scores.pop() > bestDist) continue;
        const right = bvhI32[node * 12 + 3];
        if (right < 0) {
          const start = bvhU32[node * 12 + 7];
          const count = bvhU32[node * 12 + 8];
          for (let slot = start; slot < start + count; slot++) {
            const triBase = slot * 28;
            const hitDistance = intersectTriF32(origin, dir, highTrisF32.subarray(triBase, triBase + 3), highTrisF32.subarray(triBase + 4, triBase + 7), highTrisF32.subarray(triBase + 8, triBase + 11));
            if (hitDistance >= 0 && hitDistance < bestDist) { bestDist = hitDistance; bestSlot = slot; }
          }
          continue;
        }
        const left = node + 1;
        const ls = evaluateRayBoxF32(origin, dir, bvhF32.subarray(left * 12, left * 12 + 3), bvhF32.subarray(left * 12 + 4, left * 12 + 7));
        const rs = evaluateRayBoxF32(origin, dir, bvhF32.subarray(right * 12, right * 12 + 3), bvhF32.subarray(right * 12 + 4, right * 12 + 7));
        if (ls <= rs) {
          if (rs <= bestDist) { stack.push(right); scores.push(rs); }
          if (ls <= bestDist) { stack.push(left); scores.push(ls); }
        } else {
          if (ls <= bestDist) { stack.push(left); scores.push(ls); }
          if (rs <= bestDist) { stack.push(right); scores.push(rs); }
        }
      }
      if (bestSlot < 0) {
        outF32[oBase] = 0.5; outF32[oBase + 1] = 0.5; outF32[oBase + 2] = 1; outF32[oBase + 3] = 0;
        continue;
      }
      const tb = bestSlot * 28;
      const hitPoint = [0, 1, 2].map(a => Math.fround(origin[a] + dir[a] * bestDist));
      let highN = highTrisF32.subarray(tb + 24, tb + 27);
      if (hasHighNormals) {
        const e1 = [0, 1, 2].map(a => highTrisF32[tb + 4 + a] - highTrisF32[tb + a]);
        const e2 = [0, 1, 2].map(a => highTrisF32[tb + 8 + a] - highTrisF32[tb + a]);
        const off = [0, 1, 2].map(a => hitPoint[a] - highTrisF32[tb + a]);
        const d11 = e1[0] * e1[0] + e1[1] * e1[1] + e1[2] * e1[2];
        const d12 = e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2];
        const d22 = e2[0] * e2[0] + e2[1] * e2[1] + e2[2] * e2[2];
        const denom = d11 * d22 - d12 * d12;
        if (Math.abs(denom) >= 1e-30) {
          const w1 = (d22 * (off[0] * e1[0] + off[1] * e1[1] + off[2] * e1[2]) - d12 * (off[0] * e2[0] + off[1] * e2[1] + off[2] * e2[2])) / denom;
          const w2 = (d11 * (off[0] * e2[0] + off[1] * e2[1] + off[2] * e2[2]) - d12 * (off[0] * e1[0] + off[1] * e1[1] + off[2] * e1[2])) / denom;
          const w0 = 1 - w1 - w2;
          const b = [0, 1, 2].map(a => w0 * highTrisF32[tb + 12 + a] + w1 * highTrisF32[tb + 16 + a] + w2 * highTrisF32[tb + 20 + a]);
          const len = Math.hypot(...b);
          if (len > 1e-12) highN = [b[0] / len, b[1] / len, b[2] / len];
        }
      }
      const along = highN[0] * lowN[0] + highN[1] * lowN[1] + highN[2] * lowN[2];
      const facing = along < 0 ? -1 : 1;
      const tan = lowTexelsF32.subarray(fBase + 8, fBase + 11);
      const bitan = lowTexelsF32.subarray(fBase + 12, fBase + 15);
      outF32[oBase] = 0.5 + 0.5 * facing * (highN[0] * tan[0] + highN[1] * tan[1] + highN[2] * tan[2]);
      outF32[oBase + 1] = 0.5 + 0.5 * facing * (highN[0] * bitan[0] + highN[1] * bitan[1] + highN[2] * bitan[2]);
      outF32[oBase + 2] = 0.5 + 0.5 * facing * along;
      outF32[oBase + 3] = 1;
      outF32[oBase + 4] = hitPoint[0];
      outF32[oBase + 5] = hitPoint[1];
      outF32[oBase + 6] = hitPoint[2];
      outF32[oBase + 8] = highN[0] * facing;
      outF32[oBase + 9] = highN[1] * facing;
      outF32[oBase + 10] = highN[2] * facing;
    }
  }

  const device = {
    limits: { maxStorageBuffersPerShaderStage: 10, maxStorageBufferBindingSize: 1 << 28, maxBufferSize: 1 << 28 },
    lost: new Promise(() => {}),
    createBindGroupLayout: ({ entries }) => ({ entries }),
    createPipelineLayout: ({ bindGroupLayouts }) => ({ bindGroupLayouts }),
    createShaderModule: ({ label, code }) => {
      compiledShaders.push({ label, code });
      return { label, code, getCompilationInfo: async () => ({ messages: [] }) };
    },
    createComputePipelineAsync: async ({ compute }) => ({ label: compute.module.label }),
    createBuffer: ({ label, size }) => {
      const buffer = {
        label,
        size,
        data: new Uint8Array(size),
        mapped: null,
        mapAsync: async () => { buffer.mapped = buffer.data.buffer.slice(0); },
        getMappedRange: () => buffer.mapped,
        unmap: () => { buffer.mapped = null; },
        destroy: () => { destroyedBuffers.add(buffer); },
      };
      createdBuffers.push(buffer);
      return buffer;
    },
    createBindGroup: ({ entries }) => ({ entries }),
    queue: {
      writeBuffer: (buffer, offset, bytes) => { buffer.data.set(bytes, offset); },
      submit: (commands) => { for (const command of commands) command(); },
    },
    createCommandEncoder: () => {
      const actions = [];
      return {
        beginComputePass: () => {
          let activePipeline = null;
          let activeBindGroup = null;
          return {
            setPipeline: (pipeline) => { activePipeline = pipeline; },
            setBindGroup: (slot, bindGroup) => { activeBindGroup = bindGroup; },
            dispatchWorkgroups: () => {
              const label = activePipeline.label;
              const bindings = activeBindGroup.entries.map(entry => entry.resource.buffer);
              actions.push(() => {
                if (label === 'mesh-map-bake-ray') executeRayMapShader(bindings);
                else if (label === 'mesh-map-bake-curvature') executeCurvatureShader(bindings);
                else if (label === 'mesh-map-bake-high-to-low') executeHighToLowShader(bindings);
              });
            },
            end: () => {},
          };
        },
        copyBufferToBuffer: (source, sourceOffset, target, targetOffset, size) => {
          actions.push(() => { target.data.set(source.data.subarray(sourceOffset, sourceOffset + size), targetOffset); });
        },
        finish: () => () => { for (const action of actions) action(); },
      };
    },
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        requestAdapter: async () => {
          if (failAdapter) return null;
          return {
            info: { vendor: 'mock', architecture: 'wgsl' },
            limits: { maxStorageBuffersPerShaderStage: 10, maxStorageBufferBindingSize: 1 << 28, maxBufferSize: 1 << 28 },
            features: new Set(),
            requestDevice: async () => {
              if (failDevice) throw new Error('device lost');
              return device;
            },
          };
        },
      },
    },
  });

  return { compiledShaders, createdBuffers, destroyedBuffers };
}

test('synchronous bakeMeshMap and bakeHighToLowMaps remain deterministic and intact', () => {
  const ao1 = bakeMeshMap(LOW_MESH, 'ao', { resolution: 16 });
  const ao2 = bakeMeshMap(LOW_MESH, 'ao', { resolution: 16 });
  assert.deepEqual(Buffer.from(ao1.data), Buffer.from(ao2.data));

  const htl1 = bakeHighToLowMaps(LOW_MESH, HIGH_MESH, { resolution: 16, cage: 0.5, maps: ['normal', 'ao', 'curvature'] });
  const htl2 = bakeHighToLowMaps(LOW_MESH, HIGH_MESH, { resolution: 16, cage: 0.5, maps: ['normal', 'ao', 'curvature'] });
  assert.deepEqual(Buffer.from(htl1.normal.data), Buffer.from(htl2.normal.data));
  assert.deepEqual(Buffer.from(htl1.ao.data), Buffer.from(htl2.ao.data));
  assert.deepEqual(Buffer.from(htl1.curvature.data), Buffer.from(htl2.curvature.data));
});

test('setMeshMapBakeAccelerator and backend: wasm match CPU byte-for-byte', async (testContext) => {
  testContext.after(() => setMeshMapBakeAccelerator(null));
  assert.throws(() => setMeshMapBakeAccelerator(42), /accelerator must be a function/);

  await assert.rejects(
    bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, backend: 'wasm' }),
    /requires registering an accelerator/,
  );

  // Mock WASM chunk accelerator delegating to CPU reference per map/chunk.
  let chunkCalls = 0;
  setMeshMapBakeAccelerator({
    async bakeMapsChunk(request) {
      chunkCalls += 1;
      const full = bakeMeshMap(LOW_MESH, request.name, {
        resolution: request.resolution,
        rays: request.rays,
        gain: request.gain,
        seed: request.seed,
        ...(request.radius ? { radius: request.radius } : {}),
        ...(request.distance ? { distance: request.distance } : {}),
      });
      return full;
    },
  });

  for (const name of ['ao', 'thickness', 'curvature']) {
    const cpu = bakeMeshMap(LOW_MESH, name, { resolution: 24, rays: 8, seed: 3 });
    const wasm = await bakeMeshMapAsync(LOW_MESH, name, { resolution: 24, rays: 8, seed: 3, backend: 'wasm' });
    assert.deepEqual(Buffer.from(wasm.data), Buffer.from(cpu.data), `WASM ${name} matches CPU byte-for-byte`);
  }
  assert.ok(chunkCalls >= 3);
});

test('WebGPU compute path dispatches WGSL shaders and matches CPU within <= 1 LSB', async (testContext) => {
  const { compiledShaders, createdBuffers, destroyedBuffers } = installMockWebGpu(testContext);

  for (const name of ['ao', 'thickness', 'curvature']) {
    const cpu = bakeMeshMap(LOW_MESH, name, { resolution: 32, rays: 16, seed: 7 });
    const gpu = await bakeMeshMapAsync(LOW_MESH, name, { resolution: 32, rays: 16, seed: 7, backend: 'webgpu' });
    assert.equal(gpu.data.length, cpu.data.length);
    for (let index = 0; index < cpu.data.length; index++) {
      assert.ok(Math.abs(gpu.data[index] - cpu.data[index]) <= 1, `${name} byte ${index}: gpu=${gpu.data[index]} cpu=${cpu.data[index]}`);
    }
  }

  const cpuHigh = bakeHighToLowMaps(LOW_MESH, HIGH_MESH, { resolution: 24, cage: 0.5, rays: 8, maps: ['normal', 'ao', 'curvature'] });
  const gpuHigh = await bakeHighToLowMapsAsync(LOW_MESH, HIGH_MESH, { resolution: 24, cage: 0.5, rays: 8, maps: ['normal', 'ao', 'curvature'], backend: 'webgpu' });
  assert.equal(gpuHigh.hitTexels, cpuHigh.hitTexels);
  for (const mapName of ['normal', 'ao', 'curvature']) {
    for (let index = 0; index < cpuHigh[mapName].data.length; index++) {
      assert.ok(
        Math.abs(gpuHigh[mapName].data[index] - cpuHigh[mapName].data[index]) <= 1,
        `highToLow.${mapName} byte ${index}: gpu=${gpuHigh[mapName].data[index]} cpu=${cpuHigh[mapName].data[index]}`,
      );
    }
  }

  assert.equal(compiledShaders.length, 3);
  for (const shader of compiledShaders) {
    assert.match(shader.code, /@compute @workgroup_size\(64, 1, 1\)/);
  }
  assert.equal(destroyedBuffers.size, createdBuffers.length, 'every GPU buffer is destroyed after readback');
});

test('bakeMeshMapAsync and bakeHighToLowMapsAsync fall back cleanly when WebGPU is absent or adapter lost', async (testContext) => {
  testContext.after(() => setMeshMapBakeAccelerator(null));

  // Case 1: navigator.gpu completely absent -> falls back to CPU
  const cpuAo = bakeMeshMap(LOW_MESH, 'ao', { resolution: 16 });
  const autoNoGpu = await bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, backend: 'auto' });
  assert.deepEqual(Buffer.from(autoNoGpu.data), Buffer.from(cpuAo.data));

  // Changed on purpose (#4358): an explicit "webgpu" used to fall back to the CPU; it now throws and points at "auto".
  await assert.rejects(bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, backend: 'webgpu' }), /backend "webgpu"[\s\S]*Pass backend "auto"/);
  const gpuAlias = await bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, backend: 'gpu' });
  assert.deepEqual(Buffer.from(gpuAlias.data), Buffer.from(cpuAo.data), 'the gpu alias means auto and falls back');
  assert.equal(gpuAlias.device.tried[0].backend, 'webgpu');

  // Case 2: navigator.gpu returns null adapter -> falls back to registered WASM accelerator
  installMockWebGpu(testContext, { failAdapter: true });
  let wasmFallbackCalled = false;
  setMeshMapBakeAccelerator(async () => {
    wasmFallbackCalled = true;
    return cpuAo;
  });
  await assert.rejects(bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, backend: 'webgpu' }), /Pass backend "auto"/);
  const afterAdapterLoss = await bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, backend: 'auto' });
  assert.equal(wasmFallbackCalled, true);
  assert.deepEqual(Buffer.from(afterAdapterLoss.data), Buffer.from(cpuAo.data));

  // Case 3: requestDevice fails -> high-to-low falls back cleanly to CPU
  installMockWebGpu(testContext, { failDevice: true });
  setMeshMapBakeAccelerator(null);
  const cpuHigh = bakeHighToLowMaps(LOW_MESH, HIGH_MESH, { resolution: 16, cage: 0.5, maps: ['normal', 'ao'] });
  const gpuHighFallback = await bakeHighToLowMapsAsync(LOW_MESH, HIGH_MESH, { resolution: 16, cage: 0.5, maps: ['normal', 'ao'], backend: 'auto' });
  assert.deepEqual(Buffer.from(gpuHighFallback.normal.data), Buffer.from(cpuHigh.normal.data));
  assert.deepEqual(Buffer.from(gpuHighFallback.ao.data), Buffer.from(cpuHigh.ao.data));

  await assert.rejects(
    bakeMeshMapAsync(LOW_MESH, 'ao', { backend: 'vulkan' }),
    /backend.*one of auto, webgpu, wasm, cpu/,
  );
});

test('every bake result keeps its old shape and reports what ran in device', async (testContext) => {
  testContext.after(() => setMeshMapBakeAccelerator(null));
  const cpuAo = bakeMeshMap(LOW_MESH, 'ao', { resolution: 16 });
  const cpuMap = await bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, backend: 'cpu' });
  assert.equal(cpuMap.width, 16);
  assert.deepEqual(Buffer.from(cpuMap.data), Buffer.from(cpuAo.data));
  assert.deepEqual(cpuMap.device, { requested: 'cpu', backend: 'cpu', gpu: null, software: false, tried: [] });

  const noGpu = await bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16 });
  assert.equal(noGpu.device.requested, 'auto');
  assert.equal(noGpu.device.backend, 'cpu');
  assert.equal(noGpu.device.tried[0].backend, 'webgpu', 'a missing WebGPU is recorded, not swallowed');
  assert.ok(noGpu.device.tried[0].reason.length > 0);

  setMeshMapBakeAccelerator(async () => cpuAo);
  const wasm = await bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, backend: 'wasm' });
  assert.equal(wasm.device.backend, 'wasm');
  assert.equal(wasm.device.requested, 'wasm');
  setMeshMapBakeAccelerator(null);

  const high = await bakeHighToLowMapsAsync(LOW_MESH, HIGH_MESH, { resolution: 16, cage: 0.5, maps: ['normal', 'ao'], backend: 'cpu' });
  assert.ok(high.normal.data.length > 0 && high.hitTexels > 0);
  assert.equal(high.device.backend, 'cpu');
  const highNoGpu = await bakeHighToLowMapsAsync(LOW_MESH, HIGH_MESH, { resolution: 16, cage: 0.5, maps: ['normal'] });
  assert.equal(highNoGpu.device.backend, 'cpu');
  assert.equal(highNoGpu.device.tried[0].backend, 'webgpu');
});

test('the WebGPU path reports webgpu and gpu is read through the policy as auto', async (testContext) => {
  installMockWebGpu(testContext);
  const gpu = await bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, rays: 4, backend: 'webgpu' });
  assert.equal(gpu.device.backend, 'webgpu');
  assert.equal(gpu.device.requested, 'webgpu');
  assert.deepEqual(gpu.device.tried, []);
  const viaAlias = await bakeMeshMapAsync(LOW_MESH, 'ao', { resolution: 16, rays: 4, backend: 'gpu' });
  assert.equal(viaAlias.device.backend, 'webgpu');
  assert.equal(viaAlias.device.requested, 'gpu');
  const high = await bakeHighToLowMapsAsync(LOW_MESH, HIGH_MESH, { resolution: 16, cage: 0.5, rays: 4, maps: ['normal', 'ao'], backend: 'auto' });
  assert.equal(high.device.backend, 'webgpu');
  assert.ok(high.ao.data.length > 0);
});

test('a bad or removed backend fails before any work and says what to pass', async () => {
  await assert.rejects(bakeMeshMapAsync(LOW_MESH, 'ao', { backend: 'native' }), /"native" no longer exists[\s\S]*auto/);
  await assert.rejects(bakeMeshMapAsync(LOW_MESH, 'ao', { backend: 'webgl2' }), /backend.*one of auto, webgpu, wasm, cpu/);
  await assert.rejects(bakeHighToLowMapsAsync(LOW_MESH, HIGH_MESH, { backend: 'vulkan' }), /backend.*one of auto, webgpu, wasm, cpu/);
  await assert.rejects(bakeMeshMapAsync(LOW_MESH, 'ao', { backend: 'wasm' }), /requires registering an accelerator/);
});
