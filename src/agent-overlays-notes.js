// What scene_capabilities says about visual prompting overlays and occluded labels. Kept apart from agent-scene-capabilities.js so scene bundles stay within budget.
export const OVERLAYS_CAPABILITIES = Object.freeze({
  kinds: Object.freeze(['grid', 'axes', 'penetration', 'floating']),
  lookArgument: 'scene_look overlays: true or subset array of ["grid", "axes", "penetration", "floating"]',
  reviewArgument: 'scene_review overlays: true or subset array of ["grid", "axes", "penetration", "floating"]',
  labels: 'labels: true uses objectId occlusion testing so badges land on visible pixels and hidden nodes report occluded_by (up to 4 IDs) or offscreen: true.',
});
