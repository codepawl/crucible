import { MESH_EDIT_OPERATIONS, ELEMENT_MOVE_OPERATIONS, ELEMENT_SELECTION_FIELDS } from './mesh-operations.js';
import { BEVEL_OPTION_FIELDS } from './mesh-bevel-options.js';
import { MIRROR_OPTION_FIELDS } from './mesh-mirror-options.js';
import { ARRAY_SHAPE_FIELDS } from './mesh-array-shapes.js';
import { SHRINKWRAP_PROJECTION_FIELDS } from './mesh-projection-options.js';
import { REMESH_FINISH_FIELDS } from './mesh-remesh-finish.js';
import { INSET_FLAG_NAMES } from './mesh-inset-options.js';
import { BRIDGE_OPTION_FIELDS, GRID_FILL_OPTION_FIELDS } from './mesh-bridge-options.js';
import { EDGE_SPLIT_OPTION_FIELDS } from './mesh-edgesplit-options.js';
import { JOIN_COMPARE_NAMES } from './mesh-tris-to-quads-options.js';
import { VERTEX_GROUP_EXTRA_FIELDS } from './mesh-attribute-edits.js';
import { NORMAL_EDIT_EXTRA_FIELDS } from './mesh-normal-modifiers.js';
import { SCULPT_STROKE_TYPES } from './mesh-operations.js';
import { SURFACE_BRUSH_TYPES } from './sculpt-brush-hooks.js';

const SOLIDIFY_OPTION_FIELDS = Object.freeze([
  'mode', 'thicknessMode', 'maxReach', 'group', 'groupFactor', 'clamp', 'rim', 'rimOnly', 'materialOffset', 'rimMaterialOffset',
]);

/** Extra engine-checked option fields accepted beyond each op's core entry in MESH_EDIT_OPERATIONS. */
export const MESH_EXTRA_FIELDS = Object.freeze({
  bevel: BEVEL_OPTION_FIELDS,
  mirror: MIRROR_OPTION_FIELDS,
  array: ARRAY_SHAPE_FIELDS,
  solidify: SOLIDIFY_OPTION_FIELDS,
  shrinkwrap: SHRINKWRAP_PROJECTION_FIELDS,
  remesh: REMESH_FINISH_FIELDS,
  retopo: Object.freeze(['creaseAngle']),
  inset_region: INSET_FLAG_NAMES,
  inset_individual: INSET_FLAG_NAMES,
  triangulate: Object.freeze(['quadMethod', 'ngonMethod']),
  tris_to_quads: Object.freeze(['shapeAngle', ...JOIN_COMPARE_NAMES]),
  bridge_edge_loops: BRIDGE_OPTION_FIELDS,
  subdivide_edges: EDGE_SPLIT_OPTION_FIELDS,
  grid_fill: GRID_FILL_OPTION_FIELDS,
  translate: ELEMENT_SELECTION_FIELDS,
  transform_selection: ELEMENT_SELECTION_FIELDS,
  vertex_group: VERTEX_GROUP_EXTRA_FIELDS,
  normal_edit: NORMAL_EDIT_EXTRA_FIELDS,
});

const ALL_SCULPT_BRUSHES = [...SCULPT_STROKE_TYPES, ...SURFACE_BRUSH_TYPES];
const SCULPT_FILTERS = 'smooth, inflate, relax, sharpen, enhance, cloth, detail, grow_mask, shrink_mask, sharpen_mask, hide, show_all';

/** Concise notes for engine-checked mesh edit options surfaced on scene_capabilities meshEdit.<op>. */
export const MESH_OPTION_NOTES = Object.freeze({
  bevel: {
    profile: '0..1 superellipse factor or custom curve points [[x, y], ...].',
    affect: '"edges" or "vertices".',
    verts: 'Optional vertex rule when affect is "vertices".',
    offsetType: 'offset, width, depth, percent, or absolute.',
    vmeshMethod: 'grid_fill or cutoff.',
    miterOuter: 'sharp, patch, or arc.',
    miterInner: 'sharp or arc.',
    spread: 'Miter spread distance >= 0.',
    loopSlide: 'Slide along adjacent edges.',
    markSeam: 'Mark boundary bevel edges as UV seams.',
    markSharp: 'Mark boundary bevel edges sharp.',
    useWeights: 'Multiply width by edge bevel weights.',
    hardenNormals: 'Write corner normal attribute blending flat face normals.',
    faceStrength: 'Write face_strength attribute (strong original, weak bevel).',
    material: 'Material slot index (0..15) for new bevel faces.',
  },
  mirror: {
    center: 'Point [x, y, z] on mirror plane (cannot combine with translation).',
    translation: 'Mirror frame origin [x, y, z].',
    rotation: 'Mirror frame XYZW unit quaternion [x, y, z, w].',
    clipping: 'Clamp source vertices onto the plane before mirroring.',
    mirrorU: 'Flip U to 1 - U on mirrored corners.',
    mirrorV: 'Flip V to 1 - V on mirrored corners.',
    mirrorGroups: 'Copy vertex groups and swap .L/.R side suffixes on x mirror.',
    planeNode: 'Scene node name supplying world mirror plane origin and axis.',
    planeMatrices: 'Two column-major world matrices { mesh, reference }.',
  },
  array: {
    shape: 'line, circle, curve, or transform.',
    fitLength: 'Line length to fill with copies (replaces fixed count when set).',
    axis: 'Circle axis: "x", "y", or "z".',
    center: 'Circle center [x, y, z].',
    angle: 'Circle total sweep in degrees.',
    curve: 'Curve control points or scene curve id.',
    transform: 'Per-step transform { translation, rotation, scale }.',
    startCap: 'Geometry or node id for array start cap.',
    endCap: 'Geometry or node id for array end cap.',
    randomize: '{ seed, translation, rotation, scale } jitter per copy.',
  },
  solidify: {
    mode: '"simple" or "complex" manifold thickness solver.',
    thicknessMode: '"fixed", "even", or "constraints" for complex mode.',
    maxReach: 'Maximum ray search distance in complex mode.',
    group: 'Vertex group name modulating thickness.',
    groupFactor: 'Minimum thickness factor (0..1) where group weight is 0.',
    clamp: 'Clamp offset distance (0..100) to avoid self-intersection.',
    rim: 'Generate rim faces joining inner and outer shells.',
    rimOnly: 'Keep only rim faces and drop shells.',
    materialOffset: 'Slot offset for inner shell faces.',
    rimMaterialOffset: 'Slot offset for rim faces.',
  },
  shrinkwrap: {
    mode: '"nearest", "project", "nearest_vertex", or "target_normal_project".',
    wrapMode: '"on_surface", "inside", "outside", "outside_surface", or "above_surface".',
    axis: 'Project ray axis ("x", "y", "z", or "normal") when mode is "project".',
    direction: 'Custom ray vector [dx, dy, dz] when mode is "project".',
    positive: 'Cast positive rays when mode is "project".',
    negative: 'Cast negative rays when mode is "project".',
    cull: '"none", "front", or "back" hit culling when mode is "project".',
    target: 'Target geometry record or named object reference.',
  },
  remesh: {
    mode: '"voxel", "blocks", "smooth", "sharp", or "soup".',
    voxelSize: 'World voxel edge length (pass voxelSize or resolution, not both).',
    resolution: 'Grid division count along longest axis (4..256).',
    relaxIterations: 'Tangential quad relaxation passes (0..8).',
    adaptivity: 'Coplanar face merge tolerance factor (0..1).',
    preserveVolume: 'Rescale output to match input mesh volume.',
    removeDisconnected: 'Drop small disconnected islands below threshold.',
    threshold: 'Minimum island size fraction of largest piece (0..1) when removeDisconnected is true.',
  },
  retopo: {
    targetFaces: 'Target output quad count (6..100000, within 15%).',
    mode: '"sharp", "soup", or "quad_flow" (default "sharp").',
    relaxIterations: 'Surface-snapped relaxation iterations (0..16, default 3).',
    creaseAngle: 'Feature edge crease angle in degrees (0..180, default 30).',
  },
  sculpt: {
    types: `31 brush stroke types: ${ALL_SCULPT_BRUSHES.join(', ')}.`,
    filters: `Filter/mask/visibility entries via { filter: ... }: ${SCULPT_FILTERS}.`,
    brushFields: 'Each stroke takes type (or filter), center [x, y, z], radius, strength, plus optional direction, delta, falloff, pinch, smooth, cloth/detail options.',
    symmetry: 'Mirror axis array ["x", "y", "z"], plus optional radial { axis, center, count } and frame { origin, rotation }.',
  },
  displace: {
    field: 'Scalar displacement field expression or named attribute; omit when using source.',
    source: 'Image texture / height source object when not using field.',
    direction: '"normal", "x", "y", "z", or custom 3D unit/offset vector [dx, dy, dz].',
    midlevel: 'Zero-displacement rest value (default 0.5 for textures, 0 for fields).',
    group: 'Vertex group weighting displacement amplitude.',
  },
  inset_region: {
    boundary: 'Inset along open boundary edges (default true).',
    relative: 'Scale thickness by mean boundary edge length (default false).',
    outset: 'Expand outward instead of inward (default false).',
    edgeRail: 'Slide boundary corners along existing edges (default false).',
    even: 'Adjust corner thickness by angle for uniform rim width (default true).',
  },
  inset_individual: {
    boundary: 'Inset along open boundary edges (default true).',
    relative: 'Scale thickness by face edge length (default false).',
    outset: 'Expand outward instead of inward (default false).',
    edgeRail: 'Slide boundary corners along existing edges (default false).',
    even: 'Adjust corner thickness by angle for uniform rim width (default true).',
  },
  vertex_group: {
    verts: 'Optional vertex rule such as { "vertices": [0, 1] } instead of select.',
    action: '"assign" (default), "remove" (zero selected vertices), "rename", or "delete".',
    renameTo: 'New vertex group name when action is "rename".',
  },
  normal_edit: {
    select: 'Optional face rule for custom normal modes (set_from_faces, average, point_at, smooth, paste, reset, flip).',
    verts: 'Optional vertex rule such as { "vertices": [0, 1] } for custom normal modes.',
    weight: 'Average weighting mode: "angle" (default), "area", or "plain".',
    smoothAngle: 'Automatic smooth angle in degrees (0..180, default 30) used as baseline.',
    away: 'Point normals away from target when mode is "point_at" (default false).',
    factor: 'Blend factor (0..1, default 0.5) when mode is "smooth".',
    iterations: 'Smoothing passes (1..64, default 1) when mode is "smooth".',
  },
  tris_to_quads: {
    shapeAngle: 'Maximum corner angle deviation from flat quad.',
    compareMaterial: 'Only join faces sharing the same material slot.',
    compareSharp: 'Preserve edges marked sharp.',
    compareSeam: 'Preserve edges marked as UV seams.',
  },
  bridge_edge_loops: {
    merge: 'Merge adjacent bridge loops instead of creating bridge faces.',
    mergeFactor: 'Blend position between paired loops when merge is true (0..1).',
    smoothness: 'Hermite tangent tension across bridge segments (0..1).',
    profileFactor: 'Bridge arch/pinch bulge (-4..4).',
    profileShape: '"smooth", "sphere", or "sharp".',
  },
  subdivide_edges: {
    smoothness: 'Displace split vertices along surface curvature (0..1).',
    cornerFill: '"ngon" or "fan" for partially split adjacent faces.',
  },
  grid_fill: {
    span: 'Columns across the loop.',
    offset: 'Corner rotation offset around the loop.',
  },
  triangulate: {
    quadMethod: 'fixed, alternate, shortest (default), or beauty.',
    ngonMethod: 'fan, earClip (default), or beauty.',
  },
  translate: {
    selection: 'Pass exactly one of select (faces), verts (vertices), or edges.',
  },
  transform_selection: {
    selection: 'Pass exactly one of select (faces), verts (vertices), or edges.',
  },
  flip_edge: {
    edges: 'Edge rule selecting interior edges shared by two triangles to flip.',
  },
  extrude_verts: {
    verts: 'Vertex rule selecting vertices to extrude along offset with new wire edges.',
    offset: 'Translation offset [dx, dy, dz] applied to each extruded vertex.',
  },
  intersect: {
    select: 'Optional face rule; splits selected vs unselected faces (or self-intersections when omitted).',
    name: 'Tag prefix for cut faces (<name>.cut).',
  },
});

/** Return { engineFields, optionNotes? } for one mesh operation name, or null if unknown. */
export function meshOperationNotes(op) {
  const definition = MESH_EDIT_OPERATIONS[op];
  if (!definition) return null;
  const extra = MESH_EXTRA_FIELDS[op] ?? (ELEMENT_MOVE_OPERATIONS.includes(op) ? ELEMENT_SELECTION_FIELDS : []);
  const engineFields = [...definition.fields, ...extra];
  const optionNotes = MESH_OPTION_NOTES[op];
  return {
    engineFields,
    ...(optionNotes ? { optionNotes } : {}),
  };
}
