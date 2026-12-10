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
    throw invalidField(path, value, `a vertex index, a whole number from 0 to ${vertexCount - 1} (this node has ${vertexCount} vertices)`);
  }
  return value;
}

function edgePairs(query, vertexCount) {
  if (query.edge !== undefined && query.edges !== undefined) throw invalidField('measure.edges', query.edges, 'either edge: [a, b] or edges: [[a, b], ...], not both');
  const list = query.edges ?? (query.edge === undefined ? undefined : [query.edge]);
  const path = query.edges === undefined ? 'measure.edge' : 'measure.edges';
  if (!Array.isArray(list) || list.length === 0) {
    throw invalidField(path, list, 'two vertex indices, such as { "kind": "edge", "node": "plank", "edge": [0, 1] }, or edges: [[0, 1], [1, 2]]');
  }
  if (list.length > MAXIMUM_EDGES) throw invalidField('measure.edges', `${list.length} edges`, `a list of 1 to ${MAXIMUM_EDGES} edges`);
  return list.map((pair, index) => {
    const pairPath = query.edges === undefined ? path : `${path}[${index}]`;
    if (!Array.isArray(pair) || pair.length !== 2) throw invalidField(pairPath, pair, 'two vertex indices [a, b]');
    return pair.map((vertex, side) => vertexIndex(vertex, `${pairPath}[${side}]`, vertexCount));
  });
}

export function edgeAnswer({ geometry, worldMatrix }, query) {
  const vertexCount = geometry.positions.length / 3;
  const lengths = edgePairs(query, vertexCount).map(([first, second]) => Math.hypot(...difference(worldVertex(geometry, worldMatrix, first), worldVertex(geometry, worldMatrix, second))));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  return {
    kind: 'edge', unit: 'm', length: rounded(total), ...(query.edges === undefined ? {} : { lengths: lengths.map(rounded) }),
    ...withUnit(query.unit, 1, { length: total }),
  };
}

function triangleArea(geometry, worldMatrix, triangle) {
  const [first, second, third] = [0, 1, 2].map(corner => worldVertex(geometry, worldMatrix, geometry.indices[triangle * 3 + corner]));
  return Math.hypot(...cross(difference(second, first), difference(third, first))) / 2;
}

function faceList(faces, triangleCount) {
  if (!Array.isArray(faces) || faces.length === 0 || faces.length > MAXIMUM_FACES) {
    throw invalidField('measure.faces', Array.isArray(faces) ? `${faces.length} faces` : faces, `a list of 1 to ${MAXIMUM_FACES} triangle numbers, such as [0, 1]; leave faces out to measure the whole node`);
  }
  faces.forEach((face, index) => {
    if (!Number.isInteger(face) || face < 0 || face >= triangleCount) {
      throw invalidField(`measure.faces[${index}]`, face, `a triangle number, a whole number from 0 to ${triangleCount - 1} (this node has ${triangleCount} triangles)`);
    }
  });
  return faces;
}

// Room areas of a floorPlan node: the plan is flat in x and z, so the world area of a room is its plan area times the
// area scale of the x and z columns of the node pose.
function roomAreas(planRooms, worldMatrix) {
  const planScale = Math.hypot(...cross([worldMatrix[0], worldMatrix[1], worldMatrix[2]], [worldMatrix[8], worldMatrix[9], worldMatrix[10]]));
  return planRooms.map((planArea, index) => ({ room: index, area: planArea * planScale }));
}

export function areaAnswer({ geometry, worldMatrix }, query, planRoomAreas) {
  const triangleCount = geometry.indices.length / 3;
  const triangles = query.faces === undefined ? Array.from({ length: triangleCount }, (_, triangle) => triangle) : faceList(query.faces, triangleCount);
  const area = triangles.reduce((sum, triangle) => sum + triangleArea(geometry, worldMatrix, triangle), 0);
  const rooms = query.faces === undefined && planRoomAreas ? roomAreas(planRoomAreas, worldMatrix) : undefined;
  return {
    kind: 'area', unit: 'm2', area: rounded(area), faces: triangles.length,
    ...(rooms ? { rooms: rooms.map(({ room, area: roomArea }) => ({ room, area: rounded(roomArea), ...withUnit(query.unit, 2, { area: roomArea }) })) } : {}),
    ...withUnit(query.unit, 2, { area }),
  };
}

// A mesh is closed when every edge, matched by position so split vertices of a hard edge still meet, is used once each way.
function openEdgeCount(geometry) {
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
