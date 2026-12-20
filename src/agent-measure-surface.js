// The edge, area and volume kinds of the measure option of scene_inspect: world-space lengths, areas and volumes of a
// drawn node, with the node's own rotation and every parent's scale applied (a non-uniform scale changes each triangle
// differently, so nothing here works from a single scale number). It loads with src/agent-measure.js.
import { invalidField } from './field-error.js';
import { MEASURE_UNITS } from './oriented-size.js';

export const MAXIMUM_EDGES = 1000;
export const MAXIMUM_FACES = 100_000;

function rounded(value) {
  return Math.round(value * 1e6) / 1e6;
}

function worldVertex(geometry, worldMatrix, vertex) {
  const x = geometry.positions[vertex * 3];
  const y = geometry.positions[vertex * 3 + 1];
  const z = geometry.positions[vertex * 3 + 2];
  return [0, 1, 2].map(axis => worldMatrix[axis] * x + worldMatrix[4 + axis] * y + worldMatrix[8 + axis] * z + worldMatrix[12 + axis]);
}

function cross(left, right) {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

function difference(left, right) {
  return left.map((value, axis) => value - right[axis]);
}

function withUnit(unit, power, values) {
  if (unit === undefined) return {};
  const factor = MEASURE_UNITS[unit] ** power;
  return { converted: { unit: power === 1 ? unit : `${unit}${power === 2 ? '2' : '3'}`, ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, rounded(value * factor)])) } };
}

function vertexIndex(value, path, vertexCount) {
  if (!Number.isInteger(value) || value < 0 || value >= vertexCount) {
    throw invalidField(path, value, `a vertex number, a whole number from 0 to ${vertexCount - 1} (this node has ${vertexCount} vertices), or a world point [x, y, z] that snaps to the nearest vertex`);
  }
  return value;
}

function isPoint(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function roundedPoint(point) {
  return point.map(rounded);
}

function nearestVertex(worldPositions, point) {
  let best = 0;
  let bestDistance = Infinity;
  for (let vertex = 0; vertex < worldPositions.length / 3; vertex++) {
    const distance = Math.hypot(worldPositions[vertex * 3] - point[0], worldPositions[vertex * 3 + 1] - point[1], worldPositions[vertex * 3 + 2] - point[2]);
    if (distance < bestDistance) {
      best = vertex;
      bestDistance = distance;
    }
  }
  return { vertex: best, snapDistance: bestDistance };
}

function edgeList(query) {
  if (query.edge !== undefined && query.edges !== undefined) throw invalidField('measure.edges', query.edges, 'either edge: [a, b] or edges: [[a, b], ...], not both');
  const list = query.edges ?? (query.edge === undefined ? undefined : [query.edge]);
  const path = query.edges === undefined ? 'measure.edge' : 'measure.edges';
  if (!Array.isArray(list) || list.length === 0) {
    throw invalidField(path, list, 'two ends, each a vertex number or a world point, such as { "kind": "edge", "node": "plank", "edge": [[0, 0, 0], [2, 0, 0]] }, or edges: [[0, 1], [1, 2]]');
  }
  if (list.length > MAXIMUM_EDGES) throw invalidField('measure.edges', `${list.length} edges`, `a list of 1 to ${MAXIMUM_EDGES} edges`);
  const pathOf = index => (query.edges === undefined ? path : `${path}[${index}]`);
  list.forEach((pair, index) => {
    if (!Array.isArray(pair) || pair.length !== 2) throw invalidField(pathOf(index), pair, 'two ends [a, b], each a vertex number or a world point [x, y, z]');
  });
  return { list, pathOf };
}

function snappedEdges({ geometry, worldMatrix }, query) {
  const vertexCount = geometry.positions.length / 3;
  const { list, pathOf } = edgeList(query);
  let worldPositions;
  return list.map((pair, index) => {
    const ends = pair.map((end, side) => {
      if (!isPoint(end)) return { vertex: vertexIndex(end, `${pathOf(index)}[${side}]`, vertexCount), snapDistance: 0 };
      worldPositions ??= Float64Array.from({ length: vertexCount * 3 }, (_, offset) => worldVertex(geometry, worldMatrix, Math.floor(offset / 3))[offset % 3]);
      return nearestVertex(worldPositions, end);
    });
    return { ends, positions: ends.map(({ vertex }) => worldVertex(geometry, worldMatrix, vertex)), pointGiven: pair.some(isPoint) };
  });
}

function edgeEntry({ ends, positions, pointGiven }) {
  const length = Math.hypot(...difference(positions[0], positions[1]));
  const snapDistances = pointGiven ? { snapDistances: ends.map(({ snapDistance }) => rounded(snapDistance)) } : {};
  return { length, vertices: ends.map(({ vertex }) => vertex), positions: positions.map(roundedPoint), ...snapDistances };
}

// Vertex numbers are those of the final mesh; every answer lists the snapped numbers and positions so an agent can reuse them.
export function edgeAnswer(drawn, query) {
  const edges = snappedEdges(drawn, query).map(edgeEntry);
  const total = edges.reduce((sum, edge) => sum + edge.length, 0);
  const detail = query.edges === undefined
    ? { vertices: edges[0].vertices, positions: edges[0].positions, ...(edges[0].snapDistances ? { snapDistances: edges[0].snapDistances } : {}) }
    : { lengths: edges.map(edge => rounded(edge.length)), edges: edges.map(edge => ({ ...edge, length: rounded(edge.length) })) };
  return { kind: 'edge', unit: 'm', length: rounded(total), ...detail, ...withUnit(query.unit, 1, { length: total }) };
}

function triangleArea(geometry, worldMatrix, triangle) {
  const [first, second, third] = [0, 1, 2].map(corner => worldVertex(geometry, worldMatrix, geometry.indices[triangle * 3 + corner]));
  return Math.hypot(...cross(difference(second, first), difference(third, first))) / 2;
}

function faceList(faces, triangleCount) {
  if (!Array.isArray(faces) || faces.length === 0 || faces.length > MAXIMUM_FACES) {
    throw invalidField('measure.faces', Array.isArray(faces) ? `${faces.length} faces` : faces, `a list of 1 to ${MAXIMUM_FACES} triangle numbers, such as [0, 1]; leave faces out to measure the whole node`);
  }
  const seen = new Set();
  faces.forEach((face, index) => {
    if (!Number.isInteger(face) || face < 0 || face >= triangleCount) {
      throw invalidField(`measure.faces[${index}]`, face, `a triangle number, a whole number from 0 to ${triangleCount - 1} (this node has ${triangleCount} triangles)`);
    }
    if (seen.has(face)) throw invalidField(`measure.faces[${index}]`, face, `each triangle number once; ${face} is repeated, and a repeat would count its area twice`);
    seen.add(face);
  });
  return faces;
}

const SIDE_DIRECTIONS = Object.freeze({ '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] });
// A triangle belongs to a side when its world normal is within 45 degrees of that axis, so a tilted face still counts (one at exactly 45 degrees counts for both sides).
const SIDE_MINIMUM_COSINE = Math.SQRT1_2 - 1e-9;
const MAXIMUM_LISTED_TRIANGLES = 64;

function trianglesFacing(geometry, worldMatrix, side) {
  const direction = SIDE_DIRECTIONS[side];
  if (!direction) throw invalidField('measure.side', side, `one of ${Object.keys(SIDE_DIRECTIONS).join(', ')} (world axes)`);
  const handedness = Math.sign(cross([worldMatrix[0], worldMatrix[1], worldMatrix[2]], [worldMatrix[4], worldMatrix[5], worldMatrix[6]]).reduce((sum, value, axis) => sum + value * worldMatrix[8 + axis], 0)) || 1;
  const triangles = [];
  for (let triangle = 0; triangle < geometry.indices.length / 3; triangle++) {
    const [first, second, third] = [0, 1, 2].map(corner => worldVertex(geometry, worldMatrix, geometry.indices[triangle * 3 + corner]));
    const normal = cross(difference(second, first), difference(third, first));
    const length = Math.hypot(...normal);
    if (length === 0) continue;
    const facing = (normal[0] * direction[0] + normal[1] * direction[1] + normal[2] * direction[2]) * handedness / length;
    if (facing >= SIDE_MINIMUM_COSINE) triangles.push(triangle);
  }
  return triangles;
}

function selectedTriangles(geometry, worldMatrix, query) {
  const triangleCount = geometry.indices.length / 3;
  if (query.side !== undefined && query.faces !== undefined) throw invalidField('measure.side', query.side, 'either side or faces, not both; pass one');
  if (query.side !== undefined) return trianglesFacing(geometry, worldMatrix, query.side);
  if (query.faces !== undefined) return faceList(query.faces, triangleCount);
  return Array.from({ length: triangleCount }, (_, triangle) => triangle);
}

// Room areas of a floorPlan node: the plan is flat in x and z, so the world area of a room is its plan area times the
// area scale of the x and z columns of the node pose.
function roomAreas(planRooms, worldMatrix) {
  const planScale = Math.hypot(...cross([worldMatrix[0], worldMatrix[1], worldMatrix[2]], [worldMatrix[8], worldMatrix[9], worldMatrix[10]]));
  return planRooms.map((planArea, index) => ({ room: index, area: planArea * planScale }));
}

export function areaAnswer({ geometry, worldMatrix }, query, planRoomAreas) {
  const triangles = selectedTriangles(geometry, worldMatrix, query);
  const area = triangles.reduce((sum, triangle) => sum + triangleArea(geometry, worldMatrix, triangle), 0);
  const wholeNode = query.faces === undefined && query.side === undefined;
  const rooms = wholeNode && planRoomAreas ? roomAreas(planRoomAreas, worldMatrix) : undefined;
  const sideDetail = query.side === undefined ? {} : { side: query.side, ...(triangles.length <= MAXIMUM_LISTED_TRIANGLES ? { triangles } : {}) };
  return {
    kind: 'area', unit: 'm2', area: rounded(area), faces: triangles.length, ...sideDetail,
    ...(rooms ? { rooms: rooms.map(({ room, area: roomArea }) => ({ room, area: rounded(roomArea), ...withUnit(query.unit, 2, { area: roomArea }) })) } : {}),
    ...withUnit(query.unit, 2, { area }),
  };
}

// A mesh is closed when every edge, matched by position so split vertices of a hard edge still meet, is used once each way.
export function openEdgeCount(geometry) {
  const weldedId = new Map();
  const welded = Array.from({ length: geometry.positions.length / 3 }, (_, vertex) => {
    const key = `${geometry.positions[vertex * 3]},${geometry.positions[vertex * 3 + 1]},${geometry.positions[vertex * 3 + 2]}`;
    if (!weldedId.has(key)) weldedId.set(key, weldedId.size);
    return weldedId.get(key);
  });
  const balance = new Map();
  for (let corner = 0; corner < geometry.indices.length; corner += 3) {
    for (let side = 0; side < 3; side++) {
      const from = welded[geometry.indices[corner + side]];
      const to = welded[geometry.indices[corner + (side + 1) % 3]];
      if (from === to) continue;
      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      balance.set(key, (balance.get(key) ?? 0) + (from < to ? 1 : -1));
    }
  }
  return [...balance.values()].filter(value => value !== 0).length;
}

export function volumeAnswer({ geometry, worldMatrix }, query) {
  const open = openEdgeCount(geometry);
  if (open > 0) throw invalidField('measure.node', query.node, `a closed mesh; this node has ${open} edges that join only one face, so it holds no volume`);
  let sixTimesVolume = 0;
  for (let triangle = 0; triangle < geometry.indices.length / 3; triangle++) {
    const [first, second, third] = [0, 1, 2].map(corner => worldVertex(geometry, worldMatrix, geometry.indices[triangle * 3 + corner]));
    const normal = cross(second, third);
    sixTimesVolume += first[0] * normal[0] + first[1] * normal[1] + first[2] * normal[2];
  }
  const volume = Math.abs(sixTimesVolume) / 6;
  return { kind: 'volume', unit: 'm3', volume: rounded(volume), ...withUnit(query.unit, 3, { volume }) };
}
