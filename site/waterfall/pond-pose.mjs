import { mat3 } from 'gl-matrix';

// Keep bind poses and displacements on the GPU. Only transforms, morph
// weights and wet film depths change when the garden moves.
const shader = `
struct Vertex { position:vec4f, normal:vec4f, color:vec4f, surface:vec4f }
struct Pose { world:mat4x4f, normal:mat3x3f, first:u32, count:u32, stride:u32, wet:u32 }
@group(0) @binding(0) var<storage,read> base:array<Vertex>;
@group(0) @binding(1) var<storage,read> owner:array<vec2u>;
@group(0) @binding(2) var<storage,read> pose:array<Pose>;
@group(0) @binding(3) var<storage,read> movement:array<vec4f>;
@group(0) @binding(4) var<storage,read> weights:array<f32>;
@group(0) @binding(5) var<storage,read> film:array<f32>;
@group(0) @binding(6) var<storage,read_write> outputVertices:array<Vertex>;
@compute @workgroup_size(64)
fn update(@builtin(global_invocation_id) id:vec3u) {
 let i=id.x;
 if(i>=arrayLength(&base)){return;}
 let part=pose[owner[i].x];
 var v=base[i];
 var position=v.position.xyz;
 for(var k=0u;k<part.count;k++){
  let displacement=movement[part.first+k*part.stride+owner[i].y];
  position+=displacement.xyz*weights[u32(displacement.w)+k];
 }
 v.position=vec4f((part.world*vec4f(position,1.)).xyz,v.position.w);
 v.normal=vec4f(part.normal*v.normal.xyz,v.normal.w);
 if(part.wet!=0u){v.surface.w=film[i];}
 outputVertices[i]=v;
}`;

export function createPosePipeline(device) {
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: shader }), entryPoint: 'update' },
  });
  return function animate(items, data, scales, output) {
    const size = data.length / 16;
    const owner = new Uint32Array(2 * size);
    const transforms = new Float32Array(items.length * 32);
    const layout = new Uint32Array(transforms.buffer);
    const depths = new Float32Array(size);
    let weightCount = 0;
    let vectors = 0;
    for (const part of items) {
      const count = part.morph?.weights.length ?? 0;
      weightCount += count;
      vectors += count * part.geometry.positions.length / 3;
    }
    const movement = new Float32Array(Math.max(1, vectors) * 4);
    const weights = new Float32Array(Math.max(1, weightCount));
    let vertex = 0;
    let weight = 0;
    let next = 0;
    const normal = mat3.create();
    const updates = items.map((part, index) => {
      const { positions, normals, morphTargets } = part.geometry;
      const start = vertex;
      const count = positions.length / 3;
      const offset = index * 32;
      const first = weight;
      const channels = part.morph?.weights.length ?? 0;

      layout.set([next, channels, count], offset + 28);
      for (let i = 0; i < count; i++) {
        owner[2 * (start + i)] = index;
        owner[2 * (start + i) + 1] = i;
        const at = (start + i) * 16;
        for (let axis = 0; axis < 3; axis++) {
          data[at + axis] = positions[3 * i + axis];
          data[at + 4 + axis] = normals[3 * i + axis];
        }
        for (let k = 0; k < channels; k++) {
          const to = (next + k * count + i) * 4;
          const delta = morphTargets[k].positions;
          for (let axis = 0; axis < 3; axis++) movement[to + axis] = delta[3 * i + axis] * (scales[index]?.[i] ?? 1);
          movement[to + 3] = first;
        }
      }
      vertex += count;
      next += channels * count;
      weight += channels;
      return () => {
        transforms.set(part.matrix, offset);
        mat3.normalFromMat4(normal, part.matrix);
        for (let k = 0; k < 9; k++) transforms[offset + 16 + k + Math.floor(k / 3)] = normal[k];
        if (channels) weights.set(part.morph.weights, first);
        if (part.filmDepth) {
          depths.set(part.filmDepth, start);
          layout[offset + 31] = 1;
          return true;
        }
        return false;
      };
    });
    const buffers = [data, owner, transforms, movement, weights, depths].map(array => {
      const buffer = device.createBuffer({ size: array.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buffer, 0, array);
      return buffer;
    });
    buffers.push(output);
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    return pass => {
      let wet = false;
      for (const update of updates) if (update()) wet = true;
      device.queue.writeBuffer(buffers[2], 0, transforms);
      if (weightCount) device.queue.writeBuffer(buffers[4], 0, weights);
      if (wet) device.queue.writeBuffer(buffers[5], 0, depths);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(size / 64));
    };
  };
}
