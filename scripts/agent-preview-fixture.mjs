export function createAgentPreviewFixture() {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    geometries: [
      { id: 'slab', type: 'box', bevel: 0.018, subdivisions: 1 },
      { id: 'pillar', type: 'box', bevel: 0, subdivisions: 1 },
      {
        id: 'roof',
        type: 'extrude',
        contour: [
          [-1.64, 0.06], [-1.54, 0.15], [-0.96, 0.26], [-0.40, 0.50], [0, 0.66],
          [0.40, 0.50], [0.96, 0.26], [1.54, 0.15], [1.64, 0.06],
          [1.54, -0.01], [0.90, 0.16], [0, 0.52], [-0.90, 0.16], [-1.54, -0.01],
        ],
        depth: 3.06,
        bevel: 0.014,
        bevelSegments: 1,
      },
      { id: 'rafter', type: 'box', bevel: 0, subdivisions: 1 },
      { id: 'stone', type: 'lathe', profile: [[0, 0], [0.42, 0], [0.48, 0.05], [0.46, 0.12], [0.34, 0.16], [0, 0.16]], segments: 14 },
      { id: 'arch', type: 'tube', path: [[-0.94, -0.06, 0], [-0.55, 0.19, 0], [0, 0.31, 0], [0.55, 0.19, 0], [0.94, -0.06, 0]], radius: 0.028, segments: 16, radialSegments: 6 },
      {
        id: 'bridgeDeck',
        type: 'extrude',
        contour: [
          [-0.98, 0.00], [-0.56, 0.24], [0, 0.35], [0.56, 0.24], [0.98, 0.00],
          [0.98, -0.11], [0.54, 0.13], [0, 0.23], [-0.54, 0.13], [-0.98, -0.11],
        ],
        depth: 0.72,
        bevel: 0.01,
        bevelSegments: 1,
      },
      { id: 'finial', type: 'cylinder', segments: 10, bevel: 0.015, bevelSegments: 1 },
      {
        id: 'toroCap',
        type: 'lathe',
        profile: [[0, 0], [0.38, 0], [0.34, 0.05], [0.18, 0.14], [0.07, 0.22], [0.04, 0.30], [0, 0.34]],
        segments: 6,
      },
      {
        id: 'boulder',
        type: 'mesh',
        base: { type: 'sphere', segments: 10, rings: 7 },
        stack: [
          { op: 'displace', field: { noise: { scale: 2.2, seed: 7, octaves: 3, kind: 'ridged' } }, strength: 0.30, midlevel: 0.5 },
        ],
      },
      {
        id: 'foliage',
        type: 'mesh',
        base: { type: 'sphere', segments: 10, rings: 8 },
        stack: [
          { op: 'displace', field: { noise: { scale: 4.0, seed: 19, octaves: 3, kind: 'billow' } }, strength: 0.26, midlevel: 0.5 },
        ],
      },
    ],
    materials: [
      {
        id: 'water',
        color: [0.46, 0.56, 0.68],
        metallic: 0.62,
        roughness: 0.10,
        pattern: { type: 'noise', colors: [[0.03, 0.06, 0.11], [0.11, 0.18, 0.26]], size: 0.90, count: 14, bump: 1.05, seed: 23, resolution: 256 },
      },
      {
        id: 'granite',
        color: [0.42, 0.48, 0.36],
        metallic: 0.02,
        roughness: 0.88,
        pattern: { type: 'stone', colors: [[0.30, 0.32, 0.28], [0.84, 0.82, 0.78]], size: 0.75, count: 6, bump: 1.1, seed: 5, resolution: 256 },
      },
      {
        id: 'steppingStone',
        color: [0.80, 0.77, 0.72],
        metallic: 0.02,
        roughness: 0.84,
        pattern: { type: 'stone', colors: [[0.30, 0.32, 0.28], [0.84, 0.82, 0.78]], size: 0.75, count: 6, bump: 1.1, seed: 5, resolution: 256 },
      },
      {
        id: 'cedar',
        color: [0.56, 0.34, 0.19],
        metallic: 0.04,
        roughness: 0.62,
        pattern: { type: 'planks', colors: [[0.24, 0.22, 0.20], [0.64, 0.60, 0.56]], size: 0.80, count: 8, bump: 1.2, seed: 7, axis: 'x', resolution: 256 },
      },
      {
        id: 'deck',
        color: [0.76, 0.48, 0.26],
        metallic: 0.04,
        roughness: 0.52,
        pattern: { type: 'planks', colors: [[0.24, 0.22, 0.20], [0.64, 0.60, 0.56]], size: 0.80, count: 8, bump: 1.2, seed: 7, axis: 'x', resolution: 256 },
      },
      {
        id: 'slate',
        color: [1, 1, 1],
        metallic: 0.08,
        roughness: 0.54,
        pattern: { type: 'tiles', colors: [[0.04, 0.048, 0.066], [0.125, 0.142, 0.175]], size: 0.48, count: 8, bump: 1.4, seed: 11, resolution: 256 },
      },
      { id: 'pine', color: [0.055, 0.135, 0.042], metallic: 0.02, roughness: 0.88 },
      { id: 'maple', color: [0.44, 0.115, 0.032], metallic: 0.02, roughness: 0.82 },
      { id: 'vermilion', color: [0.56, 0.08, 0.038], metallic: 0.06, roughness: 0.28 },
      { id: 'brass', color: [0.82, 0.60, 0.26], metallic: 0.92, roughness: 0.22 },
      { id: 'light', color: [1.0, 0.80, 0.44], metallic: 0.02, roughness: 0.44, emission: 2.6, emissiveColor: [1.0, 0.68, 0.28] },
      { id: 'lanternLight', color: [1.0, 0.80, 0.44], metallic: 0.02, roughness: 0.42, emission: 2.3, emissiveColor: [1.0, 0.68, 0.28] },
      { id: 'hill', color: [0.042, 0.054, 0.080], metallic: 0.02, roughness: 0.96 },
    ],
    nodes: [
      { id: 'teahouse', label: 'Kyoto garden teahouse', translation: [0, 0, 0] },
      { id: 'pond-water', parent: 'teahouse', geometry: 'slab', material: 'water', translation: [0, 0.04, 0], scale: [30, 0.08, 30], castShadow: false },
      { id: 'foundation', parent: 'teahouse', geometry: 'slab', material: 'granite', translation: [0, 0.19, -0.35], scale: [2.74, 0.24, 2.08] },
      { id: 'engawa', parent: 'teahouse', geometry: 'slab', material: 'deck', translation: [0, 0.345, -0.35], scale: [2.56, 0.08, 1.92] },
      { id: 'koshita', parent: 'teahouse', geometry: 'slab', material: 'cedar', translation: [0, 0.49, -0.35], scale: [1.96, 0.24, 1.38] },
      { id: 'shoji', parent: 'teahouse', geometry: 'slab', material: 'light', translation: [0, 1.15, -0.35], scale: [1.88, 1.06, 1.30] },
      { id: 'lintel', parent: 'teahouse', geometry: 'slab', material: 'cedar', translation: [0, 1.73, -0.35], scale: [2.40, 0.12, 1.74] },
      { id: 'gable-fill', parent: 'teahouse', geometry: 'slab', material: 'cedar', translation: [0, 1.94, -0.35], scale: [2.62, 0.30, 1.34] },
      { id: 'roof-main', parent: 'teahouse', geometry: 'roof', material: 'slate', translation: [-1.53, 1.76, -0.35], rotation: [0, 90, 0], scale: [1, 1, 1] },
      { id: 'ridge-beam', parent: 'teahouse', geometry: 'slab', material: 'slate', translation: [0, 2.44, -0.35], scale: [3.12, 0.12, 0.18] },
      // Foreground stepping stones leading across the dark pond
      { id: 'step-0', parent: 'teahouse', geometry: 'stone', material: 'steppingStone', translation: [0.36, 0.05, 1.06], scale: [0.84, 0.90, 0.62] },
      { id: 'step-1', parent: 'teahouse', geometry: 'stone', material: 'steppingStone', translation: [1.02, 0.05, 1.68], scale: [0.78, 0.88, 0.58] },
      { id: 'step-2', parent: 'teahouse', geometry: 'stone', material: 'steppingStone', translation: [1.74, 0.05, 2.34], scale: [0.86, 0.88, 0.64] },
      // Sculpted hexagonal stone toro lantern off right-front corner
      { id: 'toro-rock', parent: 'teahouse', geometry: 'boulder', material: 'granite', translation: [2.50, 0.06, 1.40], scale: [0.95, 0.36, 0.86] },
      { id: 'toro-base', parent: 'teahouse', geometry: 'finial', material: 'steppingStone', translation: [2.50, 0.50, 1.40], scale: [0.16, 0.56, 0.16] },
      { id: 'toro-platform', parent: 'teahouse', geometry: 'stone', material: 'steppingStone', translation: [2.50, 0.75, 1.40], scale: [0.64, 0.58, 0.64] },
      { id: 'toro-glow', parent: 'teahouse', geometry: 'slab', material: 'lanternLight', translation: [2.50, 0.955, 1.40], scale: [0.19, 0.21, 0.19] },
      { id: 'toro-cap', parent: 'teahouse', geometry: 'toroCap', material: 'granite', translation: [2.50, 1.07, 1.40], scale: [1.24, 1.24, 1.24] },
      // Continuous arched timber footbridge grounded on granite abutments linking teahouse to left bank
      { id: 'bridge-deck', parent: 'teahouse', geometry: 'bridgeDeck', material: 'deck', translation: [-2.14, 0.17, -0.43], scale: [1, 1, 1] },
      { id: 'bridge-abutment-left', parent: 'teahouse', geometry: 'slab', material: 'granite', translation: [-3.06, 0.14, -0.07], scale: [0.42, 0.24, 0.84] },
      { id: 'bridge-abutment-right', parent: 'teahouse', geometry: 'slab', material: 'granite', translation: [-1.24, 0.16, -0.07], scale: [0.36, 0.26, 0.84] },
      { id: 'bridge-rail-0', parent: 'teahouse', geometry: 'arch', material: 'vermilion', translation: [-2.14, 0.56, 0.29], scale: [1, 1, 1] },
      { id: 'bridge-rail-1', parent: 'teahouse', geometry: 'arch', material: 'vermilion', translation: [-2.14, 0.56, -0.43], scale: [1, 1, 1] },
      // Natural rugged rocky shoreline banks and lily pads
      { id: 'bank-left', parent: 'teahouse', geometry: 'boulder', material: 'granite', translation: [-5.55, 0.14, -0.55], scale: [2.6, 0.88, 3.0], castShadow: false },
      { id: 'bank-far-left', parent: 'teahouse', geometry: 'boulder', material: 'granite', translation: [-11.4, 0.35, -3.4], scale: [6.8, 1.75, 4.4], castShadow: false },
      { id: 'bank-back', parent: 'teahouse', geometry: 'boulder', material: 'granite', translation: [-1.4, 0.24, -5.6], scale: [6.8, 1.48, 3.2], castShadow: false },
      { id: 'bank-right', parent: 'teahouse', geometry: 'boulder', material: 'granite', translation: [4.6, 0.16, -2.8], scale: [3.4, 1.18, 2.9], castShadow: false },
      { id: 'rock-0', parent: 'teahouse', geometry: 'boulder', material: 'granite', translation: [-1.42, 0.10, 1.56], scale: [0.68, 0.36, 0.56], castShadow: false },
      { id: 'lily-0', parent: 'teahouse', geometry: 'stone', material: 'pine', translation: [-0.62, 0.086, 1.46], scale: [0.56, 0.10, 0.52], castShadow: false },
      { id: 'lily-1', parent: 'teahouse', geometry: 'stone', material: 'pine', translation: [-1.06, 0.086, 1.88], scale: [0.42, 0.10, 0.38], castShadow: false },
      // Continuous misty Kyoto mountain range extending well past both viewport edges
      { id: 'hill-0', parent: 'teahouse', geometry: 'boulder', material: 'hill', translation: [-17.0, 1.1, -9.0], scale: [13.5, 4.6, 5.6], castShadow: false },
      { id: 'hill-1', parent: 'teahouse', geometry: 'boulder', material: 'hill', translation: [-6.5, 0.8, -14.5], scale: [9.8, 4.6, 4.8], castShadow: false },
      { id: 'hill-2', parent: 'teahouse', geometry: 'boulder', material: 'hill', translation: [4.8, 0.7, -14.5], scale: [11.0, 4.5, 4.8], castShadow: false },
      // Gnarled pine trunk + boughs and organically staggered pine & autumn maple grove
      { id: 'trunk-left', parent: 'teahouse', geometry: 'finial', material: 'cedar', translation: [-3.75, 1.45, -1.95], rotation: [0, 0, -16], scale: [0.18, 2.8, 0.18] },
      { id: 'branch-left', parent: 'teahouse', geometry: 'finial', material: 'cedar', translation: [-2.85, 2.40, -1.75], rotation: [0, 0, -68], scale: [0.095, 1.65, 0.095] },
      { id: 'pine-0', parent: 'teahouse', geometry: 'foliage', material: 'pine', translation: [-3.55, 3.04, -2.05], rotation: [4, 15, -6], scale: [1.38, 0.42, 1.12] },
      { id: 'pine-1', parent: 'teahouse', geometry: 'foliage', material: 'pine', translation: [-2.35, 2.66, -1.75], rotation: [-5, -22, 8], scale: [1.14, 0.35, 0.94] },
      { id: 'pine-2', parent: 'teahouse', geometry: 'foliage', material: 'pine', translation: [-4.25, 2.34, -2.25], rotation: [6, 32, -8], scale: [1.24, 0.40, 1.04] },
      { id: 'pine-3', parent: 'teahouse', geometry: 'foliage', material: 'pine', translation: [0.45, 2.52, -4.35], rotation: [-4, 18, 5], scale: [1.18, 0.38, 0.96] },
      { id: 'maple-0', parent: 'teahouse', geometry: 'foliage', material: 'maple', translation: [-2.85, 1.80, -3.25], rotation: [5, -14, 6], scale: [1.16, 0.50, 0.98] },
      { id: 'maple-1', parent: 'teahouse', geometry: 'foliage', material: 'maple', translation: [0.92, 1.88, -4.05], rotation: [-6, 26, -7], scale: [1.08, 0.46, 0.92] },
    ],
    camera: { eye: [4.65, 1.46, 5.15], target: [-0.10, 1.16, -0.35], fov: 34, near: 0.1, far: 140 },
    environment: {
      world: true,
      lightDirection: [-0.68, 0.22, -0.68],
      keyColor: [3.2, 1.75, 0.92],
      fillIntensity: 0.16,
      ambientIntensity: 0.28,
      skyTop: [0.045, 0.085, 0.18],
      skyBottom: [0.62, 0.32, 0.16],
      fogColor: [0.11, 0.095, 0.12],
      fogDensity: 0.011,
      viewTransform: 'agx',
      pointLights: [
        { position: [0.45, 0.78, 1.25], color: [1.0, 0.62, 0.24], intensity: 4.8, radius: 0.45 },
        { position: [2.32, 0.96, 1.72], color: [1.0, 0.64, 0.26], intensity: 1.6, radius: 0.42 },
      ],
    },
    shadow: { extent: 11, distance: 18, far: 40 },
    effects: { exposure: 1.08, bloom: { strength: 0.24, threshold: 0.92, radius: 0.60 }, vignette: 0.24 },
  };

  // 4 dark cedar pavilion corner posts
  const corners = [[-1.02, 0.70], [1.02, 0.70], [-1.02, -0.70], [1.02, -0.70]];
  corners.forEach(([offsetX, offsetZ], index) => {
    recipe.nodes.push({
      id: `pillar-${index}`,
      parent: 'teahouse',
      geometry: 'pillar',
      material: 'cedar',
      translation: [offsetX, 1.03, -0.35 + offsetZ],
      scale: [0.11, 1.38, 0.11],
    });
  });

  // Layered shoji muntins, overhanging eaves rafters, and lantern firebox bars
  const timberDetails = [
    { id: 'mullion-0', translation: [-0.46, 1.15, 0.312], scale: [0.034, 1.06, 0.022] },
    { id: 'mullion-1', translation: [0, 1.15, 0.312], scale: [0.034, 1.06, 0.022] },
    { id: 'mullion-2', translation: [0.46, 1.15, 0.312], scale: [0.034, 1.06, 0.022] },
    { id: 'mullion-3', translation: [0, 0.94, 0.324], scale: [1.88, 0.034, 0.022] },
    { id: 'mullion-4', translation: [0, 1.34, 0.324], scale: [1.88, 0.034, 0.022] },
    { id: 'mullion-5', translation: [0.952, 1.15, -0.35], scale: [0.022, 1.06, 0.034] },
    { id: 'mullion-6', translation: [0.964, 0.94, -0.35], scale: [0.022, 0.034, 1.28] },
    { id: 'mullion-7', translation: [0.964, 1.34, -0.35], scale: [0.022, 0.034, 1.28] },
    { id: 'rafter-0', translation: [-1.05, 1.80, -0.35], scale: [0.055, 0.05, 2.48] },
    { id: 'rafter-1', translation: [0, 1.80, -0.35], scale: [0.055, 0.05, 2.48] },
    { id: 'rafter-2', translation: [1.05, 1.80, -0.35], scale: [0.055, 0.05, 2.48] },
    { id: 'toro-bar-0', translation: [2.50, 0.955, 1.504], scale: [0.022, 0.22, 0.018] },
    { id: 'toro-bar-1', translation: [2.604, 0.955, 1.40], scale: [0.018, 0.22, 0.022] },
  ];
  for (const bar of timberDetails) {
    recipe.nodes.push({ parent: 'teahouse', geometry: 'rafter', material: 'cedar', ...bar });
  }

  // Vermilion bridge railing posts connecting arch rails straight into the continuous arched deck
  const bridgePostOffsets = [[-0.90, 0.29, 0], [0, 0.29, 0.26], [0.90, 0.29, 0], [-0.90, -0.43, 0], [0, -0.43, 0.26], [0.90, -0.43, 0]];
  bridgePostOffsets.forEach(([dx, z, lift], index) => {
    recipe.nodes.push({
      id: `bridge-post-${index}`,
      parent: 'teahouse',
      geometry: 'pillar',
      material: 'vermilion',
      translation: [-2.14 + dx, 0.36 + lift, z],
      scale: [0.055, 0.48, 0.055],
    });
  });

  // Brushed brass roof ridge end-caps, pillar collars, and bridge giboshi finials (12 parts)
  const brassAccents = [
    { id: 'ridge-cap-0', translation: [-1.57, 2.44, -0.35], rotation: [0, 0, 90], scale: [0.12, 0.15, 0.12] },
    { id: 'ridge-cap-1', translation: [1.57, 2.44, -0.35], rotation: [0, 0, 90], scale: [0.12, 0.15, 0.12] },
    { id: 'collar-0', translation: [-1.02, 0.41, 0.35], scale: [0.15, 0.06, 0.15] },
    { id: 'collar-1', translation: [1.02, 0.41, 0.35], scale: [0.15, 0.06, 0.15] },
    { id: 'collar-2', translation: [-1.02, 0.41, -1.05], scale: [0.15, 0.06, 0.15] },
    { id: 'collar-3', translation: [1.02, 0.41, -1.05], scale: [0.15, 0.06, 0.15] },
    { id: 'giboshi-0', translation: [-3.04, 0.62, 0.29], scale: [0.065, 0.11, 0.065] },
    { id: 'giboshi-1', translation: [-2.14, 0.90, 0.29], scale: [0.065, 0.11, 0.065] },
    { id: 'giboshi-2', translation: [-1.24, 0.62, 0.29], scale: [0.065, 0.11, 0.065] },
    { id: 'giboshi-3', translation: [-3.04, 0.62, -0.43], scale: [0.065, 0.11, 0.065] },
    { id: 'giboshi-4', translation: [-2.14, 0.90, -0.43], scale: [0.065, 0.11, 0.065] },
    { id: 'giboshi-5', translation: [-1.24, 0.62, -0.43], scale: [0.065, 0.11, 0.065] },
  ];
  for (const accent of brassAccents) {
    recipe.nodes.push({ parent: 'teahouse', geometry: 'finial', material: 'brass', ...accent });
  }

  return recipe;
}
