/** Highest depth layer a part can ask for with `depthLayer`. */
export const MAXIMUM_DEPTH_LAYER = 4;
/** Draw ranks one depth layer spans: ranks 0 to 15 order near-coplanar triangles, and a layer clears all of them. */
export const RANKS_PER_LAYER = 16;
/** Highest rank the flush search gives a triangle; a deeper stack is reported as `rank-overflow`. */
export const MAXIMUM_FLUSH_RANK = RANKS_PER_LAYER - 1;

// One depth rank (applyDepthRank): 0.1 mm, plus 2^-19 of the distance (2 mm at 1 km), plus a quarter of a subpixel of
// slope. On the 24-bit fallback a rank also moves two depth steps, since that buffer cannot hold the metric step far away.
export const FLUSH_STEP = 1e-4;
export const FLUSH_RELATIVE_STEP = 2 ** -19;
export const FLUSH_CLIP_STEP = 2 ** -22;
export const FLUSH_SLOPE_STEP = 4 / 256;

// The draw order flush-resolve.js found for a part: `{ indices, ranges: [{ start, count, rank }], geometry? }`, the part's
// triangles sorted by rank. A part with hidden flush faces cut away also has `geometry`, the cut geometry those indices
// belong to. It is kept beside the part so the part object, its geometry and its identity for updateParts stay as the
// caller made them.
const flushOrders = new WeakMap();

// Arrays containing live or vertex-shader motion register a resolver from the coplanar addon.
export const frameFlushes = new WeakMap();

export function carryFrameFlush(parts, drawn) {
  if (parts !== drawn && frameFlushes.has(parts)) frameFlushes.set(drawn, Object.assign((...args) => frameFlushes.get(parts)?.(...args), frameFlushes.get(parts)));
  return drawn;
}

export function setFlushOrder(part, order) {
  if (order) flushOrders.set(part, order);
  else flushOrders.delete(part);
}

/** The ranked index order of a part, or null when none of its triangles needs a rank. */
export function flushOrderOf(part) {
  return flushOrders.get(part) ?? null;
}

/** The layer a part draws on: `depthLayer` if set, else 1 for `decal: true`, else 0. */
export function depthLayerOf(part) {
  return part.depthLayer ?? (part.decal ? 1 : 0);
}
