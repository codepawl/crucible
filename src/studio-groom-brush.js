// Groom brush for Studio (#3881): a pointer drag over a hair part becomes `groom` strokes of its hair system, previewed live
// on the strands and committed as one `set-particles` edit, so undo and redo take the whole drag at once.
import { attachViewportPaint } from './studio-paint-strokes.js';
import {
  addGroomDabPoint,
  createGroomDrag,
  DEFAULT_GROOM_BRUSH,
  groomRoom,
  groomStrokesOf,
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
export function createGroomBrush({ controller, announce = () => {}, getRenderer = () => null, updatePart = updatePartVertices, now = () => Date.now() } = {}) {
  const state = { ...DEFAULT_GROOM_BRUSH, armed: false };
  let drag = null;
  let lastPreview = -Infinity;
  let detachViewport = null;
  let createScene = null;

  function surfaceMatrixOf(system) {
    return partNamed(controller, system.surface)?.matrix ?? null;
  }

  function pointAt(pixelX, pixelY) {
    const ray = controller.screenRay?.(pixelX, pixelY);
    const hair = partNamed(controller, drag.nodeId);
    if (!ray || !hair?.geometry?.positions) return null;
    return pickGroomCentre({ ray, hair, scalp: partNamed(controller, drag.system.surface), radius: state.radius });
  }

  function draftStrokes() {
    const matrix = surfaceMatrixOf(drag.system);
    return matrix ? groomStrokesOf(thinDabs(drag.drag.dabs, drag.room), state, matrix) : [];
  }

  function previewStrands() {
    const strokes = draftStrokes();
    const renderer = getRenderer();
    if (!renderer || !createScene || strokes.length === 0) return;
    try {
      const recipe = previewRecipeOf(controller.exportRecipe(), drag.system, withGroomStrokes(drag.system, strokes));
      const grown = createScene(recipe).parts.find(part => part.name === drag.nodeId);
      const live = partNamed(controller, drag.nodeId);
      if (grown && live) updatePart(renderer, live, grown.geometry.positions, grown.geometry.normals);
    } catch {
      // Headless parts, or a hair part the renderer cannot update in place, show the stroke once it is committed.
    }
  }

  function restoreStrands() {
    const renderer = getRenderer();
    const live = drag && partNamed(controller, drag.nodeId);
    if (!renderer || !live || !drag.originalPositions) return;
    try {
      updatePart(renderer, live, drag.originalPositions, drag.originalNormals);
    } catch {
      // Nothing was uploaded, so there is nothing to put back.
    }
  }

  function begin(pixelX, pixelY) {
    if (!state.armed) return false;
    const recipe = controller.exportRecipe();
    const nodeId = controller.selectedNodeId;
    const system = nodeId ? hairSystemOf(recipe, nodeId) : null;
    if (!system || !surfaceMatrixOf(system)) return false;
    const room = groomRoom(recipe, nodeId);
    if (room <= 0) {
      announce(planGroomCommit(recipe, nodeId, []).message);
      return false;
    }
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
    announce(`Groomed ${plan.strokeCount} ${state.kind} ${plan.strokeCount === 1 ? 'dab' : 'dabs'}; ${plan.total} of 32 strokes used`, finished.nodeId);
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
    if (viewport) detachViewport = attachViewportPaint({ viewport, paint: api, onChange });
  }

  const api = { state, begin, move, end, cancel, onRelease, attach, get dragging() { return drag !== null; } };
  return api;
}
