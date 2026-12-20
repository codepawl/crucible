import { surface } from '../../src/geometry.js';
import { normalizeMaterialSnippet } from '../../src/material-snippet.js';
import { vec3 } from 'gl-matrix';
// Cross-sections in local mm: x, midline, vertical radius, half width.
const profile = [
  [-20, 7, 0.12, 0.2],
  [-18, 7.2, 3.8, 5.6],
  [-14, 8.2, 6.3, 8.3],
  [-9, 9, 8.1, 10],
  [-3, 9.2, 8.7, 10.5],
  [3, 9.7, 8, 10],
  [7, 11.3, 6.8, 10.6],
  [12, 12.2, 6.4, 11.6],
  [16, 12.5, 5.7, 11.1],
  [20, 12.4, 4.25, 8.9],
  [23, 12.2, 2.4, 5.7],
  [24.2, 12.1, 0.1, 0.3],
];
const section = (t) => {
  const sample = Math.max(0, Math.min(0.999999, t)) * (profile.length - 1),
    i = Math.floor(sample),
    u = sample - i;
  return profile[i].map((b, k) => {
    const a = profile[Math.max(0, i - 1)][k],
      component = profile[i + 1][k],
      distance = profile[Math.min(profile.length - 1, i + 2)][k];
    return (
      b +
      0.5 *
        u *
        (component - a + u * (2 * a - 5 * b + 4 * component - distance + u * (3 * (b - component) + distance - a)))
    );
  });
};
function pt(u, v) {
  const [x, y, h, w] = section(v),
    a = u * 2 * Math.PI;
  const flank = Math.sin(a),
    back = Math.cos(a);
  const brow = 2.95 * Math.exp(-(((x - 13) / 4.8) ** 2 + ((Math.abs(flank) - 0.76) / 0.24) ** 2)) * Math.max(0, back);
  return [x, y + h * back + brow, w * flank];
}
export const bodyMesh = surface(88, 88, (u, v) => {
  const diff = (a, b) => vec3.sub([], pt(u + a, v + b), pt(u - a, v - b));
  return {
    position: pt(u, v),
    normal: vec3.normalize([], vec3.cross([], diff(0.0001, 0), diff(0, 0.0001))),
  };
});
const textureCode = `
float hashSkin(vec3 p){
 p=fract(p*vec3(.103,.097,.109));p+=dot(p,p.yzx+33.3);return fract((p.x+p.y)*p.z);
}
float freckle(vec3 p){
 vec3 i=floor(p),a=fract(p);a=a*a*(3.-2.*a);
 vec2 v=vec2(1.,0.);
 return mix(mix(mix(hashSkin(i),hashSkin(i+v.xyy),a.x),mix(hashSkin(i+v.yxy),hashSkin(i+v.xxy),a.x),a.y),
 mix(mix(hashSkin(i+v.yyx),hashSkin(i+v.xyx),a.x),mix(hashSkin(i+v.yxx),hashSkin(i+v.xxx),a.x),a.y),a.z);
}
`;
const mottling = `
 vec3 skinPt=vec3(.010*cos(6.283185*uv.x),.010*sin(6.283185*uv.x),.044*uv.y);
 float patchy=freckle(skinPt*271.);
 float pores=freckle(skinPt*2012.);
 float spots=freckle(skinPt*684.+patchy*1.9);
 color*=.57+.43*pores+.34*patchy;
 color*=1.-.69*smoothstep(.60,.84,spots);
 color+=vec3(.12,.092,.015)*smoothstep(.72,.86,patchy);
`;
export const skin = normalizeMaterialSnippet({
  fragment:
    textureCode +
    `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 ${mottling}
}`,
});
export const mantle = normalizeMaterialSnippet({
  fragment:
    textureCode +
    `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float h=cos(6.2831853*uv.x);
 float flank=1.-smoothstep(.81,.98,uv.y);
 float line=.22+.18*sin(uv.y*9.)+.024*sin(uv.y*34.);
 float mask=1.-smoothstep(.08,.205,abs(h-line));
 float lip=1.-smoothstep(.022,.056,abs(h-line+.165));
 color=mix(vec3(.064,.147,.022),vec3(.126,.209,.031),smoothstep(.28,1.,h));
 ${mottling}
 color=mix(color,vec3(.48,.415,.237)*(.64+.49*pores),1.-smoothstep(-.49,-.17,h));
 color=mix(color,vec3(.039,.028,.016)*(.5+patchy),mask*smoothstep(.15,.55,uv.y)*flank);
 color=mix(color,vec3(.65,.52,.23),lip*smoothstep(.31,.74,uv.y));
 color*=.76+.24*smoothstep(-.3,.58,h);
}`,
});
// A swept, tapered limb with a continuous bend at the elbow or hock.
export function bentLimb(points, small = false) {
  const at = (t) => {
    const x = Math.max(0, Math.min(0.99999, t)) * (points.length - 1),
      i = Math.floor(x),
      u = x - i;
    return points[i].map((b, k) => {
      const a = points[Math.max(0, i - 1)][k],
        component = points[i + 1][k],
        distance = points[Math.min(points.length - 1, i + 2)][k];
      return (
        b +
        0.5 *
          u *
          (component - a + u * (2 * a - 5 * b + 4 * component - distance + u * (3 * (b - component) + distance - a)))
      );
    });
  };
  return surface(small ? 12 : 26, small ? 20 : 64, (u, v) => {
    const pos = at(v),
      axis = vec3.normalize([], vec3.sub([], at(v + 0.001), at(v - 0.001)));
    const left = vec3.normalize([], vec3.cross([], axis, [0, 0, 1])),
      up = vec3.cross([], axis, left);
    const a = u * 2 * Math.PI;
    const normal = left.map((value, i) => value * Math.cos(a) + up[i] * Math.sin(a));
    return {
      position: normal.map((n, i) => pos[i] + n * pos[3]),
      normal,
    };
  });
}
export const iris = normalizeMaterialSnippet({
  fragment:
    textureCode +
    `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float lat=3.141593*uv.y;
 vec2 xy=vec2(cos(6.283185*uv.x)*sin(lat),cos(lat));
 float r=length(xy);
 float grain=freckle(vec3(xy*14.,2.));
 float ray=freckle(vec3(xy/max(.1,r)*32.,3.*r));
 float pupil=length((xy-vec2(.06,.035))*vec2(1.24,2.52));
 color=vec3(.32,.172,.043)*(.14+.44*grain+.57*ray)*(.8+.32*xy.y);
 color+=vec3(.14,.095,.026)*exp(-abs(pupil-1.13)*13.);
 color=mix(vec3(.004,.004,.002),color,smoothstep(.95,1.06,pupil)*(1.-smoothstep(.79,.96,r)));
 vec2 glint=(xy-vec2(.29,.39))*vec2(1.,1.35);
 color+=vec3(.76,.84,.82)*exp(-105.*dot(glint,glint));
}`,
});
// Seconds from start, rise, hold, release, amplitude. Same curve for lid and globe.
const blinks = [
  [2.55, 0.092, 0.025, 0.146, 0.64],
  [7.06, 0.111, 0.072, 0.216, 1],
];
export function blink(t) {
  const ramp = (x) => {
    x = Math.min(1, Math.max(0, x));
    return x * x * (3 - 2 * x);
  };
  return blinks.reduce(
    (v, [sample, a, b, component, h]) => v + h * (ramp((t - sample) / a) - ramp((t - sample - a - b) / component)),
    0,
  );
}
const curve = blinks
  .map(
    ([sample, a, b, component, h]) =>
      h.toFixed(3) +
      '*(smoothstep(' +
      sample +
      ',' +
      (sample + a).toFixed(4) +
      ',t)-smoothstep(' +
      (sample + a + b).toFixed(4) +
      ',' +
      (sample + a + b + component).toFixed(4) +
      ',t))',
  )
  .join('+');
export const lid = normalizeMaterialSnippet({
  fragment:
    textureCode +
    `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float closed=${curve};
 float y=cos(3.141593*uv.y);
 float edge=-1.04+2.12*closed+.12*sin(6.283185*uv.x)*closed*(1.-closed);
 if(y>edge)discard;
 ${mottling}
 float crease=y-.23+.18*pow(abs(cos(6.283185*uv.x)),2.);
 color*=1.-.81*exp(-27.*abs(crease))*smoothstep(.55,.98,closed);
 color=mix(color,vec3(.26,.245,.113),.65*exp(-23.*abs(edge-y)));
}`,
});
