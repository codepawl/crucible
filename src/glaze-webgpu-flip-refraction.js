// Combine with the mesh settings and density buffers in the same frame.
// The scene uses preorder pairs of min/escape and max/triangle count,
// followed by world-space triangle triples with linear RGB in their w lanes.
export const webGpuFlipRefraction = `
struct FlipDomain { size:vec3u, cell:f32, origin:vec3f, radius:f32, level:f32, exposure:f32, speed:f32, rounding:f32 }
@group(0) @binding(10) var<uniform> flipDomain:FlipDomain;
@group(0) @binding(11) var<storage,read> flipDensity:array<u32>;
@group(0) @binding(5) var<storage,read> flipTree:array<vec4f>;
struct LiquidRay { origin:vec3f, direction:vec3f, path:f32, escaped:bool, reflections:u32 }
fn flipSample(point:vec3f)->f32{
 let coord=(point-flipDomain.origin)/flipDomain.cell;
 if(any(coord<vec3f(0.))||any(coord>=vec3f(flipDomain.size)-1.)){return 0.;}
 let base=vec3u(coord);
 let stride=flipDomain.size.x;
 let first=base.x+stride*(base.y+flipDomain.size.y*base.z);
 let last=first+stride*flipDomain.size.y;
 let fraction=fract(coord);
 let weights=vec4f(1.-fraction.x,fraction.x,1.-fraction.x,fraction.x)*vec4f(1.-fraction.y,1.-fraction.y,fraction.y,fraction.y);
 let low=vec4f(vec4u(flipDensity[first],flipDensity[first+1u],flipDensity[first+stride],flipDensity[first+stride+1u]));
 let high=vec4f(vec4u(flipDensity[last],flipDensity[last+1u],flipDensity[last+stride],flipDensity[last+stride+1u]));
 return dot(weights,mix(low,high,fraction.z))/1024.;
}
fn flipExitNormal(point:vec3f,fallback:vec3f)->vec3f{
 let delta=vec3f(.6*flipDomain.cell,0.,0.);
 let gradient=vec3f(flipSample(point-delta)-flipSample(point+delta),
  flipSample(point-delta.yxz)-flipSample(point+delta.yxz),
  flipSample(point-delta.zyx)-flipSample(point+delta.zyx));
 if(dot(gradient,gradient)<1.e-9){return fallback;}
 return normalize(gradient);
}
// Follow the first water segment, allowing up to six internal reflections.
fn traceFlipBounces(point:vec3f,incident:vec3f,outward:vec3f,ior:f32,limit:u32)->LiquidRay{
 let stepLength=flipDomain.cell*.5;
 var direction=refract(incident,outward,1./ior);
 var origin=point;
 var path=0.;
 var reflections=0u;
 for(var bounce=0u;bounce<=min(limit,6u);bounce++){
  var inside=bounce>0u;
  var reflected=false;
  for(var step=1;step<=48;step++){
   let next=origin+direction*stepLength;
   path+=stepLength;
   if(flipSample(next)>=flipDomain.level){
    inside=true;
    origin=next;
    continue;
   }
   if(!inside){
    if(step<3){origin=next;continue;}
    return LiquidRay(point,incident,0.,true,0u);
   }
   var lower=origin;
   var upper=next;
   for(var j=0;j<4;j++){
    let mid=(lower+upper)*.5;
    if(flipSample(mid)>=flipDomain.level){lower=mid;}else{upper=mid;}
   }
   path-=distance(next,lower);
   let normal=flipExitNormal(lower,direction);
   let opposing=select(normal,-normal,dot(normal,direction)>0.);
   let outgoing=refract(direction,opposing,ior);
   if(dot(outgoing,outgoing)>.5){return LiquidRay(upper,outgoing,path,true,reflections);}
   if(reflections>=min(limit,6u)){return LiquidRay(lower,direction,path,false,reflections);}
   reflections++;
   direction=reflect(direction,opposing);
   origin=lower;
   reflected=true;
   break;
  }
  if(!reflected){break;}
 }
 return LiquidRay(origin,direction,path,false,reflections);
}
fn traceFlipRefraction(point:vec3f,incident:vec3f,outward:vec3f,ior:f32)->LiquidRay{
 return traceFlipBounces(point,incident,outward,ior,1u);
}
fn traceWaterScene(origin:vec3f,direction:vec3f,light:vec3f,limit:f32)->vec4f{
 let inverse=1./select(direction,vec3f(1.e-8),abs(direction)<vec3f(1.e-8));
 var cursor=0u;
 let end=min(u32(flipTree[0].w),arrayLength(&flipTree));
 var hit=vec4f(0.);
 var closest=limit;
 for(var step=0;step<384;step++){
  if(cursor+1u>=end){break;}
  let low=flipTree[cursor];
  let high=flipTree[cursor+1u];
  let a=(low.xyz-origin)*inverse;
  let b=(high.xyz-origin)*inverse;
  let lower=min(a,b);
  let upper=max(a,b);
  if(max(max(lower.x,lower.y),max(lower.z,.0003))>min(min(upper.x,upper.y),min(upper.z,closest))){
   cursor=u32(low.w);
   continue;
  }
  cursor+=2u;
  let count=min(u32(high.w),(end-cursor)/3u);
  for(var j=0u;j<count;j++){
   let first=flipTree[cursor];
   let second=flipTree[cursor+1u];
   let third=flipTree[cursor+2u];
   cursor+=3u;
   let edge=second.xyz-first.xyz;
   let side=third.xyz-first.xyz;
   let perpendicular=cross(direction,side);
   let determinant=dot(edge,perpendicular);
   if(abs(determinant)<1.e-10){continue;}
   let offset=origin-first.xyz;
   let u=dot(offset,perpendicular)/determinant;
   if(u<0.||u>1.){continue;}
   let other=cross(offset,edge);
   let v=dot(direction,other)/determinant;
   let distanceAlong=dot(side,other)/determinant;
   if(v<0.||u+v>1.||distanceAlong<=.0004||distanceAlong>=closest){continue;}
   closest=distanceAlong;
   let lit=abs(dot(normalize(cross(edge,side)),light));
   hit=vec4f(vec3f(first.w,second.w,third.w)*(.36+.78*lit)*vec3f(1.09,1.,.92),closest);
  }
 }
 return hit;
}
`;
