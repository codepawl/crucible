import { wireMenuKeyboard } from './studio-cascade-menu.js';

// Visible Tabs: a small down-arrow at the foot of the Properties tab strip opens a list of the open workspace's tabs, each with a
// tick, so a person keeps only the tabs they use. The choice is a preference (`hiddenTabs`); one tab always stays on.

const MENU_GAP = 8;

/**
 * `tabs` are the registered tabs ({ id, label, icon }); `openWorkspaceTabs()` names the tabs of the open workspace;
 * `readHiddenTabs()` and `writeHiddenTabs(ids)` keep the preference; `createMenuItem` draws a row as Studio's menus do.
 */
export function createVisibleTabsMenu({ documentReference, createElement, createIconButton, createMenuItem, tabs, openWorkspaceTabs, readHiddenTabs, writeHiddenTabs }) {
  const button = createIconButton(documentReference, 'expand', 'Choose the visible tabs', {
    dataset: { tabsMenu: 'true' },
    attributes: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
  });
  button.className = `${button.className} crucible-studio-tablist-more`.trim();
  const menu = createElement(documentReference, 'div', {
    className: 'crucible-studio-popover crucible-studio-cascade crucible-studio-visible-tabs',
    attributes: { popover: 'auto', role: 'menu', 'aria-label': 'Visible tabs' },
  });
  const heading = createElement(documentReference, 'p', { className: 'crucible-studio-visible-tabs-title', textContent: 'Visible Tabs', attributes: { 'aria-hidden': 'true' } });

  function setHidden(tabId, hidden) {
    const others = readHiddenTabs().filter(id => id !== tabId);
    writeHiddenTabs(hidden ? [...others, tabId] : others);
    fill();
  }

  // Rows for the open workspace's tabs; the last tab still on cannot be switched off.
  function fill() {
    const ids = openWorkspaceTabs();
    const hidden = new Set(readHiddenTabs());
    const shownCount = ids.filter(id => !hidden.has(id)).length;
    // In the strip's own order, top to bottom.
    const rows = tabs.filter(tab => ids.includes(tab.id)).map(tab => {
      const on = !hidden.has(tab.id);
      const row = createMenuItem(tab.label, '', () => {
        if (row.getAttribute('aria-disabled') === 'true') return;
        setHidden(tab.id, on);
        menu.querySelector(`[data-visible-tab="${tab.id}"]`)?.focus?.();
      }, tab.icon);
      row.setAttribute('role', 'menuitemcheckbox');
      row.setAttribute('aria-checked', on ? 'true' : 'false');
      row.setAttribute('aria-disabled', on && shownCount === 1 ? 'true' : 'false');
      row.dataset.keepsMenu = 'true';
      row.dataset.visibleTab = tab.id;
      return row;
    });
    menu.replaceChildren(heading, ...rows);
  }

  // The menu opens to the left of the strip, its foot level with the button's foot, since the strip runs down the right edge.
  function place() {
    const box = button.getBoundingClientRect?.();
    const view = documentReference.defaultView;
    if (!box || !view) return;
    menu.style.left = 'auto';
    menu.style.top = 'auto';
    menu.style.right = `${Math.round(Math.max(MENU_GAP, view.innerWidth - box.left + MENU_GAP))}px`;
    menu.style.bottom = `${Math.round(Math.max(MENU_GAP, view.innerHeight - box.bottom))}px`;
  }

  menu.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    fill();
    place();
  });
  menu.addEventListener('toggle', event => button.setAttribute('aria-expanded', event.newState === 'open' ? 'true' : 'false'));
  wireMenuKeyboard(menu);
  if ('popoverTargetElement' in button) button.popoverTargetElement = menu;
  else button.addEventListener('click', () => (menu.popoverOpen ? menu.hidePopover() : menu.showPopover()));
  return { button, menu };
}
