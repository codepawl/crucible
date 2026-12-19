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

export const cascadeFragment = noise + `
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
 alpha*=border*holes*(.055+.56*air+.15*thread+.3*glint);
}
`;

export const poolFragment = noise + `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 vec2 q=p.xz;
 float grain=dropNoise(q*496.-vec2(t*.93,t*25.));
 float eddy=dropNoise(q*64.-vec2(grain,t*4.4));
 vec3 n=normalize(cross(dFdx(p),dFdy(p)));
 n*=sign(n.y);
 float slope=n.z+.065*(grain-.5)+.038*sin(510.*p.z+120.*p.x-26.*t);
 float sky=smoothstep(.0,.21,slope)*(.18+.82*eddy);
 float shine=exp(-abs(slope-.165)*44.)*smoothstep(.28,.81,grain);
 float crest=smoothstep(.145,.36,length(n.xz))*.38;
 float foam=smoothstep(.14,.91,uv.x*(.29+.94*eddy)+.46*(grain-.5)+crest);
 color=mix(vec3(.014,.031,.027)+vec3(.53,.67,.79)*(sky*.32+shine*.42+crest*.17),
           vec3(.81,.95,1.)*(.21+.71*grain),foam);
 alpha*=smoothstep(.01,.28,uv.y)*min(1.,.52+foam*.48+sky*.4);
}
`;
