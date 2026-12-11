// Styles of the Animate timeline's controls bar, collapsible Motion & Constraints drawer, property rows and key editor
// (studio-timeline-panel.js, studio-timeline-rows.js) and of the key buttons on inspector rows (studio-property-key-buttons.js).
import { SCRUB_THUMB_WIDTH } from './studio-timeline-keys.js';
import { registerStudioStyle } from './studio-registry.js';

const STUDIO_TIMELINE_ROWS_CSS = `
.crucible-studio-timeline-controls,
.crucible-studio-motion-drawer,
.crucible-studio-keyrows,
.crucible-studio-keyeditor {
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
/* The name column and the lane are as wide as the ruler's, so a key at a time lies under that time's tick. */
.crucible-studio-keyrow {
  display: grid;
  grid-template-columns: var(--studio-timeline-name-width, 220px) var(--studio-timeline-canvas-width, 1fr);
  align-items: center;
  min-block-size: 28px;
}
.crucible-studio-keyrow-title {
  position: sticky;
  inset-inline-start: 0;
  z-index: 7;
  padding-inline: var(--studio-space-12);
  background: var(--studio-panel);
  font-size: 12px;
  line-height: 28px;
  color: var(--studio-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-keylane {
  position: relative;
  block-size: 28px;
  background: color-mix(in srgb, var(--studio-text) 4%, var(--studio-panel));
}
.crucible-studio-keylane::before {
  content: "";
  position: absolute;
  inset-inline: 0;
  inset-block-start: 50%;
  block-size: 1px;
  background: color-mix(in srgb, var(--studio-text) 14%, transparent);
}
/* The dock draws one playhead through the ruler and every lane. */
.crucible-studio-keyplayhead { display: none; }
.crucible-studio .crucible-studio-lane-key {
  position: absolute;
  inset-block-start: 50%;
  transform: translate(-50%, -50%);
  min-inline-size: 0;
  min-block-size: 0;
  inline-size: 20px;
  block-size: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--studio-text);
  touch-action: none;
}
/* A key on the playhead gets a square halo; the selected key turns to the accent colour and grows. */
.crucible-studio button.crucible-studio-lane-key[data-on-playhead="true"] {
  background: color-mix(in srgb, var(--studio-accent) 26%, transparent);
  border-radius: 4px;
}
.crucible-studio button.crucible-studio-lane-key[aria-pressed="true"] {
  color: var(--studio-accent);
}
.crucible-studio button.crucible-studio-lane-key[aria-pressed="true"] .crucible-studio-icon {
  transform: scale(1.25);
}
.crucible-studio-lane-key .crucible-studio-icon {
  inline-size: 11px;
  block-size: 11px;
  fill: currentColor;
  stroke: var(--studio-panel);
  stroke-width: 0.6px;
}
.crucible-studio-lane-key-merged {
  position: absolute;
  inset-block-start: 50%;
  inline-size: 8px;
  block-size: 8px;
  background: var(--studio-text);
  transform: translate(-50%, -50%) rotate(45deg);
  opacity: 0.75;
}
.crucible-studio-keygroup .crucible-studio-keylane { background: color-mix(in srgb, var(--studio-text) 8%, var(--studio-panel)); }
.crucible-studio-keygroup .crucible-studio-keyrow-title {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  font-weight: 600;
  cursor: pointer;
}
.crucible-studio-keygroup-name { flex: 1 1 auto; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; }
.crucible-studio-keygroup-count { flex: none; font-family: var(--studio-font-mono); font-size: 12px; font-weight: 500; color: var(--studio-muted); }
.crucible-studio .crucible-studio-keygroup-arrow {
  flex: none;
  inline-size: 20px;
  min-inline-size: 0;
  block-size: 20px;
  min-block-size: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--studio-muted);
  cursor: pointer;
}
.crucible-studio-keygroup-arrow::before {
  content: "";
  display: block;
  inline-size: 6px;
  block-size: 6px;
  margin: auto;
  border-inline-end: 2px solid currentColor;
  border-block-end: 2px solid currentColor;
  transform: translateY(-1px) rotate(45deg);
}
.crucible-studio-keygroup-arrow[aria-expanded="false"]::before { transform: rotate(-45deg); }
.crucible-studio-keyrow[data-selected="true"] .crucible-studio-keyrow-title,
.crucible-studio-keyrow[data-selected="true"] .crucible-studio-keylane {
  background: color-mix(in srgb, var(--studio-accent) 12%, var(--studio-panel));
}
.crucible-studio-keyrow:not(.crucible-studio-keygroup) .crucible-studio-keyrow-title { padding-inline-start: var(--studio-space-32, 36px); }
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
