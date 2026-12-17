// Groom brush for Studio (#3881): a pointer drag over a hair part becomes `groom` strokes of its hair system, previewed live
// on the strands and committed as one `set-particles` edit, so undo and redo take the whole drag at once.
import { createGroomCursor, ringPixelRadius } from './studio-groom-cursor.js';
import { attachViewportPaint } from './studio-paint-strokes.js';
import {
  addGroomDabPoint,
  GROOM_STROKE_CAP,
  createGroomDrag,
  DEFAULT_GROOM_BRUSH,
  groomRoom,
  groomStrokesOf,
  addStrandsPerDab,
  SKINNED_SLIDE_MESSAGE,
  surfaceAreaOf,
  pickGroomCentre,
  planGroomCommit,
  thinDabs,
  withGroomStrokes,
} from './studio-groom-strokes.js';
import { updatePartVertices } from './update-part-vertices.js';

const PREVIEW_INTERVAL_MS = 40;

// The scene builder is large, so the first drag loads it and the preview starts once it is there.
let sceneBuilder = null;
function loadSceneBuilder() {
  if (!sceneBuilder) sceneBuilder = import('./agent-scene.js').then(module => module.createAgentScene);
  return sceneBuilder;
}

function partNamed(controller, nodeId) {
  return (controller.scene?.parts ?? []).find(part => part.name === nodeId) ?? null;
}

// The renderer keeps its own part objects for a scene that moves (hair counts as one), so the upload goes to the one it holds by name.
function rendererPartOf(renderer, nodeId, fallback) {
  for (const part of renderer.partLocations?.keys() ?? []) {
    if (part.name === nodeId) return part;
  }
  return fallback;
}

function hairSystemOf(recipe, nodeId) {
  return (recipe.particles?.systems ?? []).find(system => system.type === 'hair' && system.node === nodeId) ?? null;
}

// Only the hair node, its surface and their parents: enough to regrow the strands without rebuilding the whole scene.
function previewRecipeOf(recipe, system, draftSystem) {
  const byId = new Map(recipe.nodes.map(node => [node.id, node]));
  const wanted = new Set();
  for (const start of [system.node, system.surface]) {
    for (let id = start; id && byId.has(id) && !wanted.has(id); id = byId.get(id).parent) wanted.add(id);
  }
  return {
    format: recipe.format,
    schemaVersion: recipe.schemaVersion,
    geometries: recipe.geometries,
    materials: recipe.materials,
    nodes: recipe.nodes.filter(node => wanted.has(node.id)),
    particles: { systems: [draftSystem] },
  };
}

/**
 * The brush: `state` holds what the controls show, and `begin`, `move`, `end` take viewport pixels the way the paint brush does.
 * `begin` says false unless the brush is on and the selected object grows hair, so other clicks fall through to selection.
 */
export function createGroomBrush({ controller, announce = () => {}, getRenderer = () => null, updatePart = updatePartVertices, now = () => Date.now(), isActive = () => true, onDisarm = () => {} } = {}) {
  const state = { ...DEFAULT_GROOM_BRUSH, armed: false };
  let drag = null;
  let lastPreview = -Infinity;
  let detachViewport = null;
  let createScene = null;
  let cursor = null;
  let previewFailed = false;

  function surfaceMatrixOf(system) {
    return partNamed(controller, system.surface)?.matrix ?? null;
  }

  function pickOn(nodeId, system, pixelX, pixelY) {
    const ray = controller.screenRay?.(pixelX, pixelY);
    const hair = partNamed(controller, nodeId);
    if (!ray || !hair?.geometry?.positions) return null;
    return pickGroomCentre({ ray, hair, scalp: partNamed(controller, system.surface), radius: state.radius, onSurface: state.kind === 'add' || state.kind === 'slide' || state.kind === 'density' });
  }

  function pointAt(pixelX, pixelY) {
    return pickOn(drag.nodeId, drag.system, pixelX, pixelY);
  }

  // A failed upload is shown, never dropped: the console gets the error and the status line says the preview is off.
  function reportPreviewFailure(error) {
    if (previewFailed) return;
    previewFailed = true;
    console.error('Groom brush preview failed:', error);
    announce(`The groom preview could not be drawn (${error.message}). The stroke is still added when you let go.`);
  }

  // Armed but no longer on a visible hair card (another tab, workspace or selection): turn off so plain drags orbit again.
  function stillActive() {
    if (!state.armed || isActive()) return state.armed;
    disarm();
    return false;
  }

  function showRing(pixelX, pixelY) {
    if (!stillActive()) return;
    const nodeId = controller.selectedNodeId;
    const system = state.armed && nodeId ? hairSystemOf(controller.exportRecipe(), nodeId) : null;
    const point = system ? pickOn(nodeId, system, pixelX, pixelY) : null;
    const pixelRadius = point ? ringPixelRadius(controller, point, state.radius) : null;
    if (pixelRadius) cursor.show(pixelX, pixelY, pixelRadius);
    else cursor.hide();
  }

  // New hair matches the density of the hair around it: the system's strands per surface area under the brush disc.
  function addCountOf() {
    const scalp = partNamed(controller, drag.system.surface);
    if (!scalp?.geometry?.positions) return undefined;
    drag.surfaceArea ??= surfaceAreaOf(scalp.geometry, scalp.matrix);
    return addStrandsPerDab({ strandCount: drag.system.count, surfaceArea: drag.surfaceArea, radius: state.radius });
  }

  function draftStrokes() {
    const matrix = surfaceMatrixOf(drag.system);
    return matrix ? groomStrokesOf(thinDabs(drag.drag.dabs, drag.room), state, matrix, drag.system.groom?.length ?? 0, addCountOf()) : [];
  }

  function previewStrands() {
    const strokes = draftStrokes();
    const renderer = getRenderer();
    if (!renderer || !createScene || strokes.length === 0) return;
    try {
      const recipe = previewRecipeOf(controller.exportRecipe(), drag.system, withGroomStrokes(drag.system, strokes));
      const grown = createScene(recipe).parts.find(part => part.name === drag.nodeId);
      const live = rendererPartOf(renderer, drag.nodeId, partNamed(controller, drag.nodeId));
      if (grown && live) showGrownStrands(renderer, live, grown);
    } catch (error) {
      reportPreviewFailure(error);
    }
  }

  // Strokes that grow strands change the vertex count, which a buffer upload cannot do, so the renderer swaps the hair part.
  function showGrownStrands(renderer, live, grown) {
    if (!drag.swapped && grown.geometry.positions.length === live.geometry.positions.length) {
      updatePart(renderer, live, grown.geometry.positions, grown.geometry.normals);
      return;
    }
    drag.swapped ??= live;
    const replacement = Object.create(drag.swapped, { geometry: { value: grown.geometry, enumerable: true } });
    renderer.replaceParts(partsWith(renderer, drag.shownPart ?? drag.swapped, replacement));
    drag.shownPart = replacement;
  }

  function partsWith(renderer, current, replacement) {
    return [...renderer.partLocations.keys()].filter(part => part !== renderer.groundPart).map(part => (part === current ? replacement : part));
  }

  function restoreStrands() {
    const renderer = getRenderer();
    const live = drag && renderer && rendererPartOf(renderer, drag.nodeId, partNamed(controller, drag.nodeId));
    if (!renderer || !live || !drag.originalPositions) return;
    try {
      if (drag.swapped) {
        const original = drag.swapped;
        renderer.replaceParts(partsWith(renderer, drag.shownPart, original));
        drag.swapped = null;
        drag.shownPart = null;
      }
      updatePart(renderer, live, drag.originalPositions, drag.originalNormals);
    } catch (error) {
      reportPreviewFailure(error);
    }
  }

  function fullMessage() {
    return `Hair has ${GROOM_STROKE_CAP} of ${GROOM_STROKE_CAP} groom strokes, the most one hair system keeps. Undo some groom strokes to make room.`;
  }

  // Tells the person how the drag fit: thinned to the room left, and how many strokes remain after it.
  function fitMessage(plan, dabCount, room) {
    const used = plan.total;
    const left = GROOM_STROKE_CAP - used;
    if (dabCount > room) return `Hair has ${used} of ${GROOM_STROKE_CAP} groom strokes. This drag was thinned to fit the last ${plan.strokeCount}. Undo some groom strokes to make room for more.`;
    if (left <= 4) return `Groomed ${plan.strokeCount}. Hair has ${used} of ${GROOM_STROKE_CAP} groom strokes, ${left} remain. Undo some to make room for more.`;
    return `Groomed ${plan.strokeCount}; ${used} of ${GROOM_STROKE_CAP} groom strokes used`;
  }

  function begin(pixelX, pixelY) {
    if (!stillActive()) return false;
    const recipe = controller.exportRecipe();
    const nodeId = controller.selectedNodeId;
    const system = nodeId ? hairSystemOf(recipe, nodeId) : null;
    if (!system || !surfaceMatrixOf(system)) return false;
    if (state.kind === 'slide' && system.skinned) {
      announce(SKINNED_SLIDE_MESSAGE);
      return false;
    }
    const room = groomRoom(recipe, nodeId);
    if (room <= 0) {
      announce(fullMessage());
      return false;
    }
    previewFailed = false;
    loadSceneBuilder().then(build => { createScene = build; });
    const live = partNamed(controller, nodeId);
    drag = { nodeId, system, room, drag: createGroomDrag(), originalPositions: live?.geometry?.positions?.slice(), originalNormals: live?.geometry?.normals?.slice() };
    const point = pointAt(pixelX, pixelY);
    if (!point) {
      drag = null;
      return false;
    }
    addGroomDabPoint(drag.drag, point, state.radius);
    return true;
  }

  function move(pixelX, pixelY) {
    if (!drag) return;
    const point = pointAt(pixelX, pixelY);
    if (point) addGroomDabPoint(drag.drag, point, state.radius);
    if (now() - lastPreview < PREVIEW_INTERVAL_MS) return;
    lastPreview = now();
    previewStrands();
  }

  function end() {
    if (!drag) return null;
    const finished = drag;
    const strokes = draftStrokes();
    const dabCount = finished.drag.dabs.length;
    const plan = planGroomCommit(controller.exportRecipe(), finished.nodeId, strokes);
    if (!plan.ok) {
      restoreStrands();
      drag = null;
      announce(plan.message);
      return plan;
    }
    drag = null;
    try {
      controller.applyImportOperations(plan.operations, { detail: { kind: 'topology', nodeId: finished.nodeId } });
    } catch (error) {
      announce(`This groom stroke was not added: ${error.message}`);
      return { ok: false, message: error.message };
    }
    announce(fitMessage(plan, dabCount, finished.room), finished.nodeId);
    return plan;
  }

  function cancel() {
    const release = drag?.release;
    restoreStrands();
    drag = null;
    release?.();
  }

  function onRelease(release) {
    if (drag) drag.release = release;
  }

  /** Listens on the viewport above `element` once; later calls do nothing. */
  function attach(element, onChange = () => {}) {
    if (detachViewport) return;
    const viewport = element.closest?.('.crucible-studio')?.querySelector?.('.crucible-studio-viewport');
    if (!viewport) return;
    cursor = createGroomCursor(viewport);
    const local = event => {
      const bounds = viewport.getBoundingClientRect();
      return [event.clientX - bounds.left, event.clientY - bounds.top];
    };
    const onHover = event => showRing(...local(event));
    const onLeave = () => cursor.hide();
    viewport.addEventListener('pointermove', onHover, true);
    viewport.addEventListener('pointerleave', onLeave);
    const detachPaint = attachViewportPaint({ viewport, paint: api, onChange });
    detachViewport = () => {
      detachPaint();
      viewport.removeEventListener('pointermove', onHover, true);
      viewport.removeEventListener('pointerleave', onLeave);
      cursor.dispose();
    };
  }

  function disarm() {
    if (!state.armed && !detachViewport) return;
    state.armed = false;
    cancel();
    detach();
    onDisarm();
  }

  /** Takes the viewport listeners and the ring away; `attach` puts them back. */
  function detach() {
    detachViewport?.();
    detachViewport = null;
    cursor = null;
  }

  const api = { state, disarm, detach, dispose: () => { cancel(); detach(); }, begin, move, end, cancel, onRelease, attach, get dragging() { return drag !== null; } };
  return api;
}
