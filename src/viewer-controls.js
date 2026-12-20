import './viewer-controls.css';
import { syncRangeFill } from '@codepawlhq/theme/brand.js';

const expand = 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5';
const collapse = 'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5';

export function installViewerControls() {
  if (new URLSearchParams(location.search).get('export') === '1') return;
  const root = document.documentElement;
  const stage = document.querySelector('.showcase-frame, main.waterfall, .viewer-main');
  const originalParent = stage.matches('.viewer-main') ? document.querySelector('.nav-links') : stage;
  const expandedParent = stage.querySelector(':scope > .tools, :scope > .toolbar .toolbar-actions') ?? stage;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'brand-button icon-only glass viewer-expand';
  button.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path/></svg>';
  originalParent.prepend(button);

  // Keep the theme's body-level menu portal inside the fullscreen element.
  let immersive = false;
  const hidden = [];
  function update() {
    const active = immersive || document.fullscreenElement === root;
    const changed = active !== root.classList.contains('viewer-expanded');
    root.classList.toggle('viewer-expanded', active);
    button.title = active ? 'Exit fullscreen' : 'Fullscreen';
    button.setAttribute('aria-label', button.title);
    button.querySelector('path').setAttribute('d', active ? collapse : expand);
    if (active && button.parentElement !== expandedParent) expandedParent.prepend(button);
    if (!active && button.parentElement !== originalParent) originalParent.prepend(button);
    for (const item of hidden.splice(0)) item.inert = false;
    if (active) {
      for (let node = stage; node !== document.body; node = node.parentElement) {
        for (const sibling of node.parentElement.children) {
          if (sibling !== node && !sibling.inert && !sibling.matches('script,style,.brand-menu,#crucible-brand-icons')) {
            sibling.inert = true;
            hidden.push(sibling);
          }
        }
      }
    }
    if (changed) requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }

  button.addEventListener('click', async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (immersive) immersive = false;
    else {
      try {
        await root.requestFullscreen();
      } catch {
        immersive = true;
      }
    }
    update();
    button.focus({ preventScroll: true });
  });
  document.addEventListener('fullscreenchange', update);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && immersive && !document.querySelector('.brand-menu[data-open="true"]')) {
      immersive = false;
      update();
      button.focus({ preventScroll: true });
    }
  });
  update();

  // Timelines also move when the renderer, a preset or a seek changes the value.
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  for (const range of stage.querySelectorAll('.brand-range')) {
    Object.defineProperty(range, 'value', {
      configurable: true,
      get() { return value.get.call(this); },
      set(next) {
        value.set.call(this, next);
        syncRangeFill(this);
      },
    });
  }
}
