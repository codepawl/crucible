// The "customize" control of a floating bar: a small button that opens a list of every control the bar can hold, each
// with a checkbox that shows or hides it. The choice is a list of hidden ids, kept in the browser for the session.
import { attachBarPopover } from './studio-bar-popover.js';

const STORAGE_PREFIX = 'crucible.studio.bar-items.';

function readHiddenIds(storage, storageKey) {
  try {
    const parsed = JSON.parse(storage?.getItem(storageKey) ?? '[]');
    if (Array.isArray(parsed)) return new Set(parsed.filter(id => typeof id === 'string'));
  } catch {
    // A blocked or damaged store means every control shows.
  }
  return new Set();
}

function writeHiddenIds(storage, storageKey, hiddenIds) {
  try {
    if (hiddenIds.size === 0) storage?.removeItem(storageKey);
    else storage?.setItem(storageKey, JSON.stringify([...hiddenIds]));
  } catch {
    // The choice is only remembered when the browser lets the page keep it.
  }
}

/**
 * `items` is `[{ id, label, element }]`: the controls the person can show or hide. The button and the list are put at the
 * end of `bar`. `onChange` runs after every change so the bar can be measured again.
 */
export function createBarCustomizer({ documentReference, bar, items, key, storage = null, createIconButton, onChange = () => {} }) {
  const storageKey = `${STORAGE_PREFIX}${key}`;
  const knownIds = new Set(items.map(item => item.id));
  const hiddenIds = new Set([...readHiddenIds(storage, storageKey)].filter(id => knownIds.has(id)));

  const button = createIconButton(documentReference, 'settings', 'Customize tools', { attributes: { 'aria-haspopup': 'true' }, dataset: { barCustomize: 'true' } });
  const panel = documentReference.createElement('div');
  panel.className = 'crucible-studio-bar-popover crucible-studio-island';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', 'Tools shown');

  const heading = documentReference.createElement('p');
  heading.className = 'crucible-studio-bar-popover-title';
  heading.textContent = 'Show tools';
  panel.append(heading);

  const checkboxes = new Map();
  for (const item of items) {
    const row = documentReference.createElement('label');
    row.className = 'crucible-studio-bar-option';
    const checkbox = documentReference.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.barItem = item.id;
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) hiddenIds.delete(item.id);
      else hiddenIds.add(item.id);
      applyVisibility();
      writeHiddenIds(storage, storageKey, hiddenIds);
      onChange();
    });
    const icon = item.element.querySelector?.('svg')?.cloneNode?.(true);
    const text = documentReference.createElement('span');
    text.textContent = item.label;
    row.append(checkbox, ...(icon ? [icon] : []), text);
    panel.append(row);
    checkboxes.set(item.id, checkbox);
  }

  const resetButton = documentReference.createElement('button');
  resetButton.type = 'button';
  resetButton.className = 'crucible-studio-bar-options-reset';
  resetButton.textContent = 'Show all';
  resetButton.setAttribute('aria-label', 'Show all');
  resetButton.addEventListener('click', () => {
    hiddenIds.clear();
    applyVisibility();
    writeHiddenIds(storage, storageKey, hiddenIds);
    onChange();
  });
  panel.append(resetButton);

  // A group with nothing left in it leaves the bar with its gap, and so does the rule above an emptied group.
  function applyVisibility() {
    const parents = new Set();
    for (const item of items) {
      const hidden = hiddenIds.has(item.id);
      item.element.dataset.barHidden = String(hidden);
      checkboxes.get(item.id).checked = !hidden;
      parents.add(item.element.parentNode);
    }
    for (const parent of parents) {
      const members = items.filter(item => item.element.parentNode === parent);
      parent.dataset.barEmpty = String(members.every(item => hiddenIds.has(item.id)));
    }
    for (const rule of bar.querySelectorAll('.crucible-studio-toolbar-rule')) {
      const next = rule.nextElementSibling;
      rule.dataset.barEmpty = String(Boolean(next) && next.dataset.barEmpty === 'true');
    }
  }

  const popover = attachBarPopover({ documentReference, bar, button, panel });

  bar.append(button, panel);
  applyVisibility();

  return {
    button,
    panel,
    get hiddenIds() {
      return new Set(hiddenIds);
    },
    setOpen: popover.setOpen,
    dispose: popover.dispose,
  };
}

export const STUDIO_BAR_CUSTOMIZE_CSS = `
[data-bar-hidden="true"],
[data-bar-empty="true"] { display: none !important; }
/* The list is drawn like the Add menu: 24px rows, 12px text, 15px icons, and a dot at the end of each row that is shown.
   The checkbox stays a real checkbox, drawn as that dot, so the keyboard and screen readers keep it. */
.crucible-studio-bar-popover[aria-label="Tools shown"] { min-inline-size: 176px; padding: 4px; gap: 0; font-size: 12px; }
.crucible-studio-bar-popover[aria-label="Tools shown"] .crucible-studio-bar-popover-title { margin: 0; padding: 4px 8px; }
.crucible-studio-bar-option {
  display: flex;
  align-items: center;
  gap: 8px;
  min-block-size: 24px;
  padding: 4px 8px;
  border-radius: 6px;
  white-space: nowrap;
  cursor: pointer;
}
.crucible-studio-bar-option:hover { background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
.crucible-studio-bar-option:has(input:focus-visible) { outline: 2px solid var(--studio-accent); outline-offset: -2px; }
.crucible-studio .crucible-studio-bar-option input[type="checkbox"] {
  appearance: none;
  order: 2;
  flex: none;
  inline-size: 8px;
  block-size: 8px;
  margin: 0 0 0 auto;
  padding-inline-start: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  outline: none;
  cursor: pointer;
}
.crucible-studio .crucible-studio-bar-option input[type="checkbox"]:checked { background: var(--studio-text); }
.crucible-studio .crucible-studio-bar-option input[type="checkbox"]::after { content: none; }
.crucible-studio-bar-option span { padding-inline-end: 16px; }
.crucible-studio-bar-option .crucible-studio-icon { flex: none; inline-size: 15px; block-size: 15px; color: var(--studio-muted); }
.crucible-studio-bar-option:has(input:not(:checked)) span { color: var(--studio-muted); }
.crucible-studio .crucible-studio-bar-options-reset {
  margin-block-start: 2px;
  min-block-size: 24px;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  font: inherit;
  display: flex;
  justify-content: flex-start;
  text-align: start;
  cursor: pointer;
}
.crucible-studio-bar-options-reset:hover { color: var(--studio-text); background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
`;
