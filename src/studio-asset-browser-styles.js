// Registered when the tab module loads, not with the lazy panel, because Studio reads the registered styles once at mount.
import { registerStudioStyle } from './studio-registry.js';

export const ASSET_BROWSER_CSS = `
.crucible-studio .crucible-studio-assets-body {
  min-inline-size: 0;
  block-size: 100%;
  overflow: auto;
  box-sizing: border-box;
  padding: var(--studio-space-8);
}
.crucible-studio-assets {
  display: grid;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio .crucible-studio-assets-body > div,
.crucible-studio-assets-host {
  block-size: 100%;
  min-block-size: 0;
}
.crucible-studio .crucible-studio-assets-body {
  overflow: hidden;
}
.crucible-studio-assets {
  grid-template-rows: auto minmax(0, 1fr);
  block-size: 100%;
}
.crucible-studio-assets-top {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
}
.crucible-studio-assets-search {
  flex: 1;
  min-inline-size: 0;
  box-sizing: border-box;
  min-block-size: 28px;
  padding: 2px var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-bg);
  color: var(--studio-text);
  font-size: 12px;
}
.crucible-studio-assets-search::-webkit-search-cancel-button {
  -webkit-appearance: none;
  inline-size: 12px;
  block-size: 12px;
  background: var(--studio-accent);
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M5 5l14 14M19 5L5 19' stroke='black' stroke-width='3' fill='none'/%3E%3C/svg%3E") center / contain no-repeat;
  cursor: pointer;
}
.crucible-studio-assets-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  align-content: start;
  gap: var(--studio-space-4);
  min-block-size: 0;
  overflow: auto;
}
.crucible-studio-assets-heading {
  position: sticky;
  top: 0;
  z-index: 1;
  grid-column: 1 / -1;
  margin: 0;
  padding: 2px 0;
  background: var(--studio-panel);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: color-mix(in srgb, var(--studio-text) 72%, transparent);
}
.crucible-studio-assets-row {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--studio-space-8);
  min-block-size: 36px;
  padding: 2px var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  color: var(--studio-text);
  font-size: 12px;
  cursor: grab;
}
.crucible-studio-assets-row .crucible-studio-icon {
  inline-size: 16px;
  block-size: 16px;
}
.crucible-studio-assets-row:hover,
.crucible-studio-assets-row:focus-visible {
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
}
.crucible-studio-assets-row[data-active="true"] {
  background: color-mix(in srgb, var(--studio-accent) 24%, var(--studio-panel));
}
.crucible-studio-assets-row:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}
.crucible-studio-assets-name {
  display: grid;
  min-inline-size: 0;
}
.crucible-studio-assets-title,
.crucible-studio-assets-tags {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-assets-tags {
  font-size: 11px;
  color: color-mix(in srgb, var(--studio-text) 72%, transparent);
}
.crucible-studio button.crucible-studio-assets-add {
  min-block-size: 24px;
  padding: 0 var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  font-size: 11.5px;
  color: var(--studio-text);
}
.crucible-studio-assets-empty,
.crucible-studio-assets-count {
  margin: 0;
  font-size: 11.5px;
  color: color-mix(in srgb, var(--studio-text) 72%, transparent);
}
.crucible-studio-assets-empty {
  grid-column: 1 / -1;
}
.crucible-studio-assets-drop {
  position: absolute;
  z-index: 5;
  padding: 2px var(--studio-space-8);
  border: 1px dashed var(--studio-accent);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-accent) 18%, var(--studio-bg));
  color: var(--studio-text);
  font-size: 11px;
  pointer-events: none;
  transform: translate(-50%, -100%);
}
`;
registerStudioStyle(ASSET_BROWSER_CSS);
