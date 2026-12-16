// Bounds of the `bakeFrom` material field: kept in a leaf module so texture-set/parallax shader entries stay tree-shaken.
export const BAKE_FROM_LIMITS = Object.freeze({
  resolution: Object.freeze([8, 2048]),
  defaultResolution: 1024,
  maps: Object.freeze([
    'normal', 'ao', 'curvature', 'color', 'orm',
    'objectNormal', 'height', 'position', 'id',
    'albedo', 'roughness', 'metallic', 'emission',
  ]),
  maxGeometries: 64,
  bleed: Object.freeze([0, 64]),
  rays: Object.freeze([1, 64]),
  idBy: Object.freeze(['part', 'material']),
});
