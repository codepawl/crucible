export {
  SCENE_V2_CAPABILITIES,
  CONSTRAINTS_V2_CAPABILITIES,
} from './src/capabilities.js';

export {
  V2_MAX_NODES,
  V2_MAX_GEOMETRIES,
  V2_MAX_MATERIALS,
  V2_MAX_CONSTRAINTS_PER_NODE,
  V2_MAX_ANCHORS_PER_NODE,
  normalizePlaceList,
  computeV2DependencyOrder,
  v2ModulesNeeded,
  validateSceneV2,
  compileSceneV2,
  validateV2OperationFields,
} from './src/schema.js';

export {
  MAX_CUTTER_DEPTH,
  MAX_CUTTER_WORK_VERTICES,
  MAX_ARRAY_COUNT,
  MAX_ARRAY_GRID_INSTANCES,
  OPEN_PRIMITIVE_TYPES,
  PASSTHROUGH_GEO_TYPES,
  V2_PRIMITIVE_TYPES,
  V2_GEO_TYPES,
  normalizeGeoDescriptor,
  validateGeoDescriptor,
  estimateGeoVertices,
  estimateGeoBounds,
  geoSignature,
  bakeDimensionsIntoGeometry,
  compileGeoDescriptor,
} from './src/geo.js';

export {
  CORE_ANCHOR_NAMES,
  FACE_ANCHOR_NAMES,
  EDGE_ANCHOR_NAMES,
  CORNER_ANCHOR_NAMES,
  SURFACE_ANCHOR_NAMES,
  STANDARD_ANCHOR_NAMES,
  parseAnchorName,
  isValidAnchorSyntax,
  resolveNodeAnchor,
  resolveNodeWorldBounds,
  resolveNodeOrientedSize,
  listNodeAnchors,
} from './src/anchors.js';

export {
  SOLVED_TOLERANCE,
  MAX_CLEAR_OF_ITERATIONS,
  solveSceneV2Constraints,
} from './src/solver.js';
