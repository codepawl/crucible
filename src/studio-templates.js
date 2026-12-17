import { nodeGeometrySpec, nodeHasGeometry } from './studio-own-mesh.js';
export { nodeHasGeometry };

export const STUDIO_TOOLS = Object.freeze(['select', 'translate', 'rotate', 'scale']);
export const STUDIO_TABS = Object.freeze(['node', 'modifiers', 'look', 'camera', 'export']);
// The shapes of the add menu, in the groups it shows them in and in the order of Blender's Add menu: the basic meshes, then
// text. Every id is one lowercase word, because node ids and button labels are made from it. The lights follow in the menu.
export const STUDIO_PRIMITIVE_GROUPS = Object.freeze([
  Object.freeze({ label: 'Mesh', primitives: Object.freeze(['plane', 'box', 'disc', 'sphere', 'icoSphere', 'cylinder', 'cone', 'torus']) }),
  Object.freeze({ label: 'Text', primitives: Object.freeze(['text']) }),
]);
export const STUDIO_PRIMITIVES = Object.freeze(STUDIO_PRIMITIVE_GROUPS.flatMap(group => group.primitives));

// Categorized procedural generators for the Add menu (Curve, Terrain, Tree, SDF, Floor Plan, Instances/Scatter).
// Kept separate from STUDIO_PRIMITIVE_GROUPS so basic mesh primitives stay compact while generators group cleanly.
export const STUDIO_GENERATOR_GROUPS = Object.freeze([
  Object.freeze({ label: 'Curve', icon: 'modifierWave', generators: Object.freeze(['bezierCurve']) }),
  Object.freeze({ label: 'Terrain', icon: 'modifierDisplace', generators: Object.freeze(['terrain']) }),
  Object.freeze({ label: 'Tree', icon: 'modifierSkin', generators: Object.freeze(['oakTree']) }),
  Object.freeze({ label: 'SDF', icon: 'sphere', generators: Object.freeze(['sdfBlend']) }),
  Object.freeze({ label: 'Floor Plan', icon: 'grid', generators: Object.freeze(['floorPlan']) }),
  Object.freeze({ label: 'Instances', icon: 'modifierBuild', generators: Object.freeze(['scatterInstances']) }),
  Object.freeze({ label: 'Nature', icon: 'modifierSkin', generators: Object.freeze(['grass', 'water']) }),
  Object.freeze({ label: 'FX & Cloud', icon: 'looks', generators: Object.freeze(['cloud', 'explosion']) }),
]);
export const STUDIO_GENERATORS = Object.freeze(STUDIO_GENERATOR_GROUPS.flatMap(group => group.generators));
export const STUDIO_VIEW_PRESETS = Object.freeze(['front', 'back', 'right', 'left', 'top', 'bottom', 'isometric']);
export const STUDIO_LENS_PRESETS = Object.freeze([24, 35, 50, 85]);

export const STUDIO_MATERIAL_PRESETS = Object.freeze({
  clay: Object.freeze({ label: 'Clay', color: [0.68, 0.44, 0.34], roughness: 0.78, metallic: 0, clearcoat: 0, opacity: 1, emission: 0 }),
  'brushed-metal': Object.freeze({ label: 'Metal', color: [0.64, 0.67, 0.7], roughness: 0.28, metallic: 0.94, clearcoat: 0, opacity: 1, emission: 0 }),
  gold: Object.freeze({ label: 'Gold', color: [0.82, 0.56, 0.14], roughness: 0.22, metallic: 0.96, clearcoat: 0, opacity: 1, emission: 0 }),
  ceramic: Object.freeze({ label: 'Ceramic', color: [0.86, 0.85, 0.82], roughness: 0.18, metallic: 0.02, clearcoat: 0.7, clearcoatRoughness: 0.08, opacity: 1, emission: 0 }),
  'glass-coat': Object.freeze({ label: 'Tint coat', color: [0.16, 0.42, 0.62], roughness: 0.14, metallic: 0.12, clearcoat: 1, clearcoatRoughness: 0.04, opacity: 0.62, emission: 0 }),
  'neon-teal': Object.freeze({ label: 'Neon', color: [0.06, 0.62, 0.56], roughness: 0.3, metallic: 0.08, clearcoat: 0, opacity: 1, emission: 2.2, emissiveColor: [0.1, 0.85, 0.74] }),
  'matte-slate': Object.freeze({ label: 'Slate', color: [0.1, 0.12, 0.15], roughness: 0.86, metallic: 0.04, clearcoat: 0, opacity: 1, emission: 0 }),
});

export function primitiveGeometrySpec(primitiveType, schemaVersion = 1) {
  const isV2 = schemaVersion === 2;
  switch (primitiveType) {
    case 'box':
      return {
        labelPrefix: 'Box',
        geometry: isV2 ? { type: 'box', width: 1, height: 1, depth: 1, bevel: 0 } : { type: 'box', bevel: 0 },
        translation: [0, 0.5, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    case 'sphere':
      return {
        labelPrefix: 'Sphere',
        geometry: isV2 ? { type: 'sphere', radius: 0.5, segments: 36, rings: 24 } : { type: 'sphere', segments: 36, rings: 24 },
        translation: [0, 0.5, 0],
        rotation: [0, 0, 0, 1],
        scale: isV2 ? [1, 1, 1] : [0.5, 0.5, 0.5],
      };
    case 'cylinder':
      return {
        labelPrefix: 'Cylinder',
        geometry: isV2 ? { type: 'cylinder', radius: 0.5, height: 1, segments: 48, bevel: 0 } : { type: 'cylinder', segments: 48, bevel: 0 },
        translation: [0, 0.5, 0],
        rotation: [0, 0, 0, 1],
        scale: isV2 ? [1, 1, 1] : [0.5, 1, 0.5],
      };
    case 'cone':
      return {
        labelPrefix: 'Cone',
        geometry: isV2 ? { type: 'cone', radiusTop: 0, radiusBottom: 0.55, height: 1, segments: 48 } : { type: 'cone', radiusTop: 0, radiusBottom: 1, segments: 48 },
        translation: [0, 0.5, 0],
        rotation: [0, 0, 0, 1],
        scale: isV2 ? [1, 1, 1] : [0.55, 1, 0.55],
      };
    case 'torus':
      return {
        labelPrefix: 'Torus',
        geometry: isV2 ? { type: 'torus', radius: 0.7, tubeRadius: 0.168, segments: 56, sides: 24 } : { type: 'torus', tubeRadius: 0.24, segments: 56, sides: 24 },
        translation: [0, 0.72, 0],
        rotation: [0, 0, 0, 1],
        scale: isV2 ? [1, 1, 1] : [0.7, 0.7, 0.7],
      };
    case 'plane':
      return {
        labelPrefix: 'Plane',
        geometry: isV2 ? { type: 'plane', width: 4, depth: 4, segments: 8 } : { type: 'plane', segments: 8 },
        translation: [0, 0.02, 0],
        rotation: isV2 ? [0, 0, 0, 1] : [-0.7071, 0, 0, 0.7071],
        scale: isV2 ? [1, 1, 1] : [4, 4, 1],
      };
    case 'icoSphere':
      return {
        labelPrefix: 'Icosphere',
        geometry: isV2 ? { type: 'icoSphere', radius: 0.5, subdivisions: 2 } : { type: 'icoSphere', subdivisions: 2 },
        translation: [0, 0.5, 0],
        rotation: [0, 0, 0, 1],
        scale: isV2 ? [1, 1, 1] : [0.5, 0.5, 0.5],
      };
    case 'disc':
      return {
        labelPrefix: 'Circle',
        geometry: isV2 ? { type: 'circle', radius: 0.5, segments: 64 } : { type: 'circle', segments: 64 },
        translation: [0, 0.02, 0],
        rotation: [-0.7071, 0, 0, 0.7071],
        scale: isV2 ? [1, 1, 1] : [0.5, 0.5, 1],
      };
    case 'text':
      return {
        labelPrefix: 'Text',
        geometry: { type: 'text', text: 'Text', size: 0.6, depth: 0.12 },
        translation: [0, 0.05, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    default:
      throw new RangeError(`Unknown primitive "${String(primitiveType)}". Use one of ${STUDIO_PRIMITIVES.join(', ')}.`);
  }
}

/** Starting recipe specification for one categorized procedural generator in the Add menu. */
export function generatorSpec(generatorType) {
  switch (generatorType) {
    case 'bezierCurve':
      return {
        id: 'bezierCurve',
        label: 'Bezier curve',
        labelPrefix: 'Curve',
        group: 'Curve',
        icon: 'modifierWave',
        geometry: {
          type: 'curve',
          points: [
            { position: [-1, 0, 0], handleOut: [-0.4, 0.8, 0] },
            { position: [0, 0.7, 0], handleIn: [-0.4, 0.7, 0], handleOut: [0.4, 0.7, 0] },
            { position: [1, 0, 0], handleIn: [0.4, 0.8, 0] },
          ],
          radius: 0.08,
          radialSegments: 12,
          resolution: 16,
        },
        translation: [0, 0.08, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    case 'terrain':
      return {
        id: 'terrain',
        label: 'Terrain',
        labelPrefix: 'Terrain',
        group: 'Terrain',
        icon: 'modifierDisplace',
        geometry: { type: 'terrain', size: 16, resolution: 32, amplitude: 1.5, seed: 3 },
        translation: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    case 'oakTree':
      return {
        id: 'oakTree',
        label: 'Oak tree',
        labelPrefix: 'Tree',
        group: 'Tree',
        icon: 'modifierSkin',
        vegetation: { preset: 'oak', seed: 1 },
        translation: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    case 'sdfBlend':
      return {
        id: 'sdfBlend',
        label: 'Smooth SDF',
        labelPrefix: 'SDF',
        group: 'SDF',
        icon: 'sphere',
        geometry: {
          type: 'sdf',
          resolution: 28,
          root: {
            op: 'union',
            smooth: 0.2,
            children: [
              { shape: 'sphere', radius: 0.45, position: [-0.28, 0, 0] },
              { shape: 'sphere', radius: 0.45, position: [0.28, 0, 0] },
            ],
          },
        },
        translation: [0, 0.5, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    case 'floorPlan':
      return {
        id: 'floorPlan',
        label: 'Floor plan',
        labelPrefix: 'FloorPlan',
        group: 'Floor Plan',
        icon: 'grid',
        geometry: {
          type: 'floorPlan',
          walls: [
            { from: [-2, -1.5], to: [2, -1.5] },
            { from: [2, -1.5], to: [2, 1.5] },
            { from: [2, 1.5], to: [-2, 1.5] },
            { from: [-2, 1.5], to: [-2, -1.5] },
          ],
          openings: [
            { wall: 0, offset: 1.4, kind: 'door' },
            { wall: 2, offset: 1.4, kind: 'window' },
          ],
        },
        translation: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    case 'scatterInstances':
      return {
        id: 'scatterInstances',
        label: 'Scatter instances',
        labelPrefix: 'Scatter',
        group: 'Instances',
        icon: 'modifierBuild',
        geometry: {
          type: 'mesh',
          base: { type: 'plane', segments: 4 },
          stack: [{ op: 'points', at: 'surface', count: 32, seed: 1, radius: 0.08, shape: 'octahedron' }],
        },
        translation: [0, 0.08, 0],
        rotation: [-0.7071, 0, 0, 0.7071],
        scale: [4, 4, 1],
      };
    case 'cloud':
      return {
        id: 'cloud',
        label: 'Cloud',
        labelPrefix: 'Cloud',
        group: 'FX & Cloud',
        icon: 'looks',
        geometry: { type: 'cloud', seed: 1, puffs: 7, width: 3.2, height: 1.5, flatBase: 0.35, resolution: 24 },
        translation: [0, 2.2, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    case 'explosion':
      return {
        id: 'explosion',
        label: 'Explosion',
        labelPrefix: 'Blast',
        group: 'FX & Cloud',
        icon: 'looks',
        explosion: { center: [0, 0.5, 0], size: 4, start: 0, seed: 1, fuel: 'oily', shake: 0 },
      };
    case 'grass':
      return {
        id: 'grass',
        label: 'Grass field',
        labelPrefix: 'Grass',
        group: 'Nature',
        icon: 'modifierSkin',
        grass: { preset: 'meadow', density: 180, seed: 1 },
        translation: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
    case 'water':
      return {
        id: 'water',
        label: 'Water surface',
        labelPrefix: 'Water',
        group: 'Nature',
        icon: 'modifierSkin',
        geometry: { type: 'plane', segments: 32 },
        materialSpec: {
          tag: 'water',
          waterPreset: 'lake',
          turbidity: 0.35,
          caustics: { scale: 1.2, speed: 0.5, intensity: 2, depthFade: 0.35 },
          roughness: 0.08,
          metallic: 0,
        },
        translation: [0, 0.05, 0],
        rotation: [-0.7071, 0, 0, 0.7071],
        scale: [8, 8, 1],
      };
    default:
      throw new RangeError(`Unknown generator "${String(generatorType)}". Use one of ${STUDIO_GENERATORS.join(', ')}.`);
  }
}

function nextUniqueId(taken, base) {
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * Builds one atomic scene operation batch to add a categorized procedural generator to `recipe`.
 * Returns `{ nodeId, label, geometryId, operations }` ready for `controller.applyImportOperations`.
 */
export function buildGeneratorAddOperations(recipe, generatorType, { materialId } = {}) {
  const spec = generatorSpec(generatorType);
  const takenNodeIds = new Set((recipe?.nodes ?? []).map(node => node.id));
  const takenGeometryIds = new Set((recipe?.geometries ?? []).map(geometry => geometry.id));
  const takenMaterialIds = new Set((recipe?.materials ?? []).map(material => material.id));
  const baseSlug = spec.labelPrefix.toLowerCase();
  const nodeId = nextUniqueId(takenNodeIds, baseSlug);
  const operations = [];
  let geometryId = null;

  if (spec.explosion) {
    let explosionId = baseSlug;
    let suffix = 2;
    const usedIds = new Set([
      ...(Array.isArray(recipe?.nodes) ? recipe.nodes : []).map(item => item?.id),
      ...(Array.isArray(recipe?.particles?.systems) ? recipe.particles.systems : []).map(item => item?.emitter ?? item?.id),
      ...(Array.isArray(recipe?.environment?.localVolumes) ? recipe.environment.localVolumes : []).map(item => item?.part),
    ].filter(value => typeof value === 'string'));
    while ([...usedIds].some(existing => existing === explosionId || existing.startsWith(`${explosionId}-`))) {
      explosionId = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    operations.push({ type: 'add-explosion', id: explosionId, ...spec.explosion });
    return { nodeId: explosionId, label: spec.label, geometryId: null, operations };
  }

  const isV2 = recipe?.schemaVersion === 2;
  const node = {
    id: nodeId,
    label: spec.label,
    translation: [...spec.translation],
    rotation: isV2 && generatorType === 'water' ? [0, 0, 0, 1] : [...spec.rotation],
    scale: isV2 && generatorType === 'water' ? [1, 1, 1] : [...spec.scale],
  };

  if (spec.grass) {
    let terrainNode = (recipe?.nodes ?? []).find(candidate => nodeGeometrySpec(recipe, candidate)?.type === 'terrain');
    if (!terrainNode) {
      const groundGeometryId = nextUniqueId(takenGeometryIds, 'geo-terrain');
      takenGeometryIds.add(groundGeometryId);
      const groundNodeId = nextUniqueId(takenNodeIds, 'terrain');
      takenNodeIds.add(groundNodeId);
      let groundMaterialId = recipe?.materials?.[0]?.id ?? null;
      if (!groundMaterialId || !takenMaterialIds.has(groundMaterialId)) {
        groundMaterialId = nextUniqueId(takenMaterialIds, 'clay');
        takenMaterialIds.add(groundMaterialId);
        operations.push({ type: 'add-material', material: { id: groundMaterialId, tag: 'surface', color: [0.34, 0.38, 0.28], roughness: 0.9, metallic: 0 } });
      }
      operations.push({ type: 'add-geometry', geometry: { id: groundGeometryId, type: 'terrain', size: 16, resolution: 24, amplitude: 0.6, seed: 3 } });
      terrainNode = { id: groundNodeId, label: 'Terrain', geometry: groundGeometryId, material: groundMaterialId, translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
      operations.push({ type: 'add-node', node: terrainNode });
    }
    node.grass = { ground: terrainNode.id, ...spec.grass };
    operations.push({ type: 'add-node', node });
    return { nodeId, label: spec.label, geometryId: null, operations };
  }

  if (spec.geometry) {
    geometryId = nextUniqueId(takenGeometryIds, `geo-${baseSlug}`);
    const geometryRecord = isV2 && generatorType === 'water'
      ? { type: 'plane', width: 8, depth: 8, segments: 32 }
      : spec.geometry;
    operations.push({ type: 'add-geometry', geometry: { id: geometryId, ...geometryRecord } });
    let resolvedMaterialId = null;
    if (spec.materialSpec) {
      resolvedMaterialId = nextUniqueId(takenMaterialIds, baseSlug);
      operations.push({ type: 'add-material', material: { id: resolvedMaterialId, ...spec.materialSpec } });
    } else {
      resolvedMaterialId = materialId ?? recipe?.materials?.[0]?.id ?? null;
      if (!resolvedMaterialId || !takenMaterialIds.has(resolvedMaterialId)) {
        resolvedMaterialId = nextUniqueId(takenMaterialIds, 'clay');
        operations.push({
          type: 'add-material',
          material: { id: resolvedMaterialId, tag: 'surface', color: [0.62, 0.62, 0.64], roughness: 0.7, metallic: 0 },
        });
      }
    }
    node.geometry = geometryId;
    node.material = resolvedMaterialId;
  }

  if (spec.vegetation) {
    node.vegetation = { ...spec.vegetation };
  }
  operations.push({ type: 'add-node', node });
  return { nodeId, label: spec.label, geometryId, operations };
}

export const STUDIO_TEMPLATES = Object.freeze({
  blockout: Object.freeze({ label: 'Blockout', description: 'Three grey primitives on the grid, ready to shape' }),
  showcase: Object.freeze({ label: 'Gyro showcase', description: 'Turntable rig with key motion and 3 camera bookmarks' }),
  pedestal: Object.freeze({ label: 'Product studio', description: 'Soft ceramic hero sculpture on studio pedestal' }),
  courtyard: Object.freeze({ label: 'Block courtyard', description: 'Architectural daylight composition ready to block out' }),
  empty: Object.freeze({ label: 'Blank', description: 'Single ground plane and calibrated key light' }),
  cube: Object.freeze({ label: 'Single cube', description: 'One cube resting on the ground under the calibrated key light' }),
});

export function buildTemplateRecipe(templateName = 'blockout') {
  if (!Object.hasOwn(STUDIO_TEMPLATES, templateName)) {
    throw new RangeError(`Unknown Studio template "${String(templateName)}". Use one of ${Object.keys(STUDIO_TEMPLATES).join(', ')}.`);
  }
  if (templateName === 'blockout') {
    return {
      format: 'crucible.scene',
      schemaVersion: 2,
      geometries: [
        { id: 'block', type: 'box', width: 1, height: 1, depth: 1, bevel: 0 },
        { id: 'ball', type: 'sphere', radius: 1, segments: 48, rings: 24 },
        { id: 'spike', type: 'cone', radiusTop: 0, radiusBottom: 0.5, height: 1, segments: 48 },
      ],
      materials: [
        { id: 'clay', tag: 'surface', color: [0.62, 0.62, 0.64], roughness: 0.7, metallic: 0 },
      ],
      nodes: [
        { id: 'cube', label: 'Cube', geometry: 'block', material: 'clay', translation: [0, 0.5, 0] },
        { id: 'sphere', label: 'Sphere', geometry: 'ball', material: 'clay', translation: [-1.6, 0.5, 0.4], scale: [0.5, 0.5, 0.5] },
        { id: 'cone', label: 'Cone', geometry: 'spike', material: 'clay', translation: [1.5, 0.5, -0.6] },
      ],
      camera: { eye: [4.2, 2.9, 4.9], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42, near: 0.1, far: 120 },
      environment: { setup: 'studio', lightDirection: [-3.2, 5.2, 3.8], keyIntensity: 1.65, viewTransform: 'agx' },
      effects: { exposure: 0.96 },
    };
  }
  if (templateName === 'pedestal') {
    return {
      format: 'crucible.scene',
      schemaVersion: 2,
      geometries: [
        { id: 'floor', type: 'box', width: 1, height: 1, depth: 1, bevel: 0 },
        { id: 'plinth', type: 'cylinder', radius: 1, height: 1, segments: 64, bevel: 0.03 },
        { id: 'sculpture', type: 'icoSphere', radius: 1, subdivisions: 3 },
        { id: 'halo', type: 'torus', radius: 1, tubeRadius: 0.1, segments: 64, sides: 24 },
      ],
      materials: [
        { id: 'floor-mat', tag: 'surface', color: [0.09, 0.1, 0.12], roughness: 0.9, metallic: 0.02 },
        { id: 'stone', tag: 'surface', color: [0.52, 0.5, 0.47], roughness: 0.52, metallic: 0.02 },
        { id: 'ceramic', tag: 'surface', color: [0.86, 0.84, 0.8], roughness: 0.18, metallic: 0.02, clearcoat: 0.65, clearcoatRoughness: 0.08 },
        { id: 'brass', tag: 'surface', color: [0.82, 0.56, 0.14], roughness: 0.2, metallic: 0.94 },
      ],
      nodes: [
        { id: 'stage-floor', label: 'Stage floor', geometry: 'floor', material: 'floor-mat', translation: [0, -0.1, 0], scale: [14, 0.2, 14] },
        { id: 'pedestal', label: 'Pedestal', geometry: 'plinth', material: 'stone', translation: [0, 0.35, 0], scale: [1.1, 0.7, 1.1] },
        { id: 'hero-sculpt', label: 'Ceramic form', geometry: 'sculpture', material: 'ceramic', translation: [0, 1.35, 0], scale: [0.65, 0.65, 0.65] },
        { id: 'brass-halo', label: 'Brass halo', geometry: 'halo', material: 'brass', translation: [0, 1.35, 0], rotation: [0.52, 0.16, -0.1, 0.833], scale: [0.92, 0.92, 0.92] },
      ],
      camera: { eye: [3.8, 2.5, 4.2], target: [0, 1.15, 0], up: [0, 1, 0], fov: 40, near: 0.1, far: 120 },
      environment: { setup: 'studio', lightDirection: [-2.8, 4.8, 3.4], keyIntensity: 1.8, viewTransform: 'agx' },
      effects: { exposure: 1.0, bloom: { strength: 0.08, threshold: 1.1, radius: 0.8 } },
    };
  }
  if (templateName === 'courtyard') {
    return {
      format: 'crucible.scene',
      schemaVersion: 2,
      geometries: [
        { id: 'ground-box', type: 'box', width: 1, height: 1, depth: 1, bevel: 0 },
        { id: 'arch-box', type: 'box', width: 1, height: 1, depth: 1, bevel: 0.03 },
        { id: 'dome', type: 'sphere', radius: 1, segments: 36, rings: 20 },
      ],
      materials: [
        { id: 'travertine', tag: 'surface', color: [0.62, 0.56, 0.46], roughness: 0.72, metallic: 0 },
        { id: 'plaster', tag: 'surface', color: [0.76, 0.7, 0.6], roughness: 0.82, metallic: 0 },
        { id: 'terracotta', tag: 'surface', color: [0.64, 0.24, 0.14], roughness: 0.64, metallic: 0 },
        { id: 'copper', tag: 'surface', color: [0.22, 0.46, 0.4], roughness: 0.34, metallic: 0.72 },
      ],
      nodes: [
        { id: 'courtyard-floor', label: 'Courtyard floor', geometry: 'ground-box', material: 'travertine', translation: [0, -0.1, 0], scale: [14, 0.2, 14] },
        { id: 'tower-base', label: 'Main block', geometry: 'arch-box', material: 'plaster', translation: [-0.8, 1.1, -0.4], scale: [1.8, 2.2, 1.8] },
        { id: 'side-wing', label: 'Terracotta wing', geometry: 'arch-box', material: 'terracotta', translation: [1.3, 0.65, 0.5], scale: [1.4, 1.3, 1.4] },
        { id: 'copper-dome', label: 'Copper dome', geometry: 'dome', material: 'copper', translation: [-0.8, 2.2, -0.4], scale: [0.72, 0.72, 0.72], properties: { lint_ignore: 'PENETRATION' } },
      ],
      camera: { eye: [6.4, 4.2, 6.8], target: [0.1, 1.0, 0], up: [0, 1, 0], fov: 42, near: 0.1, far: 160 },
      environment: { setup: 'daylight', lightDirection: [-4.5, 5.8, 3.2], keyIntensity: 2.0, viewTransform: 'agx' },
      effects: { exposure: 0.95, bloom: { strength: 0.06, threshold: 1.2, radius: 0.8 } },
    };
  }
  if (templateName === 'empty') {
    return {
      format: 'crucible.scene',
      schemaVersion: 2,
      geometries: [
        { id: 'floor', type: 'box', width: 1, height: 1, depth: 1, bevel: 0 },
      ],
      materials: [
        { id: 'floor-mat', tag: 'surface', color: [0.11, 0.13, 0.15], roughness: 0.88, metallic: 0.04 },
      ],
      nodes: [
        { id: 'stage-floor', label: 'Stage floor', geometry: 'floor', material: 'floor-mat', translation: [0, -0.1, 0], scale: [12, 0.2, 12] },
      ],
      camera: { eye: [3.8, 2.5, 4.2], target: [0, 0.2, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 120 },
      environment: { setup: 'studio', lightDirection: [-3, 5, 3.5], keyIntensity: 1.7, viewTransform: 'agx' },
      effects: { exposure: 0.98, bloom: { strength: 0.06, threshold: 1.1, radius: 0.8 } },
    };
  }
  if (templateName === 'cube') {
    // The Blank scene with one unit cube standing on the floor, so the floor, the key light and the look are the same ones.
    const blank = buildTemplateRecipe('empty');
    return {
      ...blank,
      geometries: [...blank.geometries, { id: 'block', type: 'box', width: 1, height: 1, depth: 1, bevel: 0 }],
      materials: [...blank.materials, { id: 'clay', tag: 'surface', color: [0.62, 0.62, 0.64], roughness: 0.7, metallic: 0 }],
      nodes: [...blank.nodes, { id: 'cube', label: 'Cube', geometry: 'block', material: 'clay', translation: [0, 0.5, 0] }],
      camera: { eye: [3.2, 2.2, 3.6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 120 },
    };
  }
  return {
    format: 'crucible.scene',
    schemaVersion: 2,
    geometries: [
      { id: 'floor', type: 'box', width: 1, height: 1, depth: 1, bevel: 0 },
      { id: 'plinth', type: 'cone', radiusTop: 1.2, radiusBottom: 1.35, height: 1, segments: 48 },
      { id: 'ring', type: 'torus', radius: 1, tubeRadius: 0.14, segments: 64, sides: 28 },
      { id: 'core', type: 'sphere', radius: 1, segments: 48, rings: 24 },
      { id: 'beacon', type: 'box', width: 1, height: 1, depth: 1, bevel: 0.05 },
    ],
    materials: [
      { id: 'slate', tag: 'surface', color: [0.07, 0.08, 0.1], roughness: 0.85, metallic: 0.05 },
      { id: 'stone', tag: 'surface', color: [0.26, 0.27, 0.29], roughness: 0.48, metallic: 0.02 },
      { id: 'brass', tag: 'surface', color: [0.72, 0.42, 0.07], roughness: 0.24, metallic: 0.92 },
      { id: 'teal-glow', tag: 'surface', color: [0.04, 0.48, 0.42], roughness: 0.28, metallic: 0.1, emission: 1.35, emissiveColor: [0.08, 0.72, 0.62] },
      { id: 'coral', tag: 'surface', color: [0.64, 0.08, 0.06], roughness: 0.34, metallic: 0.08 },
    ],
    nodes: [
      { id: 'stage-floor', label: 'Stage floor', geometry: 'floor', material: 'slate', translation: [0, -0.1, 0], scale: [12, 0.2, 12] },
      { id: 'plinth-base', label: 'Plinth', geometry: 'plinth', material: 'stone', translation: [0, 0.275, 0], scale: [1, 0.55, 1] },
      { id: 'gyro-ring', label: 'Gyro ring', geometry: 'ring', material: 'brass', translation: [0, 1.7, 0], rotation: [0.28, 0.34, 0, 0.9], scale: [0.95, 0.95, 0.95] },
      { id: 'energy-core', label: 'Energy core', geometry: 'core', material: 'teal-glow', translation: [0, 1.7, 0], scale: [0.48, 0.48, 0.48] },
      { id: 'side-beacon', label: 'Side beacon', geometry: 'beacon', material: 'coral', translation: [1.9, 0.45, -0.8], scale: [0.42, 0.9, 0.42] },
    ],
    camera: { eye: [4.2, 2.9, 4.9], target: [0, 1.15, 0], up: [0, 1, 0], fov: 42, near: 0.1, far: 120 },
    environment: { setup: 'studio', lightDirection: [-3.2, 5.2, 3.8], keyIntensity: 1.65, viewTransform: 'agx' },
    effects: { exposure: 0.96, bloom: { strength: 0.12, threshold: 1.05, radius: 0.9 } },
    motion: {
      duration: 4,
      loop: true,
      tracks: [
        {
          kind: 'node',
          id: 'gyro-ring',
          property: 'rotation',
          keyframes: [
            { time: 0, value: [0.28, 0.34, 0, 0.9] },
            { time: 2, value: [-0.28, 0.72, 0.2, 0.6] },
            { time: 4, value: [0.28, 0.34, 0, 0.9] },
          ],
        },
      ],
    },
    timeline: {
      shots: [
        { name: 'Hero', duration: 2, motionStart: 0, camera: { eye: [4.2, 2.9, 4.9], target: [0, 1.15, 0], up: [0, 1, 0], fov: 42 } },
        { name: 'Detail', duration: 2, motionStart: 0, camera: { eye: [1.9, 2.1, 2.35], target: [0, 1.7, 0], up: [0, 1, 0], fov: 36 } },
        { name: 'Top', duration: 2, motionStart: 0, camera: { eye: [0.05, 6.8, 0.25], target: [0, 0.6, 0], up: [0, 1, 0], fov: 45 } },
      ],
    },
  };
}
