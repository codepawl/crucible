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
.crucible-studio-modifier-target {
  min-inline-size: 0;
  inline-size: 100%;
}
`;

registerStudioStyle(MODELING_EXTRAS_CSS);
