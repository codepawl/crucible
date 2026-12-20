import { pressureProjection } from './glaze-webgpu-pressure.js';
import { boundedInteger, boundedNumber, rejectUnknownKeys } from './physics-values.js';

const kernel = `
struct Volume { dims:vec3u, timestep:f32, origin:vec3f, cell:f32 }
struct Particle { position:vec4f, velocity:vec4f }
struct Control { start:u32, amount:u32, blend:f32, speedLimit:f32 }
struct Sums { momentum:array<atomic<i32>,3>, mass:array<atomic<i32>,3>, count:atomic<i32> }
@group(0) @binding(0) var<uniform> grid:Volume;
@group(0) @binding(1) var<storage,read> solid:array<u32>;
@group(0) @binding(2) var<storage,read_write> sums:array<Sums>;
@group(0) @binding(3) var<storage,read_write> field:array<vec4f>;
@group(0) @binding(4) var<storage,read_write> initial:array<vec4f>;
@group(0) @binding(5) var<storage,read_write> faces:array<vec4f>;
@group(0) @binding(6) var<storage,read_write> rhs:array<vec2f>;
@group(0) @binding(7) var<storage,read_write> pressure:array<f32>;
@group(0) @binding(8) var<storage,read_write> result:array<f32>;
@group(0) @binding(9) var<storage,read_write> particles:array<Particle>;
@group(0) @binding(10) var<storage,read> source:array<Particle>;
@group(0) @binding(11) var<uniform> control:Control;
fn indexOf(coord:vec3u)->u32{
 return coord.x+grid.dims.x*(coord.y+grid.dims.y*coord.z);
}
fn strides()->vec3u{return vec3u(1,grid.dims.x,grid.dims.x*grid.dims.y);}
fn blocked(p:vec3f)->bool{
 let coord=(p-grid.origin)/grid.cell;
 if(any(coord<vec3f(1.))||any(coord>=vec3f(grid.dims)-1.)){return true;}
 return solid[indexOf(vec3u(coord))]!=0u;
}
fn offset(axis:u32)->vec3f{
 var delta=vec3f(.5);
 delta[axis]=1.;
 return delta;
}
fn corner(j:u32)->vec3u{return vec3u(j&1u,(j>>1u)&1u,j>>2u);}
fn weight(fraction:vec3f,delta:vec3u)->f32{
 let factors=select(1.-fraction,fraction,delta==vec3u(1));
 return factors.x*factors.y*factors.z;
}
// Use identical trilinear kernels on both transfers, with an independent
// mass at each positive face. Integer accumulation keeps replay deterministic.
@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;
 let count=arrayLength(&particles);
 if(i>=count){return;}
 let local=(i+count-control.start%count)%count;
 if(local<control.amount){particles[i]=source[(control.start+local)%arrayLength(&source)];}
 let particle=particles[i];
 let coord=(particle.position.xyz-grid.origin)/grid.cell;
 atomicAdd(&sums[indexOf(vec3u(coord))].count,1);
 for(var axis=0u;axis<3u;axis++){
  let samplePos=coord-offset(axis);
  let base=vec3u(floor(samplePos));
  for(var j=0u;j<8u;j++){
   let delta=corner(j);
   let at=indexOf(base+delta);
   let mass=round(4096.*weight(fract(samplePos),delta));
   if(mass>0.){
    atomicAdd(&sums[at].mass[axis],i32(mass));
    atomicAdd(&sums[at].momentum[axis],i32(round(mass*particle.velocity[axis]*64.)));
   }
  }
 }
}
@compute @workgroup_size(8,4,4)
fn normalizeFaces(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 if(solid[i]!=0u){
  faces[i]=vec4f(0.,0.,0.,-1.);
  initial[i]=vec4f(0.);
  return;
 }
 let stride=strides();
 var velocity=vec3f(0.);
 var next=vec3f(0.);
 for(var axis=0u;axis<3u;axis++){
  let mass=atomicLoad(&sums[i].mass[axis]);
  if(mass>0){
   velocity[axis]=f32(atomicLoad(&sums[i].momentum[axis]))/(64.*f32(mass));
   if(solid[i+stride[axis]]==0u){
    next[axis]=velocity[axis]-select(0.,9.81*grid.timestep,axis==1u);
   }
  }
 }
 let count=atomicLoad(&sums[i].count);
 initial[i]=vec4f(velocity,f32(count));
 faces[i]=vec4f(next,select(0.,1.,count>0));
}
${pressureProjection}
@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;
 if(i>=arrayLength(&particles)){return;}
 let particle=particles[i];
 let coord=(particle.position.xyz-grid.origin)/grid.cell;
 var pic=vec3f(0.);
 var change=vec3f(0.);
 for(var axis=0u;axis<3u;axis++){
  let samplePos=coord-offset(axis);
  let base=vec3u(floor(samplePos));
  for(var j=0u;j<8u;j++){
   let delta=corner(j);
   let at=indexOf(base+delta);
   let contribution=weight(fract(samplePos),delta);
   pic[axis]+=contribution*field[at][axis];
   change[axis]+=contribution*(field[at][axis]-initial[at][axis]);
  }
 }
 let flip=particle.velocity.xyz+change;
 var velocity=mix(pic,flip,control.blend);
 velocity*=min(1.,control.speedLimit/max(.00001,length(velocity)));
 var position=particle.position.xyz;
 let steps=max(1u,u32(ceil(length(velocity)*grid.timestep/(.45*grid.cell))));
 let dt=grid.timestep/f32(steps);
 for(var j=0u;j<steps;j++){
  for(var axis=0u;axis<3u;axis++){
   var trial=position;
   trial[axis]+=velocity[axis]*dt;
   if(blocked(trial)){velocity[axis]=0.;}else{position=trial;}
  }
 }
 particles[i]=Particle(vec4f(position,particle.position.w+grid.timestep),vec4f(velocity,length(change)));
}
`;

export function createWebGpuFlip(device, options) {
  rejectUnknownKeys(options, ['size', 'origin', 'cellSize', 'solid', 'particles', 'source', 'blend', 'speedLimit', 'particlesPerSecond', 'iterations', 'frequency'], 'liquid volume');
  const { size, origin, cellSize, solid, particles, source = particles, blend = .96, speedLimit = 5, particlesPerSecond = 0, iterations = 24, frequency = 96 } = options;
  if (!Array.isArray(size) || size.length !== 3 || !Array.isArray(origin) || origin.length !== 3) {
    throw new RangeError('Pass three dimensions and three origin coordinates.');
  }
  for (const value of size) boundedInteger(value, 'dimension', 4, 512, 64);
  for (const value of origin) boundedNumber(value, 'origin', -1000, 1000, 0);
  boundedNumber(cellSize, 'cellSize', .0001, 10, .01);
  boundedInteger(iterations, 'iterations', 2, 256, 32);
  boundedInteger(frequency, 'frequency', 1, 1000, 96);
  if (iterations % 2) throw new RangeError('Use an even number of pressure iterations.');
  const [width, height, depth] = size;
  const cells = width * height * depth;
  if (cells > 2097152 || !(solid instanceof Uint32Array) || solid.length !== cells) {
    throw new RangeError('Supply a uint32 solid mask for up to 2097152 cells.');
  }
  boundedNumber(blend, 'blend', 0, 1, .96);
  boundedNumber(speedLimit, 'speedLimit', .01, 50, 5);
  if (speedLimit > 128 * frequency * cellSize) throw new RangeError('Increase frequency for collision substeps.');
  const walls = solid.slice();
  for (let i = 0; i < cells; i++) {
    const x = i % width;
    const y = Math.floor(i / width) % height;
    const z = Math.floor(i / (width * height));
    if (!x || !y || !z || x === width - 1 || y === height - 1 || z === depth - 1) walls[i] = 1;
  }
  for (const data of new Set([particles, source])) {
    if (!(data instanceof Float32Array) || !data.length || data.length % 8 || data.length > 8 * 2097152 || !data.every(Number.isFinite)) {
      throw new RangeError('Supply eight finite floats per particle.');
    }
    for (let i = 0; i < data.length; i += 8) {
      const [x, y, z] = origin.map((value, axis) => Math.floor((data[i + axis] - value) / cellSize));
      if (x < 1 || x >= width - 1 || y < 1 || y >= height - 1 || z < 1 || z >= depth - 1 || walls[x + width * (y + height * z)]) {
        throw new RangeError('Place particles inside open cells, excluding the outer wall.');
      }
    }
  }
  const count = particles.length / 8;
  boundedNumber(particlesPerSecond, 'particlesPerSecond', 0, count * frequency, 0);
  const usage = GPUBufferUsage;
  const storage = usage.STORAGE | usage.COPY_SRC;
  const allocate = (bytes, flags = storage) => device.createBuffer({ size: bytes, usage: flags | usage.COPY_DST });
  const grid = allocate(32, usage.UNIFORM);
  const parameters = new Float32Array(8);
  new Uint32Array(parameters.buffer).set(size);
  parameters.set([1 / frequency, ...origin, cellSize], 3);
  const bed = allocate(cells * 4);
  const sums = allocate(cells * 28);
  const field = allocate(cells * 16);
  const initial = allocate(cells * 16);
  const faces = allocate(cells * 16);
  const markers = allocate(particles.byteLength, storage | usage.VERTEX);
  const inlet = allocate(source.byteLength);
  const control = allocate(16, usage.UNIFORM);
  const rhs = allocate(cells * 8);
  const pressure = allocate(cells * 4);
  const result = allocate(cells * 4);
  const buffers = [grid, bed, sums, field, initial, faces, rhs, pressure, result, markers, inlet, control];
  device.queue.writeBuffer(grid, 0, parameters);
  device.queue.writeBuffer(bed, 0, walls);
  device.queue.writeBuffer(inlet, 0, source);
  const module = device.createShaderModule({ code: kernel });
  const groups = [Math.ceil(width / 8), Math.ceil(height / 4), Math.ceil(depth / 4)];
  function stage(entryPoint, bindings, resources = buffers, workgroups = groups) {
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: bindings.map(binding => ({ binding, resource: { buffer: resources[binding] } })),
    });
    return pass => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(...workgroups);
    };
  }
  const dispatch = [Math.ceil(count / 64)];
  const scatter = stage('scatter', [0, 2, 9, 10, 11], buffers, dispatch);
  const normalize = stage('normalizeFaces', [0, 1, 2, 4, 5]);
  const gather = stage('gather', [0, 1, 3, 4, 9, 11], buffers, dispatch);
  const divergence = stage('divergence', [0, 3, 5, 6, 7]);
  const even = stage('jacobi', [0, 6, 7, 8]);
  const odd = stage('jacobi', [0, 6, 7, 8], [...buffers.slice(0, 7), result, pressure]);
  const project = stage('project', [0, 3, 5, 7]);
  const seed = particles.slice();
  const settings = new Float32Array([0, 0, blend, speedLimit]);
  const schedule = new Uint32Array(settings.buffer);
  let step = 0;
  let recycled = 0;
  function advance(steps = 1, pump = true, afterStep) {
    boundedInteger(steps, 'steps', 0, 10000, 1);
    for (let j = 0; j < steps; j++) {
      const next = pump ? recycled + particlesPerSecond / frequency : recycled;
      schedule[0] = Math.floor(recycled);
      schedule[1] = Math.floor(next) - Math.floor(recycled);
      device.queue.writeBuffer(control, 0, settings);
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(sums);
      const pass = encoder.beginComputePass();
      scatter(pass);
      normalize(pass);
      divergence(pass);
      for (let i = 0; i < iterations; i += 2) {
        even(pass);
        odd(pass);
      }
      project(pass);
      gather(pass);
      pass.end();
      afterStep?.(encoder);
      device.queue.submit([encoder.finish()]);
      recycled = next;
      step++;
    }
  }
  function reset() {
    step = recycled = 0;
    device.queue.writeBuffer(markers, 0, seed);
    const encoder = device.createCommandEncoder();
    for (const buffer of [field, initial, faces]) encoder.clearBuffer(buffer);
    device.queue.submit([encoder.finish()]);
  }
  function dispose() {
    for (const buffer of buffers) buffer.destroy();
  }
  reset();
  return { field, grid, initial, faces, frequency, particles: markers, count, get step() { return step; }, reset, advance, dispose };
}
