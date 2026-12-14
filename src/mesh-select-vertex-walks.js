import { allEdgeLoops, edgeRing } from './mesh-select-topology.js';

// The vertex rules `loop` and `ring` (mesh-select-rules.js registers them). The inner vertex rule names the seed: every edge
// whose two ends are both selected is a seed edge, and the walk is the edge loop or edge ring of mesh-select-topology.js,
// so poles, triangles and borders stop it the same way. The result is every vertex of the walked edges.

export const MAX_VERTEX_WALK_SEEDS = 256;

function walkError(name, message) {
  return new TypeError(`Selection rule ${name}: ${message}`);
}

function seedEdges(mesh, inner, name) {
  const seeds = [];
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    if (inner[mesh.edgeVertices[edge * 2]] && inner[mesh.edgeVertices[edge * 2 + 1]]) seeds.push(edge);
  }
  if (seeds.length === 0) {
    throw walkError(name, 'the inner rule must select two vertices that share an edge, and it selects no edge of this mesh; pass for example {"vertices":[5,6]}.');
  }
  return seeds;
}

function verticesOfEdges(mesh, edges) {
  const mask = new Uint8Array(mesh.vertexCount);
  for (const edge of edges) {
    mask[mesh.edgeVertices[edge * 2]] = 1;
    mask[mesh.edgeVertices[edge * 2 + 1]] = 1;
  }
  return mask;
}

/** The vertices of every edge loop that runs through a seed edge. */
export function vertexLoopMask(mesh, inner, node) {
  assertOnlyKey('loop', node);
  const wanted = new Set(seedEdges(mesh, inner, 'loop'));
  const walked = [];
  for (const loop of allEdgeLoops(mesh)) {
    if (!loop.some(edge => wanted.has(edge))) continue;
    for (const edge of loop) walked.push(edge);
  }
  return verticesOfEdges(mesh, walked);
}

/** The vertices of every edge ring that runs through a seed edge. */
export function vertexRingMask(mesh, inner, node) {
  assertOnlyKey('ring', node);
  const seeds = seedEdges(mesh, inner, 'ring');
  const covered = new Set();
  let traced = 0;
  for (const seed of seeds) {
    if (covered.has(seed)) continue;
    traced += 1;
    if (traced > MAX_VERTEX_WALK_SEEDS) {
      throw walkError('ring', `the seed vertices lie on more than ${MAX_VERTEX_WALK_SEEDS} different rings; pass fewer seed vertices, for example the two ends of one edge.`);
    }
    for (const edge of edgeRing(mesh, seed)) covered.add(edge);
  }
  return verticesOfEdges(mesh, covered);
}

function assertOnlyKey(name, node) {
  const extra = Object.keys(node).filter(key => key !== name);
  if (extra.length) throw walkError(name, `unknown fields ${extra.join(', ')}; this rule takes ${name}.`);
}
