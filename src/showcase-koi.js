import { installPond } from './showcase-koi-reflection.js';
import { createReflectionPacing } from './water-reflection.js';
import { normalizeMaterialSnippet } from './material-snippet.js';
const graniteSkin = normalizeMaterialSnippet({
  fragment: `
float rockHash(vec3 p){
 p=fract(p*vec3(.1031,.11369,.12707));p+=dot(p,p.yzx+19.19);
 return fract((p.x+p.y)*p.z);
}
float rockNoise(vec3 p){
 vec3 a=floor(p),b=fract(p);
 b=b*b*(3.-2.*b);
 return mix(mix(mix(rockHash(a),rockHash(a+vec3(1,0,0)),b.x),mix(rockHash(a+vec3(0,1,0)),rockHash(a+vec3(1,1,0)),b.x),b.y),
 mix(mix(rockHash(a+vec3(0,0,1)),rockHash(a+vec3(1,0,1)),b.x),mix(rockHash(a+vec3(0,1,1)),rockHash(a+vec3(1,1,1)),b.x),b.y),b.z);
}
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float seam=rockNoise(p*vec3(19.,31.,18.));
 float grit=rockNoise(p*89.+1.3*seam);
 float fleck=rockNoise(p*313.+grit);
 float crust=smoothstep(.666,.749,.47*seam+.32*grit+.21*fleck);
 float wet=1.-smoothstep(.01,.066,p.y+.016*grit);
 float quartz=smoothstep(.755,.84,grit*.39+fleck*.61);
 float hero=1.-smoothstep(.29,.43,length(p.xz-vec2(-.3,-6.11)));
 float patina=rockNoise(p*48.+grit);
 float pits=1.-smoothstep(.135,.29,fleck+.21*grit);
 float spot=smoothstep(.687,.747,patina*.45+grit*.29+.26*fleck);
 float dry=1.-smoothstep(3.24,4.1,-p.z);
 float split=smoothstep(.74,.84,grit+.12*seam)*smoothstep(.4,.65,patina);
 color*=.26+.35*grit+.66*fleck+.1*seam;
 color*=1.-.46*split;
 color+=dry*vec3(.05,.044,.035)*smoothstep(.83,.9,grit);
 color*=1.-.63*pits;
 color+=vec3(.58,.55,.455)*(.021+.86*hero+.066*dry)*(spot+.61*quartz)*(1.-wet);
 color+=vec3(.22,.206,.16)*smoothstep(.814,.939,fleck)*(1.-wet);
 color*=1.-.34*wet;
 float rim=1.-smoothstep(.0008,.0045,abs(p.y-.003+.0012*grit));
 color+=vec3(.069,.071,.064)*rim*smoothstep(.44,.77,patina)*smoothstep(.31,.6,grit);
}
`,
});
const scales = normalizeMaterialSnippet({
  fragment: `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float w=sin(126.*p.x+63.*p.z-3.*t+2.*sin(58.*p.z+1.4*t));
 float a=.5+.5*cos(54.*p.x-117.*p.z+t*2.2+1.15*w);
 color*=.89+.122*w+.31*pow(a,6.);
 color+=vec3(.055,.044,.024)*pow(a,8.)*smoothstep(-.094,-.034,p.y);
}
`,
});
const runningWater = normalizeMaterialSnippet({
  fragment: `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float phase=uv.x-t;
 float a=.5+.5*sin(39.*phase+71.*p.x+2.5*sin(7.*phase+83.*p.x));
 float b=.5+.5*sin(23.*phase-210.*p.x+.71*sin(p.z*32.+11.*phase));
 float glint=pow(a*b,2.);
 float stir=.5+.5*sin(361.*p.x+39.*phase+4.*sin(118.*p.x+11.*phase)+87.*p.z);
 float sheen=smoothstep(.65,.96,stir);
 float spray=.5+.5*sin(706.*uv.y+3.*sin(33.*phase+184.*uv.y)+2.*sin(144.*uv.y-31.*phase));
 float frost=.5+.5*sin(403.*uv.y+59.*phase+2.*sin(p.x*236.+23.*phase));
 float amount=(.31+.34*a+.55*glint+.45*sheen+.45*spray*frost)*(1.+.36*smoothstep(.362,.42,p.y));
 color*=vec3(.89,.81,.745)*amount;
 alpha*=(.11+.29*b+.29*a+.24*stir)*(.47+.83*spray+.18*frost);
}
`,
});
const bubbles = normalizeMaterialSnippet({
  fragment: `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float r=min(length(p.xz-vec2(-.075,-10.225)),length(p.xz-vec2(.044,-10.23)));
 float wave=sin(174.*r-23.*t+1.3*cos(166.*p.z-8.*t));
 float fleck=sin(487.*p.x+66.*r-10.*t+1.6*wave)*cos(742.*p.z+12.*t);
 float core=1.-smoothstep(.027,.09,r+.008*wave);
 color*=vec3(.66,.69,.74)*(.83+.14*wave+.17*fleck);
 alpha*=clamp(.32+.54*core+.16*wave+.24*fleck,.06,1.);
}
`,
});
import './world-material-shader.js';

import { sampleWaterJet } from './physics-water-jet.js';

// Calibrated metres at each lip and landing, using the same lens as the pond.
const height = (v, distance) => 1.56 + ((472 - v) * distance) / 795;
const stages = [
  [551.05, 10.91, 555.7, 10.735, 0.08],
  [555.7, 10.69, 563.85, 10.518, 0.12],
  [563.85, 10.472, 582.15, 10.237, 0.15],
].map(([row, depth, endRow, endDepth, downwardSpeed], index, rows) => {
  const lip = height(row, depth),
    base = height(endRow, rows[index + 1]?.[1] ?? endDepth);
  const duration = sampleWaterJet({ downwardSpeed, drop: lip - base }).time;
  const horizontalSpeed = (depth - endDepth) / duration;
  const outlet = { horizontalSpeed, downwardSpeed };
  return {
    lip,
    base,
    duration,
    outlet,
    age(y) {
      return sampleWaterJet({ ...outlet, drop: Math.max(0, lip - y) }).time;
    },
  };
});
// Carry two travelling surface disturbances with the falling water. The
// quadrature pairs share one pose in the direct view and planar reflection.
import { createMorphPose } from './morph.js';
const { sin, cos, min, PI } = Math;
const speeds = [2 * PI * 2.3, 2 * PI * 4.8, 2 * PI * 6.12];
function prepareFalls(part) {
  const g = part.geometry,
    ps = g.positions,
    uvs = new Float32Array((ps.length / 3) * 2);
  const targets = Array.from({ length: 6 }, () => ({ positions: new Float32Array(ps.length) }));
  for (let i = 0; i < ps.length; i += 3) {
    const x = ps[i],
      y = ps[i + 1],
      z = ps[i + 2];
    const stage = stages.find((section) => y >= section.base - 0.0002) ?? stages[2];
    const { lip, base, duration } = stage;
    const age = min(stage.age(y), duration);
    // Interpolate flight time, independent of the sway of the mesh.
    uvs[(i / 3) * 2] = age;
    uvs[(i / 3) * 2 + 1] = x;
    const envelope = sin((PI * age) / duration);
    const size = (lip - base) * envelope;
    for (let k = 0; k < 3; k++) {
      const phase = speeds[k] * age + x * (21 + k * 23) + sin(23 * x) * 0.4;
      const gain = size * [0.024, 0.014, 0.006][k];
      for (let j = 0; j < 2; j++) {
        const deltas = targets[2 * k + j].positions;
        const phi = phase + (j * PI) / 2;
        deltas[i] = gain * sin(phi);
        deltas[i + 1] = gain * 0.26 * cos(phi);
        deltas[i + 2] = gain * 0.79 * cos(phi);
      }
    }
  }
  part.geometry = { ...g, uvs, morphTargets: targets };
  part.morph = createMorphPose(targets.length);
  setFlow(part, 0);
}
function setFlow(part, t) {
  speeds.forEach((speed, i) => {
    part.morph.weights[2 * i] = cos(speed * t);
    part.morph.weights[2 * i + 1] = -sin(speed * t);
  });
}

function dress(part) {
  const material = (part.material = { ...part.material });
  if (material.name === 'lake') {
    Object.assign(material, { roughness: 0.095, metallic: 0.04 });
    part.castShadow = false;
  }
  if (material.name === 'tile') {
    material.normalScale = [0.16, 0.16];
    material.roughness = 0.51;
    material.color = [2.02, 2.05, 2.19];
  }
  if (part.label.startsWith('bed')) {
    material.color = [0.031, 0.034, 0.018];
  }
  if (material.name === 'rock') {
    material.normalScale = part.label.startsWith('bed') ? [0.22, 0.22] : [0.68, 0.68];
    material.roughness = part.label.startsWith('bed') ? 0.98 : 0.7;
  }
  if (/^slate/.test(part.label)) {
    material.snippet = graniteSkin;
    material.roughness = 0.68;
  }
  if (material.name === 'leaf') material.roughness = 0.99;
  if (/^carp/.test(part.label)) {
    material.snippet = scales;
    part.castShadow = false;
    if (material.name === 'leaf') {
      material.roughness = 0.38;
      material.color = [1.78, 1.32, 1.09];
    }
    if (material.name === 'silkFin') {
      Object.assign(material, { roughness: 0.48, alphaMode: 'blend', opacity: 0.79 });
    }
  }
  if (material.name === 'paper') material.emissiveColor = part.label.startsWith('roof') ? [0.271, 0.258, 0.211] : [0.041, 0.035, 0.021];
  if (/^light/.test(part.label)) material.color = [2.31, 2.42, 2.56];
  if (/^(cascade|froth|spray)/.test(part.label)) {
    const fall = part.label.startsWith('cascade'),
      foam = part.label.startsWith('froth');
    Object.assign(material, { tag: 'unlit', alphaMode: 'blend', opacity: fall ? 0.76 : foam ? 0.79 : 0.66 });
    if (fall) prepareFalls(part);
    if (fall || foam) material.snippet = fall ? runningWater : bubbles;
    part.castShadow = false;
  }
  if (/^fallstone/.test(part.label)) {
    material.color = [1.11, 1.12, 1.13];
    material.roughness = 0.74;
    material.normalScale = [0.48, 0.48];
  }
  if (/^pad|^moss|^pine/.test(part.label)) part.castShadow = false;
}

export function prepare(parts) {
  for (const part of parts) {
    dress(part);
    part.castShadow = false;
  }
  const moving = parts.filter((part) => /^(carp|fin|cascade|spray|pad|pine)/.test(part.label));
  const falls = moving.filter((part) => part.morph && part.label.startsWith('cascade'));
  const { updateRings, dispose } = installPond();
  return {
    parts,
    moving,
    dispose,
    reflection: { scale: 0.63, minimumPixelRadius: 3, pacing: createReflectionPacing({ targetFps: 30, windowSize: 10 }) },
    advance(time) {
      for (const fall of falls) setFlow(fall, time);
      updateRings(time);
    },
  };
}
