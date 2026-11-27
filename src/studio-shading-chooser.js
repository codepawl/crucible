// The pie that Z opens at the pointer: the four shading modes around the point, one key each (1 to 4), a click or the key
// picks, Esc or a press anywhere else closes it. It only reports `onPick(modeId)`.
const PIE_RADIUS = 74;
// Wireframe to the left, Solid above, Material to the right, Rendered below: the order of the switcher, turning clockwise
// from the left.
const PIE_ANGLES = Object.freeze([180, 270, 0, 90]);

export function createShadingChooser({ documentReference, createElement, createIconButton, modes, container, onPick }) {
  const buttons = modes.map((mode, index) => {
    const angle = (PIE_ANGLES[index] * Math.PI) / 180;
    const button = createIconButton(documentReference, mode.icon, mode.label, { dataset: { shading: mode.id }, attributes: { 'aria-keyshortcuts': String(index + 1) } });
    button.className = 'crucible-studio-pie-item';
    // The pie names each mode itself, so the icon-button size rule and hover tooltip stay off it.
    delete button.dataset.icon;
    button.style.setProperty('--pie-x', `${Math.round(Math.cos(angle) * PIE_RADIUS)}px`);
    button.style.setProperty('--pie-y', `${Math.round(Math.sin(angle) * PIE_RADIUS)}px`);
    const name = createElement(documentReference, 'span', { className: 'crucible-studio-pie-name', textContent: `${index + 1} ${mode.label}` });
    button.append(name);
    button.addEventListener('click', () => choose(mode.id));
    return button;
  });
  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-pie', attributes: { role: 'menu', 'aria-label': 'Viewport shading' } },
    createElement(documentReference, 'span', { className: 'crucible-studio-pie-centre', attributes: { 'aria-hidden': 'true' } }),
    ...buttons,
  );
  element.hidden = true;
  let isOpen = false;

  function choose(modeId) {
    close();
    onPick(modeId);
  }

  function closeOnOutsidePress(event) {
    if ((event.composedPath?.() ?? []).includes(element)) return;
    close();
  }

  /** Opens the pie centred on a point of the container, kept far enough from its edges to show whole. */
  function open({ x, y }, currentMode) {
    const width = container.getBoundingClientRect?.().width || 0;
    const height = container.getBoundingClientRect?.().height || 0;
    const reach = PIE_RADIUS + 44;
    const clampInside = (value, size) => (size > 2 * reach ? Math.min(Math.max(value, reach), size - reach) : value);
    element.style.setProperty('left', `${Math.round(clampInside(x, width))}px`);
    element.style.setProperty('top', `${Math.round(clampInside(y, height))}px`);
    element.hidden = false;
    isOpen = true;
    for (const button of buttons) button.dataset.current = String(button.dataset.shading === currentMode);
    buttons.find(button => button.dataset.current === 'true')?.focus?.({ preventScroll: true });
    documentReference.addEventListener('pointerdown', closeOnOutsidePress, true);
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    element.hidden = true;
    documentReference.removeEventListener('pointerdown', closeOnOutsidePress, true);
  }

  /** Takes the keys while the pie is open: 1 to 4 pick, Esc closes, every other key is left to the page. */
  function handleKey(event) {
    if (!isOpen) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return true;
    }
    const index = Number(event.key) - 1;
    if (Number.isInteger(index) && index >= 0 && index < modes.length && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      choose(modes[index].id);
      return true;
    }
    // Z again, or Tab, only closes: a second press of the opening key is "never mind".
    if (event.key.toLowerCase() === 'z' || event.key === 'Tab') {
      event.preventDefault();
      close();
      return true;
    }
    return false;
  }

  return { element, buttons, open, close, handleKey, get isOpen() { return isOpen; } };
}

export const STUDIO_SHADING_CHOOSER_CSS = `
.crucible-studio-pie {
  position: absolute;
  inline-size: 0;
  block-size: 0;
  z-index: 12;
  font-family: var(--studio-font);
  pointer-events: none;
}
.crucible-studio-pie[hidden] { display: none; }
.crucible-studio-pie-centre {
  position: absolute;
  inline-size: 8px;
  block-size: 8px;
  margin: -4px;
  border-radius: 50%;
  background: var(--studio-accent);
}
.crucible-studio .crucible-studio-pie-item {
  position: absolute;
  inset-inline-start: var(--pie-x);
  inset-block-start: var(--pie-y);
  translate: -50% -50%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  inline-size: 80px;
  block-size: auto;
  padding: 8px 4px 6px;
  border: 1px solid var(--studio-border);
  border-radius: 16px;
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
  color: var(--studio-text);
  pointer-events: auto;
  cursor: pointer;
}
.crucible-studio .crucible-studio-pie-item .crucible-studio-icon { inline-size: 22px; block-size: 22px; }
.crucible-studio .crucible-studio-pie-item[data-current="true"] { border-color: var(--studio-accent); }
.crucible-studio .crucible-studio-pie-item[data-current="true"] .crucible-studio-icon { fill: currentColor; }
.crucible-studio .crucible-studio-pie-item[data-shading="wireframe"][data-current="true"] .crucible-studio-icon { fill: color-mix(in srgb, currentColor 28%, transparent); }
.crucible-studio .crucible-studio-pie-item:hover { background: color-mix(in srgb, var(--studio-accent) 14%, var(--studio-panel)); }
.crucible-studio-pie-name { font-size: 11px; line-height: 1.2; color: var(--studio-muted); white-space: nowrap; }
`;
