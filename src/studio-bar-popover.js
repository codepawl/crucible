// The small panel that opens from a button of a floating bar. The panel is a child of the bar, so it moves with it. Beside a
// standing bar (`opens: 'beside'`) it opens to the right of the bar, or to the left when the bar has been moved against the
// right edge; under a lying bar (`opens: 'below'`) it hangs from the bar, starting at its button, or ending at it when the
// button is near the right edge. It closes on Esc (focus returns to the button), on a press anywhere else, and on a second
// press of the button.
const PANEL_ROOM_PIXELS = 260;
const PANEL_OPENINGS = Object.freeze(['beside', 'below']);

function placeBelow(panel, bar, button, windowWidth, windowHeight) {
  const barBox = bar.getBoundingClientRect();
  const buttonBox = button.getBoundingClientRect();
  // A bar moved into the lower half has its panel above it instead, so the panel stays on screen.
  panel.dataset.upward = String(barBox.top > windowHeight / 2);
  const endsAtButton = windowWidth - buttonBox.left < PANEL_ROOM_PIXELS;
  panel.style.insetInlineStart = endsAtButton ? 'auto' : `${Math.round(buttonBox.left - barBox.left)}px`;
  panel.style.insetInlineEnd = endsAtButton ? `${Math.round(barBox.right - buttonBox.right)}px` : 'auto';
}

export function attachBarPopover({ documentReference, bar, button, panel, opens = 'beside' }) {
  if (!PANEL_OPENINGS.includes(opens)) throw new TypeError(`attachBarPopover opens must be one of ${PANEL_OPENINGS.join(', ')}; got ${opens}.`);
  panel.hidden = true;
  panel.dataset.opens = opens;
  button.setAttribute('aria-expanded', 'false');

  function closeOnOutsidePress(event) {
    const path = event.composedPath?.() ?? [];
    if (path.includes(panel) || path.includes(button)) return;
    setOpen(false);
  }

  function setOpen(open) {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      const windowWidth = documentReference.defaultView?.innerWidth ?? Infinity;
      if (opens === 'below') placeBelow(panel, bar, button, windowWidth, documentReference.defaultView?.innerHeight ?? Infinity);
      else panel.dataset.side = windowWidth - bar.getBoundingClientRect().right < PANEL_ROOM_PIXELS ? 'start' : 'end';
      documentReference.addEventListener('pointerdown', closeOnOutsidePress, true);
    } else {
      documentReference.removeEventListener('pointerdown', closeOnOutsidePress, true);
    }
  }

  button.addEventListener('click', () => setOpen(panel.hidden));
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    setOpen(false);
    button.focus();
  });

  return {
    setOpen,
    get isOpen() {
      return !panel.hidden;
    },
    dispose() {
      documentReference.removeEventListener('pointerdown', closeOnOutsidePress, true);
    },
  };
}

export const STUDIO_BAR_POPOVER_CSS = `
.crucible-studio-bar-popover {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: calc(100% + 8px);
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  min-inline-size: 190px;
  padding: 8px;
  z-index: 8;
  font-family: var(--studio-font);
  font-size: 13px;
  color: var(--studio-text);
}
.crucible-studio-bar-popover[data-side="start"] {
  inset-inline-start: auto;
  inset-inline-end: calc(100% + 8px);
}
.crucible-studio-bar-popover[data-opens="below"] {
  inset-block-start: calc(100% + 8px);
}
.crucible-studio-bar-popover[data-opens="below"][data-upward="true"] {
  inset-block: auto calc(100% + 8px);
}
.crucible-studio-bar-popover[hidden] { display: none; }
.crucible-studio-bar-popover-title {
  margin: 0 0 4px;
  padding-inline: 4px;
  color: var(--studio-muted);
  font-weight: 600;
}
`;
