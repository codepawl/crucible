// Realtime spends more passes on small targets and small draws. Accurate is bounded
// by scene complexity, not a preset number of layers. Never silently truncate it.
export function fitsLayerWork(bound, triangles, draws) {
  return bound * draws <= 1048576 && bound * triangles <= 268435456;
}

export function layerBudget(accurate, bound, pixels, triangles, draws) {
  if (accurate) {
    if (!fitsLayerWork(bound, triangles, draws)) {
      throw new RangeError('Accurate depth exceeds the frame work budget. Reduce overlapping geometry or select realtime.');
    }
    return bound;
  }
  const passes = Math.floor(Math.min(33554432 / pixels, 4194304 / triangles, 8192 / draws));
  return Math.min(bound, Math.max(4, Math.min(64, passes)));
}
