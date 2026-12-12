// The staged arrival of Studio's panels after the loading screen. Nothing here is imported by Studio itself: the page script
// (src/studio-boot.js) hides the regions under the loading screen, then lets them arrive one after another, once per page load.
// The sequence is a stylesheet and one attribute on the root element, so it adds no inline style to any region and leaves
// nothing behind when it ends. Only opacity and the translate property move, so no region changes size or place in the layout.

export const STUDIO_LOAD_IN_ATTRIBUTE = 'data-studio-load-in';
export const STUDIO_LOAD_IN_HOST_SLOT_ATTRIBUTE = 'data-studio-load-in-slot';
export const STUDIO_LOAD_IN_STAGGER_MILLISECONDS = 60;
export const STUDIO_LOAD_IN_DISTANCE_PIXELS = 6;
// The length of one region's arrival is --studio-motion-travel (360 ms), the token that already carries the agent pointer's glide.
export const STUDIO_LOAD_IN_DURATION_MILLISECONDS = 360;

const STYLE_ELEMENT_ID = 'studio-load-in-style';
const KEYFRAMES_NAME = 'studio-load-in';
const FINISH_MARGIN_MILLISECONDS = 200;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/**
 * The regions in the order they arrive. A host that draws its own panel outside the Studio container puts
 * `data-studio-load-in-slot="<name>"` on it and joins the slot of that name. `from` is where the region starts, as a
 * horizontal and a vertical offset in units of STUDIO_LOAD_IN_DISTANCE_PIXELS.
 */
export const STUDIO_LOAD_IN_SLOTS = Object.freeze([
  { name: 'top-bar', selectors: ['.crucible-studio > .crucible-studio-menubar'], from: [0, -1] },
  { name: 'left-panel', selectors: ['.crucible-studio > .crucible-studio-side-left', '.crucible-studio > .crucible-studio-side > .crucible-studio-outliner'], from: [-1, 0] },
  { name: 'tools', selectors: ['.crucible-studio > .crucible-studio-toolbar'], from: [-1, 0] },
  { name: 'viewport', selectors: ['.crucible-studio > .crucible-studio-viewport'], from: [0, 1] },
  { name: 'properties', selectors: ['.crucible-studio > .crucible-studio-side > .crucible-studio-inspector', '.crucible-studio > .crucible-studio-side > .crucible-studio-history'], from: [1, 0] },
]);

export const STUDIO_LOAD_IN_TOTAL_MILLISECONDS = STUDIO_LOAD_IN_DURATION_MILLISECONDS + STUDIO_LOAD_IN_STAGGER_MILLISECONDS * (STUDIO_LOAD_IN_SLOTS.length - 1);

function slotRule(slot, index) {
  const [fromX, fromY] = slot.from;
  const targets = [...slot.selectors, `[${STUDIO_LOAD_IN_HOST_SLOT_ATTRIBUTE}="${slot.name}"]`].map(selector => `html[${STUDIO_LOAD_IN_ATTRIBUTE}] ${selector}`);
  return `${targets.join(',\n')} {
  --studio-load-in-from: ${fromX * STUDIO_LOAD_IN_DISTANCE_PIXELS}px ${fromY * STUDIO_LOAD_IN_DISTANCE_PIXELS}px;
  animation: ${KEYFRAMES_NAME} var(--studio-motion-travel, ${STUDIO_LOAD_IN_DURATION_MILLISECONDS}ms) var(--studio-ease-out, cubic-bezier(0.2, 0, 0, 1)) ${index * STUDIO_LOAD_IN_STAGGER_MILLISECONDS}ms both paused;
}`;
}

/** The stylesheet of the sequence. The regions hold opacity 0 while it waits and arrive once the attribute reads "playing". */
export function studioLoadInCss() {
  return `@media (prefers-reduced-motion: no-preference) {
@keyframes ${KEYFRAMES_NAME} {
  from { opacity: 0; translate: var(--studio-load-in-from, 0 0); }
  to { opacity: 1; translate: 0 0; }
}
${STUDIO_LOAD_IN_SLOTS.map(slotRule).join('\n')}
html[${STUDIO_LOAD_IN_ATTRIBUTE}="playing"] :is(${STUDIO_LOAD_IN_SLOTS.flatMap(slot => [...slot.selectors, `[${STUDIO_LOAD_IN_HOST_SLOT_ATTRIBUTE}="${slot.name}"]`]).join(', ')}) {
  animation-play-state: running;
}
}`;
}

const documentsThatHadTheirLoadIn = new WeakSet();

function prefersReducedMotion(documentReference) {
  const systemSetting = documentReference.defaultView?.matchMedia?.(REDUCED_MOTION_QUERY)?.matches === true;
  const studioPreference = documentReference.querySelector?.('.crucible-studio[data-motion="reduced"]') != null;
  return systemSetting || studioPreference;
}

function waitForArrivalsToEnd(documentReference, schedule) {
  const arrivals = (documentReference.getAnimations?.() ?? []).filter(animation => animation.animationName === KEYFRAMES_NAME);
  if (arrivals.length === 0) {
    return new Promise(resolve => schedule(resolve, STUDIO_LOAD_IN_TOTAL_MILLISECONDS));
  }
  const limit = new Promise(resolve => schedule(resolve, STUDIO_LOAD_IN_TOTAL_MILLISECONDS + FINISH_MARGIN_MILLISECONDS));
  return Promise.race([Promise.allSettled(arrivals.map(animation => animation.finished)), limit]);
}

/**
 * Hides the regions, before the loading screen leaves, and returns what plays and ends the sequence. Returns null when
 * the sequence has no place: it already ran for this document, the visitor asked for reduced motion, or the page has no head to
 * hold the stylesheet. `play()` starts the arrivals and resolves once every region is in place and the stylesheet and the
 * attribute are gone. `cancel()` takes both away without playing, for a boot that failed.
 */
export function prepareStudioLoadIn(documentReference, { schedule = setTimeout } = {}) {
  if (documentsThatHadTheirLoadIn.has(documentReference) || !documentReference.head?.append || !documentReference.createElement) {
    return null;
  }
  documentsThatHadTheirLoadIn.add(documentReference);
  if (prefersReducedMotion(documentReference)) {
    return null;
  }
  const styleElement = documentReference.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = studioLoadInCss();
  documentReference.head.append(styleElement);
  const rootElement = documentReference.documentElement;
  rootElement.setAttribute(STUDIO_LOAD_IN_ATTRIBUTE, 'waiting');
  function finish() {
    rootElement.removeAttribute(STUDIO_LOAD_IN_ATTRIBUTE);
    styleElement.remove();
  }
  return {
    play() {
      rootElement.setAttribute(STUDIO_LOAD_IN_ATTRIBUTE, 'playing');
      return waitForArrivalsToEnd(documentReference, schedule).then(finish);
    },
    cancel: finish,
  };
}
