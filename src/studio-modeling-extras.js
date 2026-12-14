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
  padding: var(--studio-space-4) var(--studio-space-8) var(--studio-space-4) var(--studio-space-24);
  font-size: 12px;
}
.crucible-studio-menu-group-title {
  padding: 4px 8px 2px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--studio-muted);
}
.crucible-studio .crucible-studio-popover .crucible-studio-submenu-list,
.crucible-studio .crucible-studio-popover .crucible-studio-submenu[data-side="start"] > .crucible-studio-submenu-list {
  position: fixed;
  inset: auto;
  z-index: 50;
  max-block-size: calc(100dvh - 24px);
  overflow-y: auto;
}
.crucible-studio-submenu[data-open="true"]::after,
.crucible-studio-submenu:hover::after {
  content: "";
  position: absolute;
  inset-block: -4px;
  inset-inline-start: 100%;
  inline-size: 20px;
  z-index: 49;
}
.crucible-studio-submenu[data-side="start"][data-open="true"]::after,
.crucible-studio-submenu[data-side="start"]:hover::after {
  inset-inline-start: auto;
  inset-inline-end: 100%;
}
.crucible-studio-submenu[data-open="true"] > .crucible-studio-submenu-list {
  display: grid;
}
.crucible-studio .crucible-studio-modifier-body {
  padding: var(--studio-space-8);
}
.crucible-studio-modifier {
  grid-template-columns: minmax(0, 1fr);
  padding: var(--studio-space-8) 6px;
}
.crucible-studio-modifier .crucible-studio-property-rows {
  min-inline-size: 0;
  grid-template-columns: minmax(0, 1fr);
}
.crucible-studio-modifier-head {
  gap: 2px;
}
.crucible-studio .crucible-studio-modifier-head button[data-icon] {
  inline-size: 18px;
  min-inline-size: 18px;
  min-block-size: 20px;
  border: 0;
}
.crucible-studio .crucible-studio-modifier-head button.crucible-studio-modifier-grip {
  inline-size: 16px;
  min-inline-size: 16px;
}
.crucible-studio button.crucible-studio-modifier-switch {
  inline-size: 24px;
  min-inline-size: 24px;
  min-block-size: 16px;
  block-size: 16px;
}
.crucible-studio-modifier-switch .crucible-studio-switch-knob {
  inline-size: 8px;
  block-size: 8px;
}
.crucible-studio-modifier-switch[aria-checked="true"] .crucible-studio-switch-knob {
  transform: translateX(8px);
}
.crucible-studio button.crucible-studio-modifier-title {
  flex: 1 1 auto;
  min-inline-size: 0;
  gap: 3px;
  border: 0;
  padding: 0;
  font-size: 11.5px;
  overflow: hidden;
}
.crucible-studio-modifier-title .crucible-studio-icon {
  inline-size: 12px;
  block-size: 12px;
}
.crucible-studio-modifier-title > span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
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
