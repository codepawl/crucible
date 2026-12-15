// The parts the Studio viewport hands the renderer in each shading mode. The scene's own parts are never changed: each is
// drawn through a stand-in that reads every field from the real part (so a move or an edit shows at once) and answers
// `material` or `visible` itself. A stand-in is made once per part and kept, because the renderer knows a part by identity.

import { collectDescendantIds } from './studio-parenting.js';
import { ownsPart } from './studio-selection-box.js';
import { NO_VIEW_STATE, isUnpickablePart, nodeIsOutsideClipRegion, partsDrawingEdges as edgeParts, partsForViewState, raycastInRegion, viewStateKey } from './studio-local-view-state.js';
import { partsForTarget } from './part-display-draw.js';
import { clayPartsFor } from './clay-look.js';

/** Solid: one grey clay for every part, matte, no maps. */
export const CLAY_MATERIAL = Object.freeze({ color: Object.freeze([0.58, 0.58, 0.58]), metallic: 0, roughness: 0.7, emission: 0, tag: 'surface' });

/** How much of a surface stays drawn while see-through is on: the objects behind it show through the rest. */
export const SEE_THROUGH_OPACITY = 0.5;

/** The selected nodes the viewport shows: one the clip region cuts away draws no outline. */
export const selectedIdsInView = controller => controller.selectedNodeIds.filter(id => !nodeIsOutsideClipRegion(controller.viewState.clipRegion, controller.nodeBounds(id)));

/** True when something is selected and the clip region cuts all of it away: its outline and gizmo are not drawn. */
export const selectionClippedAway = controller => controller.selectedNodeIds.length > 0 && selectedIdsInView(controller).length === 0;

/**
 * Reads the scene parts that belong to the selected nodes (a group takes its children). The answer is kept until the scene
 * revision or the selection changes, since walking the recipe is not a per-frame cost.
 */
export function createSelectedPartsReader() {
  let remembered = { scene: null, key: '', parts: new Set() };
  return (scene, selectedNodeIds) => {
    const key = `${scene.revision}|${selectedNodeIds.join(',')}`;
    if (remembered.scene !== scene || remembered.key !== key) {
      const memberIds = selectedNodeIds.length === 0 ? new Set() : collectDescendantIds(scene.exportRecipe().nodes, selectedNodeIds);
      remembered = { scene, key, parts: new Set(scene.parts.filter(part => ownsPart(memberIds, part))) };
    }
    return remembered.parts;
  };
}

// A click again within this many pixels of the last one asks for the surface behind it.
const SAME_SPOT_PIXELS = 3;
const STEP_PAST_SURFACE = 1e-3;

/**
 * The pick of the see-through view: the first click on a spot takes the nearest surface as ever, and a click again on the
 * same spot takes the next surface behind it, then wraps to the nearest. Pass it to the controller's `pickAt` as `through`.
 */
export function createThroughPicker(viewState = NO_VIEW_STATE) {
  let last = null;
  return (query, pickRay, pixelX, pixelY) => {
    const ray = { ...pickRay, ignorePart: part => isUnpickablePart(part, viewState) };
    const nearest = raycastInRegion(query, ray, viewState.clipRegion);
    const sameSpot = last && Math.hypot(last.x - pixelX, last.y - pixelY) <= SAME_SPOT_PIXELS;
    let hit = nearest;
    let travelled = nearest?.distance ?? 0;
    if (sameSpot && nearest) {
      const length = Math.hypot(...ray.direction);
      const pastLast = last.distance + STEP_PAST_SURFACE;
      const origin = ray.origin.map((value, axis) => value + (ray.direction[axis] / length) * pastLast);
      const behind = raycastInRegion(query, { ...ray, origin }, viewState.clipRegion);
      if (behind) {
        hit = behind;
        travelled = pastLast + behind.distance;
      }
    }
    last = hit ? { x: pixelX, y: pixelY, distance: travelled } : null;
    return hit ? { ...hit, distance: travelled } : null;
  };
}

const standInsByMode = new Map();

// See-through belongs to the modeling views: Solid draws the clay faint and Wireframe draws every edge and picks through.
// Material and Rendered show the surfaces as they will look, so there the toggle rests and is drawn unavailable.
const SEE_THROUGH_MODES = new Set(['solid', 'wireframe']);

/** Whether see-through has an effect in a shading mode. */
export function seeThroughWorksIn(mode) {
  return SEE_THROUGH_MODES.has(mode);
}

// A surface drawn faint: blended, drawn from both sides so the far wall of a closed shape shows through its near wall.
export function seeThroughMaterial(material) {
  return { ...material, alphaMode: 'blend', opacity: Math.min(material.opacity ?? 1, SEE_THROUGH_OPACITY), doubleSided: true };
}

const CLAY_SEEN_THROUGH = Object.freeze(seeThroughMaterial(CLAY_MATERIAL));

// The see-through twin of a scene material, rebuilt when the part gets another material.
function seeThroughMaterialReader(part) {
  let source = null;
  let twin = null;
  return () => {
    if (part.material !== source) {
      source = part.material;
      twin = seeThroughMaterial(source);
    }
    return twin;
  };
}

function standInFor(part, mode, seeThrough) {
  if (mode === 'wireframe') {
    return Object.create(part, { visible: { value: false } });
  }
  if (mode === 'solid') {
    return Object.create(part, { material: { value: seeThrough ? CLAY_SEEN_THROUGH : CLAY_MATERIAL } });
  }
  return Object.create(part, { material: { get: seeThroughMaterialReader(part) } });
}

/** The scene parts whose edges Wireframe and the wire or bounds display draw: a part outside the local view draws none. */
export const partsDrawingEdges = (parts, viewState = NO_VIEW_STATE) => edgeParts(parts, viewState);

/** The key that changes when the renderer needs its parts replaced: a stand-in can change a part's alpha mode, which only a replace may do. */
export function shadingPartsKey(mode, seeThrough, viewState = NO_VIEW_STATE, clay = false) {
  const drawsSeeThrough = seeThrough && mode === 'solid';
  const drawsClay = Boolean(clay) && mode === 'rendered';
  return `${mode}|${drawsSeeThrough}|${viewStateKey(viewState)}${drawsClay ? '|clay' : ''}`;
}

/**
 * The scene parts as the viewport draws them in a mode. Rendered draws the parts as they are (or warm matte clay when
 * `clay` is true). Wireframe hides every part (the edges are drawn over the frame afterwards). Solid draws the clay in
 * place of every material and Material keeps the materials; with `seeThrough` Solid draws its clay faint.
 */
export function shadingPartsFor(parts, mode, seeThrough, viewState = NO_VIEW_STATE, clay = false) {
  const shaded = mode === 'rendered' && clay ? clayPartsFor(parts, true) : shadedPartsFor(parts, mode, seeThrough);
  return partsForViewState(partsForTarget(shaded, mode === 'rendered' ? 'render' : 'viewport'), viewState);
}

function shadedPartsFor(parts, mode, seeThrough) {
  const drawsSeeThrough = seeThrough && mode === 'solid';
  if (mode === 'rendered' || mode === 'material') {
    return parts;
  }
  const key = shadingPartsKey(mode, seeThrough);
  let standIns = standInsByMode.get(key);
  if (!standIns) {
    standIns = new WeakMap();
    standInsByMode.set(key, standIns);
  }
  return parts.map(part => {
    let standIn = standIns.get(part);
    if (!standIn) {
      standIn = standInFor(part, mode, drawsSeeThrough);
      standIns.set(part, standIn);
    }
    return standIn;
  });
}
