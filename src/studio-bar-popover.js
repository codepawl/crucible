// The small panel that opens beside a floating bar from one of its buttons. The panel is a child of the bar, so it moves
// with it. It opens to the right of the bar, or to the left when the bar has been moved against the right edge; it closes
// on Esc (focus returns to the button), on a press anywhere else, and on a second press of the button.
const PANEL_ROOM_PIXELS = 260;

export function attachBarPopover({ documentReference, bar, button, panel }) {
  panel.hidden = true;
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
      const room = (documentReference.defaultView?.innerWidth ?? Infinity) - bar.getBoundingClientRect().right;
      panel.dataset.side = room < PANEL_ROOM_PIXELS ? 'start' : 'end';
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
.crucible-studio-bar-popover[hidden] { display: none; }
.crucible-studio-bar-popover-title {
  margin: 0 0 4px;
  padding-inline: 4px;
  color: var(--studio-muted);
  font-weight: 600;
}
`;
