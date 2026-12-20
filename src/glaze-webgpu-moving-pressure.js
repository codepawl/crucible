export const movingPressure = flow => `
// Each moving child owns a local 2x2x2 pressure solve. The parent sets
// all six boundary fluxes. Only the twelve internal links can change.
fn internalBit(c:u32,k:u32)->u32{
 return 1u<<(4u*k+((c>>((k+1u)%3u))&1u)+2u*((c>>((k+2u)%3u))&1u));
}
fn internalMask(start:vec3f)->u32{
 var mask=0u;
 for(var k=0u;k<3u;k++){
  var travel=vec3f(0.);
  travel[k]=.25*grid.cell;
  for(var c=0u;c<8u;c++){
   if((c&(1u<<k))!=0u){continue;}
   let offset=(vec3f(corner(c))-.5)*.25*grid.cell;
   if(firstFace(start+offset,travel).w>1.){mask|=internalBit(c,k);}
  }
 }
 return mask;
}
@compute @workgroup_size(64)
fn movingPressure(@builtin(global_invocation_id) id:vec3u){
 let j=id.x;
 let count=arrayLength(&links);
 if(j>=count){return;}
 let base=count+3u*j;
 fineField[base]=vec4f(0.);
 if(fineRow[j].x==0.&&fineRow[j].y==0.){return;}
 let i=parentOf(j);
 var low=vec3f(0.);
 var high=vec3f(0.);
 for(var k=0u;k<3u;k++){
  let a=${flow ? "subface(i-strides()[k],k,j)" : "field[i-strides()[k]][k]"};
  let b=${flow ? "subface(i,k,j)" : "field[i][k]"};
  let t=.5*f32((j>>k)&1u);
  let left=neighbour(j,i,k,false);
  let right=neighbour(j,i,k,true);
  low[k]=mix(a,b,t);
  high[k]=mix(a,b,t+.5);
  if(left!=0u){low[k]+=fineRead[left-1u]-fineRead[j];}
  if(right!=0u){high[k]+=fineRead[j]-fineRead[right-1u];}
  low[k]*=faceWeight(j,i,k,false,left);
  high[k]*=faceWeight(j,i,k,true,right);
 }
 let mask=u32(links[j].w);
 let middle=.5*(low+high);
 if(mask==0u||length(middle)<.14||(mask==4095u&&length(high-low)<.18)){return;}
 var rhs:array<f32,8>;
 var pressure:array<f32,8>;
 var before=0.;
 for(var c=0u;c<8u;c++){
  for(var k=0u;k<3u;k++){
   let inner=select(0.,middle[k],(mask&internalBit(c,k))!=0u);
   rhs[c]+=select(inner-low[k],high[k]-inner,(c&(1u<<k))!=0u);
  }
  before+=rhs[c]*rhs[c];
 }
 // A closed block has no adjustable net flux. Relax the zero-mean part.
 let mean=dot(high-low,vec3f(.5));
 for(var iter=0u;iter<6u;iter++){
  for(var c=0u;c<8u;c++){
   var error=mean-rhs[c];
   for(var k=0u;k<3u;k++){
    if((mask&internalBit(c,k))!=0u){error+=pressure[c^(1u<<k)]-pressure[c];}
   }
   pressure[c]+=error/3.;
  }
 }
 var after=0.;
 for(var c=0u;c<8u;c++){
  var error=rhs[c];
  for(var k=0u;k<3u;k++){
   if((mask&internalBit(c,k))!=0u){error+=pressure[c]-pressure[c^(1u<<k)];}
  }
  after+=error*error;
 }
 if(after>=before){return;}
 fineField[base]=vec4f(f32(mask),before,after,length(middle));
 fineField[base+1u]=vec4f(pressure[0],pressure[1],pressure[2],pressure[3]);
 fineField[base+2u]=vec4f(pressure[4],pressure[5],pressure[6],pressure[7]);
}
fn movingCorrection(j:u32,coord:vec3f)->vec3f{
 let base=arrayLength(&fineField)/4u+3u*j;
 let mask=u32(fineField[base].x);
 if(mask==0u){return vec3f(0.);}
 let local=vec3u(fract(coord*2.)*2.);
 let c=local.x+2u*local.y+4u*local.z;
 let p=fineField[base+1u+c/4u][c%4u];
 var gradient=vec3f(0.);
 for(var k=0u;k<3u;k++){
  if((mask&internalBit(c,k))==0u){continue;}
  let other=c^(1u<<k);
  let q=fineField[base+1u+other/4u][other%4u];
  gradient[k]=.5*select(p-q,q-p,c>other);
 }
 return gradient;
}
`;
