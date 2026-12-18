// WebGPU compute and async accelerator backends for UV-space mesh map baking.
// Loaded lazily by bakeMeshMapAsync / bakeHighToLowMapsAsync in src/mesh-map-bake.js.
import { invalidField } from './field-error.js';
import { MESH_MAP_NAMES } from './material-name-lists.js';
import { buildTriangleBvh } from './triangle-bvh.js';
import { withoutDegenerateTriangles } from './mesh-query.js';
import { acquireDevice, backendPreference, normalizeBackendRequest, probeDevices } from './device-policy.js';

export const MESH_MAP_BACKENDS = Object.freeze(['auto', 'webgpu', 'wasm', 'cpu']);
const BAKE_SUPPORTED_BACKENDS = Object.freeze(['webgpu', 'wasm', 'cpu']);
const AMBIENT_DISTANCE_SHARE = 0.25;
const RAY_START_OFFSET = 1e-4;
const DEFAULT_BAKE_BLEED = 4;
const CURVATURE_GRID_CELLS_PER_AXIS = 1024;
const SAMPLE_SPACING_SHARE = 0.3;
const WORKGROUP_SIZE = 64;
const MAX_WORKGROUPS_PER_DIMENSION = 65535;
const CHUNK_TEXELS = 16384;
const MIN_STORAGE_BUFFERS = 6;
const MAX_BUFFER_BYTES = 1 << 28;

const pipelinesByDevice = new WeakMap();
let nextJobKey = 1;

const BVH_NODE_STRUCT_WGSL = `
struct BvhNode {
  boundsMin: vec3<f32>,
  rightChild: i32,
  boundsMax: vec3<f32>,
  rangeStart: u32,
  rangeCount: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
};
`;

const RAY_BOX_WGSL = `
fn rayBoxDistance(origin: vec3<f32>, direction: vec3<f32>, boundsMin: vec3<f32>, boundsMax: vec3<f32>) -> f32 {
  var entry: f32 = 0.0;
  var exit: f32 = 1e30;
  for (var axis: u32 = 0u; axis < 3u; axis = axis + 1u) {
    let component = direction[axis];
    let low = boundsMin[axis] - origin[axis];
    let high = boundsMax[axis] - origin[axis];
    if (component == 0.0) {
      if (low > 0.0 || high < 0.0) {
        return 1e30;
      }
    } else {
      let inverse = 1.0 / component;
      let first = low * inverse;
      let second = high * inverse;
      entry = max(entry, min(first, second));
      exit = min(exit, max(first, second));
    }
  }
  if (entry <= exit * (1.0 + 1e-6) + 1e-6) {
    return entry;
  }
  return 1e30;
}

fn intersectRayTriangle(origin: vec3<f32>, direction: vec3<f32>, v0: vec3<f32>, v1: vec3<f32>, v2: vec3<f32>) -> f32 {
  let edgeOne = v1 - v0;
  let edgeTwo = v2 - v0;
  let pivot = cross(direction, edgeTwo);
  let determinant = dot(edgeOne, pivot);
  if (determinant == 0.0) {
    return -1.0;
  }
  let inverseDet = 1.0 / determinant;
  let offset = origin - v0;
  let weightU = dot(offset, pivot) * inverseDet;
  if (weightU < 0.0 || weightU > 1.0) {
    return -1.0;
  }
  let query = cross(offset, edgeOne);
  let weightV = dot(direction, query) * inverseDet;
  if (weightV < 0.0 || weightU + weightV > 1.0) {
    return -1.0;
  }
  let distance = dot(edgeTwo, query) * inverseDet;
  if (distance >= 0.0) {
    return distance;
  }
  return -1.0;
}
`;

const RAY_MAP_WGSL = `
struct Params {
  texelCount: u32,
  rays: u32,
  seed: u32,
  mapKind: u32,
  reach: f32,
  startOffset: f32,
  signValue: f32,
  pad0: u32,
};

${BVH_NODE_STRUCT_WGSL}

struct Triangle {
  v0: vec4<f32>,
  v1: vec4<f32>,
  v2: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> bvhNodes: array<BvhNode>;
@group(0) @binding(2) var<storage, read> triangles: array<Triangle>;
@group(0) @binding(3) var<storage, read> texelTriangleOf: array<i32>;
@group(0) @binding(4) var<storage, read> texelPoints: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> triangleNormals: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> outputValues: array<f32>;

${RAY_BOX_WGSL}

fn texelTurn(texel: u32, seed: u32) -> f32 {
  var state: u32 = ((texel + 1u) * 0x9e3779b1u) ^ ((seed + 1u) * 0x85ebca6bu);
  state = (state ^ (state >> 15u)) * 0x2c1b3c6du;
  state = (state ^ (state >> 12u)) * 0x297a2d39u;
  state = state ^ (state >> 15u);
  return f32(state) / 4294967296.0;
}

fn hemisphereDirection(normal: vec3<f32>, ringShare: f32, turnShare: f32, signValue: f32) -> vec3<f32> {
  var helper = vec3<f32>(0.0, 1.0, 0.0);
  if (abs(normal.x) < 0.9) {
    helper = vec3<f32>(1.0, 0.0, 0.0);
  }
  let tangent = normalize(cross(helper, normal));
  let bitangent = cross(normal, tangent);
  let radius = sqrt(ringShare);
  let angle = 6.283185307179586 * turnShare;
  let sideways = radius * cos(angle);
  let forwards = radius * sin(angle);
  let upwards = signValue * sqrt(max(0.0, 1.0 - ringShare));
  return tangent * sideways + bitangent * forwards + normal * upwards;
}

fn firstHitDistance(origin: vec3<f32>, direction: vec3<f32>, maxDistance: f32) -> f32 {
  var bestDistance: f32 = maxDistance;
  var hit: bool = false;
  var stack: array<u32, 64>;
  var scores: array<f32, 64>;
  var stackPointer: u32 = 1u;
  stack[0] = 0u;
  scores[0] = 0.0;

  while (stackPointer > 0u) {
    stackPointer = stackPointer - 1u;
    let nodeIndex = stack[stackPointer];
    if (scores[stackPointer] > bestDistance) {
      continue;
    }
    let node = bvhNodes[nodeIndex];
    if (node.rightChild < 0) {
      let endSlot = node.rangeStart + node.rangeCount;
      for (var slot: u32 = node.rangeStart; slot < endSlot; slot = slot + 1u) {
        let tri = triangles[slot];
        let distance = intersectRayTriangle(origin, direction, tri.v0.xyz, tri.v1.xyz, tri.v2.xyz);
        if (distance >= 0.0 && distance < bestDistance) {
          bestDistance = distance;
          hit = true;
        }
      }
      continue;
    }
    let leftIndex = nodeIndex + 1u;
    let rightIndex = u32(node.rightChild);
    let leftNode = bvhNodes[leftIndex];
    let rightNode = bvhNodes[rightIndex];
    let leftScore = rayBoxDistance(origin, direction, leftNode.boundsMin, leftNode.boundsMax);
    let rightScore = rayBoxDistance(origin, direction, rightNode.boundsMin, rightNode.boundsMax);
    let nearFirst = leftScore <= rightScore;
    if (nearFirst) {
      if (rightScore <= bestDistance && stackPointer < 64u) {
        stack[stackPointer] = rightIndex;
        scores[stackPointer] = rightScore;
        stackPointer = stackPointer + 1u;
      }
      if (leftScore <= bestDistance && stackPointer < 64u) {
        stack[stackPointer] = leftIndex;
        scores[stackPointer] = leftScore;
        stackPointer = stackPointer + 1u;
      }
    } else {
      if (leftScore <= bestDistance && stackPointer < 64u) {
        stack[stackPointer] = leftIndex;
        scores[stackPointer] = leftScore;
        stackPointer = stackPointer + 1u;
      }
      if (rightScore <= bestDistance && stackPointer < 64u) {
        stack[stackPointer] = rightIndex;
        scores[stackPointer] = rightScore;
        stackPointer = stackPointer + 1u;
      }
    }
  }
  if (hit) {
    return bestDistance;
  }
  return -1.0;
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) globalId: vec3<u32>) {
  let texel = globalId.x + globalId.y * 65535u * 64u;
  if (texel >= params.texelCount) {
    return;
  }
  let triangle = texelTriangleOf[texel];
  if (triangle < 0) {
    outputValues[texel] = 0.0;
    return;
  }
  let normal = triangleNormals[u32(triangle)].xyz;
  if (dot(normal, normal) == 0.0) {
    outputValues[texel] = 0.0;
    return;
  }
  let point = texelPoints[texel].xyz;
  let origin = point + normal * (params.signValue * params.reach * params.startOffset);
  let turnOffset = texelTurn(texel, params.seed);
  var total: f32 = 0.0;
  for (var ray: u32 = 0u; ray < params.rays; ray = ray + 1u) {
    let ringShare = (f32(ray) + 0.5) / f32(params.rays);
    let turnShare = fract(turnOffset + f32(ray) * 0.6180339887498949);
    let direction = hemisphereDirection(normal, ringShare, turnShare, params.signValue);
    let hitDistance = firstHitDistance(origin, direction, params.reach);
    if (params.mapKind == 0u) {
      if (hitDistance >= 0.0) {
        total = total + 1.0;
      }
    } else {
      if (hitDistance >= 0.0) {
        total = total + min(1.0, hitDistance / params.reach);
      } else {
        total = total + 1.0;
      }
    }
  }
  outputValues[texel] = total / f32(params.rays);
}
`;

const CURVATURE_WGSL = `
struct CurvatureParams {
  texelCount: u32,
  cellCount: u32,
  pad0: u32,
  pad1: u32,
  lowCorner: vec3<f32>,
  radius: f32,
  gain: f32,
  pad2: f32,
  pad3: f32,
  pad4: f32,
};

struct CellRecord {
  key: u32,
  start: u32,
  count: u32,
  pad: u32,
};

struct SamplePoint {
  posAndTexel: vec4<f32>,
  normalAndPad: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: CurvatureParams;
@group(0) @binding(1) var<storage, read> cellRecords: array<CellRecord>;
@group(0) @binding(2) var<storage, read> samples: array<SamplePoint>;
@group(0) @binding(3) var<storage, read> texelTriangleOf: array<i32>;
@group(0) @binding(4) var<storage, read> texelPoints: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> triangleNormals: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> outputValues: array<f32>;

fn cellIndex(value: f32, low: f32, cellSize: f32) -> i32 {
  let raw = i32(floor((value - low) / cellSize));
  return clamp(raw, 0, 1023);
}

fn findCell(key: u32) -> i32 {
  var low: i32 = 0;
  var high: i32 = i32(params.cellCount) - 1;
  while (low <= high) {
    let mid = low + ((high - low) >> 1u);
    let midKey = cellRecords[u32(mid)].key;
    if (midKey == key) {
      return mid;
    }
    if (midKey < key) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return -1;
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) globalId: vec3<u32>) {
  let texel = globalId.x + globalId.y * 65535u * 64u;
  if (texel >= params.texelCount) {
    return;
  }
  let triangle = texelTriangleOf[texel];
  if (triangle < 0) {
    outputValues[texel] = 0.0;
    return;
  }
  let ownPoint = texelPoints[texel].xyz;
  let ownNormal = triangleNormals[u32(triangle)].xyz;
  let radius = params.radius;
  let radiusSquared = radius * radius;
  let cellX = cellIndex(ownPoint.x, params.lowCorner.x, radius);
  let cellY = cellIndex(ownPoint.y, params.lowCorner.y, radius);
  let cellZ = cellIndex(ownPoint.z, params.lowCorner.z, radius);

  var foldSum: f32 = 0.0;
  var foldWeight: f32 = 0.0;
  var totalWeight: f32 = 0.0;

  for (var stepZ: i32 = -1; stepZ <= 1; stepZ = stepZ + 1) {
    let neighborZ = cellZ + stepZ;
    if (neighborZ < 0 || neighborZ >= 1024) { continue; }
    for (var stepY: i32 = -1; stepY <= 1; stepY = stepY + 1) {
      let neighborY = cellY + stepY;
      if (neighborY < 0 || neighborY >= 1024) { continue; }
      for (var stepX: i32 = -1; stepX <= 1; stepX = stepX + 1) {
        let neighborX = cellX + stepX;
        if (neighborX < 0 || neighborX >= 1024) { continue; }
        let key = u32(neighborX) + 1024u * (u32(neighborY) + 1024u * u32(neighborZ));
        let recordIndex = findCell(key);
        if (recordIndex < 0) { continue; }
        let record = cellRecords[u32(recordIndex)];
        let endIndex = record.start + record.count;
        for (var slot: u32 = record.start; slot < endIndex; slot = slot + 1u) {
          let sampleItem = samples[slot];
          let sampleTexel = bitcast<u32>(sampleItem.posAndTexel.w);
          if (sampleTexel == texel) { continue; }
          let delta = sampleItem.posAndTexel.xyz - ownPoint;
          let squaredDistance = dot(delta, delta);
          if (squaredDistance > radiusSquared || squaredDistance < 1e-24) { continue; }
          let distance = sqrt(squaredDistance);
          let otherNormal = sampleItem.normalAndPad.xyz;
          let facing = dot(otherNormal, ownNormal);
          if (facing < -0.5) { continue; }
          let falloff = 1.0 - distance / radius;
          let weight = falloff * falloff;
          totalWeight = totalWeight + weight;
          let turn = otherNormal - ownNormal;
          if (dot(turn, turn) < 0.0004) { continue; }
          foldSum = foldSum + (weight * dot(turn, delta)) / distance;
          foldWeight = foldWeight + weight;
        }
      }
    }
  }

  if (foldWeight == 0.0) {
    outputValues[texel] = 0.5;
    return;
  }
  let presence = min(1.0, foldWeight / totalWeight / 0.04);
  outputValues[texel] = 0.5 + 0.5 * clamp((params.gain * presence * foldSum) / foldWeight, -1.0, 1.0);
}
`;

const HIGH_TO_LOW_WGSL = `
struct HighToLowParams {
  texelCount: u32,
  hasHighNormals: u32,
  pad0: u32,
  pad1: u32,
  cage: f32,
  reach: f32,
  pad2: f32,
  pad3: f32,
};

${BVH_NODE_STRUCT_WGSL}

struct HighTriangle {
  v0: vec4<f32>,
  v1: vec4<f32>,
  v2: vec4<f32>,
  n0: vec4<f32>,
  n1: vec4<f32>,
  n2: vec4<f32>,
  faceNormal: vec4<f32>,
};

struct LowTexelFrame {
  pointAndValid: vec4<f32>,
  normalAndPad: vec4<f32>,
  tangentAndPad: vec4<f32>,
  bitangentAndPad: vec4<f32>,
};

struct HighToLowOutput {
  encodedAndHit: vec4<f32>,
  hitPoint: vec4<f32>,
  hitNormal: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: HighToLowParams;
@group(0) @binding(1) var<storage, read> bvhNodes: array<BvhNode>;
@group(0) @binding(2) var<storage, read> highTriangles: array<HighTriangle>;
@group(0) @binding(3) var<storage, read> lowTexels: array<LowTexelFrame>;
@group(0) @binding(4) var<storage, read_write> outputs: array<HighToLowOutput>;

${RAY_BOX_WGSL}

fn barycentricInterpolate(point: vec3<f32>, tri: HighTriangle) -> vec3<f32> {
  if (params.hasHighNormals == 0u) {
    return tri.faceNormal.xyz;
  }
  let edgeOne = tri.v1.xyz - tri.v0.xyz;
  let edgeTwo = tri.v2.xyz - tri.v0.xyz;
  let offset = point - tri.v0.xyz;
  let d11 = dot(edgeOne, edgeOne);
  let d12 = dot(edgeOne, edgeTwo);
  let d22 = dot(edgeTwo, edgeTwo);
  let denom = d11 * d22 - d12 * d12;
  if (abs(denom) < 1e-30) {
    return tri.faceNormal.xyz;
  }
  let weightB = (d22 * dot(offset, edgeOne) - d12 * dot(offset, edgeTwo)) / denom;
  let weightC = (d11 * dot(offset, edgeTwo) - d12 * dot(offset, edgeOne)) / denom;
  let weightA = 1.0 - weightB - weightC;
  let blended = tri.n0.xyz * weightA + tri.n1.xyz * weightB + tri.n2.xyz * weightC;
  let len = length(blended);
  if (len > 1e-12) {
    return blended / len;
  }
  return tri.faceNormal.xyz;
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) globalId: vec3<u32>) {
  let texel = globalId.x + globalId.y * 65535u * 64u;
  if (texel >= params.texelCount) {
    return;
  }
  let frame = lowTexels[texel];
  if (frame.pointAndValid.w < 0.5) {
    outputs[texel] = HighToLowOutput(vec4<f32>(0.5, 0.5, 1.0, 0.0), vec4<f32>(0.0), vec4<f32>(0.0));
    return;
  }
  let lowNormal = frame.normalAndPad.xyz;
  let origin = frame.pointAndValid.xyz + lowNormal * params.cage;
  let direction = -lowNormal;

  var bestDistance: f32 = params.reach;
  var bestSlot: i32 = -1;
  var stack: array<u32, 64>;
  var scores: array<f32, 64>;
  var stackPointer: u32 = 1u;
  stack[0] = 0u;
  scores[0] = 0.0;

  while (stackPointer > 0u) {
    stackPointer = stackPointer - 1u;
    let nodeIndex = stack[stackPointer];
    if (scores[stackPointer] > bestDistance) {
      continue;
    }
    let node = bvhNodes[nodeIndex];
    if (node.rightChild < 0) {
      let endSlot = node.rangeStart + node.rangeCount;
      for (var slot: u32 = node.rangeStart; slot < endSlot; slot = slot + 1u) {
        let tri = highTriangles[slot];
        let distance = intersectRayTriangle(origin, direction, tri.v0.xyz, tri.v1.xyz, tri.v2.xyz);
        if (distance >= 0.0 && distance < bestDistance) {
          bestDistance = distance;
          bestSlot = i32(slot);
        }
      }
      continue;
    }
    let leftIndex = nodeIndex + 1u;
    let rightIndex = u32(node.rightChild);
    let leftNode = bvhNodes[leftIndex];
    let rightNode = bvhNodes[rightIndex];
    let leftScore = rayBoxDistance(origin, direction, leftNode.boundsMin, leftNode.boundsMax);
    let rightScore = rayBoxDistance(origin, direction, rightNode.boundsMin, rightNode.boundsMax);
    if (leftScore <= rightScore) {
      if (rightScore <= bestDistance && stackPointer < 64u) {
        stack[stackPointer] = rightIndex;
        scores[stackPointer] = rightScore;
        stackPointer = stackPointer + 1u;
      }
      if (leftScore <= bestDistance && stackPointer < 64u) {
        stack[stackPointer] = leftIndex;
        scores[stackPointer] = leftScore;
        stackPointer = stackPointer + 1u;
      }
    } else {
      if (leftScore <= bestDistance && stackPointer < 64u) {
        stack[stackPointer] = leftIndex;
        scores[stackPointer] = leftScore;
        stackPointer = stackPointer + 1u;
      }
      if (rightScore <= bestDistance && stackPointer < 64u) {
        stack[stackPointer] = rightIndex;
        scores[stackPointer] = rightScore;
        stackPointer = stackPointer + 1u;
      }
    }
  }

  if (bestSlot < 0) {
    outputs[texel] = HighToLowOutput(vec4<f32>(0.5, 0.5, 1.0, 0.0), vec4<f32>(0.0), vec4<f32>(0.0));
    return;
  }

  let hitTri = highTriangles[u32(bestSlot)];
  let hitPoint = origin + direction * bestDistance;
  let highNormal = barycentricInterpolate(hitPoint, hitTri);
  let alongNormal = dot(highNormal, lowNormal);
  var facing: f32 = 1.0;
  if (alongNormal < 0.0) {
    facing = -1.0;
  }
  let local = vec3<f32>(
    facing * dot(highNormal, frame.tangentAndPad.xyz),
    facing * dot(highNormal, frame.bitangentAndPad.xyz),
    facing * alongNormal
  );
  outputs[texel] = HighToLowOutput(
    vec4<f32>(0.5 + 0.5 * local, 1.0),
    vec4<f32>(hitPoint, 0.0),
    vec4<f32>(highNormal * facing, 0.0)
  );
}
`;

function dispatchDimensions(texelCount) {
  const totalGroups = Math.max(1, Math.ceil(texelCount / WORKGROUP_SIZE));
  const groupsX = Math.min(MAX_WORKGROUPS_PER_DIMENSION, totalGroups);
  const groupsY = Math.ceil(totalGroups / MAX_WORKGROUPS_PER_DIMENSION);
  return { groupsX, groupsY };
}

function createGpuBuffer(device, usage, dataOrSize, label) {
  const size = typeof dataOrSize === 'number'
    ? Math.max(16, Math.ceil(dataOrSize / 4) * 4)
    : Math.max(16, Math.ceil(dataOrSize.byteLength / 4) * 4);
  const buffer = device.createBuffer({ label, size, usage });
  if (typeof dataOrSize !== 'number') {
    const bytes = new Uint8Array(dataOrSize.buffer, dataOrSize.byteOffset, dataOrSize.byteLength);
    device.queue.writeBuffer(buffer, 0, bytes);
  }
  return buffer;
}

async function getComputePipeline(device, key, label, code, storageBindings) {
  let cache = pipelinesByDevice.get(device);
  if (!cache) {
    cache = new Map();
    pipelinesByDevice.set(device, cache);
  }
  if (cache.has(key)) return cache.get(key);
  const entries = [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } }];
  for (const binding of storageBindings) {
    entries.push({ binding: binding.binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: binding.type } });
  }
  const bindGroupLayout = device.createBindGroupLayout({ entries });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
  const module = device.createShaderModule({ label, code });
  const compilationInfo = await module.getCompilationInfo?.();
  const errors = compilationInfo?.messages?.filter(message => message.type === 'error') ?? [];
  if (errors.length > 0) {
    throw new Error(`WebGPU mesh map bake shader failed to compile: ${errors.map(message => `${message.lineNum}: ${message.message}`).join('; ')}`);
  }
  const pipeline = await device.createComputePipelineAsync({ layout: pipelineLayout, compute: { module, entryPoint: 'main' } });
  const compiled = { bindGroupLayout, pipeline };
  cache.set(key, compiled);
  return compiled;
}

function packFlatBvhAndTriangles(positions, indices) {
  const bvh = buildTriangleBvh(positions, indices, { leafSize: 8, maxDepth: 64 });
  const nodeBytes = new ArrayBuffer(Math.max(1, bvh.nodeCount) * 48);
  const nodeFloatView = new Float32Array(nodeBytes);
  const nodeIntView = new Int32Array(nodeBytes);
  const nodeUintView = new Uint32Array(nodeBytes);
  for (let node = 0; node < bvh.nodeCount; node++) {
    const base = node * 12;
    const boundBase = node * 6;
    for (let axis = 0; axis < 3; axis++) {
      const low = bvh.nodeBounds[boundBase + axis];
      const high = bvh.nodeBounds[boundBase + 3 + axis];
      const padLow = Math.abs(low) * 1e-6 + 1e-6;
      const padHigh = Math.abs(high) * 1e-6 + 1e-6;
      nodeFloatView[base + axis] = Math.fround(low - padLow);
      nodeFloatView[base + 4 + axis] = Math.fround(high + padHigh);
    }
    nodeIntView[base + 3] = bvh.rightChild[node];
    nodeUintView[base + 7] = bvh.rangeStart[node];
    nodeUintView[base + 8] = bvh.rangeCount[node];
  }

  const triangleCount = bvh.triangleOrder.length;
  const triangleData = new Float32Array(Math.max(1, triangleCount) * 12);
  for (let slot = 0; slot < triangleCount; slot++) {
    const triangleId = bvh.triangleOrder[slot];
    const base = slot * 12;
    for (let corner = 0; corner < 3; corner++) {
      const vertexOffset = indices[triangleId * 3 + corner] * 3;
      triangleData[base + corner * 4] = positions[vertexOffset];
      triangleData[base + corner * 4 + 1] = positions[vertexOffset + 1];
      triangleData[base + corner * 4 + 2] = positions[vertexOffset + 2];
    }
  }
  return { bvh, nodeData: new Uint8Array(nodeBytes), triangleData };
}

function packTexelVectors(points, normals) {
  const texelCount = points.length / 3;
  const texelPoints = new Float32Array(texelCount * 4);
  for (let texel = 0; texel < texelCount; texel++) {
    texelPoints[texel * 4] = points[texel * 3];
    texelPoints[texel * 4 + 1] = points[texel * 3 + 1];
    texelPoints[texel * 4 + 2] = points[texel * 3 + 2];
  }
  const normalCount = normals.length / 3;
  const packedNormals = new Float32Array(Math.max(1, normalCount) * 4);
  for (let entry = 0; entry < normalCount; entry++) {
    packedNormals[entry * 4] = normals[entry * 3];
    packedNormals[entry * 4 + 1] = normals[entry * 3 + 1];
    packedNormals[entry * 4 + 2] = normals[entry * 3 + 2];
  }
  return { texelPoints, packedNormals };
}

function buildCurvatureGridBuffers(triangleOf, spacingGroupOf, points, normals, lowCorner, radius) {
  const resolution = Math.round(Math.sqrt(triangleOf.length));
  const triangleCount = spacingGroupOf.reduce((highest, triangle) => Math.max(highest, triangle), -1) + 1;
  const sums = new Float64Array(triangleCount * 2);
  const counts = new Float64Array(triangleCount * 2);
  const distanceAt = (first, second) => Math.hypot(
    points[first * 3] - points[second * 3],
    points[first * 3 + 1] - points[second * 3 + 1],
    points[first * 3 + 2] - points[second * 3 + 2],
  );
  for (let texel = 0; texel < spacingGroupOf.length; texel++) {
    const group = spacingGroupOf[texel];
    if (group < 0) continue;
    const column = texel % resolution;
    if (column + 1 < resolution && spacingGroupOf[texel + 1] === group) {
      sums[group * 2] += distanceAt(texel, texel + 1);
      counts[group * 2]++;
    }
    if (texel + resolution < spacingGroupOf.length && spacingGroupOf[texel + resolution] === group) {
      sums[group * 2 + 1] += distanceAt(texel, texel + resolution);
      counts[group * 2 + 1]++;
    }
  }
  const wantedSpacing = radius * SAMPLE_SPACING_SHARE;
  const stepOf = (group, axis) => {
    const count = counts[group * 2 + axis];
    if (count === 0) return 1;
    return Math.max(1, Math.floor(wantedSpacing / (sums[group * 2 + axis] / count)));
  };
  const cellIndex = (value, low) => Math.min(CURVATURE_GRID_CELLS_PER_AXIS - 1, Math.max(0, Math.floor((value - low) / radius)));
  const buckets = new Map();
  for (let texelY = 0; texelY < resolution; texelY++) {
    for (let texelX = 0; texelX < resolution; texelX++) {
      const texel = texelY * resolution + texelX;
      if (triangleOf[texel] < 0) continue;
      const group = spacingGroupOf[texel];
      if (texelX % stepOf(group, 0) !== 0 || texelY % stepOf(group, 1) !== 0) continue;
      const cellX = cellIndex(points[texel * 3], lowCorner[0]);
      const cellY = cellIndex(points[texel * 3 + 1], lowCorner[1]);
      const cellZ = cellIndex(points[texel * 3 + 2], lowCorner[2]);
      const key = cellX + CURVATURE_GRID_CELLS_PER_AXIS * (cellY + CURVATURE_GRID_CELLS_PER_AXIS * cellZ);
      const list = buckets.get(key);
      if (list) list.push(texel);
      else buckets.set(key, [texel]);
    }
  }
  const sortedKeys = [...buckets.keys()].sort((left, right) => left - right);
  const cellRecords = new Uint32Array(Math.max(1, sortedKeys.length) * 4);
  let sampleTotal = 0;
  for (const key of sortedKeys) sampleTotal += buckets.get(key).length;
  const sampleBytes = new ArrayBuffer(Math.max(1, sampleTotal) * 32);
  const sampleFloatView = new Float32Array(sampleBytes);
  const sampleUintView = new Uint32Array(sampleBytes);
  let cursor = 0;
  sortedKeys.forEach((key, cellSlot) => {
    const members = buckets.get(key);
    cellRecords[cellSlot * 4] = key;
    cellRecords[cellSlot * 4 + 1] = cursor;
    cellRecords[cellSlot * 4 + 2] = members.length;
    for (const texel of members) {
      const base = cursor * 8;
      sampleFloatView[base] = points[texel * 3];
      sampleFloatView[base + 1] = points[texel * 3 + 1];
      sampleFloatView[base + 2] = points[texel * 3 + 2];
      sampleUintView[base + 3] = texel;
      const normalBase = triangleOf[texel] * 3;
      sampleFloatView[base + 4] = normals[normalBase];
      sampleFloatView[base + 5] = normals[normalBase + 1];
      sampleFloatView[base + 6] = normals[normalBase + 2];
      cursor++;
    }
  });
  return { cellCount: sortedKeys.length, cellRecords, sampleData: new Uint8Array(sampleBytes) };
}

async function dispatchAndReadback(device, pipelineEntry, bindings, outputBuffer, outputByteLength, texelCount) {
  const bindGroup = device.createBindGroup({
    layout: pipelineEntry.bindGroupLayout,
    entries: bindings.map((buffer, binding) => ({ binding, resource: { buffer } })),
  });
  const readbackBuffer = device.createBuffer({
    label: 'mesh-map-bake-readback',
    size: outputByteLength,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  try {
    const { groupsX, groupsY } = dispatchDimensions(texelCount);
    const encoder = device.createCommandEncoder({ label: 'mesh-map-bake-encoder' });
    const pass = encoder.beginComputePass({ label: 'mesh-map-bake-pass' });
    pass.setPipeline(pipelineEntry.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(groupsX, groupsY, 1);
    pass.end();
    encoder.copyBufferToBuffer(outputBuffer, 0, readbackBuffer, 0, outputByteLength);
    device.queue.submit([encoder.finish()]);
    await readbackBuffer.mapAsync(GPUMapMode.READ);
    const mapped = readbackBuffer.getMappedRange();
    const copy = new Float32Array(mapped.slice(0));
    readbackBuffer.unmap();
    return copy;
  } finally {
    readbackBuffer.destroy();
  }
}

async function bakeScalarRayMapOnWebGpu(device, { name, surface, normals, rays, seed, reach }) {
  const texelCount = surface.triangleOf.length;
  const cleanSurface = withoutDegenerateTriangles({ positions: surface.geometry.positions, indices: surface.corners });
  if (cleanSurface.indices.length === 0) {
    throw invalidField('geometry', 'a mesh of zero-area triangles', 'a mesh with at least one triangle that has area');
  }
  const { nodeData, triangleData } = packFlatBvhAndTriangles(cleanSurface.positions, cleanSurface.indices);
  const { texelPoints, packedNormals } = packTexelVectors(surface.points, normals);
  const paramsBytes = new ArrayBuffer(32);
  const paramsUint = new Uint32Array(paramsBytes);
  const paramsFloat = new Float32Array(paramsBytes);
  paramsUint[0] = texelCount;
  paramsUint[1] = rays;
  paramsUint[2] = seed;
  paramsUint[3] = name === 'ao' ? 0 : 1;
  paramsFloat[4] = reach;
  paramsFloat[5] = RAY_START_OFFSET;
  paramsFloat[6] = name === 'ao' ? 1 : -1;

  const pipelineEntry = await getComputePipeline(device, 'ray-map', 'mesh-map-bake-ray', RAY_MAP_WGSL, [
    { binding: 1, type: 'read-only-storage' },
    { binding: 2, type: 'read-only-storage' },
    { binding: 3, type: 'read-only-storage' },
    { binding: 4, type: 'read-only-storage' },
    { binding: 5, type: 'read-only-storage' },
    { binding: 6, type: 'storage' },
  ]);

  const outputByteLength = Math.max(16, texelCount * 4);
  const buffers = [
    createGpuBuffer(device, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, new Uint8Array(paramsBytes), 'ray-params'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, nodeData, 'ray-bvh'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, triangleData, 'ray-triangles'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, surface.triangleOf, 'ray-texel-tri'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, texelPoints, 'ray-texel-points'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, packedNormals, 'ray-tri-normals'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, outputByteLength, 'ray-output'),
  ];
  try {
    const result = await dispatchAndReadback(device, pipelineEntry, buffers, buffers[6], outputByteLength, texelCount);
    return result.subarray(0, texelCount);
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}

async function bakeCurvatureOnWebGpu(device, { surface, normals, lowCorner, radius, gain }) {
  const texelCount = surface.triangleOf.length;
  const { cellCount, cellRecords, sampleData } = buildCurvatureGridBuffers(
    surface.triangleOf,
    surface.spacingGroupOf ?? surface.triangleOf,
    surface.points,
    normals,
    lowCorner,
    radius,
  );
  if (cellCount === 0) return new Float32Array(texelCount);
  const { texelPoints, packedNormals } = packTexelVectors(surface.points, normals);
  const paramsBytes = new ArrayBuffer(48);
  const paramsUint = new Uint32Array(paramsBytes);
  const paramsFloat = new Float32Array(paramsBytes);
  paramsUint[0] = texelCount;
  paramsUint[1] = cellCount;
  paramsFloat[4] = lowCorner[0];
  paramsFloat[5] = lowCorner[1];
  paramsFloat[6] = lowCorner[2];
  paramsFloat[7] = radius;
  paramsFloat[8] = gain;

  const pipelineEntry = await getComputePipeline(device, 'curvature', 'mesh-map-bake-curvature', CURVATURE_WGSL, [
    { binding: 1, type: 'read-only-storage' },
    { binding: 2, type: 'read-only-storage' },
    { binding: 3, type: 'read-only-storage' },
    { binding: 4, type: 'read-only-storage' },
    { binding: 5, type: 'read-only-storage' },
    { binding: 6, type: 'storage' },
  ]);

  const outputByteLength = Math.max(16, texelCount * 4);
  const buffers = [
    createGpuBuffer(device, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, new Uint8Array(paramsBytes), 'curv-params'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, cellRecords, 'curv-cells'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, sampleData, 'curv-samples'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, surface.triangleOf, 'curv-texel-tri'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, texelPoints, 'curv-texel-points'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, packedNormals, 'curv-tri-normals'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, outputByteLength, 'curv-output'),
  ];
  try {
    const result = await dispatchAndReadback(device, pipelineEntry, buffers, buffers[6], outputByteLength, texelCount);
    return result.subarray(0, texelCount);
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}

async function traceHighToLowOnWebGpu(device, geometry, highMesh, options, helpers) {
  const { integerInRange, numberInRange, triangleCorners, createSurfaceIndex, prepareSurface, triangleNormals, meshExtent, checkRayWork, shadingNormal, tangentFrame, bleedIslandEdges, meshMapLimits } = helpers;
  const resolution = integerInRange(options.resolution ?? 512, meshMapLimits.resolution, 'resolution');
  if (options.cage !== undefined) numberInRange(options.cage, [1e-9, 1e9], 'cage');
  if (options.rayDistance !== undefined) numberInRange(options.rayDistance, [1e-9, 1e9], 'rayDistance');
  const bleed = integerInRange(options.bleed ?? 0, meshMapLimits.bleed, 'bleed');
  const highCorners = triangleCorners(highMesh);
  const { surface: highSurface, index } = createSurfaceIndex(highMesh, highCorners);
  index.dispose();
  const surface = prepareSurface(geometry, 'normal', { resolution });
  const normals = triangleNormals(geometry.positions, surface.corners);
  const highPositions = new Float32Array(highSurface.positions);
  const highNormals = triangleNormals(highPositions, highSurface.indices);
  const cage = options.cage ?? meshExtent(geometry.positions) * 0.1;
  const reach = options.rayDistance === undefined ? cage * 2 : cage + options.rayDistance;
  const texelCount = resolution * resolution;
  const coveredTexels = surface.triangleOf.reduce((count, triangle) => count + (triangle >= 0 ? 1 : 0), 0);
  checkRayWork(coveredTexels, 1);

  const { bvh, nodeData } = packFlatBvhAndTriangles(highPositions, highSurface.indices);
  const highTriCount = bvh.triangleOrder.length;
  const hasHighNormals = Boolean(highMesh.normals && highMesh.normals.length >= highMesh.positions.length);
  const highNormalStride = hasHighNormals && highMesh.normals.length >= (highMesh.positions.length / 3) * 4 ? 4 : 3;
  const highTriangleData = new Float32Array(Math.max(1, highTriCount) * 28);
  for (let slot = 0; slot < highTriCount; slot++) {
    const triangleId = bvh.triangleOrder[slot];
    const base = slot * 28;
    for (let corner = 0; corner < 3; corner++) {
      const vertexIndex = highSurface.indices[triangleId * 3 + corner];
      const posBase = vertexIndex * 3;
      highTriangleData[base + corner * 4] = highPositions[posBase];
      highTriangleData[base + corner * 4 + 1] = highPositions[posBase + 1];
      highTriangleData[base + corner * 4 + 2] = highPositions[posBase + 2];
      if (hasHighNormals) {
        const nrmBase = vertexIndex * highNormalStride;
        highTriangleData[base + 12 + corner * 4] = highMesh.normals[nrmBase];
        highTriangleData[base + 12 + corner * 4 + 1] = highMesh.normals[nrmBase + 1];
        highTriangleData[base + 12 + corner * 4 + 2] = highMesh.normals[nrmBase + 2];
      }
    }
    highTriangleData[base + 24] = highNormals[triangleId * 3];
    highTriangleData[base + 25] = highNormals[triangleId * 3 + 1];
    highTriangleData[base + 26] = highNormals[triangleId * 3 + 2];
  }

  const lowTexelData = new Float32Array(texelCount * 16);
  for (let texel = 0; texel < texelCount; texel++) {
    const triangle = surface.triangleOf[texel];
    if (triangle < 0) continue;
    const faceNormal = [normals[triangle * 3], normals[triangle * 3 + 1], normals[triangle * 3 + 2]];
    const normal = shadingNormal(geometry, surface.corners, triangle, texel, resolution, faceNormal);
    const frame = tangentFrame(geometry, surface.corners, triangle, normal);
    if (!frame) continue;
    const base = texel * 16;
    lowTexelData[base] = surface.points[texel * 3];
    lowTexelData[base + 1] = surface.points[texel * 3 + 1];
    lowTexelData[base + 2] = surface.points[texel * 3 + 2];
    lowTexelData[base + 3] = 1;
    lowTexelData[base + 4] = normal[0];
    lowTexelData[base + 5] = normal[1];
    lowTexelData[base + 6] = normal[2];
    lowTexelData[base + 8] = frame.tangent[0];
    lowTexelData[base + 9] = frame.tangent[1];
    lowTexelData[base + 10] = frame.tangent[2];
    lowTexelData[base + 12] = frame.bitangent[0];
    lowTexelData[base + 13] = frame.bitangent[1];
    lowTexelData[base + 14] = frame.bitangent[2];
  }

  const paramsBytes = new ArrayBuffer(32);
  const paramsUint = new Uint32Array(paramsBytes);
  const paramsFloat = new Float32Array(paramsBytes);
  paramsUint[0] = texelCount;
  paramsUint[1] = hasHighNormals ? 1 : 0;
  paramsFloat[4] = cage;
  paramsFloat[5] = reach;

  const pipelineEntry = await getComputePipeline(device, 'high-to-low', 'mesh-map-bake-high-to-low', HIGH_TO_LOW_WGSL, [
    { binding: 1, type: 'read-only-storage' },
    { binding: 2, type: 'read-only-storage' },
    { binding: 3, type: 'read-only-storage' },
    { binding: 4, type: 'storage' },
  ]);

  const outputByteLength = Math.max(16, texelCount * 48);
  const buffers = [
    createGpuBuffer(device, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, new Uint8Array(paramsBytes), 'htl-params'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, nodeData, 'htl-bvh'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, highTriangleData, 'htl-high-tris'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, lowTexelData, 'htl-low-texels'),
    createGpuBuffer(device, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, outputByteLength, 'htl-output'),
  ];

  const data = new Uint8ClampedArray(texelCount * 4);
  const hitOf = new Int32Array(texelCount).fill(-1);
  const hitPoints = new Float32Array(texelCount * 3);
  const hitNormals = new Float32Array(texelCount * 3);
  try {
    const rawOutput = await dispatchAndReadback(device, pipelineEntry, buffers, buffers[4], outputByteLength, texelCount);
    for (let texel = 0; texel < texelCount; texel++) {
      const outBase = texel * 12;
      for (let channel = 0; channel < 3; channel++) {
        data[texel * 4 + channel] = Math.round(Math.min(1, Math.max(0, rawOutput[outBase + channel])) * 255);
      }
      data[texel * 4 + 3] = 255;
      if (rawOutput[outBase + 3] > 0.5) {
        hitOf[texel] = texel;
        hitPoints[texel * 3] = rawOutput[outBase + 4];
        hitPoints[texel * 3 + 1] = rawOutput[outBase + 5];
        hitPoints[texel * 3 + 2] = rawOutput[outBase + 6];
        hitNormals[texel * 3] = rawOutput[outBase + 8];
        hitNormals[texel * 3 + 1] = rawOutput[outBase + 9];
        hitNormals[texel * 3 + 2] = rawOutput[outBase + 10];
      }
    }
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
  bleedIslandEdges(data, surface.triangleOf, resolution, bleed);
  return {
    resolution,
    coveredTexels,
    highCorners,
    lowTriangleOf: surface.triangleOf,
    hitOf,
    hitPoints,
    hitNormals,
    normal: Object.freeze({ width: resolution, height: resolution, data }),
  };
}

// Opens (or reuses) the engine's one shared GPUDevice through the device policy.
async function acquireBakeGpuDevice() {
  const session = await acquireDevice({
    purpose: 'WebGPU mesh map bake',
    kind: 'compute',
    backend: 'webgpu',
    supports: ['webgpu'],
    minStorageBuffers: MIN_STORAGE_BUFFERS,
    maxBufferBytes: MAX_BUFFER_BYTES,
  });
  return session.gpuDevice;
}

function resolveBakeRequest(options, feature) {
  const preferred = backendPreference();
  const requested = options.backend ?? (preferred === 'webgl2' ? 'auto' : preferred);
  return normalizeBackendRequest(requested, { feature, supports: BAKE_SUPPORTED_BACKENDS });
}

// Tracks what a bake tried so the result can say what ran. WebGPU failures are kept, not swallowed.
async function startBakeReport(request) {
  const report = { requested: request.value, tried: [], probe: null, skipWebGpu: false };
  if (request.backend === 'cpu' || request.backend === 'wasm') return report;
  report.probe = await probeDevices();
  if (request.backend === 'auto' && report.probe.webgpu.software) {
    report.tried.push({ backend: 'webgpu', reason: 'webgpu runs on a software adapter, which auto skips (pass webgpu to force it)' });
    report.skipWebGpu = true;
  }
  return report;
}

// An explicit "webgpu" never falls back quietly: it throws. "auto" (and "gpu") keep the reason in device.tried and go on.
function noteWebGpuFailure(report, error) {
  const reason = error?.message ?? String(error);
  if (report.requested === 'webgpu') {
    throw new Error(`The mesh map bake could not run on backend "webgpu": ${reason.replace(/[.\s]+$/, '')}. Pass backend "auto" to allow a fallback to WASM or the CPU.`);
  }
  report.tried.push({ backend: 'webgpu', reason });
}

// The result keeps its old shape (the map, or the set of maps) and gains a `device` field.
function withDevice(result, report, backend) {
  const entry = backend === 'webgpu' ? report.probe?.webgpu : null;
  const device = Object.freeze({
    requested: report.requested,
    backend,
    gpu: entry?.gpu ?? null,
    software: Boolean(entry?.software),
    tried: Object.freeze(report.tried.map(item => Object.freeze({ ...item }))),
  });
  return Object.freeze({ ...result, device });
}

async function invokeBakeAccelerator(accelerator, request) {
  if (typeof accelerator === 'function') return accelerator(request);
  return accelerator.bakeMapsChunk(request);
}

async function bakeScalarViaAccelerator(accelerator, { name, surface, normals, settings, reach, radius, sign }) {
  const texelCount = surface.triangleOf.length;
  const jobKey = nextJobKey++;
  const values = new Float32Array(texelCount);
  const mapKind = MESH_MAP_NAMES.indexOf(name);
  const chunkRequests = [];
  const chunkTexels = Math.max(CHUNK_TEXELS, Math.ceil(texelCount / 4));
  for (let texelStart = 0; texelStart < texelCount; texelStart += chunkTexels) {
    const chunkCount = Math.min(chunkTexels, texelCount - texelStart);
    chunkRequests.push({
      jobKey,
      hasMesh: texelStart === 0 ? 1 : 0,
      mesh: texelStart === 0 ? {
        positions: surface.geometry.positions,
        indices: surface.corners,
        uvs: surface.geometry.uvs,
        normals,
      } : undefined,
      mapKind,
      name,
      resolution: settings.resolution,
      texelStart,
      texelCount: chunkCount,
      rays: settings.rays,
      distance: reach ?? 0,
      radius: radius ?? 0,
      gain: settings.gain,
      seed: settings.seed,
      sign,
      points: surface.points.subarray(texelStart * 3, (texelStart + chunkCount) * 3),
      triangles: surface.triangleOf.subarray(texelStart, texelStart + chunkCount),
      triangleOf: surface.triangleOf,
      allPoints: surface.points,
      normals,
      spacingGroupOf: surface.spacingGroupOf,
    });
  }
  const results = await Promise.all(chunkRequests.map(request => invokeBakeAccelerator(accelerator, request)));
  for (let chunkIndex = 0; chunkIndex < results.length; chunkIndex++) {
    const chunkResult = results[chunkIndex];
    if (!chunkResult) return null;
    if (chunkResult.data instanceof Uint8ClampedArray || chunkResult.data instanceof Uint8Array) {
      return { directRgba: Object.freeze({ width: settings.resolution, height: settings.resolution, data: new Uint8ClampedArray(chunkResult.data) }) };
    }
    const chunkValues = chunkResult instanceof Float32Array ? chunkResult : chunkResult.values;
    if (!chunkValues) return null;
    values.set(chunkValues, chunkRequests[chunkIndex].texelStart);
  }
  return { values };
}

/**
 * Async implementation of `bakeMeshMap` supporting `'auto' | 'webgpu' | 'wasm' | 'cpu'` backends with clean fallback.
 */
export async function runBakeMeshMapAsync(geometry, name, options = {}, context) {
  const request = resolveBakeRequest(options, 'bakeMeshMapAsync');
  const backend = request.backend;
  if (!MESH_MAP_NAMES.includes(name)) {
    throw invalidField('meshMap name', name, `one of ${MESH_MAP_NAMES.join(', ')}; a high-to-low normal map comes from bakeHighToLowNormalMap`);
  }
  const { accelerator, bakeCpu, checkedSettings, prepareSurface, triangleNormals, meshExtent, toRgbaMap, curvatureReach } = context;
  const settings = checkedSettings(options);
  const surface = prepareSurface(geometry, name, settings);
  const report = await startBakeReport(request);
  if (backend === 'cpu') return withDevice(bakeCpu(geometry, name, options), report, 'cpu');

  const normals = triangleNormals(geometry.positions, surface.corners);
  if ((backend === 'webgpu' || backend === 'auto') && !report.skipWebGpu) {
    try {
      const device = await acquireBakeGpuDevice();
      let values;
      if (name === 'curvature') {
        const { low, radius } = curvatureReach(settings.radius, surface.geometry.positions);
        values = await bakeCurvatureOnWebGpu(device, { surface, normals, lowCorner: low, radius, gain: settings.gain });
      } else {
        const extent = meshExtent(surface.geometry.positions);
        const reach = settings.distance ?? (name === 'ao' ? extent * AMBIENT_DISTANCE_SHARE : extent);
        values = await bakeScalarRayMapOnWebGpu(device, { name, surface, normals, rays: settings.rays, seed: settings.seed, reach });
      }
      return withDevice(toRgbaMap(values, surface.triangleOf, settings.resolution), report, 'webgpu');
    } catch (error) {
      // Fall through cleanly to WASM or CPU when WebGPU is absent, adapter lost, or unsupported; the reason stays in device.tried.
      noteWebGpuFailure(report, error);
    }
  }

  if (backend === 'wasm' && !accelerator) {
    throw new Error('bakeMeshMapAsync: backend "wasm" requires registering an accelerator via setMeshMapBakeAccelerator(), or pass backend: "auto" / "cpu".');
  }
  if (accelerator && (backend === 'wasm' || backend === 'auto' || backend === 'webgpu')) {
    const extent = meshExtent(surface.geometry.positions);
    const reach = name === 'curvature' ? undefined : (settings.distance ?? (name === 'ao' ? extent * AMBIENT_DISTANCE_SHARE : extent));
    const curvatureInfo = name === 'curvature' ? curvatureReach(settings.radius, surface.geometry.positions) : null;
    const sign = name === 'thickness' ? -1 : 1;
    const accelerated = await bakeScalarViaAccelerator(accelerator, {
      name,
      surface,
      normals,
      settings,
      reach,
      radius: curvatureInfo?.radius,
      sign,
    });
    if (accelerated?.directRgba) return withDevice(accelerated.directRgba, report, 'wasm');
    if (accelerated?.values) return withDevice(toRgbaMap(accelerated.values, surface.triangleOf, settings.resolution), report, 'wasm');
    report.tried.push({ backend: 'wasm', reason: 'the registered accelerator returned no map' });
  }
  return withDevice(bakeCpu(geometry, name, options), report, 'cpu');
}

/**
 * Async implementation of `bakeHighToLowMaps` supporting `'auto' | 'webgpu' | 'wasm' | 'cpu'` backends.
 */
export async function runBakeHighToLowMapsAsync(geometry, highMesh, options = {}, context) {
  const request = resolveBakeRequest(options, 'bakeHighToLowMapsAsync');
  const backend = request.backend;
  const requested = options.maps ?? ['normal'];
  for (const name of requested) {
    if (name !== 'normal' && name !== 'color' && !MESH_MAP_NAMES.includes(name)) throw invalidField('maps', name, 'names from normal, curvature, ao, color');
  }
  const { accelerator, bakeCpu, checkedSettings, integerInRange, numberInRange, triangleCorners, createSurfaceIndex, prepareSurface, triangleNormals, meshExtent, checkRayWork, shadingNormal, tangentFrame, bleedIslandEdges, toRgbaMap, curvatureReach, scalarMapValues, traceHighToLow, meshMapLimits } = context;
  const helpers = { integerInRange, numberInRange, triangleCorners, createSurfaceIndex, prepareSurface, triangleNormals, meshExtent, checkRayWork, shadingNormal, tangentFrame, bleedIslandEdges, traceHighToLow, meshMapLimits };
  const settings = checkedSettings({ ...options, resolution: options.resolution ?? 512 });
  const report = await startBakeReport(request);
  if (backend === 'cpu' || requested.includes('color')) {
    if (requested.includes('color') && backend !== 'cpu') report.tried.push({ backend: request.backend === 'wasm' ? 'wasm' : 'webgpu', reason: 'the color map is baked on the CPU' });
    return withDevice(bakeCpu(geometry, highMesh, options), report, 'cpu');
  }
  if (backend === 'wasm' && !accelerator) {
    throw new Error('bakeHighToLowMapsAsync: backend "wasm" requires registering an accelerator via setMeshMapBakeAccelerator(), or pass backend: "auto" / "cpu".');
  }

  let trace = null;
  let device = null;
  if ((backend === 'webgpu' || backend === 'auto') && !report.skipWebGpu) {
    try {
      device = await acquireBakeGpuDevice();
      trace = await traceHighToLowOnWebGpu(device, geometry, highMesh, { bleed: DEFAULT_BAKE_BLEED, ...options }, helpers);
    } catch (error) {
      trace = null;
      noteWebGpuFailure(report, error);
    }
  }

  if (!trace) {
    if (accelerator && (backend === 'wasm' || backend === 'auto' || backend === 'webgpu')) {
      const cpuNormalOnly = bakeCpu(geometry, highMesh, { ...options, maps: ['normal'] });
      const acceleratedResult = { hitTexels: cpuNormalOnly.hitTexels, coveredTexels: cpuNormalOnly.coveredTexels };
      if (requested.includes('normal')) acceleratedResult.normal = cpuNormalOnly.normal;
      if (cpuNormalOnly.hitTexels === 0 || requested.every(name => name === 'normal')) return acceleratedResult;
      const fallbackTrace = helpers.traceHighToLow(geometry, highMesh, { bleed: DEFAULT_BAKE_BLEED, ...options });
      const surface = { geometry: highMesh, corners: fallbackTrace.highCorners, triangleOf: fallbackTrace.hitOf, spacingGroupOf: fallbackTrace.lowTriangleOf, points: fallbackTrace.hitPoints };
      const rays = options.rays ?? Math.max(1, Math.min(settings.rays, Math.floor(meshMapLimits.maxRayCasts / cpuNormalOnly.hitTexels)));
      for (const name of requested.filter(candidate => candidate !== 'normal')) {
        checkRayWork(cpuNormalOnly.hitTexels, rays);
        const extent = meshExtent(surface.geometry.positions);
        const reach = name === 'curvature' ? undefined : (settings.distance ?? (name === 'ao' ? extent * AMBIENT_DISTANCE_SHARE : extent));
        const curvatureInfo = name === 'curvature' ? curvatureReach(settings.radius, surface.geometry.positions) : null;
        const accelerated = await bakeScalarViaAccelerator(accelerator, {
          name,
          surface,
          normals: fallbackTrace.hitNormals,
          settings: { ...settings, rays },
          reach,
          radius: curvatureInfo?.radius,
          sign: name === 'thickness' ? -1 : 1,
        });
        if (accelerated?.directRgba) acceleratedResult[name] = accelerated.directRgba;
        else if (accelerated?.values) acceleratedResult[name] = toRgbaMap(accelerated.values, fallbackTrace.hitOf, settings.resolution);
        else acceleratedResult[name] = toRgbaMap(scalarMapValues(name, { surface, normals: fallbackTrace.hitNormals, resolution: settings.resolution }, { ...settings, rays }), fallbackTrace.hitOf, settings.resolution);
      }
      return withDevice(acceleratedResult, report, 'wasm');
    }
    return withDevice(bakeCpu(geometry, highMesh, options), report, 'cpu');
  }

  const hitTexels = trace.hitOf.reduce((count, texel) => count + (texel >= 0 ? 1 : 0), 0);
  const result = { hitTexels, coveredTexels: trace.coveredTexels };
  if (requested.includes('normal')) result.normal = trace.normal;
  if (hitTexels === 0) return withDevice(result, report, 'webgpu');
  const surface = { geometry: highMesh, corners: trace.highCorners, triangleOf: trace.hitOf, spacingGroupOf: trace.lowTriangleOf, points: trace.hitPoints };
  const contextData = { surface, normals: trace.hitNormals, resolution: settings.resolution };
  const rays = options.rays ?? Math.max(1, Math.min(settings.rays, Math.floor(meshMapLimits.maxRayCasts / hitTexels)));
  for (const name of requested.filter(candidate => candidate !== 'normal')) {
    checkRayWork(hitTexels, rays);
    try {
      let values;
      if (name === 'curvature') {
        const { low, radius } = curvatureReach(settings.radius, surface.geometry.positions);
        values = await bakeCurvatureOnWebGpu(device, { surface, normals: trace.hitNormals, lowCorner: low, radius, gain: settings.gain });
      } else {
        const extent = meshExtent(surface.geometry.positions);
        const reach = settings.distance ?? (name === 'ao' ? extent * AMBIENT_DISTANCE_SHARE : extent);
        values = await bakeScalarRayMapOnWebGpu(device, { name, surface, normals: trace.hitNormals, rays, seed: settings.seed, reach });
      }
      result[name] = toRgbaMap(values, trace.hitOf, settings.resolution);
    } catch (error) {
      noteWebGpuFailure(report, new Error(`the ${name} map failed on WebGPU: ${error?.message ?? error}`));
      result[name] = toRgbaMap(scalarMapValues(name, contextData, { ...settings, rays }), trace.hitOf, settings.resolution);
    }
  }
  return withDevice(result, report, 'webgpu');
}
