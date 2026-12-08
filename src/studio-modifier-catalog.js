import { MAX_ARRAY_COUNT, MAX_STACK_NODES } from './mesh-operations.js';

// The modifiers of the Modifiers tab: what each writes when added, the fields it shows and the menu group it sits in.
// One entry is one row of the Add Modifier menu. Most entries are one recipe operation; simple_deform is four rows
// (Twist, Bend, Taper, Stretch), told apart by its mode, and an entry's `matches` says which stack nodes it edits.
// A node no entry matches (an agent wrote a field expression or a texture the panel has no control for) still shows,
// switches, moves and applies, with its name and no fields.

// The bounds of the recipe, kept here because the modules that own them are large and the panel is part of the core
// entry. tests/studio-modifier-panel.test.js and tests/studio-modifier-catalog.test.js keep them equal to the recipe's own.
export const MODIFIER_LIMITS = Object.freeze({
  subdivisionLevels: 4,
  bevelSegments: 16,
  arrayCount: MAX_ARRAY_COUNT,
  distance: 1000,
  maxStackNodes: MAX_STACK_NODES,
  screwSteps: 256,
  screwIterations: 64,
  smoothIterations: 64,
  laplacianIterations: 64,
  remeshResolution: 256,
  oceanResolution: 16,
  seed: 0x7fffffff,
  buildFrame: 1e6,
  noiseScale: 1000,
  normalWeight: 100,
  triangulateVertices: 4096,
});

// Built-in inline primitive targets offered alongside scene nodes for target-taking modifiers (Boolean, Shrinkwrap, Data transfer).
export const MODIFIER_TARGET_PRIMITIVES = Object.freeze({
  box: Object.freeze({ label: 'Primitive: Box', spec: Object.freeze({ type: 'box' }) }),
  sphere: Object.freeze({ label: 'Primitive: Sphere', spec: Object.freeze({ type: 'sphere', segments: 16, rings: 12 }) }),
  cylinder: Object.freeze({ label: 'Primitive: Cylinder', spec: Object.freeze({ type: 'cylinder', segments: 24 }) }),
});

const AXIS_CHOICES = choicesOf(['x', 'y', 'z'], axis => axis.toUpperCase());
const FALLOFF_CHOICES = choicesOf(['smooth', 'linear', 'constant']);
const DISPLACE_DIRECTION_CHOICES = Object.freeze([{ value: 'normal', label: 'Normal' }, ...AXIS_CHOICES]);
const BUILD_ORDER_CHOICES = choicesOf(['index', 'random', 'axis'], order => ({ index: 'Face order', random: 'Random', axis: 'Along an axis' })[order]);
const WAVE_AXES_CHOICES = Object.freeze([{ value: 'xy', label: 'X and Y' }, { value: 'x', label: 'X' }, { value: 'y', label: 'Y' }]);
const UV_PROJECTION_CHOICES = choicesOf(['cube', 'cylinder', 'sphere', 'smart'], mode => ({ cube: 'Cube', cylinder: 'Cylinder', sphere: 'Sphere', smart: 'Smart' })[mode]);
const UV_UNWRAP_METHOD_CHOICES = choicesOf(['conformal', 'angle_based', 'semantic'], method => ({
  conformal: 'Conformal',
  angle_based: 'Angle based',
  semantic: 'Semantic (WASM)',
})[method]);
const UV_PACK_SHAPE_CHOICES = choicesOf(['aabb', 'convex', 'concave'], shape => ({ aabb: 'Box', convex: 'Convex', concave: 'Concave' })[shape]);
const UV_ROTATION_METHOD_CHOICES = choicesOf(['none', 'axis_aligned', 'cardinal', 'any'], method => ({
  none: 'None',
  axis_aligned: 'Axis aligned',
  cardinal: '90 degree',
  any: 'Any angle',
})[method]);
const SUBDIVIDE_MODE_CHOICES = choicesOf(['catmull_clark', 'simple'], mode => ({ catmull_clark: 'Catmull-Clark', simple: 'Simple' })[mode]);
const SUBDIVIDE_UV_SMOOTH_CHOICES = choicesOf(['linear', 'keep_corners', 'all'], mode => ({ linear: 'Linear', keep_corners: 'Keep corners', all: 'All' })[mode]);
const SUBDIVIDE_BOUNDARY_SMOOTH_CHOICES = choicesOf(['keep_corners', 'all'], mode => ({ keep_corners: 'Keep corners', all: 'All' })[mode]);
const DECIMATE_MODE_CHOICES = choicesOf(['collapse', 'planar', 'unsubdivide'], mode => ({ collapse: 'Collapse', planar: 'Planar', unsubdivide: 'Unsubdivide' })[mode]);
const REMESH_MODE_CHOICES = choicesOf(['voxel', 'blocks', 'smooth', 'sharp']);
const REMESH_SIZING_CHOICES = choicesOf(['resolution', 'voxel'], mode => ({ resolution: 'Resolution', voxel: 'Voxel size' })[mode]);
const CAST_SHAPE_CHOICES = choicesOf(['sphere', 'cylinder', 'cuboid']);
const BEVEL_AFFECT_CHOICES = choicesOf(['edges', 'vertices']);
const BEVEL_OFFSET_CHOICES = choicesOf(['offset', 'width', 'depth', 'percent', 'absolute']);
const BEVEL_MITER_OUTER_CHOICES = choicesOf(['sharp', 'patch', 'arc']);
const BEVEL_MITER_INNER_CHOICES = choicesOf(['sharp', 'arc']);
const BOOLEAN_OPERATION_CHOICES = choicesOf(['union', 'difference', 'intersect']);
const SHRINKWRAP_MODE_CHOICES = choicesOf(['nearest', 'project', 'nearest_vertex', 'target_normal_project'], mode => ({
  nearest: 'Nearest surface',
  project: 'Project',
  nearest_vertex: 'Nearest vertex',
  target_normal_project: 'Target normal',
})[mode]);
const SHRINKWRAP_WRAP_CHOICES = choicesOf(['on_surface', 'outside', 'outside_surface', 'inside', 'above_surface'], mode => ({
  on_surface: 'On surface',
  outside: 'Outside',
  outside_surface: 'Outside surface',
  inside: 'Inside',
  above_surface: 'Above surface',
})[mode]);
const SHRINKWRAP_MISS_CHOICES = choicesOf(['keep', 'error'], mode => ({ keep: 'Keep original', error: 'Report error' })[mode]);
const WEIGHTED_NORMAL_MODE_CHOICES = choicesOf(['face_area', 'corner_angle', 'face_area_and_angle'], mode => ({
  face_area: 'Face area',
  corner_angle: 'Corner angle',
  face_area_and_angle: 'Area and angle',
})[mode]);
const NORMAL_EDIT_MODE_CHOICES = choicesOf(['radial', 'directional']);
const NORMAL_EDIT_MIX_CHOICES = choicesOf(['copy', 'add', 'subtract', 'multiply']);
const CORRECTIVE_SMOOTH_TYPE_CHOICES = choicesOf(['simple', 'length_weight'], mode => ({ simple: 'Simple', length_weight: 'Length weight' })[mode]);
const DATA_TRANSFER_MAPPING_CHOICES = choicesOf(['nearest_surface', 'nearest_vertex'], mode => ({
  nearest_surface: 'Nearest surface',
  nearest_vertex: 'Nearest vertex',
})[mode]);
const DATA_TRANSFER_LAYER_CHOICES = choicesOf(['normals', 'uv', 'vertex_group', 'color', 'edge_marks'], layer => ({
  normals: 'Normals',
  uv: 'UVs',
  vertex_group: 'Vertex groups',
  color: 'Vertex colors',
  edge_marks: 'Edge marks',
})[layer]);
const DATA_TRANSFER_MIX_CHOICES = choicesOf(['replace', 'mix', 'add', 'multiply']);

function choicesOf(values, labelOf = value => value[0].toUpperCase() + value.slice(1)) {
  return Object.freeze(values.map(value => Object.freeze({ value, label: labelOf(value) })));
}

const constant = value => () => value;

// Field builders: the key the node stores, the label, the control and what the recipe assumes when the node leaves it out.
const integer = (key, label, min, max, fallback) => ({ key, label, control: 'integer', min, max, fallback: constant(fallback) });
const number = (key, label, min, max, step, fallback) => ({ key, label, control: 'number', min, max, step, fallback: constant(fallback) });
const toggle = (key, label, fallback) => ({ key, label, control: 'toggle', fallback: constant(fallback) });
const choice = (key, label, choices, fallback) => ({ key, label, control: 'choice', choices, fallback: constant(fallback) });
const vector = (key, label, fallback) => ({ key, label, control: 'vector', fallback: constant(fallback) });
const sceneTarget = (key, label, fallback) => ({ key, label, control: 'sceneTarget', fallback: constant(fallback) });
const angle = (key, label, fallback) => number(key, label, 0, 180, 1, fallback);
const turn = (key, label, fallback) => number(key, label, -3600, 3600, 1, fallback);
const span = (key, label, fallback) => number(key, label, -1e4, 1e4, 0.01, fallback);
const positive = (key, label, max, step, fallback) => ({ ...number(key, label, 0, max, step, fallback), exclusiveMinimum: true });

// Noise displacement keeps its noise in a field expression, { noise: { scale, seed } }; these fields read and write inside it.
const noiseOf = node => node.field?.noise ?? {};
const withNoise = (node, change) => ({ ...node, field: { noise: { ...noiseOf(node), ...change } } });
const isPlainNoise = field => typeof field === 'object' && field !== null && Object.keys(field).length === 1 && typeof field.noise === 'object' && field.noise !== null;

// UV warp stores 2D pairs ([u, v]) for offset, scale and center; these helpers read and update one axis cleanly.
const pairOf = (value, fallback) => (Array.isArray(value) && value.length === 2 ? value : typeof value === 'number' ? [value, value] : fallback);
const withPairAxis = (node, key, axis, value, fallback) => {
  const next = [...pairOf(node[key], fallback)];
  next[axis] = value;
  return { ...node, [key]: next };
};

// Target records the panel can edit: a scene geometry reference ({ geometry: '<id>' }) or one of the inline primitive presets.
function isEditableTargetRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (typeof record.geometry === 'string' && record.geometry.length > 0) return true;
  return Object.hasOwn(MODIFIER_TARGET_PRIMITIVES, record.type);
}

function simpleDeform(mode, title, icon) {
  const usesAngle = mode === 'twist' || mode === 'bend';
  return {
    op: 'simple_deform',
    title,
    icon,
    group: 'deform',
    matches: node => (node.mode ?? 'twist') === mode,
    create: () => (usesAngle ? { op: 'simple_deform', mode, axis: 'y', angle: 45 } : { op: 'simple_deform', mode, axis: 'y', factor: 0.5 }),
    fields: [
      choice('axis', 'Axis', AXIS_CHOICES, 'z'),
      usesAngle ? turn('angle', 'Angle', 45) : number('factor', 'Factor', -10, 10, 0.05, 0.5),
    ],
  };
}

const ENTRIES = {
  // Generate: modifiers that make new faces or replace them. The everyday five lead the menu.
  subdivide: {
    title: 'Subdivision',
    icon: 'sphere',
    group: 'generate',
    create: () => ({ op: 'subdivide', levels: 1 }),
    fields: [
      choice('mode', 'Method', SUBDIVIDE_MODE_CHOICES, 'catmull_clark'),
      integer('levels', 'Levels', 1, MODIFIER_LIMITS.subdivisionLevels, 1),
      choice('uvSmooth', 'UV smooth', SUBDIVIDE_UV_SMOOTH_CHOICES, 'linear'),
      choice('boundarySmooth', 'Boundary smooth', SUBDIVIDE_BOUNDARY_SMOOTH_CHOICES, 'keep_corners'),
    ],
  },
  mirror: {
    title: 'Mirror',
    icon: 'duplicate',
    group: 'generate',
    create: () => ({ op: 'mirror', axis: 'x', merge: 0.001 }),
    fields: [choice('axis', 'Axis', AXIS_CHOICES, 'x'), number('merge', 'Merge distance', 0, MODIFIER_LIMITS.distance, 0.001, 0.001)],
  },
  array: {
    title: 'Array',
    icon: 'grid',
    group: 'generate',
    create: () => ({ op: 'array', count: 2, relativeOffset: [1, 0, 0] }),
    fields: [
      integer('count', 'Count', 1, MODIFIER_LIMITS.arrayCount, 2),
      { key: 'relativeOffset', label: 'Relative offset', control: 'vector', fallback: node => (node.offset === undefined ? [1, 0, 0] : [0, 0, 0]) },
      vector('offset', 'Constant offset', [0, 0, 0]),
      number('merge', 'Merge distance', 0, MODIFIER_LIMITS.distance, 0.001, 0),
    ],
  },
  bevel: {
    title: 'Bevel',
    icon: 'cone',
    group: 'generate',
    create: () => ({ op: 'bevel', width: 0.05, segments: 2 }),
    tidy: node => {
      if ((node.affect ?? 'edges') === 'vertices') {
        const { edges: unusedEdges, miterOuter: unusedOuter, miterInner: unusedInner, ...rest } = node;
        return rest;
      }
      const { verts: unusedVerts, ...rest } = node;
      return rest;
    },
    fields: [
      choice('affect', 'Affect', BEVEL_AFFECT_CHOICES, 'edges'),
      positive('width', 'Width', MODIFIER_LIMITS.distance, 0.01, 0.05),
      integer('segments', 'Segments', 1, MODIFIER_LIMITS.bevelSegments, 1),
      number('profile', 'Profile', 0, 1, 0.05, 0.5),
      choice('offsetType', 'Offset type', BEVEL_OFFSET_CHOICES, 'offset'),
      toggle('clampOverlap', 'Clamp overlap', true),
      { ...choice('miterOuter', 'Outer miter', BEVEL_MITER_OUTER_CHOICES, 'sharp'), visible: node => (node.affect ?? 'edges') === 'edges' },
      { ...choice('miterInner', 'Inner miter', BEVEL_MITER_INNER_CHOICES, 'sharp'), visible: node => (node.affect ?? 'edges') === 'edges' },
      toggle('markSeam', 'Mark seam', false),
      toggle('markSharp', 'Mark sharp', false),
    ],
  },
  solidify: {
    title: 'Solidify',
    icon: 'node',
    group: 'generate',
    create: () => ({ op: 'solidify', thickness: 0.1 }),
    fields: [
      positive('thickness', 'Thickness', MODIFIER_LIMITS.distance, 0.01, 0.1),
      number('offset', 'Offset', -1, 1, 0.1, -1),
      toggle('evenThickness', 'Even thickness', true),
    ],
  },
  screw: {
    title: 'Screw',
    icon: 'modifierScrew',
    group: 'generate',
    create: () => ({ op: 'screw', axis: 'y', angle: 360, steps: 16 }),
    fields: [
      choice('axis', 'Axis', AXIS_CHOICES, 'z'),
      turn('angle', 'Angle', 360),
      integer('steps', 'Steps', 1, MODIFIER_LIMITS.screwSteps, 16),
      integer('iterations', 'Turns', 1, MODIFIER_LIMITS.screwIterations, 1),
      span('lift', 'Lift', 0),
    ],
  },
  wireframe: {
    title: 'Wireframe',
    icon: 'modifierWireframe',
    group: 'generate',
    create: () => ({ op: 'wireframe', thickness: 0.02 }),
    fields: [
      positive('thickness', 'Thickness', MODIFIER_LIMITS.distance, 0.01, 0.02),
      number('offset', 'Offset', -1, 1, 0.1, 0),
      toggle('evenOffset', 'Even thickness', true),
      toggle('replace', 'Replace faces', true),
    ],
  },
  skin: {
    title: 'Skin',
    icon: 'modifierSkin',
    group: 'generate',
    matches: node => node.radius === undefined || typeof node.radius === 'number',
    create: () => ({ op: 'skin', radius: 0.05 }),
    fields: [positive('radius', 'Radius', MODIFIER_LIMITS.distance, 0.01, 0.1)],
  },
  decimate: {
    title: 'Decimate',
    icon: 'modifierDecimate',
    group: 'generate',
    create: () => ({ op: 'decimate', ratio: 0.5 }),
    tidy: node => {
      const mode = node.mode ?? 'collapse';
      const { ratio, angleLimit, delimit, allBoundaries, iterations, ...rest } = node;
      if (mode === 'planar') {
        return {
          ...rest,
          ...(angleLimit !== undefined ? { angleLimit } : {}),
          ...(delimit !== undefined ? { delimit } : {}),
          ...(allBoundaries !== undefined ? { allBoundaries } : {}),
        };
      }
      if (mode === 'unsubdivide') {
        return { ...rest, ...(iterations !== undefined ? { iterations } : {}) };
      }
      return { ...rest, ratio: ratio ?? 0.5 };
    },
    fields: [
      choice('mode', 'Mode', DECIMATE_MODE_CHOICES, 'collapse'),
      { ...positive('ratio', 'Ratio', 1, 0.05, 0.5), visible: node => (node.mode ?? 'collapse') === 'collapse' },
      { ...angle('angleLimit', 'Angle limit', 5), visible: node => node.mode === 'planar' },
      { ...toggle('allBoundaries', 'All boundaries', false), visible: node => node.mode === 'planar' },
      { ...integer('iterations', 'Iterations', 1, 16, 1), visible: node => node.mode === 'unsubdivide' },
    ],
  },
  remesh: {
    title: 'Remesh',
    icon: 'modifierRemesh',
    group: 'generate',
    create: () => ({ op: 'remesh', resolution: 24 }),
    tidy: node => {
      const { smoothIterations, sharpness, ...rest } = node;
      return {
        ...rest,
        ...(node.mode === 'smooth' && smoothIterations !== undefined ? { smoothIterations } : {}),
        ...(node.mode === 'sharp' && sharpness !== undefined ? { sharpness } : {}),
      };
    },
    fields: [
      choice('mode', 'Mode', REMESH_MODE_CHOICES, 'voxel'),
      {
        ...choice('sizing', 'Size by', REMESH_SIZING_CHOICES, 'resolution'),
        get: node => (node.voxelSize !== undefined ? 'voxel' : 'resolution'),
        set: (node, value) => {
          const { voxelSize: unusedVoxel, resolution: unusedRes, ...rest } = node;
          return value === 'voxel' ? { ...rest, voxelSize: 0.1 } : { ...rest, resolution: 24 };
        },
      },
      { ...integer('resolution', 'Resolution', 4, MODIFIER_LIMITS.remeshResolution, 24), visible: node => node.voxelSize === undefined },
      { ...positive('voxelSize', 'Voxel size', MODIFIER_LIMITS.distance, 0.01, 0.1), visible: node => node.voxelSize !== undefined },
      { ...integer('smoothIterations', 'Smooth passes', 0, 8, 2), visible: node => node.mode === 'smooth' },
      { ...number('sharpness', 'Sharpness', 0, 2, 0.1, 1), visible: node => node.mode === 'sharp' },
    ],
  },
  multires: {
    title: 'Multiresolution',
    icon: 'tierBalanced',
    group: 'generate',
    matches: node => node.strokes === undefined && node.displacements === undefined,
    create: () => ({ op: 'multires', levels: 1, sculptLevel: 1, mode: 'catmull_clark' }),
    tidy: node => {
      const levels = node.levels ?? 1;
      const sculptLevel = Math.min(levels, node.sculptLevel ?? levels);
      return { ...node, levels, sculptLevel };
    },
    fields: [
      choice('mode', 'Method', SUBDIVIDE_MODE_CHOICES, 'catmull_clark'),
      integer('levels', 'Levels', 0, MODIFIER_LIMITS.subdivisionLevels, 1),
      integer('sculptLevel', 'Sculpt level', 0, MODIFIER_LIMITS.subdivisionLevels, 1),
      choice('uvSmooth', 'UV smooth', SUBDIVIDE_UV_SMOOTH_CHOICES, 'keep_corners'),
      choice('boundarySmooth', 'Boundary smooth', SUBDIVIDE_BOUNDARY_SMOOTH_CHOICES, 'all'),
    ],
  },
  weld: {
    title: 'Weld',
    icon: 'modifierWeld',
    group: 'generate',
    create: () => ({ op: 'weld', distance: 0.001 }),
    fields: [positive('distance', 'Distance', MODIFIER_LIMITS.distance, 0.001, 0.001)],
  },
  triangulate: {
    title: 'Triangulate',
    icon: 'modifierTriangulate',
    group: 'generate',
    create: () => ({ op: 'triangulate', minVertices: 4 }),
    fields: [integer('minVertices', 'Minimum corners', 4, MODIFIER_LIMITS.triangulateVertices, 4)],
  },
  build: {
    title: 'Build',
    icon: 'modifierBuild',
    group: 'generate',
    create: () => ({ op: 'build', order: 'random', seed: 0, frame: 30, length: 60 }),
    // Only a random order takes a seed and only an axis order takes an axis, so changing the order drops the other one.
    tidy: node => {
      const { seed, axis, ...rest } = node;
      return { ...rest, ...(node.order === 'random' && seed !== undefined ? { seed } : {}), ...(node.order === 'axis' && axis !== undefined ? { axis } : {}) };
    },
    fields: [
      choice('order', 'Order', BUILD_ORDER_CHOICES, 'index'),
      { ...integer('seed', 'Seed', 0, MODIFIER_LIMITS.seed, 0), visible: node => node.order === 'random' },
      { ...choice('axis', 'Axis', AXIS_CHOICES, 'y'), visible: node => node.order === 'axis' },
      number('frame', 'Frame', -MODIFIER_LIMITS.buildFrame, MODIFIER_LIMITS.buildFrame, 1, 0),
      number('start', 'Start', -MODIFIER_LIMITS.buildFrame, MODIFIER_LIMITS.buildFrame, 1, 0),
      positive('length', 'Length', MODIFIER_LIMITS.buildFrame, 1, 60),
      toggle('reverse', 'Reverse', false),
    ],
  },
  bounding_box: { title: 'Bounding box', icon: 'modifierBoundingBox', group: 'generate', create: () => ({ op: 'bounding_box' }), fields: [] },
  convex_hull: { title: 'Convex hull', icon: 'modifierConvexHull', group: 'generate', create: () => ({ op: 'convex_hull' }), fields: [] },
  boolean: {
    title: 'Boolean',
    icon: 'seeThrough',
    group: 'generate',
    matches: node => isEditableTargetRecord(node.cutter),
    create: () => ({
      op: 'boolean',
      operation: 'difference',
      cutter: { type: 'box' },
      translation: [0.4, 0.4, 0.4],
      scale: [0.8, 0.8, 0.8],
    }),
    fields: [
      choice('operation', 'Operation', BOOLEAN_OPERATION_CHOICES, 'difference'),
      sceneTarget('cutter', 'Object', { type: 'box' }),
      vector('translation', 'Offset', [0, 0, 0]),
      vector('scale', 'Scale', [1, 1, 1]),
    ],
  },

  // Deform: modifiers that move the vertices and keep the faces.
  twist: simpleDeform('twist', 'Twist', 'modifierTwist'),
  bend: simpleDeform('bend', 'Bend', 'modifierBend'),
  taper: simpleDeform('taper', 'Taper', 'modifierTaper'),
  stretch: simpleDeform('stretch', 'Stretch', 'modifierStretch'),
  cast: {
    title: 'Cast',
    icon: 'modifierCast',
    group: 'deform',
    create: () => ({ op: 'cast', factor: 0.5 }),
    fields: [
      choice('shape', 'Shape', CAST_SHAPE_CHOICES, 'sphere'),
      number('factor', 'Factor', 0, 1, 0.05, 0.5),
      number('size', 'Size', 0, 1e6, 0.1, 0),
      number('radius', 'Radius', 0, 1e6, 0.1, 0),
      toggle('useX', 'X axis', true),
      toggle('useY', 'Y axis', true),
      toggle('useZ', 'Z axis', true),
      vector('center', 'Center', [0, 0, 0]),
    ],
  },
  shrinkwrap: {
    title: 'Shrinkwrap',
    icon: 'snap',
    group: 'deform',
    matches: node => node.group === undefined && isEditableTargetRecord(node.target),
    create: () => ({
      op: 'shrinkwrap',
      target: { type: 'sphere', segments: 16, rings: 12 },
      mode: 'nearest',
      wrapMode: 'on_surface',
      offset: 0,
      onMiss: 'keep',
    }),
    tidy: node => {
      if (node.mode === 'project') {
        return { ...node, direction: node.direction ?? [0, -1, 0] };
      }
      const { direction: unusedDirection, ...rest } = node;
      return rest;
    },
    fields: [
      sceneTarget('target', 'Target', { type: 'sphere', segments: 16, rings: 12 }),
      choice('mode', 'Wrap method', SHRINKWRAP_MODE_CHOICES, 'nearest'),
      choice('wrapMode', 'Snap mode', SHRINKWRAP_WRAP_CHOICES, 'on_surface'),
      { ...vector('direction', 'Direction', [0, -1, 0]), visible: node => node.mode === 'project' },
      number('offset', 'Offset', 0, MODIFIER_LIMITS.distance, 0.01, 0),
      choice('onMiss', 'On miss', SHRINKWRAP_MISS_CHOICES, 'error'),
      vector('translation', 'Target offset', [0, 0, 0]),
      vector('scale', 'Target scale', [1, 1, 1]),
    ],
  },
  displace: {
    title: 'Displace',
    icon: 'modifierDisplace',
    group: 'deform',
    matches: node => node.source === undefined && isPlainNoise(node.field),
    create: () => ({ op: 'displace', field: { noise: { scale: 3, seed: 0 } }, strength: 0.2 }),
    fields: [
      number('strength', 'Strength', -MODIFIER_LIMITS.distance, MODIFIER_LIMITS.distance, 0.01, 1),
      { ...positive('scale', 'Noise scale', MODIFIER_LIMITS.noiseScale, 0.1, 1), get: node => noiseOf(node).scale ?? 1, set: (node, value) => withNoise(node, { scale: value }) },
      { ...integer('seed', 'Seed', 0, MODIFIER_LIMITS.seed, 0), get: node => noiseOf(node).seed ?? 0, set: (node, value) => withNoise(node, { seed: value }) },
      number('midlevel', 'Midlevel', -10, 10, 0.05, 0.5),
      choice('direction', 'Direction', DISPLACE_DIRECTION_CHOICES, 'normal'),
    ],
  },
  smooth: {
    title: 'Smooth',
    icon: 'modifierSmooth',
    group: 'deform',
    create: () => ({ op: 'smooth', factor: 0.5, iterations: 1 }),
    fields: [number('factor', 'Factor', -2, 2, 0.05, 0.5), integer('iterations', 'Repeat', 1, MODIFIER_LIMITS.smoothIterations, 1)],
  },
  smooth_laplacian: {
    title: 'Laplacian smooth',
    icon: 'modifierLaplacian',
    group: 'deform',
    matches: node => node.group === undefined,
    create: () => ({ op: 'smooth_laplacian', factor: 0.5, iterations: 1 }),
    fields: [
      positive('factor', 'Factor', 1, 0.05, 0.5),
      integer('iterations', 'Repeat', 1, MODIFIER_LIMITS.laplacianIterations, 1),
      toggle('preserveVolume', 'Keep volume', true),
      toggle('pinBoundary', 'Pin open edges', true),
    ],
  },
  corrective_smooth: {
    title: 'Corrective smooth',
    icon: 'modifierSmooth',
    group: 'deform',
    matches: node => node.rest === undefined && node.group === undefined,
    create: () => ({ op: 'corrective_smooth', factor: 0.5, iterations: 5 }),
    fields: [
      number('factor', 'Factor', 0, 1, 0.05, 0.5),
      integer('iterations', 'Repeat', 1, MODIFIER_LIMITS.smoothIterations, 5),
      choice('smoothType', 'Smooth type', CORRECTIVE_SMOOTH_TYPE_CHOICES, 'simple'),
      number('scale', 'Scale', 0, 2, 0.05, 1),
      toggle('onlySmooth', 'Only smooth', false),
      toggle('pinBoundaries', 'Pin boundaries', false),
    ],
  },
  wave: {
    title: 'Wave',
    icon: 'modifierWave',
    group: 'deform',
    create: () => ({ op: 'wave', height: 0.1, width: 0.5 }),
    fields: [
      span('height', 'Height', 0.5),
      positive('width', 'Width', 1e4, 0.05, 1.5),
      number('narrowness', 'Narrowness', 0, 50, 0.1, 1.5),
      span('speed', 'Speed', 0.25),
      number('time', 'Time', -1e6, 1e6, 0.1, 0),
      choice('axes', 'Axes', WAVE_AXES_CHOICES, 'xy'),
      toggle('cyclic', 'Repeat', true),
      toggle('normal', 'Along normals', false),
    ],
  },
  hook: {
    title: 'Hook',
    icon: 'modifierHook',
    group: 'deform',
    create: () => ({ op: 'hook', center: [0, 0.5, 0], radius: 0.75, translation: [0, 0.5, 0] }),
    fields: [
      vector('center', 'Center', [0, 0, 0]),
      vector('translation', 'Move by', [0, 0, 0]),
      positive('radius', 'Radius', 1e4, 0.05, 1),
      number('strength', 'Strength', 0, 1, 0.05, 1),
      choice('falloff', 'Falloff', FALLOFF_CHOICES, 'smooth'),
    ],
  },
  warp: {
    title: 'Warp',
    icon: 'modifierWarp',
    group: 'deform',
    create: () => ({ op: 'warp', from: [0, 0.5, 0], to: [0.4, 0.9, 0], radius: 0.75 }),
    fields: [
      vector('from', 'From', [0, 0, 0]),
      vector('to', 'To', [0, 0, 0]),
      positive('radius', 'Radius', 1e4, 0.05, 1),
      choice('curve', 'Falloff', FALLOFF_CHOICES, 'smooth'),
      turn('twist', 'Twist', 0),
    ],
  },
  ocean: {
    title: 'Ocean',
    icon: 'modifierOcean',
    group: 'deform',
    matches: node => node.wake === undefined,
    create: () => ({ op: 'ocean', size: 10, windSpeed: 6 }),
    fields: [
      choice('axis', 'Up axis', AXIS_CHOICES, 'y'),
      positive('windSpeed', 'Wind speed', 60, 0.5, 10),
      turn('direction', 'Wind direction', 0),
      number('choppiness', 'Choppiness', 0, 4, 0.1, 1),
      number('size', 'Size', 1, 1e4, 1, 100),
      integer('seed', 'Seed', 0, MODIFIER_LIMITS.seed, 0),
      number('time', 'Time', -1e6, 1e6, 0.1, 0),
      integer('resolution', 'Detail', 1, MODIFIER_LIMITS.oceanResolution, 8),
      number('coverage', 'Foam', -1, 1, 0.05, 0),
    ],
  },

  // Normals: modifiers that change how the faces shade, not where they are.
  smooth_by_angle: {
    title: 'Smooth by angle',
    icon: 'modifierSmoothByAngle',
    group: 'normals',
    create: () => ({ op: 'smooth_by_angle', angle: 30 }),
    fields: [angle('angle', 'Angle', 30), toggle('ignoreSharp', 'Ignore sharp edges', false)],
  },
  weighted_normal: {
    title: 'Weighted normal',
    icon: 'modifierWeightedNormal',
    group: 'normals',
    create: () => ({ op: 'weighted_normal', angle: 30 }),
    fields: [
      choice('mode', 'Weighting mode', WEIGHTED_NORMAL_MODE_CHOICES, 'face_area'),
      angle('angle', 'Angle', 30),
      number('weight', 'Weight', 1, MODIFIER_LIMITS.normalWeight, 1, 50),
      toggle('keepSharp', 'Keep sharp', true),
      toggle('faceInfluence', 'Face influence', false),
    ],
  },
  edge_split: {
    title: 'Edge split',
    icon: 'modifierEdgeSplit',
    group: 'normals',
    create: () => ({ op: 'edge_split', angle: 30 }),
    fields: [angle('angle', 'Angle', 30)],
  },
  normal_edit: {
    title: 'Normal edit',
    icon: 'modifierSmoothByAngle',
    group: 'normals',
    matches: node => node.group === undefined && node.target === undefined,
    create: () => ({ op: 'normal_edit', mode: 'radial', mixFactor: 1 }),
    tidy: node => {
      if (node.mode === 'directional') {
        return { ...node, direction: node.direction ?? [0, 1, 0] };
      }
      const { direction: unusedDirection, ...rest } = node;
      return rest;
    },
    fields: [
      choice('mode', 'Mode', NORMAL_EDIT_MODE_CHOICES, 'radial'),
      vector('offset', 'Offset', [0, 0, 0]),
      { ...vector('direction', 'Direction', [0, 1, 0]), visible: node => node.mode === 'directional' },
      choice('mixMode', 'Mix mode', NORMAL_EDIT_MIX_CHOICES, 'copy'),
      number('mixFactor', 'Mix factor', 0, 1, 0.05, 1),
      angle('mixLimit', 'Max angle', 180),
    ],
  },
  recalc_normals: {
    title: 'Recalculate normals',
    icon: 'reset',
    group: 'normals',
    create: () => ({ op: 'recalc_normals', inside: false }),
    fields: [toggle('inside', 'Point inside', false)],
  },
  data_transfer: {
    title: 'Data transfer',
    icon: 'link',
    group: 'normals',
    matches: node => node.group === undefined && isEditableTargetRecord(node.source) && Array.isArray(node.layers) && node.layers.length === 1,
    create: () => ({
      op: 'data_transfer',
      source: { type: 'sphere', segments: 16, rings: 12 },
      mapping: 'nearest_surface',
      layers: ['normals'],
      mixMode: 'replace',
      mixFactor: 1,
    }),
    fields: [
      sceneTarget('source', 'Source', { type: 'sphere', segments: 16, rings: 12 }),
      choice('mapping', 'Mapping', DATA_TRANSFER_MAPPING_CHOICES, 'nearest_surface'),
      {
        ...choice('layer', 'Layer', DATA_TRANSFER_LAYER_CHOICES, 'normals'),
        get: node => node.layers?.[0] ?? 'normals',
        set: (node, value) => ({ ...node, layers: [value] }),
      },
      choice('mixMode', 'Mix mode', DATA_TRANSFER_MIX_CHOICES, 'replace'),
      number('mixFactor', 'Mix factor', 0, 1, 0.05, 1),
      vector('translation', 'Source offset', [0, 0, 0]),
      vector('scale', 'Source scale', [1, 1, 1]),
    ],
  },

  // UV: modifiers that lay the surface out flat for a texture.
  uv_project: {
    title: 'UV project',
    icon: 'modifierUvProject',
    group: 'uv',
    create: () => ({ op: 'uv_project', mode: 'cube' }),
    tidy: node => {
      if (node.mode === 'smart') return node;
      const { angleLimit: unusedLimit, ...rest } = node;
      return rest;
    },
    fields: [
      choice('mode', 'Shape', UV_PROJECTION_CHOICES, 'cube'),
      { ...choice('axis', 'Axis', AXIS_CHOICES, 'y'), visible: node => node.mode === 'cylinder' || node.mode === 'sphere' },
      { ...number('angleLimit', 'Angle limit', 1, 89, 1, 66), visible: node => node.mode === 'smart' },
      number('margin', 'Margin', 0, 0.2, 0.005, 0.01),
      toggle('pack', 'Pack islands', true),
      toggle('rotate', 'Rotate islands', true),
      choice('shape', 'Pack shape', UV_PACK_SHAPE_CHOICES, 'aabb'),
      choice('rotationMethod', 'Rotation', UV_ROTATION_METHOD_CHOICES, 'axis_aligned'),
    ],
  },
  uv_unwrap: {
    title: 'UV unwrap',
    icon: 'modifierUvUnwrap',
    group: 'uv',
    matches: node => node.seams === undefined,
    create: () => ({ op: 'uv_unwrap' }),
    tidy: node => {
      if (node.method === 'semantic') return node;
      const { fast: unusedFast, raysPerEdge: unusedRays, ...rest } = node;
      return rest;
    },
    fields: [
      choice('method', 'Method', UV_UNWRAP_METHOD_CHOICES, 'conformal'),
      number('margin', 'Margin', 0, 0.2, 0.005, 0.01),
      number('maxDistortion', 'Most stretch', 0, 100, 0.05, 0.25),
      choice('shape', 'Pack shape', UV_PACK_SHAPE_CHOICES, 'aabb'),
      choice('rotationMethod', 'Rotation', UV_ROTATION_METHOD_CHOICES, 'axis_aligned'),
      { ...toggle('fast', 'Fast mode', false), visible: node => node.method === 'semantic' },
      { ...integer('raysPerEdge', 'Visibility rays', 4, 64, 16), visible: node => node.method === 'semantic' },
    ],
  },
  uv_pack: {
    title: 'UV pack',
    icon: 'modifierUvProject',
    group: 'uv',
    create: () => ({ op: 'uv_pack', margin: 0.01, rotate: true }),
    fields: [
      number('margin', 'Margin', 0, 0.2, 0.005, 0.01),
      toggle('rotate', 'Rotate islands', true),
      choice('shape', 'Pack shape', UV_PACK_SHAPE_CHOICES, 'aabb'),
      choice('rotationMethod', 'Rotation', UV_ROTATION_METHOD_CHOICES, 'axis_aligned'),
    ],
  },
  uv_warp: {
    title: 'UV warp',
    icon: 'modifierWarp',
    group: 'uv',
    matches: node => node.group === undefined,
    create: () => ({ op: 'uv_warp', offset: [0.1, 0], scale: [1, 1], rotation: 0, center: [0.5, 0.5] }),
    fields: [
      { ...number('offsetU', 'Offset U', -1000, 1000, 0.01, 0), get: node => pairOf(node.offset, [0, 0])[0], set: (node, value) => withPairAxis(node, 'offset', 0, value, [0, 0]) },
      { ...number('offsetV', 'Offset V', -1000, 1000, 0.01, 0), get: node => pairOf(node.offset, [0, 0])[1], set: (node, value) => withPairAxis(node, 'offset', 1, value, [0, 0]) },
      { ...number('scaleU', 'Scale U', -1000, 1000, 0.05, 1), get: node => pairOf(node.scale, [1, 1])[0], set: (node, value) => withPairAxis(node, 'scale', 0, value, [1, 1]) },
      { ...number('scaleV', 'Scale V', -1000, 1000, 0.05, 1), get: node => pairOf(node.scale, [1, 1])[1], set: (node, value) => withPairAxis(node, 'scale', 1, value, [1, 1]) },
      turn('rotation', 'Rotation', 0),
      { ...number('centerU', 'Pivot U', -1000, 1000, 0.05, 0.5), get: node => pairOf(node.center, [0.5, 0.5])[0], set: (node, value) => withPairAxis(node, 'center', 0, value, [0.5, 0.5]) },
      { ...number('centerV', 'Pivot V', -1000, 1000, 0.05, 0.5), get: node => pairOf(node.center, [0.5, 0.5])[1], set: (node, value) => withPairAxis(node, 'center', 1, value, [0.5, 0.5]) },
    ],
  },
};

/** The groups of the Add Modifier menu, in order. */
export const MODIFIER_GROUP_TITLES = Object.freeze({ generate: 'Generate', deform: 'Deform', normals: 'Normals', uv: 'UV' });

/** Every entry by its menu id, frozen, with `op` filled in (the id when the entry names none). */
export const MODIFIERS = Object.freeze(Object.fromEntries(Object.entries(ENTRIES).map(([id, entry]) => [id, Object.freeze({ op: id, ...entry, fields: Object.freeze(entry.fields) })])));

/**
 * Stack operations the recipe runs that have no row: each needs input a panel field cannot hold. They still show in the
 * stack with their name when an agent writes them. tests/studio-modifier-catalog.test.js keeps this list and the table
 * covering every stack operation.
 */
export const AGENT_ONLY_OPERATIONS = Object.freeze({
  set_position: 'a vector field expression',
  lattice: 'a list of cage points to move',
  curve: 'a path of points',
  join: 'another mesh of the scene and its 4x4 matrix',
  mask: 'a vertex group',
  to_curve: 'an edge selection rule or list',
  vertex_weight_edit: 'a vertex group',
  vertex_weight_mix: 'two vertex groups',
  vertex_weight_proximity: 'a vertex group and a target mesh',
  surface_deform: 'a target mesh and its rest pose',
  laplacian_deform: 'anchor vertices and where they move',
  mesh_deform: 'a cage mesh and its rest pose',
  repeat: 'named state and field expression steps',
  simulate: 'named state and field expression steps run frame by frame',
  points: 'a point source with field expressions for radius and selection',
});

export const MODIFIER_NAMES = Object.freeze(Object.keys(MODIFIERS));

/** The rows of the Add Modifier menus, in order: the menu id, the title, the icon and the group of each. */
export const MODIFIER_CHOICES = Object.freeze(MODIFIER_NAMES.map(id => Object.freeze({ operation: id, title: MODIFIERS[id].title, icon: MODIFIERS[id].icon, group: MODIFIERS[id].group })));

/** The rows by group, in menu order: [{ group, title, choices }]. */
export const MODIFIER_CHOICE_GROUPS = Object.freeze(Object.entries(MODIFIER_GROUP_TITLES).map(([group, title]) => Object.freeze({
  group,
  title,
  choices: Object.freeze(MODIFIER_CHOICES.filter(entry => entry.group === group)),
})));

/** The menu id of the entry that edits this stack node, or null when none does. */
export function modifierIdOf(node) {
  return MODIFIER_NAMES.find(id => MODIFIERS[id].op === node.op && (MODIFIERS[id].matches?.(node) ?? true)) ?? null;
}

/** The value a field shows for a node: what the node holds, or what the recipe assumes when it leaves the field out. */
export function modifierFieldValue(node, field) {
  if (field.get) return field.get(node);
  return node[field.key] ?? field.fallback(node);
}

/** The node with one field changed, tidied so the combination stays one the recipe takes. */
export function withModifierField(node, id, field, value) {
  const changed = field.set ? field.set(node, value) : { ...node, [field.key]: value };
  return MODIFIERS[id].tidy ? MODIFIERS[id].tidy(changed) : changed;
}
