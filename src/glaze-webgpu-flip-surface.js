// Accumulate in a zero-cleared RGBA16Float target with additive blending.
// Channels carry density, aeration and the analytic screen gradient.
export const webGpuFlipSurface = `
struct FlipFootprint {
 @builtin(position) clip:vec4f,
 @location(0) local:vec2f,
 @location(1) air:f32,
}
fn flipFootprint(vp:mat4x4f,eye:vec3f,position:vec3f,velocity:vec3f,air:f32,
                 radius:f32,exposure:f32,vertex:u32)->FlipFootprint{
 let quad=array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1));
 let uv=quad[vertex%6u];
 let toEye=eye-position;
 let distanceToEye=max(length(toEye),.00001);
 let view=toEye/distanceToEye;
 let tangent=velocity-dot(velocity,view)*view;
 let speed=length(tangent);
 let reference=select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(view.y)>.95);
 let along=select(normalize(cross(reference,view)),tangent/max(speed,.00001),speed>.00001);
 let across=cross(view,along);
 let extent=radius+min(radius*4.,speed*exposure);
 let point=position+across*radius*uv.x+along*extent*uv.y;
 return FlipFootprint(vp*vec4f(point,1.),uv,clamp(air,0.,1.));
}
fn flipMoments(fragment:FlipFootprint)->vec4f{
 let squared=dot(fragment.local,fragment.local);
 let shell=max(0.,1.-squared);
 let core=max(0.,1.-10.*squared);
 let density=shell*shell*shell+.63*core*core*core;
 // Differentiate the kernel before summing. This avoids half-float
 // cancellation and artificial highlights at opaque depth boundaries.
 let local=fragment.local;
 let horizontal=dpdx(local);
 let vertical=dpdy(local);
 let pixelScale=max(.000001,length(vec2f(horizontal.x,vertical.x)));
 let slope=-6.*(shell*shell+6.3*core*core)*vec2f(dot(local,horizontal),dot(local,vertical))/pixelScale;
 return vec4f(density,density*fragment.air,slope);
}
struct FlipSurface {
 coverage:f32,
 aeration:f32,
 slope:vec2f,
}
fn flipSurface(moments:vec4f)->FlipSurface{
 let mass=max(.00001,moments.x);
 let coverage=.28*smoothstep(.3,1.55,mass)+.72*smoothstep(1.25,4.7,mass);
 return FlipSurface(coverage,moments.y/mass,moments.zw/(1.+mass));
}
`;
