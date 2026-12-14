// The side panel half of Sculpt mode: collapsible sections drawn with the same section title, row grid and value column the Object
// panel uses (studio-property-panel.js). Every control keeps its own element and handler; this module only places them in rows.
import { createPropertyLine } from './studio-property-panel.js';

const SECTION_ICONS = Object.freeze({
  brush: 'edit',
  topology: 'node',
  mask: 'eye',
  filters: 'modifiers',
  faceSets: 'material',
  stroke: 'settings',
  gesture: 'translate',
  assist: 'agent',
});

const PANEL_CSS = `
.crucible-studio-sculpt-panel[hidden] { display: none; }
.crucible-studio-sculpt-panel .crucible-studio-property-section[hidden] { display: none; }
.crucible-studio .crucible-studio-sculpt-panel .crucible-studio-prop > input[type="checkbox"] { grid-column: 2; grid-row: 1; justify-self: start; margin: 0; }
.crucible-studio .crucible-studio-sculpt-panel .crucible-studio-prop > select { text-align: end; text-align-last: end; justify-content: flex-end; padding-inline-end: var(--studio-number-inset); }
.crucible-studio-sculpt-panel .crucible-studio-prop > input[type="color"] { block-size: 28px; inline-size: 100%; padding: 2px; }
.crucible-studio-sculpt-panel .crucible-studio-prop > .crucible-studio-sculpt-group { grid-column: 2; grid-row: 1; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: var(--studio-space-4); }
.crucible-studio-sculpt-panel .crucible-studio-sculpt-group > .crucible-studio-sculpt-chip { min-block-size: 28px; min-inline-size: 28px; padding-block: 0; padding-inline: var(--studio-space-4); text-align: center; }
.crucible-studio-sculpt-panel .crucible-studio-prop[data-sculpt-radial-stepper] { grid-template-columns: minmax(min-content, 45%) 28px minmax(0, 1fr) 28px; column-gap: var(--studio-space-4); }
.crucible-studio-sculpt-panel .crucible-studio-prop[data-sculpt-radial-stepper] > .crucible-studio-prop-head { padding-inline-end: var(--studio-space-4); }
.crucible-studio-sculpt-panel .crucible-studio-prop[data-sculpt-radial-stepper] > :is(button, input) { grid-row: 1; }
.crucible-studio-sculpt-panel .crucible-studio-prop[data-sculpt-radial-stepper] > button:first-of-type { grid-column: 2; }
.crucible-studio-sculpt-panel .crucible-studio-prop[data-sculpt-radial-stepper] > input { grid-column: 3; padding-inline-end: var(--studio-space-8); }
.crucible-studio-sculpt-panel .crucible-studio-prop[data-sculpt-radial-stepper] > button:last-of-type { grid-column: 4; }
.crucible-studio-sculpt-panel .crucible-studio-prop > button.crucible-studio-sculpt-chip {
  grid-column: 2;
  grid-row: 1;
  inline-size: 100%;
  min-block-size: 28px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 7%, transparent);
  font-size: 11.5px;
  text-align: center;
  white-space: nowrap;
}
.crucible-studio-sculpt-panel .crucible-studio-prop > button.crucible-studio-sculpt-chip[aria-pressed="true"] { border-color: var(--studio-accent); color: var(--studio-accent); }
.crucible-studio-sculpt-panel .crucible-studio-sculpt-assist-form { display: grid; column-gap: 8px; row-gap: var(--studio-space-4); }
.crucible-studio-sculpt-panel .crucible-studio-prop > button.crucible-studio-sculpt-chip[type="submit"] { grid-row: 2; }
.crucible-studio-sculpt-panel .crucible-studio-sculpt-assist-input { grid-column: 2; grid-row: 1; inline-size: auto; min-inline-size: 0; min-block-size: 28px; }
.crucible-studio-sculpt-panel .crucible-studio-prop > button.crucible-studio-sculpt-assist-chip { grid-column: 2; grid-row: 1; min-block-size: 28px; inline-size: 100%; border-radius: 8px; background: color-mix(in srgb, var(--studio-text) 7%, transparent); font-size: 11.5px; text-align: start; white-space: nowrap; }
.crucible-studio-sculpt-panel .crucible-studio-sculpt-stroke-popover {
  position: static;
  inline-size: auto;
  padding: 0;
  border: 0;
  box-shadow: none;
  background: none;
}
.crucible-studio-sculpt-panel .crucible-studio-sculpt-stroke-row { grid-template-columns: minmax(min-content, 45%) minmax(0, 1fr) 40px; min-block-size: 28px; column-gap: var(--studio-space-8); font-size: 11.5px; }
.crucible-studio-sculpt-panel .crucible-studio-sculpt-stroke-check { min-block-size: 28px; font-size: 11.5px; color: var(--studio-muted); }
.crucible-studio-sculpt-panel .crucible-studio-sculpt-stroke-presets { grid-template-columns: minmax(0, 1fr) auto; }
`;

function ensureStyles(documentReference) {
  if (documentReference.querySelector?.('style[data-sculpt-panel]')) return;
  const style = documentReference.createElement('style');
  style.dataset.sculptPanel = 'true';
  style.textContent = PANEL_CSS;
  (documentReference.head ?? documentReference.documentElement)?.append(style);
}

/** Turns a `label > span + control` field of a module into one row of the Object panel's grid, keeping its control element. */
export function liftField(documentReference, label) {
  const caption = [...label.children].find(child => child.tagName.toLowerCase() === 'span');
  const head = documentReference.createElement('div');
  head.className = 'crucible-studio-prop-head';
  caption.className = 'crucible-studio-prop-label';
  caption.title = caption.textContent;
  head.append(caption);
  label.className = 'crucible-studio-prop';
  label.prepend(head);
  return label;
}

/** Turns an element that already holds a caption span and its control into a row, for the stepper of the radial count. */
export function labelledLine(documentReference, element, text) {
  const head = documentReference.createElement('div');
  head.className = 'crucible-studio-prop-head';
  const caption = documentReference.createElement('span');
  caption.className = 'crucible-studio-prop-label';
  caption.textContent = text;
  caption.title = text;
  head.append(caption);
  element.className = `${element.className} crucible-studio-prop`.trim();
  element.prepend(head);
  return element;
}

export function valueLine(documentReference, label, ...controls) {
  return createPropertyLine(documentReference, createRowElement, label, ...controls);
}

function createRowElement(documentReference, tag, properties = {}, ...children) {
  const element = documentReference.createElement(tag);
  if (properties.className) element.className = properties.className;
  if (properties.textContent !== undefined) element.textContent = properties.textContent;
  if (properties.title) element.title = properties.title;
  element.append(...children);
  return element;
}

function createFoldMemory() {
  const open = new Map();
  return { isOpen: (id, openByDefault) => open.get(id) ?? openByDefault, setOpen: (id, value) => open.set(id, value) };
}

/**
 * The sections of the sculpt panel. `sections` is a list of { id, title, rows }; `groups` is the same fold memory the property panels use,
 * so a section a person folded stays folded. Returns the panel element and the section elements by id.
 */
export function createSculptPanel({ documentReference, sections, groups = createFoldMemory(), createIcon = null }) {
  ensureStyles(documentReference);
  const element = documentReference.createElement('div');
  element.className = 'crucible-studio-properties crucible-studio-sculpt-panel';
  element.dataset.sculptPanel = 'true';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'Sculpt options');
  const byId = {};
  for (const section of sections) {
    const rows = documentReference.createElement('div');
    rows.className = 'crucible-studio-property-rows';
    rows.append(...section.rows);
    const title = documentReference.createElement('button');
    title.type = 'button';
    title.className = 'crucible-studio-property-title';
    const label = documentReference.createElement('span');
    label.textContent = section.title;
    const marks = [];
    if (createIcon) {
      const chevron = createIcon(documentReference, 'chevron');
      chevron.setAttribute('class', 'crucible-studio-icon crucible-studio-chevron');
      const icon = createIcon(documentReference, SECTION_ICONS[section.id] ?? 'settings');
      icon.setAttribute('class', 'crucible-studio-icon crucible-studio-section-icon');
      marks.push(chevron, icon);
    }
    title.append(...marks, label);
    const container = documentReference.createElement('div');
    container.className = 'crucible-studio-property-section';
    container.dataset.section = `sculpt-${section.id}`;
    container.append(title, rows);
    const showOpen = open => {
      container.dataset.open = open ? 'true' : 'false';
      title.setAttribute('aria-expanded', open ? 'true' : 'false');
      rows.hidden = !open;
    };
    showOpen(groups.isOpen(`sculpt.${section.id}`, false));
    title.addEventListener('click', () => {
      const open = container.dataset.open !== 'true';
      groups.setOpen(`sculpt.${section.id}`, open);
      showOpen(open);
    });
    byId[section.id] = container;
    element.append(container);
  }
  return { element, sections: byId };
}
