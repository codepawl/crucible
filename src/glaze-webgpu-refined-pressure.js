// Static 2:1 refinement follows cut triangles. Only wet parents solve each step.
export function pressurePatches(size, mask, weights) {
  const [width, height, depth] = size;
  const cells = width * height * depth;
  const plane = width * height;
  const parents = [];
  const indices = new Uint32Array(cells);
  for (let i = 0; i < cells; i++) {
    if (!mask[i]) continue;
    const x = i % width;
    const y = Math.floor(i / width) % height;
    const z = Math.floor(i / plane);
    if (!x || !y || !z || x >= width - 1 || y >= height - 1 || z >= depth - 1) continue;
    if (![1, width, plane].some((step, k) => weights[4 * i + k] || weights[4 * (i - step) + k])) continue;
    indices[i] = 1 + parents.length * 8;
    parents.push(i);
  }
  const lookup = new Uint32Array(cells + parents.length);
  lookup.set(indices);
  lookup.set(parents, cells);
  return { lookup, count: parents.length * 8 };
}

export const refinedPressure = (moving, flow) => `
@group(0) @binding(17) var<storage,${flow ? 'read_write' : 'read'}> patches:array<u32>;
@group(0) @binding(18) var<storage,read_write> links:array<vec4f>;
@group(0) @binding(19) var<storage,read_write> fineRow:array<vec2f>;
@group(0) @binding(20) var<storage,read_write> fineRead:array<f32>;
@group(0) @binding(21) var<storage,read_write> fineWrite:array<f32>;
@group(0) @binding(22) var<storage,read_write> fineField:array<vec4f>;
fn parentOf(j:u32)->u32{
 return patches[grid.dims.x*grid.dims.y*grid.dims.z+j/8u];
}
// One-based address. Zero means a prescribed coarse flux at the patch boundary.
fn neighbour(j:u32,i:u32,k:u32,positive:bool)->u32{
 let bit=1u<<k;
 if(((j&bit)!=0u)!=positive){return (j^bit)+1u;}
 let step=strides()[k];
 let base=patches[select(i-step,i+step,positive)];
 return select(0u,base+((j^bit)&7u),base!=0u);
}
@compute @workgroup_size(64)
fn prepareLinks(@builtin(global_invocation_id) id:vec3u){
 let j=id.x;
 if(j>=arrayLength(&links)){return;}
 let i=parentOf(j);
 ${flow ? 'if(i==0u){return;} if(rock[i]==rock[i+1u]&&all(aperture[i].xyz==vec3f(1.))){links[j]=vec4f(1.,1.,1.,4095.);return;}' : ''}
 let coord=vec3u(i%grid.dims.x,(i/grid.dims.x)%grid.dims.y,i/(grid.dims.x*grid.dims.y));
 let start=grid.origin+(vec3f(coord)+.25+.5*vec3f(corner(j&7u)))*grid.cell;
 var openings=vec3f(0.);
 for(var k=0u;k<3u;k++){
  let outerLink=(j&(1u<<k))!=0u;
  if(neighbour(j,i,k,true)==0u){openings[k]=aperture[i][k];continue;}
  if(outerLink&&aperture[i][k]==0.){continue;}
  var travel=vec3f(0.);
  travel[k]=grid.cell*.5;
  for(var n=0u;n<4u;n++){
   var offset=vec3f(0.);
   offset[(k+1u)%3u]=select(-.125,.125,(n&1u)!=0u);
   offset[(k+2u)%3u]=select(-.125,.125,(n&2u)!=0u);
   if(firstFace(start+offset*grid.cell,travel).w>1.){openings[k]+=.25;}
  }
 }
 links[j]=vec4f(openings,${moving ? 'f32(internalMask(start))' : '0.'});
}
fn faceWeight(j:u32,i:u32,k:u32,positive:bool,next:u32)->f32{
 if(positive){return links[j][k];}
 if(next!=0u){return links[next-1u][k];}
 return aperture[i-strides()[k]][k];
}
@compute @workgroup_size(64)
fn fineDivergence(@builtin(global_invocation_id) id:vec3u){
 let j=id.x;
 if(j>=arrayLength(&fineRow)){return;}
 let i=parentOf(j);
 fineRead[j]=0.;
 if(i==0u){fineRow[j]=vec2f(0.);return;}
 if(faces[i].w<=0.){fineRow[j]=vec2f(0.);return;}
 var flux=0.;
 var diagonal=0.;
 for(var k=0u;k<3u;k++){
  let low=${flow ? "subface(i-strides()[k],k,j)" : "field[i-strides()[k]][k]"};
  let high=${flow ? "subface(i,k,j)" : "field[i][k]"};
  for(var side=0u;side<2u;side++){
   let positive=side!=0u;
   let next=neighbour(j,i,k,positive);
   let area=faceWeight(j,i,k,positive,next);
   let speed=mix(low,high,.5*f32(((j>>k)&1u)+side));
   flux+=select(-1.,1.,positive)*area*speed;
   if(next!=0u){diagonal+=area;}
  }
 }
 fineRow[j]=vec2f(flux,select(0.,1./max(.25,diagonal),diagonal>0.));
}
fn adjacentPressure(j:u32,i:u32)->f32{
 var sum=0.;
 for(var k=0u;k<3u;k++){
  let left=neighbour(j,i,k,false);
  let right=neighbour(j,i,k,true);
  if(left!=0u){sum+=links[left-1u][k]*fineRead[left-1u];}
  if(right!=0u){sum+=links[j][k]*fineRead[right-1u];}
 }
 return sum;
}
@compute @workgroup_size(64)
fn fineJacobi(@builtin(global_invocation_id) id:vec3u){
 let j=id.x;
 if(j>=arrayLength(&fineRow)){return;}
 let row=fineRow[j];
 if(row.y==0.){fineWrite[j]=0.;return;}
 let sum=adjacentPressure(j,parentOf(j));
 fineWrite[j]=mix(fineRead[j],(sum-row.x)*row.y,.76);
}
@compute @workgroup_size(64)
fn fineProject(@builtin(global_invocation_id) id:vec3u){
 let j=id.x;
 if(j>=arrayLength(&fineRow)){return;}
 let i=parentOf(j);
 let row=fineRow[j];
 if(row.y==0.){fineField[j]=vec4f(0.);fineRow[j]=vec2f(row.x);return;}
 var change=vec3f(0.);
 let p=fineRead[j];
 for(var k=0u;k<3u;k++){
  let left=neighbour(j,i,k,false);
  let right=neighbour(j,i,k,true);
  if(left!=0u){change[k]+=.5*links[left-1u][k]*(fineRead[left-1u]-p);}
  if(right!=0u){change[k]+=.5*links[j][k]*(p-fineRead[right-1u]);}
 }
 fineField[j]=vec4f(change,field[i].w+p*500.*grid.cell/grid.timestep);
 fineRow[j]=vec2f(row.x,row.x+p/row.y-adjacentPressure(j,i));
}
`;

export const applyFinePressure = moving => `
 let childBase=patches[bin];
 if(childBase!=0u){
  let local=vec3u(fract(coord)*2.);
  let j=childBase-1u+local.x+2u*local.y+4u*local.z;
  velocity+=.24*(fineField[j].xyz${moving ? '+movingCorrection(j,coord)' : ''});
 }
`;
