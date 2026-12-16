import { mat4 } from 'gl-matrix';
import { height, sampleLake, sampleHull } from './lake-motion.js';
import { seededRandom } from '../../src/seeded-random.js';
import { sphere, icoSphere, box } from '../../src/geometry.js';
import { oceanWaves } from '../../src/ocean-waves.js';
import { compileProgram, fullscreenVertex } from '../../src/gl-program.js';
import { applyProjection } from '../../src/camera.js';
const panorama = window.sources.length > 0;
const canvas = document.querySelector('canvas');
const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: true });
if (!gl) throw new Error('Enable WebGL 2 to play the lake film.');
const { sin, cos, abs, min, max, pow } = Math;
let seed = 0;
const random = () => seededRandom(seed++, 1, 138);
let data = [];
function uploadMesh() {
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  for (let i = 0; i < 2; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
  }
  const count = data.length / 6;
  data = [];
  return () => {
    gl.bindVertexArray(array);
    gl.drawArrays(gl.TRIANGLES, 0, count);
  };
}
function tri(a, b, third, color) {
  data.push(...a, ...color, ...b, ...color, ...third, ...color);
}
function quad(a, b, third, depth, color) {
  tri(a, b, third, color);
  tri(a, third, depth, color);
}
const stone = icoSphere(1),
  round = sphere(18, 12),
  block = box(0, 1);
function appendShape(shape, x, y, z, w, h, depth, color, rotation = 0, rough = 0) {
  const vertices = [];
  for (let i = 0; i < shape.positions.length; i += 3) {
    const scale = 1 + rough * (random() - 0.5);
    const u = w * scale * shape.positions[i],
      v = h * scale * shape.positions[i + 1];
    vertices.push([
      x + u * cos(rotation) - v * sin(rotation),
      y + v * cos(rotation) + u * sin(rotation),
      z + depth * scale * shape.positions[i + 2],
    ]);
  }
  for (const index of shape.indices) data.push(...vertices[index], ...color);
}
// Keep the same lake bed for the shoreline mesh and the underwater depth lookup.
const depthSamples = new Uint8Array(521 * 396);
let prev;
for (let j = -320; !panorama && j <= 75; j++) {
  const row = [];
  for (let i = -260; i <= 260; i++) {
    const x = i * 0.76,
      z = j * 0.76;
    const point = [x, height(x, z), z];
    depthSamples[(j + 320) * 521 + i + 260] = min(255, max(0, Math.round(-point[1] * 28)));
    if (prev && row.length && Math.max(point[1], prev[row.length][1], row.at(-1)[1]) > -1.8)
      quad(prev[row.length - 1], prev[row.length], point, row.at(-1), [-1, 0, 0]);
    row.push(point);
  }
  prev = row;
}
const land = uploadMesh();
for (let i = 0; !panorama && i < 4300; i++) {
  const z = 45 - random() * 169,
    x = (random() - 0.5) * 98,
    y = height(x, z);
  if (abs(y) > 1.35) continue;
  const r = 0.12 + random() ** 4 * 1.85;
  appendShape(stone, x, y - 0.16, z, r, r * 0.77, r * 0.84, [-2, 0, 0], random(), 0.32);
}
const rocks = uploadMesh();
function fir(x, y, z, h) {
  const tint = 0.42 + random() * 0.89;
  const w = h * (0.085 + 0.08 * random());
  const bark = [0.18, 0.122, 0.082];
  quad([x - w * 0.05, y, z], [x + w * 0.05, y, z], [x + 0.02, y + h, z], [x - 0.02, y + h, z], bark);
  const count = abs(x) < 39 && z > -93 ? 127 : 43;
  for (let k = 0; k < count; k++) {
    const t = k / count,
      a = k * 2.4,
      r = w * (1 - t) ** 0.72 * (0.54 + 0.55 * random());
    const b = y + h * (0.15 + 0.85 * t);
    const brightness = (0.43 + random() * 0.55) * tint * (0.6 + 0.6 * t);
    const color = [0.154 * brightness, 0.314 * brightness, 0.162 * brightness];
    const tip = [x + r * cos(a), b - r * 0.23, z + r * sin(a)];
    const top = [x, min(b + h * 0.059, y + h * 1.02), z];
    for (const side of [-1, 1]) {
      const end = [x + r * 0.76 * cos(a + side * 0.39), b - r * 0.12, z + r * 0.76 * sin(a + side * 0.39)];
      tri(top, tip, end, color);
      if (count > 50) {
        for (let twigIndex = 0; twigIndex < 4; twigIndex++) {
          const fraction = random();
          const point = tip.map((v, i) => v * fraction + end[i] * (1 - fraction));
          const reach = 0.08 + 0.23 * fraction;
          const twig = [
            point[0] + r * reach * cos(a + side * 0.54),
            point[1] - random() * r * 0.33,
            point[2] + r * reach * sin(a + side * 0.54),
          ];
          const base = point.map((v, i) => v * 0.77 + top[i] * 0.23);
          tri(base, point, twig, color);
        }
      }
    }
  }
}
for (let i = 0; !panorama && i < 5700; i++) {
  const x = (random() - 0.5) * 170,
    z = 45 - random() * 201,
    y = height(x, z);
  if (y > 0.22 && y < 19) fir(x, y - 0.48, z, 2.1 + random() ** 2 * 9);
}
const forest = uploadMesh();
const cream = [0.85, 0.74, 0.56],
  wood = [0.49, 0.177, 0.067],
  black = [0.05, 0.065, 0.071];
function hull(t, k) {
  const w = 1.02 * pow(1 - t ** 3, 0.67);
  return [w * [0.77, 1, 1, 0.89][k], [-0.26, 0.47, 0.54, 0.54][k] + t ** 4 * 0.24, 2.42 - 5.15 * t];
}
for (let i = 0; i < 70; i++) {
  for (let j = 0; j < 3; j++) {
    for (let side of [-1, 1]) {
      const v = (n, k) => {
        const point = hull(n / 70, k);
        point[0] *= side;
        return point;
      };
      quad(
        v(i, j),
        v(i + 1, j),
        v(i + 1, j + 1),
        v(i, j + 1),
        [i % 3 ? [0.32, 0.087, 0.028] : [0.42, 0.13, 0.056], cream, wood][j],
      );
    }
  }
  const a = hull(i / 70, 3),
    b = hull((i + 1) / 70, 3);
  const flip = (point) => [-point[0], point[1], point[2]];
  if (i < 19 || i >= 44) quad(a, b, flip(b), flip(a), i % 2 ? wood : [0.55, 0.195, 0.068]);
}
const cube = (...args) => appendShape(block, ...args);
cube(0, 0.18, 2.4, 1.85, 0.69, 0.06, wood);
cube(0, 0.44, 2.44, 1.96, 0.048, 0.06, cream);
cube(0, 0.084, 2.44, 1.8, 0.05, 0.06, cream);
cube(0, 0.24, 0, 1.41, 0.15, 2.3, black);
for (let z of [1.04, 0.12]) {
  cube(0, 0.55, z, 1.66, 0.315, 0.21, cream);
  cube(0, 0.706, z, 1.68, 0.08, 0.23, wood);
}
cube(0, 0.7, -0.71, 1.73, 0.28, 0.046, [0.27, 0.42, 0.44]);
cube(0, 0.86, -0.71, 1.77, 0.04, 0.06, cream);
appendShape(round, 0.4, 0.83, -0.21, 0.25, 0.34, 0.19, [0.09, 0.15, 0.21]);
appendShape(round, 0.4, 1.19, -0.25, 0.136, 0.16, 0.14, [0.395, 0.213, 0.13]);
appendShape(round, 0.4, 1.28, -0.25, 0.151, 0.099, 0.156, [0.93, 0.37, 0.073]);
for (let side of [-1, 1]) appendShape(round, 0.4 + side * 0.215, 0.86, -0.38, 0.081, 0.092, 0.26, black);
for (let x of [-0.73, 0.73]) cube(x, 0.56, 1.98, 0.092, 0.074, 0.21, cream);
for (let side of [-1, 1]) {
  for (let i = 0; i < 4; i++) cube(side * (0.11 + 0.22 * i), 0.546, 1.67, 0.012, 0.008, 1.39, cream);
  cube(side * 0.84, 0.705, -0.71, 0.035, 0.34, 0.05, cream);
  cube(side * 0.81, 0.34, 2.455, 0.083, 0.064, 0.035, side > 0 ? [0.9, 0.1, 0.06] : cream);
  appendShape(round, side * 0.54, 0.16, 2.459, 0.089, 0.083, 0.03, cream);
  appendShape(round, side * 0.54, 0.16, 2.48, 0.058, 0.056, 0.026, black);
}
cube(0, 0.322, 2.46, 0.35, 0.055, 0.032, cream);
const boat = uploadMesh();

// The red channel doubles as a material marker. Negative values select terrain (-1) or shore rocks (-2).
const header = `#version 300 es
precision highp float;
uniform mat4 vp,inv,model;
uniform sampler2D vista,pebbles,timber;
const bool panorama=${panorama};
uniform vec3 stern;
uniform vec3 eye,sun;
uniform float time,dusk,mirror;
`;
const shared =
  header +
  `
out vec4 result;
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
vec3 horizon(){return mix(vec3(.84,.91,.95),vec3(.94,.67,.55),dusk);}
vec3 glow(vec3 d){
 float a=length(d-sun);
 return mix(vec3(1,.94,.79),vec3(1.,.57,.25),dusk)*(.23*exp(-5.*a)+.36*exp(-23.*a));
}
vec3 landscape(vec3 ray,float lod){
 float angle=atan(ray.x,-ray.z)+eye.x*.001;
 float elevation=asin(clamp(ray.y,-1.,1.));
 float hor=.718+.039*smoothstep(.64,.83,.542+angle*.352);
 vec2 uv=vec2(.542+angle*.352,hor-elevation*.807);
 uv.x=abs(uv.x);
 uv.y=abs(uv.y);
 vec3 photo=textureLod(vista,uv,lod).rgb;
 photo=pow(photo,vec3(1.15,1.09,1.06))*vec3(1.02,1.06,1.04);
 return mix(photo,photo*vec3(1.3,.79,.6)+vec3(.055,.015,.016)+glow(ray)*.45,dusk);
}
vec3 sky(vec3 d){
 vec3 c=mix(horizon(),mix(vec3(.16,.40,.68),vec3(.26,.23,.39),dusk),smoothstep(.0,.65,d.y));
 vec2 p=d.xz/max(.03,d.y)*1.1+time*.009;
 float f=fb(p*vec2(.76,1.6));
 c=mix(c,mix(vec3(.99,.98,.96),vec3(.99,.71,.54),dusk),smoothstep(.49,.73,f)*.93);
 return c+glow(d)+vec3(1.6,1.25,.86)*(1.-smoothstep(.022,.024,length(d-sun)));
}
`;
const solid = compileProgram(
  gl,
  header +
    `
layout(location=0) in vec3 pos;
layout(location=1) in vec3 tint;
out vec3 p,col;
void main(){
 p=(model*vec4(pos,1)).xyz;
 col=tint;
 gl_Position=vp*vec4(p.x,p.y*mirror,p.z,1);
}`,
  shared +
    `
in vec3 p,col;
void main(){
 vec3 normal=normalize(cross(dFdx(p),dFdy(p)));
 if(p.y<-.01)discard;
 vec3 ray=p-eye*vec3(1,mirror,1);
 vec3 d=normalize(ray);
 if(dot(normal,d)>0.)normal=-normal;
 vec3 c=col;
 if(panorama && c.r>c.g*1.8 && c.r<.7){
  vec2 plank=vec2(abs(normal.y)>.5?p.x:p.y,p.z-stern.z);
  float wood=texture(timber,plank*vec2(.7,.25)).r;
  c*=.25+1.51*wood; c+=vec3(.33,.45,.52)*pow(1.-abs(dot(normal,d)),5.)*max(normal.y,0.);
  c+=.11*pow(1.-abs(dot(normal,d)),3.);
 }
 float l=max(0.,dot(normal,sun));
 if(panorama && col.g>.6)c=mix(c,landscape(reflect(d,normal),4.),.53);
 if(col.x<0.){
  vec2 uv=abs(normal.y)>.67?p.xz:abs(normal.z)>.55?p.xy:p.zy;
  float f=fb(uv*1.73);
  float g=fb(vec2(p.x+p.z*.4,p.y*.29)*.67+f*.27);
  c=mix(vec3(.18,.20,.21),vec3(.76,.72,.63),.56*f+.51*g);
  if(col.x> -1.5){
   c=mix(c,vec3(.17,.222,.11)*(.55+f),smoothstep(.52,.88,normal.y)*smoothstep(.15,2.,p.y)*(1.-smoothstep(9.,23.,p.y)));
   c=mix(c,vec3(.97,.985,1.),smoothstep(31.,39.,p.y+14.*g)*smoothstep(.21,.7,normal.y+f*.28));
  }
  c*=.38+1.02*f;
  c*=.63+.37*smoothstep(0.,.8,p.y);
 }else if(col.g>col.r&&col.b<col.g){
  l=.12+.67*l;
  c*=.47+1.14*n(p.xz*.37+p.y*.28);
  c*=.62+.62*smoothstep(.2,.76,n(p.xy*4.+p.z*3.));
 }
 c*=mix(vec3(.56,.67,.77),vec3(.48,.43,.54),dusk)+mix(vec3(.98,.93,.74),vec3(1.22,.56,.19),dusk)*l;
 float mist=(1.-exp(-length(ray)*(.003+.0019*exp(-max(p.y,0.)*.14))));
 c=mix(c,mix(vec3(.55,.693,.765),horizon()*.92,dusk),mist)+glow(d)*mist;
 result=vec4(c,1);
}`,
);
// Retain the strongest components of the Crucible spectrum for the fragment pass.
const waves = oceanWaves({ windSpeed: 3.5, direction: 52, size: 17, seed: 729, resolution: 15 })
  .sort((a, b) => abs(b.amplitude) - abs(a.amplitude))
  .slice(0, 26);
const water = compileProgram(
  gl,
  fullscreenVertex,
  shared +
    `
in vec2 textureCoordinate;
uniform sampler2D reflection,lakeDepth;
uniform vec4 waves[26],wake[32];
void main(){
 vec2 uv=textureCoordinate;
 vec4 world=inv*vec4(uv*2.-1.,.5,1);
 vec3 d=normalize(world.xyz/world.w-eye);
 gl_FragDepth=1.;
 if(mirror<0.||d.y>=-.001){
  vec3 ray=d*vec3(1,mirror,1);
  result=vec4(panorama?landscape(ray,.6):sky(ray),1);
  return;
 }
 float distanceToWater=-eye.y/d.y;
 vec3 p=eye+d*distanceToWater;
 // Refine the ray hit against travelling waves and the leading wake crest.
 float steep=smoothstep(.08,.34,-d.y);
 if(steep>0.){
  for(int stepIndex=0;stepIndex<3;stepIndex++){
   float level=0.;
   for(int j=0;j<26;j++){
    vec4 wave=waves[j];
    level+=wave.z*cos(dot(p.xz,wave.xy)+wave.w);
   }
   float age=p.z-stern.z;
   float edge=abs(p.x)-.86-.226*age;
   float spread=smoothstep(-1.,.5,age)*(1.-smoothstep(6.,18.,age));
   level+=.095*exp(-abs(edge)*2.4)*spread;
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
 grad*=panorama?.65+.76*wind:.37+.74*wind;
 float age=max(z,0.);
 float r=x-trail.w-.082*age-(f-.5)*(.34+.08*age);
 float fade=smoothstep(-1.,.4,z)*(1.-smoothstep(10.,18.,age));
 float band=exp(-abs(r)*3.6)*fade;
 float swirl=fb(a*vec2(1.9,.84)+vec2(f,-time*.58));
 float jet=x+.44*(swirl-.5);
 float churn=exp(-jet*jet/(.44+.15*age))*smoothstep(-.35,.48,z)*exp(-age*.18);
 float lace=smoothstep(.37,.76,.52*swirl+.57*billow+.25*n(20.*a-time));
 float foam=(band*(.27+.65*trail.z)+churn*(.63+swirl))*lace*(.54+.75*n(a*38.-time));
 float crest=sin(10.*r-age*.72)*exp(-abs(r)*1.28)*fade;
 grad+=vec2(sign(b.x),-.26)*(.25*crest+.18*band);
 vec2 micro=vec2(f-.5,billow-.5);
 grad+=micro*(.13+.92*band+.9*churn)*exp(-distanceToWater*.021);
 float bow=exp(-abs(x-.26*(z+4.8)-.43-(f-.5)*.45)*8.)*smoothstep(-4.7,-3.,z)*(1.-smoothstep(-2.,3.,z));
 foam+=bow*smoothstep(.3,.76,billow+.3*f)*.81;
 grad.x+=.22*bow*sign(b.x);
 grad*=.67*smoothstep(.0,.061,-d.y);
 vec2 ripple=a*vec2(3.,13.)+time*vec2(.7,1.48);
 grad+=vec2(n(ripple),n(ripple+31.))*.052*exp(-distanceToWater*.044)-.026*exp(-distanceToWater*.044);
 vec3 norm=normalize(vec3(-grad.x,1.,-grad.y));
 vec3 refl=reflect(d,norm);
 vec2 offset=vec2(-grad.x,grad.y)*vec2(.22,.41)*smoothstep(0.,.13,-d.y);
 vec2 coord=clamp(uv+offset,.002,.998);
 vec3 c=textureLod(reflection,coord,0.65+2.25*smoothstep(6.,35.,distanceToWater)).rgb;
 float fresnel=.066+.934*pow(1.-clamp(dot(-d,norm),0.,1.),3.05);
 if(panorama)depth=clamp(2.95+1.34*sin(a.x*.41+a.y*.18)+1.52*sin(.39*a.y)+.68*(f-.5),.65,5.5);
 float shoal=exp(-depth*.49);
 vec2 floorPoint=a+refract(d,norm,.751).xz*depth*.58;
 float sand=panorama?texture(pebbles,floorPoint*.258).r:fb(floorPoint*2.3);
 float caustic=pow(1.-abs(2.*fb(floorPoint*3.2+grad*1.5)-1.),8.);
 vec3 deep=mix(vec3(.0,.16,.204),vec3(.013,.35,.40),wind*.65+f*.27);
 vec3 bed=mix(deep,vec3(.28,1.08,.87)*(.015+1.38*sand+.22*caustic),shoal);
 bed*=.68+.32*smoothstep(.0,2.,depth);
 bed*=1.-.61*dusk;
 bed*=1.-.8*exp(-abs(b.x)*1.6)*smoothstep(-6.,-4.,z)*(1.-smoothstep(0.,1.,z));
 if(panorama){
 vec3 reflected=landscape(vec3(refl.x,abs(refl.y),refl.z),3.35+smoothstep(6.,30.,distanceToWater));
 c=mix(reflected,c,smoothstep(-7.,-4.8,z)*(1.-smoothstep(.2,1.6,z))*(1.-smoothstep(.9,1.9,x)));
 }
 c=mix(bed,c,fresnel);
 c*=.81+.19*smoothstep(0.,2.6,depth);
 float spec=length(refl-sun);
 c+=vec3(1.,.94,.78-dusk*.29)*(smoothstep(.035,.13,-d.y)*exp(-spec*spec*680.)*1.45+.16*exp(-spec*spec*25.));
 c=mix(c,vec3(.84,.93,.94)*(1.-.25*dusk),clamp(foam*1.21,0.,.95));
 result=vec4(c,1.);
}`,
);
gl.activeTexture(gl.TEXTURE1);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 521, 396, 0, gl.RED, gl.UNSIGNED_BYTE, depthSamples);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
gl.activeTexture(gl.TEXTURE0);
// Render mirrored geometry first, then filter that image at the water fragment�s viewing distance.
const tex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, tex);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
const fb = gl.createFramebuffer();
gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer());
gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, canvas.width, canvas.height);
gl.framebufferRenderbuffer(
  gl.FRAMEBUFFER,
  gl.DEPTH_ATTACHMENT,
  gl.RENDERBUFFER,
  gl.getParameter(gl.RENDERBUFFER_BINDING),
);
if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
  throw new Error('Cannot allocate the reflection buffer. Free GPU memory and reload the viewer.');
}
gl.enable(gl.DEPTH_TEST);
gl.depthFunc(gl.LEQUAL);
const passes = [water, solid].map((program) => {
  const uniforms = new Map();
  const location = (name) => {
    if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(program, name));
    return uniforms.get(name);
  };
  return { program, location };
});
window.ready = (async () => {
  for (const [index, source] of window.sources.entries()) {
    const image = new Image();
    image.src = source;
    await image.decode();
    gl.activeTexture(gl.TEXTURE2 + index);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (index === 0) {
      for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }
  gl.activeTexture(gl.TEXTURE0);
})();
window.draw = (time, live = false) => {
  const { eye, target, z, fov, dusk, wake, visible } = sampleLake(time, panorama);
  const vp = mat4.create();
  applyProjection(vp, { fov, far: 500 }, 16 / 9);
  mat4.multiply(vp, vp, mat4.lookAt(mat4.create(), eye, target, [0, 1, 0]));
  const model = mat4.create();
  const hullPose = sampleHull(waves, z, time);
  mat4.translate(model, model, [0, hullPose.height, z - 2.4]);
  mat4.rotateX(model, model, hullPose.pitch);
  mat4.rotateZ(model, model, hullPose.roll);
  const inverse = mat4.invert(mat4.create(), vp);
  const sun = dusk ? [-0.168, 0.232, -1] : [0.255, 0.31, -1];
  const direction = sun.map((value) => value / Math.hypot(...sun));
  const spectrum = waves.flatMap((wave) => [
    wave.waveX,
    wave.waveZ,
    wave.amplitude,
    wave.phase - time * wave.frequency * 0.74,
  ]);
  const trail = wake.flat();
  for (const mirror of [-1, 1]) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, mirror < 0 ? fb : null);
    gl.bindTexture(gl.TEXTURE_2D, mirror < 0 ? null : tex);
    if (mirror > 0) gl.generateMipmap(gl.TEXTURE_2D);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const { program, location } of passes) {
      gl.useProgram(program);
      gl.uniform1i(location('vista'), 2);
      gl.uniform1i(location('pebbles'), 3);
      gl.uniform1i(location('timber'), 4);
      gl.uniform3fv(location('stern'), [0, 0, visible ? z : 1000]);
      const matrix = (name, value) => gl.uniformMatrix4fv(location(name), false, value);
      matrix('vp', vp);
      matrix('inv', inverse);
      gl.uniform3fv(location('eye'), eye);
      gl.uniform3fv(location('sun'), direction);
      gl.uniform1f(location('time'), time);
      gl.uniform1f(location('mirror'), mirror);
      gl.uniform1f(location('dusk'), dusk);
      if (program === water) {
        gl.uniform1i(location('lakeDepth'), 1);
        gl.uniform4fv(location('waves'), spectrum);
        gl.uniform4fv(location('wake'), trail);

        gl.bindVertexArray(null);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      } else {
        matrix('model', mat4.create());

        if (!panorama) {
          land();
          rocks();
          forest();
        }
        if (visible) {
          matrix('model', model);
          boat();
        }
      }
    }
  }
  if (gl.isContextLost()) throw new Error('WebGL context lost while drawing the lake.');
  if (live) return;
  return canvas.toDataURL('image/jpeg', 0.96).split(',')[1];
};
