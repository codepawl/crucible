// The Assist card of the left dock: help that works through the designer's own tools and never decides for them.
// Each suggestion and each variation is a change made with the same controller calls a person makes by hand. Holding the
// pointer over one shows it on the scene without a history step; leaving puts the scene back; a click keeps it as one named
// History step, so Undo takes it back whole. "Try 3" draws three variations of the selection's material, the light or the
// look as small pictures, and a pick opens the panel where its sliders are, so the person carries on from there.
import { agentEnvironmentMap, fitAgentShadow, resolveAgentShadow } from './agent-look.js';
import { LIGHTING_SETUP_NAMES } from './agent-scene-capabilities.js';
import { studioFloorHeight } from './renderer.js';
import './studio-assist-styles.js';
import { changeShapeSetting } from './studio-shape-settings.js';
import { STUDIO_LOOK_PRESETS, activeLookPresetId } from './studio-look-gallery.js';
import { choiceDisplayLabel } from './studio-properties.js';
import { STUDIO_MATERIAL_PRESETS } from './studio-templates.js';
import { studioDrawsFloor, viewportFloorPart } from './studio-viewport-aids.js';

export const ASSIST_PICTURE_WIDTH = 192;
export const ASSIST_PICTURE_HEIGHT = 120;
const VARIATIONS_PER_ROUND = 3;
const PICTURE_SAMPLES = 4;
const PICTURE_STEP_MILLISECONDS = 16;
const REFRESH_DELAY_MILLISECONDS = 300;
// A bottom this far off y 0 (in metres) counts as floating or sunk; closer is where Studio places a new shape.
const FLOOR_TOLERANCE = 0.025;
const ROUNDED_EDGE_BEVEL = 0.04;
const ROUNDABLE_SHAPES = new Set(['box', 'cylinder']);

function nodeById(recipe, nodeId) {
  return recipe.nodes.find(node => node.id === nodeId) ?? null;
}

function geometryOf(recipe, node) {
  return (node?.geometry ?? null) === null ? null : recipe.geometries.find(geometry => geometry.id === node.geometry) ?? null;
}

function footprintsOverlap(first, second) {
  return first.min[0] < second.max[0] && second.min[0] < first.max[0] && first.min[2] < second.max[2] && second.min[2] < first.max[2];
}

// Something else under the object, between it and the floor, means it sits on that on purpose (a cup on a table).
function restsOnAnother(controller, recipe, nodeId, bounds) {
  return recipe.nodes.some(other => {
    if (other.id === nodeId || (other.parent ?? null) !== null || (other.geometry ?? null) === null) return false;
    const otherBounds = controller.nodeBounds(other.id);
    return Boolean(otherBounds) && otherBounds.max[1] <= bounds.min[1] + FLOOR_TOLERANCE && footprintsOverlap(bounds, otherBounds);
  });
}

function floorSuggestion(controller, recipe, node) {
  if ((node.parent ?? null) !== null) return null;
  const bounds = controller.nodeBounds(node.id);
  if (!bounds) return null;
  const gap = bounds.min[1];
  if (Math.abs(gap) <= FLOOR_TOLERANCE || (gap > 0 && restsOnAnother(controller, recipe, node.id, bounds))) return null;
  const translation = node.translation ?? [0, 0, 0];
  return {
    id: 'rest-on-floor',
    label: gap > 0 ? 'Set it on the floor' : 'Lift it out of the floor',
    icon: 'translate',
    apply: () => controller.updateNodeTransform(node.id, { translation: [translation[0], translation[1] - gap, translation[2]] }),
  };
}

function roundEdgesSuggestion(controller, recipe, node) {
  const geometry = geometryOf(recipe, node);
  if (!geometry || !ROUNDABLE_SHAPES.has(geometry.type) || geometry.bevel !== 0) return null;
  return { id: 'round-edges', label: 'Round the edges', icon: 'box', apply: () => changeShapeSetting(controller, node.id, 'bevel', ROUNDED_EDGE_BEVEL) };
}

function materialSuggestion(controller, recipe, node) {
  if ((node.geometry ?? null) === null || (node.material ?? null) !== null) return null;
  return { id: 'add-material', label: 'Give it a material', icon: 'material', apply: () => controller.createMaterial({ assignToNodeId: node.id }) };
}

/** The suggestions for the selection right now: plain fixes a person would make by hand, each one change. */
export function assistSuggestions(controller) {
  const recipe = controller.exportRecipe();
  const node = nodeById(recipe, controller.selectedNodeId);
  if (!node) return [];
  return [roundEdgesSuggestion, floorSuggestion, materialSuggestion]
    .map(rule => rule(controller, recipe, node))
    .filter(Boolean);
}

function selectedMaterialId(controller) {
  const recipe = controller.exportRecipe();
  return nodeById(recipe, controller.selectedNodeId)?.material ?? null;
}

/** The kinds of variation "Try 3" offers. Each lists every option it can try and the panel a pick opens. */
export const ASSIST_VARIATION_KINDS = Object.freeze([
  Object.freeze({
    id: 'material',
    label: 'Material',
    icon: 'material',
    tab: 'node',
    available: controller => selectedMaterialId(controller) !== null,
    options: controller => {
      const materialId = selectedMaterialId(controller);
      return Object.keys(STUDIO_MATERIAL_PRESETS).map(name => ({
        id: name,
        label: choiceDisplayLabel(name),
        apply: () => controller.applyMaterialPreset(materialId, name),
      }));
    },
  }),
  Object.freeze({
    id: 'light',
    label: 'Light',
    icon: 'sun',
    tab: 'look',
    available: () => true,
    options: controller => {
      const current = controller.scene.environment?.setup;
      return LIGHTING_SETUP_NAMES.filter(name => name !== current).map(name => ({
        id: name,
        label: choiceDisplayLabel(name),
        apply: () => controller.updateLook({ environment: { setup: name } }),
      }));
    },
  }),
  Object.freeze({
    id: 'look',
    label: 'Look',
    icon: 'looks',
    tab: 'look',
    available: () => true,
    options: controller => {
      const current = activeLookPresetId(controller.scene.environment);
      return STUDIO_LOOK_PRESETS.filter(preset => preset.id !== current).map(preset => ({
        id: preset.id,
        label: preset.label,
        apply: () => controller.updateLook({ environment: { viewTransform: preset.viewTransform, look: preset.look } }),
      }));
    },
  }),
]);

/** The next `count` options after `round` earlier rounds, wrapping around, so "Try 3" again shows the next three. */
export function variationRound(options, round, count = VARIATIONS_PER_ROUND) {
  if (options.length <= count) return options;
  return Array.from({ length: count }, (unused, index) => options[(round * count + index) % options.length]);
}

/** Draws the scene as it stands into a small picture with its own renderer, which is then released. */
function drawScenePicture({ scene, camera, motionTime, canvas, createRenderer }) {
  const environment = scene.environment;
  const renderer = createRenderer(canvas, scene.parts, {
    hdr: true,
    depth: Boolean(environment.volumeFog?.density > 0 || environment.localVolumes?.length),
    world: environment.world,
    environment: { ...environment, map: agentEnvironmentMap(environment) },
    shadowBounds: resolveAgentShadow(fitAgentShadow(scene.shadow, scene.parts), environment.lightDirection),
    pixelRatio: 1,
    samples: PICTURE_SAMPLES,
    ground: studioDrawsFloor(scene.parts, environment) && viewportFloorPart(studioFloorHeight(scene.parts)),
  });
  try {
    renderer.resize?.();
    renderer.render({
      ...camera,
      environment: { ...environment, map: agentEnvironmentMap(environment) },
      effects: scene.effects,
      exposure: scene.effects?.exposure,
      time: motionTime,
      lines: environment.lines,
    });
    return canvas.toDataURL('image/webp', 0.85);
  } finally {
    renderer.dispose?.();
  }
}

/**
 * Builds the Assist card's content. `createRenderer(canvas, parts, options)` makes the small renderer for the pictures;
 * `schedule` and `cancel` stand for setTimeout and clearTimeout so a test can step the pictures by hand.
 */
export function createStudioAssist({
  documentReference,
  createElement,
  createIcon,
  controller,
  createRenderer = null,
  announce = () => {},
  announceError = announce,
  schedule = (callback, delay) => setTimeout(callback, delay),
  cancel = handle => clearTimeout(handle),
}) {
  const suggestionList = createElement(documentReference, 'div', { className: 'crucible-studio-assist-list', attributes: { role: 'group', 'aria-label': 'Suggestions' } });
  const emptyNote = createElement(documentReference, 'p', { className: 'crucible-studio-assist-empty', textContent: 'Nothing to suggest' });
  const kindButtons = ASSIST_VARIATION_KINDS.map(kind => {
    const button = createElement(
      documentReference,
      'button',
      { type: 'button', className: 'crucible-studio-assist-kind', dataset: { assistKind: kind.id }, attributes: { 'aria-pressed': 'false' } },
      createIcon(documentReference, kind.icon),
      createElement(documentReference, 'span', { textContent: kind.label }),
    );
    button.addEventListener('click', () => showVariations(kind));
    return { kind, button };
  });
  const variationGrid = createElement(documentReference, 'div', { className: 'crucible-studio-assist-variations', attributes: { role: 'group', 'aria-label': 'Variations' }, hidden: true });
  const pictureCanvas = createElement(documentReference, 'canvas', { className: 'crucible-studio-assist-canvas', width: ASSIST_PICTURE_WIDTH, height: ASSIST_PICTURE_HEIGHT, attributes: { 'aria-hidden': 'true' } });
  // After the AI agent edits the scene, the person decides whether the edit stays: Keep closes the row, Undo takes it back.
  const agentChangeText = createElement(documentReference, 'span', { className: 'crucible-studio-assist-agent-text' });
  const keepButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-assist-keep', textContent: 'Keep' });
  const undoAgentButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-assist-undo', textContent: 'Undo' });
  const agentChangeRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-assist-agent', attributes: { role: 'group', 'aria-label': 'Agent change', hidden: '' } },
    createIcon(documentReference, 'agent'),
    agentChangeText,
    keepButton,
    undoAgentButton,
  );
  let agentChange = null;
  function dropAgentChange() {
    agentChange = null;
    agentChangeRow.toggleAttribute('hidden', true);
  }
  keepButton.addEventListener('click', dropAgentChange);
  undoAgentButton.addEventListener('click', () => {
    const stillLatest = agentChange && controller.history.position === agentChange.position;
    dropAgentChange();
    if (stillLatest) controller.undo();
  });
  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-assist' },
    agentChangeRow,
    suggestionList,
    emptyNote,
    createElement(documentReference, 'div', { className: 'crucible-studio-assist-kinds', attributes: { role: 'group', 'aria-label': 'Try 3' } },
      createElement(documentReference, 'span', { className: 'crucible-studio-assist-kinds-title', textContent: 'Try 3' }),
      ...kindButtons.map(({ button }) => button)),
    variationGrid,
    pictureCanvas,
  );

  let shownKind = null;
  let round = 0;
  let shownSceneKey = null;
  let pictureTimer = null;
  let refreshTimer = null;
  let disposed = false;

  const sceneKey = () => `${controller.scene.topologyRevision}|${controller.scene.revision}|${controller.selectedNodeId ?? ''}`;

  // The pointer or the keyboard focus on a choice shows it; leaving it puts the scene back.
  function wirePreview(button, apply) {
    const start = () => {
      try {
        controller.tryChange(apply);
      } catch (error) {
        announceError(error.message);
      }
    };
    const stop = () => controller.endTrial();
    button.addEventListener('pointerenter', start);
    button.addEventListener('focus', start);
    button.addEventListener('pointerleave', stop);
    button.addEventListener('blur', stop);
  }

  function keepAsStep(label, apply, tab = null) {
    try {
      controller.changeAsStep(label, apply);
      announce(`${label}. Undo takes it back.`);
      if (tab) controller.setActiveTab(tab);
    } catch (error) {
      announceError(error.message);
    }
  }

  function renderSuggestions() {
    const suggestions = assistSuggestions(controller);
    suggestionList.replaceChildren(...suggestions.map(suggestion => {
      const button = createElement(
        documentReference,
        'button',
        { type: 'button', className: 'crucible-studio-assist-suggestion', dataset: { suggestion: suggestion.id } },
        createIcon(documentReference, suggestion.icon),
        createElement(documentReference, 'span', { textContent: suggestion.label }),
      );
      wirePreview(button, suggestion.apply);
      button.addEventListener('click', () => keepAsStep(suggestion.label, suggestion.apply));
      return button;
    }));
    suggestionList.toggleAttribute('hidden', suggestions.length === 0);
    emptyNote.toggleAttribute('hidden', suggestions.length > 0);
  }

  function stopPictures() {
    if (pictureTimer !== null) cancel(pictureTimer);
    pictureTimer = null;
  }

  function drawPictures(cards) {
    stopPictures();
    const waiting = createRenderer ? [...cards] : [];
    const camera = { ...controller.viewCamera };
    const drawNext = () => {
      pictureTimer = null;
      const next = waiting.shift();
      if (!next || disposed) return;
      try {
        const picture = controller.readSceneAfterChange(next.option.apply, scene => drawScenePicture({ scene, camera, motionTime: controller.motionTime, canvas: pictureCanvas, createRenderer }));
        next.image.src = picture;
        next.image.toggleAttribute('hidden', false);
      } catch {
        // A scene the small renderer cannot draw keeps the names; the choices still preview on the viewport.
        waiting.length = 0;
        return;
      }
      if (waiting.length > 0) pictureTimer = schedule(drawNext, PICTURE_STEP_MILLISECONDS);
    };
    if (waiting.length > 0) pictureTimer = schedule(drawNext, PICTURE_STEP_MILLISECONDS);
  }

  function renderVariations() {
    if (!shownKind) {
      variationGrid.toggleAttribute('hidden', true);
      variationGrid.replaceChildren();
      return;
    }
    const options = variationRound(shownKind.options(controller), round);
    const cards = options.map(option => {
      const label = `${shownKind.label}: ${option.label}`;
      const image = createElement(documentReference, 'img', { alt: '', width: ASSIST_PICTURE_WIDTH, height: ASSIST_PICTURE_HEIGHT, attributes: { decoding: 'async', hidden: '' } });
      const button = createElement(
        documentReference,
        'button',
        { type: 'button', className: 'crucible-studio-assist-variation', dataset: { variation: option.id }, attributes: { 'aria-label': label } },
        createElement(documentReference, 'span', { className: 'crucible-studio-assist-thumb' }, image),
        createElement(documentReference, 'span', { className: 'crucible-studio-assist-name', textContent: option.label }),
      );
      wirePreview(button, option.apply);
      button.addEventListener('click', () => keepAsStep(label, option.apply, shownKind.tab));
      return { option, button, image };
    });
    const againButton = createElement(
      documentReference,
      'button',
      { type: 'button', className: 'crucible-studio-assist-again', attributes: { 'aria-label': `Three more ${shownKind.label.toLowerCase()} options` } },
      createIcon(documentReference, 'reload'),
      createElement(documentReference, 'span', { textContent: 'More' }),
    );
    againButton.addEventListener('click', () => {
      round += 1;
      renderVariations();
    });
    variationGrid.replaceChildren(...cards.map(card => card.button), againButton);
    variationGrid.toggleAttribute('hidden', false);
    shownSceneKey = sceneKey();
    drawPictures(cards);
  }

  function showVariations(kind) {
    controller.endTrial();
    if (shownKind === kind) {
      shownKind = null;
    } else {
      shownKind = kind;
      round = 0;
    }
    renderVariations();
    syncKindButtons();
  }

  function syncKindButtons() {
    for (const { kind, button } of kindButtons) {
      const available = kind.available(controller);
      button.disabled = !available;
      button.setAttribute('aria-pressed', String(shownKind === kind));
      if (!available && shownKind === kind) {
        shownKind = null;
        renderVariations();
      }
    }
  }

  function sync(detail = {}) {
    // A trial is the card's own preview: the choices stay as they are under the pointer.
    if (detail.kind === 'trial' || controller.trying || disposed) return;
    // Any later edit or undo makes the agent's edit no longer the last step, so the row has nothing left to offer.
    if (agentChange && controller.history.position !== agentChange.position) dropAgentChange();
    renderSuggestions();
    syncKindButtons();
    // A burst of edits (a slider drag) settles before the variations are drawn again.
    if (shownKind && shownSceneKey !== sceneKey()) {
      if (refreshTimer !== null) cancel(refreshTimer);
      refreshTimer = schedule(() => {
        refreshTimer = null;
        if (!disposed && !controller.trying) renderVariations();
      }, REFRESH_DELAY_MILLISECONDS);
    }
  }

  sync();
  return {
    element,
    sync,
    /** Offers Keep or Undo for the edit the agent named `agentName` just made, the last step in History. */
    offerAgentChange(agentName) {
      agentChange = { position: controller.history.position };
      agentChangeText.textContent = `${agentName} changed the scene`;
      agentChangeRow.toggleAttribute('hidden', false);
    },
    dispose() {
      disposed = true;
      stopPictures();
      if (refreshTimer !== null) cancel(refreshTimer);
      controller.endTrial();
    },
  };
}
