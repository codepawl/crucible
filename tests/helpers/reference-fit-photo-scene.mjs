// A synthetic three-photo scene for the camera solve tests: nothing here comes from a photo or a scan. A box and a sphere stand on a
// ground plane, all with a seeded 3D value-noise texture, ray cast by a plain CPU pass into gray bytes and an object mask.
// Cameras follow the solver's convention: world-to-camera rotation R (row-major, rows right / down / forward) and translation t,
// pixel = f * (X / Z, Y / Z) + (cx, cy), with a pixel centre at an integer index.

function hashToUnit(x, y, z, seed) {
  let value = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ Math.imul(seed, 2147483647);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967296;
}

function smooth(fraction) {
  return fraction * fraction * (3 - 2 * fraction);
}

function valueNoise(x, y, z, cellSize, seed) {
  const cellX = x / cellSize;
  const cellY = y / cellSize;
  const cellZ = z / cellSize;
  const baseX = Math.floor(cellX);
  const baseY = Math.floor(cellY);
  const baseZ = Math.floor(cellZ);
  const fractionX = smooth(cellX - baseX);
  const fractionY = smooth(cellY - baseY);
  const fractionZ = smooth(cellZ - baseZ);
  let total = 0;
  for (let offset = 0; offset < 8; offset++) {
    const stepX = offset & 1;
    const stepY = (offset >> 1) & 1;
    const stepZ = (offset >> 2) & 1;
    const weight = (stepX ? fractionX : 1 - fractionX) * (stepY ? fractionY : 1 - fractionY) * (stepZ ? fractionZ : 1 - fractionZ);
    total += weight * hashToUnit(baseX + stepX, baseY + stepY, baseZ + stepZ, seed);
  }
  return total;
}

function textureAt(point, seed) {
  const coarse = valueNoise(point[0], point[1], point[2], 0.09, seed);
  const medium = valueNoise(point[0], point[1], point[2], 0.035, seed + 1);
  const fine = valueNoise(point[0], point[1], point[2], 0.014, seed + 2);
  return 0.5 * coarse + 0.3 * medium + 0.2 * fine;
}

const DEFAULT_OBJECTS = {
  box: { minimum: [-0.28, 0, -0.28], maximum: [0.28, 0.5, 0.28] },
  sphere: { center: [0.42, 0.2, 0.3], radius: 0.2 },
};
const LIGHT_DIRECTION = (() => {
  const raw = [0.4, 0.8, 0.45];
  const length = Math.hypot(...raw);
  return raw.map((value) => value / length);
})();

function hitBox(origin, direction, { minimum, maximum }) {
  let near = 0;
  let far = Infinity;
  let normalAxis = -1;
  let normalSign = 0;
  for (let axis = 0; axis < 3; axis++) {
    if (Math.abs(direction[axis]) < 1e-12) {
      if (origin[axis] < minimum[axis] || origin[axis] > maximum[axis]) return null;
      continue;
    }
    const first = (minimum[axis] - origin[axis]) / direction[axis];
    const second = (maximum[axis] - origin[axis]) / direction[axis];
    const entering = Math.min(first, second);
    if (entering > near) {
      near = entering;
      normalAxis = axis;
      normalSign = first < second ? -1 : 1;
    }
    far = Math.min(far, Math.max(first, second));
  }
  if (near > far || normalAxis < 0) return null;
  const normal = [0, 0, 0];
  normal[normalAxis] = normalSign;
  return { distance: near, normal };
}

function hitSphere(origin, direction, { center, radius }) {
  const offset = origin.map((value, axis) => value - center[axis]);
  const halfLinear = offset.reduce((sum, value, axis) => sum + value * direction[axis], 0);
  const constant = offset.reduce((sum, value) => sum + value * value, 0) - radius * radius;
  const discriminant = halfLinear * halfLinear - constant;
  if (discriminant < 0) return null;
  const distance = -halfLinear - Math.sqrt(discriminant);
  if (distance <= 0) return null;
  const point = origin.map((value, axis) => value + distance * direction[axis]);
  return { distance, normal: point.map((value, axis) => (value - center[axis]) / radius) };
}

/** World-to-camera pose of a camera at `eye` looking at `target`, y up in the world. */
export function lookAtPose(eye, target) {
  const forward = target.map((value, axis) => value - eye[axis]);
  const forwardLength = Math.hypot(...forward);
  const unitForward = forward.map((value) => value / forwardLength);
  const right = [-unitForward[2], 0, unitForward[0]];
  const rightLength = Math.hypot(...right);
  const unitRight = right.map((value) => value / rightLength);
  const down = [
    unitForward[1] * unitRight[2] - unitForward[2] * unitRight[1],
    unitForward[2] * unitRight[0] - unitForward[0] * unitRight[2],
    unitForward[0] * unitRight[1] - unitForward[1] * unitRight[0],
  ];
  const rotation = [...unitRight, ...down, ...unitForward];
  const translation = [0, 1, 2].map((row) => -(rotation[row * 3] * eye[0] + rotation[row * 3 + 1] * eye[1] + rotation[row * 3 + 2] * eye[2]));
  return { rotation, translation };
}

/** Cameras on an arc around the objects, `stepDegrees` apart, at one distance and elevation. */
export function arcCameras({ count = 3, stepDegrees = 22, distance = 2.2, elevationDegrees = 25, target = [0.1, 0.2, 0.1] } = {}) {
  const elevation = (elevationDegrees * Math.PI) / 180;
  return [...Array(count).keys()].map((index) => {
    const azimuth = ((index - (count - 1) / 2) * stepDegrees * Math.PI) / 180;
    const eye = [
      target[0] + distance * Math.cos(elevation) * Math.sin(azimuth),
      target[1] + distance * Math.sin(elevation),
      target[2] + distance * Math.cos(elevation) * Math.cos(azimuth),
    ];
    return { eye, target, ...lookAtPose(eye, target) };
  });
}

export function pinholeIntrinsics(width, height, focalLength) {
  return [focalLength, 0, width / 2, 0, focalLength, height / 2, 0, 0, 1];
}

/**
 * Photos (gray bytes) and masks (1 on the box and sphere) of the scene from each camera. The texture depends only on `seed`
 * and the world position, so the same call returns the same bytes.
 */
export function renderTexturedScene({ cameras, width = 640, height = 480, focalLength = 640, seed = 11, objects = DEFAULT_OBJECTS }) {
  const photos = [];
  const masks = [];
  for (const camera of cameras) {
    const gray = new Uint8Array(width * height);
    const mask = new Uint8Array(width * height);
    const { rotation, translation } = camera;
    const eye = [0, 1, 2].map((axis) => -(rotation[axis] * translation[0] + rotation[3 + axis] * translation[1] + rotation[6 + axis] * translation[2]));
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const local = [(column - width / 2) / focalLength, (row - height / 2) / focalLength, 1];
        const direction = [0, 1, 2].map((axis) => rotation[axis] * local[0] + rotation[3 + axis] * local[1] + rotation[6 + axis] * local[2]);
        const length = Math.hypot(...direction);
        const unit = direction.map((value) => value / length);
        let best = null;
        let isObject = false;
        const boxHit = hitBox(eye, unit, objects.box);
        const sphereHit = hitSphere(eye, unit, objects.sphere);
        for (const hit of [boxHit, sphereHit]) {
          if (hit && (!best || hit.distance < best.distance)) {
            best = hit;
            isObject = true;
          }
        }
        if (!best && unit[1] < -1e-6) {
          best = { distance: -eye[1] / unit[1], normal: [0, 1, 0] };
        }
        if (!best) {
          gray[row * width + column] = 20;
          continue;
        }
        const point = eye.map((value, axis) => value + best.distance * unit[axis]);
        const light = 0.55 + 0.45 * Math.max(0, best.normal[0] * LIGHT_DIRECTION[0] + best.normal[1] * LIGHT_DIRECTION[1] + best.normal[2] * LIGHT_DIRECTION[2]);
        const brightness = textureAt(point, seed) * light;
        gray[row * width + column] = Math.max(0, Math.min(255, Math.round(30 + 200 * brightness)));
        mask[row * width + column] = isObject ? 1 : 0;
      }
    }
    photos.push({ width, height, data: gray });
    masks.push({ width, height, data: mask });
  }
  return { photos, masks, intrinsics: pinholeIntrinsics(width, height, focalLength) };
}

function multiply3(first, second) {
  const result = new Array(9).fill(0);
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      for (let inner = 0; inner < 3; inner++) {
        result[row * 3 + column] += first[row * 3 + inner] * second[inner * 3 + column];
      }
    }
  }
  return result;
}

function transpose3(matrix) {
  return [matrix[0], matrix[3], matrix[6], matrix[1], matrix[4], matrix[7], matrix[2], matrix[5], matrix[8]];
}

function cameraCentre(rotation, translation) {
  const transposed = transpose3(rotation);
  return [0, 1, 2].map((row) => -(transposed[row * 3] * translation[0] + transposed[row * 3 + 1] * translation[1] + transposed[row * 3 + 2] * translation[2]));
}

function angleBetweenDegrees(first, second) {
  const cosine = first.reduce((sum, value, axis) => sum + value * second[axis], 0) / Math.hypot(...first) / Math.hypot(...second);
  return (Math.acos(Math.max(-1, Math.min(1, cosine))) * 180) / Math.PI;
}

/**
 * Pair errors of a solved pose against the true cameras, as the dataset scoring does it: for each pair of cameras the angle
 * between the solved and the true relative rotation, and the angle between the solved and the true baseline direction.
 * `pose` is { order, rotations, translations } in solve order; `trueCameras` are indexed by photo.
 */
export function relativePoseErrors(pose, trueCameras) {
  const truth = pose.order.map((photo) => trueCameras[photo]);
  const rotationErrors = [];
  const directionErrors = [];
  for (const [first, second] of [[0, 1], [0, 2], [1, 2]]) {
    const solved = multiply3(pose.rotations[second], transpose3(pose.rotations[first]));
    const real = multiply3(truth[second].rotation, transpose3(truth[first].rotation));
    const difference = multiply3(solved, transpose3(real));
    const cosine = (difference[0] + difference[4] + difference[8] - 1) / 2;
    rotationErrors.push((Math.acos(Math.max(-1, Math.min(1, cosine))) * 180) / Math.PI);
    const solvedCentres = [first, second].map((camera) => cameraCentre(pose.rotations[camera], pose.translations[camera]));
    const realCentres = [first, second].map((camera) => cameraCentre(truth[camera].rotation, truth[camera].translation));
    const rotateByFirst = (rotation, vector) => [0, 1, 2].map((row) => rotation[row * 3] * vector[0] + rotation[row * 3 + 1] * vector[1] + rotation[row * 3 + 2] * vector[2]);
    const solvedBaseline = rotateByFirst(pose.rotations[first], solvedCentres[1].map((value, axis) => value - solvedCentres[0][axis]));
    const realBaseline = rotateByFirst(truth[first].rotation, realCentres[1].map((value, axis) => value - realCentres[0][axis]));
    directionErrors.push(angleBetweenDegrees(solvedBaseline, realBaseline));
  }
  return { rotationErrors, directionErrors };
}
