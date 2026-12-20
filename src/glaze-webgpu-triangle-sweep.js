// Both sides of every face are solid. The grid only bounds the search.
export const triangleSweep = `
@group(0) @binding(13) var<storage,read> rock:array<u32>;
fn facePoint(i:u32)->vec3f{
 return bitcast<vec3f>(vec3u(rock[i],rock[i+1u],rock[i+2u]));
}
fn firstFace(start:vec3f,delta:vec3f)->vec4f{
 var best=vec4f(0.,0.,0.,2.);
 if(dot(delta,delta)<1e-18){return best;}
 let a=(start-grid.origin)/grid.cell;
 let b=(start+delta-grid.origin)/grid.cell;
 let limit=vec3f(grid.dims-1u);
 let lo=vec3u(clamp(min(a,b)-.0003,vec3f(0.),limit));
 let hi=vec3u(clamp(max(a,b)+.0003,vec3f(0.),limit));
 for(var z=lo.z;z<=hi.z;z++){
  for(var y=lo.y;y<=hi.y;y++){
   for(var x=lo.x;x<=hi.x;x++){
    let bin=x+grid.dims.x*(y+grid.dims.y*z);
    let end=rock[bin+1u];
    for(var j=rock[bin];j<end;j+=9u){
     let vertex=facePoint(j);
     let edge=facePoint(j+3u)-vertex;
     let side=facePoint(j+6u)-vertex;
     let normal=cross(edge,side);
     let denominator=dot(normal,delta);
     if(abs(denominator)<1e-18){continue;}
     let offset=start-vertex;
     let fraction=-dot(normal,offset)/denominator;
     if(fraction<0.||fraction>1.||fraction>=best.w){continue;}
     let plane=cross(delta,offset)/denominator;
     let u=dot(plane,side);
     let v=-dot(plane,edge);
     if(min(u,v)<-.00002||u+v>1.00002){continue;}
     best=vec4f(normalize(normal)*(-sign(denominator)),fraction);
    }
   }
  }
 }
 return best;
}
`;

export const slideOnTriangles = `
 var remaining=dt;
 for(var contact=0u;contact<4u;contact++){
  let delta=velocity*remaining;
  let hit=firstFace(position,delta);
  if(hit.w<=1.){
   let incoming=min(0.,dot(velocity,hit.xyz));
   let safe=position+delta*hit.w+hit.xyz*.000004;
   if(!blocked(safe)){position=safe;}
   velocity=(velocity-hit.xyz*incoming)*.976;
   remaining*=1.-hit.w;
   atomicAdd(&contacts[0],1u);
   continue;
  }
  let destination=position+delta;
  if(!blocked(destination)){position=destination;break;}
  // Retain the container walls and any separate voxel obstacles.
  for(var axis=0u;axis<3u;axis++){
   var trial=position;
   trial[axis]+=delta[axis];
   if(blocked(trial)||firstFace(position,trial-position).w<=1.){velocity[axis]=0.;}
   else{position=trial;}
  }
  break;
 }
`;
