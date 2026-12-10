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
.crucible-studio-assets-search {
  inline-size: 100%;
  box-sizing: border-box;
  min-block-size: 28px;
  padding: 2px var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-bg);
  color: var(--studio-text);
  font-size: 12px;
}
.crucible-studio-assets-list {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-assets-heading {
  margin: var(--studio-space-8) 0 0;
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-assets-row {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--studio-space-8);
  min-block-size: 28px;
  padding: 2px var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  color: var(--studio-text);
  font-size: 12px;
  cursor: grab;
}
.crucible-studio-assets-row:hover,
.crucible-studio-assets-row:focus-visible,
.crucible-studio-assets-row[data-active="true"] {
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
}
.crucible-studio-assets-row:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}
.crucible-studio-assets-name {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-assets-tags {
  display: block;
  font-size: 11px;
  color: var(--studio-muted);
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
  color: var(--studio-muted);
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
