// The measure option of scene_inspect: distance, angle and size answers in metres, read from the authored pose of the
// scene. A rotated or parented part is measured along its own axes, so an agent never works from raw world bounds.
// It loads on demand, so the scene entry does not carry it.
import { createMeshPairQuery, createMeshQueryIndex } from './mesh-query.js';
import { invalidField } from './field-error.js';

export const MEASURE_KINDS = ['distance', 'angle', 'size'];
export const MEASURE_UNITS = Object.freeze({ m: 1, cm: 100, mm: 1000, in: 1 / 0.0254, ft: 1 / 0.3048 });

const MEASURE_FIELDS = Object.freeze({ distance: ['kind', 'unit', 'from', 'to'], angle: ['kind', 'points'], size: ['kind', 'unit', 'node'] });
const MAXIMUM_SURFACE_VERTICES = 100_000;
const MAXIMUM_EDGE_PAIRS = 4_000_000;
const IDENTITY_MATRIX = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
const EXAMPLES = Object.freeze({
  distance: '{ "kind": "distance", "from": "table", "to": [0, 1, 0] }',
  angle: '{ "kind": "angle", "points": [[1, 0, 0], [0, 0, 0], [0, 1, 0]] }',
  size: '{ "kind": "size", "node": "table" }',
});

function rounded(value) {
  return Math.round(value * 1e6) / 1e6;
}

function roundedVector(vector) {
  return vector.map(rounded);
}

function isPoint(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function drawnNode(scene, id, path) {
  const node = typeof id === 'string' ? scene.recipe.nodes.find(value => value.id === id) : undefined;
  const geometry = node && scene.geometries.get(node.geometry);
  if (!geometry) throw invalidField(path, id, 'the ID of a node with a drawn geometry, or a point [x, y, z] in metres; scene_inspect lists node IDs');
  return { geometry, worldMatrix: scene.graph.getNode(id).worldMatrix };
}

function transformPoint(matrix, x, y, z) {
  return [0, 1, 2].map(axis => matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis]);
}

function localBounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], positions[offset + axis]);
      max[axis] = Math.max(max[axis], positions[offset + axis]);
    }
  }
  return { min, max };
}

function columnLength(matrix, column) {
  return Math.hypot(matrix[column * 4], matrix[column * 4 + 1], matrix[column * 4 + 2]);
}

function nodeCentre({ geometry, worldMatrix }) {
  const { min, max } = localBounds(geometry.positions);
  return transformPoint(worldMatrix, (min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
}

function worldTriangles({ geometry, worldMatrix }) {
  const positions = new Float32Array(geometry.positions.length);
  for (let offset = 0; offset < positions.length; offset += 3) {
    positions.set(transformPoint(worldMatrix, geometry.positions[offset], geometry.positions[offset + 1], geometry.positions[offset + 2]), offset);
  }
  return { positions, indices: geometry.indices };
}

// Distance from the vertices of `from` to the surface of `to`; sampled at most MAXIMUM_SURFACE_VERTICES vertices.
function nearestVertexDistance(from, toIndex) {
  const vertexCount = from.positions.length / 3;
  const stride = Math.max(1, Math.ceil(vertexCount / MAXIMUM_SURFACE_VERTICES));
  let best = Infinity;
  for (let vertex = 0; vertex < vertexCount; vertex += stride) {
    const { hit } = toIndex.nearest(Array.from(from.positions.subarray(vertex * 3, vertex * 3 + 3)), { maxDistance: Math.min(best, 1e6) });
    if (hit) best = Math.min(best, hit.distance);
  }
  return best;
}

function uniqueEdges(indices) {
  const seen = new Set();
  const edges = [];
  for (let corner = 0; corner < indices.length; corner++) {
    const start = indices[corner];
    const end = indices[corner % 3 === 2 ? corner - 2 : corner + 1];
    const key = Math.min(start, end) * 4294967296 + Math.max(start, end);
    if (!seen.has(key)) {
      seen.add(key);
      edges.push(start, end);
    }
  }
  return edges;
}

function dot(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function clampUnit(value) {
  return Math.min(1, Math.max(0, value));
}

// Shortest distance between two segments, each given as two vertex numbers of its mesh.
function segmentDistance(firstPositions, firstStart, firstEnd, secondPositions, secondStart, secondEnd) {
  const axes = [0, 1, 2];
  const startA = axes.map(axis => firstPositions[firstStart * 3 + axis]);
  const directionA = axes.map(axis => firstPositions[firstEnd * 3 + axis] - startA[axis]);
  const directionC = axes.map(axis => secondPositions[secondEnd * 3 + axis] - secondPositions[secondStart * 3 + axis]);
  const offset = axes.map(axis => startA[axis] - secondPositions[secondStart * 3 + axis]);
  const lengthA = dot(directionA, directionA);
  const lengthC = dot(directionC, directionC);
  const alignment = dot(directionA, directionC);
  const projectionA = dot(directionA, offset);
  const projectionC = dot(directionC, offset);
  const denominator = lengthA * lengthC - alignment * alignment;
  let along = denominator > 1e-12 * lengthA * lengthC ? clampUnit((alignment * projectionC - projectionA * lengthC) / denominator) : 0;
  let across = lengthC > 0 ? (alignment * along + projectionC) / lengthC : 0;
  if (across < 0 || across > 1) {
    across = clampUnit(across);
    along = lengthA > 0 ? clampUnit((alignment * across - projectionA) / lengthA) : 0;
  }
  return Math.hypot(...axes.map(axis => offset[axis] + directionA[axis] * along - directionC[axis] * across));
}

// Infinity when the edge pairs outnumber MAXIMUM_EDGE_PAIRS, so the caller knows the pass did not run.
function nearestEdgeDistance(first, second) {
  const firstEdges = uniqueEdges(first.indices);
  const secondEdges = uniqueEdges(second.indices);
  if ((firstEdges.length / 2) * (secondEdges.length / 2) > MAXIMUM_EDGE_PAIRS) return Infinity;
  let best = Infinity;
  for (let one = 0; one < firstEdges.length; one += 2) {
    for (let other = 0; other < secondEdges.length; other += 2) {
      best = Math.min(best, segmentDistance(first.positions, firstEdges[one], firstEdges[one + 1], second.positions, secondEdges[other], secondEdges[other + 1]));
    }
  }
  return best;
}

function meshGap(first, second) {
  const firstTriangles = worldTriangles(first);
  const secondTriangles = worldTriangles(second);
  const firstIndex = createMeshQueryIndex(firstTriangles);
  const secondIndex = createMeshQueryIndex(secondTriangles);
  try {
    if (createMeshPairQuery(firstIndex, secondIndex).evaluate(IDENTITY_MATRIX, IDENTITY_MATRIX).kind === 'surface-intersection') return { gap: 0, exact: true };
    const edgeGap = nearestEdgeDistance(firstTriangles, secondTriangles);
    const vertexGap = Math.min(nearestVertexDistance(firstTriangles, secondIndex), nearestVertexDistance(secondTriangles, firstIndex));
    const sampled = Math.max(firstTriangles.positions.length, secondTriangles.positions.length) / 3 > MAXIMUM_SURFACE_VERTICES;
    return { gap: Math.min(edgeGap, vertexGap), exact: Number.isFinite(edgeGap) && !sampled };
  } finally {
    firstIndex.dispose();
    secondIndex.dispose();
  }
}

// `exact` is false when a part is too large for the edge pass or the vertex sample, so the gap may read high.
function surfaceGap(first, second, firstPoint, secondPoint) {
  if (isPoint(firstPoint) && isPoint(secondPoint)) return { gap: Math.hypot(...firstPoint.map((value, axis) => value - secondPoint[axis])), exact: true };
  if (!isPoint(firstPoint) && !isPoint(secondPoint)) return meshGap(first, second);
  const index = createMeshQueryIndex(worldTriangles(isPoint(firstPoint) ? second : first));
  try {
    return { gap: index.nearest(isPoint(firstPoint) ? firstPoint : secondPoint).hit?.distance ?? Infinity, exact: true };
  } finally {
    index.dispose();
  }
}

function endpoint(scene, value, path) {
  if (isPoint(value)) return { point: value, centre: value };
  const node = drawnNode(scene, value, path);
  return { node, centre: nodeCentre(node) };
}

function converted(unit, values) {
  if (unit === undefined) return {};
  const factor = MEASURE_UNITS[unit];
  return { converted: { unit, ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, rounded(value * factor)])) } };
}

function distanceAnswer(scene, query) {
  const from = endpoint(scene, query.from, 'measure.from');
  const to = endpoint(scene, query.to, 'measure.to');
  const centreDistance = Math.hypot(...from.centre.map((value, axis) => value - to.centre[axis]));
  const { gap, exact } = surfaceGap(from.node, to.node, from.point, to.point);
  const values = { centreDistance, surfaceGap: gap };
  return {
    kind: 'distance', unit: 'm', centreDistance: rounded(centreDistance), surfaceGap: rounded(gap),
    gapExact: exact, from: roundedVector(from.centre), to: roundedVector(to.centre),
    ...converted(query.unit, values),
  };
}

function angleAnswer(scene, query) {
  if (!Array.isArray(query.points) || query.points.length !== 3) throw invalidField('measure.points', query.points, `three points [x, y, z] or node IDs, the angle is at the middle one, such as ${EXAMPLES.angle}`);
  const [first, vertex, last] = query.points.map((value, index) => endpoint(scene, value, `measure.points[${index}]`).centre);
  const arms = [first, last].map(point => point.map((value, axis) => value - vertex[axis]));
  const [firstLength, lastLength] = arms.map(arm => Math.hypot(...arm));
  if (firstLength === 0 || lastLength === 0) throw invalidField('measure.points', query.points, 'a middle point that differs from both ends, such as [[1, 0, 0], [0, 0, 0], [0, 1, 0]]');
  const cosine = arms[0].reduce((sum, value, axis) => sum + value * arms[1][axis], 0) / (firstLength * lastLength);
  return { kind: 'angle', unit: 'degrees', degrees: rounded(Math.acos(Math.min(1, Math.max(-1, cosine))) * 180 / Math.PI), vertex: roundedVector(vertex) };
}

function sizeAnswer(scene, query) {
  const { geometry, worldMatrix } = drawnNode(scene, query.node, 'measure.node');
  const { min, max } = localBounds(geometry.positions);
  const [width, height, depth] = [0, 1, 2].map(axis => (max[axis] - min[axis]) * columnLength(worldMatrix, axis));
  const axes = [0, 1, 2].map(axis => roundedVector([0, 1, 2].map(row => worldMatrix[axis * 4 + row] / (columnLength(worldMatrix, axis) || 1))));
  return {
    kind: 'size', unit: 'm', width: rounded(width), height: rounded(height), depth: rounded(depth),
    centre: roundedVector(nodeCentre({ geometry, worldMatrix })), axes,
    ...converted(query.unit, { width, height, depth }),
  };
}

/**
 * `query` is the measure option of scene_inspect. `scene` holds the recipe, its geometries and the scene graph;
 * answers are in metres from the authored pose, with the same values in `unit` under `converted` when one is asked for.
 */
export function measureQuery(scene, query) {
  if (query === null || typeof query !== 'object' || Array.isArray(query)) throw invalidField('measure', query, `an object such as ${EXAMPLES.size}`, TypeError);
  if (!MEASURE_KINDS.includes(query.kind)) throw invalidField('measure.kind', query.kind, `one of ${MEASURE_KINDS.join(', ')}, such as ${EXAMPLES.distance}`);
  for (const key of Object.keys(query)) {
    if (!MEASURE_FIELDS[query.kind].includes(key)) throw invalidField(`measure.${key}`, query[key], `a field of kind ${query.kind}, one of ${MEASURE_FIELDS[query.kind].join(', ')}`, TypeError);
  }
  if (query.unit !== undefined && !Object.hasOwn(MEASURE_UNITS, query.unit)) throw invalidField('measure.unit', query.unit, `one of ${Object.keys(MEASURE_UNITS).join(', ')}, such as "mm"`);
  if (query.kind === 'distance') return distanceAnswer(scene, query);
  if (query.kind === 'angle') return angleAnswer(scene, query);
  return sizeAnswer(scene, query);
}
