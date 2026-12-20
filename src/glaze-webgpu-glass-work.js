import { glassWorkShader } from './flush-glass-rays.js';
import { glassWorkPlan } from './flush-glass-work.js';
import { gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

function wavePipeline(device) {
  const code = glassWorkShader(true) + `
struct CameraWork {
  inverse: mat4x4<f32>, eye: vec4<f32>, region: vec4<f32>, size: vec4<f32>
}
@group(0) @binding(1) var<uniform> camera: CameraWork;
@group(0) @binding(2) var<storage, read_write> slots: array<vec4<f32>>;
@compute @workgroup_size(8, 8)
fn resumeGlass(@builtin(global_invocation_id) index: vec3<u32>) {
  let size = vec2<u32>(camera.region.zw);
  if (any(index.xy >= size)) { return; }
  let address = 1u + (index.y * size.x + index.x) * 3u;
  var work = GlassWork(slots[address], slots[address + 1u], slots[address + 2u]);
  if (work.light.w == 2.0) { return; }
  if (work.light.w == 0.0) {
    let pixel = vec2<f32>(index.xy) + camera.region.xy + 0.5;
    let clip = (pixel * 2.0 / camera.size.xy - 1.0) * vec2<f32>(1.0, -1.0);
    let world = camera.inverse * vec4<f32>(clip, 0.5, 1.0);
    work.point = vec4<f32>(camera.eye.xyz, 0.0);
    work.ray = vec4<f32>(normalize(world.xyz / world.w - camera.eye.xyz), 0.0);
    work.light = vec4<f32>(1.0);
  }
  work = advanceGlass(work);
  slots[address] = work.point;
  slots[address + 1u] = work.ray;
  slots[address + 2u] = work.light;
}`;
  return device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code, label: 'glass continuation' }), entryPoint: 'resumeGlass' },
  });
}

export function runGlassWork(layers, encoder, reserved) {
  const renderer = layers.renderer;
  const { device, rayTree } = renderer;
  const spare = (renderer.memoryBudgetMiB ?? Infinity) * 1048576 - (renderer.memoryPlan?.estimatedBytes ?? 0) - reserved - 128;
  const plan = glassWorkPlan(renderer, rayTree, Math.min(spare, device.limits.maxStorageBufferBindingSize - 16), true);
  if (!plan) return null;
  const usage = gpuBufferUsageFlags();
  const pipeline = layers.wavePipeline ??= wavePipeline(device);
  const camera = layers.waveCamera ??= device.createBuffer({ size: 112, usage: usage.UNIFORM | usage.COPY_DST });
  if (!layers.waveBuffer || layers.waveBuffer.size < plan.size + 16) {
    layers.waveBuffer?.destroy();
    layers.waveBuffer = device.createBuffer({ size: plan.size + 16, usage: usage.STORAGE | usage.COPY_DST });
    layers.bindings = new WeakMap();
  }
  const buffer = layers.waveBuffer;
  device.queue.writeBuffer(camera, 0, plan.uniforms);
  device.queue.writeBuffer(buffer, 0, plan.uniforms.subarray(20, 24));
  encoder.clearBuffer(buffer, 16, plan.size);
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [layers.rays, camera, buffer].map((resource, binding) => ({ binding, resource: { buffer: resource } })),
  });
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  for (let i = 0; i < plan.passes; i++) pass.dispatchWorkgroups(Math.ceil(plan.columns / 8), Math.ceil(plan.rows / 8));
  pass.end();
  return plan;
}

export function queuedGlass(source) {
  const read = `
@group(3) @binding(9) var<storage, read> glassQueue: array<vec4<f32>>;
fn queuedPath(input: VertexOutput, position: vec3<f32>, view: vec3<f32>, normal: vec3<f32>, shell: i32) -> GlassPath {
  var startPoint = vec4<f32>(frame.eyeAndExposure.xyz, 0.0);
  var startRay = vec4<f32>(-view, 0.0);
  var startLight = vec4<f32>(1.0, 1.0, 1.0, 0.0);
  let region = vec4<i32>(glassQueue[0]);
  let pixel = vec2<i32>(input.clipPosition.xy) - region.xy;
  if (all(pixel >= vec2<i32>(0)) && all(pixel < region.zw)) {
    let address = u32(1 + (pixel.y * region.z + pixel.x) * 3);
    let point = glassQueue[address];
    let tint = glassQueue[address + 2u];
    if (point.w > 0.0) {
      if (i32(point.w) != shell) { discard; }
      startPoint = point;
      startRay = glassQueue[address + 1u];
      startLight = tint;
      if (tint.w == 2.0) { return GlassPath(point.xyz, startRay.xyz, tint.xyz); }
    }
  }
  return continueGlass(position, normal, shell, startPoint, startRay, startLight);
}`;
  return source.replace('let path = throughVolumes(', 'let path = queuedPath(input, ') + read;
}
