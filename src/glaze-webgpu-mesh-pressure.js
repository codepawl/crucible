// Project each triangle onto the links joining neighbouring pressure cells.
// Two bit fields per face keep overlapping triangles from counting twice.
export function createFaceSampler(size) {
  const count = size[0] * size[1] * size[2];
  const stride = [1, size[0], size[0] * size[1]];
  const covered = new Uint32Array(count * 6);
  function sample(a, b, third) {
    for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      const edgeU = b[u] - a[u];
      const edgeV = b[v] - a[v];
      const sideU = third[u] - a[u];
      const sideV = third[v] - a[v];
      const determinant = edgeU * sideV - edgeV * sideU;
      if (Math.abs(determinant) < 1e-12) continue;
      const start = k => Math.max(0, Math.ceil(8 * Math.min(a[k], b[k], third[k]) - .5));
      const end = k => Math.min(8 * size[k] - 1, Math.floor(8 * Math.max(a[k], b[k], third[k]) - .5));
      const lastU = end(u);
      const lastV = end(v);
      const firstU = start(u);
      for (let y = start(v); y <= lastV; y++) {
        const vertical = (y + .5) / 8 - a[v];
        for (let x = firstU; x <= lastU; x++) {
          const horizontal = (x + .5) / 8 - a[u];
          const along = (horizontal * sideV - vertical * sideU) / determinant;
          const across = (vertical * edgeU - horizontal * edgeV) / determinant;
          if (along < -1e-8 || across < -1e-8 || along + across > 1.00000001) continue;
          const index = Math.floor(a[axis] + along * (b[axis] - a[axis]) + across * (third[axis] - a[axis]) - .5);
          if (index < 0 || index >= size[axis] - 1) continue;
          const cell = index * stride[axis] + (x >> 3) * stride[u] + (y >> 3) * stride[v];
          const bit = (x & 7) + 8 * (y & 7);
          covered[6 * cell + 2 * axis + (bit >> 5)] |= 1 << (bit & 31);
        }
      }
    }
  }
  function finish() {
    const weights = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      for (let axis = 0; axis < 3; axis++) {
        let blocked = 0;
        for (let j = 0; j < 2; j++) {
          let bits = covered[6 * i + 2 * axis + j];
          while (bits) {
            bits &= bits - 1;
            blocked++;
          }
        }
        weights[4 * i + axis] = 1 - blocked / 64;
      }
    }
    return weights;
  }
  return { sample, finish };
}

export const meshPressure = `
@group(0) @binding(16) var<storage,read> aperture:array<vec4f>;
fn incoming(i:u32,stride:vec3u)->vec3f{
 return vec3f(aperture[i-1u].x,aperture[i-stride.y].y,aperture[i-stride.z].z);
}
@compute @workgroup_size(8,4,4)
fn divergence(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 if(faces[i].w<=0.){pressure[i]=0.;rhs[i]=vec2f(0.);return;}
 let stride=strides();
 let plus=aperture[i].xyz;
 let minus=incoming(i,stride);
 let diagonal=dot(plus+minus,vec3f(1.));
 let flux=dot(plus,faces[i].xyz)-dot(minus,vec3f(faces[i-1u].x,faces[i-stride.y].y,faces[i-stride.z].z));
 rhs[i]=vec2f(flux,select(0.,1./max(diagonal,.015625),diagonal>0.));
 pressure[i]=select(0.,field[i].w*grid.timestep/(1000.*grid.cell),diagonal>0.);
}
@compute @workgroup_size(8,4,4)
fn jacobi(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 let row=rhs[i];
 if(row.y==0.){result[i]=0.;return;}
 let stride=strides();
 let outgoing=dot(aperture[i].xyz,vec3f(pressure[i+1u],pressure[i+stride.y],pressure[i+stride.z]));
 let previous=dot(incoming(i,stride),vec3f(pressure[i-1u],pressure[i-stride.y],pressure[i-stride.z]));
 result[i]=mix(pressure[i],(outgoing+previous-row.x)*row.y,.82);
}
@compute @workgroup_size(8,4,4)
fn project(@builtin(global_invocation_id) coord:vec3u){
 if(any(coord>=grid.dims)){return;}
 let i=indexOf(coord);
 if(faces[i].w<0.){field[i]=vec4f(0.);return;}
 let stride=strides();
 let gradient=vec3f(pressure[i+1u],pressure[i+stride.y],pressure[i+stride.z])-pressure[i];
 let corrected=select(vec3f(0.),faces[i].xyz-gradient,aperture[i].xyz>vec3f(0.));
 field[i]=vec4f(corrected,pressure[i]*(1000.*grid.cell/grid.timestep));
}
`;
