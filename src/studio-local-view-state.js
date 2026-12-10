// Local view and the clip box of the Studio viewport (#3873): what the viewport draws and lets a person pick, apart from the
// scene. Both are view state. They never touch the recipe, the history or the dirty flag, and saving or exporting writes the
// whole scene. This file holds the pure transitions and the part filter; studio-local-view.js holds the commands and the bar.
import { collectDescendantIds } from './studio-parenting.js';

let nextViewId = 1;
export const MAXIMUM_CLIP_PLANES = 4;
export const CLIP_MARGIN_SHARE = 0.05;
export const CLIP_MINIMUM_MARGIN = 0.05;
const SCAN_PART_SUFFIX = /\/\d+$/;

/**
 * Starts a local view on the chosen nodes (and everything under them). `hiddenIds` holds every other node that exists now,
 * so a node added later is not in it and joins the view. Returns the view, or throws when nothing is chosen.
 * @param {{ id: string, parent?: string, geometry?: unknown }[]} nodes
 * @param {string[]} selectedIds
 * @param {object} camera The camera to put back on exit.
 */
export function enterLocalView(nodes, selectedIds, camera) {
  const known = new Set(nodes.map(node => node.id));
  const chosen = selectedIds.filter(id => known.has(id));
  if (chosen.length === 0) throw new RangeError('Local view needs at least one selected part. Fix: select one or more parts, then run Local view.');
  const members = collectDescendantIds(nodes, chosen);
  const hiddenIds = new Set(nodes.filter(node => !members.has(node.id)).map(node => node.id));
  const drawn = nodes.filter(node => members.has(node.id) && node.geometry !== undefined).length;
  return Object.freeze({ id: nextViewId++, hiddenIds, partCount: drawn > 0 ? drawn : members.size, camera: structuredClone(camera) });
}

/** Ends a local view: no view, and the camera it saved. */
export function exitLocalView(view) {
  if (!view) throw new RangeError('There is no local view to leave.');
  return { view: null, camera: view.camera };
}

/** The label of the bar: "Local view: 2 parts". */
export function localViewLabel(view) {
  return `Local view: ${view.partCount} ${view.partCount === 1 ? 'part' : 'parts'}`;
}

/** True when a scene part belongs to a node a local view hides. A node the view has not seen is not hidden. */
export function partIsOutsideLocalView(view, part) {
  if (!view || typeof part?.name !== 'string') return false;
  const { hiddenIds } = view;
  return hiddenIds.has(part.name) || hiddenIds.has(part.name.replace(SCAN_PART_SUFFIX, '')) || (part.group !== undefined && hiddenIds.has(part.group));
}

/** True when a recipe node is hidden by a local view. */
export function nodeIsOutsideLocalView(view, nodeId) {
  return Boolean(view) && view.hiddenIds.has(nodeId);
}

/**
 * The planes that keep the inside of a box grown by a margin. A renderer applies 4 planes, so the box is cut on its two
 * x sides and its two z sides and stays open above and below. Each plane keeps a point p when dot(normal, p) + constant >= 0.
 * @param {{ min: number[], max: number[] }} bounds
 * @returns {{ normal: number[], constant: number }[]}
 */
export function clipPlanesForBounds(bounds, { marginShare = CLIP_MARGIN_SHARE, minimumMargin = CLIP_MINIMUM_MARGIN } = {}) {
  if (!bounds || bounds.min?.length !== 3 || bounds.max?.length !== 3 || [...bounds.min, ...bounds.max].some(value => !Number.isFinite(value))) {
    throw new TypeError('A clip box needs bounds as { min: [x, y, z], max: [x, y, z] } with finite numbers. Fix: pass the bounds of the selection or of the visible parts.');
  }
  const diagonal = Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
  const margin = Math.max(minimumMargin, diagonal * marginShare);
  const planes = [];
  for (const axis of [0, 2]) {
    const low = [0, 0, 0];
    const high = [0, 0, 0];
    low[axis] = 1;
    high[axis] = -1;
    planes.push({ normal: low, constant: -(bounds.min[axis] - margin) });
    planes.push({ normal: high, constant: bounds.max[axis] + margin });
  }
  return planes;
}

/** True when a world point survives every plane. */
export function clipKeepsPoint(planes, point) {
  return planes.every(plane => plane.normal[0] * point[0] + plane.normal[1] * point[1] + plane.normal[2] * point[2] + plane.constant >= 0);
}

/** The words of the clip bar for a box. */
export function clipLabel(planes) {
  return planes.length === 0 ? 'Clip box off' : 'Clip box on';
}

const hiddenStandIns = new WeakMap();

/** A clip box as view state: the planes in one array the renderer reads, and the id that tells the viewport to rebuild. */
export function createClipBox(bounds, options) {
  return Object.freeze({ id: nextViewId++, planes: clipPlanesForBounds(bounds, options), standIns: new WeakMap() });
}

/** The key that changes when the viewport must replace its parts. */
export function viewStateKey(state) {
  return `${state.localView?.id ?? 0}|${state.clipBox?.id ?? 0}`;
}

/**
 * The parts the viewport draws and picks. A hidden part goes to the renderer as a stand-in that reads everything from the
 * real part and answers `visible: false`; a clipped part is a stand-in that carries the clip planes. Stand-ins are made once
 * per part, because the renderer knows a part by identity. With no view state the same array comes back.
 */
export function partsForViewState(parts, state) {
  const { localView, clipBox } = state;
  if (!localView && !clipBox) return parts;
  const clipStandIns = clipBox?.standIns;
  return parts.map(part => {
    if (partIsOutsideLocalView(localView, part)) {
      if (!hiddenStandIns.has(part)) hiddenStandIns.set(part, Object.create(part, { visible: { value: false } }));
      return hiddenStandIns.get(part);
    }
    if (!clipBox) return part;
    if (!clipStandIns.has(part)) clipStandIns.set(part, Object.create(part, { clipPlanes: { value: clipBox.planes } }));
    return clipStandIns.get(part);
  });
}

// The one view state of the page, read by the controller (picking), the shading parts and the commands.
const pageState = { localView: null, clipBox: null };

export const viewStateOfPage = () => pageState;

/** Sets the local view and the clip box of the page. Pass the fields to change. */
export function setViewStateOfPage(change) {
  if ('localView' in change) pageState.localView = change.localView;
  if ('clipBox' in change) pageState.clipBox = change.clipBox;
  return pageState;
}

/** `ignorePart` for picking: a part the scene marks unselectable, or one outside the local view. */
export const isUnpickablePart = part => part.properties?.selectable === false || partIsOutsideLocalView(pageState.localView, part);

const FRAME_MARGIN = 1.15;
const FRAME_MINIMUM_RADIUS = 0.25;
const roundPose = value => Math.round(value * 10000) / 10000;

/** The box that holds every box in the list, or null for an empty list. */
export function unionOfBounds(boundsList) {
  const boxes = boundsList.filter(Boolean);
  if (boxes.length === 0) return null;
  return {
    min: [0, 1, 2].map(axis => Math.min(...boxes.map(box => box.min[axis]))),
    max: [0, 1, 2].map(axis => Math.max(...boxes.map(box => box.max[axis]))),
  };
}

/** The camera fields a view needs to put the camera back: the eye, the target and, for an orthographic view, its scale. */
export function viewPoseOf(camera) {
  const pose = { eye: [...camera.eye], target: [...camera.target] };
  if (camera.orthoScale !== undefined) pose.orthoScale = camera.orthoScale;
  return pose;
}

/**
 * A pose that frames a box and keeps the direction the camera looks from, as Frame selection does for one object.
 * @param {{ min: number[], max: number[] }} bounds
 * @param {{ eye: number[], target: number[], projection?: string, fov?: number }} camera
 */
export function framePoseForBounds(bounds, camera) {
  const target = [0, 1, 2].map(axis => (bounds.min[axis] + bounds.max[axis]) / 2);
  const radius = Math.max(FRAME_MINIMUM_RADIUS, Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]) / 2);
  const offset = [0, 1, 2].map(axis => camera.eye[axis] - camera.target[axis]);
  const length = Math.hypot(...offset);
  const fallback = Math.hypot(0.5, 0.4, 0.8);
  const direction = length < 1e-6 ? [0.5 / fallback, 0.4 / fallback, 0.8 / fallback] : offset.map(value => value / length);
  if (camera.projection === 'orthographic') {
    const distance = Math.max(length, radius * 2);
    return { target: target.map(roundPose), eye: target.map((value, axis) => roundPose(value + direction[axis] * distance)), orthoScale: roundPose(Math.max(0.25, Math.min(100, radius * 2 * FRAME_MARGIN))) };
  }
  const halfAngle = Math.atan(Math.tan(((camera.fov ?? 45) * Math.PI) / 360));
  const distance = (radius * FRAME_MARGIN) / Math.sin(halfAngle);
  return { target: target.map(roundPose), eye: target.map((value, axis) => roundPose(value + direction[axis] * distance)) };
}
