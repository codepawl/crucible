// Perspective camera convention shared by the fit and the depth sweep: { eye, target, up, fov } with fov the vertical field of
// view in degrees and square images. A pixel centre sits at (index + 0.5); column = (viewX + 1) * 0.5 * size and
// row = (1 - viewY) * 0.5 * size are continuous coordinates where pixel i spans [i, i + 1].

export const MAXIMUM_IMAGE_SIZE = 4096;

function assertVector3(value, label) {
  // Indexed, not `every`, which skips the empty slots of a sparse array such as [0, , 1].
  const isVector = Array.isArray(value) && value.length === 3 && [0, 1, 2].every(axis => Number.isFinite(value[axis]));
  if (!isVector) {
    throw new Error(`${label} must be an array of 3 finite numbers such as [0, 1, 2]; got ${JSON.stringify(value)}.`);
  }
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalized(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

/** Throws an error that names the field when the camera is not { eye, target, up?, fov } with a usable view direction. */
export function assertCamera(camera, label = 'camera') {
  if (!camera || typeof camera !== 'object') {
    throw new Error(`${label} must be an object { eye: [x, y, z], target: [x, y, z], up: [x, y, z], fov: degrees }; got ${camera}.`);
  }
  assertVector3(camera.eye, `${label}.eye`);
  assertVector3(camera.target, `${label}.target`);
  if (camera.up !== undefined) assertVector3(camera.up, `${label}.up`);
  const validFov = Number.isFinite(camera.fov) && camera.fov > 0 && camera.fov < 180;
  if (!validFov) {
    throw new Error(`${label}.fov is the vertical field of view in degrees between 0 and 180 (exclusive); got ${camera.fov}.`);
  }
  const forward = subtract(camera.target, camera.eye);
  const forwardLength = Math.hypot(...forward);
  if (!Number.isFinite(forwardLength)) {
    throw new Error(`${label}.eye and ${label}.target are so far apart that their difference overflows; pass coordinates closer than 1e300 to each other.`);
  }
  if (forwardLength < 1e-12) {
    throw new Error(`${label}.eye and ${label}.target are the same point; move the target away from the eye.`);
  }
  const rightLength = Math.hypot(...cross(normalized(forward), camera.up ?? [0, 1, 0]));
  if (!Number.isFinite(rightLength)) {
    throw new Error(`${label}.up is so large that the camera frame overflows; pass a unit-sized up vector such as [0, 1, 0].`);
  }
  if (rightLength < 1e-9) {
    throw new Error(`${label}.up is parallel to the view direction; pass an up vector that points sideways to it, such as [0, 1, 0].`);
  }
}

export function assertImageSize(size, label = 'size') {
  const valid = Number.isInteger(size) && size >= 2 && size <= MAXIMUM_IMAGE_SIZE;
  if (!valid) {
    throw new Error(`${label} must be an integer from 2 to ${MAXIMUM_IMAGE_SIZE} (the side of a square image in pixels); got ${size}.`);
  }
}

/** The camera frame: unit forward, right and up, plus tangent = tan(fov / 2). */
export function cameraBasis(camera) {
  assertCamera(camera);
  const forward = normalized(subtract(camera.target, camera.eye));
  const right = normalized(cross(forward, camera.up ?? [0, 1, 0]));
  const up = cross(right, forward);
  return { eye: [...camera.eye], forward, right, up, tangent: Math.tan((camera.fov * Math.PI) / 360) };
}

/**
 * The ray through the centre of pixel (column, row) of a square image. The direction has a forward component of exactly 1,
 * so `eye + direction * depth` is the point at that depth measured along the forward axis.
 */
export function pixelRay(basis, column, row, size) {
  const horizontal = (2 * ((column + 0.5) / size) - 1) * basis.tangent;
  const vertical = (1 - 2 * ((row + 0.5) / size)) * basis.tangent;
  const direction = [0, 1, 2].map(axis => basis.forward[axis] + basis.right[axis] * horizontal + basis.up[axis] * vertical);
  return { origin: basis.eye, direction };
}

/** Where a world point lands in a square image: continuous column and row, and its depth along the forward axis. */
export function projectPoint(basis, point, size) {
  const relative = subtract(point, basis.eye);
  const depth = dot(relative, basis.forward);
  const viewX = dot(relative, basis.right) / (depth * basis.tangent);
  const viewY = dot(relative, basis.up) / (depth * basis.tangent);
  return { column: (viewX + 1) * 0.5 * size, row: (1 - viewY) * 0.5 * size, depth };
}
