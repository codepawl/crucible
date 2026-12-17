export const SKY_OCCLUSION_WIDTH = 256;
export const SKY_OCCLUSION_HEIGHT = 192;

export const SUMMIT_TERRAIN_DOMAIN = Object.freeze({
  minX: -260 * 0.76,
  maxX: 260 * 0.76,
  minZ: -320 * 0.76,
  maxZ: 75 * 0.76,
  cols: 521,
  rows: 396,
  step: 0.76,
  minHeight: -4,
  heightSpan: 36,
});

function sampleHeightGrid(heightGrid, cols, rows, gridX, gridZ) {
  const clampedX = Math.max(0, Math.min(cols - 1.001, gridX));
  const clampedZ = Math.max(0, Math.min(rows - 1.001, gridZ));
  const ix = Math.floor(clampedX);
  const iz = Math.floor(clampedZ);
  const fx = clampedX - ix;
  const fz = clampedZ - iz;
  const row0 = iz * cols + ix;
  const row1 = (iz + 1) * cols + ix;
  const h00 = heightGrid[row0];
  const h10 = heightGrid[row0 + 1];
  const h01 = heightGrid[row1];
  const h11 = heightGrid[row1 + 1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

/**
 * Precomputes an RGBA8 2D map over the Summit terrain grid:
 * R = cosine-weighted valley sky visibility, G = local concavity occlusion, B = encoded ground height.
 */
export function buildValleySkyOcclusion(
  heightGrid,
  cols = SUMMIT_TERRAIN_DOMAIN.cols,
  rows = SUMMIT_TERRAIN_DOMAIN.rows,
  step = SUMMIT_TERRAIN_DOMAIN.step,
  { width = SKY_OCCLUSION_WIDTH, height = SKY_OCCLUSION_HEIGHT } = {},
) {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const data = new Uint8Array(width * height * 4);
  const rayAngles = 8;
  const raySteps = [2.5, 6, 12, 22, 36, 56, 82, 115];
  const directions = Array.from({ length: rayAngles }, (_, index) => {
    const angle = (index * Math.PI * 2) / rayAngles;
    return [Math.cos(angle) / step, Math.sin(angle) / step];
  });
  const nearOffsets = directions.map(([dx, dz]) => [dx * 3.5, dz * 3.5]);
  const wideOffsets = directions.map(([dx, dz]) => [dx * 8.5, dz * 8.5]);

  for (let py = 0; py < height; py++) {
    const gridZ = (py / (height - 1)) * (rows - 1);
    for (let px = 0; px < width; px++) {
      const gridX = (px / (width - 1)) * (cols - 1);
      const centerHeight = sampleHeightGrid(heightGrid, cols, rows, gridX, gridZ);

      let skySum = 0;
      for (let directionIndex = 0; directionIndex < rayAngles; directionIndex++) {
        const [dirX, dirZ] = directions[directionIndex];
        let maxSlope = 0;
        for (let stepIndex = 0; stepIndex < raySteps.length; stepIndex++) {
          const dist = raySteps[stepIndex];
          const sampleH = sampleHeightGrid(heightGrid, cols, rows, gridX + dirX * dist, gridZ + dirZ * dist);
          const slope = (sampleH - centerHeight) / dist;
          if (slope > maxSlope) maxSlope = slope;
        }
        // cos^2(horizonAngle) = 1 / (1 + maxSlope^2)
        skySum += 1 / (1 + maxSlope * maxSlope);
      }
      const skyVisibility = skySum / rayAngles;

      let nearAvg = 0;
      let wideAvg = 0;
      for (let directionIndex = 0; directionIndex < rayAngles; directionIndex++) {
        nearAvg += sampleHeightGrid(heightGrid, cols, rows, gridX + nearOffsets[directionIndex][0], gridZ + nearOffsets[directionIndex][1]);
        wideAvg += sampleHeightGrid(heightGrid, cols, rows, gridX + wideOffsets[directionIndex][0], gridZ + wideOffsets[directionIndex][1]);
      }
      const neighborMean = (nearAvg * 0.65 + wideAvg * 0.35) / rayAngles;
      const concavity = Math.max(0, neighborMean - centerHeight);
      const creviceOcclusion = Math.max(0.42, Math.min(1, 1 - concavity * 0.14));

      const encodedHeight = Math.max(
        0,
        Math.min(1, (centerHeight - SUMMIT_TERRAIN_DOMAIN.minHeight) / SUMMIT_TERRAIN_DOMAIN.heightSpan),
      );

      const offset = (py * width + px) * 4;
      data[offset] = Math.round(skyVisibility * 255);
      data[offset + 1] = Math.round(creviceOcclusion * 255);
      data[offset + 2] = Math.round(encodedHeight * 255);
      data[offset + 3] = 255;
    }
  }
  const finished = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { width, height, data, buildMs: Number((finished - started).toFixed(2)) };
}

/**
 * Computes central-difference smooth surface normals over the terrain grid, packed into RGBA8.
 */
export function buildTerrainNormalMap(
  heightGrid,
  cols = SUMMIT_TERRAIN_DOMAIN.cols,
  rows = SUMMIT_TERRAIN_DOMAIN.rows,
  step = SUMMIT_TERRAIN_DOMAIN.step,
) {
  const data = new Uint8Array(cols * rows * 4);
  for (let z = 0; z < rows; z++) {
    const zPrev = Math.max(0, z - 1);
    const zNext = Math.min(rows - 1, z + 1);
    const spanZ = (zNext - zPrev) * step;
    for (let x = 0; x < cols; x++) {
      const xPrev = Math.max(0, x - 1);
      const xNext = Math.min(cols - 1, x + 1);
      const spanX = (xNext - xPrev) * step;
      const dHdX = (heightGrid[z * cols + xNext] - heightGrid[z * cols + xPrev]) / spanX;
      const dHdZ = (heightGrid[zNext * cols + x] - heightGrid[zPrev * cols + x]) / spanZ;
      const nx = -dHdX;
      const ny = 1;
      const nz = -dHdZ;
      const invLength = 1 / Math.hypot(nx, ny, nz);
      const offset = (z * cols + x) * 4;
      data[offset] = Math.round((nx * invLength * 0.5 + 0.5) * 255);
      data[offset + 1] = Math.round((ny * invLength * 0.5 + 0.5) * 255);
      data[offset + 2] = Math.round((nz * invLength * 0.5 + 0.5) * 255);
      data[offset + 3] = 255;
    }
  }
  return { width: cols, height: rows, data };
}
