// Plain-data capability descriptions for crucible.scene v2 and the 6-constraint DAG solver.
// Kept out of statically imported src/agent-scene-capabilities.js so entry bundles stay within budget.

export const SCENE_V2_CAPABILITIES = Object.freeze({
  format: 'crucible.scene',
  schemaVersion: 2,
  nodeFields: Object.freeze({
    geo: 'Inline meter-baked geometry object (mutually exclusive with geometry). Omit both and material for a group node.',
    geometry: 'Optional shared ID in recipe.geometries (cannot pair with inline geo).',
    material: 'Optional material ID on mesh nodes (defaults to "default"); forbidden on group nodes.',
    rotation: '[rx, ry, rz] Euler degrees (XYZ order) or [x, y, z, w] nonzero quaternion. Defaults to [0, 0, 0].',
    scale: 'Positive [sx, sy, sz] scale (defaults to [1, 1, 1]; prefer meter geo sizes over non-uniform scale).',
    anchors: 'Optional map { name: { position: [x,y,z], normal?: [nx,ny,nz], up?: [ux,uy,uz] } }, max 32 entries per node.',
    place: 'Single constraint object or array of 1 to 8 constraint objects (topic constraints).',
    lint_ignore: 'String or array of rule codes / { code, peer } pairs to suppress on this node.',
  }),
  geoTypes: Object.freeze({
    box: 'size: [w,h,d] or number (or width, height, depth), bevel >= 0 (< minDim/2), subdivisions 1..128 (6). Isotropic meter bevel.',
    cylinder: 'radius (0.5 m), height (1 m), segments 3..2048 (64), bevel >= 0 (<= min(radius, height/2)), bevelSegments 1..128 (6).',
    sphere: 'radius (0.5 m) or size [dx,dy,dz], segments 3..2048 (64), rings 2..2048 (40).',
    capsule: 'radius (0.25 m), height (>= 2*radius, 1 m), segments 3..2048 (32), rings 2..512 (8). Along Y.',
    plane: 'width (1 m), depth (1 m) or size [w,d], segments 1..64 (1). Lies in XZ facing +Y.',
    grid: 'width (1 m), height (1 m) or size [w,h], segments 1..64 (16). Lies in XY facing +Z.',
    cone: 'radiusTop (0), radiusBottom (0.5), height (1 m), segments 3..2048 (64).',
    icoSphere: 'radius (0.5 m), subdivisions 0..7 (2).',
    torus: 'radius (0.5 m), tubeRadius (0.08 m, < radius), segments 3..2048 (96), sides 3..128 (24), arc, start.',
    circle: 'radius (0.5 m), innerRadius (0, < radius), segments 3..2048 (64).',
    line: 'from: [x,y,z], to: [x,y,z], radius (0.05 m), radialSegments 3..128 (8).',
    sweep: 'points (2..1024), profile?, closed?, kind (bezier|poly), radius?, taper?, twist? (degrees), resolution? (samples per segment, 1-256, 12), radialSegments?. Inline bezier passes through each point. One cubic uses [{position,handleOut},{position,handleIn}] with absolute local [x,y,z] coordinates.',
    csg: 'operation (union|difference|intersect), base: <geo>, cutter: <geo>, cutterTransform?: { translation, rotation, scale }, name?. Closed operands only; max depth 4.',
    array: 'item: <geo>, count (1..256), offset?, relativeOffset?, grid?, curve?, seed?, merge?, realize? (default true).',
    passthrough: 'lathe, extrude, tube, curve, sdf, text, terrain, cloud, floorPlan, mesh, fragment, dented.',
  }),
  limits: Object.freeze({
    maxNodes: 4096,
    maxConstraintsPerNode: 8,
    maxAnchorsPerNode: 32,
    maxCutterDepth: 4,
    maxCutterWorkVertices: 250_000,
    maxFindingsDefault: 5,
  }),
});

export const CONSTRAINTS_V2_CAPABILITIES = Object.freeze({
  maxPerNode: 8,
  semanticAnchors: Object.freeze({
    core: Object.freeze(['center', 'origin']),
    faces: Object.freeze(['top', 'bottom', 'right', 'left', 'front', 'back']),
    edges: Object.freeze([
      'top_front', 'top_back', 'top_left', 'top_right',
      'bottom_front', 'bottom_back', 'bottom_left', 'bottom_right',
      'front_left', 'front_right', 'back_left', 'back_right',
    ]),
    corners: Object.freeze([
      'top_front_left', 'top_front_right', 'top_back_left', 'top_back_right',
      'bottom_front_left', 'bottom_front_right', 'bottom_back_left', 'bottom_back_right',
    ]),
    tags: 'tag:<name> or tag:<name>.<subAnchor> over tagged faces of a mesh or group subtree.',
    custom: 'node.anchors.<name> or node.ports.<name>.',
  }),
  kinds: Object.freeze({
    rest_on: 'to?: nodeId | "ground" (omit to raycast scene), anchor? ("bottom"), targetAnchor? ("top"), surface?: "raycast"|"bounds", offset? (m). Locks Y.',
    attach: 'to: nodeId, from? ("bottom"), at? ("top"), offset? (m), alignNormals? (true), roll? (deg). Locks XYZ and orientation when alignNormals is true.',
    align: 'to: nodeId | number, axis: "x"|"y"|"z" | axis[], at?: "min"|"center"|"max"|anchor ("center"), targetAt?: same ("= at"), offset? (m). Locks listed axes.',
    keep_inside: 'to: nodeId, margin?: number | [mx,my,mz] (>=0), axes?: ("x"|"y"|"z")[]. Clamps bounds inside container interior.',
    clear_of: 'to: nodeId | nodeId[], gap?: number (>=0, 0.02), mode?: "2d"|"3d" ("2d"), pushAxis?: "auto"|"x"|"y"|"z"|"+x"|"-x"|"+y"|"-y"|"+z"|"-z". Up to 8 passes.',
    offset: 'by: [dx,dy,dz], space?: "world"|"local"|"anchor" ("world"), anchor?: anchorName. Runs after equality constraints, before keep_inside/clear_of.',
    rotate: 'by: [rx,ry,rz] degrees, space?: "local"|"world" ("local"). Runs after equality constraints, before keep_inside/clear_of.',
  }),
  errors: Object.freeze([
    'UNKNOWN_REF',
    'CYCLIC_CONSTRAINT',
    'CONFLICTING_CONSTRAINTS',
    'INVALID_PARAM',
  ]),
});
