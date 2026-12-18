// Synthetic scenes for the reference-fit addon: nothing here comes from a photo or a scan. Pure ES module so Node tests and the
// headless GPU check (scripts/check-reference-fit-gpu.mjs) build the same scene.
import { cameraBasis, pixelRay } from '../../packages/reference-fit/src/cameras.mjs';

/** Silhouette and forward-axis depth of an axis-aligned ellipsoid seen by a camera. Depth is NaN where the ray misses. */
export function rasterizeEllipsoid(camera, size, { center, radii }) {
  const basis = cameraBasis(camera);
  const mask = new Uint8Array(size * size);
  const depth = new Float32Array(size * size).fill(NaN);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const { origin, direction } = pixelRay(basis, column, row, size);
      const scaledOrigin = origin.map((value, axis) => (value - center[axis]) / radii[axis]);
      const scaledDirection = direction.map((value, axis) => value / radii[axis]);
      const quadratic = scaledDirection.reduce((sum, value) => sum + value * value, 0);
      const halfLinear = scaledDirection.reduce((sum, value, axis) => sum + value * scaledOrigin[axis], 0);
      const constant = scaledOrigin.reduce((sum, value) => sum + value * value, 0) - 1;
      const discriminant = halfLinear * halfLinear - quadratic * constant;
      if (discriminant < 0) continue;
      mask[row * size + column] = 1;
      depth[row * size + column] = (-halfLinear - Math.sqrt(discriminant)) / quadratic;
    }
  }
  return { mask, depth };
}

/** Four cameras around the origin at one distance, with two of them raised, all looking at the origin. */
export function surroundingCameras(distance = 3, fov = 30) {
  const directions = [[0, 0.25, 1], [1, 0.1, 0.3], [-0.8, 0.5, 0.6], [0.2, 0.9, -0.6]];
  return directions.map(direction => {
    const length = Math.hypot(...direction);
    return { eye: direction.map(value => (value / length) * distance), target: [0, 0, 0], up: [0, 1, 0], fov };
  });
}

function hashToUnit(x, y, seed) {
  let value = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2147483647);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967296;
}

// Random value noise over a lattice, bilinear in between, so the photo has detail at a few pixels per cell.
function textureAt(x, y, cellSize, seed) {
  const cellX = x / cellSize;
  const cellY = y / cellSize;
  const baseX = Math.floor(cellX);
  const baseY = Math.floor(cellY);
  const fractionX = cellX - baseX;
  const fractionY = cellY - baseY;
  const top = hashToUnit(baseX, baseY, seed) * (1 - fractionX) + hashToUnit(baseX + 1, baseY, seed) * fractionX;
  const bottom = hashToUnit(baseX, baseY + 1, seed) * (1 - fractionX) + hashToUnit(baseX + 1, baseY + 1, seed) * fractionX;
  return 0.15 + 0.7 * (top * (1 - fractionY) + bottom * fractionY);
}

/**
 * A textured square plane at z = 0 (side `planeSide` metres) photographed by three cameras. `priorDepths` is the true depth plus
 * `priorOffsetMetres`, the stand-in for a model surface that sits off the truth. `fovs` sets the vertical field of view of each camera.
 */
export function buildTexturedPlaneScene({ size = 96, planeSide = 0.2, priorOffsetMetres = 0.01, seed = 7, cellSize = 0.008, fovs = [30, 30, 30] } = {}) {
  const cameras = [
    { eye: [-0.16, -0.04, 0.45], target: [0, 0, 0], up: [0, 1, 0], fov: fovs[0] },
    { eye: [0.16, 0.0, 0.45], target: [0, 0, 0], up: [0, 1, 0], fov: fovs[1] },
    { eye: [0.0, 0.17, 0.45], target: [0, 0, 0], up: [0, 1, 0], fov: fovs[2] },
  ];
  const half = planeSide / 2;
  const scene = { size, cameras, images: [], masks: [], trueDepths: [], priorDepths: [], metresPerUnit: 1 };
  for (const camera of cameras) {
    const basis = cameraBasis(camera);
    const image = new Float32Array(size * size);
    const mask = new Uint8Array(size * size);
    const trueDepth = new Float32Array(size * size).fill(NaN);
    const prior = new Float32Array(size * size).fill(NaN);
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const { origin, direction } = pixelRay(basis, column, row, size);
        const depth = -origin[2] / direction[2];
        const x = origin[0] + direction[0] * depth;
        const y = origin[1] + direction[1] * depth;
        if (Math.abs(x) > half || Math.abs(y) > half) continue;
        const index = row * size + column;
        image[index] = textureAt(x, y, cellSize, seed);
        mask[index] = 1;
        trueDepth[index] = depth;
        prior[index] = depth + priorOffsetMetres;
      }
    }
    scene.images.push(image);
    scene.masks.push(mask);
    scene.trueDepths.push(trueDepth);
    scene.priorDepths.push(prior);
  }
  return scene;
}
