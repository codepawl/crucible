// The left dock column of the Studio and the cards a host adds to a dock column. The column holds no card until a host
// adds one through `studio.addDockCard(...)`; empty, it is hidden and takes no width. A card wears the same markup as the
// Scene and Properties cards (head with icon, title and a minimize button), and the column resizes by its inner edge
// the way the right one does. Its width is the `leftPanelWidth` preference.
import { STUDIO_PANEL_WIDTH, STUDIO_PREFERENCE_DEFAULTS } from './studio-preferences.js';
import { registerStudioStyle } from './studio-registry.js';
import { railAfterDrag } from './studio-panel-rail.js';

const WIDTH_KEY_STEP = 16;
const NARROW_LEFT_RAIL_WIDTH = 1040;
const DOCK_CARD_SIDES = Object.freeze(['left', 'right']);
const MAX_CARD_ID_LENGTH = 60;

registerStudioStyle(`
.crucible-studio-side-left {
  position: absolute;
  inset-block: var(--studio-top) var(--studio-edge);
  inset-inline-start: calc(var(--studio-edge) * 2 + var(--studio-rail));
  inline-size: var(--studio-left-width, 284px);
  max-inline-size: calc(100% - var(--studio-edge) * 3 - var(--studio-rail) - 160px);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  pointer-events: none;
  z-index: 4;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-left-dock="true"][data-left-panel-railed="true"] {
  --studio-dock-left: var(--studio-panel-rail-width);
}
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-left-panel-railed="true"] .crucible-studio-side-left {
  padding: 8px 6px;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-left-panel-railed="true"] .crucible-studio-side-left > .crucible-studio-dock-card { display: none; }
.crucible-studio-side-left[hidden],
.crucible-studio-dock-card[hidden] { display: none; }
.crucible-studio-side-left > .crucible-studio-dock {
  position: relative;
  inset: auto;
  flex: 0 1 auto;
  max-block-size: 100%;
  pointer-events: auto;
}
.crucible-studio-dock-card > .crucible-studio-dock-body {
  flex: 1 1 auto;
  min-block-size: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.crucible-studio-dock-card[data-minimized="true"] > :not(.crucible-studio-dock-head):not(.crucible-studio-grip) { display: none; }
.crucible-studio-dock-card[data-minimized="true"] > .crucible-studio-dock-head { padding-block-end: 8px; }
.crucible-studio-side > .crucible-studio-dock-card:not([data-minimized="true"]) { flex: 0 0 var(--studio-agent-height, 240px); }
.crucible-studio-side > .crucible-studio-dock-card[data-minimized="true"] { flex: 0 0 auto; }
.crucible-studio-grip-left-width {
  position: absolute;
  inset-block: 0;
  inset-inline-end: -10px;
  inline-size: 16px;
  cursor: ew-resize;
  z-index: 5;
}
.crucible-studio-grip-left-width::after {
  inset-block: 12px;
  inset-inline-start: 7px;
  inline-size: 3px;
}
.crucible-studio[data-floating="true"] .crucible-studio-grip-left-width,
.crucible-studio[data-compact="true"] .crucible-studio-grip-left-width { display: none; }
/* Docked, the column is a full-height strip against the left edge, as the right one is, and the viewport is the room they leave. */
.crucible-studio[data-floating="false"]:not([data-compact="true"]) { --studio-dock-left: 0px; }
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-left-dock="true"] {
  --studio-dock-left: min(var(--studio-left-width, 284px), calc(100% - var(--studio-dock-side) - 160px));
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-side-left {
  inset-block: var(--studio-dock-bar) 0;
  inset-inline-start: 0;
  inline-size: var(--studio-dock-left);
  max-inline-size: none;
  box-sizing: border-box;
  padding: 8px;
  background: var(--studio-panel);
  pointer-events: auto;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-side-left > .crucible-studio-dock {
  flex: 1 1 0;
  border-radius: 12px;
  box-shadow: none;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-side-left > .crucible-studio-dock-card[data-minimized="true"] { flex: 0 0 auto; }
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-left-dock="true"] .crucible-studio-bottombar {
  inset-inline-start: calc(var(--studio-dock-left) + (100% - var(--studio-dock-left) - var(--studio-dock-side)) / 2);
  inline-size: min(860px, calc(100% - var(--studio-dock-left) - var(--studio-dock-side) - var(--studio-edge) * 2));
}
`);

/**
 * Builds the left column and `addDockCard`. `createIconButton(documentReference, icon, label)` makes the minimize button.
 * `readPreferences` returns the saved preferences, `changePreferences` saves a group of changes, and `getRightColumn()` is
 * the right column, which a card with `side: 'right'` joins.
 */
export function createDockCards({ documentReference, createElement, createIcon, createIconButton, root, readPreferences, changePreferences, getRightColumn }) {
  const widthGrip = createElement(documentReference, 'div', {
    className: 'crucible-studio-grip crucible-studio-grip-left-width',
    tabIndex: 0,
    attributes: {
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': 'Left panel width',
      'aria-valuemin': String(STUDIO_PANEL_WIDTH.least),
      'aria-valuemax': String(STUDIO_PANEL_WIDTH.most),
    },
  });
  const leftColumn = createElement(documentReference, 'div', { className: 'crucible-studio-side-left', attributes: { hidden: '' } }, widthGrip);
  const cardsById = new Map();
  const minimizedById = new Map();
  const changeListeners = new Set();
  let leftHiddenByPerson = false;
  let hiddenForCompact = false;
  let lastViewportWidth = 0;

  // Folded by the person, automatically folded on narrow viewports, or folded because every card is minimized to its head.
  let railedByPerson = false;
  let railedForNarrow = false;
  let openedInNarrow = false;
  function leftCardsAllMinimized() {
    const cards = Array.from(leftColumn.querySelectorAll('.crucible-studio-dock-card')).filter(card => !card.hasAttribute('hidden'));
    return cards.length > 0 && cards.every(card => card.dataset.minimized === 'true');
  }
  function leftFolded() {
    return railedByPerson || railedForNarrow || leftCardsAllMinimized();
  }
  function showFold() {
    root.dataset.leftPanelRailed = leftFolded() ? 'true' : 'false';
  }
  // Opening the column from an icon, or pulling it out of a fold, opens the minimized cards that folded it.
  const openCardById = new Map();
  const syncCardIcons = new Set();
  function visibleLeftCards() {
    return Array.from(leftColumn.querySelectorAll('.crucible-studio-dock-card')).filter(card => !card.hasAttribute('hidden'));
  }
  function cardCollapseIcon(card, minimized) {
    if (minimized) return 'expand';
    if (card.parentNode === leftColumn && visibleLeftCards().length === 1) return 'foldLeft';
    return 'minimize';
  }
  function syncAllCardIcons() {
    for (const syncIcon of syncCardIcons) syncIcon();
  }
  function openColumn(cardIds) {
    for (const id of cardIds) openCardById.get(id)?.();
    if (railedForNarrow) {
      openedInNarrow = true;
      railedForNarrow = false;
    }
    showFold();
    changePreferences({ leftPanelRailed: false });
  }

  function showWidth(sizes) {
    railedByPerson = Boolean(sizes.leftPanelRailed);
    showFold();
    root.style?.setProperty?.('--studio-left-width', `${sizes.leftPanelWidth}px`);
    widthGrip.setAttribute('aria-valuenow', String(sizes.leftPanelWidth));
  }

  function holdsLeftCard() {
    return Array.from(leftColumn.querySelectorAll('.crucible-studio-dock-card')).some(card => !card.hasAttribute('hidden'));
  }

  // Folded, the column is one icon per card; a press on one opens the column.
  const rail = createElement(documentReference, 'div', { className: 'crucible-studio-panel-rail', dataset: { side: 'left' }, attributes: { role: 'group', 'aria-label': 'Folded left panel' } });
  leftColumn.append(rail);
  function syncRail() {
    const cards = Array.from(leftColumn.querySelectorAll('.crucible-studio-dock-card')).filter(card => !card.hasAttribute('hidden'));
    rail.replaceChildren(...cards.map(card => {
      const button = createIconButton(documentReference, card.dataset.icon || 'panelLeft', card.getAttribute('aria-label'));
      button.addEventListener('click', () => openColumn([card.dataset.card]));
      return button;
    }));
  }

  function syncColumn() {
    syncRail();
    syncAllCardIcons();
    showFold();
    const shown = holdsLeftCard() && !leftHiddenByPerson && !hiddenForCompact;
    leftColumn.toggleAttribute('hidden', !shown);
    root.dataset.leftDock = shown ? 'true' : 'false';
    for (const listener of changeListeners) listener();
  }

  function syncViewportRoom(viewportWidth, compact) {
    lastViewportWidth = viewportWidth;
    const compactChanged = hiddenForCompact !== Boolean(compact);
    hiddenForCompact = Boolean(compact);
    const narrow = !hiddenForCompact && viewportWidth > 0 && viewportWidth < NARROW_LEFT_RAIL_WIDTH;
    if (!narrow) openedInNarrow = false;
    const nextAutoRail = narrow && holdsLeftCard() && !leftHiddenByPerson && !openedInNarrow;
    const railChanged = nextAutoRail !== railedForNarrow;
    railedForNarrow = nextAutoRail;
    if (compactChanged || railChanged) syncColumn();
  }

  function setLeftShown(shown) {
    leftHiddenByPerson = !shown;
    if (shown) {
      hiddenForCompact = false;
      if (railedForNarrow) {
        openedInNarrow = true;
        railedForNarrow = false;
      }
    }
    syncColumn();
  }

  // A card can be hidden on its own; showing a card of the left column shows the column too.
  function setCardShown(id, shown) {
    const card = cardsById.get(id)?.element;
    if (!card) return;
    card.toggleAttribute('hidden', !shown);
    if (shown && card.parentNode === leftColumn) {
      leftHiddenByPerson = false;
      hiddenForCompact = false;
    }
    syncColumn();
  }

  function cardShown(id) {
    const card = cardsById.get(id)?.element;
    if (!card || card.hasAttribute('hidden')) return false;
    return !(card.parentNode === leftColumn && leftColumn.hasAttribute('hidden'));
  }

  const panelState = {
    leftShown: () => !leftColumn.hasAttribute('hidden'),
    hasLeftCards: () => leftColumn.querySelector('.crucible-studio-dock-card') !== null,
    hasCard: id => cardsById.has(id),
    cardShown,
    setLeftShown,
    setCardShown,
    onChange(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
  };

  // A drag previews the width and letting go saves it; the arrow keys change it in steps and a double click goes back to the first width.
  let drag = null;
  widthGrip.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const preferences = readPreferences();
    drag = { pointerId: event.pointerId, clientX: event.clientX, start: { width: preferences.leftPanelWidth, railed: leftFolded() }, latest: null };
    widthGrip.setPointerCapture?.(event.pointerId);
    widthGrip.dataset.dragging = 'true';
    event.preventDefault();
  });
  widthGrip.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    // The column is on the left, so its inner edge moving right makes it wider.
    const { railed, width } = railAfterDrag(drag.start, event.clientX - drag.clientX);
    drag.latest = { leftPanelRailed: railed, leftPanelWidth: width };
    const clamped = Math.round(Math.min(STUDIO_PANEL_WIDTH.most, Math.max(STUDIO_PANEL_WIDTH.least, width)));
    showWidth({ leftPanelWidth: clamped, leftPanelRailed: railed });
    // A pull out of a fold shows the column open before the minimized cards are opened on letting go.
    if (!railed) root.dataset.leftPanelRailed = 'false';
  });
  const finishDrag = event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { latest, start } = drag;
    drag = null;
    delete widthGrip.dataset.dragging;
    if (latest === null) return;
    if (start.railed && !latest.leftPanelRailed) for (const open of openCardById.values()) open();
    changePreferences(latest);
  };
  widthGrip.addEventListener('pointerup', finishDrag);
  widthGrip.addEventListener('pointercancel', finishDrag);
  widthGrip.addEventListener('keydown', event => {
    const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (direction === 0) return;
    event.preventDefault();
    event.stopPropagation();
    changePreferences({ leftPanelWidth: readPreferences().leftPanelWidth + direction * WIDTH_KEY_STEP });
  });
  widthGrip.addEventListener('dblclick', () => {
    if (leftFolded()) for (const open of openCardById.values()) open();
    changePreferences({ leftPanelWidth: STUDIO_PREFERENCE_DEFAULTS.leftPanelWidth, leftPanelRailed: false });
  });

  function buildCard({ id, title, icon, element }) {
    const minimizeButton = createIconButton(documentReference, 'minimize', `Minimize ${title}`, { attributes: { 'aria-expanded': 'true' } });
    const body = createElement(documentReference, 'div', { className: 'crucible-studio-dock-body' }, element);
    const head = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-dock-head' },
      createElement(documentReference, 'span', { className: 'crucible-studio-dock-title' }, icon ? createIcon(documentReference, icon) : '', createElement(documentReference, 'span', { textContent: title })),
      createElement(documentReference, 'span', { className: 'crucible-studio-spacer' }),
      minimizeButton,
    );
    const card = createElement(documentReference, 'aside', { className: 'crucible-studio-dock crucible-studio-dock-card', dataset: { card: id, icon }, attributes: { 'aria-label': title } }, head, body);
    function syncIcon() {
      const iconName = cardCollapseIcon(card, card.dataset.minimized === 'true');
      minimizeButton.dataset.icon = iconName;
      minimizeButton.replaceChildren(createIcon(documentReference, iconName));
    }
    card._syncCollapseIcon = syncIcon;
    syncCardIcons.add(syncIcon);
    function setMinimized(minimized) {
      minimizedById.set(id, minimized);
      card.dataset.minimized = minimized ? 'true' : 'false';
      minimizeButton.setAttribute('aria-label', `${minimized ? 'Expand' : 'Minimize'} ${title}`);
      minimizeButton.setAttribute('aria-expanded', minimized ? 'false' : 'true');
      syncIcon();
      showFold();
    }
    openCardById.set(id, () => setMinimized(false));
    minimizeButton.addEventListener('click', () => setMinimized(card.dataset.minimized !== 'true'));
    setMinimized(minimizedById.get(id) === true);
    return card;
  }

  /**
   * Adds a card to a dock column and returns `{ element, remove }`. `element` is the card's content (a DOM node), `icon` a
   * Studio icon name. A card with the same `id` replaces the earlier one.
   */
  function addDockCard({ id, title, icon = '', element, side = 'left' } = {}) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_CARD_ID_LENGTH) {
      throw new TypeError(`addDockCard needs an id of 1 to ${MAX_CARD_ID_LENGTH} characters.`);
    }
    if (typeof title !== 'string' || title.trim().length === 0) {
      throw new TypeError('addDockCard needs a title, the name shown on the card.');
    }
    if (!element || typeof element !== 'object') {
      throw new TypeError('addDockCard needs an element, the DOM node the card holds.');
    }
    if (!DOCK_CARD_SIDES.includes(side)) {
      throw new RangeError(`Unknown dock side "${String(side)}". Use one of ${DOCK_CARD_SIDES.join(', ')}.`);
    }
    cardsById.get(id)?.remove();
    const card = buildCard({ id, title: title.trim(), icon, element });
    (side === 'left' ? leftColumn : getRightColumn()).append(card);
    const handle = {
      element: card,
      remove() {
        if (cardsById.get(id) !== handle) return;
        cardsById.delete(id);
        openCardById.delete(id);
        syncCardIcons.delete(card._syncCollapseIcon);
        card.remove();
        syncColumn();
      },
    };
    cardsById.set(id, handle);
    syncColumn();
    syncViewportRoom(lastViewportWidth, hiddenForCompact);
    return handle;
  }

  syncColumn();
  return { leftColumn, showWidth, addDockCard, adoptDockCardElements, panelState, syncViewportRoom };

  /**
   * Takes in every element under `scope` marked `data-crucible-dock-card="<id>"` (with `data-title`, and optional `data-icon`
   * and `data-side`) as a dock card. A host script in an isolated world (an Electron preload) cannot call `addDockCard`, but it
   * shares the page's DOM, so it appends the marked element and the page adopts it. Returns how many it took.
   */
  function adoptDockCardElements(scope) {
    let adopted = 0;
    for (const element of Array.from(scope.querySelectorAll?.('[data-crucible-dock-card]') ?? [])) {
      if (element.closest?.('.crucible-studio-dock-card')) continue;
      const read = name => element.getAttribute(name);
      const id = read('data-crucible-dock-card');
      addDockCard({ id, title: read('data-title') ?? id, icon: read('data-icon') ?? '', element, side: read('data-side') ?? 'left' });
      adopted += 1;
    }
    return adopted;
  }
}

/**
 * The rail buttons that show or hide each side: the left column, the right one (Scene and Properties) and the AI card. The
 * left button shows only while the left column holds a card, the AI button only while one of the `agentCardIds` cards
 * exists, and it shows or hides those cards together. `rightShown()` and `setRightShown(shown)` belong to the page.
 */
export function createPanelToggleButtons({ documentReference, createIconButton, panelState, rightShown, setRightShown, agentCardIds = ['agent'] }) {
  const pressed = { attributes: { 'aria-pressed': 'false' } };
  const leftButton = createIconButton(documentReference, 'panelLeft', 'Show or hide the left panel', pressed);
  const rightButton = createIconButton(documentReference, 'panelRight', 'Show or hide the right panel', pressed);
  const agentButton = createIconButton(documentReference, 'agent', 'Show or hide the AI', pressed);
  leftButton.addEventListener('click', () => panelState.setLeftShown(!panelState.leftShown()));
  rightButton.addEventListener('click', () => setRightShown(!rightShown()));
  const presentAgentCards = () => agentCardIds.filter(id => panelState.hasCard(id));
  const agentShown = () => presentAgentCards().some(id => panelState.cardShown(id));
  agentButton.addEventListener('click', () => {
    const shown = !agentShown();
    for (const id of presentAgentCards()) panelState.setCardShown(id, shown);
  });
  function sync() {
    leftButton.toggleAttribute('hidden', !panelState.hasLeftCards());
    leftButton.setAttribute('aria-pressed', String(panelState.leftShown()));
    rightButton.setAttribute('aria-pressed', String(rightShown()));
    agentButton.toggleAttribute('hidden', presentAgentCards().length === 0);
    agentButton.setAttribute('aria-pressed', String(agentShown()));
  }
  panelState.onChange(sync);
  sync();
  return { leftButton, rightButton, agentButton, sync };
}

/** Watches `scope` for marked elements a host appends later and hands each to `adopt`; returns a function that stops watching. */
export function watchForDockCardElements(scope, adopt) {
  const MutationObserverClass = scope.ownerDocument?.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  adopt(scope);
  if (typeof MutationObserverClass !== 'function') return () => {};
  const observer = new MutationObserverClass(() => adopt(scope));
  observer.observe(scope, { childList: true, subtree: true });
  return () => observer.disconnect();
}
