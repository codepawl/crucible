import { seededRandom } from './seeded-random.js';
import { floatToHalf } from './volume-grid.js';
import { localVolumeFractalNoise } from './local-volume-noise.js';

// Work in a unit cube. Rasterize only the neighbourhood of each lobe, so thousands
// of small lobes add detail without testing every voxel against every sphere.
function stamp(field, count, x, y, z, radius) {
  const reach = radius + 0.07;
  const first = center => Math.max(0, Math.floor((center - reach) * count));
  const last = center => Math.min(count, Math.ceil((center + reach) * count));
  const startX = first(x);
  const startY = first(y);
  const endX = last(x);
  const endY = last(y);
  const endZ = last(z);
  for (let k = first(z); k < endZ; k++) {
    const dz = (k + 0.5) / count - z;
    for (let j = startY; j < endY; j++) {
      const dy = (j + 0.5) / count - y;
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

function smooth(value) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

function makeGrid(cloud) {
  const { resolution: count, seed, erosion, coverage } = cloud;
  const density = new Uint16Array(count ** 3);
  if (coverage > 0) {
    const field = new Float32Array(density.length).fill(-1);
    growBank(field, cloud);
    const offset = seededRandom(0, 4, seed) * 128;
    const edge = index => Math.min(index, count - 1 - index) / count;
    for (let index = 0; index < density.length; index++) {
      if (field[index] <= -0.07) continue;
      const x = index % count;
      const y = Math.floor(index / count) % count;
      const z = Math.floor(index / (count * count));
      const fade = smooth(Math.min(edge(x), edge(y), edge(z)) / 0.09);
      const noise = localVolumeFractalNoise(offset + x * 14 / count, y * 14 / count, z * 14 / count, 4);
      const depth = field[index] + erosion * (noise - 0.58) * 0.16;
      density[index] = floatToHalf(fade * smooth((depth + 0.009) / 0.028) * smooth(coverage * 10));
    }
  }
  return { resolution: [count, count, count], channels: { density } };
}

// A scene has one grid. Translating it or moving the camera reuses the same texture.
let lastKey;
let lastGrid;

export function cloudBankGrid(cloud) {
  const key = [cloud.seed, cloud.coverage, cloud.resolution, cloud.erosion].join('/');
  const cached = key === lastKey ? lastGrid?.deref() : null;
  if (cached) return cached;
  const grid = makeGrid(cloud);
  lastGrid = new WeakRef(grid);
  lastKey = key;
  return grid;
}
