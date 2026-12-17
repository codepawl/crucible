function circlePath(radius, count) {
  const points = [];
  for (let index = 0; index < count; index++) {
    const angle = (index / count) * Math.PI * 2;
    points.push([
      Number((Math.cos(angle) * radius).toFixed(4)),
      Number((Math.sin(angle) * radius).toFixed(4)),
      0,
    ]);
  }
  return points;
}

function cradleContour() {
  const outerRadius = 0.58;
  const innerRadius = 0.44;
  const centerY = 0.48;
  const steps = 24;
  const sweep = Math.PI * 0.74;
  const outer = [[-outerRadius, 0], [-outerRadius, centerY]];
  for (let step = 1; step <= steps; step++) {
    const angle = Math.PI - (step / steps) * sweep;
    outer.push([
      Number((Math.cos(angle) * outerRadius).toFixed(4)),
      Number((centerY + Math.sin(angle) * outerRadius).toFixed(4)),
    ]);
  }
  const inner = [];
  for (let step = steps; step >= 1; step--) {
    const angle = Math.PI - (step / steps) * sweep;
    inner.push([
      Number((Math.cos(angle) * innerRadius).toFixed(4)),
      Number((centerY + Math.sin(angle) * innerRadius).toFixed(4)),
    ]);
  }
  inner.push([-innerRadius, 0.12], [0.42, 0.12], [0.42, 0.18], [0.54, 0.18], [0.54, 0]);
  return [...outer, ...inner];
}

function domeProfile() {
  const radius = 0.205;
  const profile = [[0, 0], [0.155, 0], [0.175, 0.025], [0.175, 0.06], [0.158, 0.08], [0.195, 0.11]];
  const rings = 10;
  for (let step = 0; step <= rings; step++) {
    const angle = (step / rings) * (Math.PI * 0.5);
    profile.push([
      Number((Math.cos(angle) * radius).toFixed(4)),
      Number((0.15 + Math.sin(angle) * radius).toFixed(4)),
    ]);
  }
  return profile;
}

export function createAgentPreviewFixture() {
  return {
    format: 'crucible.scene',
    schemaVersion: 2,
    geometries: [
      { id: 'plinth', type: 'box', bevel: 0.024, subdivisions: 1 },
      { id: 'slab', type: 'box', bevel: 0.010, subdivisions: 1 },
      {
        id: 'cradle',
        type: 'extrude',
        contour: cradleContour(),
        depth: 0.64,
        bevel: 0.016,
        bevelSegments: 2,
      },
      {
        id: 'drum',
        type: 'lathe',
        profile: domeProfile(),
        segments: 36,
      },
      {
        id: 'ring',
        type: 'tube',
        path: circlePath(0.295, 48),
        radius: 0.028,
        segments: 64,
        radialSegments: 16,
        closed: true,
      },
      {
        id: 'swatch',
        type: 'lathe',
        profile: [
          [0, 0], [0.145, 0], [0.155, 0.014], [0.155, 0.056], [0.140, 0.068],
          [0.155, 0.080], [0.155, 0.196], [0.132, 0.220], [0, 0.220],
        ],
        segments: 32,
      },
    ],
    materials: [
      {
        id: 'graphite',
        color: [0.22, 0.24, 0.27],
        metallic: 0.06,
        roughness: 0.84,
        pattern: {
          type: 'stone',
          colors: [[0.24, 0.26, 0.30], [0.42, 0.44, 0.48]],
          size: 0.32,
          count: 8,
          bump: 0.14,
          seed: 13,
          resolution: 256,
        },
      },
      {
        id: 'ceramic',
        color: [0.82, 0.80, 0.77],
        metallic: 0.02,
        roughness: 0.34,
      },
      {
        id: 'walnut',
        color: [0.46, 0.29, 0.17],
        metallic: 0.04,
        roughness: 0.42,
        pattern: {
          type: 'planks',
          colors: [[0.36, 0.25, 0.18], [0.68, 0.50, 0.36]],
          size: 0.28,
          count: 10,
          bump: 0.24,
          seed: 7,
          axis: 'x',
          resolution: 256,
        },
      },
      {
        id: 'anodized',
        color: [0.17, 0.19, 0.23],
        metallic: 0.88,
        roughness: 0.18,
      },
      {
        id: 'brass',
        color: [0.88, 0.67, 0.30],
        metallic: 0.92,
        roughness: 0.19,
      },
      {
        id: 'light',
        color: [1.0, 0.84, 0.54],
        metallic: 0.02,
        roughness: 0.34,
        emission: 3.4,
        emissiveColor: [1.0, 0.72, 0.32],
      },
    ],
    nodes: [
      { id: 'rig', label: 'Material calibration rig', translation: [0, 0, 0] },
      { id: 'plinth', parent: 'rig', geometry: 'plinth', material: 'graphite', translation: [0, 0.08, 0], scale: [2.80, 0.16, 2.00] },
      { id: 'datum-bar', parent: 'rig', geometry: 'slab', material: 'brass', translation: [0, 0.162, 0.86], scale: [2.44, 0.014, 0.030] },
      { id: 'scale-tick-0', parent: 'rig', geometry: 'slab', material: 'brass', translation: [0.34, 0.162, 0.76], scale: [0.018, 0.012, 0.075] },
      { id: 'scale-tick-1', parent: 'rig', geometry: 'slab', material: 'brass', translation: [0.78, 0.162, 0.76], scale: [0.018, 0.012, 0.075] },
      { id: 'scale-tick-2', parent: 'rig', geometry: 'slab', material: 'brass', translation: [1.22, 0.162, 0.76], scale: [0.018, 0.012, 0.075] },
      // Hero cutaway shaderball calibration assembly anchored on a machined anodized saddle
      { id: 'saddle', parent: 'rig', geometry: 'slab', material: 'anodized', translation: [-0.42, 0.202, -0.06], scale: [1.26, 0.09, 0.86] },
      { id: 'cradle', parent: 'rig', geometry: 'cradle', material: 'ceramic', translation: [-0.42, 0.244, -0.38], scale: [1, 1, 1] },
      { id: 'core-bezel', parent: 'rig', geometry: 'slab', material: 'anodized', translation: [-0.79, 0.69, -0.06], scale: [0.055, 0.56, 0.50] },
      { id: 'core', parent: 'rig', geometry: 'slab', material: 'light', translation: [-0.75, 0.69, -0.06], scale: [0.055, 0.48, 0.42] },
      { id: 'drum-mount', parent: 'rig', geometry: 'slab', material: 'anodized', translation: [-0.30, 0.43, -0.06], scale: [0.24, 0.14, 0.24] },
      { id: 'drum', parent: 'rig', geometry: 'drum', material: 'anodized', translation: [-0.30, 0.495, -0.06], scale: [1, 1, 1] },
      { id: 'brass-ring', parent: 'rig', geometry: 'ring', material: 'brass', translation: [-0.30, 0.675, -0.06], rotation: [66, -20, 16], scale: [1, 1, 1] },
      { id: 'collar-0', parent: 'rig', geometry: 'slab', material: 'brass', translation: [-0.30, 0.378, -0.06], scale: [0.28, 0.040, 0.28] },
      { id: 'collar-1', parent: 'rig', geometry: 'slab', material: 'brass', translation: [-0.30, 0.675, -0.06], rotation: [66, -20, 16], scale: [0.59, 0.034, 0.034] },
      // Material calibration swatch tray + 4 uniform turned swatches sharing geometry "swatch"
      { id: 'swatch-tray', parent: 'rig', geometry: 'slab', material: 'anodized', translation: [0.78, 0.168, 0.08], scale: [0.92, 0.024, 1.06] },
      { id: 'swatch-0', parent: 'rig', geometry: 'swatch', material: 'graphite', translation: [0.56, 0.176, -0.16], scale: [1, 1, 1] },
      { id: 'swatch-1', parent: 'rig', geometry: 'swatch', material: 'walnut', translation: [1.00, 0.176, -0.16], scale: [1, 1, 1] },
      { id: 'swatch-2', parent: 'rig', geometry: 'swatch', material: 'anodized', translation: [0.56, 0.176, 0.32], scale: [1, 1, 1] },
      { id: 'swatch-3', parent: 'rig', geometry: 'swatch', material: 'brass', translation: [1.00, 0.176, 0.32], scale: [1, 1, 1] },
    ],
    camera: { eye: [2.75, 1.80, 3.85], target: [-0.04, 0.46, 0.02], fov: 30, near: 0.1, far: 80 },
    environment: {
      world: true,
      lightDirection: [0.58, 0.72, 0.44],
      keyColor: [2.6, 2.46, 2.26],
      fillIntensity: 0.26,
      ambientIntensity: 0.28,
      skyTop: [0.042, 0.048, 0.062],
      skyBottom: [0.118, 0.130, 0.156],
      viewTransform: 'agx',
      pointLights: [
        { position: [-0.14, 0.74, 0.46], color: [1.0, 0.74, 0.38], intensity: 2.6, radius: 0.34 },
        { position: [2.35, 1.85, -1.65], color: [0.72, 0.84, 1.0], intensity: 3.8, radius: 0.55 },
      ],
    },
    shadow: { extent: 3.6, distance: 7.5, far: 18 },
    effects: { exposure: 1.06, bloom: { strength: 0.18, threshold: 1.1, radius: 0.45 }, vignette: 0.12 },
  };
}
