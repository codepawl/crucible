export const MAX_CAMERA_TRACK_FRAMES = 20000;
export const MAX_CAMERA_TRACK_TEXT_LENGTH = 4_000_000;

const MATRIX_TOLERANCE = 1e-4;
const POLE_LIMIT = 1 - 1e-9;
const SQRT_HALF = Math.SQRT1_2;
// Rotation of -90 degrees about x: a Z-up world becomes a Y-up world, (x, y, z) -> (x, z, -y).
const Z_UP_TO_Y_UP = [-SQRT_HALF, 0, 0, SQRT_HALF];

function isFiniteVector(value, length) {
  return (Array.isArray(value) || ArrayBuffer.isView(value)) && value.length === length && Array.from(value).every(Number.isFinite);
}

function multiplyQuaternions(left, right) {
  const [ax, ay, az, aw] = left;
  const [bx, by, bz, bw] = right;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function normalizeQuaternion(quaternion, label) {
  const length = Math.hypot(...quaternion);
  if (!Number.isFinite(length) || length < 1e-8) {
    throw new RangeError(`${label} rotation is a zero quaternion, which has no direction; pass a unit quaternion [x, y, z, w].`);
  }
  return quaternion.map(component => component / length);
}

function rotationToMatrix([x, y, z, w]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

function matrixToQuaternion(rows) {
  const [[m00, m01, m02], [m10, m11, m12], [m20, m21, m22]] = rows;
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const scale = Math.sqrt(trace + 1) * 2;
    return [(m21 - m12) / scale, (m02 - m20) / scale, (m10 - m01) / scale, scale / 4];
  }
  if (m00 > m11 && m00 > m22) {
    const scale = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return [scale / 4, (m01 + m10) / scale, (m02 + m20) / scale, (m21 - m12) / scale];
  }
  if (m11 > m22) {
    const scale = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return [(m01 + m10) / scale, scale / 4, (m12 + m21) / scale, (m02 - m20) / scale];
  }
  const scale = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return [(m02 + m20) / scale, (m12 + m21) / scale, scale / 4, (m10 - m01) / scale];
}

function readMatrix(matrix, label) {
  const size = Array.isArray(matrix) ? matrix.length : 0;
  const isNested = (size === 3 || size === 4) && matrix.every(row => isFiniteVector(row, size));
  if (!isNested) {
    throw new RangeError(`${label} matrix must be 3 rows of 3 or 4 rows of 4 finite numbers (camera to world), got ${JSON.stringify(matrix)}.`);
  }
  if (size === 4 && (matrix[3][0] !== 0 || matrix[3][1] !== 0 || matrix[3][2] !== 0 || matrix[3][3] !== 1)) {
    throw new RangeError(`${label} 4x4 matrix must be affine, with a last row of [0, 0, 0, 1].`);
  }
  const columns = [0, 1, 2].map(column => [0, 1, 2].map(row => matrix[row][column]));
  for (let first = 0; first < 3; first++) {
    if (Math.abs(Math.hypot(...columns[first]) - 1) > MATRIX_TOLERANCE) {
      throw new RangeError(`${label} matrix has scale; a camera pose needs unit-length axes, so remove the scale before importing.`);
    }
    for (let second = first + 1; second < 3; second++) {
      const dot = columns[first].reduce((sum, value, axis) => sum + value * columns[second][axis], 0);
      if (Math.abs(dot) > MATRIX_TOLERANCE) throw new RangeError(`${label} matrix has shear; a camera pose needs perpendicular axes.`);
    }
  }
  const [xAxis, yAxis, zAxis] = columns;
  const determinant = zAxis[0] * (xAxis[1] * yAxis[2] - xAxis[2] * yAxis[1])
    + zAxis[1] * (xAxis[2] * yAxis[0] - xAxis[0] * yAxis[2])
    + zAxis[2] * (xAxis[0] * yAxis[1] - xAxis[1] * yAxis[0]);
  if (determinant < 0) throw new RangeError(`${label} matrix mirrors the camera (negative determinant); pass a proper rotation.`);
  const position = size === 4 ? [matrix[0][3], matrix[1][3], matrix[2][3]] : undefined;
  return { rotation: matrixToQuaternion(matrix), position };
}

function readLensDegrees(frame, label, sensorHeight) {
  const hasFocal = frame.focalLength !== undefined;
  const hasField = frame.fieldOfView !== undefined;
  if (hasFocal && hasField) throw new RangeError(`${label} has both focalLength and fieldOfView; pass one.`);
  if (hasFocal) {
    if (!Number.isFinite(frame.focalLength) || frame.focalLength <= 0) {
      throw new RangeError(`${label} focalLength must be a positive finite number of millimetres, got ${frame.focalLength}.`);
    }
    const degrees = 2 * Math.atan(sensorHeight / frame.focalLength / 2) * 180 / Math.PI;
    return checkFieldOfView(degrees, label, `focalLength ${frame.focalLength} mm on a ${sensorHeight} mm sensor`);
  }
  if (hasField) {
    if (!Number.isFinite(frame.fieldOfView)) throw new RangeError(`${label} fieldOfView must be a finite number of radians, got ${frame.fieldOfView}.`);
    return checkFieldOfView(frame.fieldOfView * 180 / Math.PI, label, `fieldOfView ${frame.fieldOfView} rad`);
  }
  return undefined;
}

function checkFieldOfView(degrees, label, source) {
  if (!(degrees > 0 && degrees < 180)) {
    throw new RangeError(`${label} ${source} gives a vertical field of view of ${degrees} degrees; it must be above 0 and below 180.`);
  }
  return degrees;
}

function readPose(frame, label, upAxis, scale) {
  let rotation;
  let position = frame.position;
  if (frame.matrix !== undefined) {
    if (frame.rotation !== undefined) throw new RangeError(`${label} has both rotation and matrix; pass one.`);
    const fromMatrix = readMatrix(frame.matrix, label);
    rotation = fromMatrix.rotation;
    position ??= fromMatrix.position;
  } else {
    if (!isFiniteVector(frame.rotation, 4)) {
      throw new RangeError(`${label} rotation must be a quaternion [x, y, z, w] of four finite numbers, or pass matrix instead.`);
    }
    rotation = frame.rotation;
  }
  if (!isFiniteVector(position, 3)) throw new RangeError(`${label} position must be [x, y, z] of three finite numbers.`);
  rotation = normalizeQuaternion(Array.from(rotation), label);
  position = Array.from(position);
  if (upAxis === 'z') {
    rotation = multiplyQuaternions(Z_UP_TO_Y_UP, rotation);
    position = [position[0], position[2], -position[1]];
  }
  return { position: position.map(value => value * scale), rotation };
}

function keepSignContinuous(rotations) {
  const result = [];
  for (const rotation of rotations) {
    const previous = result[result.length - 1];
    const dot = previous ? previous.reduce((sum, value, axis) => sum + value * rotation[axis], 0) : 1;
    result.push(dot < 0 ? rotation.map(value => -value) : rotation);
  }
  return result;
}

function validateRecord(record) {
  if (!record || typeof record !== 'object' || !Array.isArray(record.frames)) {
    throw new TypeError('Tracked camera needs { framesPerSecond, frames: [{ position, rotation, focalLength? }] }.');
  }
  if (!Number.isFinite(record.framesPerSecond) || record.framesPerSecond <= 0) {
    throw new RangeError(`Tracked camera framesPerSecond must be a positive finite number, got ${record.framesPerSecond}.`);
  }
  if (record.frames.length === 0) throw new RangeError('Tracked camera frames must hold at least one frame.');
  if (record.frames.length > MAX_CAMERA_TRACK_FRAMES) {
    throw new RangeError(`Tracked camera has ${record.frames.length} frames; the limit is ${MAX_CAMERA_TRACK_FRAMES}. Split the track or drop frames.`);
  }
  const upAxis = record.upAxis ?? 'y';
  if (upAxis !== 'y' && upAxis !== 'z') throw new RangeError(`Tracked camera upAxis must be "y" or "z", got ${JSON.stringify(upAxis)}.`);
  const sensorHeight = record.sensorHeight ?? 24;
  if (!Number.isFinite(sensorHeight) || sensorHeight <= 0) {
    throw new RangeError(`Tracked camera sensorHeight must be a positive finite number of millimetres, got ${sensorHeight}.`);
  }
  return { upAxis, sensorHeight };
}

function readFrameNumbers(frames, startFrame) {
  const numbers = frames.map((frame, index) => frame?.frame ?? index);
  for (let index = 0; index < numbers.length; index++) {
    if (!Number.isFinite(numbers[index])) throw new RangeError(`Tracked camera frames[${index}] frame number must be finite, got ${numbers[index]}.`);
    if (index > 0 && numbers[index] <= numbers[index - 1]) {
      throw new RangeError(`Tracked camera frame numbers must increase: frames[${index}] is ${numbers[index]} after ${numbers[index - 1]}.`);
    }
  }
  const origin = startFrame ?? numbers[0];
  if (!Number.isFinite(origin) || origin > numbers[0]) {
    throw new RangeError(`Tracked camera startFrame must be a finite frame number at or before the first frame (${numbers[0]}), got ${startFrame}.`);
  }
  return numbers.map(number => number - origin);
}

// Roll is the turn about the view direction that takes the world up (y) to the camera's own up.
function rollAboutView(forward, cameraUp) {
  const upAlong = forward[1];
  const projected = [-forward[0] * upAlong, 1 - forward[1] * upAlong, -forward[2] * upAlong];
  const projectedLength = Math.hypot(...projected);
  const base = projected.map(value => value / projectedLength);
  const turned = [
    forward[1] * base[2] - forward[2] * base[1],
    forward[2] * base[0] - forward[0] * base[2],
    forward[0] * base[1] - forward[1] * base[0],
  ];
  const dotWith = vector => vector.reduce((sum, value, axis) => sum + value * cameraUp[axis], 0);
  return Math.atan2(dotWith(turned), dotWith(base));
}

function unwrapAngle(angle, previous) {
  if (previous === undefined) return angle;
  const turns = Math.round((previous - angle) / (2 * Math.PI));
  return angle + turns * 2 * Math.PI;
}

function channel(keyframes) {
  return { interpolation: 'LINEAR', keyframes };
}

/**
 * Turns per-frame tracked camera samples into the keys `createCameraPath` takes (eye, target, fov in degrees, roll in radians).
 * Options: scale (uniform, default 1), startFrame (the frame number placed at time 0, default the first frame), targetDistance (default 1).
 * Returns { keys, rotations }: rotations are the unit quaternions in the Y-up world, sign continuous.
 */
export function cameraPathKeysFromTrack(record, { scale = 1, startFrame, targetDistance = 1 } = {}) {
  const { upAxis, sensorHeight } = validateRecord(record);
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError(`Tracked camera scale must be a positive finite number, got ${scale}.`);
  if (!Number.isFinite(targetDistance) || targetDistance <= 0) {
    throw new RangeError(`Tracked camera targetDistance must be a positive finite number, got ${targetDistance}.`);
  }
  const frameOffsets = readFrameNumbers(record.frames, startFrame);
  const poses = record.frames.map((frame, index) => {
    if (!frame || typeof frame !== 'object') throw new TypeError(`Tracked camera frames[${index}] must be an object with position and rotation.`);
    return readPose(frame, `Tracked camera frames[${index}]`, upAxis, scale);
  });
  const lenses = record.frames.map((frame, index) => readLensDegrees(frame, `Tracked camera frames[${index}]`, sensorHeight));
  const lensCount = lenses.filter(lens => lens !== undefined).length;
  if (lensCount !== 0 && lensCount !== lenses.length) {
    throw new RangeError(`Tracked camera gives a lens on ${lensCount} of ${lenses.length} frames; give focalLength or fieldOfView on every frame or on none.`);
  }
  const rotations = keepSignContinuous(poses.map(pose => pose.rotation));
  const times = frameOffsets.map(offset => offset / record.framesPerSecond);
  const eyeKeys = [];
  const targetKeys = [];
  const rollKeys = [];
  let previousRoll;
  rotations.forEach((rotation, index) => {
    const matrix = rotationToMatrix(rotation);
    const forward = [-matrix[0][2], -matrix[1][2], -matrix[2][2]];
    const cameraUp = [matrix[0][1], matrix[1][1], matrix[2][1]];
    if (Math.abs(forward[1]) >= POLE_LIMIT) {
      throw new RangeError(`Tracked camera frames[${index}] looks straight up or down, where roll has no meaning; tilt it slightly.`);
    }
    previousRoll = unwrapAngle(rollAboutView(forward, cameraUp), previousRoll);
    const eye = poses[index].position;
    eyeKeys.push({ time: times[index], value: eye });
    targetKeys.push({ time: times[index], value: eye.map((value, axis) => value + forward[axis] * targetDistance) });
    rollKeys.push({ time: times[index], value: previousRoll });
  });
  const last = times[times.length - 1];
  const keys = {
    duration: last > 0 ? last : 1 / record.framesPerSecond,
    eye: channel(eyeKeys),
    target: channel(targetKeys),
    roll: channel(rollKeys),
  };
  if (lensCount > 0) keys.fov = channel(lenses.map((degrees, index) => ({ time: times[index], value: degrees })));
  return { keys, rotations };
}

function splitNumbers(line, lineNumber) {
  const tokens = line.split(/[\s,;]+/).filter(Boolean);
  const numbers = tokens.map(Number);
  if (numbers.some(number => !Number.isFinite(number))) {
    throw new RangeError(`Tracked camera text line ${lineNumber} holds a value that is not a finite number: "${line}".`);
  }
  return numbers;
}

/**
 * Reads one frame per line: frame, x, y, z, qx, qy, qz, qw and an optional focal length in millimetres.
 * Blank lines and lines starting with # are skipped. Numbers split on spaces, commas or semicolons.
 * The text is passed in; this function reads no file. Options: framesPerSecond (required), sensorHeight, upAxis.
 */
export function parseCameraTrackText(text, { framesPerSecond, sensorHeight, upAxis } = {}) {
  if (typeof text !== 'string') throw new TypeError('Tracked camera text must be a string; read the file in your own code and pass the text.');
  if (text.length > MAX_CAMERA_TRACK_TEXT_LENGTH) {
    throw new RangeError(`Tracked camera text is ${text.length} characters; the limit is ${MAX_CAMERA_TRACK_TEXT_LENGTH}.`);
  }
  const frames = [];
  text.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return;
    const numbers = splitNumbers(line, index + 1);
    if (numbers.length !== 8 && numbers.length !== 9) {
      throw new RangeError(`Tracked camera text line ${index + 1} has ${numbers.length} numbers; pass frame, x, y, z, qx, qy, qz, qw and an optional focal length (8 or 9).`);
    }
    const frame = { frame: numbers[0], position: numbers.slice(1, 4), rotation: numbers.slice(4, 8) };
    if (numbers.length === 9) frame.focalLength = numbers[8];
    frames.push(frame);
    if (frames.length > MAX_CAMERA_TRACK_FRAMES) {
      throw new RangeError(`Tracked camera text has more than ${MAX_CAMERA_TRACK_FRAMES} frames; split the track or drop frames.`);
    }
  });
  const record = { framesPerSecond, frames };
  if (sensorHeight !== undefined) record.sensorHeight = sensorHeight;
  if (upAxis !== undefined) record.upAxis = upAxis;
  return record;
}
