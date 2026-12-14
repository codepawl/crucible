import { delimitedFaceParts } from './mesh-select-delimited.js';
import { selectLinked } from './mesh-select-topology.js';

// Selection helpers that give edges and vertices the rules faces already have, plus the lasso for all three
// (mesh-select-rules.js registers them). Every helper is deterministic, linear in the mesh and never changes its input.
//
//   edge or vertex rule { "grow": rule, "steps": 1 }     add the elements that share a vertex (edges) or an edge (vertices), repeated
//   edge or vertex rule { "shrink": rule, "steps": 1 }   drop elements next to an unselected one, repeated (undoes "grow")
//   edge or vertex rule { "linked": rule, "delimit": "seam" }   the connected part that holds a selected element, up to named borders
//   any element rule    { "lasso": [[x, y], ...], "matrix": [16 numbers], "frontFacing": false }
//       the elements whose centre (face centre, edge midpoint, vertex) projects inside the polygon

export const MAX_LASSO_POINTS = 256;
export const LASSO_MATRIX_LENGTH = 16;

function ruleError(name, message) {
  return new TypeError(`Selection rule ${name}: ${message}`);
}

function describeValue(value) {
  return JSON.stringify(value) ?? String(value);
}

/** Three numbers per element: the edge midpoints or the vertex positions. */
export function elementCenters(mesh, kind) {
  if (kind === 'vertex') return mesh.positions;
  const centers = new Float64Array(mesh.edgeCount * 3);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    const first = mesh.edgeVertices[edge * 2] * 3;
    const second = mesh.edgeVertices[edge * 2 + 1] * 3;
    for (let axis = 0; axis < 3; axis += 1) centers[edge * 3 + axis] = (mesh.positions[first + axis] + mesh.positions[second + axis]) / 2;
  }
  return centers;
}

function stepsOf(name, node) {
  const steps = node.steps ?? 1;
  if (!Number.isInteger(steps) || steps < 1 || steps > 64) {
    throw ruleError(name, `steps must be a whole number from 1 to 64; got ${describeValue(node.steps)}.`);
  }
  return steps;
}

function assertOnlyKeys(name, node, allowed) {
  const extra = Object.keys(node).filter(key => key !== name && !allowed.includes(key));
  if (extra.length) throw ruleError(name, `unknown fields ${extra.join(', ')}; this rule takes ${[name, ...allowed].join(', ')}.`);
}

function growOnce(mesh, kind, mask) {
  const next = mask.slice();
  if (kind === 'vertex') {
    for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
      const first = mesh.edgeVertices[edge * 2];
      const second = mesh.edgeVertices[edge * 2 + 1];
      if (mask[first] || mask[second]) {
        next[first] = 1;
        next[second] = 1;
      }
    }
    return next;
  }
  const touched = new Uint8Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    if (!mask[edge]) continue;
    touched[mesh.edgeVertices[edge * 2]] = 1;
    touched[mesh.edgeVertices[edge * 2 + 1]] = 1;
  }
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    if (touched[mesh.edgeVertices[edge * 2]] || touched[mesh.edgeVertices[edge * 2 + 1]]) next[edge] = 1;
  }
  return next;
}

function shrinkOnce(mesh, kind, mask) {
  const next = mask.slice();
  if (kind === 'vertex') {
    for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
      const first = mesh.edgeVertices[edge * 2];
      const second = mesh.edgeVertices[edge * 2 + 1];
      if (!mask[first]) next[second] = 0;
      if (!mask[second]) next[first] = 0;
    }
    return next;
  }
  const exposed = new Uint8Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    if (mask[edge]) continue;
    exposed[mesh.edgeVertices[edge * 2]] = 1;
    exposed[mesh.edgeVertices[edge * 2 + 1]] = 1;
  }
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    if (exposed[mesh.edgeVertices[edge * 2]] || exposed[mesh.edgeVertices[edge * 2 + 1]]) next[edge] = 0;
  }
  return next;
}

/** `grow` or `shrink` on an edge mask (neighbours share a vertex) or a vertex mask (neighbours share an edge). */
export function stepMask(mesh, kind, name, inner, node) {
  assertOnlyKeys(name, node, ['steps']);
  const steps = stepsOf(name, node);
  let mask = inner;
  for (let step = 0; step < steps; step += 1) mask = name === 'grow' ? growOnce(mesh, kind, mask) : shrinkOnce(mesh, kind, mask);
  return mask === inner ? inner.slice() : mask;
}

function indicesOf(mask) {
  const indices = [];
  for (let index = 0; index < mask.length; index += 1) if (mask[index]) indices.push(index);
  return indices;
}

function maskOfIndices(count, indices) {
  const mask = new Uint8Array(count);
  for (const index of indices) mask[index] = 1;
  return mask;
}

/** `linked` for edges or vertices. Without `delimit` the parts join through shared vertices; with it, an element belongs to every part whose face touches it. */
export function linkedElementMask(mesh, kind, inner, node) {
  const count = kind === 'vertex' ? mesh.vertexCount : mesh.edgeCount;
  const seeds = indicesOf(inner);
  if (node.delimit === undefined && node.angle === undefined) {
    assertOnlyKeys('linked', node, []);
    return seeds.length === 0 ? new Uint8Array(count) : maskOfIndices(count, selectLinked(mesh, kind, seeds));
  }
  const parts = delimitedFaceParts(mesh, node);
  const seedParts = new Set();
  const elementOfCorner = kind === 'vertex' ? mesh.cornerVertices : mesh.cornerEdges;
  for (let face = 0; face < mesh.faceCount; face += 1) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner += 1) {
      if (inner[elementOfCorner[corner]]) seedParts.add(parts[face]);
    }
  }
  const mask = maskOfIndices(count, seeds);
  for (let face = 0; face < mesh.faceCount; face += 1) {
    if (!seedParts.has(parts[face])) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner += 1) mask[elementOfCorner[corner]] = 1;
  }
  return mask;
}

function lassoPolygon(node) {
  const polygon = node.lasso;
  const valid = Array.isArray(polygon) && polygon.length >= 3 && polygon.length <= MAX_LASSO_POINTS
    && polygon.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite));
  if (!valid) {
    throw ruleError('lasso', `the polygon is 3 to ${MAX_LASSO_POINTS} points of [x, y] finite numbers in screen space (-1 to 1, y up); got ${describeValue(polygon)?.slice(0, 80)}.`);
  }
  return polygon;
}

function lassoMatrix(node) {
  const matrix = node.matrix;
  const valid = Array.isArray(matrix) && matrix.length === LASSO_MATRIX_LENGTH && matrix.every(Number.isFinite);
  if (!valid) {
    throw ruleError('lasso', `matrix must be the ${LASSO_MATRIX_LENGTH} finite numbers of the view-projection matrix, column by column; got ${describeValue(matrix)?.slice(0, 80)}.`);
  }
  return matrix;
}

function projectPoint(matrix, x, y, z, out) {
  const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
  if (!(w > 0)) return false;
  out[0] = (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w;
  out[1] = (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w;
  return true;
}

function insidePolygon(polygon, x, y) {
  let inside = false;
  for (let current = 0, previous = polygon.length - 1; current < polygon.length; previous = current, current += 1) {
    const [currentX, currentY] = polygon[current];
    const [previousX, previousY] = polygon[previous];
    if ((currentY > y) !== (previousY > y) && x < (previousX - currentX) * (y - currentY) / (previousY - currentY) + currentX) inside = !inside;
  }
  return inside;
}

function faceFacesCamera(mesh, matrix, face) {
  const point = [0, 0];
  let doubleArea = 0;
  let previousX = 0;
  let previousY = 0;
  let firstX = 0;
  let firstY = 0;
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner += 1) {
    const vertex = mesh.cornerVertices[corner] * 3;
    if (!projectPoint(matrix, mesh.positions[vertex], mesh.positions[vertex + 1], mesh.positions[vertex + 2], point)) return false;
    if (corner === mesh.faceOffsets[face]) {
      [firstX, firstY] = point;
    } else {
      doubleArea += previousX * point[1] - point[0] * previousY;
    }
    [previousX, previousY] = point;
  }
  return doubleArea + previousX * firstY - firstX * previousY > 0;
}

// An element counts as front facing when any face that uses it winds counter-clockwise on screen; a loose edge or
// vertex has no face to hide behind and always counts.
function frontFacingElements(mesh, kind, matrix) {
  if (kind === 'face') return Uint8Array.from({ length: mesh.faceCount }, (_, face) => (faceFacesCamera(mesh, matrix, face) ? 1 : 0));
  const count = kind === 'vertex' ? mesh.vertexCount : mesh.edgeCount;
  const elementOfCorner = kind === 'vertex' ? mesh.cornerVertices : mesh.cornerEdges;
  const used = new Uint8Array(count);
  const front = new Uint8Array(count);
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const facing = faceFacesCamera(mesh, matrix, face);
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner += 1) {
      used[elementOfCorner[corner]] = 1;
      if (facing) front[elementOfCorner[corner]] = 1;
    }
  }
  for (let element = 0; element < count; element += 1) if (!used[element]) front[element] = 1;
  return front;
}

/** The mask of a `lasso` rule over faces, edges or vertices; `centers` holds three numbers per face (the centroids) when `kind` is face. */
export function lassoMask(mesh, kind, node, centers = elementCenters(mesh, kind)) {
  assertOnlyKeys('lasso', node, ['matrix', 'frontFacing']);
  const polygon = lassoPolygon(node);
  const matrix = lassoMatrix(node);
  if (node.frontFacing !== undefined && typeof node.frontFacing !== 'boolean') {
    throw ruleError('lasso', `frontFacing is true or false; got ${describeValue(node.frontFacing)}.`);
  }
  const count = kind === 'face' ? mesh.faceCount : kind === 'vertex' ? mesh.vertexCount : mesh.edgeCount;
  const front = node.frontFacing ? frontFacingElements(mesh, kind, matrix) : null;
  const mask = new Uint8Array(count);
  const point = [0, 0];
  for (let element = 0; element < count; element += 1) {
    if (front && !front[element]) continue;
    if (!projectPoint(matrix, centers[element * 3], centers[element * 3 + 1], centers[element * 3 + 2], point)) continue;
    if (insidePolygon(polygon, point[0], point[1])) mask[element] = 1;
  }
  return mask;
}
