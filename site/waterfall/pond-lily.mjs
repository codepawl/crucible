import { surface, sphere } from '../../src/geometry.js';
import { normalizeMaterialSnippet } from '../../src/material-snippet.js';
import { mat4, vec3 } from 'gl-matrix';
export const center = [-0.164, 0.144, -10.157];
// Follow the actual curvature at the petal folds and pad rim.
function curved(cols, rows, at) {
  return surface(cols, rows, (u, v) => {
    const du = vec3.sub([], at(Math.min(1, u + 0.0003), v), at(Math.max(0, u - 0.0003), v));
    const dv = vec3.sub([], at(u, Math.min(1, v + 0.0003)), at(u, Math.max(0, v - 0.0003)));
    return {
      position: at(u, v),
      normal: vec3.normalize([], vec3.cross([], du, dv)),
    };
  });
}
const leafCode = `
float leafHash(vec2 p){vec3 k=fract(p.xyx*vec3(.103,.096,.117));k+=dot(k,k.yzx+31.);return fract((k.x+k.y)*k.z);}
float leafNoise(vec2 p){
 vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(leafHash(i),leafHash(i+vec2(1,0)),f.x),mix(leafHash(i+vec2(0,1)),leafHash(i+1.),f.x),f.y);
}
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float a=uv.x*6.07+3.53;
 float r=uv.y;
 vec2 localPt=vec2(cos(a),sin(a))*r;
 float fine=leafNoise(localPt*117.);
 float mottled=leafNoise(localPt*9.+.36*fine);
 float wide=leafNoise(localPt*3.6);
 float sector=a*3.1831+.06*sin(a*7.+r*3.)+.026*mottled;
 float span=abs(fract(sector+.5)-.5);
 float rib=1.-smoothstep(.003,.037,span*r);
 float split=abs(fract(r*10.-span*1.35+.22*mottled+.5)-.5);
 float branch=(1.-smoothstep(.012,.077,split))*(1.-smoothstep(.13,.5,span));
 color=mix(vec3(.014,.062,.028),vec3(.084,.176,.036),.52*wide+.48*mottled);
 color*=.65+.42*fine+.26*mottled;
 color+=vec3(.043,.051,.009)*(rib+.43*branch)*smoothstep(.07,.29,r);
 color=mix(color,vec3(.163,.133,.027),smoothstep(.72,.95,mottled*.73+fine*.27)*.79);
 color+=vec3(.076,.066,.009)*smoothstep(.976,1.,r)*(.5+fine);
`;
const skin = normalizeMaterialSnippet({
  fragment:
    leafCode +
    `
  vec2 pt=r*vec2(cos(a),sin(a))*.043;
 vec2 q=vec2(dot(pt,vec2(.752,.659)),dot(pt,vec2(-.659,.752)));
 q.y=abs(q.y);
 float belly=length((q-vec2(-.003,0.))/vec2(.024,.016));
 float knee=length((q-vec2(-.011,.014))/vec2(.015,.006));
 float hand=length((q-vec2(.014,.016))/vec2(.009,.006));
 color*=.24+.76*smoothstep(.26,1.38,min(belly,min(knee,hand)));
}`,
});
const petal = normalizeMaterialSnippet({
  fragment: `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float w=abs(2.*uv.x-1.);
 float stria=.5+.5*cos(52.*uv.x+2.*sin(uv.y*4.)+sin(uv.x*24.));
 float fibers=.5+.5*sin(uv.x*168.+uv.y*5.);
 float rim=smoothstep(.82,1.,w);
 color*=mix(vec3(.43,.083,.068),vec3(1.,.97,.93),smoothstep(.04,.84,uv.y));
 color*=.76+.15*stria+.064*fibers+.15*rim;
 color+=vec3(.061,.022,.016)*smoothstep(.52,.99,uv.y);
}`,
});
export function lily(parts, pool, throat) {
  const g = pool.geometry;
  const [x, y, z] = center;
  function add(geometry, matrix, color, snippet, emission = 0) {
    const name = 'lily-' + parts.length;
    parts.push({
      name,
      label: name,
      matrix,
      geometry,
      castShadow: true,
      material: {
        metallic: 0,
        roughness: 0.51,
        color,
        doubleSided: true,
        emission,
        ...(snippet
          ? {
              snippet,
            }
          : {}),
      },
    });
  }
  const _transform = mat4.fromTranslation(mat4.create(), center);
  const disc = curved(176, 40, (u, v) => {
    const a = 3.53 + 6.07 * u,
      edge = Math.max(0, (v - 0.61) / 0.39);
    const r =
      0.044 * (0.002 + 0.998 * v) * (1 + 0.022 * Math.sin(9 * a) + 0.011 * Math.sin(25 * a) + 0.005 * Math.sin(41 * a));
    const h =
      edge * edge * (-0.00036 + 0.00073 * Math.sin(6 * a) + 0.0005 * Math.cos(15 * a) + 0.00014 * Math.cos(20 * a));
    return [r * Math.cos(a), h, r * 0.94 * Math.sin(a)];
  });
  add(disc, _transform, [0.042, 0.149, 0.017], skin);
  parts.at(-1).material.roughness = 0.39;
  // Small flattened beads on the leaf away from toes. Keep the same pad transform.
  const waterBead = normalizeMaterialSnippet({
    fragment: `
 void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
  float a=-uv.x*6.283185,b=uv.y*3.141593;
  vec3 k=vec3(cos(a)*sin(b),cos(b),sin(a)*sin(b));
  float sunspot=pow(max(0.,dot(k,normalize(vec3(-.53,.81,.35)))),49.);
  float windowLight=pow(max(0.,dot(k,normalize(vec3(.36,.63,.74)))),16.);
  color=vec3(.021,.048,.013)+vec3(.105,.167,.023)*smoothstep(.49,.72,uv.y);
  color+=vec3(.79,.86,.87)*windowLight+vec3(1.,.82,.57)*sunspot;
 }`,
  });
  const drop = sphere(24, 16);
  for (const [dx, dz, r] of [
    [0.029, 0.006, 0.0013],
    [0.031, 0.004, 0.00052],
    [-0.026, 0.017, 0.00094],
    [-0.025, 0.019, 0.00045],
    [0.021, -0.018, 0.00064],
    [-0.003, 0.032, 0.00063],
  ]) {
    const bead = mat4.clone(_transform);
    mat4.translate(bead, bead, [dx, 0.18 * r, dz]);
    mat4.scale(bead, bead, [r, 0.71 * r, r]);
    add(drop, bead, [0.038, 0.102, 0.046], waterBead);
    Object.assign(parts.at(-1).material, {
      tag: 'unlit',
      roughness: 0.075,
      metallic: 0,
    });
  }
  const firstFlower = parts.length;
  const flower = [x + 0.068, y, z - 0.013];
  const [fx, , fz] = flower;
  const base = mat4.fromTranslation(mat4.create(), flower);
  const stem = surface(24, 16, (u, v) => {
    const a = 2 * Math.PI * u,
      r = 0.0018 + 0.004 * v ** 8;
    return {
      position: [r * Math.cos(a) - 0.007 * (1 - v) ** 2, -0.029 + 0.031 * v, r * Math.sin(a)],
      normal: [Math.cos(a), 0, Math.sin(a)],
    };
  });
  add(stem, base, [0.065, 0.122, 0.012]);
  parts.at(-1).name = 'lily-stem';
  const cradle = mat4.clone(base);
  mat4.translate(cradle, cradle, [0.005, 0.0001, -0.002]);
  mat4.rotateY(cradle, cradle, -1.42);
  mat4.scale(cradle, cradle, [0.6, 0.58, 0.61]);
  const support = normalizeMaterialSnippet({
    fragment:
      leafCode +
      `
 color*=.13+.87*smoothstep(.32,.95,r);
}`,
  });
  add(disc, cradle, [0.037, 0.105, 0.019], support);
  const greenCup = mat4.clone(base);
  mat4.translate(greenCup, greenCup, [0, 0.0001, 0]);
  mat4.scale(greenCup, greenCup, [0.011, 0.0018, 0.011]);
  add(sphere(36, 18), greenCup, [0.036, 0.092, 0.012], null);
  for (let j = 0; j < 7; j++) {
    const a = (j * 2 * Math.PI) / 7 + 0.22;
    const sepals = surface(12, 16, (u, v) => {
      const w = 2 * u - 1,
        rad = 0.001 + 0.015 * v,
        side = 0.0068 * w * Math.sin(0.01 + 3.12 * v);
      const h = -0.0023 + 0.0038 * Math.sin(1.65 * v) + 0.0013 * w * w + 0.0018 * v ** 4;
      return {
        position: [rad * Math.cos(a) - side * Math.sin(a), h, rad * Math.sin(a) + side * Math.cos(a)],
        normal: [-0.2 * Math.cos(a), 1, -0.2 * Math.sin(a)],
      };
    });
    add(sepals, base, [0.026, 0.065, 0.009]);
    parts.at(-1).material.roughness = 0.62;
  }
  for (let ring = 0; ring < 4; ring++) {
    const count = [12, 11, 9, 7][ring];
    for (let j = 0; j < count; j++) {
      const seed = j * 13.737 + ring * 7.17;
      const a = (Math.PI * 2 * j) / count + ring * 0.78 + 0.064 * Math.sin(seed);
      const reach = [0.023, 0.0195, 0.0145, 0.0095][ring] * (1 + 0.072 * Math.cos(seed));
      const rise = [0.006, 0.009, 0.012, 0.014][ring] * (1 + 0.16 * Math.sin(seed * 2.7));
      const mesh = curved(18, 30, (u, v) => {
        const w = 2 * u - 1,
          k = Math.sin(Math.PI * (0.008 + 0.985 * v)) ** 0.78;
        const rad = 0.002 + reach * v;
        const across = (w + 0.14 * v * Math.sin(seed)) * k * (0.00585 - ring * 0.00084);
        const h =
          0.0012 +
          ring * 0.00067 +
          rise * (0.62 * v + 0.38 * v * v) +
          0.00115 * w * w * k +
          0.00078 * w * v * Math.sin(seed) -
          0.00024 * k * Math.cos(7 * w);
        return [rad * Math.cos(a) - across * Math.sin(a), h, rad * Math.sin(a) + across * Math.cos(a)];
      });
      add(
        mesh,
        mat4.clone(base),
        [0.96, 0.31 + ring * 0.12 + 0.044 * Math.sin(seed), 0.39 + ring * 0.119],
        petal,
        0.019,
      );
      parts.at(-1).material.roughness = 0.65;
    }
  }
  const bud = sphere(14, 10);
  const cup = mat4.clone(base);
  mat4.translate(cup, cup, [0, 0.005, 0]);
  mat4.scale(cup, cup, [0.0053, 0.0034, 0.0053]);
  add(bud, cup, [0.74, 0.21, 0.016], null, 0.045);
  for (let j = 0; j < 51; j++) {
    const a = j * 2.39996,
      fraction = Math.sqrt(j / 51),
      r = 0.0043 * fraction;
    const mat = mat4.clone(base);
    mat4.translate(mat, mat, [r * Math.cos(a), 0.0097 + 0.00065 * Math.cos(17 * j), r * Math.sin(a)]);
    mat4.rotateY(mat, mat, -a);
    mat4.rotateZ(mat, mat, -0.49 * fraction);
    mat4.scale(mat, mat, [0.00048, 0.0039 + 0.0016 * fraction + 0.00061 * Math.sin(14 * j), 0.00045]);
    add(bud, mat, [0.99, 0.29 + 0.22 * fraction, 0.012], null, 0.115);
  }
  const floating = parts.slice(firstFlower).map((part) => [part.matrix, mat4.clone(part.matrix)]);
  const fixed = parts.slice(0, firstFlower).map((part) => [part.matrix, mat4.clone(part.matrix)]);
  function height(a, b) {
    const index =
      (Math.round(((b + 10.152) / 0.3 + 0.5) * 132) * 217 + Math.round(((a + 0.039) / 0.486 + 0.5) * 216)) * 3 + 1;
    let h = g.positions[index];
    for (let i = 0; i < 8; i++) h += pool.morph.weights[i] * g.morphTargets[i].positions[index];
    return h;
  }
  const transform = mat4.create();
  return (t) => {
    const east = height(x + 0.028, z),
      west = height(x - 0.028, z),
      north = height(x, z - 0.028),
      south = height(x, z + 0.028);
    mat4.fromTranslation(transform, [x, 0.00136 + (east + west + north + south) * 0.25, z]);
    mat4.rotateZ(transform, transform, (east - west) * 10);
    mat4.rotateX(transform, transform, (north - south) * 10);
    mat4.translate(transform, transform, [-x, -y, -z]);
    for (const [matrix, rest] of fixed) mat4.multiply(matrix, transform, rest);
    const level = height(fx, fz);
    mat4.fromTranslation(transform, [fx, level + 0.00112, fz]);
    mat4.rotateZ(transform, transform, (height(fx + 0.016, fz) - height(fx - 0.016, fz)) * 16);
    mat4.rotateX(transform, transform, (height(fx, fz - 0.016) - height(fx, fz + 0.016)) * 16);
    mat4.translate(transform, transform, [-fx, -y, -fz]);
    for (const [matrix, rest] of floating) mat4.multiply(matrix, transform, rest);
    const breath =
      (0.078 + 0.025 * Math.sin(2.31 * t)) * Math.sin(t * 6.5 + 0.56 * Math.sin(3 * t)) + 0.018 * Math.sin(t * 13.1);
    mat4.scale(throat.matrix, throat.matrix, [1, 1 + breath, 1 + breath * 0.4]);
    throat.matrix[13] -= 0.006 * breath;
  };
}
