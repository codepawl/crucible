import '@codepawlhq/theme/brand.css';
import '@codepawlhq/theme/site-shell.css';
import { initBrandUI } from '@codepawlhq/theme/brand.js';
import { initSiteShell } from '@codepawlhq/theme/site-shell.js';

let cleanupSiteShell = null;
let iconsLoaded = false;

function loadBrandIcons() {
  if (iconsLoaded || typeof fetch !== 'function' || document.getElementById('crucible-brand-icons')) {
    return;
  }
  iconsLoaded = true;
  fetch('/brand/icons.svg')
    .then((response) => (response.ok ? response.text() : ''))
    .then((markup) => {
      if (!markup || document.getElementById('crucible-brand-icons')) {
        return;
      }
      const spriteHost = document.createElement('div');
      spriteHost.id = 'crucible-brand-icons';
      spriteHost.hidden = true;
      spriteHost.setAttribute('aria-hidden', 'true');
      spriteHost.innerHTML = markup;
      document.body.prepend(spriteHost);
    })
    .catch(() => {
      iconsLoaded = false;
    });
}

export function initCrucibleBrand() {
  if (typeof document === 'undefined') {
    return () => {};
  }
  loadBrandIcons();
  document.body.classList.add('brand');
  initBrandUI(document);
  if (!cleanupSiteShell) {
    cleanupSiteShell = initSiteShell();
  }
  return cleanupSiteShell;
}
