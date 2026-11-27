// The straight side views (Front, Back, Right, Left, Top). Looking along an axis is a state of the viewport only: the view
// shows orthographic projection and a plain drag pans in the view plane, while the saved scene camera keeps its own projection.
// The state ends when the camera is orbited, the projection is switched or the camera no longer looks along the axis.
import { cameraFieldOfView } from './camera.js';

export const AXIS_VIEW_LABELS = Object.freeze({ front: 'Front', back: 'Back', right: 'Right', left: 'Left', top: 'Top', bottom: 'Bottom' });

const LOOKING_ALONG_AXIS_DOT = 0.9999;
const MINIMUM_ORTHO_SCALE = 0.25;
const MAXIMUM_ORTHO_SCALE = 100;

function directionOf(eye, target) {
  const offset = [eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]];
  const length = Math.hypot(...offset) || 1;
  return offset.map(value => value / length);
}

/**
 * The state of a new axis view from the pose it looks from, or null for a preset that is not an axis view. A scene camera that is
 * already orthographic needs no override (`overridesProjection` false).
 */
export function enterAxisView(preset, { eye, target }, sceneCamera) {
  if (!(preset in AXIS_VIEW_LABELS)) return null;
  return { preset, direction: directionOf(eye, target), overridesProjection: sceneCamera.projection !== 'orthographic' };
}

/** True while `camera` still looks along the direction the view was entered with. */
export function axisViewHolds(state, camera) {
  if (!state) return false;
  const current = directionOf(camera.eye, camera.target);
  return current[0] * state.direction[0] + current[1] * state.direction[1] + current[2] * state.direction[2] > LOOKING_ALONG_AXIS_DOT;
}

/**
 * The camera the viewport draws: the scene camera, made orthographic while an axis view overrides its projection. The width
 * is the one the perspective view has at the target, so zooming (which moves the eye) zooms the orthographic view too.
 */
export function axisViewCamera(state, camera, aspect) {
  if (!state?.overridesProjection || !axisViewHolds(state, camera)) return camera;
  const distance = Math.hypot(camera.eye[0] - camera.target[0], camera.eye[1] - camera.target[1], camera.eye[2] - camera.target[2]);
  const width = 2 * distance * Math.tan((cameraFieldOfView(camera, aspect) * Math.PI) / 360);
  return { ...camera, projection: 'orthographic', orthoScale: Math.max(MINIMUM_ORTHO_SCALE, Math.min(MAXIMUM_ORTHO_SCALE, width)) };
}

/** The name of the axis view the camera is in ("Front"), or null; the chip and the readout put it before the projection. */
export function axisViewLabel(state, camera) {
  return axisViewHolds(state, camera) ? AXIS_VIEW_LABELS[state.preset] : null;
}
