// A bounded depth-only A-buffer. Each atomic insertion keeps the largest distinct
// depth in the slot and carries the smaller one forward. After replaying the block
// the last depth becomes the exclusive bound for the next gather.
import { gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

export const BLOCK = 8;

export function gatherDepth(capacity, reversedDepth = false) {
  return `
@group(3) @binding(6) var<storage, read_write> depths: array<atomic<u32>>;
fn gather(z: f32, address: u32) {
  var key = ${reversedDepth ? '0x3f800001u - bitcast<u32>(z)' : 'bitcast<u32>(z)'};
  for (var i = 0u; i < ${capacity}u; i++) {
    let prior = atomicMax(&depths[address * ${capacity}u + i], key);
    if (prior == 0u || prior == key) { break; }
    key = min(key, prior);
  }
}
`;
}

export function blockCapacity(renderer, reservedBytes, bound) {
  const { canvas: { width, height }, device, samples } = renderer;
  const spare = (renderer.memoryBudgetMiB ?? Infinity) * 1048576 - (renderer.memoryPlan?.estimatedBytes ?? 0) - reservedBytes;
  const slots = Math.floor(Math.min(64 * 1048576, device.limits.maxStorageBufferBindingSize, spare) / (width * height * samples * 4));
  if (slots < BLOCK || bound < BLOCK) return 0;
  // Avoid long insertion chains on high-overdraw draws.
  if (bound > 256) return BLOCK;
  const room = Math.min(slots, bound);
  return room >= 32 ? 32 : room >= 16 ? 16 : BLOCK;
}

export function depthBlock(renderer, reservedBytes, capacity = blockCapacity(renderer, reservedBytes, BLOCK)) {
  if (!capacity) return null;
  const { canvas: { width, height }, device, samples } = renderer;
  const size = width * height * samples * capacity * 4;
  const usage = gpuBufferUsageFlags();
  const buffer = device.createBuffer({ size, usage: usage.STORAGE | usage.COPY_DST });
  const module = device.createShaderModule({ code: `
struct Vertex {
  @builtin(position) position: vec4<f32>,
  @location(0) @interpolate(flat) slot: u32,
};
@vertex
fn vertex(@builtin(vertex_index) index: u32, @builtin(instance_index) slot: u32) -> Vertex {
  let corner = vec2<f32>(f32(index & 1u), f32(index >> 1u));
  return Vertex(vec4<f32>(corner * 4.0 - 1.0, 0.0, 1.0), slot);
}
@group(0) @binding(0) var<storage, read> depths: array<u32>;
@fragment
fn fragment(input: Vertex${samples > 1 ? ', @builtin(sample_index) sample: u32' : ''}) -> @builtin(frag_depth) f32 {
  let pixel = u32(input.position.y) * ${width}u + u32(input.position.x);
  let address = pixel * ${samples}u + ${samples > 1 ? 'sample' : '0u'};
  return ${renderer.reversedDepth ? 'select(bitcast<f32>(0x3f800001u - depths[address * ' + capacity + 'u + input.slot]), 1.0, depths[address * ' + capacity + 'u + input.slot] == 0u)' : 'bitcast<f32>(depths[address * ' + capacity + 'u + input.slot])'};
}` });
  const pipeline = device.createRenderPipeline({
    layout: 'auto', vertex: { module, entryPoint: 'vertex' },
    fragment: { module, entryPoint: 'fragment', targets: [] },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
    multisample: { count: samples },
  });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }],
  });
  return {
    buffer, capacity,
    extract(pass, slot) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3, 1, 0, slot);
    },
  };
}
