import { createWaterfall } from '../../src/nature.js';
import { stages } from './pond-jet.mjs';
import { terrainCascade } from './pond-shelf.mjs';
const requested = Number(new URLSearchParams(globalThis.location?.search).get('flow'));
export const flowRate = ([0.75, 1.2, 1.65].includes(requested) ? requested : 1.65) / 1000;
export const { jets, shelves, surfaces, layers, sections } = terrainCascade(flowRate);
export const cascade = createWaterfall({
  jets,
  flowRate,
  pool: {
    center: [-0.039, stages[2].base, -10.152],
    width: 0.486,
    depth: 0.3,
  },
});
import { normalizeMaterialSnippet } from '../../src/material-snippet.js';
// Extend the back of the pool in the same mesh, keeping the original grid
// indices for the floating leaves and the wave sources near the landing.
function extendBasin(mesh) {
  const columns = 217,
    rows = 72,
    count = columns * rows;
  const first = mesh.positions.length / 3;
  const extend = (source, channels) => {
    const out = new Float32Array(source.length + count * channels);
    out.set(source);
    return out;
  };
  mesh.positions = extend(mesh.positions, 3);
  mesh.normals = extend(mesh.normals, 3);
  mesh.uvs = extend(mesh.uvs, 2);
  for (const target of mesh.morphTargets) target.positions = extend(target.positions, 3);
  const indices = new Uint32Array(mesh.indices.length + 6 * rows * (columns - 1));
  indices.set(mesh.indices);
  let write = mesh.indices.length;
  for (let row = 1; row <= rows; row++) {
    const start = first + (row - 1) * columns,
      previous = row === 1 ? 0 : start - columns;
    for (let col = 0; col < columns; col++) {
      const i = start + col,
        x = mesh.positions[col * 3],
        z = mesh.positions[col * 3 + 2] - (0.249 * row) / rows;
      mesh.positions.set([x, stages[2].base, z], 3 * i);
      mesh.normals[3 * i + 1] = 1;
      if (col === columns - 1) continue;
      indices.set([i, previous + col, i + 1, i + 1, previous + col, previous + col + 1], write);
      write += 6;
    }
  }
  mesh.indices = indices;
  for (let i = 0; i < mesh.positions.length / 3; i++) {
    const x = mesh.positions[3 * i],
      z = mesh.positions[3 * i + 2];
    if (z >= -10.212) continue;
    const t = Math.min(1, (-10.212 - z) / 0.072),
      ramp = t * t * (3 - 2 * t);
    const side = Math.min(1, Math.max(0, 1 - ((x + 0.039) / 0.243) ** 2));
    const back = Math.min(1, Math.max(0, (z + 10.551) / 0.045));
    mesh.uvs[2 * i + 1] = Math.max(mesh.uvs[2 * i + 1], ramp * side * back);
    if (z >= -10.26) continue;
    const blend = Math.min(1, (-10.26 - z) / 0.042);
    for (let k = 0; k < 4; k++) {
      const distance = Math.hypot(x + 0.135 - 0.064 * k, z + 10.228);
      const phase = (106 + 19 * k) * distance + 0.38 * Math.sin(x * 160 + z * 79 + k);
      const amp = 0.0019 * Math.exp(-distance / 0.103) * side * back;
      for (const j of [0, 1]) {
        const a = mesh.morphTargets[k * 2 + j].positions;
        const value = amp * (j ? Math.cos(phase) : Math.sin(phase));
        a[3 * i + 1] += blend * (value - a[3 * i + 1]);
      }
    }
  }
}
// A broad pad suppresses short waves. Keep a shared heave component
// in the mesh under each leaf and blend back into the free waves at its edge.
const bed = cascade.parts.find((part) => part.label === 'waterfall-pool').geometry;
extendBasin(bed);
for (const [cx, cz, r] of [
  [-0.164, -10.157, 0.046],
  [-0.091, -10.172, 0.028],
]) {
  const i =
    3 * (217 * Math.round(((cz + 10.152) / 0.3 + 0.5) * 132) + Math.round(((cx + 0.039) / 0.486 + 0.5) * 216)) + 1;
  const heave = bed.morphTargets.map((transform) => transform.positions[i] * 0.33);
  for (const part of cascade.parts.filter((_part) => ['waterfall-pool', 'waterfall-foam'].includes(_part.label))) {
    const { positions: a, morphTargets } = part.geometry;
    for (let j = 0; j < a.length; j += 3) {
      const distance = Math.hypot(a[j] - cx, a[j + 2] - cz);
      if (distance > r + 0.013) continue;
      const u = Math.max(0, (distance - r) / 0.013);
      const other = Math.hypot(a[j] + 0.164, a[j + 2] + 10.157);
      const edge = Math.max(0, Math.min(1, (other - 0.043) / 0.006));
      const weight = (1 - u * u * (3 - 2 * u)) * (r < 0.03 ? edge * edge * (3 - 2 * edge) : 1);
      a[j + 1] += weight * (stages[2].base - a[j + 1]) * 0.91;
      for (let k = 0; k < 8; k++) {
        const data = morphTargets[k].positions;
        data[j + 1] += weight * (heave[k] - 0.957 * data[j + 1]);
      }
    }
  }
}
// Keep all original rows around the pads. Bend the last rows down to
// the lower pond, with no separate seam or transparent front cutout.
for (let j = 0; j < bed.positions.length; j += 3) {
  const x = bed.positions[j],
    z = bed.positions[j + 2];
  // Carry the left shore into the notch between the two foreground stones.
  const left = Math.max(0, Math.min(1, (-x - 0.215) / 0.067));
  const near = Math.max(0, Math.min(1, (z + 10.218) / 0.098));
  const shore = left * left * near;
  bed.positions[j] -= 0.155 * shore;
  const bank = Math.min(1, Math.max(0, (-bed.positions[j] - 0.203) / 0.127));
  const slope = bank * bank * (3 - 2 * bank);
  bed.positions[j + 1] -= 0.049 * slope * near;
  const side = (j / 3) * 2 + 1;
  bed.uvs[side] = Math.max(bed.uvs[side], near * (1 - left ** 6));
  if (z <= -10.102) continue;
  const u = Math.min(1, (z + 10.102) / 0.1);
  const reach = u * u * (3 - 2 * u);
  const w = (x + 0.039) / 0.243;
  const lip = Math.max(0, (u - 0.59) / 0.41);
  bed.positions[j + 2] +=
    0.191 * reach - 0.036 * w * w * reach + 0.004 * Math.sin(x * 76) * reach + 0.073 * shore * reach;
  bed.positions[j + 1] -= (0.149 - 0.049 * slope * near) * lip * lip + 0.002 * reach * Math.sin(171 * x);
  const uv = (j / 3) * 2 + 1;
  bed.uvs[uv] = Math.max(bed.uvs[uv], (1 - w * w) * Math.min(1, u * 6));
}
const spill = normalizeMaterialSnippet({
  fragment: `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p,float t){
 float churn=sin(p.x*622.+sin(261.*p.z-11.*t)*2.4)*sin(p.z*713.-29.*t+sin(423.*p.x));
 float fizz=smoothstep(.018,.21,uv.y)*(1.-smoothstep(.29,.79,uv.y))*(1.-smoothstep(.474,.49,p.y));
 float w=sin(344.*p.x+2.1*sin(138.*p.x+162.*p.z-17.*t)+2.3*sin(156.*p.z+97.*p.x-25.*t));
 float shine=pow(.5+.5*w,6.)*(.55+.45*sin(540.*p.x-33.*t));
 color=vec3(.062,.095,.097)+vec3(.62,.76,.80)*(.046*w+.25*shine+.11*(1.-uv.y));
 float wash=fizz*(.28+.51*smoothstep(-.23,.56,churn)+.19*w);
 color+=vec3(.44,.52,.54)*wash+vec3(.035,.056,.061)*(.7+.3*churn);
 alpha*=smoothstep(.0,.055,min(uv.x,1.-uv.x))*.98*smoothstep(.0,.07,min(uv.y,1.-uv.y));
}`,
});
for (const [j, geometry] of surfaces.entries()) {
  const name = 'spillway-' + j;
  cascade.parts.push({
    name,
    label: name,
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    geometry,
    castShadow: false,
    material: {
      tag: 'unlit',
      metallic: 0,
      roughness: 0.2,
      color: [1, 1, 1],
      doubleSided: true,
      alphaMode: 'blend',
      snippet: spill,
    },
  });
}
export function recessShelf(part) {
  if (!part.label.startsWith('fallstone')) return;
  const a = part.geometry.positions;
  for (let i = 0; i < a.length; i += 3) {
    const x = a[i],
      y = a[i + 1],
      z = a[i + 2];
    const distance = ((x + 0.039) / 0.242) ** 2 + ((z + 10.152) / 0.15) ** 2;
    const gate = (v) => Math.max(0, Math.min(1, v));
    const top =
      gate((x + 0.403) / 0.062) * gate((-0.041 - x) / 0.045) * gate((z + 11.04) / 0.065) * gate((-10.704 - z) / 0.055);
    const bed = 0.458 - 0.27 * Math.max(0, z + 10.92);
    a[i + 1] -= Math.max(0, y - bed) * top;
    const mid =
      gate((x + 0.25) / 0.035) * gate((0.04 - x) / 0.044) * gate((z + 10.788) / 0.042) * gate((-10.638 - z) / 0.042);
    a[i + 1] -= Math.max(0, a[i + 1] - 0.427) * mid;
    const lip =
      gate((x + 0.215) / 0.05) * gate((0.095 - x) / 0.054) * gate((z + 10.583) / 0.038) * gate((-10.401 - z) / 0.04);
    a[i + 1] -= Math.max(0, a[i + 1] - 0.342) * lip;
    const rear =
      gate((-10.225 - z) / 0.06) * gate((z + 10.505) / 0.065) * gate((x + 0.255) / 0.062) * gate((0.193 - x) / 0.058);
    if (y < 0.19) a[i + 1] -= 0.019 * Math.max(rear, gate(3 * (1 - distance)));
  }
}

// Project the same soft gaps in the canopy along the key onto stone,
// moss and transparent water. The renderer supplies rock self-shadowing.
