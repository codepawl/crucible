import { normalizeMaterialSnippet } from './material-snippet.js';

// Pin each cap to a sample of the animated basin. Copying the local wave
// coefficients keeps the meniscus attached even when the viewer seeks back.
export function foamCaps(pool, width, depth) {
  const { positions: bed, uvs: mask, morphTargets } = pool.geometry;
  const positions = [], normals = [], uvs = [], indices = [];
  const targets = morphTargets.map(() => []);
  let state = 4857;
  const random = () => ((state = Math.imul(1664525, state) + 1013904223 >>> 0) / 4294967296);
  const scale = Math.min(.0024, width / 216, depth / 132);
  for (let i = 0; i < mask.length / 2 && positions.length < 3 * 9 * 2600; i++) {
    if (mask[2 * i + 1] < .1 || random() > Math.min(.87, mask[2 * i] * .94)) continue;
    const base = positions.length / 3;
    const x = bed[3 * i] + scale * (random() - .5);
    const z = bed[3 * i + 2] + scale * (random() - .5);
    const radius = scale * (.27 + .81 * random() ** 2);
    for (let k = 0; k <= 8; k++) {
      const a = k * Math.PI / 4;
      const dx = k ? Math.cos(a) : 0;
      const dz = k ? Math.sin(a) : 0;
      positions.push(x + dx * radius, bed[3 * i + 1] + radius * (k ? .04 : .78), z + dz * radius);
      normals.push(dx * .8, k ? .6 : 1, dz * .8);
      uvs.push(dx, dz);
      targets.forEach((deltas, j) => deltas.push(0, morphTargets[j].positions[3 * i + 1], 0));
      if (k) indices.push(base, base + k % 8 + 1, base + k);
    }
  }
  if (!positions.length) return [];
  const geometry = {
    positions: new Float32Array(positions), normals: new Float32Array(normals),
    indices: new Uint32Array(indices), uvs: new Float32Array(uvs),
    morphTargets: targets.map(data => ({ positions: new Float32Array(data) })),
  };
  const snippet = normalizeMaterialSnippet({ fragment: `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float r=length(uv);
 float edge=smoothstep(.48,.86,r);
 float gleam=exp(-10.*dot(uv+vec2(.39,.32),uv+vec2(.39,.32)));
 float pulse=.64+.36*sin(t*9.+p.x*163.+p.z*107.);
 color=vec3(.82,.93,1.)*(.09+.49*edge+1.26*gleam);
 alpha*=(.42+.46*edge+.27*gleam)*pulse;
}` });
  const name = 'waterfall-foam';
  return [{ part: { ...pool, name, label: name, geometry, material: { ...pool.material, snippet } }, seek() {} }];
}
