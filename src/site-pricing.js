import './site-chrome.js';
import './site-pricing.css';

/** Opens a matching FAQ <details> element when a deep-link hash targets it. */
export function openFaqFromHash(root, hashValue) {
  if (!root || !hashValue || !hashValue.startsWith('#')) return null;
  const targetId = hashValue.slice(1);
  if (!targetId) return null;
  const candidate = root.getElementById ? root.getElementById(targetId) : root.querySelector(`#${targetId}`);
  if (!candidate || candidate.tagName !== 'DETAILS') return null;
  candidate.open = true;
  return candidate;
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  openFaqFromHash(document, window.location.hash);
  window.addEventListener('hashchange', () => {
    openFaqFromHash(document, window.location.hash);
  });
}
