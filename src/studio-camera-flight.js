// The viewport camera glides to a new pose instead of jumping, so the eye can follow where the view went. It swings around
// the point it looks at rather than cutting through it: the look-at point and the distance blend straight, the direction
// turns along the sphere. Any other camera move (an orbit, undo, a new file) ends the flight at once.

/** How long a flight to a framed object lasts, and the shorter turn to a view along an axis. */
export const CAMERA_FLIGHT = Object.freeze({ frameMilliseconds: 320, viewTurnMilliseconds: 200 });

function subtract(left, right) {
  return left.map((value, axis) => value - right[axis]);
}

function lengthOf(vector) {
  return Math.hypot(...vector);
}

function normalized(vector) {
  const length = lengthOf(vector) || 1;
  return vector.map(value => value / length);
}

function cross(left, right) {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

function blend(start, end, progress) {
  return start.map((value, axis) => value + (end[axis] - value) * progress);
}

// Opposite directions have no single shortest turn, so the turn goes the long way round the world's up axis, or round X when looking straight up or down.
function turnAxisFor(direction) {
  const around = Math.abs(direction[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
  return normalized(cross(direction, around));
}

/** The direction `progress` of the way from one unit direction to another along the sphere. */
export function turnDirection(fromDirection, toDirection, progress) {
  const dot = Math.max(-1, Math.min(1, fromDirection.reduce((sum, value, axis) => sum + value * toDirection[axis], 0)));
  const angle = Math.acos(dot);
  if (angle < 1e-4) return blend(fromDirection, toDirection, progress);
  if (Math.PI - angle < 1e-3) {
    const side = turnAxisFor(fromDirection);
    const turned = progress * Math.PI;
    return fromDirection.map((value, axis) => value * Math.cos(turned) + side[axis] * Math.sin(turned));
  }
  const fromWeight = Math.sin((1 - progress) * angle) / Math.sin(angle);
  const toWeight = Math.sin(progress * angle) / Math.sin(angle);
  return fromDirection.map((value, axis) => value * fromWeight + toDirection[axis] * toWeight);
}

/** The camera `progress` of the way between two poses ({eye, target, orthoScale?}). */
export function poseBetween(from, to, progress) {
  const fromOffset = subtract(from.eye, from.target);
  const toOffset = subtract(to.eye, to.target);
  const target = blend(from.target, to.target, progress);
  const distance = lengthOf(fromOffset) + (lengthOf(toOffset) - lengthOf(fromOffset)) * progress;
  const direction = turnDirection(normalized(fromOffset), normalized(toOffset), progress);
  const pose = { eye: target.map((value, axis) => value + direction[axis] * distance), target };
  if (to.orthoScale !== undefined) pose.orthoScale = from.orthoScale + (to.orthoScale - from.orthoScale) * progress;
  return pose;
}

/**
 * The flight of one controller's viewport camera. `fly(to, {milliseconds, onArrive})` glides there; `onArrive` runs instead of
 * the last frame, with the camera back at its start, so it can make the move that lands as one undo step. With reduced
 * motion, or with no animation frames, it lands at once.
 */
export function createCameraFlight({ controller, motionIsReduced, frames = null }) {
  let handle = 0;
  // The page's animation frames are read at each flight, so a host that sets them up later still animates.
  const frameSource = () => frames ?? (typeof globalThis.requestAnimationFrame === 'function'
    ? { request: callback => globalThis.requestAnimationFrame(callback), cancel: frameHandle => globalThis.cancelAnimationFrame(frameHandle) }
    : null);

  function stop() {
    if (handle) frameSource()?.cancel(handle);
    handle = 0;
  }

  function fly(to, { milliseconds = CAMERA_FLIGHT.frameMilliseconds, onArrive = null } = {}) {
    stop();
    const camera = controller.viewCamera;
    const from = { eye: [...camera.eye], target: [...camera.target], orthoScale: camera.orthoScale ?? 4 };
    const land = () => {
      if (!onArrive) {
        controller.moveViewportCamera(to);
        return;
      }
      controller.moveViewportCamera({ eye: from.eye, target: from.target });
      onArrive();
    };
    const source = frameSource();
    if (motionIsReduced() || !source) {
      land();
      return;
    }
    const flownScene = controller.scene;
    const signature = () => `${controller.viewCamera.eye}|${controller.viewCamera.target}`;
    let lastSignature = signature();
    let startTime = null;
    const step = timestamp => {
      if (controller.scene !== flownScene || signature() !== lastSignature) {
        handle = 0;
        return;
      }
      startTime ??= timestamp;
      const elapsed = Math.min(1, (timestamp - startTime) / milliseconds);
      handle = 0;
      if (elapsed === 1) {
        land();
        return;
      }
      controller.moveViewportCamera(poseBetween(from, to, 1 - (1 - elapsed) ** 3));
      lastSignature = signature();
      handle = source.request(step);
    };
    handle = source.request(step);
  }

  return { fly, stop };
}
