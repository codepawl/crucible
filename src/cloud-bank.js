import { seededRandom } from './seeded-random.js';
import { floatToHalf } from './volume-grid.js';
import { localVolumeFractalNoise } from './local-volume-noise.js';

// Work in a unit cube. Rasterize only the neighbourhood of each lobe, so thousands
// of small lobes add detail without testing every voxel against every sphere.
function stamp(field, count, x, y, z, radius, padding = 0.07, height = 1) {
  const reach = radius + padding;
  const first = center => Math.max(0, Math.floor((center - reach) * count));
  const last = center => Math.min(count, Math.ceil((center + reach) * count));
  const startX = first(x);
  const startY = Math.max(0, Math.floor((y - reach * height) * count));
  const endX = last(x);
  const endY = Math.min(count, Math.ceil((y + reach * height) * count));
  const endZ = last(z);
  for (let k = first(z); k < endZ; k++) {
    const dz = (k + 0.5) / count - z;
    for (let j = startY; j < endY; j++) {
      const dy = ((j + 0.5) / count - y) / height;
      const cross = dz * dz + dy * dy;
      if (cross >= reach * reach) continue;
      let index = (k * count + j) * count + startX;
      for (let i = startX; i < endX; i++, index++) {
        const dx = (i + 0.5) / count - x;
        field[index] = Math.max(field[index], radius - Math.sqrt(cross + dx * dx));
      }
    }
  }
}

function growBank(field, { seed, coverage, resolution }) {
  let draw = 0;
  const random = () => seededRandom(draw++, 7, seed);
  function grow(x, y, z, radius, level) {
    stamp(field, resolution, x, y, z, radius);
    if (level === 0) return;
    for (let child = 0; child < 6; child++) {
      const angle = random() * 2 * Math.PI;
      const rise = 1.65 * random() - 0.65;
      const reach = radius * (0.65 + 0.28 * random());
      const spread = reach * Math.sqrt(1 - rise * rise);
      grow(x + Math.cos(angle) * spread, y + rise * reach, z + Math.sin(angle) * spread,
        radius * (0.32 + 0.21 * random()), level - 1);
    }
  }
  const groups = Math.ceil(coverage * 22);
  for (let group = 0; group < groups; group++) {
    const x = group === 0 ? 0.5 : 0.08 + 0.84 * random();
    const z = group === 0 ? 0.48 : 0.08 + 0.84 * random();
    const radius = (0.09 + random() * 0.09) * (0.55 + coverage);
    const y = 0.18 + 0.17 * random() + radius * 0.45;
    grow(x, y, z, radius, 3);
    grow(x + radius * (random() - 0.5), y + radius * (0.6 + random()), z, radius * 0.76, 3);
  }
}

// The field spans a wide, shallow box. Scale heights by three so the lobes
// stay round in a 3:1:3 box. Leave a winding gap between the higher towers.
function growField(field, { seed, coverage, resolution }) {
  let draw = 0;
  const random = () => seededRandom(draw++, 13, seed);
  function cluster(x, y, z, radius, level) {
    stamp(field, resolution, x, y, z, radius, 0.021, 3);
    if (!level) return;
    for (let i = 0; i < 7; i++) {
      const angle = 2 * Math.PI * random();
      const rise = 1.5 * random() - 0.5;
      const reach = radius * (0.7 + 0.3 * random());
      const spread = reach * Math.sqrt(1 - rise * rise);
      cluster(x + spread * Math.cos(angle), y + 3 * rise * reach, z + spread * Math.sin(angle),
        radius * (0.3 + 0.28 * random()), level - 1);
    }
  }
  for (let i = 0; i < Math.ceil(coverage * 250); i++) {
    cluster(random(), 0.11 + 0.09 * random(), random(), 0.038 + 0.045 * random(), 1);
  }
  // At overcast settings, fill gaps underneath the broken deck. Keep this
  // layer on its own random stream so changing it never moves the towers.
  for (let i = 0; i < Math.ceil((coverage - 0.6) * 700); i++) {
    stamp(field, resolution, seededRandom(i, 23, seed), 0.085, seededRandom(i, 24, seed), 0.062, 0.021);
  }
  for (let i = 0; i < Math.ceil(coverage * 85); i++) {
    const z = random();
    const side = i % 2 ? 1 : -1;
    const x = 0.5 + 0.055 * Math.sin(z * 10) + side * (0.092 + random() * 0.38);
    const radius = 0.032 + random() * 0.048;
    const height = 0.28 + 0.32 * random();
    cluster(x, 0.26, z, radius * 1.24, 2);
    cluster(x, height, z, radius, 2);
    cluster(x + radius * (random() - 0.5), height + radius * 2.8, z, radius * 0.7, 2);
  }
}

function smooth(value) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

// A small seeded table keeps the eight corner reads per octave in cache.
// The prime strides decorrelate rows and slices without a full 3D noise grid.
function fieldNoise(seed) {
  const table = Float32Array.from({ length: 65536 }, (_, i) => seededRandom(i, 17, seed));
  function row(index, t) {
    return table[index & 65535] * (1 - t) + table[(index + 1) & 65535] * t;
  }
  function plane(index, tx, ty) {
    return row(index, tx) * (1 - ty) + row(index + 397, tx) * ty;
  }
  return (x, y, z) => {
    let sum = 0;
    for (let weight = 1; weight >= 0.125; weight *= 0.5) {
      const i = Math.floor(x);
      const j = Math.floor(y);
      const k = Math.floor(z);
      const base = i + 397 * j + 7919 * k;
      const tx = smooth(x - i);
      const ty = smooth(y - j);
      const tz = smooth(z - k);
      sum += weight * (plane(base, tx, ty) * (1 - tz) + plane(base + 7919, tx, ty) * tz);
      x *= 2;
      y *= 2;
      z *= 2;
    }
    return sum / 1.875;
  };
}

function makeGrid(cloud) {
  const { resolution: count, seed, erosion, coverage } = cloud;
  const density = new Uint16Array(count ** 3);
  if (coverage > 0) {
    const field = new Float32Array(density.length).fill(-1);
    const wide = cloud.layout === 'field';
    if (wide) growField(field, cloud);
    else growBank(field, cloud);
    const sample = wide && erosion ? fieldNoise(seed) : null;
    const amplitude = erosion * (wide ? 0.038 : 0.16);
    const bias = wide ? 0.004 : 0.009;
    const width = wide ? 0.012 : 0.028;
    const strength = smooth(coverage * 10);
    // Noise is in [0,1]. Only the shell between these distances needs noise.
    const empty = Math.max(wide ? -0.021 : -0.07, -bias - amplitude * 0.42);
    const solid = width - bias + amplitude * 0.58;
    const offset = seededRandom(0, 4, seed) * 128;
    const edge = index => Math.min(index, count - 1 - index) / count;
    for (let index = 0; index < density.length; index++) {
      if (field[index] <= empty) continue;
      const x = index % count;
      const y = Math.floor(index / count) % count;
      const z = Math.floor(index / (count * count));
      const fade = smooth(Math.min(edge(x), edge(y), edge(z)) / (wide ? 0.045 : 0.09));
      let depth = field[index];
      if (depth < solid && amplitude > 0) {
        const noise = sample
          ? sample(x * 46 / count, y * 16 / count, z * 46 / count)
          : localVolumeFractalNoise(offset + x * 14 / count, y * 14 / count, z * 14 / count, 4);
        depth += amplitude * (noise - 0.58);
      }
      density[index] = floatToHalf(fade * smooth((depth + bias) / width) * strength);
    }
  }
  return { resolution: [count, count, count], channels: { density } };
}

// A scene has one grid. Translating it or moving the camera reuses the same texture.
let lastKey;
let lastGrid;

export function cloudBankGrid(cloud) {
  const key = [cloud.layout, cloud.seed, cloud.coverage, cloud.resolution, cloud.erosion].join('/');
  const cached = key === lastKey ? lastGrid?.deref() : null;
  if (cached) return cached;
  const grid = makeGrid(cloud);
  lastGrid = new WeakRef(grid);
  lastKey = key;
  return grid;
}
