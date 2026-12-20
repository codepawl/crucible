struct Camera { vp:mat4x4f, light:mat4x4f, eye:vec3f,t:f32, blink:f32, optics:f32, size:vec2f }
@group(0) @binding(0) var<uniform> cam:Camera;
@group(0) @binding(1) var<storage,read> field:array<vec4f>;
@group(0) @binding(2) var behind:texture_2d<f32>;
@group(0) @binding(3) var zbuf:texture_depth_2d;
@group(0) @binding(4) var sunDepth:texture_depth_2d;

@group(0) @binding(6) var image:texture_2d<f32>;
struct GridInfo {dims:vec3u,dt:f32,origin:vec3f,cell:f32}
@group(0) @binding(7) var<uniform> grid:GridInfo;
@group(0) @binding(8) var<storage,read> liquidField:array<vec4f>;
@group(0) @binding(9) var<storage,read> occupancy:array<vec4f>;
fn surface(p:vec3f)->vec2f{
 let coord=clamp((p-grid.origin)/grid.cell,vec3f(2.),vec3f(grid.dims)-3.);
 let base=vec3u(coord-.5);
 let f=fract(coord.xz-.5);
 var level=0.;
 var coverage=0.;
 for(var j=0u;j<4u;j++){
  let delta=vec2u(j&1u,j>>1u);
  let weights=select(1.-f,f,delta==vec2u(1));
  let w=weights.x*weights.y;
  for(var k=0u;k<5u;k++){
   let y=base.y+2u-k;
   let count=occupancy[base.x+delta.x+grid.dims.x*(y+grid.dims.y*(base.z+delta.y))].w;
   if(count>=1.){
    level+=w*(grid.origin.y+grid.cell*(f32(y)+min(1.,count/16.)));
    coverage+=w;
    break;
   }
  }
 }
 return vec2f(level/max(.001,coverage),coverage);
}
fn flowAt(p:vec3f)->vec4f{
 let q=clamp((p-grid.origin)/grid.cell-.5,vec3f(0.),vec3f(grid.dims)-1.001);
 let a=vec3u(q);
 let k=a.x+grid.dims.x*(a.y+grid.dims.y*a.z);
 let f=fract(q);
 let row=grid.dims.x;
 let h=k+row*grid.dims.y;
 let low=mix(mix(liquidField[k],liquidField[k+1u],f.x),mix(liquidField[k+row],liquidField[k+row+1u],f.x),f.y);
 let high=mix(mix(liquidField[h],liquidField[h+1u],f.x),mix(liquidField[h+row],liquidField[h+row+1u],f.x),f.y);
 return mix(low,high,f.z);
}
struct In { @location(0) pos:vec4f,@location(1) n:vec4f,@location(2) tint:vec4f,@location(3) uv:vec4f }
struct Out { @builtin(position) clip:vec4f,@location(0) pos:vec4f,@location(1) n:vec4f,@location(2) tint:vec4f,@location(3) uv:vec4f }
const pi=3.14159265;
const light=vec3f(-.78,.595,-.165);
fn sat(x:f32)->f32{return clamp(x,0.,1.);}
fn hash(p:vec2f)->f32{
 var k=fract(p.xyx*vec3f(.1031,.0973,.113));
 k+=vec3f(dot(k,k.yzx+33.33));return fract((k.x+k.y)*k.z);
}
fn noise(p:vec2f)->f32{
 let i=floor(p);let f=fract(p);let a=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2f(1,0)),a.x),mix(hash(i+vec2f(0,1)),hash(i+1.),a.x),a.y);
}
fn rock(p:vec3f)->f32{
 let z=floor(p.z);let f=fract(p.z);
 let q=p.xy+vec2f(23.,51.)*(z+1200.);
 return mix(noise(q),noise(q+vec2f(23.,51.)),f*f*(3.-2.*f));
}
fn sun(p:vec3f)->f32{
 let c=cam.light*vec4f(p,1.);
 let xy=(c.xy*vec2f(.5,-.5)+.5)*vec2f(textureDimensions(sunDepth));
 var total=0.;
 for(var i=-1;i<=1;i++){for(var j=-1;j<=1;j++){
 let d=textureLoad(sunDepth,vec2i(xy)+vec2i(i,j),0);
 total+=smoothstep(-.0012,.0002,d-c.z);
 }}
 let q=p.xz-light.xz*p.y/.595;
 let cover=sin(12.*q.x+5.*q.y+1.8*sin(q.y*19.))+.61*sin(26.*q.x-13.*q.y)+.21*cos(51.*q.y+24.*q.x);
 return total/9.*(.45+.55*smoothstep(-.94,.68,cover));
}
@group(0) @binding(12) var<storage,read> impactWaves:array<vec4f>;
@group(0) @binding(13) var<storage,read> solidCells:array<u32>;
fn inStone(p:vec3f)->bool{
 let cell=(p-grid.origin)/grid.cell;
 if(any(cell<vec3f(0.))||any(cell>=vec3f(grid.dims))){return false;}
 let c=vec3u(cell);
 return solidCells[c.x+grid.dims.x*(c.y+grid.dims.y*c.z)]!=0u;
}
fn waveAt(p:vec3f,id:u32)->vec4f{
 var q=(p.xz-vec2f(-.43,-10.56))/.77;
 var l=0u;
 if(id==12u){q=(p.xz-vec2f(-.233,-10.794))/.215;l=1u;}
 if(id==13u){q=(p.xz-vec2f(-.178,-10.578))/.233;l=2u;}
 if(id==11u){return vec4f(0.);}
 let pt=clamp(q*319.,vec2f(0.),vec2f(318.99));
 let k=u32(pt.x)+320u*(u32(pt.y)+320u*l);let f=fract(pt);
 if(l==0u){
  return mix(mix(impactWaves[k],impactWaves[k+1u],f.x),mix(impactWaves[k+320u],impactWaves[k+321u],f.x),f.y);
 }
 return mix(mix(field[k],field[k+1u],f.x),mix(field[k+320u],field[k+321u],f.x),f.y);
}
fn pad(p:vec3f)->f32{
 return min(length((p.xz-vec2f(-.164,-10.157))*vec2f(1.,1.06))-.044,length(p.xz-vec2f(-.091,-10.172))-.026);
}
@vertex fn shadeVertex(v:In)->@builtin(position) vec4f{return cam.light*vec4f(v.pos.xyz,1.);}
@vertex fn vertex(v:In)->Out{return Out(cam.vp*vec4f(v.pos.xyz,1.),v.pos,v.n,v.tint,v.uv);}
@vertex fn waterVertex(v:In)->Out{
 let id=u32(v.pos.w);
 var uv=v.uv;
 let h=waveAt(v.pos.xyz,id).x*smoothstep(-.001,.012,pad(v.pos.xyz));
 var q=v.pos.xyz+vec3f(0.,select(h,0.,id==10u||id==14u||id==15u),0.);
 if(id>=10u && id<=13u){
  let sample=surface(q);
  uv.z=sample.y;
  let influence=select(.8,.095*smoothstep(.0,.026,pad(q)),id==10u);
  q.y+=influence*clamp(sample.x-q.y,-.012,.012);
  let flow=flowAt(q);
  let wet=select(smoothstep(.0,.004,v.uv.x)*(1.-smoothstep(.74,1.,v.uv.y)),smoothstep(-.001,.012,pad(q)),id==10u);
  q.y+=wet*clamp(flow.y*grid.dt,-.0028,.0028);
 }
 if(id>=11u && id<=13u){
  let a=q.x*129.+q.z*81.-cam.t*25.;
  let b=q.z*233.-cam.t*68.+q.x*42.;
  let churn=sin(a+sin(b)*.46)+.57*sin(b+sin(a*1.7));
  let wet=smoothstep(.0,.004,v.uv.x);
  let rim=1.-smoothstep(.72,1.,v.uv.y);
  q.y+=wet*rim*(.00072*churn+.00051*sin(a*2.03-b));
 }
 return Out(cam.vp*vec4f(q,1.),vec4f(q,v.pos.w),v.n,v.tint,uv);
}
fn moss(p:vec3f,c:vec3f,size:vec3f)->f32{
 let q=(p-c)/size;
 let h=q.y-.21*sin(p.x*93.+p.z*51.);
 return (1.-smoothstep(1.01,1.16,q.y))*smoothstep(.23,.85,h)*(1.-smoothstep(.86,1.16,length(q.xz)))*smoothstep(-.06,0.,p.z-c.z);
}
@fragment fn solid(v:Out)->@location(0) vec4f{
 let p=v.pos.xyz;let id=u32(v.pos.w+.5);let uv=v.uv.xy;
 var n=normalize(v.n.xyz);
 let face=normalize(cross(dpdx(p),dpdy(p)));
 let V=normalize(cam.eye-p);
 let H=normalize(light+V);
 let key=sun(p);
 var col=v.tint.rgb;
 var glow=vec3f(v.n.w)*col;
 var gloss=.065;
 var power=43.;
 if(dot(n,V)<0.){n=-n;}
 if(id==9u){
  let local=p.xz+vec2f(p.y*.43,0.);
  let wash=noise(local*361.)+.43*noise(local*856.);
  let caustic=abs(noise(local*97.+.47*sin(cam.t*2.+local*185.))-.48);
  col*=.53+.76*wash+.52*exp(-27.*caustic);
  gloss=.013;
 }
 if(id==1u){
  let q=p*vec3f(1.,1.7,1.);
  let seam=rock(q*14.);
  let chip=rock(q*62.+seam*1.7);
  let grains=rock(p*287.+chip);
  let grit=rock(p*850.);
  let band=rock(q*vec3f(23.,165.,23.)+seam*2.3+chip*.44);
  let crack=abs(rock(q*vec3f(11.,28.,11.)+chip*.23+grains*.04)-.48);
  let split=(1.-smoothstep(.002,.032,crack))*smoothstep(.25,.64,seam+.2*grit);
  var tuft=max(moss(p,vec3f(-.305,.232,-10.347),vec3f(.109,.13,.126)),moss(p,vec3f(.2,.246,-10.429),vec3f(.095,.166,.113)));
  tuft=max(tuft,moss(p,vec3f(-.254,.103,-10.196),vec3f(.062,.055,.115)));
  tuft=max(tuft,moss(p,vec3f(.081,.398,-10.71),vec3f(.112,.152,.104)));
  tuft=max(tuft,moss(p,vec3f(.234,.112,-10.284),vec3f(.08,.037,.111)));
  let wet=1.-smoothstep(.13,.22,p.y+.026*chip);
  n=normalize(n*.78+face*.22+vec3f(chip-.5,grains-.5,band-.5)*.37);
  col=max(col,vec3f(.018))*vec3f(.83,.91,.98)*(.12+.34*seam+.32*chip+.64*grains+.5*grit+.28*band)*(1.-.62*split)*(1.-.36*wet);
  col=mix(col,vec3f(.028,.049,.016)*(.17+.75*chip+.87*grit),smoothstep(.56,.86,.45*tuft+.25*chip+.23*grains+.17*grit));
  col+=vec3f(.058,.05,.037)*smoothstep(.685,.88,.55*grains+.45*grit);
  col*=.71+.54*grit;
  gloss=.052+.071*wet;
 }
 if(id==2u||id==3u||id==5u){
  let h=cos(6.283185*uv.x);
  let skinUV=vec3f(.01*h,.01*sin(6.283185*uv.x),.044*uv.y);
  let patchy=rock(skinUV*271.);
  let pores=rock(skinUV*2012.);
  let spots=rock(skinUV*684.+patchy*1.9);
  if(id==5u&&cos(pi*uv.y)>-1.04+2.12*cam.blink+.12*sin(6.283*uv.x)*cam.blink*(1.-cam.blink)){discard;}
  if(id==2u){col=mix(vec3f(.064,.147,.022),vec3f(.126,.209,.031),smoothstep(.28,1.,h));}
  col*=.52+.43*pores+.42*patchy;
  col*=1.-.62*smoothstep(.626,.83,spots);
  if(id==2u){
   let line=.22+.18*sin(uv.y*9.)+.024*sin(uv.y*34.);
   col=mix(col,vec3f(.48,.415,.237)*(.64+.49*pores),1.-smoothstep(-.49,-.17,h));
   col=mix(col,vec3f(.039,.028,.016),(1.-smoothstep(.08,.205,abs(h-line)))*smoothstep(.15,.55,uv.y)*(1.-smoothstep(.81,.98,uv.y)));
   col=mix(col,vec3f(.65,.52,.23),(1.-smoothstep(.022,.056,abs(h-line+.165)))*smoothstep(.31,.74,uv.y));
  }
  if(id==5u){col*=1.-.8*exp(-27.*abs(cos(pi*uv.y)-.23+.18*h*h));}
  col*=vec3f(.81,.75,.92);gloss=.132;power=56.;
 }
 if(id==4u){
  let xy=vec2f(cos(6.283185*uv.x)*sin(pi*uv.y),cos(pi*uv.y));
  let r=length(xy);
  let pupil=length((xy-vec2f(.06,.035))*vec2f(1.24,2.52));
  col=vec3f(.36,.177,.041)*(.26+.34*noise(xy*14.)+.58*noise(xy/max(.1,r)*32.));
  col=mix(vec3f(.003),col,smoothstep(.95,1.06,pupil)*(1.-smoothstep(.79,.96,r)));
  let glint=(xy-vec2f(.29,.39))*vec2f(1.,1.35);
  glow=vec3f(.85)*exp(-130.*dot(glint,glint));gloss=.27;power=98.;
 }
 if(id==6u){
  let a=uv.x*6.07+3.53;let r=uv.y;let pt=vec2f(cos(a),sin(a))*r;
  let fine=noise(pt*117.);let grain=noise(pt*9.+.36*fine);
  let sector=a*3.1831+.06*sin(a*7.+r*3.)+.026*grain;
  let span=abs(fract(sector+.5)-.5);
  let branch=(1.-smoothstep(.012,.077,abs(fract(r*10.-span*1.35+.22*grain+.5)-.5)))*(1.-smoothstep(.13,.5,span));
  col=mix(vec3f(.016,.072,.035),vec3f(.084,.176,.036),.52*noise(pt*3.6)+.48*grain)*(.65+.42*fine+.26*grain);
  col+=vec3f(.043,.051,.009)*(1.-smoothstep(.003,.037,span*r)+.43*branch)*smoothstep(.07,.29,r);
  col+=vec3f(.076,.066,.009)*smoothstep(.976,1.,r);
  let d=(p.xz-vec2f(-.164,-10.157));
  col*=.28+.72*smoothstep(.009,.027,length(d));
  col*=.28+.72*smoothstep(.009,.024,length(p.xz-vec2f(-.096,-10.17)));
  col*=vec3f(.68,.65,.86);gloss=.012;
 }
 if(id==7u){
  col*=mix(vec3f(.49,.13,.13),vec3f(1.,.97,.9),smoothstep(.02,.81,uv.y))*(.84+.068*cos(52.*uv.x+sin(uv.y*4.))+.034*sin(168.*uv.x));
  glow=col*.13;gloss=.018;
 }
 if(id==8u){gloss=1.;power=48.;glow=vec3f(.75)*pow(max(dot(n,normalize(vec3f(-.23,.87,.55))),0.),65.);}
 let thickness=select(0.,v.uv.w,id==2u||id==3u||id==5u||id==6u);
 let film=1.-exp(-thickness*37500.);
 let lateral=dpdx(p);let vertical=dpdy(p);
 let dh=vec2f(dpdx(thickness),dpdy(thickness));
 let bend=clamp(dh/max(vec2f(length(lateral),length(vertical)),vec2f(.00001)),vec2f(-.17),vec2f(.17));
 if(film>.001){
  n=normalize(n-bend.x*normalize(lateral)-bend.y*normalize(vertical));
  col*=1.-film*.19;
  gloss+=.20*film;
  power=mix(power,116.,film);
  let skyRay=reflect(-V,n);
  let fres=.021+.979*pow(1.-sat(dot(V,n)),5.);
  glow+=.68*film*fres*mix(vec3f(.048,.087,.055),vec3f(.47,.56,.58),smoothstep(-.2,.8,skyRay.y));
 }
 let diffuse=max(0.,dot(n,light));
 let sky=vec3f(.56,.66,.73)*(.57+.4*n.y);
 let direct=vec3f(2.39,1.49,.73)*key;
 let spec=gloss*pow(sat(dot(n,H)),power);
 let rim=pow(1.-sat(dot(n,V)),4.)*.045;
 return vec4f(col*(sky+direct*diffuse)+direct*spec+vec3f(.55,.69,.8)*rim+glow,1.);
}
fn submerged(p:vec3f,dir:vec3f)->vec4f{
 let hit=traceWaterScene(p,dir,light,.45);
 let distanceToBed=select(.134,hit.w,hit.w>0.);
 let landing=p+dir*distanceToBed;
 let pebbles=noise(landing.xz*262.)+.47*noise(landing.xz*563.);
 let lightPath=abs(noise(landing.xz*93.+sin(landing.zx*81.+cam.t*1.52)*.41)-.5);
 let bed=select(vec3f(.019,.039,.038),hit.rgb,hit.w>0.)*(.42+.66*pebbles+.69*exp(-29.*lightPath));
 let transmission=exp(-distanceToBed*vec3f(15.,7.,6.));
 return vec4f(mix(vec3f(.007,.022,.020),bed,transmission),1.-smoothstep(0.,.012,distanceToBed));
}
// Independent seeds, staggered scales and rotated domains keep moving froth isotropic.
fn bubbleSeed(k:vec2i)->vec3f{
 var bits=vec3u(bitcast<u32>(k.x)*1597334677u+bitcast<u32>(k.y)*3812015801u)+vec3u(31,4731,23879);
 bits=(bits^(bits>>vec3u(16)))*2246822519u;
 bits=(bits^(bits>>vec3u(13)))*3266489917u;
 return vec3f(bits^(bits>>vec3u(16)))*2.3283064e-10;
}
fn bubbles(q:vec2f,footprint:f32,t:f32)->vec2f{
 let cell=vec2i(floor(q));
 let f=fract(q);
 var total=vec2f(0.);
 for(var j=-1;j<=1;j++){for(var i=-1;i<=1;i++){
  let k=vec2i(i,j);
  let seed=bubbleSeed(cell+k);
  let delta=vec2f(k)+seed.xy-f;
  let radius=.076+.32*seed.z*seed.z;
  let distance=length(delta);
  let edge=max(.03,footprint*.67);
  let film=1.-smoothstep(radius-edge,radius+edge,distance);
  let rim=film*smoothstep(.36*radius-edge,.95*radius+edge,distance);
  let glint=1.-smoothstep(.04*radius,.35*radius+edge,length(delta-radius*vec2f(-.35,.42)));
  let life=.72+.28*sin(t*6.+seed.x*41.);
  total=max(total,vec2f(film,rim+.63*glint)*life);
 }}
 return mix(total,vec2f(.15,.091),smoothstep(.26,.99,footprint));
}
@fragment fn liquid(v:Out)->@location(0) vec4f{
 let p=v.pos.xyz;let id=u32(v.pos.w+.5);let t=cam.t;let V=normalize(cam.eye-p);
 let state=waveAt(p,id);
 let cell=select(.0024,.00072,id>10u);
 let dx=vec3f(cell,0,0);let dz=vec3f(0,0,cell);
 let grad=vec2f(waveAt(p-dx,id).x-waveAt(p+dx,id).x,waveAt(p-dz,id).x-waveAt(p+dz,id).x)/(2.*cell);
 let q=p.xz-vec2f(-.08,-10.22);
 let drift=q-vec2f(.005,.036)*t;
 let swell=noise(drift*vec2f(53,93));let fine=noise(drift*vec2f(167,233)+swell);
 let grain=noise(drift*566.+fine*.35);
 let micro=vec2f(fine-.5,swell-.5)*.083+vec2f(grain-.5)*.029;
 let baseN=normalize(cross(dpdx(p),dpdy(p)));
 let ripple=vec2f(.034*sin(146.*length(q)-t*11.+2.*swell),.051*cos(193.*length(q-vec2f(.09,.023))-14.*t+2.*fine));
 let nearLeaf=1.-smoothstep(.003,.044,abs(pad(p)));
 let slope=grad*(.88+.72*nearLeaf)+(micro+ripple)*(1.-.64*nearLeaf);
 let n=normalize(vec3f(slope.x,1.,slope.y)+baseN*sign(baseN.y)*.19);
 let ray=reflect(-V,n);let key=sun(p);
 let wet=submerged(p,refract(-V,n,1./1.333));
 let reflection=traceWaterScene(p+n*.00035,ray,light,1.3);
 let cloud=noise(ray.xz*4.+q*6.)+.33*noise(ray.xy*14.);
 let env=mix(vec3f(.026,.052,.041),vec3f(.31,.44,.52),smoothstep(.31,.88,cloud));
 let sunpath=pow(sat(dot(ray,light)),27.);
 let amber=pow(sat(dot(ray,normalize(vec3f(.16,.46,-.89)))),275.)*smoothstep(.2,.83,fine);
 let sky=mix(env,reflection.rgb,.63*select(0.,1.,reflection.a>0.))+vec3f(2.4,1.62,.51)*sunpath+vec3f(.61,.31,.077)*amber;
 let F=.021+.979*pow(1.-sat(dot(n,V)),5.);
 let transmitted=mix(vec3f(.015,.054,.048),wet.rgb,.71*cam.optics);
 var color=mix(transmitted,sky,min(.94,F+.088))*(.65+.39*key);
 color+=vec3f(.22,.15,.064)*pow(sat(dot(ray,light)),85.);
 color+=vec3f(.28,.205,.112)*smoothstep(.78,.956,fine)*smoothstep(.49,.78,swell)*smoothstep(.2,.88,grain);
 color*=.51+.49*smoothstep(-.002,.009,pad(p));
 if(id>10u && (v.uv.z<.12||v.uv.y>.84||v.uv.x<.0015||inStone(p))){discard;}
 if(id>10u){
  let current=noise(vec2f(p.x*659.+swell*2.+fine,p.z*201.-t*31.));
  let lip=smoothstep(.68,1.,v.uv.y);
  color=mix(color,vec3f(.19,.24,.228),lip*(.10+.34*current));
  color+=vec3f(.24,.218,.177)*smoothstep(.54,.88,current+.37*(grain-.5))*lip*(.19+.81*fine);
 }
 let foamState=select(v.uv.x*.46,0.,id>10u);
 let bank=smoothstep(-10.43,-10.268,p.z);
 if(id==10u){color*=.135+.865*bank;}
 let contact=select(1.-smoothstep(.0002,.002,v.uv.x),bank*wet.a,id==10u);
 let collision=.71*contact*cam.optics*smoothstep(.17,.62,grain*.45+swell*.55);
 let splash=flowAt(p);
 let air=clamp(.45*smoothstep(.15,.76,length(splash.xyz))*smoothstep(20.,260.,abs(splash.w))+.88*state.z+.56*state.w+.99*foamState+.72*collision,0.,1.);
 let footprint=max(length(dpdx(q)),length(dpdy(q)));
 if(air>.025){
  let motion=select(.093,.069,id>10u);
  let localFlow=flowAt(p);
  let along=q-vec2f(.002,motion)*t-.003*localFlow.xz;
  let eddy=vec2f(noise(along*81.),noise(along*74.+41.))-.5;
  let frothUV=along+.0037*eddy;
  let turn=mat2x2f(.7986,.6018,-.6018,.7986);
  let coarse=bubbles(turn*frothUV*351.,footprint*351.,t);
  let small=bubbles(turn*turn*(frothUV+.0015*eddy)*824.,footprint*824.,t*.91);
  let speck=noise(turn*frothUV*1347.);
  let fill=clamp(.44*coarse.x+.32*small.x+.39*speck,0.,1.);
  let walls=.68*coarse.y+.47*small.y;
  let flakes=noise(turn*frothUV*209.+fine*.56);
  let coverage=air+.34*(flakes-.5)+.28*(fill-.32);
  let alpha=smoothstep(.13,.91,coverage)*(.37+.45*fill+.26*walls);
  let white=vec3f(.72,.78,.77)*(.35+.24*speck+.27*flakes+.63*walls)*(.62+key*vec3f(.73,.47,.22));
  color=mix(color,white,min(.97,alpha));
 }
 return vec4f(color,1.);
}
@fragment fn stream(v:Out)->@location(0) vec4f{
 let p=v.pos.xyz;let uv=v.uv.xy;let t=cam.t;let id=u32(v.pos.w+.5);
 let n=normalize(cross(dpdx(p),dpdy(p)));let key=sun(p);
 let V=normalize(cam.eye-p);
 let shade=vec3f(.41,.47,.525)+vec3f(.62,.43,.19)*key;
 if(id==15u){
  let h=(p.y-uv.x)/uv.y;
  if(h<0.){discard;}
  return vec4f(shade*(.46+abs(dot(n,light))),.7*smoothstep(0.,.24,h));
 }
 if(id==16u){
  let circle=length(uv);
  let glow=exp(-33.*dot(uv-vec2f(.29,.28),uv-vec2f(.29,.28)));
  let edge=smoothstep(.46,.94,circle);
  return vec4f(shade*(.12+.47*edge+glow),.27+.28*edge);
 }
 let q=uv.x-t;let u=uv.y;
 let seed=sin(p.x*84.+p.z*73.);
 var st=vec2f(u*4.+p.x*99.,q*62.+seed+sin(p.y*287.+u*11.+t*12.)*.82);
 let large=noise(st*.49);st.x+=1.45*large+sin(12.*q+u*3.)*.35;
 let detail=noise(st*vec2f(1.9,1.55));let fine=noise(st*vec2f(4.3,2.7));
 let air=smoothstep(.37,.78,.43*detail+.26*fine+.31*large);
 let thread=noise(vec2f(st.x*2.2,q*57.));
 let glint=pow(max(0.,1.-abs(.5-detail)*2.),6.)*smoothstep(.38,.76,fine);
 let age=uv.x/max(.001,v.uv.z);
 let broken=smoothstep(.14,.92,age);
 let ribbons=noise(vec2f(u*6.+2.*large,uv.x*17.-t*4.));
 let torn=smoothstep(.23,.58,.55*ribbons+.27*thread+.18*detail);
 let micro=noise(vec2f(u*41.+detail*3.+p.x*270.,q*135.+large*2.));
 let spray=smoothstep(.79,1.,age);
 let speed=max(.001,v.uv.w);
 let thick=v.tint.w*pow(speed/length(vec2f(speed,9.81*uv.x)),.75);
 let body=1.-exp(-thick*260.);
 let film=mix(1.,torn,broken*(1.-.46*body))*mix(1.,.28+.72*smoothstep(.19,.54,micro),broken);
 let rim=smoothstep(.0,.088,min(u,1.-u)+.16*broken*(detail-.45));
 let face=normalize(mix(n*sign(dot(n,V)),v.n.xyz*sign(dot(v.n.xyz,V)),.85));
 let bent=normalize(face+.22*vec3f(detail-.5,micro-.5,fine-.5));
 let refracted=waterOptics(behind,zbuf,v.clip,cam.vp,p,-V,bent,vec2f(.01,8.),vec3f(8,6,4),vec3f(.04,.066,.07),.012);
 let shine=pow(1.-abs(dot(bent,V)),3.);
 let density=clamp(v.n.w,.18,1.4);
 let diffuse=air*.47+.15*thread+glint*.87+.09*fine+broken*(.18*micro+.43*spray*micro);
 let tint=mix(vec3f(.047,.094,.096),refracted.rgb,.43*cam.optics)+shade*(.016+.052*body+.22*shine+.80*diffuse);
 let alpha=.94*mix(.22,1.,smoothstep(.24,.71,density))*rim*max(film,spray*.66)*sat(.12+.26*body+.45*air+.21*thread+.34*glint+.22*spray);
 return vec4f(tint,alpha);
}
@vertex fn screen(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
 return vec4f(f32((i<<1u)&2u)*2.-1.,f32(i&2u)*2.-1.,0.,1.);
}
struct WaterPoint { @builtin(position) clip:vec4f,@location(0) world:vec3f,@location(1) normal:vec3f }
@vertex fn meshVertex(@location(0) pos:vec4f,@location(1) normal:vec4f)->WaterPoint{
 return WaterPoint(cam.vp*pos,pos.xyz,normal.xyz);
}
@fragment fn cascadeDepth(v:WaterPoint){
 if(inStone(v.world)){discard;}
}
@fragment fn cascadeColor(v:WaterPoint)->@location(0) vec4f{
 let p=v.world;
 if(inStone(p)){discard;}
 let view=normalize(cam.eye-p);
 let velocity=flowAt(p).xyz;
 let grain=noise(p.xy*420.+p.z*95.-cam.t*velocity.xy*5.);
 let streak=noise(vec2f(p.x*715.+p.z*130.,p.y*128.+cam.t*24.));
 let downstream=velocity/max(.001,length(velocity));
 let axial=dot(v.normal,downstream);
 let align=.64*smoothstep(.42,1.7,length(velocity))*(1.-smoothstep(.76,1.,abs(axial)));
 let raw=normalize(v.normal-downstream*axial*align+vec3f(.35*(grain-.5),.19*(streak-.5),.23*(grain-streak)));
 let n=select(-raw,raw,dot(view,raw)>0.);
 let reflected=reflect(-view,n);
 let highlight=pow(max(0.,dot(reflected,normalize(vec3f(-.32,.85,.37)))),26.);
 let fresnel=.021+.979*pow(1.-sat(dot(view,n)),5.);
 let key=sun(p);
 let sky=smoothstep(-.24,.92,reflected.y);
 let face=normalize(v.normal-downstream*axial*align);
 let opticalNormal=normalize(mix(select(-face,face,dot(view,face)>0.),n,.43));
 let ray=traceFlipBounces(p,-view,opticalNormal,1.333,internalBounces);
 let hit=traceWaterScene(ray.origin,ray.direction,light,1.5);
 let env=mix(vec3f(.018,.034,.032),vec3f(.26,.31,.34),smoothstep(.03,.86,ray.direction.y));
 let landing=ray.origin+ray.direction*hit.w;
 let stoneNoise=rock(landing*144.)+.37*rock(landing*497.);
 let shaded=hit.rgb*(.09+.51*stoneNoise)*(.48+.52*sun(landing));
 let background=select(env*.71,shaded,hit.w>0.);
 let absorption=exp(-vec3f(21.,12.,9.)*ray.path);
 let transmission=mix(vec3f(.009,.022,.024),background,absorption);
 let moving=p-velocity*(.004+.0015*sin(15.*cam.t));
 let speck=rock(moving*vec3f(1480.,920.,1210.));
 let eddy=noise(vec2f(422.*p.x+158.*p.z,77.*p.y+cam.t*17.));
 let churn=smoothstep(.36,.88,.42*streak+.23*grain+.35*eddy);
 let bubbles=smoothstep(.47,.76,speck)*(.14+.86*churn);
 let froth=clamp(.13*churn+.255*bubbles+.12*smoothstep(.014,.042,ray.path)*grain,0.,.6);
 let scatter=vec3f(.61,.68,.66)*froth*(.52+.51*key);
 let bright=vec3f(1.,.96,.86)*(.042*sky*sky+.21*highlight*(.28+grain)+.044*fresnel)*(.59+.41*key);
 let color=select(vec3f(.025,.036,.037),transmission,ray.escaped)*(1.-froth)+scatter+bright;
 let original=textureLoad(behind,vec2i(v.clip.xy),0).rgb;
 return vec4f(mix(original,mix(vec3f(.049,.075,.079)+bright,color,cam.optics),smoothstep(.142,.165,p.y)),1.);
}
@fragment fn grade(@builtin(position) p:vec4f)->@location(0) vec4f{
 let uv=p.xy/cam.size;
 let vignette=1.-.39*dot(uv-.5,uv-.5);
 let c=max(textureLoad(image,vec2i(p.xy),0).rgb,vec3f(0.))*1.37*vignette;
 let mapped=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
 let grey=dot(mapped,vec3f(.24,.65,.11));
 return vec4f(pow(mix(vec3f(grey),mapped,.86),vec3f(.4545))*vec3f(1.,.99,.968),1.);
}



struct Mist { @builtin(position) clip:vec4f,@location(0) uv:vec2f,@location(1) tint:vec2f }
@vertex fn mist(@location(0) pos:vec4f,@location(1) velocity:vec4f,@builtin(vertex_index) i:u32)->Mist{
 let uv=array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1))[i];
 let view=normalize(cam.eye-pos.xyz);
 let side=normalize(cross(view,velocity.xyz+vec3f(.00001,0.,0.)));
 let up=cross(side,view);
 let width=.64*pos.w;
 let stretch=width+.00115*length(velocity.xyz);
 let p=pos.xyz+side*width*uv.x+up*stretch*uv.y;
 return Mist(cam.vp*vec4f(p,1.),uv,vec2f(velocity.w,smoothstep(.142,.147,pos.y)));
}
@fragment fn droplet(v:Mist)->@location(0) vec4f{
 let rr=dot(v.uv,v.uv);
 let glint=exp(-15.*dot(v.uv-vec2f(-.18,.31),v.uv-vec2f(-.18,.31)));
 let bright=.07+.18*v.tint.x+.96*glint+.32*rr;
 return vec4f(vec3f(.94,.99,1.)*bright,(1.-smoothstep(.27,1.,rr))*(.29+.39*glint+.18*rr)*v.tint.y);
}
@fragment fn dewColor(v:Out)->@location(0) vec4f{
 let view=normalize(cam.eye-v.pos.xyz);
 let n=normalize(v.n.xyz);
 let backing=textureLoad(behind,vec2i(clamp(v.clip.xy+n.xy*vec2f(1.8,-1.8),vec2f(0.),cam.size-1.)),0).rgb;
 let reflected=reflect(-view,n);
 let sheen=pow(sat(dot(reflected,normalize(vec3f(-.36,.77,.46)))),12.);
 let rim=pow(1.-sat(dot(n,view)),3.);
 let sky=smoothstep(-.08,.96,reflected.y);
 let tint=backing*(.68+.28*sky)+vec3f(.05,.072,.08)*sky;
 return vec4f(tint+vec3f(.94,.95,.91)*(1.22*sheen+.13*rim),1.);
}
