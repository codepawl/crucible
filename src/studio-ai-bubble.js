// Floating quick AI pill over the viewport when a 3D node, light, or camera is selected and the host offers `ask`.
// Lets the person open Ask the agent beside the bubble or run a preset prompt without blocking viewport gizmos.
import { itemsSummary, selectedAgentItems } from './studio-agent-context.js';
import { STUDIO_GIZMO_PIXELS } from './studio-preferences.js';
import { registerStudioStyle } from './studio-registry.js';

const BUBBLE_SAFE_MARGIN = Object.freeze({ left: 68, right: 16, top: 76, bottom: 64 });
const DEFAULT_BUBBLE_SIZE = Object.freeze({ width: 320, height: 36 });
const GIZMO_CLEAR_PADDING = 20;

registerStudioStyle(`
.crucible-studio-ai-bubble {
  position: absolute;
  z-index: 12;
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  max-inline-size: calc(100% - 88px);
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 999px;
  background: var(--studio-panel);
  color: var(--studio-text);
  box-shadow: var(--studio-shadow);
  pointer-events: auto;
}
.crucible-studio-ai-bubble[hidden] { display: none; }
.crucible-studio-ai-bubble[data-placement="corner"] {
  inset-block-end: var(--studio-bar-clear);
  inset-inline-start: calc(var(--studio-rail) + var(--studio-edge) * 2);
}
.crucible-studio-ai-bubble > .crucible-studio-icon {
  flex: none;
  inline-size: 14px;
  block-size: 14px;
  color: var(--studio-accent);
}
.crucible-studio-ai-bubble-label {
  min-inline-size: 0;
  max-inline-size: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio .crucible-studio-ai-bubble-action {
  flex: none;
  min-inline-size: 0;
  min-block-size: 26px;
  padding: 2px var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 999px;
  background: var(--studio-surface, color-mix(in srgb, var(--studio-text) 7%, transparent));
  color: var(--studio-text);
  font-size: 11.5px;
  font-weight: 500;
}
`);

function selectionWorldAnchor(controller) {
  if (controller.selectedNodeId) {
    try {
      const bounds = controller.nodeBounds(controller.selectedNodeId);
      if (bounds) {
        return [
          (bounds.min[0] + bounds.max[0]) / 2,
          bounds.max[1],
          (bounds.min[2] + bounds.max[2]) / 2,
        ];
      }
    } catch {
      // Fall back to gizmo pivot if bounds are unavailable.
    }
    return controller.gizmoHandles?.()?.pivot ?? null;
  }
  const objectKey = controller.selectedObjectKey;
  if (objectKey) {
    const match = controller.listSceneObjects?.().find(item => item.key === objectKey);
    if (Array.isArray(match?.position)) return match.position;
    return controller.gizmoHandles?.()?.pivot ?? null;
  }
  return null;
}

/**
 * Computes `{ mode: 'selection' | 'corner', left, top }` in viewport coordinates without overlapping gizmo handles.
 */
export function computeBubblePlacement({
  positionMode = 'selection',
  controller,
  viewportWidth,
  viewportHeight,
  bubbleWidth = DEFAULT_BUBBLE_SIZE.width,
  bubbleHeight = DEFAULT_BUBBLE_SIZE.height,
  gizmoPixels = STUDIO_GIZMO_PIXELS.medium,
}) {
  if (positionMode === 'corner' || viewportWidth <= 0 || viewportHeight <= 0) {
    return { mode: 'corner', left: null, top: null };
  }
  const anchor = selectionWorldAnchor(controller);
  if (!anchor || typeof controller.projectWorldPoint !== 'function') {
    return { mode: 'corner', left: null, top: null };
  }
  const projected = controller.projectWorldPoint(anchor);
  if (!projected?.visible || !Number.isFinite(projected.x) || !Number.isFinite(projected.y)) {
    return { mode: 'corner', left: null, top: null };
  }
  const gizmoOrigin = controller.gizmoHandles?.()?.origin;
  let targetY = projected.y - bubbleHeight - 16;
  if (gizmoOrigin?.visible && Math.abs(targetY + bubbleHeight / 2 - gizmoOrigin.y) < gizmoPixels + GIZMO_CLEAR_PADDING) {
    const aboveGizmo = gizmoOrigin.y - gizmoPixels - bubbleHeight - GIZMO_CLEAR_PADDING;
    const belowGizmo = gizmoOrigin.y + gizmoPixels + GIZMO_CLEAR_PADDING;
    targetY = aboveGizmo >= BUBBLE_SAFE_MARGIN.top ? aboveGizmo : belowGizmo;
  }
  const minLeft = BUBBLE_SAFE_MARGIN.left;
  const maxLeft = Math.max(minLeft, viewportWidth - bubbleWidth - BUBBLE_SAFE_MARGIN.right);
  const minTop = BUBBLE_SAFE_MARGIN.top;
  const maxTop = Math.max(minTop, viewportHeight - bubbleHeight - BUBBLE_SAFE_MARGIN.bottom);
  const left = Math.round(Math.max(minLeft, Math.min(projected.x - bubbleWidth / 2, maxLeft)));
  const top = Math.round(Math.max(minTop, Math.min(targetY, maxTop)));
  return { mode: 'selection', left, top };
}

/**
 * Mounts the Quick AI Bubble inside `viewportElement` when `agentContext.canAsk` is true. Returns `{ element, sync, dispose }`.
 */
export function createQuickAiBubble({
  agentContext,
  controller,
  documentReference,
  createElement,
  createIcon,
  viewportElement,
  readPreferences,
}) {
  if (!agentContext?.canAsk) {
    return { element: null, sync: () => {}, dispose: () => {} };
  }

  const labelSpan = createElement(documentReference, 'span', { className: 'crucible-studio-ai-bubble-label' });
  const editButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-ai-bubble-action',
    dataset: { aiAction: 'ask' },
    textContent: 'Edit with AI',
  });
  const materialButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-ai-bubble-action',
    dataset: { aiAction: 'material' },
    textContent: 'Material',
  });
  const refineButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-ai-bubble-action',
    dataset: { aiAction: 'refine' },
    textContent: 'Refine',
  });

  const bubble = createElement(
    documentReference,
    'div',
    {
      className: 'crucible-studio-ai-bubble',
      dataset: { placement: 'selection' },
      attributes: { role: 'toolbar', 'aria-label': 'Quick AI actions' },
    },
    createIcon(documentReference, 'agent'),
    labelSpan,
    editButton,
    materialButton,
    refineButton,
  );
  bubble.hidden = true;
  viewportElement.append(bubble);

  let currentItems = [];

  function openAskBoxBesideBubble() {
    if (currentItems.length === 0 || !agentContext.askBox) return;
    const bubbleRect = bubble.getBoundingClientRect?.();
    const viewportRect = viewportElement.getBoundingClientRect?.();
    let clientX = 68;
    let clientY = 108;
    if (bubbleRect && Number.isFinite(bubbleRect.left) && Number.isFinite(bubbleRect.bottom) && bubbleRect.width > 0) {
      clientX = bubbleRect.left;
      clientY = bubbleRect.bottom + 8;
    } else if (viewportRect && Number.isFinite(viewportRect.left)) {
      clientX = viewportRect.left + (parseFloat(bubble.style.left) || 68);
      clientY = viewportRect.top + (parseFloat(bubble.style.top) || 68) + 40;
    }
    agentContext.askBox.open(currentItems, clientX, clientY);
  }

  editButton.addEventListener('click', () => openAskBoxBesideBubble());
  materialButton.addEventListener('click', () => {
    if (currentItems.length === 0) return;
    agentContext.submitAsk?.({
      prompt: `Improve the material and surface finish of ${itemsSummary(currentItems)}.`,
      items: currentItems,
    });
  });
  refineButton.addEventListener('click', () => {
    if (currentItems.length === 0) return;
    agentContext.submitAsk?.({
      prompt: `Refine the geometry, proportions, and detail of ${itemsSummary(currentItems)}.`,
      items: currentItems,
    });
  });

  function sync() {
    const preferences = readPreferences();
    if (!preferences.aiBubbleOnSelect || controller.dragging) {
      currentItems = [];
      bubble.hidden = true;
      return;
    }
    const items = selectedAgentItems(controller);
    if (items.length === 0) {
      currentItems = [];
      bubble.hidden = true;
      return;
    }
    currentItems = items;
    labelSpan.textContent = itemsSummary(items);
    bubble.hidden = false;

    const viewportRect = viewportElement.getBoundingClientRect?.();
    const viewportWidth = viewportRect?.width || controller.viewportWidth || viewportElement.clientWidth || 0;
    const viewportHeight = viewportRect?.height || controller.viewportHeight || viewportElement.clientHeight || 0;
    const placement = computeBubblePlacement({
      positionMode: preferences.aiBubblePosition ?? 'selection',
      controller,
      viewportWidth,
      viewportHeight,
      bubbleWidth: bubble.offsetWidth || DEFAULT_BUBBLE_SIZE.width,
      bubbleHeight: bubble.offsetHeight || DEFAULT_BUBBLE_SIZE.height,
      gizmoPixels: STUDIO_GIZMO_PIXELS[preferences.gizmoSize] ?? STUDIO_GIZMO_PIXELS.medium,
    });
    bubble.dataset.placement = placement.mode;
    if (placement.mode === 'selection') {
      bubble.style.left = `${placement.left}px`;
      bubble.style.top = `${placement.top}px`;
    } else {
      bubble.style.left = '';
      bubble.style.top = '';
    }
  }

  function dispose() {
    bubble.remove();
  }

  sync();
  return { element: bubble, sync, dispose };
}
