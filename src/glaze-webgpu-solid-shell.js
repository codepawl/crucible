import { boundedInteger, boundedNumber } from './physics-values.js';

function difference(a, b) {
  return a.map((value, i) => value - b[i]);
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

// Triangle/box separating axes. The bounding loop covers the three grid axes.
export function createSolidShell({ size, origin, cellSize, meshes }) {
  if (size.length !== 3 || origin.length !== 3 || !origin.every(Number.isFinite)) throw new RangeError('Supply three grid axes.');
  for (const count of size) boundedInteger(count, 'dimension', 1, 512, 64);
  boundedNumber(cellSize, 'cellSize', .0001, 10, .01);
  const [width, height, depth] = size;
  const mask = new Uint32Array(width * height * depth);
  const basis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const { positions, indices } of meshes) {
    if (indices.length % 3 || positions.length % 3 || !positions.every(Number.isFinite)) throw new RangeError('Supply finite triangles.');
    function point(index) {
      if (!Number.isInteger(index) || index < 0 || 3 * index >= positions.length) throw new RangeError('Invalid triangle index.');
      return origin.map((value, axis) => (positions[3 * index + axis] - value) / cellSize);
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = point(indices[i]);
      const b = point(indices[i + 1]);
      const third = point(indices[i + 2]);
      const low = size.map((_, k) => Math.max(0, Math.floor(Math.min(a[k], b[k], third[k]))));
      const high = size.map((length, k) => Math.min(length - 1, Math.floor(Math.max(a[k], b[k], third[k]))));
      if (low.some((value, k) => value > high[k])) continue;
      const edges = [difference(a, b), difference(b, third), difference(third, a)];
      const axes = [cross(edges[0], edges[1]), ...edges.flatMap(edge => basis.map(axis => cross(edge, axis)))];
      const planes = axes.map(([x, y, z]) => {
        const project = vertex => vertex[0] * x + vertex[1] * y + vertex[2] * z;
        const radius = .5 * (Math.abs(x) + Math.abs(y) + Math.abs(z)) + 1e-10;
        const values = [project(a), project(b), project(third)];
        return [x, y, z, Math.min(...values) - radius, Math.max(...values) + radius];
      });
      for (let z = low[2]; z <= high[2]; z++) for (let y = low[1]; y <= high[1]; y++) {
        for (let x = low[0]; x <= high[0]; x++) {
          const index = x + width * (y + height * z);
          if (mask[index]) continue;
          if (planes.every(plane => {
            const center = (x + .5) * plane[0] + (y + .5) * plane[1] + (z + .5) * plane[2];
            return center >= plane[3] && center <= plane[4];
          })) mask[index] = 1;
        }
      }
    }
  }
  return mask;
}
