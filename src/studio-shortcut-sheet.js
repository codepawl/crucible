// The keyboard shortcut sheet of Studio: a search field, a short list of sections on the left and one scrolling list of keys.
// The rows come from shortcutSheetGroups, so the sheet always shows the keys of the active keymap and mouse map.
import { watchScrollFades } from './studio-help.js';

// The sections of the side list, each a run of sheet groups that a person looks for together.
const SHEET_SECTIONS = Object.freeze([
  Object.freeze({ title: 'Basics', icon: 'save', groups: Object.freeze(['File', 'History', 'Selection', 'Help and settings']) }),
  Object.freeze({ title: 'Mouse', icon: 'select', groups: Object.freeze(['Mouse', 'Mouse view', 'Mouse buttons']) }),
  Object.freeze({ title: 'Objects', icon: 'duplicate', groups: Object.freeze(['Clipboard and objects', 'Hierarchy']) }),
  Object.freeze({ title: 'Transform', icon: 'translate', groups: Object.freeze(['Transform and tools', 'Holding an object', 'Axis or plane while holding']) }),
  Object.freeze({ title: 'View', icon: 'camera', groups: Object.freeze(['View']) }),
  Object.freeze({ title: 'Mesh', icon: 'meshVertex', groups: Object.freeze(['Mesh editing', 'Mesh selection', 'Mesh tools', 'Mesh surface']) }),
  Object.freeze({ title: 'Animation', icon: 'keyframe', groups: Object.freeze(['Animation']) }),
]);

/** The groups of the sheet in section order, each with the title of the section it belongs to; a group no section names goes last. */
export function sectionedSheetGroups(groups) {
  const byTitle = new Map(groups.map(group => [group.title, group]));
  const ordered = [];
  for (const section of SHEET_SECTIONS) {
    for (const groupTitle of section.groups) {
      const group = byTitle.get(groupTitle);
      if (!group) continue;
      ordered.push({ ...group, section: section.title });
      byTitle.delete(groupTitle);
    }
  }
  for (const group of byTitle.values()) ordered.push({ ...group, section: 'Basics' });
  return ordered;
}

/** True when a row's label or keys hold every word of `query`, ignoring case. */
export function sheetRowMatches(row, query) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${row.label} ${row.keys}`.toLowerCase();
  return words.every(word => text.includes(word));
}

function createKeyChips(documentReference, createElement, keys) {
  const keysElement = createElement(documentReference, 'span', { className: 'crucible-studio-shortcut-keys' });
  keys.split(', ').forEach((alternative, index) => {
    // The comma stays in the text, so the row reads and copies as "X, Delete"; only the chips are drawn.
    if (index > 0) keysElement.append(createElement(documentReference, 'span', { className: 'crucible-studio-shortcut-or', textContent: ', ' }));
    keysElement.append(createElement(documentReference, 'kbd', { textContent: alternative }));
  });
  return keysElement;
}

/**
 * Builds the sheet dialog. `getGroups()` returns the groups of shortcutSheetGroups for the keymap in force. Returns
 * `{ dialog, fill, show }`: `fill` redraws the rows, `show(returnFocusTo)` opens it and gives the focus back on close.
 */
export function createShortcutSheet({ documentReference, createElement, createIcon, createIconButton, getGroups }) {
  const heading = createElement(documentReference, 'h2', { id: 'crucible-studio-shortcuts-title', textContent: 'Keyboard shortcuts' });
  heading.prepend(createIcon(documentReference, 'keyboard'));
  const closeButton = createIconButton(documentReference, 'close', 'Close the shortcuts');
  const search = createElement(documentReference, 'input', {
    type: 'search',
    className: 'crucible-studio-shortcuts-search',
    attributes: { 'aria-label': 'Find a shortcut', placeholder: 'Find a shortcut or a key', autocomplete: 'off', spellcheck: 'false' },
  });
  const sectionList = createElement(documentReference, 'nav', { className: 'crucible-studio-shortcuts-sections', attributes: { 'aria-label': 'Shortcut sections' } });
  const list = createElement(documentReference, 'div', { className: 'crucible-studio-shortcuts crucible-studio-fade-scroll', attributes: { tabindex: '-1' } });
  const emptyNote = createElement(documentReference, 'p', { className: 'crucible-studio-shortcuts-empty', textContent: 'No shortcut matches', hidden: true });
  const dialog = createElement(
    documentReference,
    'dialog',
    { className: 'crucible-studio-shortcuts-dialog', attributes: { 'aria-labelledby': 'crucible-studio-shortcuts-title', closedby: 'any' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-shortcuts-head' }, heading, search, closeButton),
    createElement(documentReference, 'div', { className: 'crucible-studio-shortcuts-body' }, sectionList, createElement(documentReference, 'div', { className: 'crucible-studio-shortcuts-main' }, list, emptyNote)),
  );
  const syncFades = watchScrollFades(list);
  const sectionButtons = new Map();
  const firstGroupOfSection = new Map();

  function createGroup(group) {
    const groupElement = createElement(
      documentReference,
      'section',
      { className: 'crucible-studio-shortcut-group', dataset: { group: group.title, section: group.section } },
      createElement(documentReference, 'h3', {}, createIcon(documentReference, group.icon), createElement(documentReference, 'span', { textContent: group.title })),
      ...group.rows.map(row => createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-shortcut-item', dataset: { search: `${row.label} ${row.keys}` } },
        createElement(documentReference, 'span', { textContent: row.label }),
        createKeyChips(documentReference, createElement, row.keys),
      )),
    );
    if (!firstGroupOfSection.has(group.section)) firstGroupOfSection.set(group.section, groupElement);
    return groupElement;
  }

  function markSection(sectionTitle) {
    for (const [title, button] of sectionButtons) button.setAttribute('aria-current', String(title === sectionTitle));
  }

  // The section of the first group whose heading is at or above the top of the list is the one being read.
  function syncCurrentSection() {
    const listTop = list.getBoundingClientRect?.().top ?? 0;
    let current = SHEET_SECTIONS[0].title;
    for (const [sectionTitle, groupElement] of firstGroupOfSection) {
      if (groupElement.hidden) continue;
      if ((groupElement.getBoundingClientRect?.().top ?? 0) - listTop <= 8) current = sectionTitle;
    }
    markSection(current);
  }

  function applyFilter() {
    const query = search.value;
    let anyShown = false;
    for (const groupElement of list.querySelectorAll('.crucible-studio-shortcut-group')) {
      let groupShown = false;
      for (const item of groupElement.querySelectorAll('.crucible-studio-shortcut-item')) {
        const shown = sheetRowMatches({ label: item.dataset.search, keys: '' }, query);
        item.hidden = !shown;
        groupShown ||= shown;
      }
      groupElement.hidden = !groupShown;
      anyShown ||= groupShown;
    }
    for (const [sectionTitle, button] of sectionButtons) {
      button.disabled = !Array.from(list.querySelectorAll('.crucible-studio-shortcut-group')).some(group => group.dataset.section === sectionTitle && !group.hidden);
    }
    emptyNote.hidden = anyShown;
    list.scrollTop = 0;
    syncFades();
    syncCurrentSection();
  }

  function fill() {
    const groups = sectionedSheetGroups(getGroups());
    firstGroupOfSection.clear();
    list.replaceChildren(...groups.map(createGroup));
    sectionButtons.clear();
    sectionList.replaceChildren(...SHEET_SECTIONS.filter(section => firstGroupOfSection.has(section.title)).map(section => {
      const button = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-shortcuts-section' }, createIcon(documentReference, section.icon), createElement(documentReference, 'span', { textContent: section.title }));
      button.addEventListener('click', () => {
        const target = firstGroupOfSection.get(section.title);
        list.scrollTop = target.offsetTop - list.offsetTop;
        markSection(section.title);
        syncFades();
      });
      sectionButtons.set(section.title, button);
      return button;
    }));
    applyFilter();
  }

  search.addEventListener('input', applyFilter);
  // Esc in a filled search field clears it; a second Esc closes the sheet.
  search.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || search.value === '') return;
    event.preventDefault();
    event.stopPropagation();
    search.value = '';
    applyFilter();
  });
  list.addEventListener('scroll', syncCurrentSection);
  dialog.addEventListener('keydown', event => {
    if (event.target === search) return;
    const wantsFind = event.key === '/' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f');
    if (!wantsFind) return;
    event.preventDefault();
    search.focus();
  });
  closeButton.addEventListener('click', () => dialog.close());

  let focusTarget = null;
  function show(returnFocusTo = null) {
    focusTarget = returnFocusTo;
    search.value = '';
    fill();
    dialog.showModal();
    // The focus starts on the list, so the key that opened the sheet is not typed into the search field; typing / or Ctrl+F finds.
    list.focus?.();
    syncFades();
    syncCurrentSection();
  }
  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
    focusTarget?.focus?.();
    focusTarget = null;
  });

  return { dialog, fill, show, search };
}
