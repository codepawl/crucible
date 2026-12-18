/* Shared site shell controller synced via @codepawl/theme.
   Tracks scroll depth to morph the sticky top bar into a floating Liquid Glass capsule. */

export function initSiteShell() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  const header = document.querySelector('[data-site-header], .themed > header.nav');
  if (!header || header.classList.contains('viewer-nav') || document.body.classList.contains('viewer')) {
    return () => {};
  }

  let scrim = header.previousElementSibling;
  if (!scrim || !scrim.classList.contains('cp-header-scrim')) {
    scrim = document.querySelector('.cp-header-scrim');
  }
  if (!scrim) {
    scrim = document.createElement('div');
    scrim.className = 'cp-header-scrim';
    scrim.setAttribute('aria-hidden', 'true');
    header.parentNode?.insertBefore(scrim, header);
  }

  const syncScrollState = () => {
    const isScrolled = window.scrollY >= 20;
    if (isScrolled) {
      header.setAttribute('data-scrolled', 'true');
      scrim.setAttribute('data-scrolled', 'true');
    } else {
      header.removeAttribute('data-scrolled');
      scrim.removeAttribute('data-scrolled');
    }
  };

  syncScrollState();
  window.addEventListener('scroll', syncScrollState, { passive: true });
  return () => {
    window.removeEventListener('scroll', syncScrollState);
  };
}
