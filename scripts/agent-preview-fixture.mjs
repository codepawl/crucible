export function createAgentPreviewFixture() {
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'pedestal', type: 'lathe', profile: [[0,0],[0.94,0],[0.94,0.08],[0.88,0.11],[0.88,0.18],[0.78,0.21],[0.78,0.28],[0.74,0.30],[0,0.30]], segments: 64 },
      { id: 'bulb', type: 'sphere', segments: 48, rings: 32 },
      { id: 'ring', type: 'torus', tubeRadius: 0.020, segments: 80, sides: 14 },
      { id: 'post', type: 'cylinder', segments: 48, bevel: 0.025, bevelSegments: 4 },
      { id: 'rail', type: 'tube', path: [[-0.68,-0.52,0],[-0.68,0.48,0],[-0.60,0.92,0],[-0.34,1.20,0],[0,1.30,0],[0.34,1.20,0],[0.60,0.92,0],[0.68,0.48,0],[0.68,-0.52,0]], radius: 0.020, segments: 80, radialSegments: 14 },
      { id: 'fin', type: 'extrude', contour: [[0,0],[0.12,0],[0.12,0.98],[0.02,1.10],[0,1.10]], depth: 0.022, bevel: 0.005, bevelSegments: 2 },
      { id: 'panel', type: 'box', bevel: 0.035, subdivisions: 3 },
    ],
    materials: [
      { id: 'stone', color: [0.56,0.52,0.47], metallic: 0.04, roughness: 0.48 },
      { id: 'brass', color: [0.76,0.55,0.26], metallic: 0.92, roughness: 0.22 },
      { id: 'slate', color: [0.10,0.12,0.15], metallic: 0.58, roughness: 0.30 },
      { id: 'light', color: [0.98,0.88,0.72], metallic: 0.05, roughness: 0.16, emission: 2.5, emissiveColor: [1.0,0.80,0.54] },
    ],
    nodes: [
      { id: 'lamp', label: 'Studio monolith', translation: [0,0.82,0] },
      { id: 'foot', parent: 'lamp', geometry: 'pedestal', material: 'stone', translation: [0,-0.82,0] },
      { id: 'stem', parent: 'lamp', geometry: 'panel', material: 'slate', translation: [0,0.14,-0.20], scale: [0.74,1.32,0.14] },
      { id: 'glow', parent: 'lamp', geometry: 'bulb', material: 'light', translation: [0,0.28,0.18], scale: [0.28,0.28,0.28] },
      { id: 'switch', parent: 'lamp', geometry: 'post', material: 'stone', translation: [0,-0.28,0.18], scale: [0.22,0.46,0.22] },
    ],
    camera: { eye: [2.85,1.88,3.65], target: [0,0.96,0], fov: 34, near: 0.1, far: 40 },
  };
  for (let index = 0; index < 4; index++) {
    const depth = -0.36 + index * 0.14;
    const scale = 1 - index * 0.03;
    recipe.nodes.push({ id: `rail-${index}`, parent: 'lamp', geometry: 'rail', material: 'brass', translation: [0,0,depth], scale: [scale,scale,1] });
  }
  const rings = [
    { translation: [0,-0.52,0], scale: [0.75,0.75,0.75], rotation: [Math.SQRT1_2,0,0,Math.SQRT1_2], material: 'brass' },
    { translation: [0,-0.04,0.18], scale: [0.25,0.25,0.25], rotation: [Math.SQRT1_2,0,0,Math.SQRT1_2], material: 'brass' },
    { translation: [0,0.28,0.18], scale: [0.40,0.40,0.40], rotation: [0.26,0.18,0,0.948], material: 'slate' },
  ];
  rings.forEach((ring, index) => {
    recipe.nodes.push({ id: `ring-${index}`, parent: 'lamp', geometry: 'ring', ...ring });
  });
  for (let index = 0; index < 8; index++) {
    const side = index < 4 ? -1 : 1;
    const slot = index % 4;
    const angle = Math.PI + side * (0.28 + slot * 0.24);
    const radius = 0.56;
    recipe.nodes.push({
      id: `fin-${index}`, parent: 'lamp', geometry: 'fin', material: 'brass',
      translation: [Math.sin(angle) * radius, -0.52, Math.cos(angle) * radius],
      rotation: [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)],
      scale: [0.72, 0.96 - slot * 0.08, 1],
    });
  }
  return recipe;
}
