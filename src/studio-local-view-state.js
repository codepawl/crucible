// Local view of the Studio viewport (#3873): what the viewport draws and lets a person pick, apart from the scene. It is view
// state kept per Studio. It never touches the recipe, the history or the dirty flag, and saving or exporting writes the whole scene. This
// file holds the pure transitions and the part filter; studio-local-view.js holds the command and the bar.
import { clippedStandIn } from './studio-clip-region-state.js';

export { nodeIsOutsideClipRegion, raycastInRegion } from './studio-clip-region-state.js';
import { collectDescendantIds } from './studio-parenting.js';

let nextViewId = 1;
const SCAN_PART_SUFFIX = /\/\d+$/;
const hiddenStandIns = new WeakMap();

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
  return Object.freeze({ id: nextViewId++, hiddenIds, partCount: countDrawnNodes(nodes, members), camera: structuredClone(camera) });
}

function countDrawnNodes(nodes, members) {
  const drawn = nodes.filter(node => members.has(node.id) && (node.geometry !== undefined || (node.geo !== undefined && node.geo !== null))).length;
  return drawn > 0 ? drawn : members.size;
}

/** The view with the chosen nodes (and everything under them) taken in, as when a person selects a hidden part in the Scene list. */
export function addToLocalView(view, nodes, ids) {
  const joining = collectDescendantIds(nodes, ids.filter(id => view.hiddenIds.has(id)));
  if (joining.size === 0) return view;
  const hiddenIds = new Set([...view.hiddenIds].filter(id => !joining.has(id)));
  const members = new Set(nodes.map(node => node.id).filter(id => !hiddenIds.has(id)));
  return Object.freeze({ ...view, id: nextViewId++, hiddenIds, partCount: countDrawnNodes(nodes, members) });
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

/** The key that changes when the viewport must replace its parts. */
export function viewStateKey(state) {
  return `${state.localView?.id ?? 0}|${state.clipRegion?.id ?? 0}`;
}

/**
 * The parts the viewport draws and picks. A part outside the local view goes to the renderer as a stand-in that reads
 * everything from the real part and answers `visible: false`; stand-ins are made once per part, because the renderer knows a
 * part by identity. With no local view the same array comes back.
 */
export function partsForViewState(parts, state) {
  const { localView, clipRegion } = state;
  if (!localView && !clipRegion) return parts;
  return parts.map(part => {
    let drawn = part;
    if (partIsOutsideLocalView(localView, part)) {
      if (!hiddenStandIns.has(part)) hiddenStandIns.set(part, Object.create(part, { visible: { value: false } }));
      drawn = hiddenStandIns.get(part);
    }
    return clipRegion ? clippedStandIn(drawn, clipRegion) : drawn;
  });
}

/** The parts whose edges Wireframe and the wire or bounds display may draw: none of the parts outside the local view. */
export function partsDrawingEdges(parts, state) {
  if (!state.localView) return parts;
  return parts.filter(part => !partIsOutsideLocalView(state.localView, part));
}

/** A fresh view state for one Studio: its controller holds it, so two Studios on a page never share a local view. */
export const createViewState = () => ({ localView: null, clipRegion: null, clipArmed: false });

/** The view state of a Studio that has no local view, for callers that draw scene parts with none. */
export const NO_VIEW_STATE = Object.freeze({ localView: null, clipRegion: null, clipArmed: false });

/** `ignorePart` for picking: a part the scene marks unselectable, or one outside the local view of `state`. */
export const isUnpickablePart = (part, state) => part.properties?.selectable === false || partIsOutsideLocalView(state.localView, part);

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
