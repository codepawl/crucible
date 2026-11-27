import assert from 'node:assert/strict';
import test from 'node:test';
import { CAMERA_FLIGHT, createCameraFlight, poseBetween, turnDirection } from '../src/studio-camera-flight.js';

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} is not ${expected}`);

function fakeController(eye, target) {
  const moves = [];
  const controller = {
    scene: {},
    viewCamera: { eye, target },
    moveViewportCamera(patch) {
      moves.push(patch);
      controller.viewCamera = { ...controller.viewCamera, ...patch };
    },
  };
  return { controller, moves };
}

function manualFrames() {
  const queued = new Map();
  let nextHandle = 1;
  return {
    request: callback => {
      queued.set(nextHandle, callback);
      return nextHandle++;
    },
    cancel: handle => queued.delete(handle),
    run(timestamp) {
      const callbacks = [...queued.values()];
      queued.clear();
      callbacks.forEach(callback => callback(timestamp));
    },
    get pending() {
      return queued.size;
    },
  };
}

test('a turn swings round the point it looks at instead of cutting through it', () => {
  const halfway = poseBetween({ eye: [0, 0, 5], target: [0, 0, 0] }, { eye: [5, 0, 0], target: [0, 0, 0] }, 0.5);
  near(Math.hypot(...halfway.eye), 5, 'the distance holds through the turn');
  near(halfway.eye[0], halfway.eye[2], 'halfway sits between front and right');
  const flipped = turnDirection([0, 0, 1], [0, 0, -1], 0.5);
  near(Math.hypot(...flipped), 1, 'front to back turns round the side, not through the middle');
  const fromAbove = turnDirection([0, 1, 0], [0, -1, 0], 0.5);
  near(Math.hypot(...fromAbove), 1, 'top to bottom turns round the side too');
});

test('a flight glides over frames, lands on the pose, and stops when something else moves the camera', () => {
  const { controller, moves } = fakeController([0, 0, 5], [0, 0, 0]);
  const frames = manualFrames();
  const flight = createCameraFlight({ controller, motionIsReduced: () => false, frames });
  flight.fly({ eye: [5, 0, 0], target: [0, 0, 0] }, { milliseconds: CAMERA_FLIGHT.viewTurnMilliseconds });
  frames.run(0);
  frames.run(CAMERA_FLIGHT.viewTurnMilliseconds / 2);
  assert.ok(moves.length >= 1 && moves.at(-1).eye[0] > 0 && moves.at(-1).eye[2] > 0, 'it is on its way');
  frames.run(CAMERA_FLIGHT.viewTurnMilliseconds);
  assert.deepEqual(controller.viewCamera.eye, [5, 0, 0]);
  assert.equal(frames.pending, 0);

  flight.fly({ eye: [0, 0, 5], target: [0, 0, 0] });
  frames.run(0);
  controller.viewCamera = { eye: [1, 2, 3], target: [0, 0, 0] };
  const movesBefore = moves.length;
  frames.run(50);
  assert.equal(moves.length, movesBefore, 'an orbit in between ends the flight');
});

test('a landing hands back the start pose so the final move is one undo step, and reduced motion lands at once', () => {
  const { controller } = fakeController([0, 0, 5], [0, 0, 0]);
  const frames = manualFrames();
  const flight = createCameraFlight({ controller, motionIsReduced: () => false, frames });
  let cameraAtArrival = null;
  flight.fly({ eye: [5, 0, 0], target: [0, 0, 0] }, { onArrive: () => { cameraAtArrival = controller.viewCamera.eye; } });
  frames.run(0);
  frames.run(10000);
  assert.deepEqual(cameraAtArrival, [0, 0, 5]);

  const reduced = createCameraFlight({ controller, motionIsReduced: () => true, frames });
  reduced.fly({ eye: [0, 3, 0], target: [0, 0, 0] });
  assert.deepEqual(controller.viewCamera.eye, [0, 3, 0]);
  assert.equal(frames.pending, 0);
});
