import { triangleSweep } from './glaze-webgpu-triangle-sweep.js';
import { contactShader, createContactReader } from './glaze-webgpu-splash-contact.js';
import { boundedInteger, boundedNumber, rejectUnknownKeys } from './physics-values.js';

const kernel = collisions => `
struct Settings { origin:vec2f, width:f32, level:f32, dt:f32, size:u32, fraction:f32, threshold:f32 }
struct Marker { position:vec4f, velocity:vec4f }
struct Draw { vertices:u32, count:atomic<u32>, start:u32, first:u32, impacts:atomic<u32>, returns:atomic<u32>, secondary:atomic<u32> }
@group(0) @binding(0) var<uniform> pool:Settings;
@group(0) @binding(1) var<storage,read> markers:array<Marker>;
@group(0) @binding(2) var<storage,read_write> history:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> drops:array<Marker>;
@group(0) @binding(4) var<storage,read_write> impulses:array<atomic<u32>>;
@group(0) @binding(5) var<storage,read_write> visible:array<Marker>;
@group(0) @binding(6) var<storage,read_write> draw:Draw;
@group(0) @binding(7) var<storage,read> previous:array<vec4f>;
@group(0) @binding(8) var<storage,read_write> waves:array<vec4f>;

${contactShader(collisions)}
fn random(seed:u32)->f32{
 var bits=(seed^(seed>>16u))*2246822519u;
 bits=(bits^(bits>>13u))*3266489917u;
 return f32(bits^(bits>>16u))*2.3283064e-10;
}
fn impact(point:vec2f,energy:f32)->bool{
 let coord=(point-pool.origin)/pool.width*f32(pool.size-1u);
 if(any(coord<vec2f(1.))||any(coord>=vec2f(f32(pool.size)-2.))){return false;}
 let at=vec2u(round(coord));
 atomicAdd(&impulses[at.x+at.y*pool.size],u32(128.*min(8.,energy)));
 return true;
}
@compute @workgroup_size(64)
fn spray(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;
 if(i>=arrayLength(&markers)){return;}
 let marker=markers[i];
 let point=marker.position.xyz;
 let last=history[i];
 history[i]=vec4f(point,1.);
 var drop=drops[i];
 if(drop.position.w>0.){
  let velocity=drop.velocity.xyz;
  let gravity=vec3f(0.,-9.81,0.);
  let next=drop.position.xyz+pool.dt*(velocity+.5*pool.dt*gravity);
  if(collectContact(drop.position.xyz,next,drop.position.w,i)){
   drop.position.w=0.;
  }else if(next.y<=pool.level){
   if(impact(next.xz,.32*abs(velocity.y))){atomicAdd(&draw.returns,1u);}
   drop.position.w=0.;
  }else{
   drop.position=vec4f(next,drop.position.w);
   drop.velocity=vec4f(velocity+gravity*pool.dt,drop.velocity.w);
  }
 }
 if(last.w>0.&&last.y>pool.level&&point.y<=pool.level&&marker.position.w>pool.dt){
  let speed=(last.y-point.y)/pool.dt;
  let contact=mix(last.xyz,point,(last.y-pool.level)/(last.y-point.y));
  if(speed>pool.threshold&&impact(contact.xz,speed)){
   atomicAdd(&draw.impacts,1u);
   let seed=i*1597334677u+bitcast<u32>(last.y);
   if(random(seed)<pool.fraction&&drop.position.w==0.){
    let angle=random(seed+1u)*6.283185;
    let upward=min(1.38,speed*(.19+.42*random(seed+2u)));
    let lateral=vec2f(cos(angle),sin(angle))*min(.89,speed*(.08+.32*random(seed+3u)))+.13*marker.velocity.xz;
    let radius=.00042+.00112*random(seed+4u);
    drop.position=vec4f(contact+vec3f(0.,radius,0.),radius);
    drop.velocity=vec4f(lateral.x,upward,lateral.y,random(seed+5u));
   }
  }
 }
 drops[i]=drop;
 // Retain fast detached markers that are too small to form a surface.
 if(drop.position.w==0.&&point.y>pool.level&&marker.velocity.y<-.8&&random(i+51u)<.12*pool.fraction){
  let radius=.00065+.00085*random(i+53u);
  drop=Marker(vec4f(point,radius),vec4f(marker.velocity.xyz,random(i+55u)));
 }
 if(drop.position.w>0.){
  let slot=atomicAdd(&draw.count,1u);
  if(drops[i].position.w>0.){atomicAdd(&draw.secondary,1u);}
  visible[slot]=drop;
 }
}
fn runoff(i:u32)->f32{return f32(atomicLoad(&impulses[pool.size*pool.size+i]))/1024.;}
fn energy(i:u32)->f32{return min(3.,f32(atomicLoad(&impulses[i]))/192.);}
@compute @workgroup_size(8,8)
fn propagate(@builtin(global_invocation_id) id:vec3u){
 let size=pool.size;
 if(id.x==0u||id.y==0u||id.x+1u>=size||id.y+1u>=size){return;}
 let i=id.x+id.y*size;
 let old=previous[i];
 let left=previous[i-1u];
 let right=previous[i+1u];
 let up=previous[i-size];
 let down=previous[i+size];
 let lap=left.x+right.x+up.x+down.x-4.*old.x;
 let impulse=energy(i);
 let adjacent=.25*(energy(i-1u)+energy(i+1u)+energy(i-size)+energy(i+size));
 let ring=.25*(runoff(i-1u)+runoff(i+1u)+runoff(i-size)+runoff(i+size))-runoff(i);
 let speed=.973*(old.y+.28*lap-.001*old.x+.00078*(adjacent-impulse)+.0036*ring);
 let foam=mix(old.z,(left.z+right.z+up.z+down.z)*.25,.51);
 let air=.49*impulse+.51*adjacent;
 waves[i]=vec4f(clamp(old.x+speed,-.006,.006),speed,min(1.,.966*foam+.72*air),min(1.,air));
}
`;

export function createWebGpuFlipSplash(device, options) {
  rejectUnknownKeys(options, ['volume', 'origin', 'width', 'level', 'size', 'fraction', 'threshold', 'obstacles'], 'flip splash');
  const { volume, origin, width, level, size = 256, fraction = .08, threshold = .45 } = options;
  if (!Array.isArray(origin) || origin.length !== 2) throw new RangeError('Supply x and z coordinates.');
  for (const value of origin) boundedNumber(value, 'origin', -1000, 1000, 0);
  boundedNumber(width, 'width', .001, 1000, 1);
  boundedNumber(level, 'level', -1000, 1000, 0);
  boundedNumber(fraction, 'fraction', 0, 1, .08);
  boundedNumber(threshold, 'threshold', 0, 100, .45);
  boundedInteger(size, 'size', 8, 1024, 256);
  boundedInteger(volume?.frequency, 'frequency', 1, 1000, 96);
  const { obstacles } = options;
  if (obstacles !== undefined && (!Number.isInteger(obstacles?.size) || obstacles.size < 32 || obstacles.size % 16)) {
    throw new RangeError('Supply a packed triangle hierarchy as a storage buffer.');
  }
  const bytes = boundedInteger(volume.particles?.size, 'marker bytes', 32, 67108864, 32);
  if (bytes % 32) throw new RangeError('Use eight floats per marker.');
  const usage = GPUBufferUsage;
  const allocate = (length, flags = 0) => device.createBuffer({ size: length, usage: usage.STORAGE | usage.COPY_DST | usage.COPY_SRC | flags });
  const settings = device.createBuffer({ size: 32, usage: usage.UNIFORM | usage.COPY_DST });
  const parameters = new Float32Array([...origin, width, level, 1 / volume.frequency, 0, fraction, threshold]);
  new Uint32Array(parameters.buffer)[5] = size;
  device.queue.writeBuffer(settings, 0, parameters);
  const history = allocate(bytes / 2);
  const drops = allocate(bytes);
  const impulses = allocate(size * size * 8);
  const visible = allocate(bytes, usage.VERTEX);
  const indirect = allocate(28, usage.INDIRECT);
  const previous = allocate(size * size * 16);
  const waves = allocate(previous.size);
  const buffers = [settings, volume.particles, history, drops, impulses, visible, indirect, previous, waves];
  const contacts = obstacles ? allocate(16 + 512 * 48) : null;
  const reader = contacts && createContactReader(device, contacts);
  if (contacts) buffers.push(obstacles, contacts);
  const boundary = volume.boundary;
  if (boundary) {
    buffers[12] = volume.grid;
    buffers[13] = boundary;
  }
  const module = device.createShaderModule({ code: kernel(Boolean(obstacles)) + (boundary ? triangleSweep + interceptKernel : '') });
  function stage(entryPoint, bindings, groups) {
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: bindings.map(binding => ({ binding, resource: { buffer: buffers[binding] } })),
    });
    return pass => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(...groups);
    };
  }
  const intercept = boundary && stage('interceptSpray', [0, 3, 12, 13], [Math.ceil(bytes / 2048)]);
  const spray = stage('spray', [0, 1, 2, 3, 4, 5, 6, ...(contacts ? [9, 10] : [])], [Math.ceil(bytes / 2048)]);
  const propagate = stage('propagate', [0, 4, 7, 8], [Math.ceil(size / 8), Math.ceil(size / 8)]);
  device.queue.writeBuffer(indirect, 0, new Uint32Array([6]));
  const pending = new Map();
  function ripple(x, z, strength) {
    boundedNumber(strength, 'strength', 0, 4, 1);
    const column = Math.round((x - origin[0]) / width * (size - 1));
    const row = Math.round((z - origin[1]) / width * (size - 1));
    if (!(column > 0 && column < size - 1 && row > 0 && row < size - 1)) return false;
    const index = size * size + column + row * size;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const cell = index + i + j * size;
        const weight = .64 ** (Math.abs(i) + Math.abs(j));
        pending.set(cell, Math.min(4, (pending.get(cell) ?? 0) + weight * strength));
      }
    }
    return true;
  }
  function update(encoder) {
    encoder.clearBuffer(indirect, 4);
    for (const [index, strength] of pending) {
      device.queue.writeBuffer(impulses, index * 4, new Uint32Array([Math.round(strength * 1024)]));
    }
    pending.clear();
    const pass = encoder.beginComputePass();
    if (intercept) intercept(pass);
    spray(pass);
    propagate(pass);
    pass.end();
    encoder.clearBuffer(impulses);
    encoder.copyBufferToBuffer(waves, 0, previous, 0, waves.size);
  }
  function reset(encoder) {
    pending.clear();
    if (contacts) encoder.clearBuffer(contacts);
    for (const buffer of [history, drops, previous, waves]) encoder.clearBuffer(buffer);
    encoder.clearBuffer(indirect, 4);
  }
  function draw(pass) {
    pass.setVertexBuffer(0, visible);
    pass.drawIndirect(indirect, 0);
  }
  function dispose() {
    reader?.dispose();
    for (const buffer of buffers) if (buffer && buffer !== boundary && buffer !== volume.grid && buffer !== volume.particles && buffer !== obstacles) buffer.destroy();
  }
  return { update, reset, ripple, draw, dispose, visible, indirect, waves, readContacts: reader?.read };
}

const interceptKernel = `
struct Domain { dims:vec3u, dt:f32, origin:vec3f, cell:f32 }
@group(0) @binding(12) var<uniform> grid:Domain;
@compute @workgroup_size(64)
fn interceptSpray(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;
 if(i>=arrayLength(&drops)){return;}
 let drop=drops[i];
 if(drop.position.w<=0.){return;}
 let gravity=vec3f(0.,-9.81,0.);
 let travel=pool.dt*(drop.velocity.xyz+.5*pool.dt*gravity);
 let hit=firstFace(drop.position.xyz,travel);
 if(hit.w>1.){return;}
 // Absorb secondary spray at the wall rather than accumulating stationary sprites.
 drops[i].position.w=0.;
}
`;
