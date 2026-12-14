// Styles of the Animate timeline's controls bar, collapsible Motion & Constraints drawer, property rows and key editor
// (studio-timeline-panel.js, studio-timeline-rows.js) and of the key buttons on inspector rows (studio-property-key-buttons.js).
import { SCRUB_THUMB_WIDTH } from './studio-timeline-keys.js';
import { registerStudioStyle } from './studio-registry.js';

const STUDIO_TIMELINE_ROWS_CSS = `
.crucible-studio-timeline-dock :is(button, input, select):focus-visible {
  outline-offset: -2px;
}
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
  align-items: stretch;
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
  padding-inline: var(--studio-space-8);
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
}
/* The tint and the centre line span first tick to last tick, the same box as the ruler's. */
.crucible-studio-keylane::before,
.crucible-studio-keylane::after {
  content: "";
  position: absolute;
  inset-inline: var(--studio-timeline-lane-inset, 7px);
}
.crucible-studio-keylane::after {
  inset-block: 0;
  background: color-mix(in srgb, var(--studio-text) 4%, var(--studio-panel));
}
.crucible-studio-keylane::before {
  z-index: 1;
  inset-block-start: 50%;
  block-size: 1px;
  background: color-mix(in srgb, var(--studio-text) 14%, transparent);
}
/* The dock draws one playhead through the ruler and every lane. */
.crucible-studio-keyplayhead { display: none; }
.crucible-studio .crucible-studio-lane-key {
  position: absolute;
  z-index: 2;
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
/* Every key is an 11 px diamond; the selected key turns accent; a key on the playhead gets an accent ring. */
.crucible-studio-lane-key::before,
.crucible-studio-lane-key::after,
.crucible-studio-lane-key-merged {
  content: "";
  position: absolute;
  inset-block-start: 50%;
  inset-inline-start: 50%;
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.crucible-studio-lane-key::before,
.crucible-studio-lane-key-merged {
  inline-size: 11px;
  block-size: 11px;
  background: var(--studio-text);
  clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
}
.crucible-studio button.crucible-studio-lane-key[aria-pressed="true"]::before { background: var(--studio-accent); }
.crucible-studio button.crucible-studio-lane-key[data-on-playhead="true"]::after {
  inline-size: 17px;
  block-size: 17px;
  background: var(--studio-accent);
  clip-path: polygon(evenodd, 50% 0, 100% 50%, 50% 100%, 0 50%, 50% 11.8%, 88.2% 50%, 50% 88.2%, 11.8% 50%);
}
.crucible-studio button.crucible-studio-lane-key:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: -2px; border-radius: 4px; }
.crucible-studio-lane-key .crucible-studio-icon { display: none; }
.crucible-studio-lane-key-merged { z-index: 2; opacity: 0.45; }
.crucible-studio-keygroup .crucible-studio-keylane::after { background: color-mix(in srgb, var(--studio-text) 8%, var(--studio-panel)); }
.crucible-studio-keygroup .crucible-studio-keyrow-title {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  font-weight: 600;
  cursor: pointer;
}
.crucible-studio .crucible-studio-keygroup-name { flex: 1 1 auto; min-inline-size: 0; min-block-size: 0; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; display: block; justify-content: flex-start; text-align: start; white-space: nowrap; cursor: pointer; overflow: hidden; text-overflow: ellipsis; }
.crucible-studio .crucible-studio-keygroup-name:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: 2px; }
.crucible-studio-keygroup-count { flex: none; font-family: var(--studio-font-mono); font-size: 12px; font-weight: 500; color: var(--studio-muted); }
.crucible-studio .crucible-studio-keygroup-arrow {
  flex: none;
  inline-size: 24px;
  min-inline-size: 0;
  block-size: 24px;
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
.crucible-studio-keyrow[data-selected="true"] .crucible-studio-keylane::after {
  background: color-mix(in srgb, var(--studio-accent) 12%, var(--studio-panel));
}
.crucible-studio-keyrow:not(.crucible-studio-keygroup) .crucible-studio-keyrow-title { padding-inline-start: calc(var(--studio-space-8) + 24px + var(--studio-space-4) + var(--studio-space-12)); }
.crucible-studio-keyeditor {
  display: flex;
  align-items: center;
  gap: var(--studio-space-12);
  padding: 0;
}
.crucible-studio-keyfield { display: flex; align-items: center; gap: var(--studio-space-4); }
.crucible-studio-keyfield { flex: 1 1 0; min-inline-size: 0; }
.crucible-studio-keyfield-easing { flex: 2 1 0; }
.crucible-studio-keyfield[hidden] { display: none; }
.crucible-studio-keyfield .crucible-studio-timeline-label { flex: none; }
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
  flex: 1 1 0;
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
