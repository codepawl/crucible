import { MAX_ARRAY_COUNT, MAX_RETOPO_FACES, MAX_RETOPO_RELAX_ITERATIONS, MAX_STACK_NODES, MIN_RETOPO_FACES, RETOPO_MODES } from './mesh-operations.js';
// Mirrors MAX_REMESH_RELAX_ITERATIONS of src/mesh-remesh-finish.js, which the Studio entry must not import.
const MAX_REMESH_RELAX_ITERATIONS = 8;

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
const MIRROR_PLANE_CHOICES = choicesOf(['x', 'y', 'z', 'xy', 'xz', 'yz', 'xyz'], planes => planes.toUpperCase().split('').join(' + '));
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
const RETOPO_MODE_CHOICES = choicesOf(RETOPO_MODES);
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
const SHRINKWRAP_AXIS_CHOICES = Object.freeze([
  { value: 'custom', label: 'Custom vector' },
  ...AXIS_CHOICES,
  { value: 'normal', label: 'Vertex normal' },
]);
const SHRINKWRAP_CULL_CHOICES = choicesOf(['none', 'front', 'back']);
const ARRAY_SHAPE_CHOICES = choicesOf(['line', 'circle', 'transform'], shape => ({ line: 'Line', circle: 'Circle', transform: 'Transform' })[shape]);
const SOLIDIFY_MODE_CHOICES = choicesOf(['simple', 'complex']);
const SOLIDIFY_THICKNESS_MODE_CHOICES = choicesOf(['constraints', 'even', 'fixed'], mode => ({ constraints: 'Constraints', even: 'Even', fixed: 'Fixed' })[mode]);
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
const optionalSceneTarget = (key, label) => ({ key, label, control: 'sceneTarget', optional: true, fallback: constant(null) });
const angle = (key, label, fallback) => number(key, label, 0, 180, 1, fallback);
const turn = (key, label, fallback) => number(key, label, -3600, 3600, 1, fallback);
const span = (key, label, fallback) => number(key, label, -1e4, 1e4, 0.01, fallback);
const positive = (key, label, max, step, fallback) => ({ ...number(key, label, 0, max, step, fallback), exclusiveMinimum: true });

// Noise displacement keeps its noise in a field expression, { noise: { scale, seed } }; these fields read and write inside it.
const noiseOf = node => node.field?.noise ?? {};
const withNoise = (node, change) => ({ ...node, field: { noise: { ...noiseOf(node), ...change } } });
const isPlainNoise = field => typeof field === 'object' && field !== null && Object.keys(field).length === 1 && typeof field.noise === 'object' && field.noise !== null;

const whenProp = (fieldSpec, prop, expected, fallback) => ({
  ...fieldSpec,
  visible: node => (Array.isArray(expected) ? expected.includes(node[prop] ?? fallback) : (node[prop] ?? fallback) === expected),
});

const withoutGroup = node => node.group === undefined;

// UV warp stores 2D pairs ([u, v]) for offset, scale and center; these helpers read and update one axis cleanly.
const pairOf = (value, fallback) => (Array.isArray(value) && value.length === 2 ? value : typeof value === 'number' ? [value, value] : fallback);
const withPairAxis = (node, key, axis, value, fallback) => {
  const next = [...pairOf(node[key], fallback)];
  next[axis] = value;
  return { ...node, [key]: next };
};
const pairAxisField = (key, label, min, max, step, fallbackValue, sourceKey, axis, fallbackPair) => ({
  ...number(key, label, min, max, step, fallbackValue),
  get: node => pairOf(node[sourceKey], fallbackPair)[axis],
  set: (node, value) => withPairAxis(node, sourceKey, axis, value, fallbackPair),
});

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
    template: usesAngle ? { op: 'simple_deform', mode, axis: 'y', angle: 45 } : { op: 'simple_deform', mode, axis: 'y', factor: 0.5 },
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
    template: { op: 'subdivide', levels: 1 },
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
    template: { op: 'mirror', axis: 'x', merge: 0.001 },
    fields: [
      {
        ...choice('axis', 'Mirror over', MIRROR_PLANE_CHOICES, 'x'),
        get: node => node.axes?.toSorted().join('') ?? node.axis ?? 'x',
        set: (node, value) => {
          const { axis: unusedAxis, axes: unusedAxes, ...rest } = node;
          return value.length === 1 ? { ...rest, axis: value } : { ...rest, axes: value.split('') };
        },
      },
      number('merge', 'Merge distance', 0, MODIFIER_LIMITS.distance, 0.001, 0.001),
      toggle('bisect', 'Cut at the plane', false),
      whenProp(toggle('flip', 'Keep negative side', false), 'bisect', true, false),
    ],
    tidy: node => {
      if (node.bisect) return node;
      const { bisect: unusedBisect, flip: unusedFlip, ...rest } = node;
      return rest;
    },
  },
  array: {
    title: 'Array',
    icon: 'grid',
    group: 'generate',
    matches: node => (
      node.shape !== 'curve'
      && node.fitLength === undefined
      && node.randomize === undefined
      && (node.transform === undefined || !Array.isArray(node.transform))
      && (node.startCap === undefined || isEditableTargetRecord(node.startCap))
      && (node.endCap === undefined || isEditableTargetRecord(node.endCap))
    ),
    template: { op: 'array', count: 2, relativeOffset: [1, 0, 0] },
    tidy: node => {
      const shape = node.shape ?? 'line';
      const {
        axis, center, angle: circleAngle, transform, offset, relativeOffset, startCap, endCap, ...rest
      } = node;
      if (shape === 'circle') {
        const nextAngle = circleAngle === undefined || circleAngle === 0 ? 360 : circleAngle;
        const allowCaps = Math.abs(nextAngle) !== 360;
        return {
          ...rest,
          shape: 'circle',
          axis: axis ?? 'y',
          ...(center !== undefined ? { center } : {}),
          angle: nextAngle,
          ...(allowCaps && startCap !== undefined ? { startCap } : {}),
          ...(allowCaps && endCap !== undefined ? { endCap } : {}),
        };
      }
      if (shape === 'transform') {
        return {
          ...rest,
          shape: 'transform',
          transform: transform ?? { translation: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          ...(relativeOffset !== undefined ? { relativeOffset } : {}),
          ...(offset !== undefined ? { offset } : {}),
          ...(startCap !== undefined ? { startCap } : {}),
          ...(endCap !== undefined ? { endCap } : {}),
        };
      }
      const next = { ...rest };
      delete next.shape;
      if (relativeOffset !== undefined) next.relativeOffset = relativeOffset;
      else if (offset === undefined) next.relativeOffset = [1, 0, 0];
      if (offset !== undefined) next.offset = offset;
      if (startCap !== undefined) next.startCap = startCap;
      if (endCap !== undefined) next.endCap = endCap;
      return next;
    },
    fields: [
      choice('shape', 'Shape', ARRAY_SHAPE_CHOICES, 'line'),
      integer('count', 'Count', 1, MODIFIER_LIMITS.arrayCount, 2),
      whenProp(
        { key: 'relativeOffset', label: 'Relative offset', control: 'vector', fallback: node => (node.offset === undefined && (node.shape ?? 'line') === 'line' ? [1, 0, 0] : [0, 0, 0]) },
        'shape', ['line', 'transform'], 'line',
      ),
      whenProp(vector('offset', 'Constant offset', [0, 0, 0]), 'shape', ['line', 'transform'], 'line'),
      whenProp(choice('axis', 'Axis', AXIS_CHOICES, 'y'), 'shape', 'circle', 'line'),
      whenProp(vector('center', 'Center', [0, 0, 0]), 'shape', 'circle', 'line'),
      whenProp(
        {
          ...number('angle', 'Angle', -360, 360, 5, 360),
          set: (node, value) => ({ ...node, angle: value === 0 ? 360 : value }),
        },
        'shape', 'circle', 'line',
      ),
      whenProp(
        {
          ...vector('transformTranslation', 'Step offset', [1, 0, 0]),
          get: node => node.transform?.translation ?? [0, 0, 0],
          set: (node, value) => ({ ...node, transform: { ...(node.transform ?? {}), translation: value } }),
        },
        'shape', 'transform', 'line',
      ),
      whenProp(
        {
          ...vector('transformRotation', 'Step rotation', [0, 0, 0]),
          get: node => (Array.isArray(node.transform?.rotation) && node.transform.rotation.length === 3
            ? node.transform.rotation.map(radians => Math.round((radians * 180 / Math.PI) * 100) / 100)
            : [0, 0, 0]),
          set: (node, degrees) => ({
            ...node,
            transform: { ...(node.transform ?? {}), rotation: degrees.map(value => value * Math.PI / 180) },
          }),
        },
        'shape', 'transform', 'line',
      ),
      whenProp(
        {
          ...vector('transformScale', 'Step scale', [1, 1, 1]),
          get: node => {
            const raw = node.transform?.scale;
            if (Array.isArray(raw) && raw.length === 3) return raw;
            if (typeof raw === 'number') return [raw, raw, raw];
            return [1, 1, 1];
          },
          set: (node, value) => ({
            ...node,
            transform: { ...(node.transform ?? {}), scale: value.map(component => Math.max(0.01, component)) },
          }),
        },
        'shape', 'transform', 'line',
      ),
      number('merge', 'Merge distance', 0, MODIFIER_LIMITS.distance, 0.001, 0),
      {
        ...optionalSceneTarget('startCap', 'Start cap'),
        visible: node => !((node.shape ?? 'line') === 'circle' && Math.abs(node.angle ?? 360) === 360),
      },
      {
        ...optionalSceneTarget('endCap', 'End cap'),
        visible: node => !((node.shape ?? 'line') === 'circle' && Math.abs(node.angle ?? 360) === 360),
      },
    ],
  },
  bevel: {
    title: 'Bevel',
    icon: 'cone',
    group: 'generate',
    template: { op: 'bevel', width: 0.05, segments: 2 },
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
      whenProp(choice('miterOuter', 'Outer miter', BEVEL_MITER_OUTER_CHOICES, 'sharp'), 'affect', 'edges', 'edges'),
      whenProp(choice('miterInner', 'Inner miter', BEVEL_MITER_INNER_CHOICES, 'sharp'), 'affect', 'edges', 'edges'),
      toggle('markSeam', 'Mark seam', false),
      toggle('markSharp', 'Mark sharp', false),
    ],
  },
  solidify: {
    title: 'Solidify',
    icon: 'node',
    group: 'generate',
    template: { op: 'solidify', thickness: 0.1 },
    tidy: node => {
      const mode = node.mode ?? 'simple';
      if (mode === 'complex') {
        const { evenThickness: unusedEven, clamp: unusedClamp, rimOnly: unusedRimOnly, ...rest } = node;
        return { ...rest, mode: 'complex' };
      }
      const { thicknessMode: unusedThicknessMode, maxReach: unusedReach, ...rest } = node;
      if (rest.mode === 'simple') delete rest.mode;
      if (rest.rim === false) delete rest.rimOnly;
      return rest;
    },
    fields: [
      choice('mode', 'Mode', SOLIDIFY_MODE_CHOICES, 'simple'),
      positive('thickness', 'Thickness', MODIFIER_LIMITS.distance, 0.01, 0.1),
      number('offset', 'Offset', -1, 1, 0.1, -1),
      whenProp(toggle('evenThickness', 'Even thickness', true), 'mode', 'simple', 'simple'),
      whenProp(number('clamp', 'Thickness clamp', 0, 100, 0.05, 0), 'mode', 'simple', 'simple'),
      whenProp(choice('thicknessMode', 'Boundary mode', SOLIDIFY_THICKNESS_MODE_CHOICES, 'constraints'), 'mode', 'complex', 'simple'),
      whenProp(number('maxReach', 'Max reach', 1, 100, 0.5, 3), 'mode', 'complex', 'simple'),
      toggle('rim', 'Fill rim', true),
      {
        ...toggle('rimOnly', 'Only rim', false),
        visible: node => (node.mode ?? 'simple') === 'simple' && node.rim !== false,
      },
    ],
  },
  screw: {
    title: 'Screw',
    icon: 'modifierScrew',
    group: 'generate',
    template: { op: 'screw', axis: 'y', angle: 360, steps: 16 },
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
    template: { op: 'wireframe', thickness: 0.02 },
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
    template: { op: 'skin', radius: 0.05 },
    fields: [positive('radius', 'Radius', MODIFIER_LIMITS.distance, 0.01, 0.1)],
  },
  decimate: {
    title: 'Decimate',
    icon: 'modifierDecimate',
    group: 'generate',
    template: { op: 'decimate', ratio: 0.5 },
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
      whenProp(positive('ratio', 'Ratio', 1, 0.05, 0.5), 'mode', 'collapse', 'collapse'),
      whenProp(angle('angleLimit', 'Angle limit', 5), 'mode', 'planar'),
      whenProp(toggle('allBoundaries', 'All boundaries', false), 'mode', 'planar'),
      whenProp(integer('iterations', 'Iterations', 1, 16, 1), 'mode', 'unsubdivide'),
    ],
  },
  remesh: {
    title: 'Remesh',
    icon: 'modifierRemesh',
    group: 'generate',
    template: { op: 'remesh', resolution: 24 },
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
      whenProp(integer('smoothIterations', 'Smooth passes', 0, 8, 2), 'mode', 'smooth'),
      whenProp(number('sharpness', 'Sharpness', 0, 2, 0.1, 1), 'mode', 'sharp'),
      integer('relaxIterations', 'Relax passes', 0, MAX_REMESH_RELAX_ITERATIONS, 0),
      number('adaptivity', 'Merge flat faces', 0, 1, 0.1, 0),
      whenProp(toggle('preserveVolume', 'Keep volume', false), 'mode', ['voxel', 'blocks', 'smooth', 'sharp'], 'voxel'),
    ],
  },
  retopo: {
    title: 'Retopo',
    icon: 'modifierRemesh',
    group: 'generate',
    template: { op: 'retopo', targetFaces: 1000 },
    fields: [
      integer('targetFaces', 'Target faces', MIN_RETOPO_FACES, MAX_RETOPO_FACES, 1000),
      choice('mode', 'Mode', RETOPO_MODE_CHOICES, 'sharp'),
      integer('relaxIterations', 'Relax passes', 0, MAX_RETOPO_RELAX_ITERATIONS, 3),
    ],
  },
  multires: {
    title: 'Multiresolution',
    icon: 'tierBalanced',
    group: 'generate',
    matches: node => node.strokes === undefined && node.displacements === undefined,
    template: { op: 'multires', levels: 1, sculptLevel: 1, mode: 'catmull_clark' },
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
    template: { op: 'weld', distance: 0.001 },
    fields: [positive('distance', 'Distance', MODIFIER_LIMITS.distance, 0.001, 0.001)],
  },
  triangulate: {
    title: 'Triangulate',
    icon: 'modifierTriangulate',
    group: 'generate',
    template: { op: 'triangulate', minVertices: 4 },
    fields: [integer('minVertices', 'Minimum corners', 4, MODIFIER_LIMITS.triangulateVertices, 4)],
  },
  build: {
    title: 'Build',
    icon: 'modifierBuild',
    group: 'generate',
    template: { op: 'build', order: 'random', seed: 0, frame: 30, length: 60 },
    // Only a random order takes a seed and only an axis order takes an axis, so changing the order drops the other one.
    tidy: node => {
      const { seed, axis, ...rest } = node;
      return { ...rest, ...(node.order === 'random' && seed !== undefined ? { seed } : {}), ...(node.order === 'axis' && axis !== undefined ? { axis } : {}) };
    },
    fields: [
      choice('order', 'Order', BUILD_ORDER_CHOICES, 'index'),
      whenProp(integer('seed', 'Seed', 0, MODIFIER_LIMITS.seed, 0), 'order', 'random'),
      whenProp(choice('axis', 'Axis', AXIS_CHOICES, 'y'), 'order', 'axis'),
      number('frame', 'Frame', -MODIFIER_LIMITS.buildFrame, MODIFIER_LIMITS.buildFrame, 1, 0),
      number('start', 'Start', -MODIFIER_LIMITS.buildFrame, MODIFIER_LIMITS.buildFrame, 1, 0),
      positive('length', 'Length', MODIFIER_LIMITS.buildFrame, 1, 60),
      toggle('reverse', 'Reverse', false),
    ],
  },
  bounding_box: { title: 'Bounding box', icon: 'modifierBoundingBox', group: 'generate', template: { op: 'bounding_box' }, fields: [] },
  convex_hull: { title: 'Convex hull', icon: 'modifierConvexHull', group: 'generate', template: { op: 'convex_hull' }, fields: [] },
  boolean: {
    title: 'Boolean',
    icon: 'seeThrough',
    group: 'generate',
    matches: node => isEditableTargetRecord(node.cutter),
    template: {
      op: 'boolean',
      operation: 'difference',
      cutter: { type: 'box' },
      translation: [0.4, 0.4, 0.4],
      scale: [0.8, 0.8, 0.8],
    },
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
    template: { op: 'cast', factor: 0.5 },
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
    template: {
      op: 'shrinkwrap',
      target: { type: 'sphere', segments: 16, rings: 12 },
      mode: 'nearest',
      wrapMode: 'on_surface',
      offset: 0,
      onMiss: 'keep',
    },
    tidy: node => {
      if (node.mode === 'project') {
        const next = { ...node };
        if (next.axis === undefined && next.direction === undefined) {
          next.direction = [0, -1, 0];
        }
        if (next.positive === false && !next.negative) {
          next.negative = true;
        }
        return next;
      }
      const {
        direction: unusedDirection,
        axis: unusedAxis,
        positive: unusedPositive,
        negative: unusedNegative,
        cull: unusedCull,
        ...rest
      } = node;
      return rest;
    },
    fields: [
      sceneTarget('target', 'Target', { type: 'sphere', segments: 16, rings: 12 }),
      choice('mode', 'Wrap method', SHRINKWRAP_MODE_CHOICES, 'nearest'),
      choice('wrapMode', 'Snap mode', SHRINKWRAP_WRAP_CHOICES, 'on_surface'),
      whenProp(
        {
          ...choice('projectAxis', 'Project axis', SHRINKWRAP_AXIS_CHOICES, 'custom'),
          get: node => node.axis ?? 'custom',
          set: (node, value) => {
            const { axis: unusedAxis, direction: unusedDirection, ...rest } = node;
            return value === 'custom' ? { ...rest, direction: node.direction ?? [0, -1, 0] } : { ...rest, axis: value };
          },
        },
        'mode', 'project', 'nearest',
      ),
      {
        ...vector('direction', 'Direction', [0, -1, 0]),
        visible: node => node.mode === 'project' && node.axis === undefined,
      },
      whenProp(
        {
          ...toggle('positive', 'Project positive', true),
          set: (node, value) => ({ ...node, positive: value, ...(!value && !node.negative ? { negative: true } : {}) }),
        },
        'mode', 'project', 'nearest',
      ),
      whenProp(
        {
          ...toggle('negative', 'Project negative', false),
          set: (node, value) => ({ ...node, negative: value, ...(!value && node.positive === false ? { positive: true } : {}) }),
        },
        'mode', 'project', 'nearest',
      ),
      whenProp(choice('cull', 'Cull faces', SHRINKWRAP_CULL_CHOICES, 'none'), 'mode', 'project', 'nearest'),
      number('offset', 'Offset', 0, MODIFIER_LIMITS.distance, 0.01, 0),
      {
        ...number('maxDistance', 'Max distance', 0, MODIFIER_LIMITS.distance, 0.05, 0),
        get: node => node.maxDistance ?? 0,
        set: (node, value) => {
          const { maxDistance: unusedMax, ...rest } = node;
          return value > 0 ? { ...rest, maxDistance: value } : rest;
        },
      },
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
    template: { op: 'displace', field: { noise: { scale: 3, seed: 0 } }, strength: 0.2 },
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
    template: { op: 'smooth', factor: 0.5, iterations: 1 },
    fields: [number('factor', 'Factor', -2, 2, 0.05, 0.5), integer('iterations', 'Repeat', 1, MODIFIER_LIMITS.smoothIterations, 1)],
  },
  smooth_laplacian: {
    title: 'Laplacian smooth',
    icon: 'modifierLaplacian',
    group: 'deform',
    matches: withoutGroup,
    template: { op: 'smooth_laplacian', factor: 0.5, iterations: 1 },
    fields: [
      positive('factor', 'Factor', 1, 0.05, 0.5),
      integer('iterations', 'Repeat', 1, MODIFIER_LIMITS.laplacianIterations, 1),
      toggle('preserveVolume', 'Keep volume', true),
      toggle('pinBoundary', 'Pin open edges', true),
    ],
  },
  relax: {
    title: 'Relax',
    icon: 'modifierSmooth',
    group: 'deform',
    template: { op: 'relax', iterations: 10, strength: 0.5, keepBoundary: true, sharpAngle: 30 },
    fields: [integer('iterations', 'Repeat', 1, 100, 10), number('strength', 'Strength', 0, 1, 0.05, 0.5), toggle('keepBoundary', 'Pin open edges', true), number('sharpAngle', 'Sharp angle', 0, 180, 5, 30)],
  },
  corrective_smooth: {
    title: 'Corrective smooth',
    icon: 'modifierSmooth',
    group: 'deform',
    matches: node => node.rest === undefined && node.group === undefined,
    template: { op: 'corrective_smooth', factor: 0.5, iterations: 5 },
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
    template: { op: 'wave', height: 0.1, width: 0.5 },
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
    template: { op: 'hook', center: [0, 0.5, 0], radius: 0.75, translation: [0, 0.5, 0] },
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
    template: { op: 'warp', from: [0, 0.5, 0], to: [0.4, 0.9, 0], radius: 0.75 },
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
    template: { op: 'ocean', size: 10, windSpeed: 6 },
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
    template: { op: 'smooth_by_angle', angle: 30 },
    fields: [angle('angle', 'Angle', 30), toggle('ignoreSharp', 'Ignore sharp edges', false)],
  },
  weighted_normal: {
    title: 'Weighted normal',
    icon: 'modifierWeightedNormal',
    group: 'normals',
    template: { op: 'weighted_normal', angle: 30 },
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
    template: { op: 'edge_split', angle: 30 },
    fields: [angle('angle', 'Angle', 30), toggle('sharp', 'Marked edges too', false)],
  },
  normal_edit: {
    title: 'Normal edit',
    icon: 'modifierSmoothByAngle',
    group: 'normals',
    matches: node => node.group === undefined && node.target === undefined,
    template: { op: 'normal_edit', mode: 'radial', mixFactor: 1 },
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
      whenProp(vector('direction', 'Direction', [0, 1, 0]), 'mode', 'directional'),
      choice('mixMode', 'Mix mode', NORMAL_EDIT_MIX_CHOICES, 'copy'),
      number('mixFactor', 'Mix factor', 0, 1, 0.05, 1),
      angle('mixLimit', 'Max angle', 180),
    ],
  },
  recalc_normals: {
    title: 'Recalculate normals',
    icon: 'reset',
    group: 'normals',
    template: { op: 'recalc_normals', inside: false },
    fields: [toggle('inside', 'Point inside', false)],
  },
  data_transfer: {
    title: 'Data transfer',
    icon: 'link',
    group: 'normals',
    matches: node => node.group === undefined && isEditableTargetRecord(node.source) && Array.isArray(node.layers) && node.layers.length === 1,
    template: {
      op: 'data_transfer',
      source: { type: 'sphere', segments: 16, rings: 12 },
      mapping: 'nearest_surface',
      layers: ['normals'],
      mixMode: 'replace',
      mixFactor: 1,
    },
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
    template: { op: 'uv_project', mode: 'cube' },
    tidy: node => {
      if (node.mode === 'smart') return node;
      const { angleLimit: unusedLimit, ...rest } = node;
      return rest;
    },
    fields: [
      choice('mode', 'Shape', UV_PROJECTION_CHOICES, 'cube'),
      whenProp(choice('axis', 'Axis', AXIS_CHOICES, 'y'), 'mode', ['cylinder', 'sphere']),
      whenProp(number('angleLimit', 'Angle limit', 1, 89, 1, 66), 'mode', 'smart'),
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
    template: { op: 'uv_unwrap' },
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
      whenProp(toggle('fast', 'Fast mode', false), 'method', 'semantic'),
      whenProp(integer('raysPerEdge', 'Visibility rays', 4, 64, 16), 'method', 'semantic'),
    ],
  },
  uv_pack: {
    title: 'UV pack',
    icon: 'modifierUvProject',
    group: 'uv',
    template: { op: 'uv_pack', margin: 0.01, rotate: true },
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
    matches: withoutGroup,
    template: { op: 'uv_warp', offset: [0.1, 0], scale: [1, 1], rotation: 0, center: [0.5, 0.5] },
    fields: [
      pairAxisField('offsetU', 'Offset U', -1000, 1000, 0.01, 0, 'offset', 0, [0, 0]),
      pairAxisField('offsetV', 'Offset V', -1000, 1000, 0.01, 0, 'offset', 1, [0, 0]),
      pairAxisField('scaleU', 'Scale U', -1000, 1000, 0.05, 1, 'scale', 0, [1, 1]),
      pairAxisField('scaleV', 'Scale V', -1000, 1000, 0.05, 1, 'scale', 1, [1, 1]),
      turn('rotation', 'Rotation', 0),
      pairAxisField('centerU', 'Pivot U', -1000, 1000, 0.05, 0.5, 'center', 0, [0.5, 0.5]),
      pairAxisField('centerV', 'Pivot V', -1000, 1000, 0.05, 0.5, 'center', 1, [0.5, 0.5]),
    ],
  },
};

/** The groups of the Add Modifier menu, in order. */
export const MODIFIER_GROUP_TITLES = Object.freeze({ generate: 'Generate', deform: 'Deform', normals: 'Normals', uv: 'UV' });

/** Every entry by its menu id, frozen, with `op` filled in (the id when the entry names none). */
export const MODIFIERS = Object.freeze(Object.fromEntries(Object.entries(ENTRIES).map(([id, entry]) => [
  id,
  Object.freeze({
    op: id,
    ...entry,
    create: entry.create ?? (() => structuredClone(entry.template)),
    fields: Object.freeze(entry.fields),
  }),
])));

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
  space_loops: 'a mesh of quads, since it refuses a mesh with no quad edge loop',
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
  let changed;
  if (field.set) {
    changed = field.set(node, value);
  } else if (value === undefined || value === null) {
    const { [field.key]: unused, ...rest } = node;
    changed = rest;
  } else {
    changed = { ...node, [field.key]: value };
  }
  return MODIFIERS[id].tidy ? MODIFIERS[id].tidy(changed) : changed;
}
