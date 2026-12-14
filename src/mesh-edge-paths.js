// Shortest edge paths over a mesh: Dijkstra from a set of end vertices, then walks along the "next vertex toward the end" links
// as an edge selection or as polylines. Library only: no MCP tool, recipe edit or field expression reaches these yet.
import { DistanceHeap } from './sculpt-mask-select.js';
import { edgeLengths } from './field-domains.js';
import { MAX_CURVE_SPLINES, MAX_TOTAL_CURVE_POINTS } from './mesh-to-curve.js';

function fail(name, message) {
  return new TypeError(`${name}: ${message}`);
}

function checkOptionNames(options, allowed, name) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw fail(name, `pass an options object such as { ${allowed[0]}: [0] }.`);
  }
  const unknown = Object.keys(options).filter(key => !allowed.includes(key));
  if (unknown.length) throw fail(name, `does not take ${unknown.join(', ')}. Options: ${allowed.join(', ')}.`);
}

function isBooleanSelection(mesh, selection) {
  if (selection instanceof Uint8Array) return selection.length === mesh.vertexCount;
  return Array.isArray(selection) && selection.length === mesh.vertexCount && selection.every(entry => typeof entry === 'boolean');
}

/** A boolean point selection (booleans or a Uint8Array, one entry per vertex) or a list of vertex indices, as sorted unique indices. */
function vertexList(mesh, selection, optionName, name) {
  const indices = [];
  if (selection instanceof Uint8Array && selection.length !== mesh.vertexCount) {
    throw fail(name, `${optionName} as a Uint8Array is a boolean selection and needs ${mesh.vertexCount} entries, one per vertex; got ${selection.length}. Pass a plain array for vertex indices.`);
  }
  if (isBooleanSelection(mesh, selection)) {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) if (selection[vertex]) indices.push(vertex);
  } else {
    const valid = (Array.isArray(selection) || ArrayBuffer.isView(selection))
      && selection.length <= mesh.vertexCount
      && Array.from(selection).every(vertex => Number.isInteger(vertex) && vertex >= 0 && vertex < mesh.vertexCount);
    if (!valid) {
      throw fail(name, `${optionName} must be vertex indices from 0 to ${mesh.vertexCount - 1} such as [12], or a boolean selection of ${mesh.vertexCount} entries; got ${JSON.stringify(selection)?.slice(0, 80)}.`);
    }
    indices.push(...new Set(selection));
    indices.sort((first, second) => first - second);
  }
  if (indices.length === 0) throw fail(name, `${optionName} selects no vertex; pass at least one index such as [0].`);
  return indices;
}

function resolveEdgeCost(mesh, edgeCost, name) {
  if (edgeCost === undefined) return edgeLengths(mesh);
  const valid = (Array.isArray(edgeCost) || ArrayBuffer.isView(edgeCost)) && edgeCost.length === mesh.edgeCount;
  if (!valid) throw fail(name, `edgeCost must be one number per edge (${mesh.edgeCount} entries); omit it to use the edge lengths.`);
  const costs = Float64Array.from(edgeCost);
  for (let edge = 0; edge < costs.length; edge++) {
    if (!Number.isFinite(costs[edge]) || costs[edge] < 0) {
      throw fail(name, `edgeCost[${edge}] is ${edgeCost[edge]}; every cost must be a finite number of 0 or more.`);
    }
  }
  return costs;
}

/** Edges around each vertex in compact form: offsets into parallel arrays of the edge and the vertex at its other end. */
function vertexEdges(mesh) {
  const offsets = new Uint32Array(mesh.vertexCount + 1);
  for (let end = 0; end < mesh.edgeVertices.length; end++) offsets[mesh.edgeVertices[end] + 1]++;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) offsets[vertex + 1] += offsets[vertex];
  const fill = offsets.slice(0, mesh.vertexCount);
  const edges = new Uint32Array(mesh.edgeVertices.length);
  const others = new Uint32Array(mesh.edgeVertices.length);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    edges[fill[first]] = edge;
    others[fill[first]++] = second;
    edges[fill[second]] = edge;
    others[fill[second]++] = first;
  }
  return { offsets, edges, others };
}

/**
 * For every vertex: `nextVertex`, the neighbour one step closer to the nearest end vertex, and `cost`, the total edge cost
 * to it. An end vertex points to itself with cost 0. A vertex no end vertex can reach points to itself with cost Infinity.
 * Equal costs settle on the lower vertex index, so the result is the same every run.
 */
export function shortestEdgePaths(mesh, options = {}) {
  const name = 'shortestEdgePaths';
  checkOptionNames(options, ['endVertices', 'edgeCost'], name);
  const ends = vertexList(mesh, options.endVertices, 'endVertices', name);
  const costs = resolveEdgeCost(mesh, options.edgeCost, name);
  const { offsets, edges, others } = vertexEdges(mesh);
  const cost = new Float64Array(mesh.vertexCount).fill(Infinity);
  const nextVertex = Uint32Array.from({ length: mesh.vertexCount }, (_, vertex) => vertex);
  const settled = new Uint8Array(mesh.vertexCount);
  const queue = new DistanceHeap();
  for (const end of ends) {
    cost[end] = 0;
    queue.push(0, end);
  }
  while (queue.size > 0) {
    const vertex = queue.pop();
    if (settled[vertex]) continue;
    settled[vertex] = 1;
    for (let slot = offsets[vertex]; slot < offsets[vertex + 1]; slot++) {
      const neighbour = others[slot];
      const candidate = cost[vertex] + costs[edges[slot]];
      if (candidate >= cost[neighbour]) continue;
      cost[neighbour] = candidate;
      nextVertex[neighbour] = vertex;
      queue.push(candidate, neighbour);
    }
  }
  return { nextVertex, cost };
}

function checkNextVertex(mesh, nextVertex, name) {
  const valid = (Array.isArray(nextVertex) || ArrayBuffer.isView(nextVertex)) && nextVertex.length === mesh.vertexCount
    && Array.from(nextVertex).every(vertex => Number.isInteger(vertex) && vertex >= 0 && vertex < mesh.vertexCount);
  if (!valid) {
    throw fail(name, `nextVertex must hold one vertex index per vertex (${mesh.vertexCount} entries from 0 to ${mesh.vertexCount - 1}), such as the nextVertex of shortestEdgePaths.`);
  }
}

function walkSetup(mesh, options, name) {
  checkOptionNames(options, ['startVertices', 'nextVertex', 'edgeCost'], name);
  const starts = vertexList(mesh, options.startVertices, 'startVertices', name);
  checkNextVertex(mesh, options.nextVertex, name);
  const costs = resolveEdgeCost(mesh, options.edgeCost, name);
  return { starts, nextVertex: options.nextVertex, costs, links: vertexEdges(mesh) };
}

/** The edge between two vertices, the cheapest one and the lowest index among equals; -1 when they do not touch. */
function edgeBetween(links, costs, from, to) {
  let best = -1;
  for (let slot = links.offsets[from]; slot < links.offsets[from + 1]; slot++) {
    if (links.others[slot] !== to) continue;
    const edge = links.edges[slot];
    if (best < 0 || costs[edge] < costs[best] || (costs[edge] === costs[best] && edge < best)) best = edge;
  }
  return best;
}

/**
 * One walk from `start` along nextVertex until a vertex points to itself or leads to a vertex already in `visited`.
 * visit(to, edge, alreadyVisited) runs for each step; a step onto a visited vertex still reports its edge, then the walk stops.
 */
function walk(setup, name, start, visited, visit) {
  let vertex = start;
  while (!visited[vertex]) {
    visited[vertex] = 1;
    const next = setup.nextVertex[vertex];
    if (next === vertex) return;
    const edge = edgeBetween(setup.links, setup.costs, vertex, next);
    if (edge < 0) {
      throw fail(name, `nextVertex sends vertex ${vertex} to vertex ${next}, but no edge joins them; every link must follow an edge of the mesh.`);
    }
    visit(next, edge, visited[next] === 1);
    vertex = next;
  }
}

/** 1 for every edge a walk from a start vertex along `nextVertex` crosses, else 0; a cycle in a hand-made nextVertex stops at the first repeated vertex. */
export function edgePathsToSelection(mesh, options = {}) {
  const name = 'edgePathsToSelection';
  const setup = walkSetup(mesh, options, name);
  const selection = new Uint8Array(mesh.edgeCount);
  const visited = new Uint8Array(mesh.vertexCount);
  for (const start of setup.starts) walk(setup, name, start, visited, (to, edge) => { selection[edge] = 1; });
  return selection;
}

/**
 * One polyline spline `{ kind: 'poly', closed: false, points: [[x, y, z], ...] }` per start vertex, the form meshEdgesToSplines
 * returns. A start that is an end vertex or cannot reach one has no edge to walk and gives no spline. A cycle stops before the repeated vertex.
 */
export function edgePathsToCurves(mesh, options = {}) {
  const name = 'edgePathsToCurves';
  const setup = walkSetup(mesh, options, name);
  const splines = [];
  let totalPoints = 0;
  for (const start of setup.starts) {
    const vertices = [start];
    walk(setup, name, start, new Uint8Array(mesh.vertexCount), (to, edge, alreadyVisited) => {
      if (!alreadyVisited) vertices.push(to);
    });
    if (vertices.length < 2) continue;
    totalPoints += vertices.length;
    if (splines.length >= MAX_CURVE_SPLINES || totalPoints > MAX_TOTAL_CURVE_POINTS) {
      throw fail(name, `the walks need more than ${MAX_CURVE_SPLINES} polylines or ${MAX_TOTAL_CURVE_POINTS} points in all; pass fewer startVertices or use edgePathsToSelection.`);
    }
    const points = vertices.map(vertex => [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]]);
    splines.push({ kind: 'poly', closed: false, points });
  }
  return splines;
}
