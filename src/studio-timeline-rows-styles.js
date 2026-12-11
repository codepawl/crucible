// Styles of the Animate timeline's controls bar, collapsible Motion & Constraints drawer, property rows and key editor
// (studio-timeline-panel.js, studio-timeline-rows.js) and of the key buttons on inspector rows (studio-property-key-buttons.js).
import { SCRUB_THUMB_WIDTH } from './studio-timeline-keys.js';
import { registerStudioStyle } from './studio-registry.js';

const STUDIO_TIMELINE_ROWS_CSS = `
/* The rows sit above the scrub row, so the bar wraps: controls, drawer, rows and editor take a full line, the scrub row and bookmarks share the last. */
.crucible-studio-bottombar {
  flex-wrap: wrap;
  padding: var(--studio-space-8) var(--studio-space-12);
}
.crucible-studio-bottombar :is(button, input, select):focus-visible {
  outline-offset: -2px;
}
.crucible-studio-timeline-controls,
.crucible-studio-motion-drawer,
.crucible-studio-keyrows,
.crucible-studio-keyeditor {
  flex: 0 0 100%;
  min-inline-size: 0;
}
.crucible-studio-timeline-controls[hidden],
.crucible-studio-motion-drawer[hidden],
.crucible-studio-keyrows[hidden],
.crucible-studio-keyeditor[hidden] { display: none; }
.crucible-studio-timeline-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--studio-space-8);
  padding: 0;
}
.crucible-studio-timeline-group {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-timeline-label {
  font-size: 11.5px;
  color: var(--studio-muted);
}
.crucible-studio-timeline-controls input[type="number"],
.crucible-studio-motion-add input[type="number"] {
  inline-size: 56px;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-family: var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
}
.crucible-studio-timeline-controls select,
.crucible-studio-motion-add select {
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 11.5px;
}
.crucible-studio button.crucible-studio-timeline-toggle {
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  font-size: 11.5px;
}
.crucible-studio button.crucible-studio-timeline-drawer-toggle {
  margin-inline-start: auto;
}
.crucible-studio button.crucible-studio-timeline-toggle[aria-pressed="true"],
.crucible-studio button.crucible-studio-timeline-toggle[aria-expanded="true"] {
  color: var(--studio-accent);
  border-color: color-mix(in srgb, var(--studio-accent) 45%, transparent);
  background: color-mix(in srgb, var(--studio-accent) 14%, transparent);
}
.crucible-studio-motion-drawer {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  align-items: start;
  align-content: start;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  max-block-size: min(220px, calc(100dvh - 300px));
  overflow-y: auto;
}
.crucible-studio[data-workspace="animate"]:has(.crucible-studio-motion-drawer:not([hidden])) .crucible-studio-bottombar {
  max-block-size: min(360px, calc(100dvh - 180px));
  overflow-y: auto;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-workspace="animate"]:not([data-drawer-open="true"]) .crucible-studio-readout {
  inset-inline-start: calc(var(--studio-edge) * 2 + var(--studio-rail));
  inset-block-end: calc(var(--studio-edge) + var(--studio-drawer-clear, 44px) + 156px);
}
.crucible-studio[data-workspace="animate"]:not([data-drawer-open="true"]):has(.crucible-studio-motion-drawer:not([hidden])) .crucible-studio-readout,
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-workspace="animate"]:not([data-drawer-open="true"]):has(.crucible-studio-motion-drawer:not([hidden])) .crucible-studio-readout {
  inset-inline-start: calc(var(--studio-edge) * 2 + var(--studio-rail));
  inset-block-end: calc(var(--studio-edge) + var(--studio-drawer-clear, 44px) + 332px);
}
.crucible-studio .crucible-studio-motion-add > button,
.crucible-studio .crucible-studio-motion-item > button {
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 11.5px;
  font-weight: 600;
}
.crucible-studio .crucible-studio-motion-add > button:hover,
.crucible-studio .crucible-studio-motion-item > button:hover {
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
}
.crucible-studio-motion-section {
  display: grid;
  align-content: start;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  min-inline-size: 0;
}
.crucible-studio-motion-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-motion-list {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-motion-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  padding: var(--studio-space-4) var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  font-size: 11.5px;
}
.crucible-studio-motion-add {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-motion-add select,
.crucible-studio-motion-add input {
  min-inline-size: 0;
  flex: 1 1 auto;
}
.crucible-studio-motion-empty {
  margin: 0;
  padding: var(--studio-space-8);
  border: 1px dashed color-mix(in srgb, var(--studio-text) 28%, transparent);
  border-radius: var(--studio-radius-control);
  font-size: 11.5px;
  color: var(--studio-muted);
}
.crucible-studio-keyrows {
  display: flex;
  flex-direction: column;
  gap: 0;
  max-block-size: 132px;
  overflow-y: auto;
}
/* The title column is as wide as the buttons of the scrub row, so a lane lies over the scrub track and keys line up. */
.crucible-studio-keyrow {
  display: grid;
  grid-template-columns: var(--studio-scrub-lead, 114px) minmax(0, 1fr) var(--studio-scrub-tail, 94px);
  align-items: center;
  min-block-size: 28px;
}
.crucible-studio-keyrow-title {
  padding-inline-start: var(--studio-space-8);
  font-size: 11.5px;
  color: var(--studio-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-keylane {
  position: relative;
  block-size: 28px;
}
.crucible-studio-keylane::before {
  content: "";
  position: absolute;
  inset-inline: ${SCRUB_THUMB_WIDTH / 2}px;
  inset-block-start: 50%;
  block-size: 1px;
  background: color-mix(in srgb, var(--studio-text) 14%, transparent);
}
.crucible-studio-keyplayhead {
  position: absolute;
  inset-block: 4px;
  inline-size: 2px;
  margin-inline-start: -1px;
  border-radius: 1px;
  background: var(--studio-accent);
  opacity: 0.7;
  pointer-events: none;
}
.crucible-studio .crucible-studio-lane-key {
  position: absolute;
  inset-block-start: 50%;
  transform: translate(-50%, -50%);
  min-inline-size: 0;
  min-block-size: 0;
  inline-size: 20px;
  block-size: 24px;
  padding: 0;
  color: var(--studio-muted);
  touch-action: none;
}
.crucible-studio button.crucible-studio-lane-key[aria-pressed="true"] {
  background: transparent;
  color: var(--studio-accent);
}
.crucible-studio-lane-key .crucible-studio-icon {
  inline-size: 12px;
  block-size: 12px;
  fill: currentColor;
}
.crucible-studio-keyeditor {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  padding: 0;
}
.crucible-studio-keyeditor input[type="number"] {
  flex: 1 1 0;
  min-inline-size: 0;
  inline-size: 0;
  min-block-size: 28px;
  font-family: var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
}
.crucible-studio-keyeditor input[hidden] { display: none; }
.crucible-studio-keyeditor select {
  flex: 2 1 0;
  min-inline-size: 0;
  min-block-size: 28px;
  font-size: 11.5px;
}
/* The key button of an Object panel row: an outline diamond, filled when the object has a key on that property here. */
.crucible-studio button.crucible-studio-key-toggle { margin-inline-start: auto; }
.crucible-studio button.crucible-studio-key-toggle[aria-pressed="true"] { color: var(--studio-accent); background: transparent; }
.crucible-studio-key-toggle[aria-pressed="true"] .crucible-studio-icon { fill: currentColor; }
.crucible-studio-properties [data-driven="true"] button.crucible-studio-key-toggle { opacity: 1; }
`;

registerStudioStyle(STUDIO_TIMELINE_ROWS_CSS);
