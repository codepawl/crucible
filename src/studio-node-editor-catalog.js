import { LINE_ART_DEFAULTS, LINE_COLOR_MODES } from './line-art.js';
import { BUNDLED_CUBE_LOOK_NAMES } from './look-catalog.js';
import { registerStudioStyle } from './studio-registry.js';

const NODE_EDITOR_STYLE_ID = 'crucible-studio-node-editor-styles';
export const MIN_ZOOM = 0.4;
export const MAX_ZOOM = 2.0;
export const ZOOM_STEP = 0.15;
export const COLUMN_WIDTH = 236;
export const ROW_HEIGHT = 176;
// The card is laid out from these numbers (see NODE_EDITOR_CSS), so a socket centre is arithmetic on the
// node position and the wires never need a measured rectangle.
export const NODE_CARD_WIDTH = 164;
export const NODE_BORDER = 1;
export const NODE_HEAD_HEIGHT = 30;
export const NODE_BODY_PADDING = 8;
export const SOCKET_BOX_HEIGHT = 22;
export const SOCKET_ROW_GAP = 2;
export const SOCKET_DOT_SIZE = 10;
export const NODE_PARAM_ROW_HEIGHT = 32;
export const NODE_PARAM_GAP = 4;
export const NODE_BODY_GAP = 4;
export const SOCKET_ROW_HEIGHT = SOCKET_BOX_HEIGHT + SOCKET_ROW_GAP;
export const SOCKET_OFFSET_TOP = NODE_BORDER + NODE_HEAD_HEIGHT + NODE_BODY_PADDING + SOCKET_BOX_HEIGHT / 2;
export const AI_PROMPT_LIMIT = 4000;

export const NODE_DOMAINS = Object.freeze([
  Object.freeze({ id: 'shader', label: 'Shader', icon: 'material' }),
  Object.freeze({ id: 'geometry', label: 'Geometry', icon: 'node' }),
  Object.freeze({ id: 'compositor', label: 'Compositor', icon: 'film' }),
]);

export const SOCKET_TYPES = new Set(['float', 'vector', 'color', 'shader', 'geometry', 'image']);

function socketDef(id, label, type) {
  return Object.freeze({ id, label, type });
}

function paramDef(id, label, control, fallback, extra = {}) {
  return Object.freeze({ id, label, control, fallback, ...extra });
}

const SHADER_NODES = Object.freeze({
  uv_coord: Object.freeze({
    title: 'UV Coordinate',
    category: 'input',
    inputs: [],
    outputs: [socketDef('uv', 'UV', 'vector')],
    params: [
      paramDef('space', 'Space', 'select', 'uv', { choices: ['uv', 'generated', 'object', 'world'] }),
    ],
  }),
  mapping: Object.freeze({
    title: 'Mapping',
    category: 'vector',
    inputs: [socketDef('vector', 'Vector', 'vector')],
    outputs: [socketDef('vector', 'Vector', 'vector')],
    params: [
      paramDef('scaleX', 'Scale X', 'number', 1, { min: 0.01, max: 100, step: 0.1 }),
      paramDef('scaleY', 'Scale Y', 'number', 1, { min: 0.01, max: 100, step: 0.1 }),
      paramDef('offsetX', 'Offset X', 'number', 0, { min: -100, max: 100, step: 0.05 }),
      paramDef('offsetY', 'Offset Y', 'number', 0, { min: -100, max: 100, step: 0.05 }),
      paramDef('rotate', 'Rotate', 'number', 0, { min: -6.28, max: 6.28, step: 0.05 }),
    ],
  }),
  noise_texture: Object.freeze({
    title: 'Noise Texture',
    category: 'texture',
    inputs: [socketDef('vector', 'Vector', 'vector')],
    outputs: [socketDef('fac', 'Fac', 'float'), socketDef('color', 'Color', 'color')],
    params: [
      paramDef('scale', 'Scale', 'number', 6, { min: 1, max: 64, step: 1, integer: true }),
      paramDef('octaves', 'Octaves', 'number', 4, { min: 1, max: 6, step: 1, integer: true }),
      paramDef('seed', 'Seed', 'number', 0, { min: 0, max: 999999, step: 1, integer: true }),
      paramDef('kind', 'Kind', 'select', 'fbm', { choices: ['fbm', 'ridged', 'billow', 'multifractal', 'hybrid', 'hetero'] }),
      paramDef('distortion', 'Distortion', 'number', 0, { min: 0, max: 10, step: 0.1 }),
      paramDef('w', 'W', 'number', 0, { min: -100, max: 100, step: 0.1 }),
    ],
  }),
  voronoi_texture: Object.freeze({
    title: 'Voronoi',
    category: 'texture',
    inputs: [socketDef('vector', 'Vector', 'vector')],
    outputs: [socketDef('distance', 'Distance', 'float'), socketDef('color', 'Color', 'color')],
    params: [
      paramDef('scale', 'Scale', 'number', 6, { min: 1, max: 64, step: 1, integer: true }),
      paramDef('seed', 'Seed', 'number', 0, { min: 0, max: 999999, step: 1, integer: true }),
      paramDef('output', 'Output', 'select', 'distance', { choices: ['distance', 'edge', 'cell', 'f2', 'f2MinusF1', 'smoothF1'] }),
      paramDef('metric', 'Metric', 'select', 'euclidean', { choices: ['euclidean', 'manhattan', 'chebyshev', 'minkowski'] }),
      paramDef('exponent', 'Exponent', 'number', 3, { min: 1, max: 16, step: 0.5 }),
      paramDef('jitter', 'Jitter', 'range', 1, { min: 0, max: 1, step: 0.05 }),
      paramDef('w', 'W', 'number', 0, { min: -100, max: 100, step: 0.1 }),
    ],
  }),
  magic_texture: Object.freeze({
    title: 'Magic Texture',
    category: 'texture',
    inputs: [socketDef('vector', 'Vector', 'vector')],
    outputs: [socketDef('fac', 'Fac', 'float'), socketDef('color', 'Color', 'color')],
    params: [
      paramDef('scale', 'Scale', 'number', 4, { min: 0.1, max: 64, step: 0.5 }),
      paramDef('seed', 'Seed', 'number', 0, { min: 0, max: 999999, step: 1, integer: true }),
      paramDef('depth', 'Depth', 'number', 2, { min: 0, max: 10, step: 1, integer: true }),
      paramDef('distortion', 'Distortion', 'number', 1, { min: 0, max: 10, step: 0.1 }),
      paramDef('w', 'W', 'number', 0, { min: -100, max: 100, step: 0.1 }),
    ],
  }),
  gabor_texture: Object.freeze({
    title: 'Gabor Texture',
    category: 'texture',
    inputs: [socketDef('vector', 'Vector', 'vector')],
    outputs: [socketDef('fac', 'Fac', 'float'), socketDef('color', 'Color', 'color')],
    params: [
      paramDef('scale', 'Scale', 'number', 4, { min: 0.1, max: 64, step: 0.5 }),
      paramDef('seed', 'Seed', 'number', 0, { min: 0, max: 999999, step: 1, integer: true }),
      paramDef('impulses', 'Impulses', 'number', 2, { min: 1, max: 4, step: 1, integer: true }),
      paramDef('bandwidth', 'Bandwidth', 'number', 1, { min: 0.25, max: 4, step: 0.05 }),
      paramDef('frequency', 'Frequency', 'number', 2, { min: 0, max: 8, step: 0.1 }),
      paramDef('direction', 'Direction', 'number', 0, { min: -6.28, max: 6.28, step: 0.05 }),
      paramDef('w', 'W', 'number', 0, { min: -100, max: 100, step: 0.1 }),
    ],
  }),
  image_texture: Object.freeze({
    title: 'Image Texture',
    category: 'texture',
    inputs: [socketDef('vector', 'Vector', 'vector')],
    outputs: [socketDef('color', 'Color', 'color'), socketDef('alpha', 'Alpha', 'float')],
    params: [
      paramDef('asset', 'Asset ID', 'text', ''),
      paramDef('output', 'Output', 'select', 'color', { choices: ['color', 'alpha', 'luminance'] }),
    ],
  }),
  color_ramp: Object.freeze({
    title: 'Color Ramp',
    category: 'converter',
    inputs: [socketDef('fac', 'Fac', 'float')],
    outputs: [socketDef('color', 'Color', 'color')],
    params: [
      paramDef('stop0Pos', 'Stop 0', 'range', 0.15, { min: 0, max: 0.95, step: 0.02 }),
      paramDef('stop0Color', 'Low Color', 'color', [0.18, 0.12, 0.09]),
      paramDef('stop1Pos', 'Stop 1', 'range', 0.85, { min: 0.05, max: 1, step: 0.02 }),
      paramDef('stop1Color', 'High Color', 'color', [0.68, 0.64, 0.6]),
    ],
  }),
  mix: Object.freeze({
    title: 'Mix',
    category: 'color',
    inputs: [socketDef('factor', 'Factor', 'float'), socketDef('a', 'A', 'color'), socketDef('b', 'B', 'color')],
    outputs: [socketDef('result', 'Result', 'color')],
    params: [
      paramDef('factor', 'Factor', 'range', 0.5, { min: 0, max: 1, step: 0.02 }),
      paramDef('a', 'Color A', 'color', [0.2, 0.2, 0.2]),
      paramDef('b', 'Color B', 'color', [0.8, 0.8, 0.8]),
    ],
  }),
  math: Object.freeze({
    title: 'Math',
    category: 'converter',
    inputs: [socketDef('a', 'A', 'float'), socketDef('b', 'B', 'float')],
    outputs: [socketDef('value', 'Value', 'float')],
    params: [
      paramDef('op', 'Op', 'select', 'mul', { choices: ['add', 'sub', 'mul', 'div', 'min', 'max', 'pow', 'clamp', 'invert'] }),
      paramDef('a', 'A', 'number', 0.5, { min: -100, max: 100, step: 0.05 }),
      paramDef('b', 'B', 'number', 1, { min: -100, max: 100, step: 0.05 }),
    ],
  }),
  fresnel: Object.freeze({
    title: 'Fresnel',
    category: 'input',
    inputs: [],
    outputs: [socketDef('fac', 'Fac', 'float')],
    params: [
      paramDef('ior', 'IOR', 'number', 1.5, { min: 1, max: 3, step: 0.05 }),
    ],
  }),
  bump: Object.freeze({
    title: 'Bump',
    category: 'vector',
    inputs: [socketDef('height', 'Height', 'float')],
    outputs: [socketDef('normal', 'Normal', 'vector')],
    params: [
      paramDef('strength', 'Strength', 'range', 0.6, { min: 0, max: 4, step: 0.05 }),
    ],
  }),
  normal_map: Object.freeze({
    title: 'Normal Map',
    category: 'vector',
    inputs: [socketDef('color', 'Color', 'color')],
    outputs: [socketDef('normal', 'Normal', 'vector')],
    params: [
      paramDef('strength', 'Strength', 'range', 1, { min: 0, max: 4, step: 0.05 }),
    ],
  }),
  principled_bsdf: Object.freeze({
    title: 'Principled BSDF',
    category: 'shader',
    inputs: [
      socketDef('baseColor', 'Base Color', 'color'),
      socketDef('metallic', 'Metallic', 'float'),
      socketDef('roughness', 'Roughness', 'float'),
      socketDef('emission', 'Emission', 'color'),
      socketDef('emissionStrength', 'Emit Strength', 'float'),
      socketDef('alpha', 'Alpha', 'float'),
      socketDef('clearcoat', 'Clearcoat', 'float'),
      socketDef('normal', 'Normal', 'vector'),
    ],
    outputs: [socketDef('bsdf', 'BSDF', 'shader')],
    params: [
      paramDef('baseColor', 'Base Color', 'color', [0.72, 0.72, 0.72]),
      paramDef('metallic', 'Metallic', 'range', 0.05, { min: 0, max: 1, step: 0.02 }),
      paramDef('roughness', 'Roughness', 'range', 0.42, { min: 0.02, max: 1, step: 0.02 }),
      paramDef('emission', 'Emission', 'color', [0, 0, 0]),
      paramDef('emissionStrength', 'Emit Strength', 'number', 0, { min: 0, max: 12, step: 0.1 }),
      paramDef('alpha', 'Alpha', 'range', 1, { min: 0.05, max: 1, step: 0.02 }),
      paramDef('clearcoat', 'Clearcoat', 'range', 0, { min: 0, max: 1, step: 0.02 }),
    ],
  }),
  material_output: Object.freeze({
    title: 'Material Output',
    category: 'output',
    locked: true,
    inputs: [socketDef('surface', 'Surface', 'shader')],
    outputs: [],
    params: [],
  }),
});

const GEOMETRY_NODES = Object.freeze({
  group_input: Object.freeze({
    title: 'Group Input',
    category: 'input',
    locked: true,
    inputs: [],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [],
  }),
  primitive: Object.freeze({
    title: 'Primitive',
    category: 'geometry',
    inputs: [],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('shape', 'Shape', 'select', 'box', { choices: ['box', 'sphere', 'cylinder', 'cone', 'torus', 'icoSphere', 'plane'] }),
      paramDef('size', 'Size', 'number', 1, { min: 0.05, max: 100, step: 0.05 }),
    ],
  }),
  transform: Object.freeze({
    title: 'Transform',
    category: 'geometry',
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('tx', 'Move X', 'number', 0, { min: -100, max: 100, step: 0.1 }),
      paramDef('ty', 'Move Y', 'number', 0, { min: -100, max: 100, step: 0.1 }),
      paramDef('tz', 'Move Z', 'number', 0, { min: -100, max: 100, step: 0.1 }),
      paramDef('ry', 'Rot Y', 'number', 0, { min: -360, max: 360, step: 5 }),
      paramDef('sx', 'Scale X', 'number', 1, { min: 0.05, max: 50, step: 0.05 }),
      paramDef('sy', 'Scale Y', 'number', 1, { min: 0.05, max: 50, step: 0.05 }),
      paramDef('sz', 'Scale Z', 'number', 1, { min: 0.05, max: 50, step: 0.05 }),
    ],
  }),
  subdivide: Object.freeze({
    title: 'Subdivide',
    category: 'geometry',
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('levels', 'Levels', 'number', 1, { min: 1, max: 4, step: 1, integer: true }),
      paramDef('mode', 'Mode', 'select', 'catmull_clark', { choices: ['catmull_clark', 'simple'] }),
    ],
  }),
  bevel: Object.freeze({
    title: 'Bevel',
    category: 'geometry',
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('width', 'Width', 'number', 0.04, { min: 0.001, max: 10, step: 0.01 }),
      paramDef('segments', 'Segments', 'number', 2, { min: 1, max: 16, step: 1, integer: true }),
      paramDef('profile', 'Profile', 'range', 0.5, { min: 0, max: 1, step: 0.05 }),
    ],
  }),
  extrude: Object.freeze({
    title: 'Extrude',
    category: 'geometry',
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('offset', 'Offset', 'number', 0.15, { min: -10, max: 10, step: 0.05 }),
      paramDef('mode', 'Mode', 'select', 'individual', { choices: ['individual', 'solidify'] }),
    ],
  }),
  boolean: Object.freeze({
    title: 'Boolean',
    category: 'geometry',
    inputs: [socketDef('geometry', 'Geometry', 'geometry'), socketDef('cutter', 'Cutter', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('operation', 'Op', 'select', 'difference', { choices: ['difference', 'union', 'intersect'] }),
      paramDef('cutterShape', 'Cutter', 'select', 'box', { choices: ['box', 'sphere', 'cylinder'] }),
      paramDef('tx', 'Offset X', 'number', 0.35, { min: -20, max: 20, step: 0.05 }),
      paramDef('ty', 'Offset Y', 'number', 0.35, { min: -20, max: 20, step: 0.05 }),
      paramDef('tz', 'Offset Z', 'number', 0.35, { min: -20, max: 20, step: 0.05 }),
    ],
  }),
  array: Object.freeze({
    title: 'Array',
    category: 'geometry',
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('count', 'Count', 'number', 4, { min: 1, max: 32, step: 1, integer: true }),
      paramDef('offsetX', 'Rel X', 'number', 1.2, { min: -20, max: 20, step: 0.1 }),
      paramDef('offsetY', 'Rel Y', 'number', 0, { min: -20, max: 20, step: 0.1 }),
      paramDef('offsetZ', 'Rel Z', 'number', 0, { min: -20, max: 20, step: 0.1 }),
    ],
  }),
  displace_noise: Object.freeze({
    title: 'Displace Noise',
    category: 'geometry',
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('strength', 'Strength', 'number', 0.2, { min: -10, max: 10, step: 0.02 }),
      paramDef('scale', 'Scale', 'number', 3, { min: 0.1, max: 100, step: 0.2 }),
      paramDef('seed', 'Seed', 'number', 0, { min: 0, max: 999999, step: 1, integer: true }),
    ],
  }),
  curve_to_mesh: Object.freeze({
    title: 'Curve to Mesh',
    category: 'geometry',
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('axis', 'Axis', 'select', 'y', { choices: ['x', 'y', 'z'] }),
      paramDef('angle', 'Angle', 'number', 360, { min: -1440, max: 1440, step: 15 }),
      paramDef('steps', 'Steps', 'number', 16, { min: 2, max: 64, step: 1, integer: true }),
      paramDef('iterations', 'Turns', 'number', 1, { min: 1, max: 16, step: 1, integer: true }),
      paramDef('lift', 'Lift', 'number', 0, { min: -50, max: 50, step: 0.1 }),
    ],
  }),
  set_material: Object.freeze({
    title: 'Set Material',
    category: 'material',
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [socketDef('geometry', 'Geometry', 'geometry')],
    params: [
      paramDef('materialId', 'Material', 'text', ''),
    ],
  }),
  group_output: Object.freeze({
    title: 'Group Output',
    category: 'output',
    locked: true,
    inputs: [socketDef('geometry', 'Geometry', 'geometry')],
    outputs: [],
    params: [],
  }),
});

const COMPOSITOR_NODES = Object.freeze({
  render_layers: Object.freeze({
    title: 'Render Layers',
    category: 'input',
    locked: true,
    inputs: [],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [],
  }),
  color_balance: Object.freeze({
    title: 'Color Balance',
    category: 'color',
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [
      paramDef('lift', 'Lift', 'number', 0, { min: -1, max: 1, step: 0.02 }),
      paramDef('gamma', 'Gamma', 'number', 1, { min: 0.2, max: 3, step: 0.05 }),
      paramDef('gain', 'Gain', 'number', 1, { min: 0.1, max: 3, step: 0.05 }),
    ],
  }),
  color_correction: Object.freeze({
    title: 'Color Correction',
    category: 'color',
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [
      paramDef('brightness', 'Brightness', 'range', 0, { min: -1, max: 1, step: 0.02 }),
      paramDef('contrast', 'Contrast', 'range', 0, { min: -1, max: 1, step: 0.02 }),
      paramDef('saturation', 'Saturation', 'range', 0, { min: -1, max: 1, step: 0.02 }),
      paramDef('tint', 'Tint', 'color', [1, 1, 1]),
    ],
  }),
  glare: Object.freeze({
    title: 'Glare',
    category: 'filter',
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [
      paramDef('streaks', 'Streaks', 'range', 0.3, { min: 0, max: 1, step: 0.02 }),
      paramDef('count', 'Arms', 'number', 4, { min: 1, max: 8, step: 1, integer: true }),
      paramDef('fogGlow', 'Fog Glow', 'range', 0.15, { min: 0, max: 1, step: 0.02 }),
      paramDef('threshold', 'Threshold', 'number', 1, { min: 0, max: 10, step: 0.05 }),
      paramDef('size', 'Size', 'range', 0.15, { min: 0.01, max: 1, step: 0.01 }),
    ],
  }),
  sun_rays: Object.freeze({
    title: 'Sun Rays',
    category: 'filter',
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [
      paramDef('intensity', 'Intensity', 'range', 0.25, { min: 0, max: 4, step: 0.05 }),
      paramDef('spread', 'Spread', 'range', 0.8, { min: 0, max: 1, step: 0.02 }),
    ],
  }),
  lens_distortion: Object.freeze({
    title: 'Lens Distortion',
    category: 'filter',
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [
      paramDef('distortion', 'Distortion', 'range', 0.05, { min: -1, max: 1, step: 0.02 }),
      paramDef('dispersion', 'Dispersion', 'range', 0.1, { min: 0, max: 1, step: 0.02 }),
    ],
  }),
  stylize: Object.freeze({
    title: 'Stylize',
    category: 'filter',
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [
      paramDef('sharpen', 'Sharpen', 'range', 0.35, { min: 0, max: 2, step: 0.05 }),
      paramDef('kuwahara', 'Kuwahara', 'number', 0, { min: 0, max: 8, step: 1, integer: true }),
      paramDef('posterize', 'Posterize', 'number', 0, { min: 0, max: 256, step: 1, integer: true }),
      paramDef('pixelate', 'Pixelate', 'number', 0, { min: 0, max: 64, step: 1, integer: true }),
    ],
  }),
  cube_lut: Object.freeze({
    title: 'Cube LUT',
    category: 'color',
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [
      paramDef('look', 'Look', 'select', BUNDLED_CUBE_LOOK_NAMES[0], { choices: ['', ...BUNDLED_CUBE_LOOK_NAMES] }),
    ],
  }),
  line_art: Object.freeze({
    title: 'Line Art',
    category: 'filter',
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [socketDef('image', 'Image', 'image')],
    params: [
      paramDef('width', 'Width', 'range', LINE_ART_DEFAULTS.width, { min: 0.25, max: 16, step: 0.25 }),
      paramDef('creaseAngle', 'Crease', 'range', LINE_ART_DEFAULTS.creaseAngle, { min: 0, max: 180, step: 1 }),
      paramDef('depthJump', 'Depth', 'range', LINE_ART_DEFAULTS.depthJump, { min: 0, max: 10, step: 0.02 }),
      paramDef('toon', 'Toon', 'number', LINE_ART_DEFAULTS.toon, { min: 0, max: 8, step: 1, integer: true }),
      paramDef('colorMode', 'Mode', 'select', LINE_ART_DEFAULTS.colorMode, { choices: [...LINE_COLOR_MODES] }),
    ],
  }),
  composite_output: Object.freeze({
    title: 'Composite Output',
    category: 'output',
    locked: true,
    inputs: [socketDef('image', 'Image', 'image')],
    outputs: [],
    params: [],
  }),
});

export const NODE_CATALOG = Object.freeze({
  shader: SHADER_NODES,
  geometry: GEOMETRY_NODES,
  compositor: COMPOSITOR_NODES,
});

export const AI_NODE_PRESETS = Object.freeze([
  Object.freeze({ id: 'weathered_metal', label: 'Build weathered metal shader', domain: 'shader' }),
  Object.freeze({ id: 'spiral_staircase', label: 'Create procedural spiral staircase', domain: 'geometry' }),
  Object.freeze({ id: 'cinematic_compositor', label: 'Cinematic film compositor', domain: 'compositor' }),
  Object.freeze({ id: 'explain_graph', label: 'Explain this node graph', domain: null }),
  Object.freeze({ id: 'simplify_graph', label: 'Simplify redundant nodes', domain: null }),
]);

export const NODE_EDITOR_CSS = `
.crucible-studio .crucible-studio-nodes-body {
  display: flex;
  flex-direction: column;
  min-inline-size: 0;
  max-inline-size: 100%;
  padding: var(--studio-space-8);
  overflow: hidden;
}
/* The drawer body and the tab panel are plain blocks, so the editor would stop at its own content height; make the chain flex so the graph takes every pixel the drawer has. */
.crucible-studio-drawer-body:not([hidden]):has(> [role="tabpanel"]:not([hidden]) > .crucible-studio-nodes-body) {
  display: flex;
  flex-direction: column;
}
.crucible-studio-drawer-body > [role="tabpanel"]:not([hidden]):has(> .crucible-studio-nodes-body) {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-block-size: min-content;
}
.crucible-studio .crucible-studio-nodes-body {
  flex: 1 1 auto;
  min-block-size: min-content;
}
.crucible-studio-nodes-host,
.crucible-studio-nodes {
  display: flex;
  flex-direction: column;
  gap: var(--studio-space-8);
  flex: 1 1 auto;
  min-inline-size: 0;
  min-block-size: 0;
}
.crucible-studio-nodes-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
}
.crucible-studio-nodes-domains {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-nodes-domains > button {
  flex: 0 1 auto;
  min-inline-size: 0;
  min-block-size: 26px;
  padding: 2px var(--studio-space-8);
  font-size: 11px;
}
.crucible-studio-nodes-domains button[aria-pressed="true"] {
  border-color: var(--studio-accent);
  background: color-mix(in srgb, var(--studio-accent) 16%, transparent);
  color: var(--studio-text);
  font-weight: 600;
}
.crucible-studio-nodes-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--studio-space-4);
  position: relative;
}
.crucible-studio-nodes-target {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8);
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
  font-size: 11.5px;
}
.crucible-studio-nodes-target-name {
  color: var(--studio-text);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-nodes-compile-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  color: var(--studio-ok);
  font-size: 11px;
  white-space: nowrap;
}
.crucible-studio-nodes-compile-badge[data-state="error"] {
  color: var(--studio-warning);
}
.crucible-studio-nodes-palette {
  position: absolute;
  inset-block-start: 100%;
  inset-inline-start: 0;
  z-index: 25;
  display: grid;
  gap: var(--studio-space-4);
  inline-size: 224px;
  max-block-size: 260px;
  overflow-y: auto;
  margin-block-start: var(--studio-space-4);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
}
.crucible-studio-nodes-palette[hidden] {
  display: none;
}
.crucible-studio-nodes-palette-search {
  inline-size: 100%;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 11.5px;
}
.crucible-studio-nodes-palette-list {
  display: grid;
  gap: 2px;
}
.crucible-studio button.crucible-studio-nodes-palette-item {
  justify-content: flex-start;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  font-size: 11.5px;
  text-align: start;
}
.crucible-studio-nodes-viewport {
  position: relative;
  flex: 1 1 auto;
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 260px;
  overflow: hidden;
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background-color: var(--studio-bg);
  background-image: radial-gradient(color-mix(in srgb, var(--studio-text) 14%, transparent) 1px, transparent 1px);
  background-size: 18px 18px;
  cursor: grab;
  touch-action: none;
}
.crucible-studio-nodes-viewport[data-panning="true"] {
  cursor: grabbing;
}
.crucible-studio-nodes-world {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  inline-size: 1px;
  block-size: 1px;
  transform-origin: 0 0;
}
.crucible-studio-nodes-wires {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  inline-size: 1px;
  block-size: 1px;
  overflow: visible;
  pointer-events: none;
}
.crucible-studio-nodes-wire-group {
  --wire-colour: var(--studio-muted);
  cursor: pointer;
}
.crucible-studio-nodes-wire-group[data-socket-type="color"],
.crucible-studio-nodes-wire-preview[data-socket-type="color"] { --wire-colour: var(--studio-accent); }
.crucible-studio-nodes-wire-group[data-socket-type="shader"],
.crucible-studio-nodes-wire-group[data-socket-type="geometry"],
.crucible-studio-nodes-wire-preview[data-socket-type="shader"],
.crucible-studio-nodes-wire-preview[data-socket-type="geometry"] { --wire-colour: var(--studio-ok); }
.crucible-studio-nodes-wire-group[data-socket-type="vector"],
.crucible-studio-nodes-wire-preview[data-socket-type="vector"] { --wire-colour: color-mix(in srgb, var(--studio-accent) 65%, var(--studio-text)); }
.crucible-studio-nodes-wire-group[data-socket-type="image"],
.crucible-studio-nodes-wire-preview[data-socket-type="image"] { --wire-colour: color-mix(in srgb, var(--studio-accent) 45%, var(--studio-ok)); }
.crucible-studio-nodes-wire,
.crucible-studio-nodes-wire-hit,
.crucible-studio-nodes-wire-preview {
  fill: none;
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}
.crucible-studio-nodes-wire {
  stroke: var(--wire-colour);
  stroke-width: 2px;
  stroke-opacity: 0.72;
  pointer-events: none;
  transition: stroke-opacity var(--studio-motion-quick) ease-out, stroke-width var(--studio-motion-quick) ease-out;
}
.crucible-studio-nodes-wire-hit {
  stroke: transparent;
  stroke-width: 10px;
  pointer-events: stroke;
}
.crucible-studio-nodes-wire-group[data-hover="true"] .crucible-studio-nodes-wire {
  stroke-opacity: 1;
  stroke-width: 3px;
}
.crucible-studio-nodes-wire-group[data-selected="true"] .crucible-studio-nodes-wire {
  stroke: var(--studio-text);
  stroke-opacity: 1;
  stroke-width: 3.5px;
}
.crucible-studio-nodes-wire-preview {
  stroke: var(--wire-colour, var(--studio-muted));
  stroke-width: 2px;
  pointer-events: none;
}
.crucible-studio-nodes-wire-preview[data-snapped="true"] {
  stroke-width: 3px;
}
@media (prefers-reduced-motion: reduce) {
  .crucible-studio-nodes-wire { transition: none; }
}
.crucible-studio-nodes-layer {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
}
.crucible-studio-node-card {
  position: absolute;
  box-sizing: border-box;
  inline-size: ${NODE_CARD_WIDTH}px;
  display: grid;
  gap: 0;
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
  font-size: 11.5px;
}
.crucible-studio-node-card[data-selected="true"] {
  border-color: var(--studio-accent);
}
.crucible-studio-node-head {
  box-sizing: border-box;
  block-size: ${NODE_HEAD_HEIGHT}px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  padding: var(--studio-space-4) var(--studio-space-8);
  border-block-end: 1px solid var(--studio-border);
  border-start-start-radius: var(--studio-radius-control);
  border-start-end-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-text) 7%, var(--studio-panel));
  cursor: move;
}
.crucible-studio-node-card[data-category="output"] .crucible-studio-node-head {
  background: color-mix(in srgb, var(--studio-ok) 18%, var(--studio-panel));
}
.crucible-studio-node-card[data-category="shader"] .crucible-studio-node-head {
  background: color-mix(in srgb, var(--studio-ok) 14%, var(--studio-panel));
}
.crucible-studio-node-card[data-category="texture"] .crucible-studio-node-head {
  background: color-mix(in srgb, var(--studio-accent) 16%, var(--studio-panel));
}
.crucible-studio-node-title {
  font-family: var(--studio-font-heading);
  font-weight: 600;
  font-size: 11.5px;
  color: var(--studio-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio button.crucible-studio-node-delete {
  inline-size: 20px;
  min-inline-size: 20px;
  min-block-size: 20px;
  padding: 0;
}
.crucible-studio-node-body {
  display: grid;
  gap: ${NODE_BODY_GAP}px;
  padding: ${NODE_BODY_PADDING}px;
}
.crucible-studio-node-sockets {
  display: grid;
  gap: ${SOCKET_ROW_GAP}px;
}
.crucible-studio-node-socket-row {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  block-size: ${SOCKET_BOX_HEIGHT}px;
}
.crucible-studio-node-socket-row[data-dir="out"] {
  justify-content: flex-end;
}
.crucible-studio button.crucible-studio-socket-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-inline-size: 0;
  min-block-size: 20px;
  padding: 0 var(--studio-space-4);
  border-radius: 999px;
  font-size: 11px;
  color: var(--studio-text);
}
.crucible-studio-socket-dot {
  position: absolute;
  inset-block-start: 50%;
  box-sizing: border-box;
  inline-size: ${SOCKET_DOT_SIZE}px;
  block-size: ${SOCKET_DOT_SIZE}px;
  margin-block-start: -${SOCKET_DOT_SIZE / 2}px;
  border-radius: 999px;
  border: 1.5px solid var(--studio-bg);
  background: var(--studio-muted);
  transition: transform var(--studio-motion-quick) ease-out, box-shadow var(--studio-motion-quick) ease-out;
}
.crucible-studio-node-socket-row[data-dir="in"] .crucible-studio-socket-dot {
  inset-inline-start: -${NODE_BORDER + NODE_BODY_PADDING + SOCKET_DOT_SIZE / 2}px;
}
.crucible-studio-node-socket-row[data-dir="out"] .crucible-studio-socket-dot {
  inset-inline-end: -${NODE_BORDER + NODE_BODY_PADDING + SOCKET_DOT_SIZE / 2}px;
}
.crucible-studio-socket-btn[data-linked-hover="true"] .crucible-studio-socket-dot,
.crucible-studio-socket-btn[data-active="true"] .crucible-studio-socket-dot {
  transform: scale(1.35);
}
.crucible-studio-socket-btn[data-snap="true"] .crucible-studio-socket-dot {
  transform: scale(1.35);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--studio-accent) 55%, transparent);
}
.crucible-studio-socket-btn[data-compatible="false"] {
  opacity: 0.4;
}
@media (prefers-reduced-motion: reduce) {
  .crucible-studio-socket-dot { transition: none; }
}
.crucible-studio-socket-dot[data-socket-type="color"] { background: var(--studio-accent); }
.crucible-studio-socket-dot[data-socket-type="shader"],
.crucible-studio-socket-dot[data-socket-type="geometry"] { background: var(--studio-ok); }
.crucible-studio-socket-dot[data-socket-type="vector"] { background: color-mix(in srgb, var(--studio-accent) 65%, var(--studio-text)); }
.crucible-studio-socket-dot[data-socket-type="image"] { background: color-mix(in srgb, var(--studio-accent) 45%, var(--studio-ok)); }
.crucible-studio-socket-dot[data-socket-type="vector"] { border-radius: 2px; }
.crucible-studio-socket-dot[data-socket-type="image"] { border-radius: 2px; rotate: 45deg; }
.crucible-studio-nodes-ends {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  pointer-events: none;
}
.crucible-studio-nodes-wire-end {
  inset-block-start: 0;
  inset-inline-start: 0;
  inset-inline-end: auto;
  margin-block-start: 0;
  pointer-events: none;
}
.crucible-studio-nodes-wire-end[data-hover="true"] {
  transform: scale(1.35);
}
.crucible-studio-node-params {
  display: grid;
  gap: ${NODE_PARAM_GAP}px;
}
.crucible-studio-node-param {
  block-size: ${NODE_PARAM_ROW_HEIGHT}px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
  align-items: center;
  gap: var(--studio-space-4);
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-node-param input,
.crucible-studio-node-param select {
  inline-size: 100%;
  min-inline-size: 0;
  padding: 2px var(--studio-space-4);
  border: 1px solid var(--studio-border);
  border-radius: 4px;
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 11px;
}
.crucible-studio-node-param input[type="color"] {
  block-size: 22px;
  padding: 0;
}
.crucible-studio-nodes-zoom-label {
  min-inline-size: 42px;
  text-align: center;
  font-family: var(--studio-font-mono);
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-nodes-ai {
  display: grid;
  gap: var(--studio-space-4);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio-nodes-ai-row {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-nodes-ai-input {
  flex: 1 1 auto;
  min-inline-size: 0;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 11.5px;
}
.crucible-studio-nodes-ai-presets {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio button.crucible-studio-nodes-ai-chip {
  min-block-size: 24px;
  padding: 2px var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 999px;
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio button.crucible-studio-nodes-ai-chip:hover {
  color: var(--studio-text);
  border-color: var(--studio-accent);
}
.crucible-studio-nodes-ai-status {
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--studio-muted);
  white-space: pre-wrap;
}
.crucible-studio-nodes-ai-status:empty {
  display: none;
}
`;

registerStudioStyle(NODE_EDITOR_CSS);

export function ensureNodeEditorStyles(documentReference) {
  if (!documentReference?.head || documentReference.getElementById(NODE_EDITOR_STYLE_ID)) return;
  const style = documentReference.createElement('style');
  style.id = NODE_EDITOR_STYLE_ID;
  style.textContent = NODE_EDITOR_CSS;
  documentReference.head.append(style);
}

