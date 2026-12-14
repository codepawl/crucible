import { invalidField } from './field-error.js';

// Options of subdivide_edges: `smoothness` bends the new points along the surface and `cornerFill` chooses how a face
// that is only partly split is filled. Kept apart from mesh-edgesplit.js so the default edit runs the plain code path.

export const EDGE_SPLIT_OPTION_FIELDS = Object.freeze(['smoothness', 'cornerFill']);
export const CORNER_FILLS = Object.freeze(['ngon', 'fan']);

const libraryFail = (field, value, expected) => invalidField(field, value, expected);

/** Check the options, all off by default. Returns null when none is given, so the plain edit runs. */
export function readEdgeSplitOptions(options, fail = libraryFail) {
  const { smoothness, cornerFill } = options;
  if (smoothness === undefined && cornerFill === undefined) return null;
  if (smoothness !== undefined && (typeof smoothness !== 'number' || !Number.isFinite(smoothness) || smoothness < 0 || smoothness > 1)) {
    throw fail('smoothness', smoothness, 'a number from 0 to 1 (default 0, straight cuts)');
  }
  if (cornerFill !== undefined && !CORNER_FILLS.includes(cornerFill)) {
    throw fail('cornerFill', cornerFill, `one of ${CORNER_FILLS.join(', ')} (default ngon)`);
  }
  return { smoothness: smoothness ?? 0, cornerFill: cornerFill ?? 'ngon' };
}

const pointOf = (mesh, vertex) => [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
const unit = vector => {
  const length = Math.hypot(...vector);
  return length === 0 ? [0, 0, 0] : vector.map(value => value / length);
};

/** Each vertex's normal: the sum of the unit normals of the faces around it, made unit length (zero when they cancel). */
export function vertexNormals(mesh) {
  const sums = new Float64Array(mesh.vertexCount * 3);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const normal = [0, 0, 0];
    for (let corner = start; corner < end; corner++) {
      const here = pointOf(mesh, mesh.cornerVertices[corner]);
      const there = pointOf(mesh, mesh.cornerVertices[corner + 1 === end ? start : corner + 1]);
      normal[0] += here[1] * there[2] - here[2] * there[1];
      normal[1] += here[2] * there[0] - here[0] * there[2];
      normal[2] += here[0] * there[1] - here[1] * there[0];
    }
    const faceUnit = unit(normal);
    for (let corner = start; corner < end; corner++) {
      for (let axis = 0; axis < 3; axis++) sums[mesh.cornerVertices[corner] * 3 + axis] += faceUnit[axis];
    }
  }
  const normals = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) normals.push(unit([sums[vertex * 3], sums[vertex * 3 + 1], sums[vertex * 3 + 2]]));
  return normals;
}

/**
 * The point at `fraction` along the edge from `start` to `end` on the curve that leaves each end inside the plane of its
 * vertex normal (the straight edge, tilted to lie in that plane). A flat patch gives the straight point; at a bend the
 * point moves toward the outside. `smoothness` blends from the straight point (0) to the curve (1).
 */
export function smoothedEdgePoint(start, end, startNormal, endNormal, fraction, smoothness) {
  const edge = end.map((value, axis) => value - start[axis]);
  const tilted = normal => {
    const along = edge.reduce((sum, value, axis) => sum + value * normal[axis], 0);
    return edge.map((value, axis) => value - along * normal[axis]);
  };
  const startSlope = tilted(startNormal);
  const endSlope = tilted(endNormal);
  const squared = fraction * fraction;
  const cubed = squared * fraction;
  const weights = [2 * cubed - 3 * squared + 1, cubed - 2 * squared + fraction, -2 * cubed + 3 * squared, cubed - squared];
  return start.map((value, axis) => {
    const straight = value + edge[axis] * fraction;
    const curved = weights[0] * value + weights[1] * startSlope[axis] + weights[2] * end[axis] + weights[3] * endSlope[axis];
    return straight + smoothness * (curved - straight);
  });
}

/** Faces that would reach more triangles than cells when filled as a fan: the budget check counts the larger of the two. */
export function fanFaceCount(size, pieces) {
  return Math.max(pieces * pieces, size * pieces);
}

/**
 * Fill a polygon with triangles around a new point at the mean of its corners. The triangles wind like the polygon, and the
 * new point takes its vertex attributes from the polygon's original corners only.
 */
export function fanPolygon(polygon, addPoint, pointPosition, originalVertexCount) {
  const size = polygon.vertices.length;
  const positions = polygon.vertices.map(pointPosition);
  const centre = [0, 1, 2].map(axis => positions.reduce((sum, point) => sum + point[axis], 0) / size);
  const original = polygon.vertices.filter(vertex => vertex < originalVertexCount);
  const centreVertex = addPoint(centre, { weights: original.map(vertex => [vertex, 1 / original.length]) });
  const originalCorners = polygon.sourceCorners.filter(corner => Number.isInteger(corner) && corner >= 0);
  const centreSource = originalCorners.length === 0 ? -1 : { weights: originalCorners.map(corner => [corner, 1 / originalCorners.length]) };
  return polygon.vertices.map((vertex, index) => {
    const next = (index + 1) % size;
    return {
      ...polygon,
      vertices: [vertex, polygon.vertices[next], centreVertex],
      sourceCorners: [polygon.sourceCorners[index], polygon.sourceCorners[next], centreSource],
      sourceEdges: [polygon.sourceEdges[index], -1, -1],
    };
  });
}
