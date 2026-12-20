import { createPondRipples } from './pond.js';
import { layerTextureSupport, requireFeatureCode, registerShaderFeatureCode } from './shader-registry.js';
// Timed tail strokes and waterfall impacts from the eight-second animation.
const impacts = [
  [-0.5041431410098784, -7.336557299111813, 0.12, 0.002060269195595242],
  [-0.39865370539657397, -7.358061315042163, 1.88, 0.002046299613619425],
  [-0.30975263733380676, -7.288322182630005, 4.05, 0.00207020421986683],
  [-0.2156988763122961, -7.262553897337911, 5.88, 0.002086490511428103],
  [-0.11511517279753153, -7.245242981620008, 7.82, 0.002020109737103862],
  [2.1612382985490264, -5.16797203245942, 0.57, 0.0025410381219112123],
  [2.0138314320861674, -5.193482658961564, 2.55, 0.0021916870149307132],
  [1.8815992072153054, -5.265528135512284, 4.61, 0.0024756165943697252],
  [1.7314165958328265, -5.3275392757978555, 6.93, 0.0022274987686835648],
].map(([x, z, time, amplitude]) => ({ x, z, time, amplitude, speed: 0.245, width: 0.145, duration: 1.64 }));

// Include drops already falling at the beginning of the loop.
for (let i = -6; i < 30; i++) {
  impacts.push({
    x: -0.059 + 0.033 * Math.sin(7.2 * i),
    z: -10.237 + 0.02 * Math.cos(8.7 * i),
    time: i * 0.32 + 0.041 * Math.sin(9 * i),
    width: 0.194, speed: 0.48, duration: 1.54, amplitude: 0.0041,
  });
}
const wave = `
uniform vec4 pondSources[12];
uniform float pondAmplitudes[12];
uniform int pondCount;
vec2 interaction(vec2 p){
 vec2 gradient=vec2(0.);
 for(int i=0;i<12;i++){
  if(i>=pondCount)break;
  vec4 source=pondSources[i];
  vec2 delta=p-source.xy;
  float core=.05*source.w;
  float d=sqrt(dot(delta,delta)+core*core);
  float phase=(source.z+core-d)/source.w;
  if(phase<=0.||phase>=1.)continue;
  float a=6.2831853*phase;
  gradient-=delta*(3.14159265*pondAmplitudes[i]*(cos(a)-cos(2.*a))/(source.w*d));
 }
 return gradient;
}
float pondHash(vec2 p){
 vec3 q=fract(p.xyx*vec3(.107,.093,.112));q+=dot(q,q.zxy+31.71);return fract((q.x+q.y)*q.z);
}
float pondNoise(vec2 p){
 vec2 i=floor(p),a=fract(p);a=a*a*(3.-2.*a);
 return mix(mix(pondHash(i),pondHash(i+vec2(1,0)),a.x),mix(pondHash(i+vec2(0,1)),pondHash(i+vec2(1,1)),a.x),a.y)-.5;
}
vec2 pondDistort(vec2 p,float clock){
 float wind=pondNoise(p*vec2(4.3,14.)+clock*vec2(-.19,.72));
 float ripple=pondNoise(p*vec2(11.,34.)+vec2(.23,-1.02)*clock+wind*.91);
 float fleck=pondNoise(p*vec2(23.,71.)+vec2(-.45,1.4)*clock);

 return vec2( .014*wind+.009*ripple,.033*wind+.024*ripple+.014*fleck);
}
`;
const mirror = `
 if(waterReflectionEnabled>.5){
   vec4 clipP=waterReflectionMatrix*vec4(worldPosition,1.);
   vec2 sampleUV=.5+.5*clipP.xy/clipP.w;
   float mu=clamp(viewDirection.y,.01,1.);
   vec2 breeze=pondDistort(worldPosition.xz,time);
   vec2 tilted=interaction(worldPosition.xz+breeze*.49);
   vec2 offset=breeze+tilted*vec2(.16,.29);
   float rockWeight=1.-smoothstep(.17,.55,length((worldPosition.xz-vec2(-.305,-5.58))*vec2(1.23,.52)));
   vec2 q=sampleUV+offset*mix(1.,.33,rockWeight);
   vec3 mirrorRGB=textureLod(waterReflection,q,0.).rgb;
   mirrorRGB=mix(mirrorRGB,textureLod(waterReflection,q+vec2(.00024,.00076),0.).rgb,.39);
   mirrorRGB/=max(.001,exposure);
   float F=.021+.979*pow(1.-mu,5.);
   alpha=clamp(.19+.89*F,.22,.84);
   float openSky=smoothstep(.114,.35,mirrorRGB.b);
   // Directional sky light behind the gable, softened by capillary waves.
   float azimuth=-viewDirection.x+offset.x*4.1+offset.y*2.35;
   float aperture=1.-smoothstep(.093,.121,abs(azimuth+.112));
   float haze=smoothstep(.331,.36,mu+offset.y*2.35);
   float nearFalloff=1.-smoothstep(.406,.446,mu+offset.y*.68);
   float skyAmount=aperture*haze*nearFalloff;
   float deep=1.-smoothstep(.22,.45,mu);
   float dim=.76-.13*deep;
   mirrorRGB*=mix(dim,1.,max(rockWeight,skyAmount));
   mirrorRGB*=mix(vec3(.51,.491,.411),vec3(.008)+vec3(3.82,3.82,3.92)*skyAmount,openSky);
   float nearStone=1.-smoothstep(.26,.61,length((worldPosition.xz-vec2(-.305,-5.58))*vec2(1.29,.55)));
   float crest=smoothstep(.012,.027,offset.y+.37*offset.x);
   radiance=vec3(.008,.008,.002)+mirrorRGB*(F+.067+nearStone*.54)/alpha;
   radiance+=vec3(.044,.046,.041)*crest*(1.-skyAmount)*(.34+.66*nearStone);
   float front=smoothstep(.52,.82,mu);
   float waveLight=dot(tilted,vec2(-.37,.93));
   radiance*=1.+2.25*waveLight;
   radiance+=vec3(.31,.35,.34)*max(0.,waveLight)*(.59+front*3.5);
   radiance+=vec3(.093,.104,.108)*front*smoothstep(.012,.062,waveLight);
   alpha=clamp(alpha+front*2.2*waveLight,.12,.87);
   float sheet=pondNoise(worldPosition.xz*vec2(2.,9.)+vec2(.21,-.45)*time+offset*4.);
   float silk=smoothstep(.13,.36,sheet+.18*pondNoise(34.*worldPosition.xz+time*.24));
   radiance+=front*vec3(.086,.097,.102)*(.16+silk*.83+crest);
   float capillary=pondNoise(worldPosition.xz*vec2(14.,45.)+offset*16.+vec2(.23,.56)*time);
   radiance+=front*vec3(.082,.088,.095)*smoothstep(.16,.4,capillary+.28*sheet);
 }
`;

// Install only for the pond. Restore the stock planar reflection before another scene compiles.
export function installPond() {
  const atTime = createPondRipples(impacts);
  const data = new Float32Array(12 * 4),
    strength = new Float32Array(12);
  let count = 0,
    previousTime = -1;
  function updateRings(t) {
    if (previousTime === t) return;
    previousTime = t;
    const { rings } = atTime(t);
    count = rings.length;
    if (count > 12) throw Error('Ring budget exceeded');
    rings.forEach(({ x, z, width, radius, amplitude }, i) => {
      data.set([x, z, radius, width], 4 * i);
      strength[i] = amplitude;
    });
  }

  const previous = layerTextureSupport.bind;
  const locations = new WeakMap();
  layerTextureSupport.bind = (renderer, mapState, ...args) => {
    previous?.(renderer, mapState, ...args);
    if (!mapState[20]) return;
    const gl = renderer.context,
      program = renderer.program;
    if (!locations.has(program))
      locations.set(
        program,
        ['pondSources[0]', 'pondAmplitudes[0]', 'pondCount'].map((key) => gl.getUniformLocation(program, key)),
      );
    const [packets, amps, size] = locations.get(program);
    if (!size) return;
    gl.uniform4fv(packets, data);
    gl.uniform1fv(amps, strength);
    gl.uniform1i(size, count);
  };
  const base = requireFeatureCode('waterReflection');

  registerShaderFeatureCode('waterReflection', { ...base, declarations: base.declarations + wave, afterEmission: mirror });
  updateRings(0);
  return {
    updateRings,
    dispose() {
      layerTextureSupport.bind = previous;
      registerShaderFeatureCode('waterReflection', base);
    },
  };
}
