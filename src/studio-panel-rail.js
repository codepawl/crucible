// A docked panel column can fold to a strip of icons, the way a code editor folds its side bar. The right column folds to
// the Scene icon over the Properties tab icons; a press on any of them unfolds it, a tab icon also opening its tab. Dragging
// the column's inner edge past its narrowest width by `STUDIO_PANEL_RAIL.snapPixels` folds it, and dragging the folded strip
// out by as much unfolds it (see studio-panel-grips.js and studio-dock-cards.js). A column whose cards are all minimized holds
// only their heads, so it folds by itself, and opening it from an icon opens that card. The state is the `panelRailed`
// preference (`leftPanelRailed` for the left column), so it is kept between visits.
// Floating and compact layouts have no column to fold, so they ignore it.
import { STUDIO_PANEL_RAIL, STUDIO_PANEL_WIDTH } from './studio-preferences.js';
import { registerStudioStyle } from './studio-registry.js';

const DOCKED = '.crucible-studio[data-floating="false"]:not([data-compact="true"])';

registerStudioStyle(`
.crucible-studio-panel-rail { display: none; }
${DOCKED} {
  --studio-panel-rail-width: ${STUDIO_PANEL_RAIL.width}px;
}
${DOCKED}[data-panel-railed="true"] {
  --studio-dock-side: var(--studio-panel-rail-width);
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-side {
  padding: 8px 6px;
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-side > :not(.crucible-studio-grip-width):not(.crucible-studio-panel-rail):not(.crucible-studio-inspector) {
  display: none;
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-side > .crucible-studio-panel-rail,
${DOCKED}[data-left-panel-railed="true"] .crucible-studio-side-left > .crucible-studio-panel-rail {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  align-items: center;
  gap: var(--studio-rail-gap, 8px);
  padding: var(--studio-space-4) 0;
}
/* A folded column shares the open tab strip's button sizing, gap, and hover tokens with no outer box or sticky active fill. */
${DOCKED}[data-panel-railed="true"] .crucible-studio-panel-rail > button,
${DOCKED}[data-left-panel-railed="true"] .crucible-studio-panel-rail > button,
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector .crucible-studio-tablist > button {
  inline-size: var(--studio-rail-btn, 28px);
  min-inline-size: var(--studio-rail-btn, 28px);
  block-size: var(--studio-rail-btn, 28px);
  min-block-size: var(--studio-rail-btn, 28px);
  padding: 0;
  border-radius: var(--studio-radius-control, 8px);
  color: var(--studio-muted);
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector .crucible-studio-tablist > button[aria-selected="true"] {
  color: var(--studio-muted);
  background: transparent;
}
@media (hover: hover) {
  ${DOCKED}[data-panel-railed="true"] .crucible-studio-panel-rail > button:hover,
  ${DOCKED}[data-left-panel-railed="true"] .crucible-studio-panel-rail > button:hover,
  ${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector .crucible-studio-tablist > button:hover {
    color: var(--studio-text);
    background: var(--studio-tab-hover, color-mix(in srgb, var(--studio-text) 8%, transparent));
  }
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-side > .crucible-studio-inspector {
  flex: 0 1 auto;
  display: flex;
  justify-content: center;
  background: transparent;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector > :not(.crucible-studio-inspector-body),
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector-body > :not(.crucible-studio-tablist) {
  display: none;
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-tablist-more { display: none; }
/* Folded because its cards are minimized, the column still shows the tab icons that a minimized card hides. */
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector > .crucible-studio-inspector-body { display: contents; }
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector .crucible-studio-tablist {
  align-items: center;
  padding: 0;
  background: none;
  overflow-y: auto;
}
`);

/**
 * Where a drag of a column's inner edge leaves the column: `start` is `{ width, railed }` when the drag began and `growth`
 * how many pixels wider the drag asks for. A folded column unfolds once pulled out by the snap distance; an open one folds
 * once pushed that far past its narrowest width, and keeps its width for when it opens again.
 */
export function railAfterDrag(start, growth) {
  if (start.railed) {
    return { railed: growth < STUDIO_PANEL_RAIL.snapPixels, width: start.width };
  }
  const requested = start.width + growth;
  if (requested < STUDIO_PANEL_WIDTH.least - STUDIO_PANEL_RAIL.snapPixels) {
    return { railed: true, width: start.width };
  }
  return { railed: false, width: requested };
}

/** Whether the right column shows folded: folded by the person, or every card in it minimized to its head. */
export function rightColumnFolded(preferences) {
  if (preferences.panelRailed) return true;
  const historyOpen = preferences.historyVisible && !preferences.historyMinimized;
  return preferences.sceneMinimized && preferences.propertiesMinimized && !historyOpen;
}

/** The changes that open a folded right column; `card` ('scene' or 'properties') is the card to show open. */
export function unfoldRightColumn(card) {
  const changes = { panelRailed: false };
  if (card === 'scene') changes.sceneMinimized = false;
  if (card === 'properties') changes.propertiesMinimized = false;
  return changes;
}

/** Builds the folded strip of the right column: the Scene icon over the Properties tab icons. */
export function createPanelRail({ documentReference, createElement, createIconButton, sideColumn, outlinerDock, inspectorTabList, readPreferences, changePreferences }) {
  const sceneButton = createIconButton(documentReference, 'scene', 'Scene');
  sceneButton.addEventListener('click', () => changePreferences(unfoldRightColumn('scene')));
  const rail = createElement(documentReference, 'div', { className: 'crucible-studio-panel-rail', dataset: { side: 'right' }, attributes: { role: 'group', 'aria-label': 'Folded panel' } }, sceneButton);
  sideColumn.insertBefore(rail, outlinerDock);
  // The tab's own click picks it first; this one then opens the column on it.
  inspectorTabList.addEventListener('click', event => {
    if (!event.target?.closest?.('[data-tab]') && !event.target?.dataset?.tab) return;
    if (rightColumnFolded(readPreferences())) changePreferences(unfoldRightColumn('properties'));
  });
  return { rail };
}
