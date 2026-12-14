// Edge padding for a baked map: a texel outside every UV island, within `bleed` texels of one, takes the colour of the
// nearest island texel, so texture filtering and mip levels at an island border read the island instead of the background.
// Distance is between texel centres; where two island texels are equally near, the one met first in row order wins, so the
// result is the same bytes every run.

function isBorderTexel(isIsland, resolution, row, column) {
  for (let rowOffset = -1; rowOffset <= 1; rowOffset++) {
    for (let columnOffset = -1; columnOffset <= 1; columnOffset++) {
      const neighbourRow = row + rowOffset;
      const neighbourColumn = column + columnOffset;
      if (neighbourRow < 0 || neighbourColumn < 0 || neighbourRow >= resolution || neighbourColumn >= resolution) continue;
      if (!isIsland(neighbourRow * resolution + neighbourColumn)) return true;
    }
  }
  return false;
}

/**
 * Writes the nearest island colour into `data` (RGBA bytes, `resolution` squared texels) for every texel outside the
 * islands within `bleed` texels of one. `triangleOf[texel] >= 0` marks an island texel. Island texels are not changed.
 */
export function bleedIslandEdges(data, triangleOf, resolution, bleed) {
  if (bleed <= 0) return;
  const isIsland = texel => triangleOf[texel] >= 0;
  const nearestSquared = new Float32Array(resolution * resolution).fill(Infinity);
  const sourceOf = new Int32Array(resolution * resolution).fill(-1);
  const reach = Math.floor(bleed);
  const limit = bleed * bleed;
  for (let row = 0; row < resolution; row++) {
    for (let column = 0; column < resolution; column++) {
      const source = row * resolution + column;
      if (!isIsland(source) || !isBorderTexel(isIsland, resolution, row, column)) continue;
      const firstRow = Math.max(0, row - reach);
      const lastRow = Math.min(resolution - 1, row + reach);
      const firstColumn = Math.max(0, column - reach);
      const lastColumn = Math.min(resolution - 1, column + reach);
      for (let targetRow = firstRow; targetRow <= lastRow; targetRow++) {
        for (let targetColumn = firstColumn; targetColumn <= lastColumn; targetColumn++) {
          const target = targetRow * resolution + targetColumn;
          if (isIsland(target)) continue;
          const squared = (targetRow - row) ** 2 + (targetColumn - column) ** 2;
          if (squared > limit || squared >= nearestSquared[target]) continue;
          nearestSquared[target] = squared;
          sourceOf[target] = source;
        }
      }
    }
  }
  for (let texel = 0; texel < sourceOf.length; texel++) {
    if (sourceOf[texel] < 0) continue;
    data.copyWithin(texel * 4, sourceOf[texel] * 4, sourceOf[texel] * 4 + 4);
  }
}
