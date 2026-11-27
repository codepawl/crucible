// A docked panel column can fold to a strip of icons, the way a code editor folds its side bar. The right column folds to
// the Scene icon over the Properties tab icons; a press on any of them unfolds it, a tab icon also opening its tab. Dragging
// the column's inner edge past its narrowest width by `STUDIO_PANEL_RAIL.snapPixels` folds it, and dragging the folded strip
// out by as much unfolds it (see studio-panel-grips.js and studio-dock-cards.js). The fold button in the Scene head folds it
// too. The state is the `panelRailed` preference (`leftPanelRailed` for the left column), so it is kept between visits.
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
  gap: 2px;
  padding: 6px 4px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: var(--studio-panel);
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-side > .crucible-studio-inspector {
  flex: 0 1 auto;
  display: flex;
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector > :not(.crucible-studio-inspector-body),
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector-body > :not(.crucible-studio-tablist) {
  display: none;
}
${DOCKED}[data-panel-railed="true"] .crucible-studio-inspector .crucible-studio-tablist {
  overflow-y: auto;
}
.crucible-studio[data-floating="true"] [data-panel-fold],
.crucible-studio[data-compact="true"] [data-panel-fold] { display: none; }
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

/** Builds the folded strip of the right column and the fold button for the Scene head. */
export function createPanelRail({ documentReference, createElement, createIconButton, sideColumn, outlinerDock, inspectorTabList, readPreferences, changePreferences }) {
  const setRailed = railed => changePreferences({ panelRailed: railed });
  const foldButton = createIconButton(documentReference, 'panelRight', 'Fold the panel to icons', { dataset: { panelFold: 'right' } });
  foldButton.addEventListener('click', () => setRailed(true));
  const unfoldButton = createIconButton(documentReference, 'panelRight', 'Unfold the panel', { dataset: { panelUnfold: 'right' } });
  unfoldButton.addEventListener('click', () => setRailed(false));
  const sceneButton = createIconButton(documentReference, 'scene', 'Scene');
  sceneButton.addEventListener('click', () => setRailed(false));
  const rail = createElement(documentReference, 'div', { className: 'crucible-studio-panel-rail', dataset: { side: 'right' }, attributes: { role: 'group', 'aria-label': 'Folded panel' } }, unfoldButton, sceneButton);
  sideColumn.insertBefore(rail, outlinerDock);
  // The tab's own click picks it first; this one then opens the column on it.
  inspectorTabList.addEventListener('click', () => {
    if (readPreferences().panelRailed) setRailed(false);
  });
  return { rail, foldButton };
}
