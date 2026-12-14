import { MeshBuilder } from './mesh-stack.js';
import { referenceNormals, blendReference, triangleShape, judgeFace, foldsTooSharply, MAX_VALENCE } from './sculpt-detail-shape.js';
import { normalizeSymmetry, expandSymmetryStrokes } from './sculpt-strokes.js';

// Dynamic detail as an entry of a sculpt edit's `strokes` list, next to the whole-mesh filters:
//   { filter: 'detail', center: [x, y, z], radius, size, collapse }
// Near the centre (edge midpoint within `radius`) edges longer than SPLIT_RATIO * size are split at their midpoint and, with
// `collapse: true`, edges shorter than COLLAPSE_RATIO * size are collapsed first. Polygon faces are cut into triangles
// (a fan from the first corner) when the entry changes the mesh; a mesh it leaves alone comes back as it was.
// A collapse merges one end of the edge into the other and the survivor stays where it was, so the surface is not pulled
// in. It is refused when a vertex is on a border, a seam or under a mask and would have to move, when the two faces of the
// edge are not the only shared neighbours, when a face around the survivor would end thin, small, turned from the input
// surface or folded against a neighbour, when it would pile faces onto a pole, or when an edge would grow past the split
// length (rules and limits in sculpt-detail-shape.js). Seam vertices take no part in a collapse. A split point blends the
// two it came from, and so do its attributes.

export const DETAIL_FILTER = 'detail';
export const SPLIT_RATIO = 4 / 3;
export const COLLAPSE_RATIO = 4 / 5;
export const MAX_DETAIL_FACES = 40_000;
export const MAX_DETAIL_OPERATIONS = 4096;
const MAX_SPLIT_PASSES = 4;
const VERTEX_KEY_SPAN = 4194304;
const ENTRY_KEYS = Object.freeze(['filter', 'center', 'radius', 'size', 'collapse']);

export function isDetailEntry(entry) {
  return entry !== null && typeof entry === 'object' && entry.filter === DETAIL_FILTER;
}

function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** The entry with defaults filled in, or an error from `report(field, value, expected)` that says what to pass. */
export function normalizeDetailEntry(entry, report) {
  for (const key of Object.keys(entry).filter(name => entry[name] !== undefined)) {
    if (!ENTRY_KEYS.includes(key)) throw report(key, entry[key], `one of ${ENTRY_KEYS.join(', ')} for detail; remove "${key.slice(0, 32)}"`);
  }
  const { center, radius, size } = entry;
  if (!Array.isArray(center) || center.length !== 3 || !center.every(Number.isFinite)) {
    throw report('center', center, 'an array of three numbers, such as [0, 1, 0]');
  }
  if (!positiveNumber(radius)) throw report('radius', radius, 'a number above 0, such as 0.5');
  if (!positiveNumber(size)) throw report('size', size, `a target edge length above 0, such as 0.1 (edges over ${SPLIT_RATIO.toFixed(2)} times it split)`);
  if (entry.collapse !== undefined && typeof entry.collapse !== 'boolean') throw report('collapse', entry.collapse, 'true or false');
  return { filter: DETAIL_FILTER, center: [...center], radius, size, collapse: entry.collapse === true };
}

// ---- working mesh -------------------------------------------------------------------------------------------------

function positionKey(positions, first, second) {
  const point = vertex => `${positions[vertex * 3]},${positions[vertex * 3 + 1]},${positions[vertex * 3 + 2]}`;
  const [low, high] = [point(first), point(second)].sort();
  return `${low}|${high}`;
}

function edgeKey(first, second) {
  return first < second ? first * VERTEX_KEY_SPAN + second : second * VERTEX_KEY_SPAN + first;
}

function mixSources(first, second) {
  const merged = new Map();
  for (const [source, weight] of first) merged.set(source, (merged.get(source) ?? 0) + weight * 0.5);
  for (const [source, weight] of second) merged.set(source, (merged.get(source) ?? 0) + weight * 0.5);
  return [...merged.entries()];
}

function carrySource(weights) {
  return weights.length === 1 ? weights[0][0] : { weights };
}

function subtract(first, second) {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

function cross(first, second) {
  return [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
}

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

class DetailMesh {
  constructor(mesh) {
    this.source = mesh;
    this.points = [];
    this.pointSources = [];
    this.masks = [];
    const mask = mesh.attributes.point.mask?.size === 1 ? mesh.attributes.point.mask.data : null;
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      this.points.push([mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]]);
      this.pointSources.push([[vertex, 1]]);
      this.masks.push(mask ? mask[vertex] : 0);
    }
    this.tris = [];
    this.aroundVertex = Array.from({ length: mesh.vertexCount }, () => new Set());
    this.aroundEdge = new Map();
    this.aliveCount = 0;
    this.triangulate();
    this.seamKeys = this.findSeamKeys();
    this.references = referenceNormals(this.points, this.tris.map(triangle => triangle.vertices));
    this.heldVertices = this.findHeldVertices();
  }

  triangulate() {
    const { faceOffsets, cornerVertices, cornerEdges } = this.source;
    for (let face = 0; face < this.source.faceCount; face++) {
      const start = faceOffsets[face];
      const count = faceOffsets[face + 1] - start;
      for (let step = 1; step + 1 < count; step++) {
        const corners = [start, start + step, start + step + 1];
        this.addTriangle({
          vertices: corners.map(corner => cornerVertices[corner]),
          corners: corners.map(corner => [[corner, 1]]),
          edges: [step === 1 ? cornerEdges[start] : -1, cornerEdges[start + step], step + 2 === count ? cornerEdges[start + step + 1] : -1],
          face,
        });
      }
    }
  }

  addTriangle(triangle) {
    const index = this.tris.length;
    triangle.alive = true;
    this.tris.push(triangle);
    this.aliveCount++;
    for (let corner = 0; corner < 3; corner++) {
      const vertex = triangle.vertices[corner];
      this.aroundVertex[vertex].add(index);
      const key = edgeKey(vertex, triangle.vertices[(corner + 1) % 3]);
      if (!this.aroundEdge.has(key)) this.aroundEdge.set(key, []);
      this.aroundEdge.get(key).push(index);
    }
    return index;
  }

  removeTriangle(index) {
    const triangle = this.tris[index];
    triangle.alive = false;
    this.aliveCount--;
    for (let corner = 0; corner < 3; corner++) {
      const vertex = triangle.vertices[corner];
      this.aroundVertex[vertex].delete(index);
      const key = edgeKey(vertex, triangle.vertices[(corner + 1) % 3]);
      const list = this.aroundEdge.get(key).filter(other => other !== index);
      if (list.length === 0) this.aroundEdge.delete(key);
      else this.aroundEdge.set(key, list);
    }
  }

  trianglesOnEdge(first, second) {
    return this.aroundEdge.get(edgeKey(first, second)) ?? [];
  }

  edgeLength(first, second) {
    return Math.hypot(...subtract(this.points[first], this.points[second]));
  }

  /** Border edges whose two end positions match another border edge are the two sides of a seam: a split would crack it. */
  findSeamKeys() {
    const counts = new Map();
    for (const [key, list] of this.aroundEdge) {
      if (list.length !== 1) continue;
      const first = Math.floor(key / VERTEX_KEY_SPAN);
      const positionPair = positionKey(this.source.positions, first, key - first * VERTEX_KEY_SPAN);
      counts.set(positionPair, (counts.get(positionPair) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, count]) => count > 1).map(([pair]) => pair));
  }

  /** Border vertices that share their position with another vertex: the two sides of a seam. They stay put and take no neighbour. */
  findHeldVertices() {
    const groups = new Map();
    for (let vertex = 0; vertex < this.source.vertexCount; vertex++) {
      const key = this.points[vertex].join(',');
      groups.set(key, [...(groups.get(key) ?? []), vertex]);
    }
    const held = new Set();
    for (const group of groups.values()) {
      if (group.length > 1) group.filter(vertex => this.isBorderVertex(vertex)).forEach(vertex => held.add(vertex));
    }
    return held;
  }

  isSeamEdge(first, second) {
    if (this.trianglesOnEdge(first, second).length !== 1) return false;
    if (first >= this.source.vertexCount || second >= this.source.vertexCount) return false;
    return this.seamKeys.has(positionKey(this.source.positions, first, second));
  }

  isBorderVertex(vertex) {
    for (const index of this.aroundVertex[vertex]) {
      const { vertices } = this.tris[index];
      for (let corner = 0; corner < 3; corner++) {
        const [from, to] = [vertices[corner], vertices[(corner + 1) % 3]];
        if ((from === vertex || to === vertex) && this.trianglesOnEdge(from, to).length === 1) return true;
      }
    }
    return false;
  }

  isPinned(vertex) {
    return this.masks[vertex] > 0 || this.isBorderVertex(vertex);
  }

  neighbours(vertex) {
    const found = new Set();
    for (const index of this.aroundVertex[vertex]) {
      for (const other of this.tris[index].vertices) if (other !== vertex) found.add(other);
    }
    return found;
  }

  // ---- split -----------------------------------------------------------------------------------------------------

  split(first, second) {
    const middle = this.points.length;
    this.points.push(this.points[first].map((value, axis) => (value + this.points[second][axis]) * 0.5));
    this.pointSources.push(mixSources(this.pointSources[first], this.pointSources[second]));
    this.masks.push((this.masks[first] + this.masks[second]) * 0.5);
    this.references.push(blendReference(this.references[first], this.references[second]));
    this.aroundVertex.push(new Set());
    for (const index of [...this.trianglesOnEdge(first, second)]) this.splitTriangle(index, first, second, middle);
  }

  splitTriangle(index, first, second, middle) {
    const { vertices, corners, edges, face } = this.tris[index];
    let at = 0;
    while (!(vertices[at] === first && vertices[(at + 1) % 3] === second) && !(vertices[at] === second && vertices[(at + 1) % 3] === first)) at++;
    const [next, last] = [(at + 1) % 3, (at + 2) % 3];
    const blended = mixSources(corners[at], corners[next]);
    this.removeTriangle(index);
    this.addTriangle({
      vertices: [vertices[at], middle, vertices[last]],
      corners: [corners[at], blended, corners[last]],
      edges: [edges[at], -1, edges[last]],
      face,
    });
    this.addTriangle({
      vertices: [middle, vertices[next], vertices[last]],
      corners: [blended, corners[next], corners[last]],
      edges: [edges[at], edges[next], -1],
      face,
    });
  }

  // ---- collapse --------------------------------------------------------------------------------------------------

  /** The collapse of this edge as { keep, remove, pair }, or null when it is refused. Nothing changes. */
  planCollapse(first, second, splitLength) {
    const pair = this.trianglesOnEdge(first, second);
    if (pair.length !== 2 || this.aliveCount <= 4) return null;
    if (this.heldVertices.has(first) || this.heldVertices.has(second)) return null;
    const pinned = [this.isPinned(first), this.isPinned(second)];
    if (pinned[0] && pinned[1]) return null;
    const opposite = pair.map(index => this.tris[index].vertices.find(vertex => vertex !== first && vertex !== second));
    if (opposite[0] === opposite[1] || !this.hasOnlyShared(first, second, opposite)) return null;
    const keeps = pinned[0] ? [first] : pinned[1] ? [second] : [first, second];
    let best = null;
    for (const keep of keeps) {
      const remove = keep === first ? second : first;
      const quality = this.collapseQuality(keep, remove, pair, splitLength);
      if (quality !== null && (best === null || quality > best.quality)) best = { keep, remove, pair, quality };
    }
    return best;
  }

  hasOnlyShared(first, second, opposite) {
    const near = this.neighbours(second);
    for (const vertex of this.neighbours(first)) {
      if (vertex !== second && near.has(vertex) && !opposite.includes(vertex)) return false;
    }
    return true;
  }

  /**
   * The worst face quality around `keep` once `remove` is merged into it (it stays where it is, so the surface is not
   * pulled off), or null when a rule of sculpt-detail-shape.js fails, an edge from `keep` grows past the split length,
   * or `keep` would end with more faces than the cap allows.
   */
  collapseQuality(keep, remove, pair, splitLength) {
    const faceCount = this.aroundVertex[keep].size + this.aroundVertex[remove].size - 4;
    if (faceCount > Math.max(MAX_VALENCE, this.aroundVertex[keep].size, this.aroundVertex[remove].size)) return null;
    const ring = new Map();
    for (const index of [...this.aroundVertex[keep], ...this.aroundVertex[remove]]) {
      if (!pair.includes(index) && !ring.has(index)) ring.set(index, this.tris[index].vertices.map(vertex => (vertex === remove ? keep : vertex)));
    }
    const size = splitLength / SPLIT_RATIO;
    const shapes = new Map();
    let worst = Infinity;
    for (const [index, vertices] of ring) {
      for (const other of vertices) {
        if (other !== keep && this.edgeLength(other, keep) > splitLength) return null;
      }
      const shape = triangleShape(...vertices.map(vertex => this.points[vertex]));
      const quality = judgeFace(shape, vertices.map(vertex => this.references[vertex]), size);
      if (quality === null) return null;
      shapes.set(index, shape);
      worst = Math.min(worst, quality);
    }
    return this.foldsAround(ring, shapes, pair) ? null : worst;
  }

  /** Does any face of the merged ring fold against a neighbour past the limit? */
  foldsAround(ring, shapes, pair) {
    const byEdge = new Map();
    for (const [index, vertices] of ring) {
      for (let corner = 0; corner < 3; corner++) {
        const key = edgeKey(vertices[corner], vertices[(corner + 1) % 3]);
        byEdge.set(key, [...(byEdge.get(key) ?? []), index]);
      }
    }
    for (const [key, indices] of byEdge) {
      const first = Math.floor(key / VERTEX_KEY_SPAN);
      const outside = this.trianglesOnEdge(first, key - first * VERTEX_KEY_SPAN).filter(index => !ring.has(index) && !pair.includes(index));
      const neighbours = [...indices.map(index => shapes.get(index)), ...outside.map(index => this.shapeOf(index))];
      for (let left = 0; left < indices.length; left++) {
        for (let right = left + 1; right < neighbours.length; right++) {
          if (foldsTooSharply(neighbours[left], neighbours[right])) return true;
        }
      }
    }
    return false;
  }

  shapeOf(index) {
    return triangleShape(...this.tris[index].vertices.map(vertex => this.points[vertex]));
  }

  collapse({ keep, remove, pair }) {
    const shared = pair.map(index => this.tris[index]);
    const representative = shared[0].corners[shared[0].vertices.indexOf(keep)];
    const around = [...this.aroundVertex[remove]].filter(index => !pair.includes(index));
    for (const index of pair) this.removeTriangle(index);
    const rebuilt = around.map(index => this.tris[index]);
    for (const index of around) this.removeTriangle(index);
    for (const triangle of rebuilt) {
      this.addTriangle({ ...triangle, vertices: triangle.vertices.map(vertex => (vertex === remove ? keep : vertex)) });
    }
    for (const index of this.aroundVertex[keep]) {
      const triangle = this.tris[index];
      triangle.corners[triangle.vertices.indexOf(keep)] = representative;
    }
  }

  // ---- build -----------------------------------------------------------------------------------------------------

  build() {
    const builder = new MeshBuilder(this.source);
    const remap = new Map();
    const used = [...new Set(this.tris.filter(triangle => triangle.alive).flatMap(triangle => triangle.vertices))].sort((first, second) => first - second);
    for (const vertex of used) {
      const [x, y, z] = this.points[vertex];
      remap.set(vertex, builder.addVertex(x, y, z, carrySource(this.pointSources[vertex])));
    }
    for (const triangle of this.tris) {
      if (!triangle.alive) continue;
      builder.addFace(triangle.vertices.map(vertex => remap.get(vertex)), {
        sourceFace: triangle.face,
        sourceCorners: triangle.corners.map(carrySource),
        sourceEdges: triangle.edges,
      });
    }
    return builder.build();
  }
}

// ---- one entry ----------------------------------------------------------------------------------------------------

function nearEdges(working, entry, wanted) {
  const found = [];
  for (const [key, list] of working.aroundEdge) {
    const first = Math.floor(key / VERTEX_KEY_SPAN);
    const second = key - first * VERTEX_KEY_SPAN;
    const length = working.edgeLength(first, second);
    if (!wanted(length, first, second, list)) continue;
    const middle = working.points[first].map((value, axis) => (value + working.points[second][axis]) * 0.5);
    if (Math.hypot(...subtract(middle, entry.center)) > entry.radius) continue;
    found.push({ first, second, length, key });
  }
  return found;
}

function collapsePass(working, entry, budget, tally) {
  const splitLength = entry.size * SPLIT_RATIO;
  const shortLength = entry.size * COLLAPSE_RATIO;
  const candidates = nearEdges(working, entry, length => length < shortLength);
  candidates.sort((a, b) => a.length - b.length || a.key - b.key);
  for (const candidate of candidates) {
    if (tally.operations >= budget) {
      tally.limited = true;
      return;
    }
    const current = working.trianglesOnEdge(candidate.first, candidate.second);
    if (current.length === 0 || working.edgeLength(candidate.first, candidate.second) >= shortLength) continue;
    const plan = working.planCollapse(candidate.first, candidate.second, splitLength);
    if (!plan) {
      tally.refusedCollapses++;
      continue;
    }
    working.collapse(plan);
    tally.collapsedEdges++;
    tally.operations++;
  }
}

function splitPass(working, entry, budget, tally) {
  const splitLength = entry.size * SPLIT_RATIO;
  const candidates = nearEdges(working, entry, length => length > splitLength);
  candidates.sort((a, b) => b.length - a.length || a.key - b.key);
  for (const candidate of candidates) {
    const sides = working.trianglesOnEdge(candidate.first, candidate.second).length;
    if (sides === 0 || working.edgeLength(candidate.first, candidate.second) <= splitLength) continue;
    if (working.isSeamEdge(candidate.first, candidate.second)) continue;
    if (tally.operations >= budget || working.aliveCount + sides > MAX_DETAIL_FACES) {
      tally.limited = true;
      return 0;
    }
    working.split(candidate.first, candidate.second);
    tally.splitEdges++;
    tally.operations++;
  }
  return candidates.length;
}

function runEntry(working, entry, tally) {
  if (entry.collapse) collapsePass(working, entry, MAX_DETAIL_OPERATIONS, tally);
  for (let pass = 0; pass < MAX_SPLIT_PASSES && !tally.limited; pass++) {
    const before = tally.splitEdges;
    splitPass(working, entry, MAX_DETAIL_OPERATIONS, tally);
    if (tally.splitEdges === before) break;
  }
}

function checkMeshBounds(mesh) {
  if (mesh.faceCount > MAX_DETAIL_FACES) {
    throw new RangeError(`Dynamic detail handles meshes up to ${MAX_DETAIL_FACES} faces and this mesh has ${mesh.faceCount}; run decimate or retopo first, or pass a coarser mesh.`);
  }
}

function reportAsTypeError(field, value, expected) {
  const shown = typeof value === 'number' ? String(value) : JSON.stringify(value)?.slice(0, 40);
  return new TypeError(`Sculpt detail ${field} must be ${expected}; got ${shown}.`);
}

/**
 * Split long edges and, with `collapse`, collapse short ones near `center` within `radius`.
 * Returns { mesh, splitEdges, collapsedEdges, refusedCollapses, limited }; `limited` is true when the
 * face or operation cap stopped the work early.
 */
export function dynamicDetailMesh(mesh, entries) {
  checkMeshBounds(mesh);
  const prepared = (Array.isArray(entries) ? entries : [entries]).map(entry => normalizeDetailEntry(entry, reportAsTypeError));
  const working = new DetailMesh(mesh);
  const tally = { splitEdges: 0, collapsedEdges: 0, refusedCollapses: 0, operations: 0, limited: false };
  for (const entry of prepared) {
    tally.operations = 0;
    runEntry(working, entry, tally);
  }
  const changed = tally.splitEdges + tally.collapsedEdges > 0;
  const { operations: _operations, ...counts } = tally;
  return { mesh: changed ? working.build() : mesh, ...counts };
}

// A recipe fills in { all: true } when no rule is given; only a rule that picks some faces conflicts with a topology change.
function selectsPartOfMesh(select) {
  if (!select) return false;
  return !(select.all === true && Object.keys(select).length === 1);
}

function limitError(outcome) {
  return new RangeError(`Dynamic detail stopped after ${outcome.splitEdges} splits and ${outcome.collapsedEdges} collapses at the limit of ${MAX_DETAIL_OPERATIONS} operations per entry or ${MAX_DETAIL_FACES} faces; pass a larger size or a smaller radius.`);
}

/** A sculpt edit with detail entries: the brush strokes between them run as separate sculpt edits on the mesh as it then is. */
export function sculptWithDetail(mesh, edit, sculptSegment) {
  if (selectsPartOfMesh(edit.select)) throw new TypeError('A detail entry changes the faces, so a sculpt edit with "select" cannot hold one. Put the detail entry in its own sculpt edit without select.');
  if (edit.radial) throw new TypeError('A detail entry cannot be combined with radial. Put the detail entry in its own sculpt edit.');
  if (edit.strokes.some(entry => entry?.filter === 'hide' || entry?.filter === 'show_all')) {
    throw new TypeError('A detail entry changes the faces, so it cannot share a sculpt edit with hide or show_all. Put the detail entry in its own sculpt edit.');
  }
  const symmetry = normalizeSymmetry(edit.symmetry);
  let current = mesh;
  let movedVertices = 0;
  let segment = [];
  const flush = () => {
    if (segment.length === 0) return;
    const outcome = sculptSegment(current, { strokes: segment, symmetry: edit.symmetry });
    current = outcome.mesh;
    movedVertices += outcome.movedVertices;
    segment = [];
  };
  for (const entry of edit.strokes) {
    if (!isDetailEntry(entry)) {
      segment.push(entry);
      continue;
    }
    flush();
    const mirrored = expandSymmetryStrokes([normalizeDetailEntry(entry, reportAsTypeError)], symmetry);
    const outcome = dynamicDetailMesh(current, mirrored);
    current = outcome.mesh;
    if (outcome.limited) throw limitError(outcome);
  }
  flush();
  return { mesh: current, movedVertices };
}
