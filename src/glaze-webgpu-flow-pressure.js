export const flowPressure = `
// Build both directions of the wet-cell lookup before any neighbour reads.
// Empty slots stay zero. Over-budget cells retain the coarse projection.
@group(0) @binding(23) var<storage,read_write> wetCount:atomic<u32>;
@compute @workgroup_size(8,4,4)
fn mapWater(@builtin(global_invocation_id) pos:vec3u){
 if(any(pos==vec3u(0))||any(pos>=grid.dims-1u)){return;}
 let i=indexOf(pos);
 if(faces[i].w<=0.){return;}
 let slot=atomicAdd(&wetCount,1u);
 let cells=grid.dims.x*grid.dims.y*grid.dims.z;
 if(cells+slot>=arrayLength(&patches)){return;}
 patches[i]=1u+8u*slot;
 patches[cells+slot]=i;
}
// Reconstruct tangential gradients on each coarse face. Opposite offsets
// cancel in the sum of its four subfaces, retaining the parent discharge.
fn subface(i:u32,k:u32,j:u32)->f32{
 let v=field[i][k];
 var value=v;
 for(var a=1u;a<=2u;a++){
  let axis=(k+a)%3u;
  let step=strides()[axis];
  let difference=field[i+step][k]-field[i-step][k];
  value+=select(-.125,.125,(j&(1u<<axis))!=0u)*difference;
 }
 return value;
}
`;
