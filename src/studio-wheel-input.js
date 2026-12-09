// What a turn of the wheel does over the Studio viewport, read from the wheel rows of the keymap preset: zoom toward the
// pointer, pan sideways or up and down, or step the timeline by one frame.
import { findWheelAction } from './studio-mouse-presets.js';

const ZOOM_PER_PIXEL = 0.0012;
const PINCH_ZOOM_PER_PIXEL = 0.01;
const TRACKPAD_ZOOM_PER_PIXEL = 0.0025;
const TRACKPAD_ORBIT_PER_PIXEL = 0.006;
const TRACKPAD_PAN_PER_PIXEL = 0.0018;
const TRACKPAD_LATCH_MS = 450;
const PINCH_LATCH_MS = 300;
const NOTCHED_WHEEL_BREAK_MS = 180;
const LARGEST_ZOOM_STEP = 0.35;
const PAN_PER_PIXEL = 0.0006;

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function subtract(first, second) {
  return first.map((value, axis) => value - second[axis]);
}

function normalize(vector) {
  const length = Math.hypot(...vector) || 1;
  return vector.map(value => value / length);
}

// The point of a pixel's ray that lies `depth` in front of the eye along the view direction.
function pointAtDepth(ray, eye, viewDirection, depth) {
  const reach = (depth - dot(subtract(ray.origin, eye), viewDirection)) / dot(ray.direction, viewDirection);
  return ray.origin.map((value, axis) => value + ray.direction[axis] * reach);
}

/**
 * Zooms by `zoomScale` and moves the view so the point that was under the pointer stays under it. The point is the surface
 * hit, or the spot on the ray as far from the camera as the view centre when the pointer is over empty space.
 */
export function zoomTowardPointer(controller, pointer, zoomScale) {
  if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) {
    controller.orbitCamera({ zoomScale });
    return;
  }
  const before = controller.viewCamera;
  const beforeDirection = normalize(subtract(before.target, before.eye));
  const anchor = controller.surfacePointAt(pointer.x, pointer.y)
    ?? pointAtDepth(controller.screenRay(pointer.x, pointer.y), before.eye, beforeDirection, dot(subtract(before.target, before.eye), beforeDirection));
  controller.orbitCamera({ zoomScale });
  const after = controller.viewCamera;
  const afterDirection = normalize(subtract(after.target, after.eye));
  const underPointer = pointAtDepth(controller.screenRay(pointer.x, pointer.y), after.eye, afterDirection, dot(subtract(anchor, after.eye), afterDirection));
  const shift = subtract(anchor, underPointer);
  controller.moveViewportCamera({ eye: after.eye.map((value, axis) => value + shift[axis]), target: after.target.map((value, axis) => value + shift[axis]) });
}

/**
 * `getWheelMap()` gives the wheel rows in force, `getZoomDirection()` 'normal' or 'inverted', `getTrackpadNavigation()`
 * ('auto' | 'trackpad' | 'mouse'), `localCoordinates(event)` the pointer in the viewport and `scrubInput` the timeline slider.
 */
export function createWheelInput({ controller, getWheelMap, getZoomDirection, getTrackpadNavigation = () => 'auto', localCoordinates, scrubInput, stopFlight }) {
  let lastTrackpadAt = 0;
  let lastPinchAt = 0;

  function stepTimeline(direction) {
    if (scrubInput.disabled) return;
    const frameSeconds = Number(scrubInput.step) || 0.02;
    const nextTime = Math.min(Number(scrubInput.max), Math.max(0, controller.motionTime + direction * frameSeconds));
    controller.setMotionTime(Math.round(nextTime * 1000) / 1000);
  }

  function applyZoom(event, amount, sensitivity) {
    const sign = getZoomDirection() === 'inverted' ? -1 : 1;
    const zoomScale = 1 + Math.max(-LARGEST_ZOOM_STEP, Math.min(LARGEST_ZOOM_STEP, amount * sensitivity * sign));
    zoomTowardPointer(controller, localCoordinates(event), zoomScale);
  }

  function isTrackpadPinch(event, mode, now) {
    if (!event.ctrlKey || event.altKey || event.metaKey || (event.deltaMode ?? 0) !== 0) return false;
    const deltaY = event.deltaY || 0;
    if (mode === 'trackpad') return true;
    if (!Number.isInteger(deltaY)) return true;
    if (deltaY !== 0 && Math.abs(deltaY) < 40) return true;
    return now - lastPinchAt < PINCH_LATCH_MS && Math.abs(deltaY) < 90;
  }

  function isTrackpadScroll(event, mode, now) {
    if (mode === 'mouse') return false;
    if (mode === 'trackpad') return true;
    if ((event.deltaMode ?? 0) !== 0) {
      lastTrackpadAt = 0;
      return false;
    }
    const deltaX = event.deltaX || 0;
    const deltaY = event.deltaY || 0;
    const wheelDeltaY = event.wheelDeltaY;
    const hasWheelDelta = typeof wheelDeltaY === 'number' && wheelDeltaY !== 0;
    const notchedMouse = deltaX === 0 && Number.isInteger(deltaY) && Math.abs(deltaY) >= 50 && (!hasWheelDelta || Math.abs(wheelDeltaY) % 120 === 0);
    if (notchedMouse && now - lastTrackpadAt > NOTCHED_WHEEL_BREAK_MS) {
      lastTrackpadAt = 0;
      return false;
    }
    const trackpadLike = (deltaX !== 0 && deltaY !== 0)
      || (!event.shiftKey && deltaX !== 0)
      || (Math.abs(deltaY) > 0 && Math.abs(deltaY) < 40)
      || !Number.isInteger(deltaY)
      || !Number.isInteger(deltaX)
      || (hasWheelDelta && Math.abs(wheelDeltaY) % 120 !== 0)
      || (now - lastTrackpadAt < TRACKPAD_LATCH_MS);
    if (trackpadLike) {
      lastTrackpadAt = now;
      return true;
    }
    return false;
  }

  const actions = {
    'view.zoom': (event, amount) => applyZoom(event, amount, ZOOM_PER_PIXEL),
    'view.panHorizontal': (_event, amount) => controller.orbitCamera({ panX: amount * PAN_PER_PIXEL }),
    'view.panVertical': (_event, amount) => controller.orbitCamera({ panY: -amount * PAN_PER_PIXEL }),
    'timeline.step': (_event, amount) => stepTimeline(Math.sign(amount)),
  };

  /** Runs the trackpad gesture or mouse wheel action for this turn; returns false when unbound. */
  function handle(event) {
    const mode = getTrackpadNavigation() ?? 'auto';
    const now = Number.isFinite(event.timeStamp) && event.timeStamp > 0 ? event.timeStamp : Date.now();
    const deltaX = event.deltaX || 0;
    const deltaY = event.deltaY || 0;
    if (isTrackpadPinch(event, mode, now)) {
      lastPinchAt = now;
      stopFlight();
      applyZoom(event, deltaY, PINCH_ZOOM_PER_PIXEL);
      return true;
    }
    if (isTrackpadScroll(event, mode, now)) {
      if (event.altKey) {
        stepTimeline(Math.sign(deltaY || deltaX));
        return true;
      }
      stopFlight();
      if (event.metaKey || event.ctrlKey) {
        applyZoom(event, deltaY || deltaX, TRACKPAD_ZOOM_PER_PIXEL);
        return true;
      }
      if (event.shiftKey) {
        controller.orbitCamera({ panX: deltaX * TRACKPAD_PAN_PER_PIXEL, panY: -deltaY * TRACKPAD_PAN_PER_PIXEL });
        return true;
      }
      controller.orbitCamera({ deltaAzimuth: deltaX * TRACKPAD_ORBIT_PER_PIXEL, deltaElevation: -deltaY * TRACKPAD_ORBIT_PER_PIXEL });
      return true;
    }
    const action = findWheelAction(getWheelMap(), { shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey || event.metaKey });
    if (!action) return false;
    // A browser turns Shift + wheel into a sideways scroll, so the amount is whichever of the two axes moved.
    const amount = deltaY || deltaX;
    if (action !== 'timeline.step') stopFlight();
    actions[action](event, amount);
    return true;
  }

  return { handle };
}
