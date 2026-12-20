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
  // Small targets can finish an entire gather/replay without a sorted tail.
  if (fitsLayerWork(bound, triangles, draws) && bound * pixels <= 33554432 && bound * draws <= 65536 && bound * triangles <= 4194304) return bound;
  const passes = Math.floor(Math.min(33554432 / pixels, 4194304 / triangles, 8192 / draws));
  return Math.min(bound, Math.max(4, passes));
}
