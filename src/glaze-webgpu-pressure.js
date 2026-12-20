// Shared staggered-grid pressure projection for particles and prescribed volumes.
export const pressureProjection = `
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
`;
