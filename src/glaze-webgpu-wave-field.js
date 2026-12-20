import { boundedInteger, boundedNumber, rejectUnknownKeys } from './physics-values.js';

// One normalized square per basin. Each texel in the storage buffer is
// (vertical displacement, velocity per step, entrained air, impact mask).
const compute = `
struct Settings { size:u32, count:u32, step:u32, layers:u32, drift:vec4f }
@group(0) @binding(0) var<uniform> settings:Settings;
@group(0) @binding(1) var<storage,read> impacts:array<vec4f>;
@group(0) @binding(2) var<storage,read> previous:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> nextField:array<vec4f>;
@compute @workgroup_size(8,8)
fn advance(@builtin(global_invocation_id) id:vec3u){
 let size=settings.size;
 if(id.x>=size || id.y>=size || id.z>=settings.layers){return;}
 let at=id.x+size*(id.y+id.z*size);
 if(id.x==0u || id.y==0u || id.x+1u==size || id.y+1u==size){
  nextField[at]=vec4f(0.);return;
 }
 let old=previous[at];
 let left=previous[at-1u]; let right=previous[at+1u];
 let up=previous[at-size]; let down=previous[at+size];
 let lap=left.x+right.x+up.x+down.x-4.*old.x;
 let time=f32(settings.step)/120.;
 var force=0.; var air=0.;
 var transport=vec2f(0.,.37);
 let driftRate=settings.drift[id.z];
 if(driftRate>=0.){
  let uv=vec2f(id.xy)/f32(size);
  let twist=sin(37.*uv.y-time*3.)*.12+sin(59.*uv.x+time*5.)*.09;
  transport=vec2f(twist,clamp(driftRate+.12*sin(time*4.+uv.x*42.),0.,1.));
 }
 for(var j=0u;j<settings.count;j++){
  let hit=impacts[2u*j];
  if(u32(hit.w)!=id.z){continue;}
  let shape=impacts[2u*j+1u];
  let phase=f32(j)*3.67;

  let center=hit.xy*f32(size-1u)+vec2f(sin(14.*time+phase),cos(19.*time+phase))*.55;
  let offset=vec2f(id.xy)-center;
  let delta=vec2f(offset.x/shape.x,offset.y)/hit.z;
  let r2=dot(delta,delta);
  if(r2>14.){continue;}
  let pulse=.67+.22*sin(26.*time+phase)+.11*cos(43.*time-phase);
  let core=exp(-r2);
  force+=pulse*(r2-1.)*core/(hit.z*hit.z);
  air+=pulse*core;
 }
 let edge=f32(min(min(id.x,id.y),min(size-id.x,size-id.y)));
 let damping=mix(.73,.976,smoothstep(0.,12.,edge));
 let speed=(old.y+.19*lap+.00067*force-.0008*old.x)*damping;
 let height=clamp(old.x+speed,-.009,.009);
 let upstream=mix(old.z,up.z,transport.y);
 let diagonal=select(at-size+1u,at-size-1u,transport.x>0.);
 let neighbor=select(right.z,left.z,transport.x>0.);
 let drift=mix(upstream,mix(neighbor,previous[diagonal].z,transport.y),abs(transport.x));
 let foam=clamp(.981*drift+.026*(left.z+right.z-2.*drift)+.097*air+abs(lap)*17.,0.,1.);
 nextField[at]=vec4f(height,speed,foam,min(1.,air));
}`;

/** A fixed-step damped wave field for WebGPU. Impact centres use UV coordinates and radii use cells. */
export function createWebGpuWaveField(device, options = {}) {
  rejectUnknownKeys(options, ['size', 'layers', 'impacts', 'foamDrift'], 'wave field');
  const { size = 192, layers = 1, impacts = [] } = options;
  boundedInteger(size, 'size', 16, 512, 192);
  boundedInteger(layers, 'layers', 1, 4, 1);
  if (!Array.isArray(impacts) || impacts.length > 32) throw new RangeError('Pass up to 32 impacts.');
  const foamDrift = options.foamDrift ?? Array(layers).fill(null);
  if (!Array.isArray(foamDrift) || foamDrift.length !== layers) {
    throw new RangeError('Pass one foam drift rate per layer.');
  }
  const parameters = new Uint32Array(8);
  const rates = new Float32Array(parameters.buffer, 16);
  rates.fill(-1);
  for (const [layer, rate] of foamDrift.entries()) {
    if (rate !== null) rates[layer] = boundedNumber(rate, 'foam drift', 0, 1, .5);
  }
  const values = new Float32Array(Math.max(1, impacts.length) * 8);
  for (const [index, hit] of impacts.entries()) {
    rejectUnknownKeys(hit, ['u', 'v', 'radius', 'layer', 'aspect'], 'impact');
    values.set([
      boundedNumber(hit.u, 'u', 0, 1, .5),
      boundedNumber(hit.v, 'v', 0, 1, .5),
      boundedNumber(hit.radius, 'radius', 1, size / 2, 4),
      boundedInteger(hit.layer ?? 0, 'layer', 0, layers - 1, 0),
      boundedNumber(hit.aspect ?? 1, 'aspect', .25, 8, 1),
      0, 0, 0,
    ], index * 8);
  }
  const usage = GPUBufferUsage;
  const buffer = (bytes, flags) => device.createBuffer({ size: bytes, usage: flags | usage.COPY_DST });
  const input = buffer(values.byteLength, usage.STORAGE);
  device.queue.writeBuffer(input, 0, values);
  const states = [0, 1].map(() => buffer(size * size * layers * 16, usage.STORAGE | usage.COPY_SRC));
  const settings = buffer(parameters.byteLength, usage.UNIFORM);
  const pipeline = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: compute }), entryPoint: 'advance' },
  });
  const groups = states.map((state, index) => device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [settings, input, state, states[1 - index]].map((resource, binding) => ({ binding, resource: { buffer: resource } })),
  }));
  let step = 0;
  function reset() {
    const encoder = device.createCommandEncoder();
    for (const state of states) encoder.clearBuffer(state);
    device.queue.submit([encoder.finish()]);
    step = 0;
  }
  function advance(steps = 1) {
    boundedInteger(steps, 'steps', 0, 4096, 1);
    for (let i = 0; i < steps; i++) {
      parameters.set([size, impacts.length, step, layers]);
      device.queue.writeBuffer(settings, 0, parameters);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, groups[step % 2]);
      pass.dispatchWorkgroups(Math.ceil(size / 8), Math.ceil(size / 8), layers);
      pass.end();
      device.queue.submit([encoder.finish()]);
      step++;
    }
    return states[step % 2];
  }
  function dispose() {
    for (const resource of [...states, input, settings]) resource.destroy();
  }
  return { advance, reset, dispose, get step() { return step; }, get current() { return states[step % 2]; } };
}

// Supply opaque colour and depth from a previous pass. Reject displacement
// onto foreground objects. Depth is WebGPU perspective depth, without reverse Z.
export const webGpuWaterOptics = `
fn waterDistance(z:f32,planes:vec2f)->f32{
 return planes.x*planes.y/max(.000001,planes.y-z*(planes.y-planes.x));
}
fn waterOptics(scene:texture_2d<f32>,depth:texture_depth_2d,screen:vec4f,
               projection:mat4x4f,point:vec3f,incident:vec3f,normal:vec3f,planes:vec2f,
               absorption:vec3f,tint:vec3f,foamWidth:f32)->vec4f{
 let dims=vec2f(textureDimensions(scene));
 let pixel=vec2i(screen.xy);
 let surfaceZ=waterDistance(screen.z,planes);
 let gap=max(0.,waterDistance(textureLoad(depth,pixel,0),planes)-surfaceZ);
 let bend=refract(incident,normal,1./1.333);
 let clip=projection*vec4f(point+bend*min(gap,.13),1.);
 let coord=vec2i(clamp((clip.xy/clip.w*vec2f(.5,-.5)+.5)*dims,vec2f(0.),dims-1.));
 let behind=waterDistance(textureLoad(depth,coord,0),planes);
 let sampleAt=select(pixel,coord,behind>surfaceZ);
 let path=min(.5,select(gap,behind-surfaceZ,behind>surfaceZ));
 let transmittance=exp(-path*absorption);
 let bottom=textureLoad(scene,sampleAt,0).rgb;
 return vec4f(mix(tint,bottom,transmittance),1.-smoothstep(0.,max(.00001,foamWidth),gap));
}`;
