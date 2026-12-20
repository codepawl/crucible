import { createTriangleBins } from '../../src/glaze-webgpu-solid-shell.js';
import { createWebGpuFlip } from '../../src/glaze-webgpu-flip.js';
import { sampling, ultra } from './quality.mjs';
const { size, cellSize, markers, frequency, iterations } = sampling;
const origin = [-0.455, 0.018, -11.07];
const [width, height, depth] = size;
const plane = width * height;
const index = (x, y, z) => 4 * (x + width * y + plane * z);
const layer = (y) => Math.floor((y - origin[1]) / cellSize);

// Rasterize horizontal coverage at voxel centers. The collision shell is
// separate from the wet cells, so an overhanging lip can have air beneath it.
function raster(mesh, write) {
  const { positions, indices } = mesh;
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      component = 3 * indices[i + 2];
    const x0 = positions[a],
      z0 = positions[a + 2];
    const dx = positions[b] - x0,
      dz = positions[b + 2] - z0;
    const ex = positions[component] - x0,
      ez = positions[component + 2] - z0;
    const det = dx * ez - dz * ex;
    if (Math.abs(det) < 1e-11) continue;
    const u0 = (x0 - origin[0]) / cellSize - 0.5,
      v0 = (z0 - origin[2]) / cellSize - 0.5;
    const startX = Math.max(1, Math.ceil(u0 + Math.min(0, dx, ex) / cellSize));
    const endX = Math.min(width - 2, Math.floor(u0 + Math.max(0, dx, ex) / cellSize));
    const startZ = Math.max(1, Math.ceil(v0 + Math.min(0, dz, ez) / cellSize));
    const endZ = Math.min(depth - 2, Math.floor(v0 + Math.max(0, dz, ez) / cellSize));
    for (let x = startX; x <= endX; x++)
      for (let z = startZ; z <= endZ; z++) {
        const u = (((x - u0) * ez - (z - v0) * ex) * cellSize) / det;
        const v = (((z - v0) * dx - (x - u0) * dz) * cellSize) / det;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const blend = (data, stride, channel) =>
          data[(a / 3) * stride + channel] * (1 - u - v) +
          u * data[(b / 3) * stride + channel] +
          v * data[(component / 3) * stride + channel];
        write(x, z, blend(positions, 3, 1), blend);
      }
  }
}
export function buildVolume(device, stone, pool, shelves, surfaces, sections, flowRate) {
  const domain = new Float32Array(plane * depth * 4);
  raster(pool.geometry, (x, z, level) => {
    const top = Math.min(height - 2, layer(level));
    const bottom = Math.max(1, layer(0.085 + 0.008 * Math.sin(0.35 * x + 0.2 * z)));
    for (let y = 1; y <= top; y++) domain[index(x, y, z) + 3] = y <= bottom ? -1 : 1;
  });
  for (const rock of [stone, ...shelves])
    raster(rock.geometry, (x, z, y) => {
      const cell = layer(y);
      if (cell > 0 && cell < height - 1) domain[index(x, cell, z) + 3] = -1;
    });
  surfaces.forEach((surface, tier) => {
    raster(surface, (x, z, level, blend) => {
      const wet = blend(surface.uvs, 2, 0),
        along = blend(surface.uvs, 2, 1);
      if (wet <= 0 || along >= 1) return;
      const top = layer(level),
        bottom = Math.min(top - 1, layer(level - wet));
      domain[index(x, bottom, z) + 3] = -1;
      for (let y = bottom + 1; y <= top; y++) {
        const at = index(x, y, z);
        const inlet = tier === 0 && along < 0.24;
        domain[at + 3] = inlet ? 2 : 1;
        if (inlet) domain[at + 2] = (sections[tier].speed * wet) / ((top - bottom) * cellSize);
      }
    });
  });
  const triangles = createTriangleBins({
    size,
    origin,
    cellSize,
    meshPressure: true,
    meshes: [stone, ...shelves].map((part) => part.geometry),
  });
  const shell = triangles.mask;
  // Restrict lateral flux by the free depth above the surveyed beds.
  const buried = new Float32Array(shell.length);
  for (const rock of shelves)
    raster(rock.geometry, (x, z, y) => {
      const cell = layer(y);
      if (cell > 0 && cell < height - 1) {
        const i = index(x, cell, z) / 4;
        buried[i] = Math.max(buried[i], (y - origin[1]) / cellSize - cell);
      }
    });
  for (let i = 0; i < buried.length; i++) {
    if (buried[i] > 0.65) {
      for (const [axis, stride] of [1, width, plane].entries()) {
        triangles.apertures[4 * i + axis] = 0;
        if (i >= stride) triangles.apertures[4 * (i - stride) + axis] = 0;
      }
    }
    for (const axis of [0, 2]) {
      const stride = axis === 0 ? 1 : plane;
      const depth = 1 - Math.max(buried[i], buried[i + stride] ?? 0);
      triangles.apertures[4 * i + axis] *= depth;
    }
  }
  for (let i = 0; i < shell.length; i++) if (shell[i]) domain[4 * i + 3] = -1;
  const solid = new Uint32Array(plane * depth);
  const seeds = [],
    inlets = [];
  let state = 726;
  const rand = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < solid.length; i++) {
    const x = i % width,
      y = Math.floor(i / width) % height,
      z = Math.floor(i / plane);
    const type = domain[4 * i + 3];
    solid[i] = +((type < 0 && !shell[i]) || (!type && y <= layer(0.132)));
    if (type <= 0 || x === 0 || z === 0 || x >= width - 1 || z >= depth - 1) continue;
    for (let j = 0; j < markers; j++) {
      const pos = [x, y, z].map(
        (value, k) => origin[k] + (value + ((j >> k) & 1) * 0.5 + 0.1 + 0.3 * rand()) * cellSize,
      );
      const marker = [...pos, 0, type === 2 ? 0.14 : 0, 0, type === 2 ? sections[0].speed : 0, 0];
      seeds.push(marker);
      if (type === 2) inlets.push(marker);
    }
  }
  for (let i = seeds.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [seeds[j], seeds[i]] = [seeds[i], seeds[j]];
  }
  const source = Float32Array.from(
    Array.from(
      {
        length: 4096,
      },
      () => inlets[Math.floor(rand() * inlets.length)],
    ).flat(),
  );
  return createWebGpuFlip(device, {
    size,
    origin,
    solid,
    refinePressure: ultra,
    movingPressure: ultra,
    wetCellBudget: ultra ? 32768 : undefined,
    triangles,
    cellSize,
    particles: Float32Array.from(seeds.flat()),
    source,
    particlesPerSecond: (flowRate * markers) / cellSize ** 3,
    frequency,
    iterations,
    viscosity: 0.001,
    surfaceTension: 0.072,
    markersPerCell: markers / 2,
  });
}
