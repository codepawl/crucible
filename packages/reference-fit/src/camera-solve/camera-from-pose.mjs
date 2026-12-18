// One camera of a solved pose as the fit's camera ({ eye, target, up, fov }, see ../cameras.mjs). The fit's cameras look
// through the centre of a square image, while a photo's principal point is rarely its centre, so this also gives the
// square crop of the photo centred on the principal point (within half a pixel) that the fit must use.

function assertPose(pose) {
  const isPose = pose && Array.isArray(pose.order) && Array.isArray(pose.rotations) && Array.isArray(pose.translations)
    && pose.order.length === pose.rotations.length && pose.order.length === pose.translations.length;
  if (!isPose) {
    throw new Error('pose must be { order, rotations, translations } as solveCamerasFromPhotos or consensusPose return it.');
  }
}

function assertIntrinsics(intrinsics) {
  const isMatrix = (Array.isArray(intrinsics) || ArrayBuffer.isView(intrinsics)) && intrinsics.length === 9 && Array.from(intrinsics).every(Number.isFinite);
  if (!isMatrix) {
    throw new Error('intrinsics must be the photo\'s 9 numbers [fx, 0, cx, 0, fy, cy, 0, 0, 1] in pixels.');
  }
  const [focalX, , , , focalY] = intrinsics;
  if (!(focalY > 0) || Math.abs(focalX - focalY) > 0.01 * focalY) {
    throw new Error(`the fit's cameras need square pixels: pass intrinsics with fx equal to fy (got fx ${focalX}, fy ${focalY}).`);
  }
}

function assertSize(size) {
  const isSize = size && Number.isInteger(size.width) && Number.isInteger(size.height) && size.width >= 2 && size.height >= 2;
  if (!isSize) {
    throw new Error('size must be the photo\'s { width, height } in whole pixels.');
  }
}

/**
 * Photo `photo` (its index in the photos given to the solve) of `pose` as { camera, crop }. `crop` is { left, top, size } in
 * pixels of the full photo: cut that square out, resize it to the fit's image size and the camera matches it. `scale`
 * multiplies the pose's arbitrary unit (the first two cameras are one unit apart) into world units.
 */
export function cameraFromPose(pose, photo, intrinsics, size, { scale = 1 } = {}) {
  assertPose(pose);
  const index = pose.order.indexOf(photo);
  if (index < 0) {
    throw new Error(`photo ${photo} is not in the pose; pass one of ${JSON.stringify(pose.order)}.`);
  }
  assertIntrinsics(intrinsics);
  assertSize(size);
  if (!(Number.isFinite(scale) && scale > 0)) {
    throw new Error(`scale must be a number above 0 (world units per pose unit); got ${scale}.`);
  }
  const rotation = pose.rotations[index];
  const translation = pose.translations[index];
  const centre = [0, 1, 2].map((axis) => -(rotation[axis] * translation[0] + rotation[3 + axis] * translation[1] + rotation[6 + axis] * translation[2]) * scale);
  const forward = [rotation[6], rotation[7], rotation[8]];
  // The solve's camera looks along +Z with Y down the photo, so the fit's up is minus the second row.
  const up = [-rotation[3], -rotation[4], -rotation[5]];
  const [, , principalX, , focal, principalY] = intrinsics;
  // The solve counts a pixel centre at its integer index, the fit at index + 0.5.
  const centreX = principalX + 0.5;
  const centreY = principalY + 0.5;
  const half = Math.floor(Math.min(centreX, centreY, size.width - centreX, size.height - centreY));
  if (half < 1) {
    throw new Error(`the principal point (${principalX}, ${principalY}) is on or outside the edge of the ${size.width} x ${size.height} photo; check the intrinsics.`);
  }
  const left = Math.min(Math.max(Math.round(centreX - half), 0), size.width - 2 * half);
  const top = Math.min(Math.max(Math.round(centreY - half), 0), size.height - 2 * half);
  const fov = (2 * Math.atan(half / focal) * 180) / Math.PI;
  const target = centre.map((value, axis) => value + forward[axis] * scale);
  return { camera: { eye: centre, target, up, fov }, crop: { left, top, size: 2 * half } };
}
