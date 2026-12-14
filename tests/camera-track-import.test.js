import test from 'node:test';
import assert from 'node:assert/strict';
import * as meshModule from '../src/mesh.js';
import { loadCameraTrackImport } from '../src/mesh.js';
import { createCameraPath } from '../src/camera-path.js';
import {
  cameraPathKeysFromTrack,
  parseCameraTrackText,
  MAX_CAMERA_TRACK_FRAMES,
} from '../src/camera-track-import.js';

const HALF_ROOT = Math.SQRT1_2;
const FPS = 24;

function yaw(degrees) {
  const half = degrees * Math.PI / 360;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

function threeFrameRecord(extra = {}) {
  return {
    framesPerSecond: FPS,
    frames: [
      { frame: 1, position: [0, 0, 0], rotation: yaw(0) },
      { frame: 2, position: [1, 0, 0], rotation: yaw(45) },
      { frame: 3, position: [2, 0, 0], rotation: yaw(90) },
    ],
    ...extra,
  };
}

function assertClose(actual, expected, message, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < tolerance, `${message}: ${Array.from(actual)} vs ${expected}`));
}

test('a 3 frame track with a 90 degree yaw samples to the input poses at the key times', () => {
  const { keys } = cameraPathKeysFromTrack(threeFrameRecord());
  assert.equal(keys.duration, 2 / FPS);
  const path = createCameraPath(keys);
  // A camera looks down -z; a yaw of theta about +y turns its view to (-sin, 0, -cos).
  const expectedForward = [[0, 0, -1], [-HALF_ROOT, 0, -HALF_ROOT], [-1, 0, 0]];
  for (let index = 0; index < 3; index++) {
    const pose = path.sample(index / FPS);
    const eye = [index, 0, 0];
    assertClose(pose.eye, eye, `eye at key ${index}`);
    assertClose(pose.target, eye.map((value, axis) => value + expectedForward[index][axis]), `target at key ${index}`);
    assertClose(pose.up, [0, 1, 0], `up at key ${index}`);
  }
  assert.equal(keys.fov, undefined, 'no lens given, so the path keeps its own default');
});

test('startFrame moves time zero and a frame before it is refused', () => {
  const { keys } = cameraPathKeysFromTrack(threeFrameRecord(), { startFrame: 0 });
  assert.deepEqual(keys.eye.keyframes.map(key => key.time), [1 / FPS, 2 / FPS, 3 / FPS]);
  assert.equal(keys.duration, 3 / FPS);
  assert.throws(() => cameraPathKeysFromTrack(threeFrameRecord(), { startFrame: 2 }), /startFrame .* at or before the first frame \(1\)/);
});

test('scale multiplies positions only and targetDistance sets the target length', () => {
  const { keys } = cameraPathKeysFromTrack(threeFrameRecord(), { scale: 2.5, targetDistance: 4 });
  assert.deepEqual(keys.eye.keyframes[2].value, [5, 0, 0]);
  assertClose(keys.target.keyframes[2].value, [5 - 4, 0, 0], 'target is eye plus 4 along the view');
});

test('Z-up input becomes Y-up: a known position and a known rotation', () => {
  const lookingAlongPlusY = [Math.sin(Math.PI / 4), 0, 0, Math.cos(Math.PI / 4)];
  const record = { framesPerSecond: FPS, upAxis: 'z', frames: [{ position: [1, 2, 3], rotation: lookingAlongPlusY }] };
  const { keys, rotations } = cameraPathKeysFromTrack(record);
  // (x, y, z) -> (x, z, -y)
  assertClose(keys.eye.keyframes[0].value, [1, 3, -2], 'position');
  // Rx(90) in a Z-up world looks along world +y and keeps +z up; in the Y-up world that is the identity view down -z.
  assertClose(rotations[0], [0, 0, 0, 1], 'rotation', 1e-12);
  assertClose(keys.target.keyframes[0].value, [1, 3, -3], 'target is one unit down -z from the eye');
  assert.equal(keys.roll.keyframes[0].value, 0);
});

test('Z-up identity rotation looks straight down, which has no roll and is refused', () => {
  const record = { framesPerSecond: FPS, upAxis: 'z', frames: [{ position: [0, 0, 0], rotation: [0, 0, 0, 1] }] };
  assert.throws(() => cameraPathKeysFromTrack(record), /looks straight up or down/);
});

test('a 4x4 camera to world matrix gives the same keys as the quaternion', () => {
  const matrix = [[0, 0, 1, 7], [0, 1, 0, 8], [-1, 0, 0, 9], [0, 0, 0, 1]]; // yaw of +90 degrees about y
  const fromMatrix = cameraPathKeysFromTrack({ framesPerSecond: FPS, frames: [{ matrix }] });
  const fromQuaternion = cameraPathKeysFromTrack({ framesPerSecond: FPS, frames: [{ position: [7, 8, 9], rotation: yaw(90) }] });
  assertClose(fromMatrix.keys.eye.keyframes[0].value, [7, 8, 9], 'eye from the matrix translation');
  assertClose(fromMatrix.keys.target.keyframes[0].value, fromQuaternion.keys.target.keyframes[0].value, 'target');
  assertClose(fromMatrix.rotations[0], fromQuaternion.rotations[0], 'rotation', 1e-12);
  const threeByThree = cameraPathKeysFromTrack({ framesPerSecond: FPS, frames: [{ position: [7, 8, 9], matrix: matrix.slice(0, 3).map(row => row.slice(0, 3)) }] });
  assertClose(threeByThree.rotations[0], fromQuaternion.rotations[0], '3x3 rotation', 1e-12);
});

test('quaternions are normalised and kept sign continuous', () => {
  const record = threeFrameRecord();
  record.frames[0].rotation = [0, 0, 0, 2];
  record.frames[1].rotation = yaw(45).map(value => -value * 3);
  const { rotations } = cameraPathKeysFromTrack(record);
  assertClose(rotations[0], [0, 0, 0, 1], 'first is unit length');
  for (let index = 0; index < 3; index++) {
    assert.ok(Math.abs(Math.hypot(...rotations[index]) - 1) < 1e-12);
  }
  const dot = rotations[0].reduce((sum, value, axis) => sum + value * rotations[1][axis], 0);
  assert.ok(dot > 0, 'the negated input quaternion was flipped back next to its neighbour');
  assertClose(rotations[1], yaw(45), 'same rotation as the positive form');
});

test('roll about the view direction is recovered and unwrapped', () => {
  const rolled = angle => {
    const half = angle / 2;
    return [0, 0, Math.sin(half), Math.cos(half)];
  };
  const record = { framesPerSecond: FPS, frames: [rolled(0.5), rolled(3.0), rolled(-3.0)].map(rotation => ({ position: [0, 0, 0], rotation })) };
  const { keys } = cameraPathKeysFromTrack(record);
  // A turn of +theta about the view axis (+z, looking down -z) is a roll of -theta about the view direction.
  assertClose(keys.roll.keyframes.map(key => key.value), [-0.5, -3.0, 3.0 - 2 * Math.PI], 'roll values: the last would jump to +3.0, so it is unwrapped to 3.0 - 2 pi', 1e-9);
  const path = createCameraPath(keys);
  const up = path.sample(0).up;
  assertClose(up, [-Math.sin(0.5), Math.cos(0.5), 0], 'up of a camera rolled 0.5 rad about its view axis');
});

test('focal length 50 mm on a 24 mm sensor gives a vertical field of view of 2 atan(12 / 50)', () => {
  const record = threeFrameRecord({ sensorHeight: 24 });
  record.frames.forEach(frame => { frame.focalLength = 50; });
  const { keys } = cameraPathKeysFromTrack(record);
  const expectedDegrees = 2 * Math.atan(12 / 50) * 180 / Math.PI;
  assert.ok(Math.abs(expectedDegrees - 26.991) < 1e-3);
  keys.fov.keyframes.forEach(key => assert.ok(Math.abs(key.value - expectedDegrees) < 1e-12));
  assert.ok(Math.abs(createCameraPath(keys).sample(1 / FPS).fov - expectedDegrees) < 1e-12);
});

test('the sensor height changes the field of view and fieldOfView takes radians', () => {
  const wide = threeFrameRecord({ sensorHeight: 36 });
  wide.frames.forEach(frame => { frame.focalLength = 50; });
  assert.ok(Math.abs(cameraPathKeysFromTrack(wide).keys.fov.keyframes[0].value - 2 * Math.atan(18 / 50) * 180 / Math.PI) < 1e-12);
  const radians = threeFrameRecord();
  radians.frames.forEach((frame, index) => { frame.fieldOfView = 0.5 + index * 0.25; });
  const degrees = cameraPathKeysFromTrack(radians).keys.fov.keyframes.map(key => key.value);
  assertClose(degrees, [0.5, 0.75, 1.0].map(value => value * 180 / Math.PI), 'fov in degrees');
});

test('the text parser reads a 3 line table, skipping comments and blank lines', () => {
  const text = [
    '# frame x y z qx qy qz qw focal',
    '1 0 0 0 0 0 0 1 50',
    '',
    '2, 1, 0, 0, 0, 0.3826834323650898, 0, 0.9238795325112867, 50',
    '3;2;0;0;0;0.7071067811865476;0;0.7071067811865476;50',
  ].join('\r\n');
  const record = parseCameraTrackText(text, { framesPerSecond: 24, sensorHeight: 24 });
  assert.equal(record.framesPerSecond, 24);
  assert.equal(record.sensorHeight, 24);
  assert.deepEqual(record.frames[1], { frame: 2, position: [1, 0, 0], rotation: [0, 0.3826834323650898, 0, 0.9238795325112867], focalLength: 50 });
  const { keys } = cameraPathKeysFromTrack(record);
  const reference = cameraPathKeysFromTrack(threeFrameRecord()).keys;
  assertClose(keys.target.keyframes[2].value, reference.target.keyframes[2].value, 'same camera as the record form');
  assert.equal(keys.fov.keyframes.length, 3);
});

test('the text parser refuses bad lines with the line number', () => {
  const options = { framesPerSecond: 24 };
  assert.throws(() => parseCameraTrackText('1 0 0 0 0 0 0', options), /line 1 has 7 numbers/);
  assert.throws(() => parseCameraTrackText('1 0 0 0 0 0 0 1\n2 0 0 x 0 0 0 1', options), /line 2 .* not a finite number/);
  assert.throws(() => parseCameraTrackText('1 0 0 0 0 0 0 1\n2 0 0 NaN 0 0 0 1', options), /line 2/);
  assert.throws(() => parseCameraTrackText(42, options), /must be a string/);
  const oversized = Array.from({ length: MAX_CAMERA_TRACK_FRAMES + 1 }, (unused, index) => `${index} 0 0 0 0 0 0 1`).join('\n');
  assert.throws(() => parseCameraTrackText(oversized, options), /more than 20000 frames/);
});

test('refusals: non-finite numbers, frame order, zero quaternion, scale, shear, too many frames, lens range', () => {
  const withFrame = patch => ({ framesPerSecond: FPS, frames: [{ position: [0, 0, 0], rotation: yaw(0), ...patch }] });
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ position: [0, Infinity, 0] })), /position must be \[x, y, z\] of three finite/);
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ rotation: [0, 0, NaN, 1] })), /rotation must be a quaternion/);
  assert.throws(() => cameraPathKeysFromTrack({ ...withFrame({}), framesPerSecond: 0 }), /framesPerSecond must be a positive/);
  assert.throws(() => cameraPathKeysFromTrack({ ...withFrame({}), framesPerSecond: NaN }), /framesPerSecond/);

  const backwards = threeFrameRecord();
  backwards.frames[1].frame = 5;
  backwards.frames[2].frame = 4;
  assert.throws(() => cameraPathKeysFromTrack(backwards), /frame numbers must increase: frames\[2\] is 4 after 5/);
  const repeated = threeFrameRecord();
  repeated.frames[1].frame = 1;
  assert.throws(() => cameraPathKeysFromTrack(repeated), /must increase/);

  assert.throws(() => cameraPathKeysFromTrack(withFrame({ rotation: [0, 0, 0, 0] })), /zero quaternion/);
  const scaled = [[2, 0, 0], [0, 2, 0], [0, 0, 2]];
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ rotation: undefined, matrix: scaled })), /has scale/);
  const sheared = [[1, 0.5, 0], [0, 1, 0], [0, 0, 1]];
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ rotation: undefined, matrix: sheared })), /shear|scale/);
  const mirrored = [[-1, 0, 0], [0, 1, 0], [0, 0, 1]];
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ rotation: undefined, matrix: mirrored })), /mirrors/);

  const tooMany = { framesPerSecond: FPS, frames: Array.from({ length: MAX_CAMERA_TRACK_FRAMES + 1 }, () => ({ position: [0, 0, 0], rotation: yaw(0) })) };
  assert.throws(() => cameraPathKeysFromTrack(tooMany), /limit is 20000/);

  assert.throws(() => cameraPathKeysFromTrack(withFrame({ focalLength: 0 })), /focalLength must be a positive/);
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ focalLength: -5 })), /focalLength must be a positive/);
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ fieldOfView: Math.PI })), /below 180/);
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ fieldOfView: 0 })), /above 0/);
  assert.throws(() => cameraPathKeysFromTrack(withFrame({ focalLength: 50, fieldOfView: 1 })), /both focalLength and fieldOfView/);
});

test('a lens on some frames only is refused and a bad upAxis is named', () => {
  const partial = threeFrameRecord();
  partial.frames[0].focalLength = 35;
  assert.throws(() => cameraPathKeysFromTrack(partial), /lens on 1 of 3 frames/);
  assert.throws(() => cameraPathKeysFromTrack(threeFrameRecord({ upAxis: 'x' })), /upAxis must be "y" or "z"/);
});

test('inputs are not mutated and the same input gives the same keys', () => {
  const record = threeFrameRecord();
  record.frames[1].rotation = yaw(45).map(value => -value);
  const before = JSON.stringify(record);
  const first = cameraPathKeysFromTrack(record);
  const second = cameraPathKeysFromTrack(record);
  assert.equal(JSON.stringify(record), before);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test('loadCameraTrackImport gives the functions and the mesh entry does not export them statically', async () => {
  const loaded = await loadCameraTrackImport();
  assert.equal(loaded.cameraPathKeysFromTrack, cameraPathKeysFromTrack);
  assert.equal(loaded.parseCameraTrackText, parseCameraTrackText);
  assert.equal(meshModule.cameraPathKeysFromTrack, undefined);
});
