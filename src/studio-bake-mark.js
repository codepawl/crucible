// The mark Studio shows while an edit's light bake is still running (#3052) and the interactive trigger that opens
// the Bake popover (Lightmap / Mesh AO / Curvature / Normal) with progress and cancel controls.
// The popover mounts beside the mark rather than inside it, so the status pill's textContent stays exact for screen readers.
import { createBakePopover } from './studio-bake-popover.js';
import { registerStudioStyle } from './studio-registry.js';

const BAKE_MARK_LABEL = 'Baking light';

const BAKE_MARK_INTERACTIVE_CSS = `
.crucible-studio-bake-mark[data-interactive="true"] {
  cursor: pointer;
  pointer-events: auto;
}
`;

registerStudioStyle(BAKE_MARK_INTERACTIVE_CSS);

/**
 * Returns `{ element, show, showProgress, openPopover, closePopover, togglePopover, isPopoverOpen, popover, dispose }`.
 * `show(pending)` changes the mark only when `pending` changes, so a screen reader hears the label once when a settling
 * bake starts and not on every slice of it. Clicking or pressing Enter/Space on the mark toggles the interactive Bake popover.
 */
export function createBakeMark({
  documentReference,
  createIcon,
  createElement,
  onStartBake,
  onCancelBake,
  popoverContainer,
}) {
  const label = documentReference.createElement('span');
  const element = documentReference.createElement('div');
  element.className = 'crucible-studio-island crucible-studio-bake-mark';
  element.setAttribute('role', 'status');
  element.setAttribute('aria-live', 'polite');
  element.setAttribute('aria-haspopup', 'dialog');
  element.setAttribute('aria-expanded', 'false');
  element.tabIndex = 0;
  element.dataset.interactive = 'true';
  element.hidden = true;
  element.append(createIcon('sun'), label);

  let shown = false;
  let popoverInstance = null;
  let popoverOpen = false;
  let autoMountedPopover = false;

  function ensurePopover() {
    if (!popoverInstance) {
      popoverInstance = createBakePopover({
        documentReference,
        createElement,
        createIcon,
        onStartBake: onStartBake
          ? async job => {
            showProgress(job.kind === 'lightmap' ? BAKE_MARK_LABEL : `Baking ${job.kind}`, 0);
            try {
              return await onStartBake({
                ...job,
                onProgress: update => {
                  const percent = update.percent ?? Math.round((update.fraction ?? 0) * 100);
                  showProgress(update.stage ?? BAKE_MARK_LABEL, percent);
                  job.onProgress?.(update);
                },
              });
            } finally {
              show(false);
            }
          }
          : undefined,
        onCancelBake: () => {
          onCancelBake?.();
        },
        onClose: () => closePopover(),
      });
    }
    return popoverInstance;
  }

  function closeOnOutsidePress(event) {
    const path = event.composedPath?.() ?? [];
    if (path.includes(element) || (popoverInstance && path.includes(popoverInstance.element))) {
      return;
    }
    closePopover();
  }

  function closeOnEscape(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closePopover();
  }

  function openPopover() {
    if (popoverOpen) return;
    const popover = ensurePopover();
    const mountHost = popoverContainer ?? element.parentNode ?? documentReference.body;
    if (mountHost && !popover.element.parentNode) {
      mountHost.append(popover.element);
      autoMountedPopover = true;
    }
    popover.element.hidden = false;
    popover.element.removeAttribute('hidden');
    popoverOpen = true;
    element.setAttribute('aria-expanded', 'true');
    documentReference.addEventListener('pointerdown', closeOnOutsidePress, true);
    documentReference.addEventListener('keydown', closeOnEscape, true);
  }

  function closePopover() {
    if (!popoverOpen) return;
    popoverOpen = false;
    element.setAttribute('aria-expanded', 'false');
    if (popoverInstance) {
      popoverInstance.element.hidden = true;
      popoverInstance.element.setAttribute('hidden', '');
      if (autoMountedPopover) {
        popoverInstance.element.remove();
        autoMountedPopover = false;
      }
    }
    documentReference.removeEventListener('pointerdown', closeOnOutsidePress, true);
    documentReference.removeEventListener('keydown', closeOnEscape, true);
  }

  function togglePopover() {
    if (popoverOpen) closePopover();
    else openPopover();
  }

  function onMarkClick() {
    togglePopover();
  }

  function onMarkKeyDown(event) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      togglePopover();
    }
  }

  element.addEventListener('click', onMarkClick);
  element.addEventListener('keydown', onMarkKeyDown);

  function show(pending) {
    if (pending === shown) {
      return;
    }
    shown = pending;
    label.textContent = pending ? BAKE_MARK_LABEL : '';
    element.hidden = !pending;
  }

  function showProgress(stageText, percent) {
    shown = true;
    const rounded = Math.min(100, Math.max(0, Math.round(percent)));
    label.textContent = `${stageText} ${rounded}%`;
    element.hidden = false;
  }

  function dispose() {
    closePopover();
    element.removeEventListener('click', onMarkClick);
    element.removeEventListener('keydown', onMarkKeyDown);
  }

  return {
    element,
    show,
    showProgress,
    openPopover,
    closePopover,
    togglePopover,
    get isPopoverOpen() {
      return popoverOpen;
    },
    get popover() {
      return ensurePopover();
    },
    dispose,
  };
}
