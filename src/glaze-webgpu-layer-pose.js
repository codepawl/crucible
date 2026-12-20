import { WEBGPU_DEFORM_WGSL } from './glaze-webgpu-deformation.js';
import { gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

// Bake once before the exit, gather and replay passes. Keep the original vertex
// streams intact for the shadow, ID and lit pipelines, which skin in the vertex stage.
function posePipeline(device) {
  const module = device.createShaderModule({ code: WEBGPU_DEFORM_WGSL.replaceAll('@group(3)', '@group(0)') + `
@group(0) @binding(4) var<storage, read> positions: array<f32>;
@group(0) @binding(5) var<storage, read> normals: array<f32>;
@group(0) @binding(6) var<storage, read_write> posedPositions: array<f32>;
@group(0) @binding(7) var<storage, read_write> posedNormals: array<f32>;

@compute @workgroup_size(64)
fn pose(@builtin(global_invocation_id) index: vec3<u32>) {
  let i = index.x;
  if (i >= deform.flags.z) { return; }
  let start = 3u * i;
  let position = vec3<f32>(positions[start], positions[start + 1u], positions[start + 2u]);
  let normal = vec3<f32>(normals[start], normals[start + 1u], normals[start + 2u]);
  let skin = skinTransform(i);
  let p = skin * vec4<f32>(morphedPosition(position, i), 1.0);
  let n = deformedLinearNormal(skin, morphedNormal(normal, i));
  for (var lane = 0u; lane < 3u; lane++) {
    posedPositions[start + lane] = p[lane];
    posedNormals[start + lane] = n[lane];
  }
}` });
  return device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'pose' } });
}

export function poseLayer(layers, encoder, batch) {
  if (!batch.deformed) return batch;
  const { device } = layers.renderer;
  const pipeline = layers.posePipeline ??= posePipeline(device);
  if (!layers.poses.has(batch)) {
    const flags = gpuBufferUsageFlags();
    const size = batch.deform.vertexCount * 12;
    const stream = () => device.createBuffer({ size, usage: flags.STORAGE | flags.VERTEX });
    const positionBuffer = stream();
    const normalBuffer = stream();
    layers.targets.push(positionBuffer, normalBuffer);
    const buffers = [...batch.deform.poseBuffers, batch.positionBuffer, batch.normalBuffer, positionBuffer, normalBuffer];
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    layers.poses.set(batch, { positionBuffer, normalBuffer, group });
  }
  const pose = layers.poses.get(batch);
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, pose.group);
  pass.dispatchWorkgroups(Math.ceil(batch.deform.vertexCount / 64));
  pass.end();
  return Object.assign(pose, batch, { positionBuffer: pose.positionBuffer, normalBuffer: pose.normalBuffer });
}
