import { jetPath } from './waterfall.js';
import { routeWaterfallFlow } from './waterfall-flow.js';
import { boundedNumber, rejectUnknownKeys } from './physics-values.js';

// Equal discharge parcels emitted along a line. The exact gravity solution
// permits random access without simulating the entire history before a seek.
const shader = `
struct Jet { lip:vec4f, velocity:vec4f, side:vec4f, offsets:array<vec2f,26> }
struct Parcel { position:vec4f, state:vec4f }
struct Vertex { position:vec4f, normal:vec4f, material:vec4f, uv:vec4f }
@group(0) @binding(0) var<uniform> seconds:f32;
@group(0) @binding(1) var<storage,read> jets:array<Jet>;
@group(0) @binding(2) var<storage,read_write> points:array<Parcel>;
@group(0) @binding(3) var<storage,read_write> surface:array<Vertex>;
@group(0) @binding(4) var<storage,read_write> indices:array<u32>;

@compute @workgroup_size(8,8)
fn emit(@builtin(global_invocation_id) cell:vec3u){
 if(cell.x>24u || cell.y>136u){return;}
 let jet=jets[cell.z];
 let flight=jet.velocity.w;
 let stepTime=flight/135.;
 let age=clamp((f32(cell.y)-1.+fract(seconds/stepTime))*stepTime,0.,flight);
 let fraction=age/flight;
 let u=f32(cell.x)/24.;
 let birth=seconds-age;
 let seed=f32(cell.z)*7.87;
 let phase=seed+birth*42.+.58*sin(seed+birth*73.);
 let width=jet.lip.w;
 let side=jet.side.xyz;
 let forward=vec3f(-side.z,0.,side.x);
 let lane=(u-.5)*width;
 let wave=sin(phase+lane*152.)+.46*sin(phase*2.37-lane*291.+1.7);
 let eddy=sin(phase*.69+lane*354.+sin(phase*1.72))+.47*cos(phase*2.46-lane*663.);
 let speed=length(jet.velocity.xyz);
 let scale=pow(speed/length(jet.velocity.xyz-vec3f(0.,9.81*age,0.)),.25);
 let drift=.006*sin(seed+birth*16.)+.0025*wave+min(.0028,width*.15)*eddy;
 let spread=lane*(1.+.16*sin(phase+1.)+.09*wave);
 let flutter=sin(phase*2.73+lane*318.+2.*sin(seed+birth*129.+lane*151.));
 let lateral=side*(spread*scale+fraction*(drift+.0019*flutter+.00086*sin(phase*5.1+u*7.)));
 let curl=forward*fraction*(.0017*flutter+.004*wave+.003*eddy+.0011*sin(lane*787.+phase*3.1));
 let attachment=jet.offsets[cell.x];
 let matchRim=vec3f(attachment.x,0.,attachment.y)-lateral;
 let blend=select(0.,1.-smoothstep(0.,.27,fraction),jet.offsets[25].x>0.);
 let pos=jet.lip.xyz+lateral+matchRim*blend+age*jet.velocity.xyz-vec3f(0.,4.905*age*age,0.)+curl;
 let spacing=width*scale/24.;
 let depth=jet.side.w*scale*scale*scale;
 let slot=cell.x+25u*(cell.y+137u*cell.z);
 points[slot]=Parcel(vec4f(pos,spacing),vec4f(age,u,depth,speed));
}

@compute @workgroup_size(8,8)
fn reconstruct(@builtin(global_invocation_id) cell:vec3u){
 if(cell.x>24u || cell.y>136u){return;}
 let slot=cell.x+25u*(cell.y+137u*cell.z);
 let point=points[slot];
 let position=point.position.xyz;
 let radius=point.position.w;
 let first=slot-select(0u,1u,cell.x>0u);
 let last=slot+select(0u,1u,cell.x<24u);
 let above=slot-select(0u,25u,cell.y>0u);
 let below=slot+select(0u,25u,cell.y<136u);
 let along=points[below].position.xyz-points[above].position.xyz;
 let across=points[last].position.xyz-points[first].position.xyz;
 let reach=3.05*radius+.00079;
 var sum=vec3f(0.);
 var mass=0.;
 // A compact kernel avoids smoothing across gaps between separated strands.
 for(var i=first;i<=last;i++){
  let delta=points[i].position.xyz-position;
  let w=max(0.,1.-dot(delta,delta)/(reach*reach));
  sum+=delta*(w*w);
  mass+=w*w;
 }
 let normal=cross(across,along);
 let unit=normal*inverseSqrt(max(1e-20,dot(normal,normal)));
 let density=clamp(radius*f32(last-first)/max(.00001,length(across)),.12,2.5);
 let jet=jets[cell.z];
 let uv=vec4f(point.state.xy,jet.velocity.w,point.state.w);
 surface[slot]=Vertex(vec4f(position+sum/mass,14.),vec4f(unit,density),
                       vec4f(along*.41,jet.side.w*density),uv);
 if(cell.x==24u || cell.y==136u){return;}
 let offset=6u*(cell.x+24u*(cell.y+136u*cell.z));
 let gap=distance(position,points[last].position.xyz);
 let nextGap=distance(points[below].position.xyz,points[below+1u].position.xyz);
 let connected=(gap+nextGap)*.5<reach;
 let right=select(slot,last,connected);
 let bottom=select(slot,below,connected);
 let corner=select(slot,below+1u,connected);
 indices[offset]=slot;
 indices[offset+1u]=right;
 indices[offset+2u]=bottom;
 indices[offset+3u]=right;
 indices[offset+4u]=corner;
 indices[offset+5u]=bottom;
}`;

export function createWebGpuWaterfall(device, options) {
  rejectUnknownKeys(options, ['jets', 'flowRate', 'volume'], 'particle waterfall');
  const { jets, flowRate, volume } = options;
  if (!Array.isArray(jets) || jets.length < 1 || jets.length > 16) throw new RangeError('Pass 1 to 16 jets.');
  const paths = Array.from(jets, jetPath);
  const flow = routeWaterfallFlow(paths, flowRate);
  const parameters = new Float32Array(paths.length * 64);
  paths.forEach((path, index) => {
    const { x, y, z, width, dx, dz, distance, downwardSpeed, time } = path;
    const right = distance ? dz / distance : 1;
    const back = distance ? -dx / distance : 0;
    parameters.set([x, y, z, width, dx / time, -downwardSpeed, dz / time, time,
      right, 0, back, flow.jets[index].sample(0).depth], index * 64);
    if (path.edge) {
      const start = index * 64 + 12;
      path.edge.forEach(([across, along], lane) => {
        parameters[start + lane * 2] = across - x;
        parameters[start + lane * 2 + 1] = along - z;
      });
      parameters[start + 50] = 1;
    }
  });
  const count = paths.length * 25 * 137;
  const indexCount = paths.length * 24 * 136 * 6;
  const flags = GPUBufferUsage;
  const buffer = (size, usage) => device.createBuffer({ size, usage });
  const clock = buffer(4, flags.UNIFORM | flags.COPY_DST);
  const outlets = buffer(parameters.byteLength, flags.STORAGE | flags.COPY_DST);
  const particles = buffer(count * 32, flags.STORAGE | flags.COPY_SRC);
  const vertices = buffer(count * 64, flags.STORAGE | flags.VERTEX | flags.COPY_SRC);
  const indices = buffer(indexCount * 4, flags.STORAGE | flags.INDEX | flags.COPY_SRC);
  const resources = [clock, outlets, particles, vertices, indices];
  device.queue.writeBuffer(outlets, 0, parameters);
  const module = device.createShaderModule({ code: shader });
  function stage(entryPoint, bindings) {
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: bindings.map(binding => ({ binding, resource: { buffer: resources[binding] } })),
    });
    return pass => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(4, 18, paths.length);
    };
  }
  const emit = stage('emit', [0, 1, 2]);
  const reconstruct = stage('reconstruct', [1, 2, 3, 4]);
  const project = volume?.couple(particles, outlets, count);
  let step = -1;
  function advance(seconds, visible) {
    device.queue.writeBuffer(clock, 0, new Float32Array([seconds]));
    const encoder = device.createCommandEncoder();
    volume?.clear(encoder);
    const pass = encoder.beginComputePass();
    emit(pass);
    project?.(pass);
    if (visible) reconstruct(pass);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
  function seek(seconds) {
    boundedNumber(seconds, 'seconds', 0, 1e6, 0);
    if (!volume) return advance(seconds, true);
    const target = Math.round(seconds * volume.frequency);
    if (target < step) {
      volume.reset();
      step = -1;
    }
    if (target - step > 4096) throw new RangeError('Advance the volume by at most 4096 steps per seek.');
    // Prime the pressure field before exposing the first frame.
    if (step < 0) {
      for (let i = 0; i < 12; i++) advance(0, false);
    }
    while (step < target) {
      step++;
      advance(step / volume.frequency, step === target);
    }
  }
  function draw(pass) {
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint32');
    pass.drawIndexed(indexCount);
  }
  function dispose() {
    for (const resource of resources) resource.destroy();
  }
  return { particles, vertices, indices, count, indexCount, flow, seek, draw, dispose };
}
