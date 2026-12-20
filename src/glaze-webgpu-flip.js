import { flowPressure } from './glaze-webgpu-flow-pressure.js';
import { movingPressure } from './glaze-webgpu-moving-pressure.js';
import { pressurePatches, refinedPressure, applyFinePressure } from './glaze-webgpu-refined-pressure.js';
import { meshPressure } from './glaze-webgpu-mesh-pressure.js';
import { triangleSweep, slideOnTriangles } from './glaze-webgpu-triangle-sweep.js';
import { pressureProjection } from './glaze-webgpu-pressure.js';
import { boundedInteger, boundedNumber, rejectUnknownKeys } from './physics-values.js';

const kernel = (triangles, refine, moving) => `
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
${triangles?.apertures ? meshPressure : pressureProjection}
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
 // A pressure wall may contain open space on either side. Preserve incident
 // momentum there until a geometric contact actually clips the motion.
 ${triangles ? `let bin=indexOf(vec3u(coord));
 if(rock[bin]!=rock[bin+1u]){
  velocity=mix(particle.velocity.xyz+vec3f(0.,-9.81*grid.timestep,0.),velocity,.24);
 }` : ''}
 ${refine ? applyFinePressure(moving) : ''}
 velocity*=min(1.,control.speedLimit/max(.00001,length(velocity)));
 var position=particle.position.xyz;
 let steps=max(1u,u32(ceil(length(velocity)*grid.timestep/(.45*grid.cell))));
 let dt=grid.timestep/f32(steps);
 for(var j=0u;j<steps;j++){
  ${triangles ? slideOnTriangles : `for(var axis=0u;axis<3u;axis++){
   var trial=position;
   trial[axis]+=velocity[axis]*dt;
   if(blocked(trial)){velocity[axis]=0.;}else{position=trial;}
  }`}
 }
 particles[i]=Particle(vec4f(position,particle.position.w+grid.timestep),vec4f(velocity,length(change)));
}
`;

export function createWebGpuFlip(device, options) {
  rejectUnknownKeys(options, ['size', 'origin', 'cellSize', 'solid', 'particles', 'source', 'blend', 'speedLimit', 'particlesPerSecond', 'iterations', 'frequency', 'viscosity', 'surfaceTension', 'markersPerCell', 'triangles', 'refinePressure', 'movingPressure', 'wetCellBudget'], 'liquid volume');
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
  const { viscosity = 0, surfaceTension = 0, markersPerCell = 8 } = options;
  boundedNumber(viscosity, 'viscosity', 0, 100, .001);
  boundedNumber(surfaceTension, 'surfaceTension', 0, 10, .072);
  boundedNumber(markersPerCell, 'markersPerCell', .1, 10000, 8);
  const scale = 1 / (1000 * frequency * cellSize ** 2);
  const diffusion = viscosity * scale;
  const capillarity = surfaceTension * scale;
  if (diffusion > 1 / 6 || capillarity > frequency * cellSize / Math.PI) {
    throw new RangeError('Increase frequency or cellSize for stable viscosity and surface tension.');
  }
  const material = viscosity > 0 || surfaceTension > 0;
  const { triangles } = options;
  if (triangles && (!(triangles.records instanceof Float32Array) || triangles.records.length <= cells ||
      triangles.cellSize !== cellSize || size.some((n, i) => triangles.size[i] !== n || triangles.origin[i] !== origin[i]))) {
    throw new RangeError('Build triangle bins with the same FLIP grid.');
  }
  if (triangles) {
    const { records, mask } = triangles;
    const offsets = new Uint32Array(records.buffer, records.byteOffset, cells + 1);
    if (!(mask instanceof Uint32Array) || mask.length !== cells || offsets[0] !== cells + 1 || offsets[cells] !== records.length) {
      throw new RangeError('Rebuild the triangle lookup with createTriangleBins.');
    }
    for (let i = 0; i < cells; i++) {
      const length = offsets[i + 1] - offsets[i];
      if (length < 0 || length % 9 || Boolean(mask[i]) !== Boolean(length)) {
        throw new RangeError('Rebuild inconsistent triangle ranges with createTriangleBins.');
      }
    }
  }
  const weights = triangles?.apertures?.slice();
  if (weights) {
    if (!(weights instanceof Float32Array) || weights.length !== cells * 4 || !weights.every(value => value >= 0 && value <= 1)) {
      throw new RangeError('Supply valid mesh pressure apertures.');
    }
    const strides = [1, width, width * height];
    for (let i = 0; i < cells; i++) {
      for (let axis = 0; axis < 3; axis++) {
        if (walls[i] || walls[i + strides[axis]]) weights[4 * i + axis] = 0;
      }
    }
  }
  const { refinePressure = false, movingPressure: moving = false } = options;
  if (typeof refinePressure !== 'boolean' || (refinePressure && !weights)) {
    throw new TypeError('Enable meshPressure before requesting pressure refinement.');
  }
  if (typeof moving !== 'boolean' || (moving && !refinePressure)) throw new TypeError('Enable refinePressure for movingPressure.');
  const flow = options.wetCellBudget !== undefined;
  const budget = flow ? options.wetCellBudget : 0;
  if (flow) {
    boundedInteger(budget, 'wetCellBudget', 1, Math.min(262144, cells), 1);
    if (!moving) throw new TypeError('Enable movingPressure before setting wetCellBudget.');
  }
  const patches = flow ? { count: budget * 8, lookup: new Uint32Array(cells + budget) } : refinePressure ? pressurePatches(size, triangles.mask, weights) : null;
  const refine = Boolean(patches?.count);
  if (refine && patches.count > (moving ? 2097152 : 4194240)) throw new RangeError('Reduce the number of refined boundary cells.');
  const usage = GPUBufferUsage;
  const storage = usage.STORAGE | usage.COPY_SRC;
  const allocate = (bytes, flags = storage) => device.createBuffer({ size: bytes, usage: flags | usage.COPY_DST });
  const grid = allocate(32, usage.UNIFORM | usage.COPY_SRC);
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
  if (material) buffers.push(allocate(cells * 16));
  const constants = 'const markersPerCell:f32=' + markersPerCell + '; const diffusion:f32=' + diffusion + '; const capillarity:f32=' + capillarity + ';';
  const boundary = triangles ? allocate(triangles.records.byteLength) : null;
  const contacts = triangles ? allocate(4) : null;
  if (triangles) {
    device.queue.writeBuffer(boundary, 0, triangles.records);
    buffers[13] = boundary;
    buffers[14] = contacts;
    // Isolate pressure across a thin wall without moving its contact plane.
    if (weights) {
      buffers[16] = allocate(weights.byteLength);
      device.queue.writeBuffer(buffers[16], 0, weights);
    } else {
      const pressureWalls = Uint32Array.from(walls, (value, i) => value || triangles.mask[i]);
      buffers[15] = allocate(cells * 4);
      device.queue.writeBuffer(buffers[15], 0, pressureWalls);
    }
  }
  const collision = triangles ? triangleSweep + '@group(0) @binding(14) var<storage,read_write> contacts:array<atomic<u32>>;' : '';
  if (refine) {
    buffers[17] = allocate(patches.lookup.byteLength);
    device.queue.writeBuffer(buffers[17], 0, patches.lookup);
    for (const bytes of [16, 8, 4, 4, moving ? 64 : 16]) buffers.push(allocate(patches.count * bytes));
  }
  if (flow) buffers[23] = allocate(4);
  const code = kernel(triangles, refine, moving) + collision + (refine ? refinedPressure(moving, flow) : '') + (moving ? movingPressure(flow) : '') + (flow ? flowPressure : '') + (material ? constants + liquidMaterial : '');
  const module = device.createShaderModule({ code });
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
  const projection = buffers[15] ? [grid, buffers[15], ...buffers.slice(2)] : buffers;
  const normalize = stage('normalizeFaces', [0, 1, 2, 4, 5], projection);
  const forces = material ? [
    stage('smoothLiquid', [0, 1, 4, 8], projection),
    stage('liquidNormal', [0, 1, 8, 12], projection),
    stage('curvature', [0, 1, 7, 8, 12], projection),
    stage('liquidForces', [0, 1, 2, 4, 5, 7, 12], projection),
  ] : [];
  const gather = stage('gather', [0, 1, 3, 4, 9, 11, ...(triangles ? [13, 14] : []), ...(refine ? [17, 22] : [])], buffers, dispatch);
  const weighted = weights ? [16] : [];
  const divergence = stage('divergence', [0, 3, 5, 6, 7, ...weighted]);
  const even = stage('jacobi', [0, 6, 7, 8, ...weighted]);
  const swapped = buffers.slice();
  swapped[7] = result;
  swapped[8] = pressure;
  const odd = stage('jacobi', [0, 6, 7, 8, ...weighted], swapped);
  const project = stage('project', [0, 3, 5, 7, ...weighted]);
  function setupRefinement() {
    const work = [Math.ceil(patches.count / 64)];
    const prepare = stage('prepareLinks', [0, 13, 16, 17, 18], buffers, work);
    const map = flow && stage('mapWater', [0, 5, 17, 23]);
    if (!flow) {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      prepare(pass);
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    const divergence = stage('fineDivergence', [0, 3, 5, 16, 17, 18, 19, 20], buffers, work);
    const swap = buffers.slice();
    swap[20] = buffers[21];
    swap[21] = buffers[20];
    const bindings = [0, 17, 18, 19, 20, 21];
    const even = stage('fineJacobi', bindings, buffers, work);
    const odd = stage('fineJacobi', bindings, swap, work);
    const adapt = moving && stage('movingPressure', [0, 3, 16, 17, 18, 19, 20, 22], buffers, work);
    const correct = stage('fineProject', [0, 3, 17, 18, 19, 20, 22], buffers, work);
    return pass => {
      if (map) {
        map(pass);
        prepare(pass);
      }
      divergence(pass);
      for (let i = 0; i < 8; i++) {
        even(pass);
        odd(pass);
      }
      correct(pass);
      if (adapt) adapt(pass);
    };
  }
  const refineStep = refine && setupRefinement();
  const refinement = refine ? { cellSize: cellSize / 2, count: patches.count, wetCount: buffers[23], lookup: buffers[17], minimumSpacing: moving ? cellSize / 4 : cellSize / 2, openings: buffers[18], residual: buffers[19], field: buffers[22] } : null;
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
      if (flow) {
        encoder.clearBuffer(buffers[17]);
        encoder.clearBuffer(buffers[23]);
      }
      encoder.clearBuffer(sums);
      const pass = encoder.beginComputePass();
      scatter(pass);
      normalize(pass);
      for (const apply of forces) apply(pass);
      divergence(pass);
      for (let i = 0; i < iterations; i += 2) {
        even(pass);
        odd(pass);
      }
      project(pass);
      if (refineStep) refineStep(pass);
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
    if (contacts) device.queue.writeBuffer(contacts, 0, new Uint32Array(1));
    device.queue.writeBuffer(markers, 0, seed);
    const encoder = device.createCommandEncoder();
    if (flow) {
      encoder.clearBuffer(buffers[17]);
      encoder.clearBuffer(buffers[23]);
    }
    if (refine) {
      encoder.clearBuffer(buffers[19]);
      encoder.clearBuffer(buffers[22]);
    }
    for (const buffer of [field, initial, faces]) encoder.clearBuffer(buffer);
    device.queue.submit([encoder.finish()]);
  }
  function dispose() {
    for (const buffer of buffers) buffer?.destroy();
  }
  reset();
  return { field, grid, bed, weights, refinement, contacts, boundary, initial, faces, frequency, particles: markers, count, get step() { return step; }, reset, advance, dispose };
}

const liquidMaterial = `
// Reuse the Jacobi scratch buffers before projection. Normals point into liquid.
@group(0) @binding(12) var<storage,read_write> interfaceData:array<vec4f>;
fn fractionAt(i:u32)->f32{return min(1.,initial[i].w/markersPerCell);}
@compute @workgroup_size(8,4,4)
fn smoothLiquid(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 if(solid[i]!=0u){result[i]=0.;return;}
 let stride=strides();
 let sum=fractionAt(i-1u)+fractionAt(i+1u)+fractionAt(i-stride.y)+fractionAt(i+stride.y)+fractionAt(i-stride.z)+fractionAt(i+stride.z);
 result[i]=.4*fractionAt(i)+.1*sum;
}
@compute @workgroup_size(8,4,4)
fn liquidNormal(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 if(solid[i]!=0u){interfaceData[i]=vec4f(0.);return;}
 let stride=strides();
 let grad=vec3f(result[i+1u]-result[i-1u],result[i+stride.y]-result[i-stride.y],result[i+stride.z]-result[i-stride.z]);
 interfaceData[i]=vec4f(grad/max(.05,length(grad)),result[i]);
}
@compute @workgroup_size(8,4,4)
fn curvature(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 pressure[i]=0.;
 if(solid[i]!=0u||result[i]==0.){return;}
 let stride=strides();
 let divergenceN=interfaceData[i+1u].x-interfaceData[i-1u].x+interfaceData[i+stride.y].y-interfaceData[i-stride.y].y+interfaceData[i+stride.z].z-interfaceData[i-stride.z].z;
 pressure[i]=clamp(-.5*divergenceN,-2.,2.);
}
@compute @workgroup_size(8,4,4)
fn liquidForces(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 if(solid[i]!=0u){return;}
 let stride=strides();
 var speed=faces[i].xyz;
 for(var axis=0u;axis<3u;axis++){
  let j=i+stride[axis];
  if(solid[j]!=0u||atomicLoad(&sums[i].mass[axis])==0){continue;}
  var lap=0.;
  for(var k=0u;k<3u;k++){
   for(var signIndex=0u;signIndex<2u;signIndex++){
    let n=select(i-stride[k],i+stride[k],signIndex==1u);
    if(solid[n]!=0u){lap-=initial[i][axis];}
    else if(atomicLoad(&sums[n].mass[axis])>0){lap+=initial[n][axis]-initial[i][axis];}
   }
  }
  let tension=.5*(pressure[i]+pressure[j])*(interfaceData[j].w-interfaceData[i].w);
  speed[axis]+=diffusion*lap+capillarity*tension;
 }
 faces[i]=vec4f(speed,faces[i].w);
}
`;
