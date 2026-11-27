// Styles of the stack tab (studio-modifier-panel.js). Spacing uses the Studio scale: a card has the same padding on all four
// sides, the gap inside a card is smaller than the gap between cards, and the gap between the bar and the list is the larger step.
export const MODIFIER_CSS = `
.crucible-studio .crucible-studio-modifier-body { padding: var(--studio-space-12); }
.crucible-studio-modifiers,
.crucible-studio-modifier-list,
.crucible-studio-modifier {
  grid-template-columns: minmax(0, 1fr);
}
.crucible-studio-modifiers {
  display: grid;
  align-content: start;
  gap: var(--studio-space-12);
}
.crucible-studio-modifiers [hidden],
.crucible-studio-modifiers .crucible-studio-modifier-menu[hidden] { display: none; }
.crucible-studio-modifier-bar {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
}
.crucible-studio-modifier-bar { flex-wrap: wrap; }
.crucible-studio button.crucible-studio-modifier-add {
  flex: 1;
  justify-content: flex-start;
  min-inline-size: 0;
  font-weight: 600;
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
}
.crucible-studio-modifier-add > span { flex: 1; text-align: start; }
.crucible-studio-modifier-add[aria-expanded="true"] > .crucible-studio-icon:last-child { transform: rotate(180deg); }
.crucible-studio-modifier-menu.crucible-studio-modifier-add-menu {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  flex-basis: 100%;
  gap: var(--studio-space-12);
  padding: var(--studio-space-8);
  border-radius: 8px;
  background: var(--studio-surface);
}
/* A group of the Add Modifier menu: its name, then its rows, as many to a line as the panel width fits whole (one in the
   narrow column, more when it is dragged wider). Groups sit further apart than the rows inside one. */
.crucible-studio-modifier-group {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  gap: var(--studio-space-4);
}
.crucible-studio-modifier-group-title {
  grid-column: 1 / -1;
  padding: 0 8px;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-modifier-group > button { justify-content: flex-start; min-block-size: 28px; padding: 4px 8px; min-inline-size: 0; }
.crucible-studio-modifier-group > button > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* An empty slot wears a dashed border on a quiet surface, with equal padding on all four sides. */
.crucible-studio-modifier-empty {
  margin: 0;
  padding: var(--studio-space-12);
  border: 1px dashed color-mix(in srgb, var(--studio-text) 30%, transparent);
  border-radius: 8px;
  color: var(--studio-muted);
}
.crucible-studio-material-body {
  display: grid;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-material-body .crucible-studio-panel-controls { gap: var(--studio-space-8); }
.crucible-studio-modifier-list {
  display: grid;
  gap: var(--studio-space-12);
}
.crucible-studio-modifier {
  display: grid;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: 8px;
  background: var(--studio-surface);
}
/* Rows sit 8px apart, as far as the gap inside a row, so the audit reads them as groups; values end on the 24px step. */
.crucible-studio-modifier .crucible-studio-property-rows { gap: var(--studio-space-8); }
.crucible-studio-modifier .crucible-studio-prop { --studio-number-inset: var(--studio-space-24); }
.crucible-studio-modifier[data-enabled="false"] .crucible-studio-modifier-title,
.crucible-studio-modifier[data-enabled="false"] .crucible-studio-property-rows { opacity: 0.5; }
.crucible-studio-modifier-menu {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio-modifier-menu > button { justify-content: flex-start; min-block-size: 28px; padding: 4px 8px; }
.crucible-studio-modifier-head {
  min-inline-size: 0;
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio button.crucible-studio-modifier-title {
  flex: 1;
  justify-content: flex-start;
  min-inline-size: 0;
  padding: 0;
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-modifier-title > span { overflow: hidden; text-overflow: ellipsis; }
.crucible-studio-modifier-title .crucible-studio-icon:first-child { transition: transform var(--studio-motion-quick) var(--studio-ease-out); }
.crucible-studio-modifier[data-open="true"] .crucible-studio-modifier-title .crucible-studio-icon:first-child { transform: rotate(90deg); }
.crucible-studio button.crucible-studio-modifier-grip { cursor: grab; color: var(--studio-text); }
.crucible-studio-modifier-grip .crucible-studio-icon { inline-size: 20px; block-size: 20px; stroke-width: 2.6; }
.crucible-studio-modifier-head button[aria-haspopup] .crucible-studio-icon { stroke-width: 3.2; }
/* The off switch is the state people look for, so its outline and knob are stronger than the other switches of Studio. */
.crucible-studio button.crucible-studio-modifier-switch { border-color: color-mix(in srgb, var(--studio-text) 80%, transparent); }
.crucible-studio-modifier-switch .crucible-studio-switch-knob { background: color-mix(in srgb, var(--studio-text) 90%, transparent); }
.crucible-studio-modifier[data-drop] { background: color-mix(in srgb, var(--studio-accent) 18%, var(--studio-surface)); }
@media (pointer: fine) {
  .crucible-studio .crucible-studio-modifier-head button[data-icon] {
    inline-size: 24px;
    min-inline-size: 24px;
    min-block-size: 24px;
  }
  .crucible-studio .crucible-studio-modifier-head button.crucible-studio-modifier-grip { inline-size: 20px; min-inline-size: 20px; }
}
`;
