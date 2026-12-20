import { foamCaps } from './waterfall-foam.js';
import { spray } from './waterfall-spray.js';
import { mat4 } from 'gl-matrix';
import { surface } from './geometry.js';
import { normalizeMaterialSnippet } from './material-snippet.js';
import { sampleWaterJet } from './physics-water-jet.js';
import { boundedNumber, rejectUnknownKeys } from './physics-values.js';
import { routeWaterfallFlow } from './waterfall-flow.js';
import { cascadeFragment, sheetFragment, poolFragment } from './waterfall-material.js';

function point(values, name) {
  if (!Array.isArray(values) || values.length !== 3) throw new TypeError(name + ' needs [x, y, z] in metres.');
  for (const v of values) boundedNumber(v, name, -1000, 1000, 0);
  return values;
}

// Each pair encodes a travelling wave, sin(phase - frequency * seconds).
function patch(name, columns, rows, rates, sample, snippet) {
  const length = (columns + 1) * (rows + 1);
  const uvs = new Float32Array(length * 2);
  const targets = Array.from({ length: rates.length * 2 }, () => ({ positions: new Float32Array(length * 3) }));
  let index = 0;
  const geometry = surface(columns, rows, (u, v) => {
    const { position, normal, uv } = sample(u, v, (mode, phase, dx, dy, dz) => {
      const offset = index * 3;
      for (let k = 0; k < 2; k++) {
        const a = k ? Math.cos(phase) : Math.sin(phase);
        const data = targets[2 * mode + k].positions;
        data[offset] += dx * a;
        data[offset + 1] += dy * a;
        data[offset + 2] += dz * a;
      }
    });
    uvs.set(uv, index++ * 2);
    return { position, normal };
  });
  geometry.uvs = uvs;
  geometry.morphTargets = targets;
  const weights = new Float32Array(targets.length);
  const material = { tag: 'unlit', metallic: 0, roughness: .25, color: [1, 1, 1], alphaMode: 'blend', doubleSided: true, snippet };
  const part = { name, label: name, geometry, matrix: mat4.create(), castShadow: false, material, morph: { weights } };
  return { part, seek(seconds) {
    rates.forEach((rate, i) => {
      weights[2 * i] = Math.cos(seconds * rate);
      weights[2 * i + 1] = -Math.sin(seconds * rate);
    });
  } };
}

export function jetPath(jet) {
  rejectUnknownKeys(jet, ['lip', 'hit', 'width', 'downwardSpeed', 'flowWeight', 'edge'], 'jet');
  const { lip, hit, width, downwardSpeed = 0.15 } = jet;
  const { flowWeight, edge } = jet;
  if (edge !== undefined) {
    if (!Array.isArray(edge) || edge.length !== 25) throw new RangeError('Pass 25 XZ samples for the water edge.');
    for (const pair of edge) {
      if (!Array.isArray(pair) || pair.length !== 2) throw new RangeError('Pass edge points as [x, z].');
      for (const value of pair) boundedNumber(value, 'edge coordinate', -1000, 1000, 0);
    }
  }
  if (flowWeight !== undefined) boundedNumber(flowWeight, 'flowWeight', 0, 1000, 1, true);
  const [x, y, z] = point(lip, 'lip');
  const [endX, endY, endZ] = point(hit, 'hit');
  boundedNumber(width, 'width', .002, 1, .04);
  boundedNumber(y - endY, 'drop', .005, 5, .2);
  boundedNumber(downwardSpeed, 'downwardSpeed', .001, 10, .15);
  const { time } = sampleWaterJet({ drop: y - endY, downwardSpeed });
  const dx = endX - x, dz = endZ - z;
  const distance = Math.hypot(dx, dz);
  const horizontalSpeed = distance / time;
  const outletSpeed = Math.hypot(horizontalSpeed, downwardSpeed);
  return { flowWeight, edge, x, y, z, endY, dx, dz, distance, time, horizontalSpeed, downwardSpeed, outletSpeed, width };
}

function stream(path, index, shader, flow) {
  const { x, y, z, endY, dx, dz, distance, time, horizontalSpeed, downwardSpeed, outletSpeed, width } = path;
  if (flow) {
    shader = normalizeMaterialSnippet({ fragment: sheetFragment, uniforms: {
      sheetDepth: flow.sample(0).depth, jetSpeed: outletSpeed, jetDown: downwardSpeed, flightTime: time,
    } });
  }
  const right = distance ? dz / distance : 1, back = distance ? -dx / distance : 0;
  const rates = [14.4, 24.7, 35.2, 48.3];
  return patch('waterfall-' + index, 24, 68, rates, (u, v, wave) => {
    const age = v * time;
    const state = flow ? flow.sample(v) : sampleWaterJet({ time: age, horizontalSpeed, downwardSpeed });
    const w = flow ? state.width : width * state.radiusScale;
    const motion = flow ? .08 + .92 * Math.sin(v * 2.05) : 1;
    const amp = Math.min(w, y - endY) * Math.sin(Math.PI * v) ** .68 * motion;
    rates.forEach((rate, k) => {
      const phase = rate * age + index * 13 + 2 * k + (2 + k * 4) * u + Math.sin(16 * u + k);
      const a = amp * (.24 / (k + 1));
      wave(k, phase, a * (right + back), .32 * a, a * (back - right));
    });
    const span = (u - .5) * w * (flow ? 1 : 1 + .13 * Math.sin(37 * v + index));
    const curl = motion * w * .18 * Math.sin(19 * u + index + 8 * v + Math.sin(v * 27));
    return { position: [x + dx * v + right * span - back * curl, y - state.drop, z + dz * v + back * span + right * curl],
      normal: [-back, 0, right], uv: [age, u] };
  }, shader);
}

function basin(pool, jets, flow) {
  rejectUnknownKeys(pool, ['center', 'width', 'depth'], 'pool');
  const [x, y, z] = point(pool.center, 'center');
  const width = boundedNumber(pool.width, 'pool width', .05, 4, .5);
  const depth = boundedNumber(pool.depth, 'pool depth', .05, 4, .3);
  const sources = jets.filter(({ hit }) => Math.abs(hit[1] - y) < .001 &&
    Math.abs(hit[0] - x) < width / 2 && Math.abs(hit[2] - z) < depth / 2);
  if (!sources.length) throw new RangeError('Place at least one hit on the pool at the same height.');
  const rates = [18, 23, 29, 34];
  const poolMesh = patch('waterfall-pool', 216, 132, rates, (u, v, wave) => {
    const px = x + width * (u - .5), pz = z + depth * (v - .5);
    const edge = Math.max(0, 1 - (2 * u - 1) ** 2 - (2 * v - 1) ** 2);
    let offset = 0, foam = 0;
    sources.forEach(({ hit, width: size }, i) => {
      const radiusFromHit = Math.hypot(px - hit[0], pz - hit[2]);
      const power = Math.min(1, Math.sqrt(size / .04));
      const core = Math.exp(-((radiusFromHit / (.017 + size * .34)) ** 2));
      foam += core * power;
      offset += power * (.0011 * core * Math.sin(414 * px + 93 * pz) * Math.sin(571 * pz) + .004 * Math.exp(-(((radiusFromHit - .019) / .008) ** 2)) - .005 * Math.exp(-((radiusFromHit / .01) ** 2)));
      const k = i % rates.length;
      const phase = (106 + k * 19) * radiusFromHit + .38 * Math.sin(px * 160 + pz * 79 + i);
      wave(k, phase, 0, .0028 * power * Math.exp(-radiusFromHit / .087) * Math.min(1, edge * 5), 0);
    });
    return { position: [px, y + offset, pz], normal: [0, 1, 0], uv: [foam, edge] };
  }, normalizeMaterialSnippet({ fragment: poolFragment }));
  const impacts = flow ? [...sources, ...flow.tiers.slice(0, -1).flatMap(tier => tier.outlets.map(i => jets[i]))] : sources;
  const drops = spray(impacts, normalizeMaterialSnippet({ fragment: `
void materialHook(inout vec3 color,inout float alpha,vec2 uv,vec3 p){
 float h=(p.y-uv.x)/uv.y;
 if(h<0.) discard;
 vec3 n=normalize(cross(dFdx(p),dFdy(p)));
 color=vec3(.62,.82,.9)*(.32+1.16*abs(dot(n,vec3(.42,.83,.36))));
 alpha*=.6*smoothstep(.0,.24,h);
}` }));
  return [poolMesh, drops, ...foamCaps(poolMesh.part, width, depth)];
}

/** WebGL2 cascade in metres. Pass the same seconds to seek and renderer.render. */
export function createWaterfall(options) {
  rejectUnknownKeys(options, ['jets', 'pool', 'flowRate'], 'waterfall');
  const { jets, pool } = options;
  if (!Array.isArray(jets) || jets.length < 1 || jets.length > 16) throw new RangeError('Pass 1 to 16 jets.');
  const paths = Array.from(jets, jetPath);
  const flow = options.flowRate === undefined ? undefined : routeWaterfallFlow(paths, options.flowRate);
  const shader = normalizeMaterialSnippet({ fragment: cascadeFragment });
  const patches = paths.map((path, i) => stream(path, i, shader, flow?.jets[i]));
  if (pool !== undefined) patches.push(...basin(pool, jets, flow));
  const parts = patches.map(patch => patch.part);
  const seek = seconds => {
    boundedNumber(seconds, 'seconds', 0, 1e6, 0);
    for (const patch of patches) patch.seek(seconds);
    return parts;
  };
  return { parts: seek(0), seek, ...(flow && { flow }) };
}
