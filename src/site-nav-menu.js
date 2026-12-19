// The phone menu in the top bar is a <details>, so it opens with no script. This closes it the way people expect a menu
// to close: a tap outside it, the Escape key, or picking a link.
export function initNavMenu(root = document) {
  const menus = [...root.querySelectorAll('[data-nav-menu]')];
  if (menus.length === 0) return () => {};
  const closeMenusOutside = (event) => {
    for (const menu of menus) {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    }
  };
  const closeOnEscape = (event) => {
    if (event.key !== 'Escape') return;
    for (const menu of menus) {
      if (!menu.open) continue;
      menu.open = false;
      menu.querySelector('summary')?.focus();
    }
  };
  const closeOnLink = (event) => {
    const menu = event.currentTarget;
    if (event.target.closest('a')) menu.open = false;
  };
  root.addEventListener('click', closeMenusOutside);
  root.addEventListener('keydown', closeOnEscape);
  for (const menu of menus) menu.addEventListener('click', closeOnLink);
  return () => {
    root.removeEventListener('click', closeMenusOutside);
    root.removeEventListener('keydown', closeOnEscape);
    for (const menu of menus) menu.removeEventListener('click', closeOnLink);
  };
}
