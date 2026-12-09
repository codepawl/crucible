// The movable bars Studio lays over the viewport apart from the shading switcher: the tool strip, which can be dragged and
// customised, and the transform bar with its snapping and proportional groups. studio.js hands over what they act on.
import { createBarCustomizer, STUDIO_BAR_CUSTOMIZE_CSS } from './studio-bar-customize.js';
import { STUDIO_BAR_POPOVER_CSS } from './studio-bar-popover.js';
import { browserStorage, makeBarMovable, STUDIO_MOVABLE_BAR_CSS } from './studio-movable-bar.js';
import { createOrientationGroup, createProportionalGroup, createSnapGroup, createTransformBar, STUDIO_TRANSFORM_BAR_CSS } from './studio-transform-bar.js';
import { createModeSwitcherGroup } from './studio-mode-switcher.js';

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
export function createViewportBars({ documentReference, createElement, createIconButton, createIcon, viewportElement, toolbarElement, preferences, setPreferences, toggleSnapping, keyLabel, proportional, proportionalMenuButton, proportionalPopoverId, modeSwitcher = null }) {
  const storage = browserStorage(documentReference);
  const toolStrip = makeBarMovable({ bar: toolbarElement, bounds: viewportElement, key: 'tools', label: 'the tool strip', axis: 'column', documentReference, storage });
  const customizer = createBarCustomizer({ documentReference, bar: toolbarElement, items: customizableItems(toolbarElement), key: 'tools', storage, createIconButton, onChange: () => toolStrip.reclamp() });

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
      createSnapGroup({ createIconButton, createIcon, preferences, setPreferences, toggleSnapping, keyLabel }),
      createProportionalGroup({ createIconButton, ...proportional, keyLabel, popoverId: proportionalPopoverId, onOpenOptions: chevron => { popoverAnchor = chevron; } }),
    ],
  });

  return {
    transformElement: bar.element,
    sync: bar.sync,
    get proportionalAnchor() {
      return popoverAnchor ?? proportionalMenuButton;
    },
    toggleToolStrip() {
      toolbarElement.hidden = !toolbarElement.hidden;
      return !toolbarElement.hidden;
    },
    dispose() {
      toolStrip.dispose();
      customizer.dispose();
      bar.dispose();
    },
  };
}

export const STUDIO_VIEWPORT_BARS_CSS = `.crucible-studio-toolbar[hidden] { display: none; }
${STUDIO_MOVABLE_BAR_CSS}${STUDIO_BAR_POPOVER_CSS}${STUDIO_BAR_CUSTOMIZE_CSS}${STUDIO_TRANSFORM_BAR_CSS}`;
