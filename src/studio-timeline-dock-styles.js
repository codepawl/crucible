// Styles of the Animate timeline dock (studio-timeline-dock.js). Colours, spacing and radii come from the --studio tokens.
import { registerStudioStyle } from './studio-registry.js';
import { SCRUB_THUMB_WIDTH } from './studio-timeline-keys.js';

registerStudioStyle(`
.crucible-studio-timeline-dock { display: none; }
.crucible-studio[data-workspace="animate"] {
  --studio-timeline-lane-inset: ${SCRUB_THUMB_WIDTH / 2}px;
  --studio-timeline-dock-clear: calc(var(--studio-timeline-dock-height, 260px) + var(--studio-dock-gutter, 0px) * 2);
  --studio-timeline-name-width: 220px;
}
.crucible-studio[data-workspace="animate"] .crucible-studio-timeline-dock {
  position: absolute;
  inset-inline: var(--studio-viewport-start, 0px) max(var(--studio-dock-side, 0px), var(--studio-dock-gutter, 0px));
  inset-block-end: var(--studio-dock-gutter, 0px);
  z-index: 5;
  display: flex;
  flex-direction: column;
  min-inline-size: 0;
  block-size: var(--studio-timeline-dock-height, 260px);
  padding: 0;
  border: 1px solid var(--studio-border);
  border-radius: 12px;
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
/* The viewport already ends above the dock, so the readout sits in its bottom-left corner, right of the tool rail, not a dock height up. */
.crucible-studio.crucible-studio.crucible-studio[data-workspace="animate"][data-floating="false"]:not([data-compact="true"]) .crucible-studio-readout {
  inset-block-end: var(--studio-edge);
  inset-inline-start: calc(var(--studio-edge) * 2 + 42px);
}
/* The editors open from the dock's Editors menu, so the closed drawer's tab bar does not float over the viewport. */
.crucible-studio[data-workspace="animate"][data-drawer-open="false"] .crucible-studio-editor-drawer { display: none; }
.crucible-studio-timeline-grip {
  position: absolute;
  inset-block-start: calc(var(--studio-space-4) * -1);
  inset-inline: var(--studio-space-8);
  z-index: 8;
  block-size: var(--studio-space-8);
  cursor: row-resize;
  touch-action: none;
}
.crucible-studio-timeline-grip:hover,
.crucible-studio-timeline-grip[data-dragging="true"] {
  background: color-mix(in srgb, var(--studio-text) 16%, transparent);
  border-radius: 4px;
}
.crucible-studio-timeline-grip:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: -2px; }
.crucible-studio-timeline-header {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--studio-space-12);
  min-block-size: 44px;
  padding: var(--studio-space-8);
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
  gap: var(--studio-space-8);
  font-family: var(--studio-font-mono);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
/* The readouts are fixed-width read-only boxes sized for the longest value (Frame 216000, 3600.00 s of 3600.00 s), so nothing after them moves while the frame counts. */
.crucible-studio-timeline-frame,
.crucible-studio-timeline-seconds {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  block-size: 28px;
  padding-inline: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  font-variant-numeric: tabular-nums;
  text-align: start;
  white-space: nowrap;
}
.crucible-studio-timeline-frame { inline-size: calc(12ch + var(--studio-space-16)); color: var(--studio-text); font-weight: 600; }
.crucible-studio-timeline-seconds { inline-size: calc(22ch + var(--studio-space-16)); }
.crucible-studio-timeline-seconds { color: color-mix(in srgb, var(--studio-text) 78%, var(--studio-panel)); }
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
.crucible-studio .crucible-studio-timeline-keygroup button.crucible-studio-timeline-addkey:disabled { opacity: 0.45; cursor: not-allowed; }
/* Every control in the header is one height and one radius. */
.crucible-studio .crucible-studio-timeline-header button,
.crucible-studio .crucible-studio-timeline-header input,
.crucible-studio .crucible-studio-timeline-header select {
  box-sizing: border-box;
  block-size: 28px;
  min-block-size: 28px;
  border-radius: var(--studio-radius-control);
}
.crucible-studio .crucible-studio-timeline-scrub button,
.crucible-studio .crucible-studio-timeline-header .crucible-studio-scrub button { min-inline-size: 28px; inline-size: 28px; }
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-autokey { inline-size: auto; padding-inline: var(--studio-space-12); gap: var(--studio-space-4); display: inline-flex; align-items: center; font-size: 12px; font-weight: 600; white-space: nowrap; }
/* Auto-key changes what editing does, so on is the accent colour; Loop on is a neutral pressed button. Off is plain and muted for both. */
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-switch {
  border: 1px solid var(--studio-border);
  background: transparent;
  color: var(--studio-muted);
}
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-switch[aria-pressed="true"] {
  border-color: var(--studio-accent);
  background: color-mix(in srgb, var(--studio-accent) 16%, transparent);
  color: var(--studio-accent);
}
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-switch.crucible-studio-timeline-loop[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--studio-text) 40%, transparent);
  background: color-mix(in srgb, var(--studio-text) 14%, transparent);
  color: var(--studio-text);
}
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-switch[aria-pressed="false"] { font-weight: 500; }
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-switch[aria-pressed="false"] .crucible-studio-icon { opacity: 0.55; }
.crucible-studio-timeline-dock { container-type: inline-size; }
.crucible-studio-timeline-legacy { display: none; }
.crucible-studio-timeline-header { position: relative; flex-wrap: nowrap; }
.crucible-studio-timeline-header > * { flex: none; white-space: nowrap; }
/* Settings, Editors and Motion & Constraints share one quiet button; open is the pressed tint of Studio's menu buttons. */
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-quiet {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  padding: 0 var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: transparent;
  color: var(--studio-text);
  font-size: 12px;
  font-weight: 500;
  margin-inline-start: 0;
  cursor: pointer;
}
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-quiet:hover,
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-quiet[aria-expanded="true"] {
  border-color: var(--studio-border);
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
  color: var(--studio-text);
}
.crucible-studio .crucible-studio-timeline-header button.crucible-studio-timeline-settings-toggle { order: 1; margin-inline-start: auto; }
.crucible-studio-timeline-editors { position: relative; order: 2; display: inline-flex; }
.crucible-studio-timeline-editors-menu {
  position: absolute;
  inset-block-end: calc(100% + var(--studio-space-8));
  inset-inline-end: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  min-inline-size: 160px;
  padding: var(--studio-space-4);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
}
.crucible-studio-timeline-editors-menu[hidden] { display: none; }
.crucible-studio .crucible-studio-timeline-editors-menu button { justify-content: flex-start; border: 0; background: transparent; color: var(--studio-text); font-size: 12px; text-align: start; }
.crucible-studio .crucible-studio-timeline-editors-menu button:hover { background: color-mix(in srgb, var(--studio-text) 10%, transparent); }
/* Folded into the Settings popover, the menu lies open in the popover instead of floating. */
.crucible-studio-timeline-dock[data-narrow="true"] .crucible-studio-timeline-editors { order: 0; flex-direction: column; align-items: flex-start; }
.crucible-studio .crucible-studio-timeline-dock[data-narrow="true"] .crucible-studio-timeline-header button.crucible-studio-timeline-editors-toggle { display: none; }
.crucible-studio-timeline-dock[data-narrow="true"] .crucible-studio-timeline-editors-menu { position: static; display: flex; flex-direction: row; padding: 0; border: 0; box-shadow: none; min-inline-size: 0; }
.crucible-studio-timeline-dock[data-narrow="true"] .crucible-studio-timeline-editors-menu[hidden] { display: flex; }
.crucible-studio-timeline-settings-toggle .crucible-studio-icon { inline-size: 14px; block-size: 14px; }
.crucible-studio .crucible-studio-timeline-header > button.crucible-studio-timeline-quiet.crucible-studio-timeline-toggle { order: 2; }
@container (max-width: 900px) {
  .crucible-studio-timeline-seconds { display: none; }
}
/* Settings, Editors and Motion & Constraints are one group: 4 apart inside it, 12 from the groups beside it. */
.crucible-studio .crucible-studio-timeline-header > button.crucible-studio-timeline-quiet.crucible-studio-timeline-toggle { margin-inline-start: calc(var(--studio-space-4) - var(--studio-space-12)); }
@container (max-width: 1359px) {
  .crucible-studio-timeline-header > .crucible-studio-timeline-editors { margin-inline-start: calc(var(--studio-space-4) - var(--studio-space-12)); }
}
/* Where the labels do not fit the three buttons keep their icon, their title and their aria-label. */
@container (max-width: 1120px) {
  .crucible-studio-timeline-dock:not([data-narrow="true"]) .crucible-studio-timeline-header button.crucible-studio-timeline-quiet { justify-content: center; inline-size: 28px; padding-inline: 0; }
  .crucible-studio-timeline-dock:not([data-narrow="true"]) .crucible-studio-timeline-header button.crucible-studio-timeline-quiet > span { display: none; }
}
/* Narrow docks keep the settings in a popover under the header. */
.crucible-studio-timeline-header .crucible-studio-timeline-controls {
  order: 3;
  position: absolute;
  inset-block-end: calc(100% + var(--studio-space-8));
  inset-inline-end: var(--studio-settings-offset, var(--studio-space-8));
  z-index: 9;
  display: none;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  box-sizing: border-box;
  inline-size: 300px;
  max-inline-size: calc(100% - 2 * var(--studio-space-8));
  gap: var(--studio-space-8) var(--studio-space-12);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
  white-space: normal;
}
.crucible-studio-timeline-dock[data-settings-open="true"] .crucible-studio-timeline-controls { display: grid; }
/* In the popover each label sits left and its control right on one row; the wide rows take both columns. */
.crucible-studio-timeline-header .crucible-studio-timeline-controls > label.crucible-studio-timeline-group { display: contents; }
.crucible-studio-timeline-header .crucible-studio-timeline-controls > label .crucible-studio-timeline-label { font-size: 12px; }
.crucible-studio-timeline-header .crucible-studio-timeline-controls > label input,
.crucible-studio-timeline-header .crucible-studio-timeline-controls > label select { inline-size: 100%; min-inline-size: 0; box-sizing: border-box; }
.crucible-studio-timeline-header .crucible-studio-timeline-controls > :is(button, div, .crucible-studio-timeline-editors) { grid-column: 1 / -1; }
.crucible-studio-timeline-header .crucible-studio-timeline-controls > div.crucible-studio-timeline-group { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--studio-space-8); }
@container (min-width: 1360px) {
  .crucible-studio-timeline-settings-toggle { display: none; }
  .crucible-studio-timeline-dock .crucible-studio-timeline-header .crucible-studio-timeline-controls {
    order: 1;
    position: static;
    display: flex;
    inline-size: auto;
    flex-wrap: nowrap;
    margin-inline-start: auto;
    padding: 0;
    border: 0;
    background: transparent;
    box-shadow: none;
  }
  .crucible-studio-timeline-header .crucible-studio-timeline-controls > label.crucible-studio-timeline-group { display: inline-flex; }
  .crucible-studio-timeline-header .crucible-studio-timeline-controls > label input { inline-size: 56px; }
  .crucible-studio-timeline-header .crucible-studio-timeline-controls > label select { inline-size: auto; }
  .crucible-studio-timeline-header .crucible-studio-timeline-controls > div.crucible-studio-timeline-group { display: inline-flex; }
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
.crucible-studio-timeline-header .crucible-studio-timeline-controls .crucible-studio-timeline-group { flex-wrap: wrap; white-space: normal; }
.crucible-studio-timeline-header .crucible-studio-timeline-controls select {
  appearance: none;
  padding-inline: var(--studio-space-8) var(--studio-space-24);
  background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position: calc(100% - 14px) 55%, calc(100% - 9px) 55%;
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
}
.crucible-studio-timeline-fit {
  min-block-size: 24px;
  padding: 0 var(--studio-space-8);
  font-size: 12px;
  cursor: pointer;
}
.crucible-studio-timeline-fit:disabled { opacity: 0.4; cursor: default; }
/* The lane table sits 8 in from the dock's left, right and bottom borders like every other region; its own corners clip the rows. */
.crucible-studio-timeline-scroll {
  flex: 1 1 auto;
  min-block-size: 0;
  margin: 0 var(--studio-space-8) var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  overflow: auto;
  scrollbar-gutter: stable;
  position: relative;
}
/* The dock scrolls its own rows, so the rows are not capped to a short list of their own. */
.crucible-studio-timeline-dock .crucible-studio-keyrows { max-block-size: none; overflow: visible; }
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
  block-size: 32px;
  background: var(--studio-panel);
}
.crucible-studio-ruler-corner {
  position: sticky;
  inset-inline-start: 0;
  z-index: 7;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-inline: var(--studio-space-8);
  background: var(--studio-panel);
  font-size: 12px;
  color: color-mix(in srgb, var(--studio-text) 78%, var(--studio-panel));
}
.crucible-studio-ruler {
  position: relative;
  block-size: 32px;
  cursor: ew-resize;
  touch-action: none;
}
/* The ruler and every lane draw the same time span: from the first tick to the last, half a key wide in from the box edge. */
.crucible-studio-ruler::before {
  content: "";
  position: absolute;
  inset-block: 0;
  inset-inline: var(--studio-timeline-lane-inset);
  background: color-mix(in srgb, var(--studio-text) 5%, var(--studio-panel));
  pointer-events: none;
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
  margin-block-end: var(--studio-space-4);
  font-family: var(--studio-font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: color-mix(in srgb, var(--studio-text) 78%, var(--studio-panel));
}
/* The last label lies left of its tick so the ruler's end does not clip it. */
.crucible-studio-tick-label-last { inset-inline-start: auto; inset-inline-end: 0; margin-inline: 0 var(--studio-space-4); }
.crucible-studio .crucible-studio-ruler-edge {
  position: sticky;
  inset-block-start: 0;
  display: block;
  inline-size: 20px;
  min-inline-size: 0;
  block-size: 100%;
  min-block-size: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--studio-accent);
  cursor: pointer;
  z-index: 4;
}
.crucible-studio-ruler-edge[hidden] { display: none; }
.crucible-studio-ruler-edge::before {
  content: "";
  display: block;
  inline-size: 8px;
  block-size: 12px;
  margin: auto;
  background: currentColor;
}
.crucible-studio-ruler-edge-start { inset-inline-start: var(--studio-timeline-name-width); float: inline-start; }
.crucible-studio-ruler-edge-start::before { clip-path: polygon(100% 0, 0 50%, 100% 100%); }
.crucible-studio-ruler-edge-end { inset-inline-end: 0; float: inline-end; }
.crucible-studio-ruler-edge-end::before { clip-path: polygon(0 0, 100% 50%, 0 100%); }
/* The edge marker is a clear 24 px button in the accent, so a playhead out of view is something to press. */
.crucible-studio .crucible-studio-ruler-edge {
  inline-size: 24px;
  block-size: 24px;
  margin-block: var(--studio-space-4);
  border: 1px solid var(--studio-accent);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-accent) 16%, var(--studio-panel));
}
.crucible-studio .crucible-studio-ruler-edge:hover { background: color-mix(in srgb, var(--studio-accent) 30%, var(--studio-panel)); }
.crucible-studio-ruler-edge::before { inline-size: 8px; block-size: 12px; }
/* The lane area is the scroll container: a visible thin bar shows that more lanes lie below, the ruler stays pinned and the labels scroll with their lanes. */
.crucible-studio .crucible-studio-timeline-scroll.crucible-studio-scroll::-webkit-scrollbar { inline-size: var(--studio-space-8); block-size: var(--studio-space-8); }
.crucible-studio .crucible-studio-timeline-scroll.crucible-studio-scroll::-webkit-scrollbar-track,
.crucible-studio .crucible-studio-timeline-scroll.crucible-studio-scroll::-webkit-scrollbar-corner { background: color-mix(in srgb, var(--studio-text) 6%, transparent); }
.crucible-studio .crucible-studio-timeline-scroll.crucible-studio-scroll::-webkit-scrollbar-thumb { border-radius: 999px; background: color-mix(in srgb, var(--studio-text) 38%, transparent); }
.crucible-studio .crucible-studio-timeline-dock .crucible-studio-motion-drawer::-webkit-scrollbar { inline-size: var(--studio-space-8); block-size: var(--studio-space-8); }
.crucible-studio .crucible-studio-timeline-dock .crucible-studio-motion-drawer::-webkit-scrollbar-thumb { border-radius: 999px; background: color-mix(in srgb, var(--studio-text) 38%, transparent); }
.crucible-studio-playhead {
  position: absolute;
  inset-block: 0;
  z-index: 5;
  inline-size: 0;
  border-inline-start: 1px solid var(--studio-accent);
  pointer-events: none;
}
/* The cap is a 24 px hit area; its 16 px head is drawn inside it. */
.crucible-studio .crucible-studio-playhead-cap {
  position: sticky;
  inset-block-start: var(--studio-space-4);
  display: block;
  inline-size: 24px;
  min-inline-size: 0;
  block-size: 24px;
  min-block-size: 0;
  margin-inline-start: calc(var(--studio-space-12) * -1);
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  cursor: ew-resize;
  pointer-events: auto;
  touch-action: none;
}
.crucible-studio-playhead-cap::before {
  content: "";
  position: absolute;
  inset-block-start: 2px;
  inset-inline-start: 4px;
  inline-size: 16px;
  block-size: 20px;
  background: var(--studio-accent);
  clip-path: polygon(0 0, 100% 0, 100% 62%, 50% 100%, 0 62%);
}
/* The quiet prompt is centred in the part of the lanes that is in view. */
.crucible-studio-timeline-empty {
  position: sticky;
  inset-inline-start: var(--studio-timeline-name-width);
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  inline-size: var(--studio-timeline-view-width, 60%);
  min-block-size: 120px;
  margin: 0 0 0 var(--studio-timeline-name-width);
  padding: var(--studio-space-16);
  font-size: 13px;
  text-align: center;
  color: color-mix(in srgb, var(--studio-text) 70%, var(--studio-panel));
  pointer-events: none;
}
.crucible-studio-timeline-empty[hidden] { display: none; }
.crucible-studio-timeline-dock .crucible-studio-keyeditor { flex: none; padding: 0 var(--studio-space-8) var(--studio-space-8); }
.crucible-studio-timeline-dock .crucible-studio-motion-drawer {
  flex: none;
  max-block-size: 192px;
  margin: 0 var(--studio-space-8) var(--studio-space-8);
  overflow-y: auto;
}
`);
