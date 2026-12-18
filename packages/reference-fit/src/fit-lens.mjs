import { assertImageSize, cameraBasis, projectPoint } from './cameras.mjs';

const MAX_LANDMARKS = 4096;

function vector(value, length) {
  return Array.isArray(value) && value.length === length && Array.from(value).every(Number.isFinite);
}

function sample(basis, mark, index) {
  if (!vector(mark?.point, 3) || !vector(mark?.pixel, 2)) {
    throw new Error(`landmarks[${index}] needs finite point [x,y,z] and pixel [column,row] arrays.`);
  }
  // A 2 px square at 90 degrees gives a unit focal length and a principal point at (1,1).
  const { column, row, depth } = projectPoint(basis, mark.point, 2);
  if (!(depth > 0) || ![column, row, depth].every(Number.isFinite)) {
    throw new Error(`landmarks[${index}] must project to a finite position in front of the camera.`);
  }
  return { x: column - 1, y: row - 1, u: mark.pixel[0], v: mark.pixel[1] };
}

function mean(points, key) {
  return points.reduce((sum, mark) => sum + mark[key], 0) / points.length;
}

/** Fit vertical FOV and recipe shift for a known pose and square pixels. Coordinates start at the top left. */
export function fitLens({ eye, target, up, width, height, landmarks } = {}) {
  assertImageSize(width, 'width');
  assertImageSize(height, 'height');
  if (!Array.isArray(landmarks) || landmarks.length < 2 || landmarks.length > MAX_LANDMARKS) {
    throw new Error(`Pass 2 to ${MAX_LANDMARKS} world and pixel pairs in landmarks.`);
  }
  const basis = cameraBasis({ eye, target, up, fov: 90 });
  const points = Array.from(landmarks, (mark, index) => sample(basis, mark, index));
  const x = mean(points, 'x');
  const y = mean(points, 'y');
  const u = mean(points, 'u');
  const v = mean(points, 'v');

  // Centring removes the two unknown offsets. Both axes share one focal length.
  let covariance = 0;
  let spread = 0;
  for (const mark of points) {
    covariance += (mark.x - x) * (mark.u - u) + (mark.y - y) * (mark.v - v);
    spread += (mark.x - x) ** 2 + (mark.y - y) ** 2;
  }
  if (spread < 1e-16) throw new Error('Use landmarks on distinct rays farther apart in the view.');
  const focalPixels = covariance / spread;
  const fov = 360 / Math.PI * Math.atan2(height / 2, focalPixels);
  if (!(fov > 0 && fov < 180)) throw new Error('No positive focal length fits. Check the pose and pixel order.');
  const cx = u - focalPixels * x;
  const cy = v - focalPixels * y;
  const shift = [0.5 - cx / width, cy / height - 0.5];
  if (shift.some(value => !(Math.abs(value) <= 1))) {
    throw new Error('Fitted shift exceeds the camera range [-1,1]. Check frame dimensions and pose.');
  }
  const errors = points.map(mark => Math.hypot(focalPixels * mark.x + cx - mark.u, focalPixels * mark.y + cy - mark.v));
  const rmsPixels = Math.hypot(...errors) / errors.length ** 0.5;
  return { fov, shift, focalPixels, errors, rmsPixels };
}
