import { registerStudioStyle } from './studio-registry.js';

// Styles contributed by the modeling, UV and sculpt expansions (falloff selector, voxel remesh control,
// and compact scene-target picker rows) without touching src/studio-styles.js.
export const MODELING_EXTRAS_CSS = `
.crucible-studio-sculpt-select {
  min-inline-size: 92px;
  min-block-size: 26px;
  padding: 2px 6px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--studio-text) 20%, transparent);
  background: var(--studio-surface);
  color: var(--studio-text);
  font: inherit;
}
.crucible-studio-sculpt-number {
  inline-size: 56px;
  min-block-size: 26px;
  padding: 2px 6px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--studio-text) 20%, transparent);
  background: var(--studio-surface);
  color: var(--studio-text);
  font: inherit;
}
.crucible-studio-sculpt-remesh {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-sculpt-label {
  font-size: 12px;
  color: var(--studio-muted);
  padding-inline-end: 2px;
}
.crucible-studio button.crucible-studio-sculpt-chip[data-sculpt-remesh="true"] {
  border: 1px solid color-mix(in srgb, var(--studio-text) 18%, transparent);
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
  font-weight: 600;
}
.crucible-studio button.crucible-studio-sculpt-chip[data-sculpt-remesh="true"]:hover,
.crucible-studio button.crucible-studio-sculpt-chip[data-sculpt-remesh="true"]:focus-visible {
  background: color-mix(in srgb, var(--studio-text) 16%, transparent);
}
.crucible-studio .crucible-studio-menu-search input[type="search"] {
  min-block-size: 24px;
  padding: 4px 8px 4px 28px;
  font-size: 12px;
}
.crucible-studio-menu-group-title {
  padding: 4px 8px 2px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--studio-muted);
}
.crucible-studio-modifier {
  grid-template-columns: minmax(0, 1fr);
}
.crucible-studio-modifier .crucible-studio-property-rows {
  min-inline-size: 0;
  grid-template-columns: minmax(0, 1fr);
}
.crucible-studio-modifier-head {
  gap: 2px;
}
.crucible-studio button.crucible-studio-modifier-title {
  gap: 4px;
  overflow: hidden;
}
.crucible-studio-modifier-title > span {
  min-inline-size: 0;
  white-space: nowrap;
}
.crucible-studio-modifier .crucible-studio-prop:has(> select) {
  grid-template-columns: minmax(0, 1fr);
  gap: var(--studio-space-4);
}
.crucible-studio-modifier .crucible-studio-prop:has(> select) > select {
  grid-column: 1 / -1;
  grid-row: 2;
  text-align: start;
  text-align-last: start;
  padding-inline: 8px 24px;
}
.crucible-studio-modifier-target {
  min-inline-size: 0;
  inline-size: 100%;
}
`;

registerStudioStyle(MODELING_EXTRAS_CSS);
