// Same preorder layout as traceWaterScene. The first vertex's w lane
// carries a caller assigned surface identifier instead of the red channel.
const contactKernel = `
struct Contact { point:vec4f, normal:vec4f, motion:vec4f }
struct Contacts { count:atomic<u32>, records:array<Contact> }
@group(0) @binding(9) var<storage,read> obstacles:array<vec4f>;
@group(0) @binding(10) var<storage,read_write> contacts:Contacts;

fn collectContact(start:vec3f,arrival:vec3f,radius:f32,marker:u32)->bool{
 let delta=arrival-start;
 let travel=length(delta);
 if(travel<1.e-7){return false;}
 let direction=delta/travel;
 let inverse=1./select(direction,vec3f(1.e-8),abs(direction)<vec3f(1.e-8));
 var nearest=travel;
 if(direction.y<0.){nearest=min(nearest,(pool.level-start.y)/direction.y);}
 var cursor=0u;
 var surface=-1.;
 var contact=vec3f(0.);
 var normal=vec3f(0.);
 let end=min(u32(obstacles[0].w),arrayLength(&obstacles));
 while(cursor+1u<end){
  let low=obstacles[cursor];
  let high=obstacles[cursor+1u];
  let a=(low.xyz-radius-start)*inverse;
  let b=(high.xyz+radius-start)*inverse;
  let lower=min(a,b);
  let upper=max(a,b);
  if(max(max(lower.x,lower.y),max(lower.z,0.))>min(min(upper.x,upper.y),min(upper.z,nearest))){
   cursor=max(cursor+2u,u32(low.w));
   continue;
  }
  cursor+=2u;
  let count=min(u32(high.w),(end-cursor)/3u);
  for(var j=0u;j<count;j++){
   let first=obstacles[cursor];
   let edge=obstacles[cursor+1u].xyz-first.xyz;
   let side=obstacles[cursor+2u].xyz-first.xyz;
   cursor+=3u;
   let area=cross(edge,side);
   let lengthSquared=dot(area,area);
   if(lengthSquared<1.e-22){continue;}
   let face=area*inverseSqrt(lengthSquared);
   let facing=select(face,-face,dot(face,direction)>0.);
   let distanceToPlane=dot(start-first.xyz,facing);
   if(distanceToPlane<0.){continue;}
   let distanceAlong=max(0.,distanceToPlane-radius)/max(1.e-7,-dot(direction,facing));
   if(distanceAlong>nearest){continue;}
   let point=start+distanceAlong*direction-min(radius,distanceToPlane)*facing;
   let relative=point-first.xyz;
   let u=dot(cross(relative,side),area);
   let v=dot(cross(edge,relative),area);
   if(u<0.||v<0.||u+v>lengthSquared){continue;}
   surface=first.w;
   nearest=distanceAlong;
   normal=facing;
   contact=point;
  }
 }
 if(surface<0.){return false;}
 let slot=atomicAdd(&contacts.count,1u);
 if(slot<arrayLength(&contacts.records)){
  contacts.records[slot]=Contact(vec4f(contact,surface),vec4f(normal,radius),vec4f(delta/pool.dt,f32(marker)));
 }
 return true;
}
`;

export function contactShader(enabled) {
  return enabled ? contactKernel : 'fn collectContact(start:vec3f,arrival:vec3f,radius:f32,marker:u32)->bool{return false;}';
}

export function createContactReader(device, contacts) {
  const usage = GPUBufferUsage;
  const staging = device.createBuffer({ size: contacts.size, usage: usage.COPY_DST | usage.MAP_READ });
  async function read() {
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(contacts, 0, staging, 0, contacts.size);
    encoder.clearBuffer(contacts, 0, 4);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    try {
      const mapped = staging.getMappedRange();
      const count = new Uint32Array(mapped)[0];
      if (count > (contacts.size - 16) / 48) throw new RangeError('Read splash contacts more frequently.');
      const values = new Float32Array(mapped, 16);
      const hits = [];
      for (let i = 0; i < count * 12; i += 12) {
        hits.push({
          position: values.slice(i, i + 3), surface: values[i + 3],
          normal: values.slice(i + 4, i + 7), radius: values[i + 7],
          velocity: values.slice(i + 8, i + 11), marker: values[i + 11],
        });
      }
      return hits.sort((a, b) => a.marker - b.marker);
    } finally {
      staging.unmap();
    }
  }
  return { read, dispose: () => staging.destroy() };
}

// Three damped modes: vertical motion and two edge displacements.
// The point of contact supplies the lever arm for each tilt axis.
export function createSplashFloat(radius, frequency = 5, damping = .34) {
  if (![radius, frequency, damping].every(Number.isFinite) || radius <= 0 || frequency <= 0 || damping <= 0 || damping >= 1) {
    throw new RangeError('Use positive radius and frequency with damping strictly between zero and one.');
  }
  const offset = new Float64Array(3);
  const speed = new Float64Array(3);
  const omega = 2 * Math.PI * frequency;
  const decay = damping * omega;
  const rate = Math.sqrt(omega * omega - decay * decay);
  function strike(x, z, impulse) {
    if (![x, z, impulse].every(Number.isFinite)) throw new RangeError('Use finite contact offsets and velocity change.');
    speed[0] -= impulse;
    speed[1] += impulse * z / radius * 2;
    speed[2] -= impulse * x / radius * 2;
  }
  function advance(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('Use a nonnegative step in seconds.');
    const scale = Math.exp(-decay * seconds);
    const cosine = scale * Math.cos(rate * seconds);
    const sine = scale * Math.sin(rate * seconds) / rate;
    for (let i = 0; i < 3; i++) {
      const height = offset[i];
      offset[i] = height * cosine + (speed[i] + decay * height) * sine;
      speed[i] = speed[i] * cosine - (decay * speed[i] + omega * omega * height) * sine;
    }
    return { height: offset[0], pitch: offset[1] / radius, roll: offset[2] / radius };
  }
  function reset() {
    offset.fill(0);
    speed.fill(0);
  }
  return { strike, advance, reset };
}
