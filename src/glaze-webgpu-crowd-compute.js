import { mat4, vec3 } from 'gl-matrix';
import { gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

function pipelineFor(device, transform) {
  const module = device.createShaderModule({ code: `
@group(0) @binding(0) var<storage, read> palette: array<mat4x4<f32>>;
@group(0) @binding(1) var<uniform> actor: vec4<f32>;
@group(0) @binding(2) var<storage, read> base: array<f32>;
@group(0) @binding(3) var<storage, read_write> position: array<f32>;
@group(0) @binding(4) var<storage, read_write> normal: array<f32>;
@compute @workgroup_size(64)
fn animate(@builtin(global_invocation_id) index: vec3<u32>) {
  let i = index.x * 3u;
  if (i >= u32(actor.z)) { return; }
  ${transform.wgsl}
  let p = pose * vec4<f32>(base[i], base[i+1u], base[i+2u], 1.0);
  let j = i + u32(actor.z);
  let n = pose * vec4<f32>(base[j], base[j+1u], base[j+2u], 0.0);
  for (var axis = 0u; axis < 3u; axis++) {
    position[i + axis] = p[axis];
    normal[i + axis] = n[axis];
  }
}` });
  return device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'animate' } });
}

function prepare(renderer, batch, transform, length) {
  const { device } = renderer;
  const { positions, normals } = batch.parts[0].geometry;
  const flags = gpuBufferUsageFlags();
  const allocate = (size, usage) => {
    const buffer = device.createBuffer({ size, usage: usage | flags.COPY_DST });
    renderer.gpuBuffers.push(buffer);
    return buffer;
  };
  if (renderer.actorProgram?.transform !== transform) {
    renderer.actorProgram = { transform, pipeline: pipelineFor(device, transform), palettes: new WeakMap() };
  }
  const { pipeline, palettes } = renderer.actorProgram;
  const crowd = batch.parts[0].crowd;
  if (!palettes.has(crowd)) palettes.set(crowd, { buffer: allocate(length, flags.STORAGE) });
  const palette = palettes.get(crowd);
  const actor = allocate(16, flags.UNIFORM);
  const base = allocate(positions.length * 8, flags.STORAGE);
  device.queue.writeBuffer(base, 0, Float32Array.from(positions));
  if (normals) device.queue.writeBuffer(base, positions.length * 4, Float32Array.from(normals));
  const buffers = [palette.buffer, actor, base, batch.positionBuffer, batch.normalBuffer];
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
  });
  return { pipeline, transform, palette, actor, group };
}

export function computeCrowd(renderer, batch, transform, time, slot, encoder) {
  const part = batch.parts[0];
  const { data } = part.crowd;
  const start = (transform.joint + slot * transform.stride) * 16;
  if (!(data instanceof Float32Array) || start + 16 > data.length || !data.subarray(start, start + 16).every(Number.isFinite)) {
    throw new RangeError('Crowd palette needs a finite joint matrix for each actor. Check joint and stride.');
  }
  const pose = batch.actorCompute ??= prepare(renderer, batch, transform, data.byteLength);
  if (pose.transform !== transform || pose.palette.buffer.size !== data.byteLength) throw new Error('Rebuild the renderer after changing the crowd transform or palette length.');
  const { positions } = part.geometry;
  if (pose.palette.encoder !== encoder) {
    renderer.device.queue.writeBuffer(pose.palette.buffer, 0, data);
    pose.palette.encoder = encoder;
  }
  renderer.device.queue.writeBuffer(pose.actor, 0, new Float32Array([time, slot, positions.length, 0]));
  const pass = encoder.beginComputePass();
  pass.setPipeline(pose.pipeline);
  pass.setBindGroup(0, pose.group);
  pass.dispatchWorkgroups(Math.ceil(positions.length / 192));
  pass.end();
  // Contact ranking runs synchronously. Mirror just the local joint on the CPU
  // to avoid reading the GPU vertex buffer back before recording the frame.
  const matrix = data.slice(start, start + 16);
  for (let i = 0; i < 3; i++) matrix[12 + i] += time * transform.velocity[i] + slot * transform.spacing[i];
  mat4.multiply(matrix, part.matrix, matrix);
  const world = batch.crowdPose ??= new Float32Array(positions.length);
  const point = vec3.create();
  for (let i = 0; i < positions.length; i += 3) {
    vec3.set(point, positions[i], positions[i + 1], positions[i + 2]);
    world.set(vec3.transformMat4(point, point, matrix), i);
  }
  if (batch.castShadow || batch.castsTintedShadow) renderer.shadowsDirty = true;
}
