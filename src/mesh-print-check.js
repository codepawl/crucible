import { invalidField } from './field-error.js';
import { createMeshQueryIndex, withoutDegenerateTriangles } from './mesh-query.js';

const MILLIMETRES_PER_METRE = 1000;
const SAMPLE_LIMIT = 8;
const MAX_THIN_WALL_RAYS = 20_000;
const MAX_TRIANGLES = 1_000_000;
const MAX_VERTICES = 1_000_000;
const WELD_STEP_PER_MILLIMETRE = 1e4;
const MINIMUM_RAY_NUDGE_MILLIMETRES = 1e-5;
const RAY_NUDGE_PER_DIAGONAL = 1e-6;
const FLAT_CONTACT_MILLIMETRES = 1e-3;
// Float32 positions and the ray nudge make a wall of exactly the limit read a few micrometres short.
const WALL_TOLERANCE_MILLIMETRES = 5e-3;
const IDENTITY_MATRIX = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const MINIMUM_AREA_SQUARE_MILLIMETRES = 1e-9;
const PRINT_FIELDS = ['minWall', 'maxOverhang', 'up', 'bed'];
const AXIS_OF = { x: 0, y: 1, z: 2 };
const UP_EXAMPLE = 'one of x, y, z, -x, -y, -z, such as "y"';

function finiteInRange(value, minimum, maximum) {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;
}

/**
 * Checks the options of a print check and fills in the defaults. Lengths are millimetres, angles degrees.
 * `up` names the recipe axis that points away from the print bed; the recipe's own up axis, y, is the default.
 */
export function resolvePrintOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw invalidField('print', options, 'an object such as {} or { "minWall": 1.2, "bed": [220, 220, 250] }');
  }
  const unknown = Object.keys(options).find(field => !PRINT_FIELDS.includes(field));
  if (unknown !== undefined) throw invalidField(`print.${unknown}`, options[unknown], `one of the print fields: ${PRINT_FIELDS.join(', ')}`);
  const { minWall = 0.8, maxOverhang = 45, up = 'y', bed } = options;
  if (!finiteInRange(minWall, 0.01, 1000)) throw invalidField('print.minWall', minWall, 'a wall thickness in millimetres from 0.01 to 1000, such as 0.8');
  if (!finiteInRange(maxOverhang, 0, 90)) throw invalidField('print.maxOverhang', maxOverhang, 'an overhang angle in degrees from 0 to 90, measured from vertical, such as 45');
  if (typeof up !== 'string' || !/^-?[xyz]$/.test(up)) throw invalidField('print.up', up, UP_EXAMPLE);
  if (bed !== undefined && !(Array.isArray(bed) && bed.length === 3 && bed.every(value => finiteInRange(value, 0.01, 100_000)))) {
    throw invalidField('print.bed', bed, 'three millimetre sizes [width, depth, height], such as [220, 220, 250]');
  }
  return { minWall, maxOverhang, up, bed };
}

/** The rest positions with every morph target added at its current value, so the check sees the shape that is drawn. */
function morphedPositions(geometry) {
  const { morphTargets, morphTargetValues } = geometry;
  if (!Array.isArray(morphTargets) || !morphTargetValues) return geometry.positions;
  const morphed = Float32Array.from(geometry.positions);
  morphTargets.forEach((target, index) => {
    const weight = morphTargetValues[index] ?? 0;
    if (weight === 0 || target.positions?.length !== morphed.length) return;
    for (let offset = 0; offset < morphed.length; offset++) morphed[offset] += weight * target.positions[offset];
  });
  return morphed;
}

function resolveWorldMatrix(worldMatrix) {
  const listed = ArrayBuffer.isView(worldMatrix) || Array.isArray(worldMatrix);
  if (!listed || worldMatrix.length !== 16 || !Array.from(worldMatrix).every(value => finiteInRange(value, -1e9, 1e9))) {
    throw invalidField('worldMatrix', worldMatrix, 'sixteen finite numbers of a column-major 4x4 matrix, such as the identity');
  }
  return worldMatrix;
}

function validateGeometry(geometry) {
  const { positions, indices } = geometry ?? {};
  const shaped = positions instanceof Float32Array && indices instanceof Uint32Array && positions.length > 0 && indices.length > 0;
  if (!shaped || positions.length % 3 !== 0 || indices.length % 3 !== 0) {
    throw invalidField('mesh', geometry, 'geometry with a Float32Array of xyz positions and a Uint32Array of triangle indices');
  }
  if (positions.length / 3 > MAX_VERTICES) {
    throw invalidField('mesh', `${positions.length / 3} vertices`, `at most ${MAX_VERTICES} vertices; reduce the mesh before the print check`);
  }
  if (indices.length / 3 > MAX_TRIANGLES) {
    throw invalidField('mesh', `${indices.length / 3} triangles`, `at most ${MAX_TRIANGLES} triangles; reduce the mesh before the print check`);
  }
}

/**
 * Positions as posed in the scene: the full world matrix (rotation, scale, translation), then metres to millimetres.
 * The pose is computed in double precision and stored relative to its lowest corner (`origin`), because a Float32 buffer
 * far from the world origin rounds away the thin walls it is meant to measure.
 */
function toMillimetres(positions, matrix) {
  const posed = new Float64Array(positions.length);
  const origin = [Infinity, Infinity, Infinity];
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const moved = matrix[axis] * positions[offset] + matrix[4 + axis] * positions[offset + 1] + matrix[8 + axis] * positions[offset + 2] + matrix[12 + axis];
      posed[offset + axis] = moved * MILLIMETRES_PER_METRE;
      origin[axis] = Math.min(origin[axis], posed[offset + axis]);
    }
  }
  const relative = new Float32Array(positions.length);
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) relative[offset + axis] = posed[offset + axis] - origin[axis];
  }
  return { positions: relative, origin };
}

function boundsOf(positions) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], positions[offset + axis]);
      high[axis] = Math.max(high[axis], positions[offset + axis]);
    }
  }
  return { low, high };
}

/** Per triangle unit normals (zero for a degenerate triangle) and areas, in the winding the mesh has. */
function triangleFrames(positions, indices) {
  const triangleCount = indices.length / 3;
  const normals = new Float64Array(triangleCount * 3);
  const areas = new Float64Array(triangleCount);
  for (let face = 0; face < triangleCount; face++) {
    const first = indices[face * 3] * 3;
    const second = indices[face * 3 + 1] * 3;
    const third = indices[face * 3 + 2] * 3;
    const abx = positions[second] - positions[first];
    const aby = positions[second + 1] - positions[first + 1];
    const abz = positions[second + 2] - positions[first + 2];
    const acx = positions[third] - positions[first];
    const acy = positions[third + 1] - positions[first + 1];
    const acz = positions[third + 2] - positions[first + 2];
    const x = aby * acz - abz * acy;
    const y = abz * acx - abx * acz;
    const z = abx * acy - aby * acx;
    const length = Math.hypot(x, y, z);
    areas[face] = length / 2;
    if (areas[face] > MINIMUM_AREA_SQUARE_MILLIMETRES) normals.set([x / length, y / length, z / length], face * 3);
  }
  return { normals, areas };
}

function weldedVertexIds(positions) {
  const ids = new Uint32Array(positions.length / 3);
  const seen = new Map();
  for (let vertex = 0; vertex < ids.length; vertex++) {
    const key = [0, 1, 2].map(axis => Math.round(positions[vertex * 3 + axis] * WELD_STEP_PER_MILLIMETRE)).join(',');
    if (!seen.has(key)) seen.set(key, seen.size);
    ids[vertex] = seen.get(key);
  }
  return { ids, count: seen.size };
}

/** Closed means every edge is shared by exactly two triangles that traverse it in opposite directions. */
function isWatertight(indices, areas, welded) {
  const directed = new Map();
  const edgeKey = (from, to) => from * welded.count + to;
  const triangleCount = indices.length / 3;
  for (let face = 0; face < triangleCount; face++) {
    if (areas[face] <= MINIMUM_AREA_SQUARE_MILLIMETRES) continue;
    for (let corner = 0; corner < 3; corner++) {
      const from = welded.ids[indices[face * 3 + corner]];
      const to = welded.ids[indices[face * 3 + (corner + 1) % 3]];
      if (from === to) return false;
      const key = edgeKey(from, to);
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  for (const [key, count] of directed) {
    const from = Math.floor(key / welded.count);
    const to = key % welded.count;
    if (count !== 1 || directed.get(edgeKey(to, from)) !== 1) return false;
  }
  return directed.size > 0;
}

/**
 * How many edges keep a mesh from being closed: an edge is open when it is not shared by exactly two triangles that
 * traverse it in opposite directions. A closed mesh has none. Counted on the mesh as posed, welded as the print check welds it.
 */
export function countOpenEdges(geometry, worldMatrix = IDENTITY_MATRIX) {
  validateGeometry(geometry);
  const { positions } = toMillimetres(morphedPositions(geometry), resolveWorldMatrix(worldMatrix));
  const { indices } = geometry;
  const { areas } = triangleFrames(positions, indices);
  const welded = weldedVertexIds(positions);
  const forward = new Map();
  for (let face = 0; face < indices.length / 3; face++) {
    if (areas[face] <= MINIMUM_AREA_SQUARE_MILLIMETRES) continue;
    for (let corner = 0; corner < 3; corner++) {
      const from = welded.ids[indices[face * 3 + corner]];
      const to = welded.ids[indices[face * 3 + (corner + 1) % 3]];
      if (from === to) continue;
      const key = from * welded.count + to;
      forward.set(key, (forward.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const [key, count] of forward) {
    const from = Math.floor(key / welded.count);
    const to = key % welded.count;
    const reverseCount = forward.get(to * welded.count + from) ?? 0;
    const isPair = count === 1 && reverseCount === 1;
    // A pair is seen from both sides; count it once, from its smaller end.
    if (!isPair) open += reverseCount === 0 || from < to ? 1 : 0;
  }
  return open;
}

function signedTetrahedronVolume(positions, indices, face) {
  const [first, second, third] = [0, 1, 2].map(corner => [0, 1, 2].map(axis => positions[indices[face * 3 + corner] * 3 + axis]));
  return (first[0] * (second[1] * third[2] - second[2] * third[1]) - first[1] * (second[0] * third[2] - second[2] * third[0]) + first[2] * (second[0] * third[1] - second[1] * third[0])) / 6;
}

function findRoot(parents, vertex) {
  let root = vertex;
  while (parents[root] !== root) root = parents[root];
  while (parents[vertex] !== root) [parents[vertex], vertex] = [root, parents[vertex]];
  return root;
}

/**
 * Faces are grouped into separate solids by shared vertices. A solid wound inward is turned around (orientation -1), except a
 * hollow: an inward solid inside the bounds of an outward one is a cavity and keeps its winding.
 * Returns the orientation of each face and the volume of the material, in cubic millimetres.
 */
function solidOrientations(positions, indices, areas, welded) {
  const parents = Uint32Array.from({ length: welded.count }, (_, vertex) => vertex);
  const faceCount = indices.length / 3;
  for (let face = 0; face < faceCount; face++) {
    const first = findRoot(parents, welded.ids[indices[face * 3]]);
    parents[findRoot(parents, welded.ids[indices[face * 3 + 1]])] = first;
    parents[findRoot(parents, welded.ids[indices[face * 3 + 2]])] = first;
  }
  const solids = new Map();
  const solidOf = new Int32Array(faceCount).fill(-1);
  for (let face = 0; face < faceCount; face++) {
    if (areas[face] <= MINIMUM_AREA_SQUARE_MILLIMETRES) continue;
    const root = findRoot(parents, welded.ids[indices[face * 3]]);
    if (!solids.has(root)) solids.set(root, { volume: 0, low: [Infinity, Infinity, Infinity], high: [-Infinity, -Infinity, -Infinity] });
    const solid = solids.get(root);
    solid.volume += signedTetrahedronVolume(positions, indices, face);
    for (let corner = 0; corner < 3; corner++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[indices[face * 3 + corner] * 3 + axis];
        solid.low[axis] = Math.min(solid.low[axis], value);
        solid.high[axis] = Math.max(solid.high[axis], value);
      }
    }
    solidOf[face] = root;
  }
  const outward = [...solids.values()].filter(solid => solid.volume >= 0);
  const holds = (outer, inner) => [0, 1, 2].every(axis => outer.low[axis] <= inner.low[axis] && inner.high[axis] <= outer.high[axis]);
  let volume = 0;
  for (const solid of solids.values()) {
    solid.orientation = solid.volume < 0 && !outward.some(outer => holds(outer, solid)) ? -1 : 1;
    volume += solid.orientation * solid.volume;
  }
  const orientation = Int8Array.from(solidOf, root => (root < 0 ? 1 : solids.get(root).orientation));
  return { orientation, volume };
}

function faceCentre(positions, indices, face) {
  return [0, 1, 2].map(axis => (positions[indices[face * 3] * 3 + axis] + positions[indices[face * 3 + 1] * 3 + axis] + positions[indices[face * 3 + 2] * 3 + axis]) / 3);
}

const round = (value, places = 3) => Number(value.toFixed(places));
const roundedPoint = point => point.map(value => round(value));

// A face centre in scene millimetres: the buffer is relative to its lowest corner, so the corner is added back.
const sceneCentre = (positions, indices, face, origin) => roundedPoint(faceCentre(positions, indices, face).map((value, axis) => value + origin[axis]));

/** Axes of [width, depth, height] in recipe order: the two axes across the bed, then the axis that points up. */
function bedAxes(upAxis) {
  return [...[0, 1, 2].filter(axis => axis !== upAxis), upAxis];
}

function overhangOf({ positions, indices, normals, areas, upVector, maxOverhang, orientation, origin }) {
  const limit = Math.sin(maxOverhang * Math.PI / 180);
  const height = vertex => positions[vertex * 3] * upVector[0] + positions[vertex * 3 + 1] * upVector[1] + positions[vertex * 3 + 2] * upVector[2];
  let lowest = Infinity;
  for (let vertex = 0; vertex < positions.length / 3; vertex++) lowest = Math.min(lowest, height(vertex));
  const found = [];
  let totalArea = 0;
  let overhangArea = 0;
  for (let face = 0; face < areas.length; face++) {
    totalArea += areas[face];
    const downward = -orientation[face] * (normals[face * 3] * upVector[0] + normals[face * 3 + 1] * upVector[1] + normals[face * 3 + 2] * upVector[2]);
    if (areas[face] <= MINIMUM_AREA_SQUARE_MILLIMETRES || downward <= limit + 1e-9) continue;
    const resting = [0, 1, 2].every(corner => height(indices[face * 3 + corner]) - lowest <= FLAT_CONTACT_MILLIMETRES);
    if (resting) continue;
    overhangArea += areas[face];
    found.push({ face, area: areas[face], angle: Math.asin(Math.min(1, downward)) * 180 / Math.PI });
  }
  found.sort((first, second) => second.area - first.area || first.face - second.face);
  return {
    maxAngle: maxOverhang,
    share: totalArea > 0 ? round(overhangArea / totalArea, 4) : 0,
    area: round(overhangArea),
    faces: found.length,
    samples: found.slice(0, SAMPLE_LIMIT).map(({ face, area, angle }) => ({ face, angle: round(angle, 1), area: round(area), at: sceneCentre(positions, indices, face, origin) })),
  };
}

// The ray starts just inside the face; a larger step could start beyond a thin wall and read it as thick.
function thinWallsOf({ positions, indices, normals, areas, minWall, orientation, diagonal, origin }) {
  const nudge = Math.max(MINIMUM_RAY_NUDGE_MILLIMETRES, diagonal * RAY_NUDGE_PER_DIAGONAL);
  const solid = [];
  for (let face = 0; face < areas.length; face++) {
    if (areas[face] > MINIMUM_AREA_SQUARE_MILLIMETRES) solid.push(face);
  }
  const stride = Math.max(1, Math.ceil(solid.length / MAX_THIN_WALL_RAYS));
  const index = createMeshQueryIndex(withoutDegenerateTriangles({ positions, indices }), { maxTriangles: MAX_TRIANGLES, maxVertices: MAX_VERTICES, memoryBudgetMiB: 512 });
  const measured = [];
  try {
    for (let position = 0; position < solid.length; position += stride) {
      const face = solid[position];
      const inward = [0, 1, 2].map(axis => -orientation[face] * normals[face * 3 + axis]);
      const origin = faceCentre(positions, indices, face).map((value, axis) => value + inward[axis] * nudge);
      const hit = index.firstHit(origin, inward, diagonal);
      if (hit) measured.push({ face, thickness: hit.distance + nudge });
    }
  } finally {
    index.dispose();
  }
  const thin = measured.filter(entry => entry.thickness < minWall - WALL_TOLERANCE_MILLIMETRES).sort((first, second) => first.thickness - second.thickness || first.face - second.face);
  return {
    sampled: stride > 1,
    result: {
      limit: minWall,
      minimum: measured.length > 0 ? round(Math.min(...measured.map(entry => entry.thickness))) : null,
      faces: thin.length,
      samples: thin.slice(0, SAMPLE_LIMIT).map(({ face, thickness }) => ({ face, thickness: round(thickness), at: sceneCentre(positions, indices, face, origin) })),
    },
  };
}

/**
 * Whether a triangle mesh in metres can be printed as it stands, judged in millimetres: closed, walls at least `minWall`
 * thick, no overhang steeper than `maxOverhang` degrees from vertical except faces lying on the bed, and inside `bed`.
 * `worldMatrix` is the column-major world transform of the node that draws the mesh, so the mesh is judged as posed and `up` is a scene axis;
 * the bed is the plane under the lowest point along `up`.
 * `bed` is [width, depth, height]: width and depth run along the two axes across the bed in recipe order, height along `up`.
 * Wall thickness is measured on at most 20000 evenly spaced faces; more triangles than that set `sampled: true`.
 */
export function checkPrintability(geometry, options = {}, worldMatrix = IDENTITY_MATRIX) {
  const { minWall, maxOverhang, up, bed } = resolvePrintOptions(options);
  validateGeometry(geometry);
  const { positions, origin } = toMillimetres(morphedPositions(geometry), resolveWorldMatrix(worldMatrix));
  const indices = geometry.indices;
  const { low, high } = boundsOf(positions);
  const size = high.map((value, axis) => value - low[axis]);
  const diagonal = Math.hypot(...size);
  const { normals, areas } = triangleFrames(positions, indices);
  const welded = weldedVertexIds(positions);
  const closed = isWatertight(indices, areas, welded);
  const { orientation, volume } = solidOrientations(positions, indices, areas, welded);
  const hasVolume = Math.abs(volume) > 1e-9 * diagonal ** 3;
  const upAxis = AXIS_OF[up.slice(-1)];
  const upVector = [0, 0, 0];
  upVector[upAxis] = up.startsWith('-') ? -1 : 1;
  const thinWalls = thinWallsOf({ positions, indices, normals, areas, minWall, orientation, diagonal, origin });
  const overhang = overhangOf({ positions, indices, normals, areas, upVector, maxOverhang, orientation, origin });
  const fitsBed = bed === undefined ? undefined : bedAxes(upAxis).every((axis, position) => size[axis] <= bed[position] + 1e-6);
  const fails = [!closed && 'closed', closed && !hasVolume && 'volume', thinWalls.result.faces > 0 && 'thinWalls', overhang.faces > 0 && 'overhang', fitsBed === false && 'bed'].filter(Boolean);
  return {
    ok: fails.length === 0,
    fails,
    closed,
    volumeCm3: round(volume / 1000, 4),
    size: roundedPoint(size),
    up,
    thinWalls: thinWalls.result,
    overhang,
    ...(fitsBed === undefined ? {} : { fitsBed }),
    ...(thinWalls.sampled ? { sampled: true } : {}),
  };
}
