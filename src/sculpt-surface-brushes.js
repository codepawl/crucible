import { createMeshData } from './mesh-data.js';
import { FALLOFF_TYPES, falloffWeight, finite, sampleAreaFrame } from './sculpt-strokes.js';
import { registerSurfaceBrushes, SURFACE_BRUSH_TYPES } from './sculpt-brush-hooks.js';

// Three sculpt brushes that the sculpt mesh edit loads on demand (the mesh entry imports this file):
//   clayThumb  pushes material along the drag `delta` while pressing it flat against the brush plane.
//   boundary   moves the open border of a mesh (edges with one face) near the brush. `bend` lifts the rim along its
//              normal, `expand` pushes it outward in the surface. The move fades with the brush falloff and with the
//              number of edges between a vertex and the border, so the border drags its neighbours along a short way.
//   color      mixes the corner colors of the vertices under the brush toward `color`, stored in the same `color`
//              corner attribute that the vertex_color edit writes, so it renders and exports the same way.
// Each follows the shared stroke rules: falloff, the sculpt mask, `select`, `symmetry` and `radial`.

export const BOUNDARY_MODES = Object.freeze(['bend', 'expand']);
// A vertex this many edges from the border or further stays where it is.
export const BOUNDARY_REACH = 3;
const COLOR_ATTRIBUTE = 'color';
const COMMON_FIELDS = ['type', 'center', 'radius', 'strength', 'falloff'];
const EXTRA_FIELDS = { clayThumb: ['delta'], boundary: ['mode'], color: ['color'] };
const STRENGTH_RANGES = { clayThumb: [0, 1], boundary: [-1, 1], color: [0, 1] };
const EXAMPLES = {
  clayThumb: '{ "type": "clayThumb", "center": [0, 0, 0], "radius": 0.5, "strength": 0.6, "delta": [0.2, 0, 0] }',
  boundary: '{ "type": "boundary", "center": [1, 0, 0], "radius": 0.5, "strength": 0.2, "mode": "bend" }',
  color: '{ "type": "color", "center": [0, 0, 0], "radius": 0.5, "strength": 0.8, "color": [1, 0.2, 0] }',
};

function isFloat32(value) {
  return typeof value === 'number' && Number.isFinite(value) && Number.isFinite(Math.fround(value));
}

function readVector(value, report, field, hint, range) {
  const isList = Array.isArray(value) || ArrayBuffer.isView(value);
  const numbers = isList && value.length === 3 ? Array.from(value) : null;
  const inRange = numbers && numbers.every(entry => isFloat32(entry) && (!range || (entry >= range[0] && entry <= range[1])));
  if (!inRange) throw report(field, value, hint);
  return numbers;
}

/**
 * The stroke with its defaults filled in. `report(field, value, expected)` returns the error to throw, so the recipe
 * check and the library call share one set of rules and each words the error its own way.
 */
function prepareSurfaceStroke(stroke, report) {
  const allowed = [...COMMON_FIELDS, ...EXTRA_FIELDS[stroke.type]];
  for (const key of Object.keys(stroke)) {
    if (!allowed.includes(key)) throw report(key.slice(0, 32), stroke[key], `one of ${allowed.join(', ')}; remove "${key.slice(0, 32)}"`);
  }
  const example = EXAMPLES[stroke.type];
  const [minimum, maximum] = STRENGTH_RANGES[stroke.type];
  const prepared = {
    type: stroke.type,
    center: readVector(stroke.center, report, 'center', `three finite numbers, such as ${example}`),
    radius: stroke.radius,
    strength: stroke.strength,
    falloff: stroke.falloff ?? 'smooth',
  };
  if (!isFloat32(prepared.radius) || Math.fround(prepared.radius) <= 0) throw report('radius', stroke.radius, `a positive number, such as ${example}`);
  if (!isFloat32(prepared.strength) || prepared.strength < minimum || prepared.strength > maximum) {
    throw report('strength', stroke.strength, `a number from ${minimum} to ${maximum} for a ${stroke.type} stroke, such as ${example}`);
  }
  if (!FALLOFF_TYPES.includes(prepared.falloff)) throw report('falloff', stroke.falloff, `one of ${FALLOFF_TYPES.join(', ')}`);
  if (stroke.type === 'clayThumb') {
    prepared.delta = readVector(stroke.delta, report, 'delta', `the drag as three finite numbers that are not all zero, such as ${example}`);
    if (prepared.delta.every(component => component === 0)) throw report('delta', stroke.delta, `a drag that is not zero, such as ${example}`);
  } else if (stroke.type === 'boundary') {
    prepared.mode = stroke.mode ?? 'bend';
    if (!BOUNDARY_MODES.includes(prepared.mode)) throw report('mode', stroke.mode, `one of ${BOUNDARY_MODES.join(', ')}`);
  } else {
    prepared.color = readVector(stroke.color, report, 'color', `three numbers from 0 to 1 (red, green, blue), such as ${example}`, [0, 1]);
  }
  return prepared;
}

const asTypeError = (field, value, expected) => new TypeError(`Sculpt ${field} must be ${expected}; got ${JSON.stringify(value)?.slice(0, 40)}.`);

function collectHits(groups, stroke) {
  const hits = [];
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    const distance = Math.hypot(group.point[0] - stroke.center[0], group.point[1] - stroke.center[1], group.point[2] - stroke.center[2]);
    if (distance >= stroke.radius) continue;
    const falloff = falloffWeight(stroke.falloff, distance / stroke.radius);
    if (falloff !== 0) hits.push({ group, index, falloff, distance });
  }
  return hits;
}

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function unmaskedShare(group) {
  return 1 - (group.mask ?? 0);
}

function applyClayThumb(groups, stroke) {
  const hits = collectHits(groups, stroke);
  const frame = sampleAreaFrame(hits);
  if (!frame) return;
  const alongNormal = dot(stroke.delta, frame.normal);
  const push = stroke.delta.map((component, axis) => component - frame.normal[axis] * alongNormal);
  for (const { group, falloff } of hits) {
    const weight = stroke.strength * falloff * unmaskedShare(group);
    const height = dot([group.point[0] - frame.center[0], group.point[1] - frame.center[1], group.point[2] - frame.center[2]], frame.normal);
    for (let axis = 0; axis < 3; axis++) group.point[axis] += push[axis] * weight - frame.normal[axis] * height * weight;
  }
}

// Edges, the border edges with the face each one belongs to, and the neighbours of every vertex: topology never changes during a sculpt.
function buildTopology(mesh) {
  const neighbours = Array.from({ length: mesh.vertexCount }, () => []);
  const edgeCount = mesh.edgeVertices.length / 2;
  for (let edge = 0; edge < edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    neighbours[first].push(second);
    neighbours[second].push(first);
  }
  const faceOfEdge = new Int32Array(edgeCount).fill(-1);
  const faceCountOfEdge = new Uint32Array(edgeCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      faceOfEdge[mesh.cornerEdges[corner]] = face;
      faceCountOfEdge[mesh.cornerEdges[corner]]++;
    }
  }
  const borderEdges = [];
  for (let edge = 0; edge < edgeCount; edge++) {
    if (faceCountOfEdge[edge] === 1) borderEdges.push({ first: mesh.edgeVertices[edge * 2], second: mesh.edgeVertices[edge * 2 + 1], face: faceOfEdge[edge] });
  }
  return { neighbours, borderEdges };
}

function faceCentre(mesh, groups, face) {
  const centre = [0, 0, 0];
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  for (let corner = start; corner < end; corner++) {
    const point = groups[mesh.cornerVertices[corner]].point;
    for (let axis = 0; axis < 3; axis++) centre[axis] += point[axis] / (end - start);
  }
  return centre;
}

// Per border vertex, the unit direction in the surface that points away from its faces (zero when the edges cancel).
function outwardDirections(mesh, groups, borderEdges, wanted) {
  const sums = new Map();
  for (const { first, second, face } of borderEdges) {
    if (!wanted.has(first) && !wanted.has(second)) continue;
    const edge = groups[second].point.map((value, axis) => value - groups[first].point[axis]);
    const edgeLengthSquared = dot(edge, edge);
    if (edgeLengthSquared === 0) continue;
    const centre = faceCentre(mesh, groups, face);
    const away = groups[first].point.map((value, axis) => (value + groups[second].point[axis]) / 2 - centre[axis]);
    const along = dot(away, edge) / edgeLengthSquared;
    const outward = away.map((value, axis) => value - edge[axis] * along);
    const length = Math.hypot(...outward);
    if (length === 0) continue;
    for (const vertex of [first, second]) {
      const sum = sums.get(vertex) ?? [0, 0, 0];
      for (let axis = 0; axis < 3; axis++) sum[axis] += outward[axis] / length;
      sums.set(vertex, sum);
    }
  }
  const directions = new Map();
  for (const [vertex, sum] of sums) {
    const length = Math.hypot(...sum);
    directions.set(vertex, length > 1e-9 ? sum.map(value => value / length) : [0, 0, 0]);
  }
  return directions;
}

// Edges from the nearest border vertex under the brush, and which border vertex's direction each vertex follows. Seeds go in vertex order.
function ringsFromBorder(topology, seeds, directions) {
  const rings = new Map();
  const followed = new Map();
  let frontier = [...seeds].sort((first, second) => first - second);
  frontier.forEach(vertex => { rings.set(vertex, 0); followed.set(vertex, directions.get(vertex) ?? [0, 0, 0]); });
  for (let ring = 1; ring <= BOUNDARY_REACH; ring++) {
    const next = [];
    for (const vertex of frontier) {
      for (const neighbour of topology.neighbours[vertex]) {
        if (rings.has(neighbour)) continue;
        rings.set(neighbour, ring);
        followed.set(neighbour, followed.get(vertex));
        next.push(neighbour);
      }
    }
    frontier = next;
  }
  return { rings, followed };
}

function applyBoundary(mesh, groups, stroke, topology) {
  const hits = collectHits(groups, stroke);
  const borderVertices = new Set();
  for (const { first, second } of topology.borderEdges) {
    borderVertices.add(first);
    borderVertices.add(second);
  }
  const seeds = hits.filter(({ index }) => borderVertices.has(index)).map(({ index }) => index);
  if (!seeds.length) return;
  const directions = stroke.mode === 'expand' ? outwardDirections(mesh, groups, topology.borderEdges, new Set(seeds)) : new Map();
  const { rings, followed } = ringsFromBorder(topology, seeds, directions);
  const offsets = [];
  for (const { group, index, falloff } of hits) {
    if (!rings.has(index)) continue;
    const reachShare = 1 - rings.get(index) / (BOUNDARY_REACH + 1);
    const direction = stroke.mode === 'expand' ? followed.get(index) : group.normal;
    const weight = stroke.strength * falloff * reachShare * unmaskedShare(group);
    offsets.push({ group, move: direction.map(component => component * weight) });
  }
  for (const { group, move } of offsets) for (let axis = 0; axis < 3; axis++) group.point[axis] += move[axis];
}

function applyColor(mesh, groups, flags, stroke, colors) {
  const hits = collectHits(groups, stroke);
  const shares = new Map();
  for (const { group, index, falloff } of hits) {
    if (flags[index]) shares.set(index, stroke.strength * falloff * unmaskedShare(group));
  }
  if (!shares.size) return;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const share = shares.get(mesh.cornerVertices[corner]);
    if (!share) continue;
    for (let channel = 0; channel < 3; channel++) {
      const slot = corner * 3 + channel;
      colors[slot] += (stroke.color[channel] - colors[slot]) * share;
    }
  }
}

function startingColors(mesh) {
  const existing = mesh.attributes.corner?.[COLOR_ATTRIBUTE];
  return existing?.size === 3 ? Float32Array.from(existing.data) : new Float32Array(mesh.cornerCount * 3).fill(1);
}

/** A run of surface brush strokes over `groups` (the sculpt vertex groups) and the `flags` of the vertices that may change. */
function createRun(mesh, groups, flags) {
  let topology = null;
  let colors = null;
  return {
    apply(stroke) {
      if (stroke.strength === 0) return;
      if (stroke.type === 'clayThumb') applyClayThumb(groups, stroke);
      else if (stroke.type === 'boundary') {
        topology ??= buildTopology(mesh);
        applyBoundary(mesh, groups, stroke, topology);
      } else {
        colors ??= startingColors(mesh);
        applyColor(mesh, groups, flags, stroke, colors);
      }
      for (const { point } of groups) for (const value of point) finite(value, 'Sculpt result');
    },
    /** The mesh with the painted corner colors, or the mesh itself when no color stroke ran. */
    withColors(result) {
      if (!colors) return result;
      const attributes = { ...result.attributes, corner: { ...result.attributes.corner, [COLOR_ATTRIBUTE]: { data: colors, size: 3 } } };
      return createMeshData({
        positions: result.positions, faceOffsets: result.faceOffsets, cornerVertices: result.cornerVertices,
        edgeVertices: result.edgeVertices, cornerEdges: result.cornerEdges, attributes,
      });
    },
  };
}

registerSurfaceBrushes({
  types: SURFACE_BRUSH_TYPES,
  /** The validated stroke for the sculpt edit; `report` is optional and defaults to a TypeError. */
  prepare: (stroke, report = asTypeError) => prepareSurfaceStroke(stroke, report),
  createRun,
});
