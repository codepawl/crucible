// house-lint-disable-file code/no-abbreviated-name -- numerical kernels keep the symbols of the papers they implement
// Triangulation in normalised image coordinates. Two views by the midpoint of the closest points of the two rays (the
// method Lee and Civera, BMVC 2019, find as accurate as optimal triangulation once the angle between the rays is not
// tiny); any number of views by the linear least squares of Hartley and Sturm (CVIU 1997, section 3).
import { symmetricEigen } from "./linalg.mjs";

// Pose maps view 1 to view 2: X2 = R X1 + t (R row-major, nine numbers). Writes into out the point in the frame of
// view 1 (0 to 2), the depths along the two rays (3, 4) and the cosine of the angle between the rays (5).
// Returns false when the rays are parallel.
export function midpointTriangulate(rotation, translation, x1, y1, x2, y2, out) {
  const a0 = rotation[0] * x1 + rotation[1] * y1 + rotation[2];
  const a1 = rotation[3] * x1 + rotation[4] * y1 + rotation[5];
  const a2 = rotation[6] * x1 + rotation[7] * y1 + rotation[8];
  const aa = a0 * a0 + a1 * a1 + a2 * a2;
  const bb = x2 * x2 + y2 * y2 + 1;
  const ab = a0 * x2 + a1 * y2 + a2;
  const determinant = aa * bb - ab * ab;
  if (!(determinant > 1e-14 * aa * bb)) {
    return false;
  }
  const at = a0 * translation[0] + a1 * translation[1] + a2 * translation[2];
  const bt = x2 * translation[0] + y2 * translation[1] + translation[2];
  const depth1 = (-at * bb + ab * bt) / determinant;
  const depth2 = (-ab * at + aa * bt) / determinant;
  // The point on ray 2 back in the frame of view 1: R^T (depth2 b - t).
  const q0 = depth2 * x2 - translation[0];
  const q1 = depth2 * y2 - translation[1];
  const q2 = depth2 - translation[2];
  const second0 = rotation[0] * q0 + rotation[3] * q1 + rotation[6] * q2;
  const second1 = rotation[1] * q0 + rotation[4] * q1 + rotation[7] * q2;
  const second2 = rotation[2] * q0 + rotation[5] * q1 + rotation[8] * q2;
  out[0] = 0.5 * (depth1 * x1 + second0);
  out[1] = 0.5 * (depth1 * y1 + second1);
  out[2] = 0.5 * (depth1 + second2);
  out[3] = depth1;
  out[4] = depth2;
  out[5] = ab / Math.sqrt(aa * bb);
  return true;
}

// views: [{ rotation, translation, x, y }] with normalised coordinates, world to camera. Returns [X, Y, Z] or null.
export function triangulateNView(views) {
  const normal = new Float64Array(16);
  const row = new Float64Array(4);
  const accumulate = () => {
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        normal[i * 4 + j] += row[i] * row[j];
      }
    }
  };
  for (const { rotation, translation, x, y } of views) {
    for (let axis = 0; axis < 2; axis++) {
      const coordinate = axis === 0 ? x : y;
      for (let column = 0; column < 3; column++) {
        row[column] = coordinate * rotation[6 + column] - rotation[axis * 3 + column];
      }
      row[3] = coordinate * translation[2] - translation[axis];
      accumulate();
    }
  }
  const { vectors } = symmetricEigen(normal, 4);
  const w = vectors[3 * 4];
  if (!(Math.abs(w) > 1e-12)) {
    return null;
  }
  return [vectors[0] / w, vectors[4] / w, vectors[8] / w];
}
