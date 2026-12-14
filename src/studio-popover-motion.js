// How a Studio menu grows out of its trigger: the corner it scales from and the few pixels it starts displaced toward the trigger.
const SHIFT_DISTANCE = '4px';

/** The two custom properties the popover styles read, from the way the menu opened. */
export function popoverOpeningStyle({ beside = false, opensLeftward = false, opensUpward = false } = {}) {
  const originX = opensLeftward ? '100%' : '0';
  const originY = opensUpward ? '100%' : '0';
  let shift = opensUpward ? `0 ${SHIFT_DISTANCE}` : `0 -${SHIFT_DISTANCE}`;
  if (beside) {
    shift = opensLeftward ? `${SHIFT_DISTANCE} 0` : `-${SHIFT_DISTANCE} 0`;
  }
  return { origin: `${originX} ${originY}`, shift };
}

/** The longest duration in a computed `transition-duration` list, in milliseconds; 0 when the value is missing or has none. */
export function longestTransitionMilliseconds(transitionDuration) {
  let longest = 0;
  for (const part of String(transitionDuration ?? '').split(',')) {
    const trimmed = part.trim();
    const amount = Number.parseFloat(trimmed);
    if (!Number.isFinite(amount)) {
      continue;
    }
    longest = Math.max(longest, trimmed.endsWith('ms') ? amount : amount * 1000);
  }
  return longest;
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'Hyper', 'Super', 'OS']);

/** A key that only modifies the next input, so holding it during a click does not make that click a keyboard action. */
export function isModifierKey(key) {
  return MODIFIER_KEYS.has(key);
}

/** True when a Studio popover is open in either a real browser or the test DOM. */
export function isPopoverOpen(popover) {
  return Boolean(popover && (popover.popoverOpen || popover.matches?.(':popover-open')));
}

/**
 * Wires desktop menubar hover-switching between `[button, popover]` pairs, keeps `aria-expanded` in sync,
 * and stops an immediate click on a hover-opened menu button from toggling it straight back closed.
 */
export function wireMenubarHoverSwitch(menuPairs, switchMenubarMenu, { clickGuardMs = 400 } = {}) {
  let hoverSwitchedButton = null;
  let hoverSwitchedAt = 0;
  for (const [menuButton, menuPopover] of menuPairs) {
    menuButton.addEventListener('pointerenter', () => {
      const openPair = menuPairs.find(([, otherPopover]) => otherPopover !== menuPopover && isPopoverOpen(otherPopover));
      if (openPair) {
        hoverSwitchedButton = menuButton;
        hoverSwitchedAt = Date.now();
        switchMenubarMenu(openPair[1], menuPopover, () => menuPopover.showPopover?.());
      }
    });
    menuButton.addEventListener('click', event => {
      if (hoverSwitchedButton === menuButton && Date.now() - hoverSwitchedAt < clickGuardMs && isPopoverOpen(menuPopover)) {
        hoverSwitchedButton = null;
        event.preventDefault();
        return;
      }
      hoverSwitchedButton = null;
    });
    menuPopover.addEventListener('toggle', event => menuButton.setAttribute('aria-expanded', event.newState === 'open' ? 'true' : 'false'));
  }
}
