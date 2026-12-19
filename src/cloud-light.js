import { volumeGridFloats } from './volume-grid.js';

// Sweep planes from the sunward face. The ray at each voxel meets the previous
// plane within one cell on each side axis, even for a non-cubic world box.
// Bilinear interpolation gives the incoming column density there. Store the
// integral to the far face until the sweep finishes, then remove half a cell.
export function cloudLightDepth(grid, size, direction) {
  const count = grid.resolution[0];
  const density = volumeGridFloats(grid).density;
  const depth = new Float32Array(density.length);
  const rates = size.map((extent, axis) => direction[axis] * count / extent);
  const speed = Math.max(...rates.map(Math.abs));
  if (!speed) return depth;
  const major = rates.findIndex(rate => Math.abs(rate) === speed);
  const u = (major + 1) % 3;
  const v = (major + 2) % 3;
  const stride = [1, count, count * count];
  const du = Math.sign(rates[u]);
  const dv = Math.sign(rates[v]);
  const stepU = du * stride[u];
  const stepV = dv * stride[v];
  const weightU = Math.abs(rates[u]) / speed;
  const weightV = Math.abs(rates[v]) / speed;
  const length = Math.hypot(...direction) / speed;
  // Zenith columns have no lateral travel. Walk contiguous rows instead
  // of gathering four planes per sample at a slice-sized stride.
  if (major === 1 && du === 0 && dv === 0 && rates[1] > 0) {
    const slice = count * count;
    for (let end = slice; end <= density.length; end += slice) {
      for (let i = end - 1; i >= end - slice; i--) {
        depth[i] = density[i] * length + (i + count < end ? depth[i + count] : 0);
      }
    }
    for (let i = 0; i < depth.length; i++) depth[i] -= density[i] * length * 0.5;
    return depth;
  }
  const forward = rates[major] < 0;
  const previous = forward ? -stride[major] : stride[major];
  for (let plane = 0; plane < count; plane++) {
    const start = (forward ? plane : count - 1 - plane) * stride[major];
    for (let row = 0; row < count; row++) {
      const insideV = row + dv >= 0 && row + dv < count;
      let index = start + row * stride[v];
      for (let column = 0; column < count; column++, index += stride[u]) {
        let incoming = 0;
        if (plane > 0) {
          const base = index + previous;
          const insideU = column + du >= 0 && column + du < count;
          const near = depth[base] * (1 - weightU) + (insideU ? depth[base + stepU] * weightU : 0);
          const far = insideV ? depth[base + stepV] * (1 - weightU) + (insideU ? depth[base + stepV + stepU] * weightU : 0) : 0;
          incoming = near * (1 - weightV) + far * weightV;
        }
        depth[index] = incoming + density[index] * length;
      }
    }
  }
  for (let i = 0; i < depth.length; i++) depth[i] -= density[i] * length * 0.5;
  return depth;
}
