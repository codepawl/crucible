export function createAgentPreviewFixture() {
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'slab', type: 'box', bevel: 0.02, subdivisions: 2 },
      { id: 'pillar', type: 'box', bevel: 0.015, subdivisions: 2 },
      { id: 'roof', type: 'extrude', contour: [[-1.38,0.03],[-1.32,0.11],[-0.82,0.22],[-0.34,0.44],[0,0.58],[0.34,0.44],[0.82,0.22],[1.32,0.11],[1.38,0.03],[1.30,-0.01],[0.76,0.14],[0,0.46],[-0.76,0.14],[-1.30,-0.01]], depth: 2.62, bevel: 0.015, bevelSegments: 2 },
      { id: 'rafter', type: 'box', bevel: 0.008, subdivisions: 1 },
      { id: 'stone', type: 'lathe', profile: [[0,0],[0.40,0],[0.46,0.04],[0.45,0.10],[0.34,0.14],[0,0.14]], segments: 28 },
      { id: 'arch', type: 'tube', path: [[-0.56,-0.04,0],[-0.32,0.14,0],[0,0.22,0],[0.32,0.14,0],[0.56,-0.04,0]], radius: 0.026, segments: 32, radialSegments: 10 },
      { id: 'finial', type: 'cylinder', segments: 24, bevel: 0.018, bevelSegments: 2 },
    ],
    materials: [
      { id: 'granite', color: [0.62,0.60,0.56], metallic: 0.04, roughness: 0.66 },
      { id: 'water', color: [0.02,0.08,0.10], metallic: 0.16, roughness: 0.12 },
      { id: 'cedar', color: [0.14,0.08,0.05], metallic: 0.04, roughness: 0.56 },
      { id: 'slate', color: [0.09,0.10,0.13], metallic: 0.24, roughness: 0.34 },
      { id: 'brass', color: [0.76,0.55,0.24], metallic: 0.92, roughness: 0.22 },
      { id: 'vermilion', color: [0.58,0.11,0.07], metallic: 0.08, roughness: 0.34 },
      { id: 'moss', color: [0.10,0.22,0.11], metallic: 0.02, roughness: 0.68 },
      { id: 'light', color: [1.0,0.80,0.44], metallic: 0.02, roughness: 0.32, emission: 2.4, emissiveColor: [1.0,0.72,0.34] },
    ],
    nodes: [
      { id: 'teahouse', label: 'Japanese garden teahouse', translation: [0,0,0] },
      { id: 'pond-basin', parent: 'teahouse', geometry: 'slab', material: 'granite', translation: [0,0.06,0.10], scale: [3.46,0.12,2.84] },
      { id: 'pond-water', parent: 'teahouse', geometry: 'slab', material: 'water', translation: [0,0.136,0.12], scale: [3.22,0.024,2.60] },
      { id: 'foundation', parent: 'teahouse', geometry: 'slab', material: 'granite', translation: [0.22,0.22,-0.12], scale: [2.24,0.16,1.72] },
      { id: 'engawa', parent: 'teahouse', geometry: 'slab', material: 'cedar', translation: [0.22,0.325,-0.12], scale: [2.12,0.065,1.60] },
      { id: 'koshita', parent: 'teahouse', geometry: 'slab', material: 'cedar', translation: [0.22,0.43,-0.12], scale: [1.66,0.22,1.20] },
      { id: 'shoji', parent: 'teahouse', geometry: 'slab', material: 'light', translation: [0.22,0.98,-0.12], scale: [1.60,0.88,1.14] },
      { id: 'lintel', parent: 'teahouse', geometry: 'slab', material: 'cedar', translation: [0.22,1.44,-0.12], scale: [2.04,0.11,1.52] },
      { id: 'gable-fill', parent: 'teahouse', geometry: 'slab', material: 'cedar', translation: [0.22,1.64,-0.12], scale: [2.28,0.28,1.16] },
      { id: 'roof-main', parent: 'teahouse', geometry: 'roof', material: 'slate', translation: [-1.09,1.47,-0.12], rotation: [0,Math.SQRT1_2,0,Math.SQRT1_2], scale: [1,1,1] },
      { id: 'ridge-beam', parent: 'teahouse', geometry: 'slab', material: 'slate', translation: [0.22,2.07,-0.12], scale: [2.66,0.10,0.16] },
      { id: 'step-0', parent: 'teahouse', geometry: 'stone', material: 'granite', translation: [0.56,0.115,0.98], scale: [0.72,1.0,0.56] },
      { id: 'step-1', parent: 'teahouse', geometry: 'stone', material: 'granite', translation: [1.14,0.115,1.18], scale: [0.58,0.92,0.48] },
      { id: 'lily-0', parent: 'teahouse', geometry: 'stone', material: 'moss', translation: [-0.28,0.152,1.02], scale: [0.46,0.14,0.42] },
      { id: 'lily-1', parent: 'teahouse', geometry: 'stone', material: 'moss', translation: [-0.62,0.152,1.18], scale: [0.34,0.14,0.32] },
      { id: 'bridge-deck', parent: 'teahouse', geometry: 'slab', material: 'vermilion', translation: [-1.22,0.28,0.28], scale: [0.96,0.055,0.54] },
      { id: 'bridge-rail-0', parent: 'teahouse', geometry: 'arch', material: 'vermilion', translation: [-1.22,0.42,0.53], scale: [0.86,1,1] },
      { id: 'bridge-rail-1', parent: 'teahouse', geometry: 'arch', material: 'vermilion', translation: [-1.22,0.42,0.03], scale: [0.86,1,1] },
    ],
    camera: { eye: [3.85,1.88,4.35], target: [0.06,0.88,0.06], fov: 32, near: 0.1, far: 40 },
  };

  const corners = [[-0.86, 0.60], [0.86, 0.60], [-0.86, -0.60], [0.86, -0.60]];
  corners.forEach(([offsetX, offsetZ], index) => {
    recipe.nodes.push({
      id: `pillar-${index}`, parent: 'teahouse', geometry: 'pillar', material: 'cedar',
      translation: [0.22 + offsetX, 0.88, -0.12 + offsetZ], scale: [0.10, 1.08, 0.10],
    });
  });

  const timberDetails = [
    { id: 'mullion-0', translation: [-0.18, 0.96, 0.462], scale: [0.032, 0.86, 0.024] },
    { id: 'mullion-1', translation: [0.22, 0.96, 0.462], scale: [0.032, 0.86, 0.024] },
    { id: 'mullion-2', translation: [0.62, 0.96, 0.462], scale: [0.032, 0.86, 0.024] },
    { id: 'mullion-3', translation: [0.22, 0.82, 0.472], scale: [1.60, 0.032, 0.024] },
    { id: 'mullion-4', translation: [0.22, 1.12, 0.472], scale: [1.60, 0.032, 0.024] },
    { id: 'mullion-5', translation: [1.018, 0.98, -0.12], scale: [0.022, 0.88, 0.032] },
    { id: 'mullion-6', translation: [1.026, 0.82, -0.12], scale: [0.022, 0.032, 1.12] },
    { id: 'mullion-7', translation: [1.026, 1.12, -0.12], scale: [0.022, 0.032, 1.12] },
    { id: 'rafter-0', translation: [-0.74, 1.50, -0.12], scale: [0.055, 0.05, 2.02] },
    { id: 'rafter-1', translation: [-0.26, 1.50, -0.12], scale: [0.055, 0.05, 2.02] },
    { id: 'rafter-2', translation: [0.22, 1.50, -0.12], scale: [0.055, 0.05, 2.02] },
    { id: 'rafter-3', translation: [0.70, 1.50, -0.12], scale: [0.055, 0.05, 2.02] },
    { id: 'rafter-4', translation: [1.18, 1.50, -0.12], scale: [0.055, 0.05, 2.02] },
  ];
  for (const bar of timberDetails) {
    recipe.nodes.push({ parent: 'teahouse', geometry: 'rafter', material: 'cedar', ...bar });
  }

  const brassAccents = [
    { id: 'ridge-cap-0', translation: [-1.10, 2.07, -0.12], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [0.11, 0.14, 0.11] },
    { id: 'ridge-cap-1', translation: [1.54, 2.07, -0.12], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [0.11, 0.14, 0.11] },
    { id: 'collar-0', translation: [-0.64, 0.38, 0.48], scale: [0.14, 0.06, 0.14] },
    { id: 'collar-1', translation: [1.08, 0.38, 0.48], scale: [0.14, 0.06, 0.14] },
    { id: 'collar-2', translation: [-0.64, 0.38, -0.72], scale: [0.14, 0.06, 0.14] },
    { id: 'collar-3', translation: [1.08, 0.38, -0.72], scale: [0.14, 0.06, 0.14] },
    { id: 'giboshi-0', translation: [-0.74, 0.44, 0.53], scale: [0.065, 0.12, 0.065] },
    { id: 'giboshi-1', translation: [-1.70, 0.44, 0.53], scale: [0.065, 0.12, 0.065] },
    { id: 'giboshi-2', translation: [-0.74, 0.44, 0.03], scale: [0.065, 0.12, 0.065] },
    { id: 'giboshi-3', translation: [-1.70, 0.44, 0.03], scale: [0.065, 0.12, 0.065] },
  ];
  for (const accent of brassAccents) {
    recipe.nodes.push({ parent: 'teahouse', geometry: 'finial', material: 'brass', ...accent });
  }

  return recipe;
}
