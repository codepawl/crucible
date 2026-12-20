const noise = `
float dropHash(vec2 q){
 vec3 p=fract(q.xyx*vec3(.1031,.103,.0973));
 p+=dot(p,p.yzx+33.33);
 return fract((p.x+p.y)*p.z);
}
float dropNoise(vec2 q){
 vec2 i=floor(q),f=fract(q);
 f=f*f*(3.-2.*f);
 return mix(mix(dropHash(i),dropHash(i+vec2(1,0)),f.x),
            mix(dropHash(i+vec2(0,1)),dropHash(i+vec2(1,1)),f.x),f.y);
}
`;

const streamBase = noise + `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float age=uv.x, u=uv.y;
 float q=age-t;
 float seed=sin(p.x*84.+p.z*73.);
 vec2 st=vec2(u*4.+p.x*99.,q*62.+seed+sin(p.y*287.+u*11.+t*12.)*.82);
 float large=dropNoise(st*.49);
 st.x+=1.45*large+sin(12.*q+u*3.)*.35;
 float detail=dropNoise(st*vec2(1.9,1.55));
 float fine=dropNoise(st*vec2(4.3,2.7));
 float air=smoothstep(.37,.78,.43*detail+.26*fine+.31*large);
 float thread=dropNoise(vec2(st.x*2.2,q*57.));
 float border=smoothstep(.0,.19,min(u,1.-u)+.14*(detail-.55));
 float glint=pow(max(0.,1.-abs(.5-detail)*2.),6.)*smoothstep(.38,.76,fine);
 float holes=smoothstep(.21,.57,.48*thread+.32*detail+.2*large);
 float froth=air*(.36+.64*smoothstep(.01,.15,age));
 color=vec3(.065,.119,.126)*(.38+thread)+vec3(.76,.85,.89)*(froth*.76+glint*1.25+.11*fine);
`;
export const cascadeFragment = streamBase + `
 alpha*=border*holes*(.055+.56*air+.15*thread+.3*glint);
}
`;

export const sheetFragment = streamBase + `
 float speed=sqrt(jetSpeed*jetSpeed+9.81*age*(2.*jetDown+9.81*age));
 float depth=sheetDepth*pow(jetSpeed/speed,.75);
 float body=1.-exp(-depth*260.);
 float broken=smoothstep(.14,.92,age/flightTime);
 float ribbons=dropNoise(vec2(u*6.+2.*large,age*17.-t*4.));
 float torn=smoothstep(.23,.58,.55*ribbons+.27*thread+.18*detail);
 float micro=dropNoise(vec2(u*41.+detail*3.+p.x*270.,q*135.+large*2.));
 float spray=smoothstep(.79,1.,age/flightTime);
 float film=mix(1.,torn*holes,broken*(1.-.24*body));
 film*=mix(1.,.28+.72*smoothstep(.19,.54,micro),broken);
 float rim=smoothstep(.0,.088,min(u,1.-u)+.16*broken*(detail-.45));
 color*=.76+.38*micro;
 color+=vec3(.13,.19,.21)*body*(.26+.74*thread);
 color+=vec3(.72,.81,.84)*broken*(.22*micro+.44*spray*smoothstep(.31,.69,micro));
 alpha*=rim*max(film,spray*.56)*min(.99,.095+.29*body+.49*air+.18*thread+.32*glint+.23*spray);
}
`;

export const poolFragment = noise + `
// Cellular films in world space. Fade subpixel walls to their mean coverage.
vec2 films(vec2 p){
 vec2 cell=floor(p), f=fract(p);
 float first=5., second=5.;
 vec2 delta=vec2(0.);
 for(int i=0;i<3;i++){
  for(int j=0;j<3;j++){
   vec2 k=vec2(float(i),float(j))-1.;
   vec2 d=k+.12+.76*vec2(dropHash(cell+k),dropHash(cell+k+37.))-f;
   float r=dot(d,d);
   if(r<first){second=first;first=r;delta=d;}
   else second=min(r,second);
  }
 }
 float aa=clamp(fwidth(p.x)+fwidth(p.y),.045,1.);
 float wall=1.-smoothstep(.014,.068+.35*aa,sqrt(second)-sqrt(first));
 float glint=exp(-85.*dot(delta-vec2(.11,.16),delta-vec2(.11,.16)));
 return mix(vec2(wall,glint),vec2(.26,.04),smoothstep(.45,1.,aa));
}
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 vec2 q=p.xz;
 float grain=dropNoise(q*610.-vec2(t*.93,t*19.));
 float eddy=dropNoise(q*64.-vec2(grain,t*4.4));
 vec3 n=normalize(cross(dFdx(p),dFdy(p)));
 n*=sign(n.y);
 float slope=n.z+.065*(grain-.5)+.038*sin(510.*p.z+120.*p.x-26.*t);
 float sky=smoothstep(.0,.21,slope)*(.18+.82*eddy);
 float shine=exp(-abs(slope-.165)*44.)*smoothstep(.28,.81,grain);
 float crest=smoothstep(.145,.36,length(n.xz))*.26;
  vec2 drift=q-vec2(.003*sin(t*4.+q.y*38.),.034*t);
 vec2 cells=films(drift*395.+.21*eddy);
 vec2 fine=films(drift*832.+.27*grain);
 float film=.49*cells.x+.51*fine.x;
 float foam=smoothstep(.18,1.12,uv.x*(.27+.84*eddy)+.64*(grain-.5)+crest);
 color=mix(vec3(.014,.031,.027)+vec3(.53,.67,.79)*(sky*.32+shine*.28+crest*.17),
           vec3(.81,.95,1.)*(.036+.29*grain+.53*film+.39*cells.y+.25*fine.y),foam);
 alpha*=smoothstep(.01,.28,uv.y)*min(1.,.52+foam*.48+sky*.4);
}
`;
