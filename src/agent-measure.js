// The measure option of scene_inspect: distance, angle and size answers in metres, read from the authored pose of the
// scene. A rotated or parented part is measured along its own axes, so an agent never works from raw world bounds.
// It loads on demand, so the scene entry does not carry it.
import { measureContacts } from './agent-contacts.js';
import { createMeshQueryIndex } from './mesh-query.js';
import { buildTriangleBvh } from './triangle-bvh.js';
import { closestPointOnTriangle, readTriangle, trianglesIntersect } from './triangle-math.js';
import { invalidField } from './field-error.js';
import { MEASURE_UNITS, columnLength, localBounds, orientedSize } from './oriented-size.js';
import { areaAnswer, edgeAnswer, volumeAnswer } from './agent-measure-surface.js';
import { agentSceneModule } from './agent-scene-modules.js';

export const MEASURE_KINDS = ['distance', 'angle', 'size', 'edge', 'area', 'volume', 'contacts'];
export { MEASURE_UNITS };

const MEASURE_FIELDS = Object.freeze({ distance: ['kind', 'unit', 'from', 'to'], angle: ['kind', 'points'], size: ['kind', 'unit', 'node'], edge: ['kind', 'unit', 'node', 'edge', 'edges'], area: ['kind', 'unit', 'node', 'faces', 'side'], volume: ['kind', 'unit', 'node'] });
const MAXIMUM_TRIANGLE_PAIRS = 2_000_000;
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

function drawnNode(scene, id, path, pointAllowed = false, surfaceKind = undefined) {
  const node = typeof id === 'string' ? scene.recipe.nodes.find(value => value.id === id) : undefined;
  const geometry = node && scene.geometries.get(node.geometry);
  if (!geometry) throw invalidField(path, id, `the ID of a node with a drawn geometry${pointAllowed ? ', or a point [x, y, z] in metres' : surfaceKind ? `; ${surfaceKind} needs a mesh node, and a group or a missing node has none` : ' (a group has no size)'}; scene_inspect lists node IDs`);
  return { geometry, worldMatrix: scene.graph.getNode(id).worldMatrix };
}

function transformPoint(matrix, x, y, z) {
  return [0, 1, 2].map(axis => matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis]);
}

function nodeCentre({ geometry, worldMatrix }) {
  const { min, max } = localBounds(geometry.positions);
  return transformPoint(worldMatrix, (min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
}

function worldTriangles({ geometry, worldMatrix }, ArrayType) {
  const positions = new ArrayType(geometry.positions.length);
  for (let offset = 0; offset < positions.length; offset += 3) {
    positions.set(transformPoint(worldMatrix, geometry.positions[offset], geometry.positions[offset + 1], geometry.positions[offset + 2]), offset);
  }
  return { positions, indices: geometry.indices };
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

function boxDistance(firstBounds, firstOffset, secondBounds, secondOffset) {
  let squared = 0;
  for (let axis = 0; axis < 3; axis++) {
    const separation = Math.max(0, secondBounds[secondOffset + axis] - firstBounds[firstOffset + 3 + axis], firstBounds[firstOffset + axis] - secondBounds[secondOffset + 3 + axis]);
    squared += separation * separation;
  }
  return Math.sqrt(squared);
}

function boxSize(bounds, offset) {
  return Math.max(bounds[offset + 3] - bounds[offset], bounds[offset + 4] - bounds[offset + 1], bounds[offset + 5] - bounds[offset + 2]);
}

// Distance between two triangles known not to cross: the closest pair is an edge against an edge or a corner against a face.
function disjointTriangleDistance(first, second, scratchPoint) {
  let best = Infinity;
  for (let one = 0; one < 3; one++) {
    for (let other = 0; other < 3; other++) best = Math.min(best, segmentDistance(first, one, (one + 1) % 3, second, other, (other + 1) % 3));
    for (const [corner, face] of [[first, second], [second, first]]) {
      closestPointOnTriangle(corner.subarray(one * 3, one * 3 + 3), face, scratchPoint);
      best = Math.min(best, Math.hypot(scratchPoint[0] - corner[one * 3], scratchPoint[1] - corner[one * 3 + 1], scratchPoint[2] - corner[one * 3 + 2]));
    }
  }
  return best;
}

// Closest approach of two triangle hierarchies: pairs of boxes farther apart than the best distance so far are dropped, so
// the work follows the gap and not the triangle count. `exact` is false when MAXIMUM_TRIANGLE_PAIRS ran out first.
export function meshGap(first, second, maximumPairs = MAXIMUM_TRIANGLE_PAIRS) {
  const firstHierarchy = buildTriangleBvh(first.positions, first.indices);
  const secondHierarchy = buildTriangleBvh(second.positions, second.indices);
  const firstTriangle = new Float64Array(9);
  const secondTriangle = new Float64Array(9);
  const scratchPoint = new Float64Array(3);
  const stack = [[0, 0, boxDistance(firstHierarchy.nodeBounds, 0, secondHierarchy.nodeBounds, 0)]];
  let best = Infinity;
  let pairsTested = 0;
  while (stack.length) {
    const [firstNode, secondNode, lowerBound] = stack.pop();
    if (lowerBound >= best) continue;
    const firstIsLeaf = firstHierarchy.rightChild[firstNode] < 0;
    const secondIsLeaf = secondHierarchy.rightChild[secondNode] < 0;
    if (firstIsLeaf && secondIsLeaf) {
      const firstEnd = firstHierarchy.rangeStart[firstNode] + firstHierarchy.rangeCount[firstNode];
      const secondEnd = secondHierarchy.rangeStart[secondNode] + secondHierarchy.rangeCount[secondNode];
      for (let firstSlot = firstHierarchy.rangeStart[firstNode]; firstSlot < firstEnd; firstSlot++) {
        readTriangle(first.positions, first.indices, firstHierarchy.triangleOrder[firstSlot], firstTriangle);
        for (let secondSlot = secondHierarchy.rangeStart[secondNode]; secondSlot < secondEnd; secondSlot++) {
          if (pairsTested++ >= maximumPairs) return { gap: best, exact: false, pairsTested };
          readTriangle(second.positions, second.indices, secondHierarchy.triangleOrder[secondSlot], secondTriangle);
          if (lowerBound === 0 && trianglesIntersect(firstTriangle, secondTriangle)) return { gap: 0, exact: true, pairsTested };
          best = Math.min(best, disjointTriangleDistance(firstTriangle, secondTriangle, scratchPoint));
        }
      }
      continue;
    }
    const splitFirst = secondIsLeaf || (!firstIsLeaf && boxSize(firstHierarchy.nodeBounds, firstNode * 6) >= boxSize(secondHierarchy.nodeBounds, secondNode * 6));
    const children = splitFirst
      ? [[firstNode + 1, secondNode], [firstHierarchy.rightChild[firstNode], secondNode]]
      : [[firstNode, secondNode + 1], [firstNode, secondHierarchy.rightChild[secondNode]]];
    const bounded = children.map(([one, other]) => [one, other, boxDistance(firstHierarchy.nodeBounds, one * 6, secondHierarchy.nodeBounds, other * 6)]);
    stack.push(...bounded.sort((left, right) => right[2] - left[2]));
  }
  return { gap: best, exact: true, pairsTested };
}

// `exact` is false only when a very large pair of parts used up the triangle pair budget, so the gap may read high.
function surfaceGap(first, second, firstPoint, secondPoint) {
  if (isPoint(firstPoint) && isPoint(secondPoint)) return { gap: Math.hypot(...firstPoint.map((value, axis) => value - secondPoint[axis])), exact: true };
  if (!isPoint(firstPoint) && !isPoint(secondPoint)) return meshGap(worldTriangles(first, Float64Array), worldTriangles(second, Float64Array));
  const index = createMeshQueryIndex(worldTriangles(isPoint(firstPoint) ? second : first, Float32Array));
  try {
    return { gap: index.nearest(isPoint(firstPoint) ? firstPoint : secondPoint).hit?.distance ?? Infinity, exact: true };
  } finally {
    index.dispose();
  }
}

function endpoint(scene, value, path) {
  if (isPoint(value)) return { point: value, centre: value };
  const node = drawnNode(scene, value, path, true);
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
  const [width, height, depth] = orientedSize(geometry.positions, worldMatrix);
  const axes = [0, 1, 2].map(axis => roundedVector([0, 1, 2].map(row => worldMatrix[axis * 4 + row] / (columnLength(worldMatrix, axis) || 1))));
  return {
    kind: 'size', unit: 'm', width: rounded(width), height: rounded(height), depth: rounded(depth),
    centre: roundedVector(nodeCentre({ geometry, worldMatrix })), axes,
    ...converted(query.unit, { width, height, depth }),
  };
}

function areaAnswerOfNode(scene, query) {
  const drawn = drawnNode(scene, query.node, 'measure.node', false, 'area');
  const geometryId = scene.recipe.nodes.find(value => value.id === query.node).geometry;
  const spec = scene.recipe.geometries.find(value => value.id === geometryId);
  const planAreas = spec?.type === 'floorPlan' ? agentSceneModule('floorPlan').floorPlanRoomAreas(spec) : undefined;
  return areaAnswer(drawn, query, planAreas);
}

/**
 * `query` is the measure option of scene_inspect. `scene` holds the recipe, its geometries and the scene graph;
 * answers are in metres from the authored pose, with the same values in `unit` under `converted` when one is asked for.
 */
export function measureQuery(scene, query) {
  if (query === null || typeof query !== 'object' || Array.isArray(query)) throw invalidField('measure', query, `an object such as ${EXAMPLES.size}`, TypeError);
  if (query.kind === 'contacts') {
    try {
      return measureContacts(query, scene, meshGap);
    } finally {
      // Motion samplers reuse the buffers that drive the current lighting and effects.
      if (scene.state.motionTime !== null) scene.stagePose(scene.state, scene.state.motionTime, true);
    }
  }
  if (!MEASURE_KINDS.includes(query.kind)) throw invalidField('measure.kind', query.kind, `one of ${MEASURE_KINDS.join(', ')}, such as ${EXAMPLES.distance}`);
  for (const key of Object.keys(query)) {
    if (!MEASURE_FIELDS[query.kind].includes(key)) throw invalidField(`measure.${key}`, query[key], `a field of kind ${query.kind}, one of ${MEASURE_FIELDS[query.kind].join(', ')}`, TypeError);
  }
  if (query.unit !== undefined && !Object.hasOwn(MEASURE_UNITS, query.unit)) throw invalidField('measure.unit', query.unit, `one of ${Object.keys(MEASURE_UNITS).join(', ')}, such as "mm"`);
  if (query.kind === 'distance') return distanceAnswer(scene, query);
  if (query.kind === 'angle') return angleAnswer(scene, query);
  if (query.kind === 'edge') return edgeAnswer(drawnNode(scene, query.node, 'measure.node', false, 'edge'), query);
  if (query.kind === 'volume') return volumeAnswer(drawnNode(scene, query.node, 'measure.node', false, 'volume'), query);
  if (query.kind === 'area') return areaAnswerOfNode(scene, query);
  return sizeAnswer(scene, query);
}
