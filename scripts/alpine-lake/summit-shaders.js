import { HEIGHT_HAZE_GLSL } from '../../src/height-haze.js';
import { EDDY_PAIRS } from '../../src/launch-wake.js';
import { compileProgram, fullscreenVertex } from '../../src/gl-program.js';
import { SUMMIT_LIGHTING, SUMMIT_MATERIAL_PBR } from './summit-lighting.js';

export function summitPrograms(gl) {
  const header = `#version 300 es
precision highp float;
uniform mat4 vp,inv,model;
uniform sampler2D rock,pebbles,timber,rockNormal,waveMap,occlusion,skyOcclusion,terrainNormalMap;
uniform mat4 lightSpace;
uniform float origin;
uniform sampler2D localShadow;
uniform mat4 localLight;

uniform vec3 stern;
uniform vec3 eye,sun;
uniform float time,dusk,mirror,debugFillScale,debugShadowFloor,exposure,reflectionEncoded;
uniform float rockDecodeSrgb,pebblesDecodeSrgb,timberDecodeSrgb,enableDirSky,enableSkyOcc,enableSmoothTerrain,enablePbrMaterials;
uniform int debugMode;
`;
  const shared =
    header +
    `
out vec4 result;
${HEIGHT_HAZE_GLSL}
float hash(vec2 p){
 vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
 q+=dot(q,q.yzx+33.33);
 return fract((q.x+q.y)*q.z);
}
float n(vec2 p){
 vec2 i=floor(p),u=fract(p);
 u=u*u*(3.-2.*u);
 return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+1.),u.x),u.y);
}
float fb(vec2 p){
 float v=0.;
 for(int i=0;i<6;i++){v+=n(p)*exp2(-float(i)-1.);p=mat2(1.67,1.24,-1.24,1.67)*p;}
 return v;
}
vec3 srgbToLinear(vec3 s){
 vec3 c=max(s,vec3(0.));
 return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(vec3(.04045),c));
}
vec3 linearToSrgb(vec3 l){
 vec3 c=max(l,vec3(0.));
 return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(vec3(.0031308),c));
}
vec3 toLin22(vec3 v){return pow(max(v,vec3(0.)),vec3(2.2));}
vec4 encodeRGBM(vec3 linearColor){
 vec3 scaled=max(linearColor,vec3(0.))/${SUMMIT_LIGHTING.rgbmMaxRange}.;
 float maxChannel=max(max(scaled.r,scaled.g),max(scaled.b,1e-6));
 float m=clamp(ceil(maxChannel*255.)/255.,1./255.,1.);
 return vec4(clamp(scaled/m,0.,1.),m);
}
vec3 decodeRGBM(vec4 rgbm){
 return rgbm.rgb*(rgbm.a*${SUMMIT_LIGHTING.rgbmMaxRange}.);
}
vec4 encodeReflection(vec3 linearRadiance){
 return reflectionEncoded>.5?encodeRGBM(linearRadiance):vec4(max(linearRadiance,vec3(0.)),1.);
}
vec3 decodeReflection(vec4 sampleValue){
 return reflectionEncoded>.5?decodeRGBM(sampleValue):max(sampleValue.rgb,vec3(0.));
}
vec3 toneMapACES(vec3 linearRadiance){
 vec3 x=max(linearRadiance,vec3(0.));
 return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);
}
vec3 displayColor(vec3 linearRadiance){
 return linearToSrgb(toneMapACES(linearRadiance*exposure));
}
vec3 horizon(){return mix(srgbToLinear(vec3(.789,.878,.979)),vec3(.86,.42,.24),dusk);}
vec3 glow(vec3 d){
 float a=length(d-sun);
 return mix(srgbToLinear(vec3(1.,.94,.79)),vec3(.96,.42,.14),dusk)*(.28*exp(-4.*a)+.95*exp(-17.*a));
}
float hullVisibility(vec3 p){
 vec3 uv=(localLight*vec4(p,1.)).xyz*.5+.5;
 if(any(greaterThan(abs(uv-.5),vec3(.497))))return 1.;
 float a=0.;
 for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++){
  float depth=texture(localShadow,uv.xy+vec2(i,j)/1536.).r;
  a+=smoothstep(-.0008,0.,depth+.00064-uv.z);
 }
 return a/9.;
}
float shade(vec3 p){
 vec3 uv=(lightSpace*vec4(p,1.)).xyz*.5+.5;
 if(any(greaterThan(abs(uv.xy-.5),vec2(.498))))return 1.;
 float visibility=0.;
 for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
  float depth=texture(occlusion,uv.xy+vec2(i,j)/4096.).r;
  visibility+=smoothstep(-.0008,.0001,depth-uv.z+.00068);
 }
 return visibility/9.;
}
vec3 waveAt(vec2 point){
 vec2 uv=vec2(128.5,origin+.5)+point/.08;
 vec3 field=(texture(waveMap,clamp(uv/vec2(256,768),.001,.999)).rgb*255.-128.)/127.;
 return field*(1.-smoothstep(7.,9.5,abs(point.x)))*smoothstep(-7.,-5.,point.y)*(1.-smoothstep(14.,19.,point.y));
}
vec3 sky(vec3 d){
 vec3 c=mix(horizon(),mix(srgbToLinear(vec3(.086,.239,.479)),srgbToLinear(vec3(.255,.147,.482)),dusk),smoothstep(.0,.65,d.y));
 vec2 p=d.xz/max(.03,d.y)*1.1+time*.009;
 float f=fb(p*vec2(.736,1.35)+.69*fb(p*2.));
 c=mix(c,mix(srgbToLinear(vec3(.99,.98,.96)),vec3(.92,.52,.35),dusk),smoothstep(.47,.82,f)*.48);
 return (c+glow(d))*mix(.92,.92,dusk)+vec3(6.2,4.7,2.9)*(1.-smoothstep(.009,.012,length(d-sun)));
}
vec3 schlickF(vec3 f0,float cosTheta){
 return f0+(vec3(1.)-f0)*pow(clamp(1.-cosTheta,0.,1.),5.);
}
vec3 boatEnv(vec3 r,float rough,vec3 sunHoriz){
 float az=atan(r.x,r.z);
 float bank=pow(clamp(abs(r.x),0.,1.),.85);
 float ridgeH=mix(.10,.38,bank)+.065*sin(az*3.+.4)+.038*sin(az*7.-1.2)+.018*sin(az*17.);
 float forestH=min(ridgeH,mix(.04,.24,bank)+.032*sin(az*11.+2.)+.015*sin(az*29.));
 float sunAlign=.5+.5*dot(normalize(vec3(r.x,0.,r.z)+vec3(1e-5)),sunHoriz);
 vec3 lakeCol=mix(srgbToLinear(vec3(.18,.31,.35)),srgbToLinear(vec3(.42,.55,.60)),smoothstep(-.55,0.,r.y))*mix(1.,.28,dusk);
 vec3 treeBase=srgbToLinear(vec3(.15,.22,.14))*(.65+.55*sunAlign)*mix(1.,.26,dusk);
 vec3 peakRock=mix(srgbToLinear(vec3(.28,.33,.40)),srgbToLinear(vec3(.56,.53,.50)),sunAlign)*mix(1.,.35,dusk);
 vec3 aboveSky=sky(normalize(vec3(r.x,max(r.y,.015),r.z)));
 vec3 skySoft=mix(horizon(),srgbToLinear(vec3(.24,.40,.62)),.40)*mix(1.,.38,dusk);
 aboveSky=mix(aboveSky,skySoft,smoothstep(.04,.35,rough));
 float edge=max(.025,rough*.45);
 vec3 landBand=mix(treeBase,peakRock,smoothstep(forestH-edge,forestH+edge,r.y));
 vec3 horizonMix=mix(lakeCol,landBand,smoothstep(-edge*.5,edge*.5,r.y));
 vec3 env=mix(horizonMix,aboveSky,smoothstep(ridgeH-edge,ridgeH+edge,r.y));
 return mix(env,skySoft,smoothstep(.06,.30,rough)*.28);
}
vec3 ggxSunSpec(vec3 normal,vec3 viewDir,vec3 lightDir,vec3 f0,float rough){
 float alpha=clamp(rough*rough,.004,.98);
 float a2=alpha*alpha;
 vec3 halfVec=normalize(lightDir+viewDir);
 float nDotH=clamp(dot(normal,halfVec),0.,1.);
 float nDotV=clamp(dot(normal,viewDir),.005,1.);
 float nDotL=clamp(dot(normal,lightDir),0.,1.);
 float denom=nDotH*nDotH*(a2-1.)+1.;
 float dist=a2/(3.14159265*denom*denom+1e-5);
 float k=(alpha+1.);
 float k2=k*k*.125;
 float vis=1./(4.*(nDotV*(1.-k2)+k2)*(nDotL*(1.-k2)+k2)+1e-4);
 vec3 fresnelTerm=schlickF(f0,clamp(dot(halfVec,viewDir),0.,1.));
 return min(vec3(10.),dist*vis*3.14159265*fresnelTerm*nDotL);
}
`;
  const solid = compileProgram(
    gl,
    header +
      `
layout(location=0) in vec3 pos;
layout(location=1) in vec3 tint;
out vec3 p,local;flat out vec3 col;
void main(){
 p=(model*vec4(pos,1)).xyz;
 col=tint; local=pos;
 gl_Position=vp*vec4(p.x,p.y*mirror,p.z,1);
}`,
    shared +
      `
in vec3 p,local;flat in vec3 col;
void main(){
 if(mirror>0. && (debugMode==5||debugMode==6))discard;
 vec3 normal=normalize(cross(dFdx(p),dFdy(p)));
 if(p.y<-.01)discard;
 vec3 ray=p-eye*vec3(1,mirror,1);
 vec3 d=normalize(ray);
 if(dot(normal,d)>0.)normal=-normal;
 if(enableSmoothTerrain>.5 && col.x< -.5 && col.x> -1.5){
  vec2 terrainUv=clamp((p.xz-vec2(-197.6,-243.2))/vec2(395.2,300.2),.001,.999);
  vec3 smoothNormal=normalize(texture(terrainNormalMap,terrainUv).rgb*2.-1.);
  if(dot(smoothNormal,d)>0.)smoothNormal=-smoothNormal;
  float crease=smoothstep(.84,.96,dot(normal,smoothNormal))*smoothstep(.22,.55,abs(smoothNormal.y));
  normal=normalize(mix(normal,smoothNormal,crease));
 }
 vec3 c=col.x>=0.?srgbToLinear(col):col;
 float shadow=shade(p)*hullVisibility(p);
 float key=max(0.,dot(normal,sun));
 float facing=1.-clamp(abs(dot(normal,d)),.0,1.);
 vec3 reflection=reflect(d,normal);
 float shine=pow(max(0.,dot(reflection,sun)),104.);
 float rockCrevice=1.;
 float matRough=.75;
 vec3 matF0=vec3(.03);
 float envWeight=0.;
 vec3 sssGlow=vec3(0.);
 float clothSheen=0.;
 float alphaOut=col.x== -5.?.49:1.;
 bool isBoatGeo=length(p-local)>.25 || col.x< -2.5 || col.x<= -7.;
 bool cliff=col.x<-.5 && col.x> -2.5;
 if(cliff){
   vec2 uv=abs(normal.y)>.67?p.xz:abs(normal.z)>.55?p.xy:p.zy;
   float scale=col.x< -1.5?.184:.022;
   uv+=vec2(p.y*.27,-.08*p.x);
   vec2 plane=vec2((p.x+p.z*.61),p.y*.72+p.x*.15);
   vec2 shift=vec2(fb(plane*.145),fb(plane*.062+5.12))*.71;
   vec3 strata=texture(rock,plane*vec2(.078,.15)+shift+vec2(.18*fb(plane*.37),.16*fb(plane*.24)),-.63).rgb;
   vec3 grain=texture(rock,uv*scale+shift*.26,-.76).rgb;
   if(rockDecodeSrgb>.5){strata=srgbToLinear(strata);grain=srgbToLinear(grain);}
   vec3 detail=texture(rockNormal,uv*scale+shift*.26,-.68).xyz*2.-1.;
   vec3 tangent=abs(normal.y)>.67||abs(normal.z)>.55?vec3(1,0,0):vec3(0,0,1);
   vec3 bitangent=abs(normal.y)>.67?vec3(0,0,1):vec3(0,1,0);
   vec3 bump=normalize(normal+(detail.x*tangent+detail.y*bitangent)*.68);
   key=max(0.,dot(bump,sun));
   float ridge=fb(vec2(p.x+p.z*.38,p.y*.4)*.48);
   float rockiness=n(p.xz*.44+p.y*.17);
   if(debugMode==7){
    c=vec3(.42);
    key=max(0.,dot(normal,sun));
    rockCrevice=1.;
   }else{
    c=mix(srgbToLinear(vec3(.24,.255,.276)),srgbToLinear(vec3(.65,.637,.62)),ridge)*(.34+grain*2.35);
    float cracks=fb(uv*vec2(1.12,.22)+grain.r*.7);
    rockCrevice=.35+.65*clamp(cracks*.75+strata.g*.95,0.,1.);
    c*=.18+.18*rockiness+.52*cracks+2.1*strata.g+.035*sin(p.y*3.7+ridge*6.+p.x*.53+sin(p.z*.34)*1.3);
    if(col.x> -1.5){
     float meadow=smoothstep(.38,.8,normal.y)*smoothstep(.18,2.,p.y)*(1.-smoothstep(7.,19.,p.y));
     c=mix(c,srgbToLinear(vec3(.115,.169,.081))*(.55+2.6*grain.g),meadow);
     float snow=smoothstep(33.,48.,p.y+13.*ridge-10.*pow(grain.g,.45))*smoothstep(.14,.66,bump.y+.26*ridge);
     c=mix(c,srgbToLinear(vec3(.641,.737,.824))*(.90+.45*grain.g),snow);
    }
    c*=.61+.39*smoothstep(.0,.61,p.y);
   }
 }else if(col.x== -7.){
   vec2 skinUV=local.xy+vec2(.37,-.46)*local.z;
   float flush=n(skinUV*42.);
   float pores=n(skinUV*423.);
   c=mix(srgbToLinear(vec3(.59,.286,.188)),srgbToLinear(vec3(.764,.47,.31)),flush)*(.95+.1*pores);
   float jaw=smoothstep(1.013,1.041,local.y)*(1.-smoothstep(1.064,1.103,local.y));
   float beard=jaw*smoothstep(.23,.31,-local.z);
   c=mix(c,c*srgbToLinear(vec3(.54,.66,.76)),beard*(.29+.6*pores));
   if(enablePbrMaterials>.5){
    key=max(0.,(dot(normal,sun)+.34)/1.34);
    float termBand=exp(-pow((dot(normal,sun)+.05)/.28,2.));
    sssGlow=vec3(.11,.028,.008)*termBand*(.35+.65*shadow)+vec3(.07,.015,.005)*pow(max(dot(d,sun),0.),3.)*facing;
    matRough=${SUMMIT_MATERIAL_PBR.skinRoughness};
    matF0=vec3(${SUMMIT_MATERIAL_PBR.skinF0});
   }else{
    key=max(0.,(dot(normal,sun)+.36)/1.36);
    float backlight=pow(max(dot(d,sun),0.),3.);
    c+=vec3(.075,.012,.004)*backlight*facing+vec3(.04,.028,.018)*shine*shadow;
   }
 }else if(col.x<= -8.){
   vec2 stitch=vec2(local.x+.53*local.z,local.y-.37*local.z);
   vec2 yarn=stitch*1350.;
   vec2 footprint=fwidth(yarn);
   float weave=sin(yarn.x)*sin(yarn.y)*(1.-smoothstep(1.,3.,max(footprint.x,footprint.y)));
   float fold=sin(148.*stitch.y+6.*n(stitch*32.)+13.*local.x);
   float nap=n(stitch*300.);
   bool sleeve=col.x== -8.;
   c=srgbToLinear(sleeve?vec3(.097,.196,.282):col.x== -9.?vec3(.756,.207,.055):vec3(.613,.13,.042));
   c*=.91+.18*nap+.064*weave+(sleeve?.089:.046)*fold;
   if(enablePbrMaterials>.5){
    if(col.x== -9.){matRough=${SUMMIT_MATERIAL_PBR.vestRoughness};matF0=vec3(${SUMMIT_MATERIAL_PBR.vestF0});clothSheen=.24;}
    else{matRough=${SUMMIT_MATERIAL_PBR.fabricRoughness};matF0=vec3(${SUMMIT_MATERIAL_PBR.fabricF0});clothSheen=.52;}
   }else{
    c+=vec3(.028,.024,.019)*pow(facing,3.)*(.58+.69*nap);
    if(col.x== -9.)c+=vec3(.08,.045,.02)*shine*shadow;
   }
 }else if(col.x< -2.5){
   vec2 uv=abs(normal.z)>.62?local.yx:vec2(abs(normal.y)>.6?local.x:local.y,local.z);
   if(enablePbrMaterials>.5){
    if(col.x== -4.){
     matRough=${SUMMIT_MATERIAL_PBR.chromeRoughness};
     matF0=vec3(${SUMMIT_MATERIAL_PBR.chromeF0.join(',')});
     envWeight=1.;
     c=vec3(.02);
    }else if(col.x== -5.){
     matRough=${SUMMIT_MATERIAL_PBR.glassRoughness};
     matF0=vec3(${SUMMIT_MATERIAL_PBR.glassF0});
     envWeight=1.;
     c=srgbToLinear(vec3(.06,.17,.21));
     alphaOut=mix(.36,.88,schlickF(matF0,clamp(dot(normal,-d),0.,1.)).r);
    }else{
     float plank=fract(uv.x*(col.x== -6.?8.:13.));
     float grain=texture(timber,uv*vec2(.59,.25)).r;
     if(timberDecodeSrgb>.5)grain=srgbToLinear(vec3(grain)).r;
     c=srgbToLinear(vec3(.505,.153,.049));
     c=mix(c,vec3(.14,.028,.007),.65)*(.55+grain*2.2)*(.91+.15*hash(vec2(floor(uv.x*9.),2.)));
     if(col.x== -6.)c=mix(c,srgbToLinear(vec3(.765,.56,.307)),1.-smoothstep(.004,.03+fwidth(plank)*.22,abs(plank-.5)));
     else c*=.78+.22*smoothstep(.0,.07,plank);
     c*=.78+.22*smoothstep(.0,.28,abs(local.z-1.16));
     matRough=${SUMMIT_MATERIAL_PBR.mahoganyRoughness};
     matF0=vec3(${SUMMIT_MATERIAL_PBR.mahoganyF0});
     envWeight=.92;
     c*=1.-.35*schlickF(matF0,clamp(dot(normal,-d),0.,1.)).r;
    }
   }else{
    vec3 reflected=mix(srgbToLinear(vec3(.094,.168,.181)),sky(reflection),smoothstep(-.3,.48,reflection.y));
    float fresnel=.072+.65*pow(facing,3.);
    if(col.x== -4.){
     c=reflected*.82+vec3(.035)+shine*vec3(1.6);
    }else if(col.x== -5.){
     c=mix(srgbToLinear(vec3(.122,.344,.395)),reflected,.39+.35*facing);
    }else{
     float plank=fract(uv.x*(col.x== -6.?8.:13.));
     float grain=texture(timber,uv*vec2(.59,.25)).r;
     if(timberDecodeSrgb>.5)grain=srgbToLinear(vec3(grain)).r;
     c=srgbToLinear(vec3(.505,.153,.049));
     c=mix(c,vec3(.14,.028,.007),.65)*(.55+grain*2.2)*(.91+.15*hash(vec2(floor(uv.x*9.),2.)));
     if(col.x== -6.)c=mix(c,srgbToLinear(vec3(.765,.56,.307)),1.-smoothstep(.004,.03+fwidth(plank)*.22,abs(plank-.5)));
     else c*=.78+.22*smoothstep(.0,.07,plank);
     c=mix(c,reflected*.85,fresnel)+shine*vec3(.95);
     c*=.68+.32*smoothstep(.0,.28,abs(local.z-1.16));
    }
   }
 }else if(col.g>col.r&&col.b<col.g&&col.g<.49){
   float leafLight=max(0.,dot(-normal,sun));
   key=.12+.72*key+.36*leafLight;
   c*=mix(vec3(.52,.68,.84),vec3(1.38,1.25,.58),n(p.xz*2.7+p.y));
   c+=vec3(.018,.032,.004)*leafLight*shadow;
   c*=.71+.86*n(p.xz*.31+p.y*.32);
   c*=.67+.64*smoothstep(.2,.7,n(p.xy*6.3+p.z*3.5));
 }else{
   c*=.80+.184*n((local.xy+local.z*.6)*185.);
   if(col.g>.59&&abs(local.x)<.82){
    c*=.87+.13*smoothstep(.01,.08,abs(local.y-.70));
    if(enablePbrMaterials>.5 && isBoatGeo){matRough=${SUMMIT_MATERIAL_PBR.leatherRoughness};matF0=vec3(${SUMMIT_MATERIAL_PBR.leatherF0});}
    else c+=.02*pow(facing,3.);
   }else if(enablePbrMaterials>.5 && isBoatGeo){
    if(max(col.r,max(col.g,col.b))<.26){matRough=${SUMMIT_MATERIAL_PBR.rubberRoughness};matF0=vec3(${SUMMIT_MATERIAL_PBR.rubberF0});}
    else{matRough=.54;matF0=vec3(.035);}
   }
   if(col.r>.73&&col.g<.35)c*=.89+.145*n(local.xy*39.+local.z*14.);
   c*=.72+.28*smoothstep(.33,.85,local.y);
 }
 float up=.5+.5*normal.y;
 float shadowFloor=enableSkyOcc>.5?mix(.94,.92,dusk):mix(debugShadowFloor,.85,dusk);
 float fillScale=mix(debugFillScale,1.,dusk);
 vec3 fill;
 if(enableDirSky>.5){
  vec3 sunHoriz=normalize(vec3(sun.x,0.,sun.z));
  vec3 normHoriz=normalize(vec3(normal.x,0.,normal.z)+vec3(1e-5));
  float sunSide=.5+.5*dot(normHoriz,sunHoriz);
  vec3 skyCool=mix(vec3(.22,.40,.72),vec3(.34,.22,.44),dusk);
  vec3 skyWarm=mix(vec3(.52,.50,.46),vec3(.60,.33,.20),dusk);
  vec3 skyAmbient=mix(skyCool,skyWarm,sunSide);
  float lakeWeight=(1.-smoothstep(14.,40.,abs(p.x)))*(1.-smoothstep(.5,14.,p.y));
  vec3 inlandBounce=mix(vec3(.11,.12,.10),vec3(.05,.04,.04),dusk);
  vec3 lakeBounce=mix(vec3(.04,.16,.17),vec3(.09,.06,.04),dusk);
  vec3 groundBounce=mix(inlandBounce,lakeBounce,lakeWeight);
  fill=mix(groundBounce,skyAmbient,clamp(.30+.70*up,0.,1.))*mix(shadowFloor,1.,shadow)*(fillScale*fillScale)*mix(.88,.84,dusk);
 }else{
  fill=mix(toLin22(vec3(.488,.535,.515)),toLin22(vec3(.68,.77,.88)),up)*mix(shadowFloor,1.,shadow)*(fillScale*fillScale)*mix(.80,.78,dusk);
  fill*=mix(vec3(1),toLin22(vec3(.77,.62,.78)),dusk);
 }
 float launchOcc=1.;
 if(enableSkyOcc>.5){
  vec3 occData=texture(skyOcclusion,clamp((p.xz-vec2(-197.6,-243.2))/vec2(395.2,300.2),.002,.998)).rgb;
  float valleySkyVis=mix(.58,1.,occData.r);
  float creviceOcc=mix(.62,1.,occData.g);
  float groundY=occData.b*36.-4.;
  bool isLaunch=length(p-local)>.25;
  float contactAO=1.;
  if(isLaunch){
   float inCockpit=(1.-smoothstep(.76,.88,abs(local.x)))*smoothstep(-.9,-.7,local.z)*(1.-smoothstep(1.25,1.45,local.z));
   float floorAO=mix(1.,mix(.48,1.,smoothstep(.24,.58,local.y)),inCockpit);
   float seatCreaseRear=exp(-pow((local.z-1.07)/.12,2.)-pow((local.y-.39)/.13,2.));
   float seatCreaseFront=exp(-pow((local.z-.005)/.12,2.)-pow((local.y-.39)/.13,2.));
   float seatAO=1.-.42*max(seatCreaseRear,seatCreaseFront)*(1.-smoothstep(.75,.86,abs(local.x)));
   float wheelCrevice=exp(-dot(local-vec3(.375,.69,-.60),local-vec3(.375,.69,-.60))/.04);
   float dashRecess=exp(-pow((local.z+.75)/.15,2.)-pow((local.y-.54)/.15,2.))*(1.-smoothstep(.72,.85,abs(local.x)));
   float wheelAO=1.-.34*max(wheelCrevice,dashRecess);
   contactAO=mix(floorAO*seatAO*wheelAO,1.,smoothstep(.96,1.06,local.y));
   launchOcc=contactAO;
  }else if(cliff){
   contactAO=creviceOcc*mix(.80,1.,rockCrevice);
  }else{
   float aboveGround=max(0.,p.y-groundY);
   bool isFoliage=col.g>col.r && col.b<col.g && col.g<.49;
   contactAO=isFoliage?mix(.76,1.,smoothstep(0.,1.2,aboveGround)):mix(.54,1.,smoothstep(0.,1.4,aboveGround));
  }
  fill*=isLaunch?contactAO:(valleySkyVis*contactAO);
 }
 vec3 warm=mix(vec3(2.35,1.85,1.15),vec3(2.75,.52,.10),dusk);
 if(debugMode==3 && mirror>0.){result=vec4(shadow,0.,0.,1.);return;}
 if(debugMode==4 && mirror>0.){result=vec4(vec3(shadow),1.);return;}
 vec3 directTerm=warm*key*shadow;
 if(enablePbrMaterials>.5){
  if(debugMode==1)c*=directTerm;
  else if(debugMode==2)c*=fill;
  else c*=fill+directTerm;
  if(debugMode!=2 && (isBoatGeo || col.x< -2.5 || col.x<= -7.)){
   vec3 sunSpec=warm*shadow*ggxSunSpec(normal,-d,sun,matF0,matRough);
   float glassVisScale=col.x== -5.?.65:1.;
   c+=sunSpec*glassVisScale+sssGlow*mix(vec3(.95),vec3(.48,.22,.14),dusk);
  }
  if(debugMode!=1){
   if(envWeight>0.){
    vec3 sunHoriz=normalize(vec3(sun.x,0.,sun.z)+vec3(1e-5));
    vec3 envCol=boatEnv(reflection,matRough,sunHoriz);
    vec3 envF=schlickF(matF0,clamp(dot(normal,-d),0.,1.));
    float occGain=col.x== -4.?mix(.65,1.,launchOcc)*mix(.78,1.,shadow):mix(.48,1.,launchOcc)*mix(.74,1.,shadow);
    c+=envCol*envF*envWeight*occGain;
    if(col.x== -4.)c+=fill*vec3(.12,.13,.14)*envF;
   }
   if(clothSheen>0.){
    c+=fill*vec3(.06,.055,.05)*clothSheen*pow(facing,3.);
   }
  }
 }else if(col.x!= -4. && col.x!= -5.){
  if(debugMode==1)c*=directTerm;
  else if(debugMode==2)c*=fill;
  else c*=fill+directTerm;
 }
 if(col.g>col.r&&col.b<col.g&&col.g<.49 && debugMode!=2){
   float transmission=pow(max(dot(d,sun),0.),5.);
   c+=vec3(.075,.075,.014)*transmission*shadow*(.25+.75*n(p.xy*10.+p.z));
 }
 float path=hazePath(length(ray),eye.y,max(p.y,0.),.148,mirror<0.);
 float mist=1.-exp(-length(ray)*.00105-path*.00414);
 vec3 air=mix(vec3(.12,.22,.37),vec3(.36,.16,.13),dusk);
 float direct=0.;
 for(int stepIndex=0;stepIndex<12;stepIndex++){
   vec3 at=p-ray*((float(stepIndex)+.5)/12.);
   at.y=abs(at.y);
   vec3 uv=(lightSpace*vec4(at,1.)).xyz*.5+.5;
   direct+=(any(greaterThan(abs(uv-.5),vec3(.499)))?1.:smoothstep(-.0008,.0001,texture(occlusion,uv.xy).r-uv.z+.00065))/12.;
 }
 float forward=pow(max(0.,dot(d,sun)),10.);
 air+=mix(vec3(.075,.050,.022),vec3(.24,.065,.010),dusk)*forward*(.12+direct);
 if(debugMode!=1 && debugMode!=2)c=mix(c,air,mist)+glow(d)*mist*mix(.14,.18,dusk);
 if(mirror<0.){
  result=encodeReflection(c);
  return;
 }
 result=vec4(displayColor(c),alphaOut);
}`,
  );
  const water = compileProgram(
    gl,
    fullscreenVertex,
    shared +
      `
in vec2 textureCoordinate;
uniform sampler2D reflection,lakeDepth;
uniform vec4 waves[26],wake[32];
uniform vec4 eddies[${EDDY_PAIRS * 2}];
vec2 foamSource(vec2 point,out vec2 slope){
 slope=vec2(0.);
 vec2 offset=vec2(0.);
 if(abs(point.x)>4. || point.y<-.25 || point.y>19.)return point;
 for(int i=0;i<${EDDY_PAIRS * 2};i++){
  vec4 core=eddies[i];
  vec2 delta=point-core.xy;
  float radiusSquared=dot(delta,delta)/(core.z*core.z);
  if(radiusSquared>5.)continue;
  float weight=exp(-radiusSquared)*(1.-smoothstep(3.,5.,radiusSquared));
  float turn=core.w*weight;
  offset+=(mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*delta-delta);
  slope+=delta/core.z*(abs(turn)*.053);
 }
 return point+offset;
}
void main(){
 vec2 uv=textureCoordinate;
 if(debugMode==5 && mirror>0.){
  gl_FragDepth=0.;
  float stepIndex=floor(clamp(uv.x,0.,.9999)*16.);
  float linearVal=stepIndex<.5?0.:.015*pow(1.45,stepIndex-1.);
  result=vec4(displayColor(vec3(linearVal)),1.);
  return;
 }
 if(debugMode==6 && mirror>0.){
  gl_FragDepth=0.;
  vec3 reflRaw=decodeReflection(texture(reflection,vec2(uv.x,1.-uv.y)));
  result=vec4(displayColor(reflRaw),1.);
  return;
 }
 vec4 world=inv*vec4(uv*2.-1.,.5,1);
 vec3 d=normalize(world.xyz/world.w-eye);
 gl_FragDepth=1.;
 if(mirror<0.||d.y>=-.001){
  vec3 ray=d*vec3(1,mirror,1);
  if(mirror<0.){
   result=encodeReflection(sky(ray));
   return;
  }
  result=debugMode==3?vec4(0.,1.,0.,1.):vec4(displayColor(sky(ray)),1.);
  return;
 }
 float distanceToWater=-eye.y/d.y;
 vec3 p=eye+d*distanceToWater;
 float steep=smoothstep(.08,.34,-d.y);
 if(steep>0.){
  for(int stepIndex=0;stepIndex<3;stepIndex++){
   float level=0.;
   for(int j=0;j<26;j++){
    vec4 wave=waves[j];
    level+=wave.z*cos(dot(p.xz,wave.xy)+wave.w);
   }
   level+=waveAt(p.xz-stern.xz).r*.29;
   p=eye+d*((level*steep*.69-eye.y)/d.y);
  }
 }
 vec4 clip=vp*vec4(p,1);
 gl_FragDepth=clip.z/clip.w*.5+.5;
 vec2 a=p.xz;
 vec2 grad=vec2(0);
 for(int i=0;i<26;i++){
  vec4 w=waves[i];
  grad-=w.xy*w.z*sin(dot(a,w.xy)+w.w);
 }
 vec2 b=a-stern.xz;
 float z=b.y;
 float sampleIndex=clamp(z*32./18.,0.,31.);
 int first=int(sampleIndex);
 vec4 trail=mix(wake[first],wake[min(first+1,31)],fract(sampleIndex));
 float x=abs(a.x-trail.x);
 float f=fb(a*2.+vec2(time*.5,-time*.9));
 float billow=fb(a*vec2(6.,3.)-time*.74);
 float depth=texture(lakeDepth,(a/.76+vec2(260.5,320.5))/vec2(521,396)).r*9.11;
 float wind=smoothstep(.26,.73,fb(a*vec2(.032,.105)+time*.025));
 grad*=.59+.77*wind; grad+=waveAt(b).gb*1.18;
 float age=max(z,0.);
 float r=x-trail.w-.082*age-(f-.5)*(.34+.08*age);
 float fade=smoothstep(-1.,.4,z)*(1.-smoothstep(10.,18.,age));
 float band=exp(-abs(r)*3.6)*fade;
 vec2 eddySlope;
 vec2 source=foamSource(b+vec2(f-.5,billow-.5)*.38,eddySlope);
 vec2 advected=source+stern.xz;
 grad+=eddySlope*fade;
 float swirl=fb(advected*vec2(2.2,1.68)+vec2(.13*time,-time*.36));
 float jet=abs(source.x)+.69*(swirl-.5)+.22*(billow-.5);
 float bubbles=fb(advected*vec2(5.,3.7)+.37*swirl-time*.31);
 float churn=exp(-jet*jet/(.29+.124*age))*smoothstep(-.35,.48,z)*exp(-age*.18);
 float lace=smoothstep(.37,.76,.59*swirl+.51*bubbles+.23*n(20.*advected-time));
 float foam=(band*(.27+.65*trail.z)+churn*(.63+swirl))*lace*(.38+.55*n(advected*36.-time)+.51*n(a*23.+time));
 float crest=sin(10.*r-age*.72)*exp(-abs(r)*1.28)*fade;
 grad+=vec2(sign(b.x),-.26)*(.083*crest+.08*band);
 vec2 micro=vec2(f-.5,billow-.5);
 grad+=micro*(.13+.92*band+.9*churn)*exp(-distanceToWater*.021);
 float bow=exp(-abs(x-.26*(z+4.8)-.43-(f-.5)*.45)*8.)*smoothstep(-4.7,-3.,z)*(1.-smoothstep(-2.,3.,z));
 foam+=bow*smoothstep(.28,.69,billow+.3*f)*1.05;
 grad.x+=.22*bow*sign(b.x);
 grad*=.67*smoothstep(.0,.061,-d.y);
 vec2 ripple=a*vec2(3.,13.)+time*vec2(.7,1.48);
 grad+=vec2(n(ripple),n(ripple+31.))*.052*exp(-distanceToWater*.044)-.026*exp(-distanceToWater*.044);
 vec3 norm=normalize(vec3(-grad.x,1.,-grad.y));
 vec3 refl=reflect(d,norm);
 vec2 offset=vec2(-grad.x,grad.y)*vec2(.245,.438)*smoothstep(0.,.13,-d.y);
 vec2 coord=clamp(uv+offset,.002,.998);
 vec3 c=decodeReflection(textureLod(reflection,coord,0.37+1.77*smoothstep(7.,49.,distanceToWater)));

 vec3 transmitted=refract(d,norm,.751);
 float path=depth/max(.1,-transmitted.y);
 vec2 hit=a+transmitted.xz*path;
 float direct=shade(p)*hullVisibility(p);
 vec3 absorptionRate=enablePbrMaterials>.5?vec3(${SUMMIT_MATERIAL_PBR.waterAbsorption.join(',')}):vec3(1.04,.344,.402);
 vec3 attenuation=exp(-path*absorptionRate);
 float caustic=pow(max(0.,1.-abs(2.*fb(hit*2.4+grad*1.5+time*.075)-1.)),9.);
 vec3 pebblesSample=texture(pebbles,hit*.29).rgb;
 if(pebblesDecodeSrgb>.5)pebblesSample=srgbToLinear(pebblesSample);
 vec3 floorLight;
 vec3 water;
 vec3 scatter=vec3(.0025,.042,.046)*(.72+.35*wind+.12*f);
 if(enablePbrMaterials>.5){
  float causticDirect=caustic*direct*exp(-depth*.35);
  vec3 pebbleTint=vec3(${SUMMIT_MATERIAL_PBR.waterPebbleTint.join(',')});
  floorLight=pebblesSample*pebbleTint*(.78+1.05*causticDirect);
  water=mix(scatter,floorLight,attenuation)*mix(vec3(.30,.36,.44),vec3(1.),direct)*mix(1.,.22,dusk);
 }else{
  floorLight=pebblesSample*vec3(.75,1.38,.98)*(.72+.72*caustic);
  water=mix(scatter,floorLight,attenuation)*(.34+.66*direct)*mix(1.,.22,dusk);
 }
 water*=1.-.82*exp(-abs(b.x)*1.5)*smoothstep(-6.,-4.,z)*(1.-smoothstep(0.,1.,z));
 float angle=clamp(dot(-d,norm),0.,1.);
 float fresnel=.021+.979*pow(1.-angle,4.65);
 c=mix(water,c,fresnel);
 float delta=dot(refl-sun,refl-sun);
 float glint=(2.8*exp(-delta*1250.)+.42*exp(-delta*147.)+.065*exp(-delta*16.))*direct;
 c+=mix(vec3(1.,.88,.62),vec3(1.,.32,.06),dusk)*glint;
 vec3 foamColor;
 if(enablePbrMaterials>.5){
  vec3 foamAmbient=mix(srgbToLinear(vec3(.24,.34,.42)),srgbToLinear(vec3(.22,.16,.24)),dusk);
  vec3 foamSun=mix(srgbToLinear(vec3(1.06,1.02,.94)),vec3(.95,.46,.22),dusk);
  float foamSlope=clamp(.80+.22*dot(norm,sun),.72,1.12);
  foamColor=mix(foamAmbient,foamSun,direct)*foamSlope;
 }else{
  foamColor=srgbToLinear(vec3(.86,.937,.932))*(.58+.42*direct)*mix(1.,.20,dusk);
 }
 c=mix(c,foamColor,clamp(foam*.94,0.,.94));
 result=debugMode==3?vec4(0.,0.,1.,1.):debugMode==4?vec4(vec3(direct),1.):vec4(displayColor(c),1.);
}`,
  );

  return { header, water, solid };
}
