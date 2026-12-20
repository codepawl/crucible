import '@codepawlhq/theme/brand.css';
import '@codepawlhq/theme/site-shell.css';
import { initBrandUI } from '@codepawlhq/theme/brand.js';
import { initSiteShell } from '@codepawlhq/theme/site-shell.js';
import iconsMarkup from '@codepawlhq/theme/icons.svg?raw';

let cleanupSiteShell = null;

export function initCrucibleBrand() {
  if (typeof document === 'undefined') {
    return () => {};
  }
  if (!document.getElementById('crucible-brand-icons')) {
    const spriteHost = document.createElement('div');
    spriteHost.id = 'crucible-brand-icons';
    spriteHost.hidden = true;
    spriteHost.setAttribute('aria-hidden', 'true');
    spriteHost.innerHTML = iconsMarkup;
    document.body.prepend(spriteHost);
  }
  document.body.classList.add('brand');
  initBrandUI(document);
  if (!cleanupSiteShell) {
    cleanupSiteShell = initSiteShell();
  }
  return cleanupSiteShell;
}
