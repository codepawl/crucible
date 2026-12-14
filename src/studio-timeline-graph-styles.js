// Styles of the Animate timeline's multi-curve graph view (studio-timeline-graph.js). Colours, spacing and radii come from the --studio tokens.
import { registerStudioStyle } from './studio-registry.js';

const STUDIO_TIMELINE_GRAPH_CSS = `
.crucible-studio-ruler-corner-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-timeline-graph-toggle {
  min-block-size: 24px;
  padding: 0 var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.crucible-studio .crucible-studio-timeline-graph-toggle[aria-pressed="true"] {
  border-color: var(--studio-accent);
  background: color-mix(in srgb, var(--studio-accent) 16%, transparent);
  color: var(--studio-accent);
  font-weight: 600;
}
.crucible-studio-timeline-dock[data-view-mode="graph"] .crucible-studio-timeline-content {
  display: flex;
  flex-direction: column;
  block-size: 100%;
}
.crucible-studio-graph-view {
  flex: 1 1 auto;
  display: grid;
  grid-template-columns: var(--studio-timeline-name-width, 220px) var(--studio-timeline-canvas-width, 1fr);
  min-block-size: 0;
  block-size: calc(100% - 32px);
  align-items: stretch;
  overflow: hidden;
}
.crucible-studio-graph-view[hidden] { display: none; }
.crucible-studio-graph-channels {
  position: sticky;
  inset-inline-start: 0;
  z-index: 7;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--studio-space-4) var(--studio-space-8);
  background: var(--studio-panel);
  min-inline-size: 0;
  overflow-y: auto;
}
.crucible-studio button.crucible-studio-graph-channel {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
  min-block-size: 24px;
  padding: 0 var(--studio-space-8);
  border: 1px solid transparent;
  border-radius: var(--studio-radius-control);
  background: transparent;
  color: var(--studio-text);
  font-size: 11.5px;
  text-align: start;
  cursor: pointer;
}
.crucible-studio button.crucible-studio-graph-channel:hover {
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
}
.crucible-studio button.crucible-studio-graph-channel[aria-pressed="false"] {
  opacity: 0.42;
}
.crucible-studio button.crucible-studio-graph-channel[data-selected="true"] {
  border-color: color-mix(in srgb, var(--studio-accent) 45%, transparent);
  background: color-mix(in srgb, var(--studio-accent) 12%, var(--studio-panel));
}
.crucible-studio button.crucible-studio-graph-channel[data-locked="true"] {
  color: var(--studio-muted);
}
.crucible-studio-graph-channel-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-graph-swatch {
  flex: none;
  inline-size: 10px;
  block-size: 3px;
  border-radius: 2px;
  background: var(--studio-accent);
}
.crucible-studio-graph-swatch[data-color="x"] { background: var(--studio-warning); }
.crucible-studio-graph-swatch[data-color="y"] { background: var(--studio-ok); }
.crucible-studio-graph-swatch[data-color="z"] { background: var(--studio-accent); }
.crucible-studio-graph-swatch[data-color="w"] { background: color-mix(in srgb, var(--studio-warning) 55%, var(--studio-accent)); }
.crucible-studio-graph-swatch[data-color="scalar"] { background: color-mix(in srgb, var(--studio-text) 78%, var(--studio-accent)); }
.crucible-studio-graph-swatch[data-color="alt"] { background: color-mix(in srgb, var(--studio-ok) 55%, var(--studio-accent)); }
.crucible-studio-graph-stage {
  position: relative;
  min-block-size: 0;
  block-size: 100%;
  background: color-mix(in srgb, var(--studio-text) 4%, var(--studio-panel));
  overflow: hidden;
}
.crucible-studio-graph-svg {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  touch-action: none;
  user-select: none;
}
.crucible-studio-graph-gridline {
  stroke: color-mix(in srgb, var(--studio-text) 12%, transparent);
  stroke-width: 1;
}
.crucible-studio-graph-zeroline {
  stroke: color-mix(in srgb, var(--studio-text) 24%, transparent);
  stroke-width: 1;
}
.crucible-studio-graph-axis-label {
  fill: var(--studio-muted);
  font-family: var(--studio-font-mono);
  font-size: 10px;
  pointer-events: none;
}
.crucible-studio-graph-curve {
  fill: none;
  stroke: var(--studio-accent);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.crucible-studio-graph-curve[data-color="x"] { stroke: var(--studio-warning); }
.crucible-studio-graph-curve[data-color="y"] { stroke: var(--studio-ok); }
.crucible-studio-graph-curve[data-color="z"] { stroke: var(--studio-accent); }
.crucible-studio-graph-curve[data-color="w"] { stroke: color-mix(in srgb, var(--studio-warning) 55%, var(--studio-accent)); }
.crucible-studio-graph-curve[data-color="scalar"] { stroke: color-mix(in srgb, var(--studio-text) 78%, var(--studio-accent)); }
.crucible-studio-graph-curve[data-color="alt"] { stroke: color-mix(in srgb, var(--studio-ok) 55%, var(--studio-accent)); }
.crucible-studio-graph-curve[data-dimmed="true"] { opacity: 0.45; }
.crucible-studio-graph-curve[data-selected="true"] { stroke-width: 2.5; opacity: 1; }
.crucible-studio-graph-curve[data-muted="true"] { stroke-dasharray: 4 3; opacity: 0.45; }
.crucible-studio-graph-key {
  fill: var(--studio-panel);
  stroke: var(--studio-text);
  stroke-width: 2;
  cursor: grab;
}
.crucible-studio-graph-key[data-color="x"] { stroke: var(--studio-warning); }
.crucible-studio-graph-key[data-color="y"] { stroke: var(--studio-ok); }
.crucible-studio-graph-key[data-color="z"] { stroke: var(--studio-accent); }
.crucible-studio-graph-key[data-color="w"] { stroke: color-mix(in srgb, var(--studio-warning) 55%, var(--studio-accent)); }
.crucible-studio-graph-key[data-color="scalar"] { stroke: color-mix(in srgb, var(--studio-text) 78%, var(--studio-accent)); }
.crucible-studio-graph-key[data-color="alt"] { stroke: color-mix(in srgb, var(--studio-ok) 55%, var(--studio-accent)); }
.crucible-studio-graph-key[data-selected="true"] {
  fill: var(--studio-accent);
  stroke: var(--studio-text);
}
.crucible-studio-graph-key:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: 2px;
}
.crucible-studio-graph-handle-line {
  stroke: color-mix(in srgb, var(--studio-text) 58%, transparent);
  stroke-width: 1.25;
  stroke-dasharray: 3 2;
  pointer-events: none;
}
.crucible-studio-graph-handle {
  fill: var(--studio-panel);
  stroke: var(--studio-accent);
  stroke-width: 1.75;
  cursor: grab;
}
.crucible-studio-graph-handle[data-dragging="true"] {
  fill: var(--studio-accent);
  cursor: grabbing;
}
.crucible-studio-graph-bar {
  flex: none;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--studio-space-8);
  padding: 0 var(--studio-space-8) var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-graph-bar[hidden] { display: none; }
.crucible-studio-graph-selection-name {
  flex: 0 1 auto;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--studio-text);
}
.crucible-studio-graph-bar .crucible-studio-keyfield {
  flex: 1 1 0;
  min-inline-size: 0;
}
.crucible-studio-graph-bar input[type="number"],
.crucible-studio-graph-bar select {
  flex: 1 1 0;
  min-inline-size: 0;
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
.crucible-studio-graph-bar select {
  font-family: inherit;
}
`;

registerStudioStyle(STUDIO_TIMELINE_GRAPH_CSS);
