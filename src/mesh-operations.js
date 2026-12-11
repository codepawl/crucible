// The mesh edit vocabulary as plain data, with no geometry code, so capability listings and the MCP server can
// describe it without bundling the mesh engine.

export const MAX_MESH_EDITS = 256;

// A mesh geometry can name material slots, and every face points at one by index (the face attribute below). The count is
// bounded so the slot index fits one byte and a mesh stays a handful of draw calls.
export const MAX_MATERIAL_SLOTS = 16;
export const MATERIAL_SLOT_ATTRIBUTE = 'material_slot';

// Most vertex indices or edge pairs one selection lists, for the vertex rule { "vertices": [...] } on a move and the edge rule
// { "edges": [[a, b], ...] } on every edge-taking edit. A larger selection uses a rule such as inside, angle or a tag.
export const MAX_SELECTED_ELEMENTS = 4096;

// Modifiers that work on the whole mesh and take no selection or name. Their fields are checked in mesh-modifiers.js and
// each one is described for agents by MESH_MODIFIER_NOTES in agent-scene-capabilities.js.
const operation = (fields = [], tags = []) => ({ fields, tags });

export const MODIFIER_OPERATIONS = /* @__PURE__ */ Object.freeze({
  weld: operation(['distance']),
  triangulate: operation(['minVertices']),
  edge_split: operation(['angle']),
  smooth: operation(['factor', 'iterations']),
  simple_deform: operation(['mode', 'axis', 'angle', 'factor', 'limits', 'lockAxes', 'origin', 'group']),
  cast: operation(['shape', 'factor', 'size', 'radius', 'useX', 'useY', 'useZ', 'center', 'group']),
  screw: operation(['axis', 'axisOrigin', 'angle', 'steps', 'iterations', 'lift', 'merge', 'mergeThreshold', 'calcOrder']),
  wireframe: operation(['thickness', 'offset', 'evenOffset', 'replace', 'boundary', 'creaseWeight', 'group', 'groupFactor']),
  skin: operation(['radius', 'mode', 'branchSmoothing']),
  lattice: operation(['divisions', 'moves', 'interpolation', 'group']),
  curve: operation(['path', 'curveId', 'axis']),
  hook: operation(['center', 'radius', 'translation', 'rotation', 'scale', 'strength', 'falloff', 'group']),
  smooth_laplacian: operation(['factor', 'iterations', 'preserveVolume', 'pinBoundary', 'group']),
  warp: operation(['from', 'to', 'radius', 'curve', 'twist']),
  wave: operation(['height', 'width', 'narrowness', 'speed', 'time', 'timeOffset', 'start', 'cyclic', 'axes', 'normal', 'falloff', 'damping', 'lifetime', 'group']),
  weighted_normal: operation(['angle', 'weight', 'mode', 'keepSharp', 'faceInfluence', 'group']),
  smooth_by_angle: operation(['angle', 'ignoreSharp']),
  recalc_normals: operation(['inside']),
  join: operation(['geometry', 'matrix', 'slotMap']),
  bounding_box: operation(),
  convex_hull: operation(),
  build: operation(['order', 'axis', 'seed', 'frame', 'start', 'length', 'reverse']),
  repeat: operation(['count', 'state', 'steps']),
  simulate: operation(['frame', 'fps', 'substeps', 'state', 'steps']),
  ocean: operation(['axis', 'windSpeed', 'direction', 'choppiness', 'size', 'seed', 'time', 'resolution', 'coverage', 'foamMemory', 'wake', 'spray']),
  uv_warp: operation(['offset', 'scale', 'rotation', 'center', 'group']),
  mask: operation(['group', 'threshold', 'invert']),
  points: operation(['at', 'count', 'seed', 'radius', 'radiusField', 'shape', 'where']),
  to_curve: operation(['edges', 'radius', 'profile', 'taper', 'resolution', 'radialSegments']),
  data_transfer: operation(['source', 'translation', 'rotation', 'scale', 'mapping', 'layers', 'mixMode', 'mixFactor', 'group', 'maxDistance']),
  vertex_weight_edit: operation(['group', 'defaultWeight', 'falloff', 'invertFalloff', 'normalize', 'addThreshold', 'removeThreshold', 'mask', 'maskConstant']),
  vertex_weight_mix: operation(['groupA', 'groupB', 'defaultA', 'defaultB', 'mode', 'set', 'invertA', 'invertB', 'mask', 'maskConstant']),
  vertex_weight_proximity: operation(['group', 'target', 'translation', 'rotation', 'scale', 'mode', 'geometry', 'minDistance', 'maxDistance', 'falloff', 'invertFalloff', 'normalize', 'mask', 'maskConstant']),
  normal_edit: operation(['mode', 'center', 'offset', 'target', 'direction', 'parallel', 'mixMode', 'mixFactor', 'mixLimit', 'group', 'invertGroup']),
  corrective_smooth: operation(['factor', 'iterations', 'smoothType', 'scale', 'onlySmooth', 'pinBoundaries', 'rest', 'group', 'invertGroup']),
  surface_deform: operation(['restTarget', 'target', 'translation', 'rotation', 'scale', 'falloff', 'strength', 'maxDistance', 'group', 'invertGroup']),
  laplacian_deform: operation(['group', 'invertGroup', 'target', 'offset', 'moves', 'iterations', 'anchorWeight']),
  mesh_deform: operation(['restCage', 'cage', 'translation', 'rotation', 'scale', 'precision', 'dynamic', 'group', 'invertGroup']),
  multires: operation(['levels', 'sculptLevel', 'mode', 'uvSmooth', 'boundarySmooth', 'strokes', 'symmetry', 'displacements']),
  relax: operation(['iterations', 'strength', 'keepBoundary', 'sharpAngle']),
  space_loops: operation(['loops']),
});

// translate and transform_selection take one of these instead of select: the vertices of a vertex rule, or the ends of the
// edges an edge rule picks. They sit beside the fields list so the list keeps naming the face rule every edit shares.
export const ELEMENT_SELECTION_FIELDS = /* @__PURE__ */ Object.freeze(['verts', 'edges']);
export const ELEMENT_MOVE_OPERATIONS = /* @__PURE__ */ Object.freeze(['translate', 'transform_selection']);

// Where merge_verts puts the vertex: the centre of the picked ones, the first or last one picked, or each connected group at its own centre.
export const MERGE_TARGETS = /* @__PURE__ */ Object.freeze(['center', 'first', 'last', 'collapse']);

export const MESH_EDIT_OPERATIONS = /* @__PURE__ */ Object.freeze({
  extrude_face_region: operation(['select', 'name', 'offset', 'direction', 'alongNormals'], ['cap', 'side']),
  extrude_individual: operation(['select', 'name', 'offset', 'direction'], ['cap', 'side']),
  inset_region: operation(['select', 'name', 'thickness', 'depth'], ['cap', 'rim']),
  inset_individual: operation(['select', 'name', 'thickness', 'depth'], ['cap', 'rim']),
  delete: operation(['select']),
  flip_normals: operation(['select']),
  translate: operation(['select', 'offset', 'falloff']),
  transform_selection: operation(['select', 'pivot', 'rotation', 'scale', 'falloff']),
  merge_by_distance: operation(['distance']),
  merge_verts: operation(['vertices', 'at']),
  tag: operation(['select', 'name']),
  material_slot: operation(['select', 'slot']),
  boolean: operation(['name', 'operation', 'cutter', 'translation', 'rotation', 'scale'], ['cut']),
  mirror: operation(['name', 'axis', 'merge'], ['mirrored']),
  array: operation(['name', 'count', 'offset', 'relativeOffset', 'merge'], ['last']),
  solidify: operation(['name', 'thickness', 'offset', 'evenThickness'], ['inner', 'rim']),
  bevel: operation(['name', 'edges', 'width', 'segments', 'profile', 'clampOverlap', 'affect', 'verts', 'offsetType', 'vmeshMethod', 'miterOuter', 'miterInner', 'spread', 'loopSlide', 'markSeam', 'markSharp', 'useWeights'], ['strip', 'corner']),
  loop_cut: operation(['name', 'edges', 'cuts', 'factor'], ['band-<k>']),
  uv_unwrap: operation(['seams', 'margin', 'maxDistortion', 'method', 'shape', 'rotationMethod', 'fast', 'raysPerEdge']),
  uv_project: operation(['mode', 'axis', 'pack', 'margin', 'rotate', 'angleLimit', 'shape', 'rotationMethod']),
  uv_pack: operation(['margin', 'rotate', 'shape', 'rotationMethod']),
  subdivide: operation(['levels', 'crease', 'sharpness', 'mode', 'uvSmooth', 'boundarySmooth']),
  fill_holes: operation(['name', 'sides'], ['fill']),
  make_face: operation(['vertices', 'name'], ['fill']),
  dissolve_faces: operation(['select', 'name'], ['merged']),
  dissolve_edges: operation(['edges', 'removeStraight', 'name'], ['merged']),
  dissolve_verts: operation(['verts', 'name'], ['merged']),
  dissolve_limited: operation(['edges', 'angle', 'name'], ['merged']),
  bisect_plane: operation(['name', 'point', 'normal', 'distance', 'clearInner', 'clearOuter', 'fill'], ['inner', 'outer', 'cap']),
  bridge_edge_loops: operation(['edges', 'name', 'segments', 'twistOffset'], ['bridge']),
  subdivide_edges: operation(['edges', 'name', 'cuts'], ['split']),
  grid_fill: operation(['edges', 'name'], ['fill']),
  knife_project: operation(['name', 'path', 'direction', 'through', 'close'], ['cut']),
  connect_verts: operation(['vertices', 'name'], ['cut']),
  mark_edge: operation(['edges', 'seam', 'sharp', 'crease', 'bevelWeight']),
  slide: operation(['edges', 'verts', 'factor', 'clamp', 'even', 'flipped']),
  rip: operation(['edges', 'verts', 'offset', 'fill', 'name'], ['fill']),
  spin: operation(['select', 'edges', 'center', 'axis', 'angle', 'steps', 'dupli', 'autoMerge', 'name'], ['spin', 'cap']),
  poke: operation(['select', 'name', 'offset', 'relative'], ['poke']),
  dual: operation(['name'], ['dual']),
  tris_to_quads: operation(['select', 'name', 'angle'], ['merged']),
  symmetrize: operation(['name', 'axis', 'keep', 'distance'], ['mirrored']),
  scale_elements: operation(['select', 'scale']),
  extrude_edges: operation(['edges', 'name', 'offset'], ['side']),
  split_edges: operation(['edges', 'name']),
  delete_loose: operation(),
  flatten: operation(['verts', 'normal', 'factor']),
  unsubdivide: operation(),
  circularize: operation(['verts', 'factor', 'regular']),
  to_sphere: operation(['verts', 'factor']),
  shear: operation(['verts', 'axis', 'along', 'factor']),
  shrink_fatten: operation(['verts', 'distance', 'even']),
  randomize: operation(['verts', 'amount', 'seed']),
  shade_flat: operation(['select']),
  shade_smooth: operation(['select']),
  duplicate_elements: operation(['select', 'name', 'offset'], ['copy']),
  repair: operation(),
  set_position: operation(['select', 'position', 'offset']),
  displace: operation(['select', 'field', 'source', 'strength', 'midlevel', 'direction', 'group']),
  vertex_group: operation(['select', 'name', 'weight', 'field', 'gradient', 'measure', 'gain', 'angle', 'rays', 'distance', 'seed']),
  vertex_color: operation(['select', 'color', 'field', 'gradient', 'brush']),
  store_attribute: operation(['select', 'name', 'type', 'value']),
  decimate: operation(['mode', 'ratio', 'angleLimit', 'delimit', 'allBoundaries', 'iterations']),
  remesh: operation(['mode', 'voxelSize', 'resolution', 'smoothIterations', 'sharpness', 'shellThickness']),
  retopo: operation(['targetFaces', 'mode', 'relaxIterations']),
  sculpt: operation(['select', 'strokes', 'symmetry', 'radial']),
  shrinkwrap: operation(['select', 'target', 'translation', 'rotation', 'scale', 'mode', 'wrapMode', 'direction', 'offset', 'maxDistance', 'onMiss', 'group']),
  ...MODIFIER_OPERATIONS,
});

// Limits of the sculpt and shrinkwrap edits, and their vocabulary, as plain data.
export const SCULPT_STROKE_TYPES = /* @__PURE__ */ Object.freeze([
  'inflate', 'displace', 'smooth', 'draw', 'drawSharp', 'clay', 'clayStrips', 'layer', 'blob',
  'grab', 'snakeHook', 'elasticDeform', 'thumb', 'rotate', 'pose', 'nudge', 'cloth',
  'pinch', 'crease', 'flatten', 'scrape', 'multiplaneScrape', 'fill', 'slideRelax',
  'mask', 'smooth_mask', 'invert_mask', 'faceSet',
]);
export const SCULPT_FALLOFF_TYPES = /* @__PURE__ */ Object.freeze(['smooth', 'sphere', 'sharp', 'linear', 'constant']);
export const SCULPT_SYMMETRY_AXES = /* @__PURE__ */ Object.freeze(['x', 'y', 'z']);
export const MAX_SCULPT_STROKES = 32;
export const MAX_SCULPT_VISITS = 5_000_000;
export const SHRINKWRAP_MODES = /* @__PURE__ */ Object.freeze(['nearest', 'project', 'nearest_vertex', 'target_normal_project']);
export const SHRINKWRAP_WRAP_MODES = /* @__PURE__ */ Object.freeze(['on_surface', 'outside', 'outside_surface', 'inside', 'above_surface']);
export const MAX_SHRINKWRAP_TRIANGLE_TESTS = 20_000_000;

export const STACK_OPERATIONS = /* @__PURE__ */ Object.freeze(['mirror', 'array', 'solidify', 'bevel', 'boolean', 'shrinkwrap', 'uv_unwrap', 'uv_project', 'uv_pack', 'subdivide', 'set_position', 'displace', 'decimate', 'remesh', 'retopo', ...Object.keys(MODIFIER_OPERATIONS)]);
export const MAX_STACK_NODES = 16;
export const RETOPO_MODES = /* @__PURE__ */ Object.freeze(['sharp', 'soup']);
export const MIN_RETOPO_FACES = 6;
export const MAX_RETOPO_FACES = 100_000;
export const MAX_RETOPO_RELAX_ITERATIONS = 16;
export const MAX_ARRAY_COUNT = 256;

// Field expressions (mesh-fields.js) and instancing (mesh-instances.js): limits and names as plain data. A test
// keeps FIELD_OPERATOR_NAMES equal to the operators the language really has.
export const MAX_FIELD_NODES = 64;
export const MAX_FIELD_DEPTH = 12;
export const MAX_FIELD_ELEMENTS = 250_000;
export const MAX_FIELD_WORK = 8_000_000;
export const FIELD_ATTRIBUTES = /* @__PURE__ */ Object.freeze(['position', 'normal', 'index', 'tag', 'group', 'attribute']);
export const FIELD_OPERATOR_NAMES = /* @__PURE__ */ Object.freeze([
  'add', 'mul', 'min', 'max', 'sub', 'div', 'mod', 'pow', 'atan2', 'clamp', 'mix', 'smoothstep',
  'neg', 'abs', 'sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'exp', 'log', 'snap', 'wrap', 'pingpong', 'mapRange', 'floor', 'ceil', 'round', 'fract', 'sign', 'saturate',
  'lt', 'lte', 'gt', 'gte', 'eq', 'and', 'or', 'not', 'if',
  'vec', 'dot', 'cross', 'distance', 'length', 'normalize', 'x', 'y', 'z',
  'rotate', 'align', 'transform',
  'compose', 'matmul', 'invert', 'transpose', 'determinant', 'apply', 'applyDirection', 'project', 'translationOf', 'eulerOf', 'scaleOf',
  'list', 'item', 'listLength', 'listSum', 'listMin', 'listMax',
  'attr', 'noise', 'voronoi', 'random', 'nearest', 'raycast', 'state', 'zone',
  'faceArea', 'edgeAngle', 'island', 'neighbors', 'edgeLength', 'isBoundary', 'cornerAngle', 'cornerIndex', 'onDomain', 'accumulate', 'statistic', 'blur', 'sampleIndex', 'rank',
]);
export const INSTANCE_SOURCES = /* @__PURE__ */ Object.freeze(['grid', 'scatter', 'surface', 'curve']);
export const MAX_INSTANCE_CANDIDATES = 2048;

// Imported GLB parts take the same edits. Skin weights, morph deltas and vertex colours of new geometry come from the
// nearest point of the original surface; an edit that reaches farther than this fraction of the part's bounds
// diagonal from that surface is rejected on a skinned or morphed part, because the transfer would be a guess.
export const IMPORTED_MESH_EDIT_LIMITS = /* @__PURE__ */ Object.freeze({ maxTransferFraction: 0.25, maxEditedParts: 64 });
