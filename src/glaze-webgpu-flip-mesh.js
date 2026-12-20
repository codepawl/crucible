import { triangleSweep } from './glaze-webgpu-triangle-sweep.js';
import { boundedInteger, boundedNumber, rejectUnknownKeys } from './physics-values.js';

const kernel = (boundary, triangles, tiled = false) => `
struct Settings { size:vec3u, cell:f32, origin:vec3f, radius:f32, level:f32, exposure:f32, speed:f32, rounding:f32 }
struct Marker { position:vec4f, velocity:vec4f }
struct Vertex { position:vec4f, normal:vec4f }
struct Draw { count:atomic<u32>, instances:u32, first:u32, base:u32, start:u32, vertices:atomic<u32>, overflow:atomic<u32> }
@group(0) @binding(0) var<uniform> grid:Settings;
@group(0) @binding(1) var<storage,read> markers:array<Marker>;
@group(0) @binding(2) var<storage,read_write> density:array<atomic<u32>>;
@group(0) @binding(3) var<storage,read_write> lookup:array<u32>;
@group(0) @binding(4) var<storage,read_write> vertices:array<Vertex>;
@group(0) @binding(5) var<storage,read_write> indices:array<u32>;
@group(0) @binding(7) var<storage,read_write> population:array<atomic<u32>>;
@group(0) @binding(6) var<storage,read_write> draw:Draw;
fn address(coordinate:vec3u)->u32{return coordinate.x+grid.size.x*(coordinate.y+coordinate.z*grid.size.y);}
fn value(i:u32)->f32{return f32(atomicLoad(&density[i]))/1024.;}
fn corner(i:u32)->vec3u{return vec3u(i&1u,(i>>1u)&1u,i>>2u);}
fn binIndex(point:vec3u)->u32{
 let size=(grid.size+3u)/4u;
 return (point.x+size.x*(point.y+size.y*point.z))*select(1u,7u,strands);
}
@compute @workgroup_size(64)
fn classify(@builtin(global_invocation_id) id:vec3u){
 if(id.x>=arrayLength(&markers)){return;}
 let center=(markers[id.x].position.xyz-grid.origin)/grid.cell;
 if(any(center<vec3f(0.))||any(center>=vec3f(grid.size))){return;}
 let bin=binIndex(vec3u(center)/4u);
 atomicAdd(&population[bin],1u);
 if(strands){
  let velocity=markers[id.x].velocity.xyz;
  let unit=velocity/max(.0001,length(velocity));
  for(var k=0u;k<3u;k++){
   atomicAdd(&population[bin+4u+k],u32(round(256.*(center[k]-4.*floor(center[k]/4.)))));
   atomicAdd(&population[bin+1u+k],bitcast<u32>(i32(round(512.*unit[k]))));
  }
 }
}
// Find the next occupied bin along a falling trajectory. A coherent
// downstream centroid provides a second endpoint even across an empty bin.
fn streamLink(center:vec3f,velocity:vec3f,tangent:vec3f,direction:f32)->vec4f{
 let speed=length(velocity);
 if(speed<.5||velocity.y>-.18){return vec4f(0.);}
 var best=vec4f(0.);
 var score=1e5;
 for(var j=2u;j<=select(9u,11u,direction<0.);j++){
  let distance=f32(j)*3.5;
  let seconds=distance*grid.cell/speed;
  let predicted=center+direction*distance*tangent-vec3f(0.,4.905*seconds*seconds/grid.cell,0.);
  let across=normalize(cross(tangent,select(vec3f(0.,0.,1.),vec3f(1.,0.,0.),abs(tangent.z)>.85)));
  let other=cross(across,tangent);
  for(var probe=0u;probe<select(5u,13u,direction<0.);probe++){
   var point=predicted;
   if(probe>=5u){
    let angle=.78539816*f32(probe-5u);
    point+=(cos(angle)*across+sin(angle)*other)*min(7.,distance*.23);
   }else if(probe>0u){point+=select(across,other,probe>2u)*select(-2.,2.,(probe&1u)==1u);}
   if(any(point<vec3f(0.))||any(point>=vec3f(grid.size))){continue;}
   let which=vec3u(point)/4u;
   let bin=binIndex(which);
   let count=f32(atomicLoad(&population[bin]));
   if(count==0.){continue;}
   var mean=vec3f(0.);
   var centroid=vec3f(which*4u);
   for(var k=0u;k<3u;k++){
    mean[k]=f32(bitcast<i32>(atomicLoad(&population[bin+1u+k])))/(512.*count);
    centroid[k]+=f32(atomicLoad(&population[bin+4u+k]))/(256.*count);
   }
   let path=centroid-center;
   let span=length(path);
   if(span<5.||span>select(31.5,38.5,direction<0.)){continue;}
   let alignment=dot(mean,direction*path/span);
   let drift=length(path-dot(path,tangent)*tangent);
   if(alignment<.68||drift>min(select(5.,8.5,direction<0.),2.8+.16*span)||dot(direction*path/span,tangent)<.91){continue;}
   let cost=drift-.105*span+2.*(1.-alignment);
   if(cost<score){
    score=cost;
    best=vec4f(path/span,span);
   }
  }
 }
 return best;
}
override adaptive:bool=false;
override strands:bool=false;
@compute @workgroup_size(64)
fn splat(@builtin(global_invocation_id) id:vec3u){
 if(id.x>=arrayLength(&markers)){return;}
 let marker=markers[id.x];
 let center=(marker.position.xyz-grid.origin)/grid.cell;
 let speed=length(marker.velocity.xyz);
 if(speed<grid.speed||any(center<vec3f(0.))||any(center>=vec3f(grid.size))){return;}
 var continuity=0.;
 var reach=0.;
 var trail=0.;
 var curve=vec3f(0.);
 var tangent=marker.velocity.xyz/max(.00001,speed);
 var support=1.;
 if(adaptive){
  let point=vec3u(center)/4u;
  var neighbors=0u;
  let size=(grid.size+3u)/4u;
  for(var axis=0u;axis<3u;axis++){
   var offset=vec3u(0);
   offset[axis]=1u;
   if(point[axis]>0u){neighbors+=atomicLoad(&population[binIndex(point-offset)]);}
   if(point[axis]+1u<size[axis]){neighbors+=atomicLoad(&population[binIndex(point+offset)]);}
  }
  support=smoothstep(1.,10.5,f32(neighbors)+2.*f32(atomicLoad(&population[binIndex(point)])));
  if(strands){
   var sum=vec3f(0.);
   var samples=0.;
   var ahead=0.;
   var behind=0.;
   for(var j=-2;j<=2;j++){
    let here=center+tangent*f32(j)*4.;
    if(any(here<vec3f(0.))||any(here>=vec3f(grid.size))){continue;}
    let bin=binIndex(vec3u(here)/4u);
    let count=f32(atomicLoad(&population[bin]));
    if(count==0.){continue;}
    let total=vec3f(vec3i(bitcast<i32>(atomicLoad(&population[bin+1u])),bitcast<i32>(atomicLoad(&population[bin+2u])),bitcast<i32>(atomicLoad(&population[bin+3u]))))/512.;
    let alignment=dot(total,tangent)/count;
    let agreement=smoothstep(.68,.94,alignment);
    let weight=agreement/max(1.,count*.25);
    sum+=weight*total;
    samples+=weight*count;
    if(j>0){ahead=max(ahead,agreement);}
    if(j<0){behind=max(behind,agreement);}
   }
   let sparsity=1.-smoothstep(8.,38.,f32(neighbors));
   continuity=smoothstep(1.,4.,samples)*(.53*max(ahead,behind)+.47*min(ahead,behind))*sparsity;
   tangent=normalize(tangent+sum*(.88*continuity/max(samples,1.)));
   if(neighbors<46u){
    var link=streamLink(center,marker.velocity.xyz,tangent,1.);
    // Recover a trailing tip from upstream support when the forward search misses.
    if(link.w==0.||behind==0.){
     let previous=streamLink(center,marker.velocity.xyz,tangent,-1.);
     if(previous.w>0.&&(link.w==0.||behind==0.)){link=previous;}
    }
    // A fast leading marker can leave the previous sample outside the bin cone.
    // Limit its trailing footprint to half a frame of travel at 24 Hz.
    if(behind<.6&&max(ahead,link.w)>.75&&dot(link.xyz,tangent)>=0.&&marker.velocity.y<-.18){
     trail=min(26.,speed*min(1./48.,1.3*grid.exposure)/grid.cell);
    }
    if(link.w>0.){
     let direction=sign(dot(tangent,link.xyz));
     let duration=min(.085,grid.cell*link.w/max(speed,.5));
     let gravity=vec3f(0.,-9.81,0.);
     let arch=-.125*(gravity-link.xyz*dot(gravity,link.xyz))*duration*duration/grid.cell;
     let bend=arch+.28*link.w*(direction*tangent-link.xyz);
     curve=bend*min(1.,3.1/max(length(bend),.001));
     tangent=link.xyz;
     reach=link.w+1.5;
     continuity=max(continuity,max(.72,.98*sparsity));
    }
   }
   support=max(support,continuity);
  }
 }
 let radius=grid.radius/grid.cell*mix(.68,1.,support)*(1.+.13*continuity);
 let extent=min(radius*7.,radius+speed*grid.exposure/grid.cell)*mix(.43,1.,support)*(1.+.52*continuity);
 ${triangles ? clipStretch : ''}
 ${tiled ? prepareFootprint : ''}
 let bounds=vec3f(radius+min(2.,trail*.1))+abs(curve)+abs(tangent)*max(max(extent,reach),trail);
 let low=max(vec3i(1),vec3i(floor(center-bounds)));
 let high=min(vec3i(grid.size)-2,vec3i(ceil(center+bounds)));
 // A long diagonal filament fills only a narrow band of its bounding
 // box. Intersect each slice with the axial interval before visiting voxels.
 let margin=vec3f(1.05*radius+4.905*.034*.034/grid.cell+.001)+abs(curve);
 let inverse=1./select(tangent,vec3f(.00001),abs(tangent)<vec3f(.00001));
 let padding=margin*abs(inverse);
 let ends=vec2f(-max(max(extent,radius),trail),max(max(extent,radius),reach));
 for(var z=low.z${tiled ? '+i32(thread.x&1u)' : ''};z<=high.z;z+=${tiled ? 2 : 1}){
  let alongZ=(f32(z)-center.z)*inverse.z;
  let zs=vec2f(max(ends.x,alongZ-padding.z),min(ends.y,alongZ+padding.z));
  if(zs.x>zs.y){continue;}
  let yr=center.y+zs*tangent.y;
  let y0=max(low.y,i32(floor(min(yr.x,yr.y)-margin.y)));
  let y1=min(high.y,i32(ceil(max(yr.x,yr.y)+margin.y)));
  for(var y=y0${tiled ? '+i32((thread.x>>1u)&3u)' : ''};y<=y1;y+=${tiled ? 4 : 1}){
   let alongY=(f32(y)-center.y)*inverse.y;
   let ys=vec2f(max(zs.x,alongY-padding.y),min(zs.y,alongY+padding.y));
   if(ys.x>ys.y){continue;}
   let xr=center.x+ys*tangent.x;
   let x0=max(low.x,i32(floor(min(xr.x,xr.y)-margin.x)));
   let x1=min(high.x,i32(ceil(max(xr.x,xr.y)+margin.x)));
   for(var x=x0;x<=x1;x++){
    let coordinate=vec3u(u32(x),u32(y),u32(z));
    let delta=vec3f(coordinate)-center;
    let axial=dot(delta,tangent);
    ${triangles ? "if(axial>forward||axial<backward){continue;}" : ""}
    let t=clamp(axial/max(reach,.001),0.,1.);
    let seconds=clamp(min(axial,0.)*grid.cell/max(speed,.5),-.034,0.);
    let falling=vec3f(0.,-4.905*seconds*seconds/grid.cell,0.);
    let radial=delta-axial*tangent-4.*t*(1.-t)*curve-(falling-dot(falling,tangent)*tangent);

    let ratio=axial/extent;
    let cap=max(0.,abs(axial)-.54*(extent-radius))/radius;
    let axialFalloff=mix(ratio*ratio*ratio*ratio,cap*cap,grid.rounding);
    var weight=1.-dot(radial,radial)/(radius*radius)-axialFalloff;
    if(trail>0.&&axial<0.&&axial>-trail){
     let fade=1.-smoothstep(.65,1.,-axial/trail);
     weight=max(weight,1.42*fade*(1.-dot(radial,radial)/(radius*radius)));
    }
    if(reach>0.&&axial>=0.&&axial<=reach){
     let taper=smoothstep(0.,.25,axial/reach)*(1.-smoothstep(.8,1.,axial/reach));
     let core=1.-dot(radial,radial)/(radius*radius*(1.10-.19*t));
     weight=max(weight,core*(1.26+.18*taper));
    }
    if(weight>0.${boundary ? " && !insideRock(grid.origin+vec3f(coordinate)*grid.cell)" : ""}){
     ${triangles ? 'if(firstFace(marker.position.xyz,delta*grid.cell).w<=1.){continue;}' : ''}
     atomicAdd(&density[address(coordinate)],u32(round(1024.*weight*weight*mix(weight,1.,.75*continuity)*(1.+.65*continuity))));}
   }
  }
 }
}
// Surface nets place one vertex at the mean of the crossing points in a cell.
@compute @workgroup_size(8,4,4)
fn extract(@builtin(global_invocation_id) coordinate:vec3u){
 if(any(coordinate+1u>=grid.size)){return;}
 let i=address(coordinate);
 var samples:array<f32,8>;
 var mask=0u;
 for(var j=0u;j<8u;j++){
  samples[j]=value(address(coordinate+corner(j)));
  if(samples[j]>=grid.level){mask|=1u<<j;}
 }
 if(mask==0u||mask==255u){return;}
 let slot=atomicAdd(&draw.vertices,1u);
 if(slot>=arrayLength(&vertices)){atomicStore(&draw.overflow,1u);return;}
 lookup[i]=slot;
 var sum=vec3f(0.);
 var count=0.;
 var normal=vec3f(0.);
 for(var j=0u;j<8u;j++){
  let base=vec3f(corner(j));

  for(var axis=0u;axis<3u;axis++){
   let other=j|(1u<<axis);
   let a=samples[j];
   let b=samples[other];
   if((a>=grid.level)!=(b>=grid.level)){
    sum+=mix(base,vec3f(corner(other)),(grid.level-a)/(b-a));
    count+=1.;
   }
  }
 }
 let local=sum/count;
 let position=grid.origin+(vec3f(coordinate)+local)*grid.cell;
 let stride=vec3u(1,grid.size.x,grid.size.x*grid.size.y);
 for(var j=0u;j<8u;j++){
  let delta=corner(j);
  let point=coordinate+delta;
  let at=address(point);
  let factors=select(1.-local,local,delta==vec3u(1));
  let weight=factors.x*factors.y*factors.z;
  for(var axis=0u;axis<3u;axis++){
   let low=at-select(0u,stride[axis],point[axis]>0u);
   let high=at+select(0u,stride[axis],point[axis]+1u<grid.size[axis]);
   normal[axis]+=weight*(value(low)-value(high));
  }
 }
 vertices[slot]=Vertex(vec4f(position,1.),vec4f(normal/max(.00001,length(normal)),0.));
}
// Emit each quad once, around the positive edge of its lowest grid point.
@compute @workgroup_size(8,4,4)
fn connect(@builtin(global_invocation_id) coordinate:vec3u){
 if(any(coordinate<vec3u(1))||any(coordinate+1u>=grid.size)){return;}
 let i=address(coordinate);
 let inside=value(i)>=grid.level;
 let stride=vec3u(1,grid.size.x,grid.size.x*grid.size.y);
 for(var axis=0u;axis<3u;axis++){
  if(inside==(value(i+stride[axis])>=grid.level)){continue;}
  let a=stride[(axis+1u)%3u];
  let b=stride[(axis+2u)%3u];
  let first=lookup[i];
  let second=lookup[i-select(b,a,inside)];
  let third=lookup[i-a-b];
  let fourth=lookup[i-select(a,b,inside)];
  ${triangles ? clipQuad : ''}
  let start=atomicAdd(&draw.count,6u);
  if(start+6u>arrayLength(&indices)){atomicStore(&draw.overflow,1u);return;}
  indices[start]=first;
  indices[start+1u]=second;
  indices[start+2u]=third;
  indices[start+3u]=first;
  indices[start+4u]=third;
  indices[start+5u]=fourth;
 }
}
@compute @workgroup_size(1)
fn finish(){
 draw.instances=1u;
 if(atomicLoad(&draw.overflow)!=0u){atomicStore(&draw.count,0u);}
}
`;

export function createWebGpuFlipMesh(device, options) {
  rejectUnknownKeys(options, ['particles', 'size', 'origin', 'cellSize', 'radius', 'level', 'exposure', 'minimumSpeed', 'rounding', 'adaptive', 'strands', 'capacity', 'volume'], 'flip mesh');
  const { particles, size, origin, cellSize, radius, level = .55, exposure = 0, minimumSpeed = 0, rounding = 0, adaptive = false, strands = false, capacity = 524288 } = options;
  if (!Array.isArray(size) || size.length !== 3 || !Array.isArray(origin) || origin.length !== 3) {
    throw new RangeError('Supply three dimensions and three coordinates.');
  }
  for (const dimension of size) boundedInteger(dimension, 'dimension', 4, 1024, 64);
  for (const coordinate of origin) boundedNumber(coordinate, 'origin', -1000, 1000, 0);
  boundedNumber(cellSize, 'cellSize', .0001, 10, .003);
  boundedNumber(radius, 'radius', cellSize, 5 * cellSize, 2 * cellSize);
  boundedNumber(level, 'level', .001, 1000, .55);
  boundedNumber(exposure, 'exposure', 0, 1, 0);
  boundedNumber(minimumSpeed, 'minimumSpeed', 0, 100, 0);
  if (typeof strands !== 'boolean' || (strands && !adaptive)) throw new TypeError('Use adaptive reconstruction with strands.');
  if (typeof adaptive !== 'boolean') throw new TypeError('Use a boolean adaptive flag.');
  boundedNumber(rounding, 'rounding', 0, 1, 0);
  boundedInteger(capacity, 'capacity', 4, 1048576, 524288);
  boundedInteger(particles?.size, 'particles.size', 32, 2097152 * 32, 32);
  if (particles.size % 32) throw new RangeError('Use eight floats per marker.');
  const cells = size[0] * size[1] * size[2];
  if (cells > 16777216) throw new RangeError('Use up to 16777216 density samples.');
  const volume = options.volume;
  if (volume && (!volume.bed || !volume.grid)) throw new TypeError('Pass the FLIP volume with its solid mask.');
  const usage = GPUBufferUsage;
  const allocate = (bytes, flags = 0) => device.createBuffer({ size: bytes, usage: usage.STORAGE | usage.COPY_DST | usage.COPY_SRC | flags });
  const grid = device.createBuffer({ size: 48, usage: usage.UNIFORM | usage.COPY_DST });
  const parameters = new Float32Array(12);
  new Uint32Array(parameters.buffer).set(size);
  parameters.set([cellSize, ...origin, radius, level, exposure, minimumSpeed, rounding], 3);
  device.queue.writeBuffer(grid, 0, parameters);
  const density = allocate(cells * 4);
  const lookup = allocate(cells * 4);
  const vertices = allocate(capacity * 32, usage.VERTEX);
  const indices = allocate(capacity * 18 * 4, usage.INDEX);
  const indirect = allocate(28, usage.INDIRECT);
  const population = adaptive ? allocate(size.reduce((bytes, value) => bytes * Math.ceil(value / 4), strands ? 28 : 4)) : lookup;
  const buffers = [grid, particles, density, lookup, vertices, indices, indirect, population];
  if (volume) buffers.push(volume.grid, volume.bed);
  const triangles = volume?.boundary;
  if (triangles) buffers[13] = triangles;
  const markerCount = particles.size / 32;
  // A 16-byte counter header followed by aligned Footprint records.
  const listBytes = 16 + markerCount * 64;
  const maxBinding = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  const tiled = Boolean(triangles && strands && listBytes <= maxBinding);
  if (tiled) buffers[10] = allocate(listBytes);
  const sweep = triangles ? triangleSweep.replaceAll('grid.', 'domain.') : '';
  const code = volume ? rockBoundary + sweep + kernel(true, triangles, tiled) : kernel(false);
  const module = device.createShaderModule({ code });
  const groups = size.map((dimension, axis) => Math.ceil(dimension / (axis ? 4 : 8)));
  function stage(entryPoint, bindings, dispatch = groups) {
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint, constants: entryPoint === 'splat' ? { adaptive, strands } : entryPoint === 'classify' ? { strands } : {} } });
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: bindings.map(binding => ({ binding, resource: { buffer: buffers[binding] } })),
    });
    return pass => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(...dispatch);
    };
  }
  // Eight threads per footprint. Wrap to a second dispatch dimension for
  // large volumes, keeping both dimensions under WebGPU's portable limit.
  const tiles = [Math.min(32768, Math.ceil(markerCount / 8)), Math.ceil(markerCount / 262144)];
  const markerGroups = [Math.ceil(markerCount / 64)];
  const stages = [
    ...(adaptive ? [stage('classify', [0, 1, 7], markerGroups)] : []),
    ...(tiled ? [
      stage('splat', [0, 1, 7, 8, 10, 13], markerGroups),
      stage('deposit', [0, 1, 2, 8, 9, 10, 13], tiles),
    ] : [stage('splat', volume ? [0, 1, 2, 7, 8, 9, ...(triangles ? [13] : [])] : [0, 1, 2, 7], markerGroups)]),
    stage('extract', [0, 2, 3, 4, 6]),
    stage('connect', [0, 2, 3, 5, 6, ...(triangles ? [4, 8, 13] : [])]),
    stage('finish', [6], [1]),
  ];
  function update(encoder) {
    encoder.clearBuffer(density);
    encoder.clearBuffer(indirect);
    if (tiled) encoder.clearBuffer(buffers[10], 0, 4);
    if (adaptive) encoder.clearBuffer(population);
    const pass = encoder.beginComputePass();
    for (const dispatch of stages) dispatch(pass);
    pass.end();
  }
  function draw(pass) {
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint32');
    pass.drawIndexedIndirect(indirect, 0);
  }
  function dispose() {
    for (const buffer of new Set(buffers)) if (buffer && buffer !== triangles && buffer !== particles && buffer !== volume?.bed && buffer !== volume?.grid) buffer.destroy();
  }
  return { update, draw, dispose, vertices, indices, indirect, grid, density };
}

const rockBoundary = `
struct Domain { dims:vec3u, dt:f32, origin:vec3f, cell:f32 }
@group(0) @binding(8) var<uniform> domain:Domain;
@group(0) @binding(9) var<storage,read> obstacles:array<u32>;
fn insideRock(point:vec3f)->bool{
 let local=(point-domain.origin)/domain.cell;
 if(any(local<vec3f(0.))||any(local>=vec3f(domain.dims))){return true;}
 let cell=vec3u(local);
 return obstacles[cell.x+domain.dims.x*(cell.y+domain.dims.y*cell.z)]!=0u;
}
`;

const clipStretch = `
 let sweep=tangent*max(max(extent,reach),trail)*grid.cell;
 let forward=max(max(extent,reach),trail)*firstFace(marker.position.xyz,sweep).w;
 let backward=-max(max(extent,reach),trail)*firstFace(marker.position.xyz,-sweep).w;
`;

// Surface nets can bridge a thin wall even after clipping the particle kernels.
const clipQuad = `
  let firstPoint=vertices[first].position.xyz;
  let secondPoint=vertices[second].position.xyz;
  let thirdPoint=vertices[third].position.xyz;
  let fourthPoint=vertices[fourth].position.xyz;
  if(firstFace(firstPoint,secondPoint-firstPoint).w<=1.||firstFace(secondPoint,thirdPoint-secondPoint).w<=1.||firstFace(thirdPoint,fourthPoint-thirdPoint).w<=1.||
     firstFace(fourthPoint,firstPoint-fourthPoint).w<=1.||firstFace(firstPoint,thirdPoint-firstPoint).w<=1.){continue;}
`;

// A sparse falling strand can span dozens of cells. Share its voxel work
// across a group instead of stalling adjacent markers on one long loop.
const prepareFootprint = `
 let slot=atomicAdd(&activeList.count,1u);
 activeList.items[slot]=Footprint(tangent,radius,curve,reach,extent,trail,continuity,id.x,forward,backward);
}
struct Footprint {
 tangent:vec3f, radius:f32, curve:vec3f, reach:f32,
 extent:f32, trail:f32, continuity:f32, markerIndex:u32, forward:f32, backward:f32
}
struct ActiveList { count:atomic<u32>, items:array<Footprint> }
@group(0) @binding(10) var<storage,read_write> activeList:ActiveList;
@compute @workgroup_size(64)
fn deposit(@builtin(global_invocation_id) thread:vec3u){
 let slot=thread.x/8u+262144u*thread.y;
 if(slot>=atomicLoad(&activeList.count)){return;}
 let item=activeList.items[slot];
 let marker=markers[item.markerIndex];
 let center=(marker.position.xyz-grid.origin)/grid.cell;
 let speed=length(marker.velocity.xyz);
 let tangent=item.tangent;
 let curve=item.curve;
 let reach=item.reach;
 let radius=item.radius;
 let extent=item.extent;
 let trail=item.trail;
 let continuity=item.continuity;
 let forward=item.forward;
 let backward=item.backward;
`;
