import { studioIconPath } from './studio-icons.js';

// The cascading menus of Studio (Add, Add Modifier): a Search row on top, then one small row per category that opens its list
// beside it, the way a desktop 3D app's Add menu does. Typing anywhere in the menu goes to Search, and its matches replace the
// categories as one flat list. A category of one entry is that entry's own row, with no list to open.

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** A stroke icon drawn the way Studio draws every icon, for menu builders that are given only whole rows. */
export function createMenuIcon(documentReference, iconName) {
  const icon = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('class', 'crucible-studio-icon');
  icon.setAttribute('aria-hidden', 'true');
  const path = documentReference.createElementNS(SVG_NAMESPACE, 'path');
  path.setAttribute('d', studioIconPath(iconName));
  icon.append(path);
  return icon;
}

// A row is shown when neither it nor any box around it inside the menu is hidden.
function isShownIn(row, menu) {
  for (let node = row; node && node !== menu; node = node.parentNode) {
    if (node.hidden) return false;
  }
  return true;
}

/** The rows a key can land on: shown and not dimmed, and not inside a submenu list, which has its own keys. */
export function menuRowsOf(menu) {
  return [...menu.querySelectorAll('button')]
    .filter(row => row.getAttribute('aria-disabled') !== 'true' && isShownIn(row, menu) && !row.closest?.('.crucible-studio-submenu-list'));
}

/** Arrow keys, Home and End move between the rows of a menu popover; Enter runs the row (a button does that itself). */
export function wireMenuKeyboard(popover) {
  popover.addEventListener('keydown', event => {
    const rows = menuRowsOf(popover);
    if (rows.length === 0) return;
    const typingInField = event.target?.tagName === 'INPUT';
    const current = rows.indexOf(popover.ownerDocument.activeElement);
    let next = null;
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % rows.length;
    else if (event.key === 'ArrowUp') next = current < 0 ? rows.length - 1 : (current - 1 + rows.length) % rows.length;
    else if (event.key === 'Home' && !typingInField) next = 0;
    else if (event.key === 'End' && !typingInField) next = rows.length - 1;
    if (next === null) return;
    event.preventDefault();
    rows[next].focus();
  });
  // A menu opened from the keyboard or the pointer puts the focus on its first row, so the arrow keys work at once.
  popover.addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    menuRowsOf(popover)[0]?.focus?.({ preventScroll: true });
  });
}

const SUBMENU_WIDTH = 224;
// The list's resting offset when the stylesheet gives none, and the gap it keeps from the window's edges.
const SUBMENU_TOP_OFFSET = -9;
const SUBMENU_WINDOW_MARGIN = 8;

/**
 * One menu row that opens a short list beside it while the pointer rests on it, the way a desktop app's submenu does. A click or
 * the Right arrow opens it too, for touch and keys; Left or Escape goes back to the row. `rows` are menu buttons
 * (`createMenuItem`); choosing one closes the whole menu, like any other row.
 */
export function createSubmenuRow({ documentReference, createMenuItem, createIcon, label, icon, rows, sections = null }) {
  const wrapper = documentReference.createElement('div');
  wrapper.className = 'crucible-studio-submenu';
  wrapper.dataset.open = 'false';
  const list = documentReference.createElement('div');
  list.className = 'crucible-studio-submenu-list';
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-label', label);
  if (sections) {
    let lastSection = '';
    rows.forEach((row, index) => {
      const sectionTitle = sections[index];
      if (sectionTitle && sectionTitle !== lastSection) {
        lastSection = sectionTitle;
        const heading = documentReference.createElement('div');
        heading.className = 'crucible-studio-menu-group-title';
        heading.setAttribute('role', 'presentation');
        heading.textContent = sectionTitle;
        list.append(heading);
      }
      list.append(row);
    });
  } else {
    list.append(...rows);
  }

  let watchedPopover = null;

  function placeList() {
    const box = wrapper.getBoundingClientRect?.();
    const windowWidth = documentReference.defaultView?.innerWidth ?? Infinity;
    const windowHeight = documentReference.defaultView?.innerHeight;
    if (box && (box.width > 0 || box.height > 0)) {
      const popoverBox = wrapper.closest?.('.crucible-studio-popover')?.getBoundingClientRect?.();
      const anchorBox = popoverBox && (popoverBox.width > 0 || popoverBox.height > 0) ? popoverBox : box;
      list.style.position = 'fixed';
      list.style.display = 'grid';
      const listBox = list.getBoundingClientRect?.();
      list.style.display = '';
      const listWidth = listBox?.width > 0 ? listBox.width : SUBMENU_WIDTH;
      const listHeight = listBox?.height > 0 ? listBox.height : 0;
      const fitsRight = anchorBox.right + 4 + listWidth <= windowWidth - SUBMENU_WINDOW_MARGIN;
      const left = fitsRight
        ? Math.min(anchorBox.right + 4, windowWidth - listWidth - SUBMENU_WINDOW_MARGIN)
        : Math.max(SUBMENU_WINDOW_MARGIN, anchorBox.left - listWidth - 4);
      wrapper.dataset.side = fitsRight ? 'end' : 'start';
      const maxTop = windowHeight ? windowHeight - listHeight - SUBMENU_WINDOW_MARGIN : Infinity;
      const top = Math.max(SUBMENU_WINDOW_MARGIN, Math.min(box.top - 4, maxTop));
      list.style.left = `${Math.round(left)}px`;
      list.style.top = `${Math.round(top)}px`;
      list.style.right = 'auto';
      list.style.bottom = 'auto';
      list.style.insetBlockStart = '';
      return;
    }
    list.style.position = '';
    list.style.left = '';
    list.style.top = '';
    list.style.right = '';
    list.style.bottom = '';
    wrapper.dataset.side = box && box.right + SUBMENU_WIDTH > windowWidth ? 'start' : 'end';
    placeListVertically();
  }
  // The offset the stylesheet gives the list, which differs between the roomy menus and the small cascading ones.
  function restingOffset() {
    const written = Number.parseFloat(documentReference.defaultView?.getComputedStyle?.(list)?.insetBlockStart);
    return Number.isFinite(written) ? written : SUBMENU_TOP_OFFSET;
  }
  // A long list opened low in the window moves up until its foot is inside the window, and never past its top edge.
  function placeListVertically() {
    const windowHeight = documentReference.defaultView?.innerHeight;
    if (!windowHeight || !list.getBoundingClientRect) return;
    list.style.insetBlockStart = '';
    list.style.display = 'grid';
    const listBox = list.getBoundingClientRect();
    const offset = restingOffset();
    list.style.display = '';
    const overflow = listBox.bottom - (windowHeight - SUBMENU_WINDOW_MARGIN);
    const room = listBox.top - SUBMENU_WINDOW_MARGIN;
    const shift = Math.max(0, Math.min(overflow, room));
    if (shift > 0) list.style.insetBlockStart = `${offset - shift}px`;
  }
  function closeSiblingSubmenus() {
    const siblings = [...(wrapper.parentNode?.children ?? [])];
    for (const sibling of siblings) {
      const isSubmenu = sibling !== wrapper && String(sibling.className ?? '').split(/\s+/).includes('crucible-studio-submenu');
      if (!isSubmenu) continue;
      sibling.dataset.open = 'false';
      sibling.children?.[0]?.setAttribute?.('aria-expanded', 'false');
    }
  }
  function watchParentPopover() {
    if (watchedPopover) return;
    const popover = wrapper.closest?.('[popover]');
    if (!popover) return;
    watchedPopover = popover;
    popover.addEventListener('toggle', event => {
      if (event.newState === 'closed') setOpen(false);
    });
  }
  function setOpen(open) {
    if (open) {
      watchParentPopover();
      closeSiblingSubmenus();
      placeList();
    }
    wrapper.dataset.open = open ? 'true' : 'false';
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function openAndFocusFirst() {
    setOpen(true);
    rows[0]?.focus?.({ preventScroll: true });
  }

  const trigger = createMenuItem(label, '', () => openAndFocusFirst(), icon);
  trigger.dataset.keepsMenu = 'true';
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.append(createIcon(documentReference, 'chevron'));
  trigger.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight') return;
    event.preventDefault();
    openAndFocusFirst();
  });
  list.addEventListener('keydown', event => {
    const current = rows.indexOf(documentReference.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      rows[(current + step + rows.length) % rows.length]?.focus?.();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.focus?.();
  });
  // A sibling submenu that holds the keyboard focus stays open through :focus-within, so the pointer takes the focus
  // with it and only the submenu under the pointer shows.
  wrapper.addEventListener('pointerenter', () => {
    setOpen(true);
    const focused = documentReference.activeElement;
    if (focused && !wrapper.contains(focused) && wrapper.parentNode?.contains(focused)) trigger.focus?.({ preventScroll: true });
  });
  wrapper.addEventListener('focusin', placeList);
  wrapper.addEventListener('pointerleave', event => {
    if (event.relatedTarget && wrapper.contains(event.relatedTarget)) return;
    setOpen(false);
  });
  wrapper.append(trigger, list);
  return wrapper;
}

// Single printable keys start a search; Space still presses the focused row and shortcuts with a modifier pass through.
function startsSearch(event) {
  return event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
}

/**
 * Fills `menu` (a popover) with the Search row and one row per group, and marks it as a small cascading menu. `groups` are
 * { title, icon, entries }, each entry { label, icon, choose, dataset? }. `createMenuItem(label, actionId, onChoose, icon)` draws
 * a row the way the menu's host draws its rows. The search empties each time the menu closes.
 */
export function fillCascadeMenu(menu, { documentReference, createMenuItem, groups, searchLabel = 'Search the menu' }) {
  const createIcon = (unusedDocument, iconName) => createMenuIcon(documentReference, iconName);
  const rowOf = entry => {
    const row = createMenuItem(entry.label, entry.actionId ?? '', event => entry.choose(event), entry.icon);
    row.setAttribute('role', 'menuitem');
    for (const [key, value] of Object.entries(entry.dataset ?? {})) row.dataset[key] = value;
    return row;
  };
  const search = documentReference.createElement('input');
  search.type = 'search';
  search.placeholder = 'Search…';
  search.setAttribute('aria-label', searchLabel);
  const searchRow = documentReference.createElement('label');
  searchRow.className = 'crucible-studio-menu-search';
  searchRow.append(createMenuIcon(documentReference, 'search'), search);
  const categories = groups.map(group => (group.entries.length === 1
    ? rowOf(group.entries[0])
    : createSubmenuRow({
      documentReference,
      createMenuItem,
      createIcon,
      label: group.title,
      icon: group.icon,
      rows: group.entries.map(rowOf),
      sections: group.entries.some(entry => entry.section) ? group.entries.map(entry => entry.section ?? '') : null,
    })));
  const results = documentReference.createElement('div');
  results.className = 'crucible-studio-menu-results';
  results.setAttribute('role', 'group');
  results.setAttribute('aria-label', 'Matches');
  results.hidden = true;
  const noMatch = documentReference.createElement('p');
  noMatch.className = 'crucible-studio-menu-no-match';
  noMatch.textContent = 'No match';
  noMatch.hidden = true;
  const entries = groups.flatMap(group => group.entries.map(entry => ({ entry, words: `${entry.label} ${entry.section ?? group.title}`.toLowerCase() })));

  function showMatches() {
    const query = search.value.trim().toLowerCase();
    for (const category of categories) category.hidden = query !== '';
    results.hidden = query === '';
    const matches = query ? entries.filter(candidate => candidate.words.includes(query)) : [];
    results.replaceChildren(...matches.map(candidate => rowOf(candidate.entry)));
    noMatch.hidden = query === '' || matches.length > 0;
  }
  function clear() {
    if (search.value === '' && results.hidden) return;
    search.value = '';
    showMatches();
  }

  search.addEventListener('input', showMatches);
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      menuRowsOf(results)[0]?.click();
    } else if (event.key === 'Escape' && search.value !== '') {
      event.preventDefault();
      event.stopPropagation();
      clear();
    }
  });
  menu.addEventListener('keydown', event => {
    if (event.target === search || !startsSearch(event)) return;
    // The focus moves before the key's character is typed, so the character lands in the field.
    search.focus();
    event.stopPropagation();
  });
  menu.addEventListener('toggle', event => {
    if (event.newState === 'closed') clear();
  });
  menu.className = `${menu.className} crucible-studio-cascade`.trim();
  menu.append(searchRow, ...categories, results, noMatch);
  return { search, clear };
}
