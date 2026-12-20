import { boundedInteger, boundedNumber, rejectUnknownKeys } from './physics-values.js';

const kernel = `
// MAC velocities live on positive cell faces. Air fixes gauge pressure at
// zero. Rock blocks the normal component, with free slip along the wall.
struct Volume { dims:vec3u, timestep:f32, origin:vec3f, cell:f32 }
struct Deposit { x:atomic<i32>, y:atomic<i32>, z:atomic<i32>, count:atomic<i32> }
struct Point { position:vec4f, state:vec4f }
@group(0) @binding(0) var<uniform> grid:Volume;
@group(0) @binding(1) var<storage,read> bed:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> impulses:array<Deposit>;
@group(0) @binding(3) var<storage,read_write> field:array<vec4f>;
@group(0) @binding(4) var<storage,read_write> centers:array<vec4f>;
@group(0) @binding(5) var<storage,read_write> faces:array<vec4f>;
@group(0) @binding(6) var<storage,read_write> rhs:array<vec2f>;
@group(0) @binding(7) var<storage,read_write> pressure:array<f32>;
@group(0) @binding(8) var<storage,read_write> result:array<f32>;
@group(0) @binding(9) var<storage,read_write> points:array<Point>;
@group(0) @binding(10) var<storage,read> jets:array<vec4f>;
fn indexOf(coord:vec3u)->u32{
 return coord.x+grid.dims.x*(coord.y+grid.dims.y*coord.z);
}
fn outside(coord:vec3u)->bool{
 return any(coord==vec3u(0)) || any(coord>=grid.dims-1u);
}
fn strides()->vec3u{return vec3u(1,grid.dims.x,grid.dims.x*grid.dims.y);}
fn worldCell(p:vec3f)->vec3u{
 return vec3u(max(vec3f(0.),floor((p-grid.origin)/grid.cell)));
}
@compute @workgroup_size(64)
fn deposit(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;
 if(i>=arrayLength(&points)){return;}
 let point=points[i];
 let coord=worldCell(point.position.xyz);
 if(outside(coord)){return;}
 let at=indexOf(coord);
 if(bed[at].w<0.){return;}
 let velocity=jets[16u*(i/3425u)+1u].xyz-vec3f(0.,9.81*point.state.x,0.);
 let fixed=vec3i(round(velocity*2048.));
 atomicAdd(&impulses[at].x,fixed.x);
 atomicAdd(&impulses[at].y,fixed.y);
 atomicAdd(&impulses[at].z,fixed.z);
 atomicAdd(&impulses[at].count,1);
}
fn sampleVelocity(coord:vec3f)->vec3f{
 let location3d=clamp(coord,vec3f(0.),vec3f(grid.dims)-1.001);
 let base=indexOf(vec3u(location3d));
 let weight=fract(location3d);
 let stride=strides();
 let bottom=mix(mix(field[base],field[base+1u],weight.x),mix(field[base+stride.y],field[base+stride.y+1u],weight.x),weight.y);
 let upper=base+stride.z;
 let top=mix(mix(field[upper],field[upper+1u],weight.x),mix(field[upper+stride.y],field[upper+stride.y+1u],weight.x),weight.y);
 return mix(bottom,top,weight.z).xyz;
}
@compute @workgroup_size(8,4,4)
fn advect(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 let wall=bed[i];
 let count=atomicLoad(&impulses[i].count);
 if(outside(coord)||wall.w<0.){centers[i]=vec4f(0.,0.,0.,-1.);return;}
 if(count==0 && wall.w==0.){centers[i]=vec4f(0.);return;}
 let stride=strides();
 let previous=.5*(field[i].xyz+vec3f(field[i-1u].x,field[i-stride.y].y,field[i-stride.z].z));
 let origin=vec3f(coord)-previous*(grid.timestep/grid.cell);
 // Interpolate each staggered component at its own face offset.
 var velocity=vec3f(sampleVelocity(origin-vec3f(.5,0.,0.)).x,
                    sampleVelocity(origin-vec3f(0.,.5,0.)).y,
                    sampleVelocity(origin-vec3f(0.,0.,.5)).z);
 velocity.y-=9.81*grid.timestep;
 if(wall.w>1.){velocity=wall.xyz;}
 if(count>0){
  let falling=vec3f(f32(atomicLoad(&impulses[i].x)),f32(atomicLoad(&impulses[i].y)),f32(atomicLoad(&impulses[i].z)))/(2048.*f32(count));
  let inflow=select(.74,1.,dot(velocity,velocity)<.05);
  velocity=mix(velocity,falling,select(inflow,.65,wall.w>0.));
 }
 centers[i]=vec4f(velocity,1.);
}
fn face(a:vec4f,b:vec4f,axis:u32)->f32{
 if(min(a.w,b.w)<0.){return 0.;}
 return (a[axis]+b[axis])/max(1.,a.w+b.w);
}
@compute @workgroup_size(8,4,4)
fn predict(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 let a=centers[i];
 if(a.w<0.){faces[i]=a;return;}
 let stride=strides();
 faces[i]=vec4f(face(a,centers[i+1u],0u),face(a,centers[i+stride.y],1u),face(a,centers[i+stride.z],2u),a.w);
}
fn open(i:u32)->f32{return select(0.,1.,faces[i].w>=0.);}
@compute @workgroup_size(8,4,4)
fn divergence(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 if(faces[i].w<=0.){pressure[i]=0.;rhs[i]=vec2f(0.);return;}
 let stride=strides();
 let sum=dot(faces[i].xyz-vec3f(faces[i-1u].x,faces[i-stride.y].y,faces[i-stride.z].z),vec3f(1.));
 let diagonal=open(i+1u)+open(i-1u)+open(i+stride.y)+open(i-stride.y)+open(i+stride.z)+open(i-stride.z);
 rhs[i]=vec2f(sum,1./max(1.,diagonal));
 pressure[i]=field[i].w*grid.timestep/(1000.*grid.cell);
}
@compute @workgroup_size(8,4,4)
fn jacobi(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 let row=rhs[i];
 if(row.y==0.){result[i]=0.;return;}
 let stride=strides();
 let adjacent=pressure[i-1u]+pressure[i+1u]+pressure[i-stride.y]+pressure[i+stride.y]+pressure[i-stride.z]+pressure[i+stride.z];
 result[i]=mix(pressure[i],(adjacent-row.x)*row.y,.82);
}
@compute @workgroup_size(8,4,4)
fn project(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 if(faces[i].w<0.){field[i]=vec4f(0.);return;}
 let stride=strides();
 let gradient=vec3f(pressure[i+1u],pressure[i+stride.y],pressure[i+stride.z])-pressure[i];
 let corrected=faces[i].xyz-gradient*vec3f(open(i+1u),open(i+stride.y),open(i+stride.z));
 field[i]=vec4f(corrected,pressure[i]*(1000.*grid.cell/grid.timestep));
}
@compute @workgroup_size(64)
fn transfer(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;
 if(i>=arrayLength(&points)){return;}
 let point=points[i];
 let coord=worldCell(point.position.xyz);
 if(outside(coord)){return;}
 let at=indexOf(coord);
 if(faces[at].w<=0.){return;}
 let stride=strides();
 let before=vec3f(faces[at-1u].x,faces[at-stride.y].y,faces[at-stride.z].z);
 let after=vec3f(field[at-1u].x,field[at-stride.y].y,field[at-stride.z].z);
 let impulse=.5*(field[at].xyz-faces[at].xyz+after-before);
 let dt=min(point.state.x,grid.timestep);
 let shift=impulse*dt;
 let limit=grid.cell*.42;
 points[i].position=vec4f(point.position.xyz+shift*(limit/max(limit,length(shift))),point.position.w);
}
`;

/** Project the three components of liquid velocity on a staggered grid. */
export function createWebGpuLiquidVolume(device, options) {
  rejectUnknownKeys(options, ['size', 'origin', 'cellSize', 'domain', 'iterations', 'frequency'], 'liquid volume');
  const { size, origin, cellSize, domain, iterations = 32, frequency = 96 } = options;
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
  if (cells > 2097152 || !(domain instanceof Float32Array) || domain.length !== cells * 4) {
    throw new RangeError('Supply one float32 vector per voxel, up to 2097152 voxels.');
  }
  for (let i = 0; i < domain.length; i += 4) {
    const kind = domain[i + 3];
    if (!Number.isInteger(kind) || kind < -1 || kind > 2) throw new RangeError('Use voxel codes -1 to 2.');
    if (kind === 2) {
      for (let axis = 0; axis < 3; axis++) boundedNumber(domain[i + axis], 'inlet velocity', -100, 100, 1);
    }
  }
  const usage = GPUBufferUsage;
  const storage = usage.STORAGE | usage.COPY_SRC;
  const allocate = (bytes, flags = storage) => device.createBuffer({ size: bytes, usage: flags | usage.COPY_DST });
  const grid = allocate(32, usage.UNIFORM);
  const parameters = new Float32Array(8);
  new Uint32Array(parameters.buffer).set(size);
  parameters.set([1 / frequency, ...origin, cellSize], 3);
  const bed = allocate(domain.byteLength);
  const impulses = allocate(domain.byteLength);
  const field = allocate(domain.byteLength);
  const centers = allocate(domain.byteLength);
  const faces = allocate(domain.byteLength);
  const rhs = allocate(cells * 8);
  const pressure = allocate(cells * 4);
  const result = allocate(cells * 4);
  const buffers = [grid, bed, impulses, field, centers, faces, rhs, pressure, result];
  device.queue.writeBuffer(grid, 0, parameters);
  device.queue.writeBuffer(bed, 0, domain);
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
  const advect = stage('advect', [0, 1, 2, 3, 4]);
  const predict = stage('predict', [0, 4, 5]);
  const divergence = stage('divergence', [0, 3, 5, 6, 7]);
  const even = stage('jacobi', [0, 6, 7, 8]);
  const odd = stage('jacobi', [0, 6, 7, 8], [...buffers.slice(0, 7), result, pressure]);
  const project = stage('project', [0, 3, 5, 7]);
  function couple(particles, outlets, count) {
    const resources = [...buffers, particles, outlets];
    const dispatch = [Math.ceil(count / 64)];
    const deposit = stage('deposit', [0, 1, 2, 9, 10], resources, dispatch);
    const transfer = stage('transfer', [0, 3, 5, 9], resources, dispatch);
    return pass => {
      deposit(pass);
      solve(pass);
      transfer(pass);
    };
  }
  function solve(pass) {
    advect(pass);
    predict(pass);
    divergence(pass);
    for (let i = 0; i < iterations; i += 2) {
      even(pass);
      odd(pass);
    }
    project(pass);
  }
  function reset() {
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(field);
    device.queue.submit([encoder.finish()]);
  }
  function dispose() {
    for (const buffer of buffers) buffer.destroy();
  }
  return { field, grid, faces, frequency, reset, dispose, couple, clear: encoder => encoder.clearBuffer(impulses) };
}
