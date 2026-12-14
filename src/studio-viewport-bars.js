// The movable bars Studio lays over the viewport apart from the shading switcher: the tool strip, which can be dragged and
// customised, and the transform bar with its snapping and proportional groups. studio.js hands over what they act on.
import { createBarCustomizer, STUDIO_BAR_CUSTOMIZE_CSS } from './studio-bar-customize.js';
import { STUDIO_BAR_POPOVER_CSS } from './studio-bar-popover.js';
import { browserStorage, makeBarMovable, STUDIO_MOVABLE_BAR_CSS } from './studio-movable-bar.js';
import { createOrientationGroup, createProportionalGroup, createSnapGroup, createTransformBar, STUDIO_TRANSFORM_BAR_CSS } from './studio-transform-bar.js';
import { createModeSwitcherGroup } from './studio-mode-switcher.js';
import { createPivotGroup } from './studio-pivot.js';

// The groups of the tool strip whose controls a person may hide. Edit-mode controls come and go on their own and stay out.
const CUSTOMIZABLE_GROUPS = Object.freeze(['Transform tool', 'Snapping', 'Edit the scene', 'Show or hide']);

function plainLabel(button) {
  const name = (button.getAttribute('aria-label') ?? '').replace(/\s*\(.*$/, '').replace(/^Snapping (on|off)$/, 'Snapping').replace(/^Show or hide the /, '');
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

function customizableItems(toolbarElement) {
  const items = [];
  for (const group of toolbarElement.querySelectorAll('.crucible-studio-group')) {
    const groupLabel = group.getAttribute('aria-label');
    if (!CUSTOMIZABLE_GROUPS.includes(groupLabel)) continue;
    group.querySelectorAll('button').forEach((button, index) => {
      items.push({ id: `${groupLabel}:${index}`, label: plainLabel(button), element: button });
    });
  }
  return items;
}

/**
 * `toolbarElement` is the tool strip; it gets a grip and a customize button. The transform bar reads and writes the same
 * preferences as Settings. `proportional` says what the proportional group needs from edit mode, and `proportionalMenuButton`
 * is the strip's own chevron for the popover that edit mode builds.
 */
export function createViewportBars({ documentReference, createElement, createIconButton, createIcon, controller, viewportElement, toolbarElement, preferences, setPreferences, toggleSnapping, keyLabel, proportional, proportionalMenuButton, proportionalPopoverId, modeSwitcher = null }) {
  const storage = browserStorage(documentReference);
  let railElement = toolbarElement.querySelector?.('.crucible-studio-toolbar-rail') ?? null;
  if (!railElement) {
    railElement = createElement(documentReference, 'div', { className: 'crucible-studio-toolbar-rail' });
    const existingChildren = [...(toolbarElement.children ?? [])];
    if (existingChildren.length > 0) railElement.append(...existingChildren);
    toolbarElement.append(railElement);
  }
  const syncRailOverflow = () => {
    if (!railElement?.dataset) return;
    const top = (railElement.scrollTop ?? 0) > 1;
    const bottom = (railElement.scrollTop ?? 0) + (railElement.clientHeight ?? 0) < (railElement.scrollHeight ?? 0) - 1;
    railElement.dataset.overflowTop = String(top);
    railElement.dataset.overflowBottom = String(bottom);
  };
  const toolStrip = makeBarMovable({ bar: toolbarElement, bounds: viewportElement, key: 'tools', label: 'the tool strip', axis: 'column', documentReference, storage, onReclamp: syncRailOverflow });
  const customizer = createBarCustomizer({
    documentReference,
    bar: toolbarElement,
    items: customizableItems(toolbarElement),
    key: 'tools',
    storage,
    createIconButton,
    onChange: () => {
      toolStrip.reclamp();
      syncRailOverflow();
    },
  });
  railElement?.addEventListener?.('scroll', syncRailOverflow, { passive: true });
  syncRailOverflow();

  // The popover of proportional editing opens beside whichever chevron was pressed last: the strip's or the bar's.
  let popoverAnchor = null;
  proportionalMenuButton.addEventListener('click', () => {
    popoverAnchor = null;
  }, true);
  const bar = createTransformBar({
    documentReference,
    createElement,
    viewportElement,
    groups: [
      ...(modeSwitcher ? [createModeSwitcherGroup({ createElement, createIconButton, createIcon, ...modeSwitcher })] : []),
      createOrientationGroup({ createIconButton, createIcon, preferences, setPreferences }),
      ...(controller ? [createPivotGroup({ createIconButton, createIcon, preferences, setPreferences, controller })] : []),
      createSnapGroup({ createIconButton, createIcon, preferences, setPreferences, toggleSnapping, keyLabel }),
      createProportionalGroup({ createIconButton, ...proportional, keyLabel, popoverId: proportionalPopoverId, onOpenOptions: chevron => { popoverAnchor = chevron; } }),
    ],
  });

  return {
    transformElement: bar.element,
    sync() {
      bar.sync();
      syncRailOverflow();
    },
    get proportionalAnchor() {
      return popoverAnchor ?? proportionalMenuButton;
    },
    toggleToolStrip() {
      toolbarElement.hidden = !toolbarElement.hidden;
      if (!toolbarElement.hidden) syncRailOverflow();
      return !toolbarElement.hidden;
    },
    dispose() {
      railElement?.removeEventListener?.('scroll', syncRailOverflow);
      toolStrip.dispose();
      customizer.dispose();
      bar.dispose();
    },
  };
}

export const STUDIO_VIEWPORT_BARS_CSS = `.crucible-studio-toolbar[hidden] { display: none; }
.crucible-studio-toolbar {
  gap: var(--studio-space-8);
  max-block-size: calc(100% - var(--studio-top) - var(--studio-edge));
}
.crucible-studio[data-drawer-open="true"] .crucible-studio-toolbar {
  max-block-size: calc(100% - var(--studio-top) - var(--studio-edge) - var(--studio-drawer-clear, 0px));
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-toolbar {
  max-block-size: calc(100% - var(--studio-dock-bar) - var(--studio-dock-gutter) * 2 - var(--studio-edge) * 2);
}
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-drawer-open="true"] .crucible-studio-toolbar {
  max-block-size: calc(100% - var(--studio-dock-bar) - var(--studio-dock-gutter) * 2 - var(--studio-edge) * 2 - var(--studio-drawer-clear, 0px));
}
.crucible-studio-toolbar-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--studio-space-8);
  flex: 1 1 auto;
  min-block-size: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: none;
  overscroll-behavior: contain;
}
.crucible-studio-toolbar-rail::-webkit-scrollbar { display: none; }
.crucible-studio-toolbar-rail[data-overflow-top="true"] {
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 var(--studio-scroll-fade, 16px), #000 100%);
  mask-image: linear-gradient(to bottom, transparent 0, #000 var(--studio-scroll-fade, 16px), #000 100%);
}
.crucible-studio-toolbar-rail[data-overflow-bottom="true"] {
  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - var(--studio-scroll-fade, 16px)), transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - var(--studio-scroll-fade, 16px)), transparent 100%);
}
.crucible-studio-toolbar-rail[data-overflow-top="true"][data-overflow-bottom="true"] {
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 var(--studio-scroll-fade, 16px), #000 calc(100% - var(--studio-scroll-fade, 16px)), transparent 100%);
  mask-image: linear-gradient(to bottom, transparent 0, #000 var(--studio-scroll-fade, 16px), #000 calc(100% - var(--studio-scroll-fade, 16px)), transparent 100%);
}
.crucible-studio-toolbar .crucible-studio-group { flex: none; gap: var(--studio-space-4); }
.crucible-studio .crucible-studio-toolbar-rail button:focus-visible { outline-offset: -2px; }
.crucible-studio-toolbar-rule { flex: none; }
${STUDIO_MOVABLE_BAR_CSS}${STUDIO_BAR_POPOVER_CSS}${STUDIO_BAR_CUSTOMIZE_CSS}${STUDIO_TRANSFORM_BAR_CSS}`;
