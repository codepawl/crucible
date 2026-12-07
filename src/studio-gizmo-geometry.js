import { mat4, quat, vec3 } from 'gl-matrix';

export const WORLD_BASIS = Object.freeze({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
const AXIS_PARALLEL_LIMIT = 0.002;

export function rayPlaneIntersection(rayOrigin, rayDirection, planePoint, planeNormal) {
  const denominator = vec3.dot(rayDirection, planeNormal);
  if (Math.abs(denominator) < 1e-5) {
    return null;
  }
  const offset = vec3.subtract(vec3.create(), planePoint, rayOrigin);
  const distance = vec3.dot(offset, planeNormal) / denominator;
  if (!Number.isFinite(distance) || distance < 0 || distance > 2000) {
    return null;
  }
  return [
    rayOrigin[0] + rayDirection[0] * distance,
    rayOrigin[1] + rayDirection[1] * distance,
    rayOrigin[2] + rayDirection[2] * distance,
  ];
}

// The three unit axes of a node in world space, read from its world matrix, so the gizmo follows the object.
export function worldBasisOf(matrix) {
  const axisAt = (offset, fallback) => {
    const axis = vec3.fromValues(matrix[offset], matrix[offset + 1], matrix[offset + 2]);
    if (vec3.length(axis) < 1e-8) {
      return fallback;
    }
    vec3.normalize(axis, axis);
    return [axis[0], axis[1], axis[2]];
  };
  return { x: axisAt(0, [1, 0, 0]), y: axisAt(4, [0, 1, 0]), z: axisAt(8, [0, 0, 1]) };
}

/** A world direction in a node's own frame: undo the parent's turn, then the node's. */
export function axisInNodeFrame(axisWorld, nodeRotation, parentWorld) {
  const parentRotation = parentWorld ? quat.normalize(quat.create(), mat4.getRotation(quat.create(), parentWorld)) : quat.create();
  const nodeWorldRotation = quat.multiply(quat.create(), parentRotation, quat.normalize(quat.create(), nodeRotation));
  const inverse = quat.invert(quat.create(), nodeWorldRotation);
  const local = vec3.transformQuat(vec3.create(), axisWorld, inverse);
  vec3.normalize(local, local);
  return [local[0], local[1], local[2]];
}

// Distance along an axis line of the point nearest to a pointer ray. Null when the ray runs along the axis.
export function rayAxisParameter(ray, linePoint, lineDirection) {
  const between = vec3.subtract(vec3.create(), ray.origin, linePoint);
  const directionDot = vec3.dot(ray.direction, lineDirection);
  const denominator = 1 - directionDot * directionDot;
  if (denominator < AXIS_PARALLEL_LIMIT) {
    return null;
  }
  const alongLine = vec3.dot(between, lineDirection);
  const alongRay = vec3.dot(between, ray.direction);
  return (alongLine - directionDot * alongRay) / denominator;
}

export function signedAngleAround(axis, fromVector, toVector) {
  const crossed = vec3.cross(vec3.create(), fromVector, toVector);
  return Math.atan2(vec3.dot(crossed, axis), vec3.dot(fromVector, toVector));
}

export function planeNormalForAxis(axis, camera, basis = WORLD_BASIS) {
  if (axis === 'xy') return basis.z;
  if (axis === 'xz') return basis.y;
  if (axis === 'yz') return basis.x;
  const look = vec3.subtract(vec3.create(), camera.eye, camera.target);
  if (vec3.length(look) < 1e-6) {
    return [0, 0, 1];
  }
  vec3.normalize(look, look);
  return [look[0], look[1], look[2]];
}
