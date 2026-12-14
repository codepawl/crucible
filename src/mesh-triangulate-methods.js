import { triangulateMesh } from './mesh-render.js';

// Choices for how triangulate cuts a quad or a larger face. The plain triangulate keeps its own code path (shorter quad
// diagonal, ear clipping); this file runs only when a method is named.

export const QUAD_METHODS = Object.freeze(['fixed', 'alternate', 'shortest', 'beauty']);
export const NGON_METHODS = Object.freeze(['fan', 'earClip', 'beauty']);

/** Check the two method names, naming the value and the choices when one is wrong. Returns null when both are left out. */
export function readTriangulateMethods({ quadMethod, ngonMethod } = {}) {
  if (quadMethod !== undefined && !QUAD_METHODS.includes(quadMethod)) {
    throw new RangeError(`triangulate quadMethod is ${JSON.stringify(quadMethod)}; pass one of ${QUAD_METHODS.join(', ')}.`);
  }
  if (ngonMethod !== undefined && !NGON_METHODS.includes(ngonMethod)) {
    throw new RangeError(`triangulate ngonMethod is ${JSON.stringify(ngonMethod)}; pass one of ${NGON_METHODS.join(', ')}.`);
  }
  if (quadMethod === undefined && ngonMethod === undefined) return null;
  return { quadMethod: quadMethod ?? 'shortest', ngonMethod: ngonMethod ?? 'earClip' };
}

function pointOf(mesh, corner) {
  const vertex = mesh.cornerVertices[corner] * 3;
  return [mesh.positions[vertex], mesh.positions[vertex + 1], mesh.positions[vertex + 2]];
}

const subtract = (first, second) => [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];

function cross(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

// Twice the triangle's area along the face normal: positive when the triangle winds the same way as the face.
function signedArea(points, normal) {
  return dot(cross(subtract(points[1], points[0]), subtract(points[2], points[0])), normal);
}

function smallestAngle(points) {
  let smallest = Infinity;
  for (let corner = 0; corner < 3; corner++) {
    const first = subtract(points[(corner + 1) % 3], points[corner]);
    const second = subtract(points[(corner + 2) % 3], points[corner]);
    const length = Math.hypot(...first) * Math.hypot(...second);
    smallest = Math.min(smallest, length === 0 ? 0 : Math.acos(Math.max(-1, Math.min(1, dot(first, second) / length))));
  }
  return smallest;
}

// The two triangles of a quad cut along the diagonal that starts at corner 0 (`first`) or corner 1 (`second`).
function quadTriangles(start, diagonal) {
  return diagonal === 0
    ? [[start, start + 1, start + 2], [start, start + 2, start + 3]]
    : [[start, start + 1, start + 3], [start + 1, start + 2, start + 3]];
}

function chooseQuadDiagonal(mesh, start, normal, method) {
  const points = [0, 1, 2, 3].map(offset => pointOf(mesh, start + offset));
  const trianglePoints = diagonal => quadTriangles(0, diagonal).map(triangle => triangle.map(corner => points[corner]));
  // A diagonal that leaves the face (a concave quad) gives a triangle turned the wrong way, so the other diagonal wins.
  const isValid = diagonal => trianglePoints(diagonal).every(triangle => signedArea(triangle, normal) > 0);
  const preferred = (() => {
    if (method === 'fixed') return 0;
    if (method === 'alternate') return 1;
    if (method === 'shortest') return Math.hypot(...subtract(points[0], points[2])) <= Math.hypot(...subtract(points[1], points[3])) ? 0 : 1;
    const worst = diagonal => Math.min(...trianglePoints(diagonal).map(smallestAngle));
    return worst(0) >= worst(1) ? 0 : 1;
  })();
  if (isValid(preferred) || !isValid(1 - preferred)) return preferred;
  return 1 - preferred;
}

function chooseFan(mesh, start, size, normal, method) {
  let best = null;
  let bestScore = -Infinity;
  for (let apex = 0; apex < size; apex++) {
    const triangles = [];
    for (let step = 1; step < size - 1; step++) triangles.push([start + apex, start + (apex + step) % size, start + (apex + step + 1) % size]);
    const trianglePoints = triangles.map(triangle => triangle.map(corner => pointOf(mesh, corner)));
    if (!trianglePoints.every(points => signedArea(points, normal) > 0)) continue;
    if (method === 'fan') return triangles;
    const score = Math.min(...trianglePoints.map(smallestAngle));
    if (score > bestScore) {
      best = triangles;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Triangles as corner indices and the face of each, in the shape `triangulateMesh` returns, with the quad and n-gon
 * methods applied. A fan or beauty cut of a face that no fan can cover without a flipped triangle (a concave face)
 * falls back to ear clipping, so the triangles always add up to the face.
 */
export function triangulateWithMethods(mesh, faceNormal, { quadMethod, ngonMethod }) {
  const baseline = triangulateMesh(mesh, faceNormal);
  const { triangleCorners, triangleFaces } = baseline;
  let triangle = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const size = mesh.faceOffsets[face + 1] - start;
    const count = size - 2;
    const normal = [faceNormal[face * 3], faceNormal[face * 3 + 1], faceNormal[face * 3 + 2]];
    let chosen = null;
    if (size === 4) chosen = quadTriangles(start, chooseQuadDiagonal(mesh, start, normal, quadMethod));
    else if (size > 4 && ngonMethod !== 'earClip') chosen = chooseFan(mesh, start, size, normal, ngonMethod);
    if (chosen) chosen.forEach((corners, index) => triangleCorners.set(corners, (triangle + index) * 3));
    triangle += count;
  }
  return { triangleCorners, triangleFaces };
}
