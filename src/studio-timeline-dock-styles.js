// Styles of the Animate timeline dock (studio-timeline-dock.js). Colours, spacing and radii come from the --studio tokens.
import { registerStudioStyle } from './studio-registry.js';

registerStudioStyle(`
.crucible-studio-timeline-dock { display: none; }
.crucible-studio[data-workspace="animate"] {
  --studio-timeline-dock-clear: calc(var(--studio-timeline-dock-height, 260px) + var(--studio-dock-gutter, 0px));
  --studio-timeline-name-width: 220px;
}
.crucible-studio[data-workspace="animate"] .crucible-studio-timeline-dock {
  position: absolute;
  inset-inline: var(--studio-dock-left, 0px) var(--studio-dock-side, 0px);
  inset-block-end: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  min-inline-size: 0;
  block-size: var(--studio-timeline-dock-height, 260px);
  padding: 0;
  border: 0;
  border-block-start: 1px solid var(--studio-border);
  border-radius: 0;
  background: var(--studio-panel);
  box-shadow: none;
  pointer-events: auto;
}
/* The viewport ends where the dock starts, so the scene is drawn at the room that is left and nothing lies over it. */
.crucible-studio.crucible-studio.crucible-studio[data-workspace="animate"] .crucible-studio-viewport {
  inset-block-end: var(--studio-timeline-dock-clear);
}
.crucible-studio.crucible-studio.crucible-studio[data-workspace="animate"][data-floating="false"]:not([data-compact="true"]) .crucible-studio-toolbar {
  max-block-size: calc(100% - var(--studio-dock-bar) - var(--studio-dock-gutter) * 2 - var(--studio-edge) * 2 - var(--studio-timeline-dock-clear));
}
.crucible-studio.crucible-studio.crucible-studio[data-workspace="animate"][data-drawer-open="true"][data-floating="false"]:not([data-compact="true"]) .crucible-studio-toolbar {
  max-block-size: calc(100% - var(--studio-dock-bar) - var(--studio-dock-gutter) * 2 - var(--studio-edge) * 2 - var(--studio-timeline-dock-clear) - var(--studio-drawer-clear, 0px));
}
.crucible-studio-timeline-grip {
  position: absolute;
  inset-block-start: -4px;
  inset-inline: 0;
  z-index: 8;
  block-size: 8px;
  cursor: row-resize;
  touch-action: none;
}
.crucible-studio-timeline-grip:hover,
.crucible-studio-timeline-grip:focus-visible {
  background: color-mix(in srgb, var(--studio-accent) 40%, transparent);
  outline: none;
}
.crucible-studio-timeline-header {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--studio-space-8) var(--studio-space-16);
  min-block-size: 40px;
  padding: var(--studio-space-4) var(--studio-space-12);
}
.crucible-studio-timeline-header .crucible-studio-scrub,
.crucible-studio-timeline-keygroup {
  display: flex;
  align-items: center;
  flex: none;
  gap: var(--studio-space-4);
}
.crucible-studio-timeline-readout {
  display: flex;
  align-items: baseline;
  gap: var(--studio-space-12);
  font-family: var(--studio-font-mono);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.crucible-studio-timeline-frame { color: var(--studio-text); font-weight: 600; min-inline-size: 8ch; }
.crucible-studio-timeline-seconds { color: var(--studio-muted); }
.crucible-studio .crucible-studio-timeline-keygroup button.crucible-studio-timeline-addkey {
  display: inline-flex;
  align-items: center;
  flex: none;
  inline-size: auto;
  min-inline-size: max-content;
  white-space: nowrap;
  padding-inline: var(--studio-space-12);
  gap: var(--studio-space-4);
  border: 1px solid var(--studio-border);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-timeline-dock { container-type: inline-size; }
.crucible-studio-timeline-legacy { display: none; }
.crucible-studio-timeline-header { position: relative; flex-wrap: nowrap; }
.crucible-studio-timeline-header > * { flex: none; white-space: nowrap; }
.crucible-studio-timeline-settings-toggle {
  order: 1;
  margin-inline-start: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-block-size: 28px;
  padding: 0 var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 12px;
  cursor: pointer;
}
.crucible-studio-timeline-settings-toggle .crucible-studio-icon { inline-size: 14px; block-size: 14px; }
.crucible-studio-timeline-settings-toggle[aria-expanded="true"] { color: var(--studio-accent); }
.crucible-studio .crucible-studio-timeline-header > button.crucible-studio-timeline-toggle {
  order: 2;
  border: 1px solid var(--studio-border);
  background: var(--studio-surface);
  color: var(--studio-text);
}
.crucible-studio .crucible-studio-timeline-header > button.crucible-studio-timeline-toggle[aria-expanded="true"] { color: var(--studio-accent); }
@container (max-width: 900px) {
  .crucible-studio-timeline-seconds { display: none; }
  .crucible-studio-timeline-header { gap: var(--studio-space-8) var(--studio-space-12); }
}
/* Narrow docks keep the settings in a popover under the header. */
.crucible-studio-timeline-header .crucible-studio-timeline-controls {
  order: 3;
  position: absolute;
  inset-block-start: 100%;
  inset-inline-end: var(--studio-space-12);
  z-index: 9;
  display: none;
  flex-wrap: wrap;
  max-inline-size: calc(100% - 2 * var(--studio-space-12));
  gap: var(--studio-space-8) var(--studio-space-16);
  padding: var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
  white-space: normal;
}
.crucible-studio-timeline-dock[data-settings-open="true"] .crucible-studio-timeline-controls { display: flex; }
@container (min-width: 1360px) {
  .crucible-studio-timeline-settings-toggle { display: none; }
  .crucible-studio-timeline-header .crucible-studio-timeline-controls {
    order: 1;
    position: static;
    display: flex;
    flex-wrap: nowrap;
    margin-inline-start: auto;
    padding: 0;
    border: 0;
    background: transparent;
    box-shadow: none;
  }
}
.crucible-studio-timeline-header .crucible-studio-timeline-controls input,
.crucible-studio-timeline-header .crucible-studio-timeline-controls select,
.crucible-studio-timeline-header .crucible-studio-timeline-controls button,
.crucible-studio-timeline-fit {
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  color: var(--studio-text);
}
.crucible-studio-timeline-fit {
  min-block-size: 24px;
  padding: 0 var(--studio-space-8);
  font-size: 11.5px;
  cursor: pointer;
}
.crucible-studio-timeline-fit:disabled { opacity: 0.4; cursor: default; }
.crucible-studio-timeline-scroll {
  flex: 1 1 auto;
  min-block-size: 0;
  overflow: auto;
  position: relative;
}
.crucible-studio-timeline-content {
  position: relative;
  min-block-size: 100%;
  inline-size: calc(var(--studio-timeline-name-width) + var(--studio-timeline-canvas-width, 100%));
}
.crucible-studio-ruler-row {
  position: sticky;
  inset-block-start: 0;
  z-index: 3;
  display: grid;
  grid-template-columns: var(--studio-timeline-name-width) var(--studio-timeline-canvas-width, 1fr);
  block-size: 28px;
  background: var(--studio-panel);
}
.crucible-studio-ruler-corner {
  position: sticky;
  inset-inline-start: 0;
  z-index: 7;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-inline: var(--studio-space-12);
  background: var(--studio-panel);
  font-size: 11.5px;
  color: var(--studio-muted);
}
.crucible-studio-ruler {
  position: relative;
  block-size: 28px;
  cursor: ew-resize;
  touch-action: none;
  background: color-mix(in srgb, var(--studio-text) 5%, var(--studio-panel));
}
.crucible-studio-ruler:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: -2px; }
.crucible-studio-tick {
  position: absolute;
  inset-block-end: 0;
  inline-size: 1px;
  block-size: 6px;
  background: color-mix(in srgb, var(--studio-text) 32%, transparent);
  pointer-events: none;
}
.crucible-studio-tick-major {
  block-size: 12px;
  background: color-mix(in srgb, var(--studio-text) 60%, transparent);
}
.crucible-studio-tick-label {
  position: absolute;
  inset-block-end: 100%;
  inset-inline-start: 0;
  margin-inline-start: var(--studio-space-12);
  margin-block-end: 2px;
  font-family: var(--studio-font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--studio-muted);
}
.crucible-studio-playhead {
  position: absolute;
  inset-block: 0;
  z-index: 5;
  inline-size: 0;
  border-inline-start: 1px solid var(--studio-accent);
  pointer-events: none;
}
.crucible-studio .crucible-studio-playhead-cap {
  position: sticky;
  inset-block-start: var(--studio-space-4);
  display: block;
  inline-size: 13px;
  min-inline-size: 0;
  block-size: 20px;
  min-block-size: 0;
  margin-inline-start: -7px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: var(--studio-accent);
  clip-path: polygon(0 0, 100% 0, 100% 62%, 50% 100%, 0 62%);
  cursor: ew-resize;
  pointer-events: auto;
  touch-action: none;
}
.crucible-studio-timeline-empty {
  position: sticky;
  inset-inline-start: var(--studio-timeline-name-width);
  inline-size: max-content;
  max-inline-size: calc(100% - var(--studio-timeline-name-width));
  margin: 0 0 0 var(--studio-timeline-name-width);
  padding: var(--studio-space-16);
  font-size: 12.5px;
  color: var(--studio-muted);
}
.crucible-studio-timeline-empty[hidden] { display: none; }
.crucible-studio-timeline-dock .crucible-studio-keyeditor { flex: none; padding: 0 var(--studio-space-12) var(--studio-space-8); }
.crucible-studio-timeline-dock .crucible-studio-motion-drawer {
  flex: 0 1 auto;
  max-block-size: 45%;
  margin: 0 var(--studio-space-12) var(--studio-space-8);
  overflow-y: auto;
}
`);
