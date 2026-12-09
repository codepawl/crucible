// Scoped styles for the progressive Simulation, Physics, Cloth, Particles, Rigging & Shape Keys panel.
import { registerStudioStyle } from './studio-registry.js';

export const SIM_RIG_PANEL_CSS = `
.crucible-studio .crucible-studio-sim-rig-body { padding: var(--studio-space-12); }
.crucible-studio-sim-rig {
  display: grid;
  align-content: start;
  gap: var(--studio-space-12);
  grid-template-columns: minmax(0, 1fr);
}
.crucible-studio-sim-rig [hidden] { display: none; }
.crucible-studio-sim-rig-bar {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
}
.crucible-studio button.crucible-studio-sim-add {
  flex: 1;
  justify-content: space-between;
  min-block-size: 32px;
  padding: var(--studio-space-4) var(--studio-space-12);
  font-weight: 600;
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
}
.crucible-studio-sim-popover {
  position: fixed;
  inset: auto;
  z-index: 40;
  display: grid;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  border: 1px solid var(--studio-border);
  box-shadow: var(--studio-shadow);
  inline-size: min(350px, calc(100dvw - 24px));
  max-inline-size: calc(100dvw - 24px);
  max-block-size: calc(100dvh - 24px);
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--studio-muted) transparent;
  box-sizing: border-box;
}
.crucible-studio-sim-popover::-webkit-scrollbar { inline-size: 6px; }
.crucible-studio-sim-popover::-webkit-scrollbar-track { background: transparent; }
.crucible-studio-sim-popover::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: color-mix(in srgb, var(--studio-muted) 65%, transparent);
}
.crucible-studio-sim-popover[data-placement="above"] {
  order: -1;
}
.crucible-studio-sim-popover-group {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-sim-popover-title {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  font-family: var(--studio-font-heading);
  font-size: 11px;
  font-weight: 600;
  color: var(--studio-muted);
  padding-inline: var(--studio-space-4);
}
.crucible-studio-sim-group-icon,
.crucible-studio-sim-item-icon,
.crucible-studio-sim-card-icon {
  inline-size: 14px;
  block-size: 14px;
  color: var(--studio-muted);
}
.crucible-studio-sim-popover-items {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-sim-popover-items > button {
  inline-size: 100%;
  min-inline-size: 0;
  justify-content: flex-start;
  gap: var(--studio-space-4);
  text-align: start;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.25;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  font-size: 11.5px;
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
}
.crucible-studio .crucible-studio-sim-popover-items > button > span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.crucible-studio-sim-empty {
  margin: 0;
  padding: var(--studio-space-12);
  border: 1px dashed color-mix(in srgb, var(--studio-text) 28%, transparent);
  border-radius: var(--studio-radius-control);
  color: var(--studio-muted);
  font-size: 12px;
}
.crucible-studio-sim-cards {
  display: grid;
  gap: var(--studio-space-12);
}
.crucible-studio-sim-card {
  display: grid;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
}
.crucible-studio-sim-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-sim-card-title {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-inline-size: 0;
}
.crucible-studio-sim-field {
  display: grid;
  grid-template-columns: minmax(76px, auto) minmax(0, 1fr);
  align-items: center;
  gap: var(--studio-space-8);
  font-size: 11.5px;
}
.crucible-studio-sim-field-label {
  color: var(--studio-muted);
}
.crucible-studio-sim-field input,
.crucible-studio-sim-field select {
  min-block-size: 28px;
  min-inline-size: 0;
  font-size: 11.5px;
}
.crucible-studio-sim-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio-sim-actions > button {
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  font-size: 11.5px;
  border-radius: var(--studio-radius-control);
}
.crucible-studio-sim-sublist {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-sim-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  padding: var(--studio-space-4) var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  font-size: 11.5px;
}
.crucible-studio-sim-slider-row {
  display: grid;
  grid-template-columns: minmax(64px, auto) minmax(0, 1fr) 36px auto;
  align-items: center;
  gap: var(--studio-space-4);
  font-size: 11.5px;
}
.crucible-studio-sim-slider-row output {
  font-family: var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
  text-align: end;
}
`;

registerStudioStyle(SIM_RIG_PANEL_CSS);
