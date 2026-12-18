// The size and weights of the bloom pyramid, shared by the WebGL2 and WebGPU renderers so both build the same chain (#4361).
export const MAX_BLOOM_LEVELS = 6;
export const BLOOM_SCATTER = 0.9;
const BLOOM_SCATTER_CURVE = 0.03;

/** Dimensions of each mip level in the bloom pyramid, starting from the half-resolution target. */
export function bloomMipDimensions(baseWidth, baseHeight, maximumLevels = MAX_BLOOM_LEVELS) {
  const levels = [];
  let width = Math.max(1, Math.floor(baseWidth));
  let height = Math.max(1, Math.floor(baseHeight));
  while (levels.length < maximumLevels) {
    levels.push({ width, height });
    const nextWidth = Math.floor(width / 2);
    const nextHeight = Math.floor(height / 2);
    if (nextWidth < 2 || nextHeight < 2) break;
    width = nextWidth;
    height = nextHeight;
  }
  return levels;
}

/** Downsample count and per-level upsample weights so radius 0.1 to 16 scales continuously without stepping. */
export function bloomPyramidPlan(levelCount, radius) {
  if (levelCount <= 1) return { activeLevels: 1, upsampleWeights: [] };
  const depth = Math.min(levelCount - 1, Math.max(0.05, Math.log2(1 + radius * 1.9375)));
  const activeLevels = Math.min(levelCount, Math.ceil(depth) + 1);
  const upsampleWeights = [];
  for (let level = activeLevels - 2; level >= 0; level--) {
    const span = Math.min(1, Math.max(0, depth - level));
    const scatter = Math.max(0.2, BLOOM_SCATTER - BLOOM_SCATTER_CURVE * level * level);
    upsampleWeights.push({ level, mixWeight: scatter * span });
  }
  return { activeLevels, upsampleWeights };
}
