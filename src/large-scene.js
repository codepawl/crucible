// Explicit host option. The authored node and geometry ceilings stay fixed.
// A repeated asset can generate several child nodes per authored transform.
export const LARGE_SCENE = Object.freeze({
  maxRecipeBytes: 12 * 1024 * 1024,
  maxExpandedNodes: 16384,
  maxPlacements: 4096,
  maxAssets: 96,
  maxTracks: 512,
  maxKeyframesPerTrack: 1024,
  maxKeyframes: 65536,
});
