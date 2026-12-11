// The Properties card's tab strip, panels, fields, selects, sliders and vector rows (#3702), composed into STUDIO_CSS where they sat.
export const STUDIO_PROPERTY_PANELS_CSS = `/* The Properties card: a column of tab icons down its whole left edge, the title and the open tab's panel beside it.
   The scene-wide tabs come first; a gap sets the tabs of the selected object apart from them. */
.crucible-studio-inspector {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
}
.crucible-studio-inspector > .crucible-studio-dock-head { grid-column: 2; grid-row: 1; }
.crucible-studio-inspector > :not(.crucible-studio-dock-head):not(.crucible-studio-inspector-body) { grid-column: 1 / -1; }
.crucible-studio-inspector-body { display: contents; }
.crucible-studio-inspector-body > .crucible-studio-tablist { grid-column: 1; grid-row: 1 / -1; }
.crucible-studio-inspector-body > .crucible-studio-panels { grid-column: 2; grid-row: 2; }
.crucible-studio-tablist {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: var(--studio-rail-gap, 8px);
  padding: var(--studio-space-8) var(--studio-space-4);
  background: color-mix(in srgb, var(--studio-text) 4%, transparent);
  /* On a short window the tabs outgrow the card: the strip scrolls instead of spilling past its foot (#3762). */
  min-block-size: 0;
  overflow-y: auto;
  scrollbar-width: none;
}
.crucible-studio-tablist button[data-scope="scene"] + button[data-scope="object"] {
  margin-block-start: 16px;
}
.crucible-studio-tablist[hidden],
.crucible-studio .crucible-studio-tablist button[hidden] {
  display: none;
}
/* Visible Tabs (studio-visible-tabs.js): a small down-arrow at the foot of the strip. */
.crucible-studio .crucible-studio-tablist > button.crucible-studio-tablist-more {
  margin-block-start: auto;
  align-self: center;
  inline-size: 24px;
  min-inline-size: 24px;
  block-size: 24px;
  min-block-size: 24px;
  padding: 0;
  color: var(--studio-muted);
}
.crucible-studio-tablist-more .crucible-studio-icon { inline-size: 15px; block-size: 15px; }
.crucible-studio-visible-tabs-title { margin: 0; padding: 4px 8px; color: var(--studio-muted); font-weight: 600; }
/* The two side columns of the top bar share the spare room evenly, which centres the tabs on the window; when the menus
   need more than their half, the tabs give way instead of sliding under them. Below the compact width only the open
   tab keeps its name. */
.crucible-studio[data-compact="true"] .crucible-studio-workspaces button[aria-selected="false"] .crucible-studio-workspace-label {
  display: none;
}
.crucible-studio[data-compact="true"] .crucible-studio-workspaces button[aria-selected="false"] {
  padding-inline: 8px;
}
.crucible-studio-workspaces .crucible-studio-icon {
  inline-size: 15px;
  block-size: 15px;
}
.crucible-studio-workspaces button {
  position: relative;
  padding-inline: 12px;
  font-family: var(--studio-font-heading);
  font-weight: 600;
  font-size: 13px;
  color: var(--studio-muted);
}
.crucible-studio-workspaces button[aria-selected="true"] {
  color: var(--studio-text);
}
.crucible-studio-tablist button,
.crucible-studio-workspaces button {
  border-radius: var(--studio-radius-control, 8px);
  color: var(--studio-muted);
}
.crucible-studio-tablist button {
  position: relative;
  flex: 0 0 auto;
  inline-size: var(--studio-rail-btn, 28px);
  min-inline-size: var(--studio-rail-btn, 28px);
  block-size: var(--studio-rail-btn, 28px);
  min-block-size: var(--studio-rail-btn, 28px);
  padding: 0;
}
.crucible-studio-tablist button[aria-selected="true"] {
  color: var(--studio-text);
  background: var(--studio-tab-active, color-mix(in srgb, var(--studio-text) 12%, transparent));
}
.crucible-studio .crucible-studio-tablist > button:focus-visible {
  outline-offset: -2px;
}
@media (hover: hover) {
  .crucible-studio-tablist button:not([aria-selected="true"]):hover,
  .crucible-studio-workspaces button:not([aria-selected="true"]):hover {
    color: var(--studio-text);
    background: var(--studio-tab-hover, color-mix(in srgb, var(--studio-text) 8%, transparent));
  }
}
/* The panels scroll down only: every row fits the width, so nothing waits behind a sideways scroll. */
.crucible-studio-panels {
  flex: 1 1 auto;
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-gutter: stable;
  /* A control the browser scrolls into view on focus stops short of the edge, so its focus ring shows whole. */
  scroll-padding-block: 4px;
}
.crucible-studio-panel-body {
  display: grid;
  /* One column exactly as wide as the panel, so no row can push it wider than what shows. */
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding: 8px 12px 16px;
}
.crucible-studio-name-row {
  /* The name takes its own line at the full width of the card; the buttons share the line below it. */
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.crucible-studio-name-row input {
  text-overflow: ellipsis;
  font-family: var(--studio-font-heading);
  font-weight: 600;
}
.crucible-studio-name-actions {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
}
.crucible-studio .crucible-studio-name-actions button[data-icon] { inline-size: auto; }
.crucible-studio-field {
  display: grid;
  gap: 4px;
}
/* Without this the grid above wins over the hidden attribute and the Face material row shows outside edit mode. */
.crucible-studio-field[hidden] { display: none; }
.crucible-studio-field-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--studio-space-4);
  font-size: 11.5px;
  color: var(--studio-muted);
}
.crucible-studio-field output {
  font-variant-numeric: tabular-nums;
  color: var(--studio-text);
}
.crucible-studio-vector {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
.crucible-studio-vector label {
  display: grid;
  gap: 4px;
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-axis-scrub {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: ew-resize;
  font-weight: 600;
}
.crucible-studio input[type="number"],
.crucible-studio input[type="text"],
.crucible-studio input[type="search"],
.crucible-studio select,
.crucible-studio textarea {
  width: 100%;
  min-block-size: 30px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 7%, transparent);
  color: var(--studio-text);
  font-variant-numeric: tabular-nums;
}
/* A field's ring sits on its own edge, one pixel thin, so the field itself lights up instead of gaining a frame around it. */
.crucible-studio :is(input:not([type="checkbox"], [type="radio"], [type="range"]), select, textarea):focus-visible {
  outline-width: 1px;
  outline-offset: -1px;
}
.crucible-studio select {
  appearance: none;
  align-items: center;
  padding-inline-end: 24px;
  background-image:
    linear-gradient(45deg, transparent 50%, var(--studio-muted) 50%),
    linear-gradient(135deg, var(--studio-muted) 50%, transparent 50%);
  background-position: calc(100% - 15px) 13px, calc(100% - 10px) 13px;
  background-size: 5px 5px;
  background-repeat: no-repeat;
}
/* The list a choice opens is drawn by Studio too (a customizable select), like its menus: a rounded card on the panel colour with
   28px rows, the row under the pointer tinted and a tick at the end of the chosen one. The field keeps its own arrow. */
.crucible-studio select,
.crucible-studio select::picker(select) { appearance: base-select; }
.crucible-studio select::picker-icon { display: none; }
.crucible-studio select::picker(select) {
  margin-block: 4px;
  padding: 4px;
  border: 1px solid var(--studio-border);
  border-radius: 10px;
  background: var(--studio-panel);
  color: var(--studio-text);
  box-shadow: var(--studio-shadow);
  opacity: 1;
  transition: opacity var(--studio-motion-fade) var(--studio-ease-out), overlay var(--studio-motion-fade) var(--studio-ease-out) allow-discrete, display var(--studio-motion-fade) var(--studio-ease-out) allow-discrete;
}
@starting-style {
  .crucible-studio select:open::picker(select) { opacity: 0; }
}
.crucible-studio select option {
  display: flex;
  align-items: center;
  gap: 8px;
  min-block-size: 28px;
  padding: 4px 8px;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-text);
  font-size: 12px;
  text-align: start;
  cursor: pointer;
}
.crucible-studio select option::checkmark {
  order: 1;
  margin-inline-start: auto;
  color: var(--studio-muted);
}
.crucible-studio select option:is(:hover, :focus-visible) {
  outline: none;
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
}
.crucible-studio select option:checked { font-weight: 600; }
.crucible-studio select option:disabled { color: var(--studio-muted); cursor: default; }
@media (prefers-reduced-motion: reduce) {
  .crucible-studio select::picker(select) { transition: none; }
}
/* Every slider is drawn by Studio, not the browser: a slim rounded track filled up to a ring thumb. The fill reads
   --studio-range-progress (0 to 1), which studio-range-slider.js keeps in step with the value, and its edge sits at
   the thumb's centre, which travels half a thumb in from each end. The timeline scrub and the hue strip keep their own look. */
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input)) {
  --studio-range-progress: 0;
  --studio-range-thumb: 14px;
  --studio-range-edge: calc(var(--studio-range-thumb) / 2 + (100% - var(--studio-range-thumb)) * var(--studio-range-progress));
  inline-size: 100%;
  block-size: 20px;
  margin: 0;
  padding: 0;
  appearance: none;
  background: transparent;
  border-radius: 999px;
  cursor: pointer;
}
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input))::-webkit-slider-runnable-track {
  block-size: 4px;
  border-radius: 999px;
  background: linear-gradient(to right, var(--studio-text) var(--studio-range-edge), color-mix(in srgb, var(--studio-text) 14%, transparent) var(--studio-range-edge));
}
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input))::-moz-range-track {
  block-size: 4px;
  border-radius: 999px;
  background: linear-gradient(to right, var(--studio-text) var(--studio-range-edge), color-mix(in srgb, var(--studio-text) 14%, transparent) var(--studio-range-edge));
}
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input))::-webkit-slider-thumb {
  appearance: none;
  inline-size: var(--studio-range-thumb);
  block-size: var(--studio-range-thumb);
  margin-block-start: calc((4px - var(--studio-range-thumb)) / 2);
  border: 2px solid var(--studio-text);
  border-radius: 50%;
  background: var(--studio-panel);
  transition: box-shadow var(--studio-motion-quick) var(--studio-ease-out), transform var(--studio-motion-quick) var(--studio-ease-out);
}
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input))::-moz-range-thumb {
  box-sizing: border-box;
  inline-size: var(--studio-range-thumb);
  block-size: var(--studio-range-thumb);
  border: 2px solid var(--studio-text);
  border-radius: 50%;
  background: var(--studio-panel);
  transition: box-shadow var(--studio-motion-quick) var(--studio-ease-out), transform var(--studio-motion-quick) var(--studio-ease-out);
}
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input)):hover:not(:disabled)::-webkit-slider-thumb { box-shadow: 0 0 0 4px color-mix(in srgb, var(--studio-text) 12%, transparent); }
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input)):hover:not(:disabled)::-moz-range-thumb { box-shadow: 0 0 0 4px color-mix(in srgb, var(--studio-text) 12%, transparent); }
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input)):active:not(:disabled)::-webkit-slider-thumb { transform: scale(1.15); }
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input)):active:not(:disabled)::-moz-range-thumb { transform: scale(1.15); }
.crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input)):disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
@media (prefers-reduced-motion: reduce) {
  .crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input))::-webkit-slider-thumb { transition: none; }
  .crucible-studio :where(input[type="range"]:not(.crucible-studio-picker-hue, .crucible-studio-track input))::-moz-range-thumb { transition: none; }
}
.crucible-studio-field:has(> input[type="color"]) {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.crucible-studio input[type="color"] {
  width: 44px;
  height: 28px;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
}
.crucible-studio-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.crucible-studio-chips button,
.crucible-studio-panel-body > button,
.crucible-studio-bookmark-row button,
.crucible-studio-viewcube button {
  background: color-mix(in srgb, var(--studio-text) 6%, transparent);
}
.crucible-studio-chips button[aria-pressed="true"],
.crucible-studio-viewcube button[aria-pressed="true"] {
  background: var(--studio-text);
  color: var(--studio-bg);
}
.crucible-studio button.crucible-studio-mini-btn {
  min-inline-size: 24px;
  min-block-size: 24px;
  inline-size: 24px;
  color: var(--studio-muted);
}
.crucible-studio button.crucible-studio-mini-btn:focus-visible { outline-offset: -2px; }
.crucible-studio button.crucible-studio-mini-btn[aria-pressed="true"] { color: var(--studio-text); }
.crucible-studio-mini-btn .crucible-studio-icon {
  inline-size: 14px;
  block-size: 14px;
}
.crucible-studio-viewcube {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.crucible-studio-viewcube-row {
  flex: 1 1 140px;
  min-inline-size: 0;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
}
.crucible-studio-viewcube > button {
  flex: 0 1 auto;
}
.crucible-studio-viewcube button {
  min-inline-size: 0;
  min-block-size: 26px;
  padding: 2px 5px;
  font-size: 11px;
}
/* The property panels: one line per property, the label on the left and the control in a value column on the right. */
.crucible-studio-panel-rows {
  gap: 0;
  padding-block-end: 8px;
}
.crucible-studio-panel-rows > .crucible-studio-field { margin-block-start: 10px; }
.crucible-studio-properties {
  display: grid;
}
/* One uniform gap above every group title lives on the group, so the title can stick to the very top of the scroll area. */
.crucible-studio-property-section {
  display: grid;
  align-content: start;
  padding-block-start: 12px;
}
.crucible-studio button.crucible-studio-property-title {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
  display: grid;
  grid-template-columns: 14px 14px minmax(0, 1fr);
  justify-content: stretch;
  justify-items: start;
  align-items: center;
  column-gap: 4px;
  /* The title reaches 6px past the rows on each side and pads back in, so its text stays in line with theirs and its hover
     and focus shapes have room round the chevron; 4px below keeps the first row off it. */
  inline-size: calc(100% + 12px);
  min-inline-size: 0;
  min-block-size: 28px;
  margin: 0 -6px 4px;
  padding: 0 6px;
  border: 0;
  border-radius: 0;
  background: var(--studio-panel);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
  color: var(--studio-text);
  text-align: start;
  cursor: pointer;
  container-type: scroll-state;
}
/* While a title is pinned to the top, the rows scrolling under it dissolve over 16px instead of being sliced; the title itself stays opaque. */
.crucible-studio button.crucible-studio-property-title::after {
  content: "";
  position: absolute;
  inset-inline: 0;
  inset-block-start: 100%;
  block-size: 16px;
  background: linear-gradient(to bottom, var(--studio-panel) 35%, transparent);
  opacity: 0;
  pointer-events: none;
}
@container scroll-state(stuck: top) {
  .crucible-studio button.crucible-studio-property-title::after { opacity: 1; }
}
/* The title stays square and opaque so rows scrolling under a pinned title never show at its corners; the hover tint and the
   focus ring are a rounded shape inside it, under the chevron, icon and name. */
.crucible-studio button.crucible-studio-property-title::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: 8px;
  pointer-events: none;
}
.crucible-studio button.crucible-studio-property-title:focus-visible { outline: none; }
.crucible-studio button.crucible-studio-property-title:focus-visible::before {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}
@media (hover: hover) {
  .crucible-studio button.crucible-studio-property-title:not([aria-disabled="true"]):not([aria-pressed="true"]):hover::before {
    background: color-mix(in srgb, var(--studio-text) 6%, transparent);
  }
}
.crucible-studio-property-title .crucible-studio-icon {
  inline-size: 14px;
  block-size: 14px;
}
.crucible-studio-property-title .crucible-studio-section-icon { color: var(--studio-icon); stroke-width: 2; }
.crucible-studio-property-title .crucible-studio-chevron {
  transition: transform var(--studio-motion-quick) var(--studio-ease-out);
}
@media (prefers-reduced-motion: reduce) {
  .crucible-studio-property-title .crucible-studio-chevron { transition: none; }
}
.crucible-studio-property-section[data-open="true"] .crucible-studio-property-title .crucible-studio-chevron { transform: rotate(90deg); }
/* A closed group is only its title, and closed groups in a run stack close like a list. An open group keeps 8px under
   its rows, so the next title still sits 12px clear of them; the first group shown keeps its 12px under the card head. */
.crucible-studio-property-section[data-open="false"] { padding-block-start: 4px; }
.crucible-studio-property-section[data-open="false"] .crucible-studio-property-title { margin-block-end: 0; }
.crucible-studio-property-section:not([data-open="false"]) { padding-block-end: 8px; }
.crucible-studio-panel-body > .crucible-studio-properties:first-child > .crucible-studio-property-section:first-child { padding-block-start: 12px; }
.crucible-studio-property-rows {
  display: grid;
  gap: 4px;
  padding-block-end: 2px;
}
.crucible-studio-property-subgroup {
  display: grid;
  gap: var(--studio-space-4);
  margin-block-start: var(--studio-space-4);
  padding: var(--studio-space-4) var(--studio-space-8);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio button.crucible-studio-property-subgroup-title {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  font-family: var(--studio-font-heading);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--studio-text);
  text-align: start;
  cursor: pointer;
}
.crucible-studio-property-subgroup-title .crucible-studio-chevron {
  inline-size: 14px;
  block-size: 14px;
  transition: transform var(--studio-motion-quick) var(--studio-ease-out);
}
.crucible-studio-property-subgroup[data-open="true"] .crucible-studio-property-subgroup-title .crucible-studio-chevron {
  transform: rotate(90deg);
}
.crucible-studio-property-subgroup-rows {
  display: grid;
  gap: var(--studio-space-4);
  padding-block-end: var(--studio-space-4);
}
.crucible-studio-property-subgroup-rows[hidden] { display: none; }
.crucible-studio-properties[hidden], .crucible-studio-properties [hidden] { display: none; }
/* One value column: numbers end at the same edge with or without a unit, and the unit sits in a fixed slot after them. */
.crucible-studio-prop {
  --studio-unit-slot: 20px;
  --studio-value-edge: 8px;
  --studio-number-inset: calc(var(--studio-value-edge) + var(--studio-unit-slot) + 2px);
  display: grid;
  /* A label is never cut: its column grows to the label when 45% is too narrow, and the head keeps a gap before the control. */
  grid-template-columns: minmax(min-content, 45%) minmax(0, 1fr);
  column-gap: 8px;
  align-items: center;
  min-block-size: 28px;
}
.crucible-studio-prop-head {
  grid-column: 1;
  grid-row: 1;
  display: flex;
  align-items: center;
  gap: 4px;
  min-inline-size: 0;
  padding-inline-end: 8px;
  font-size: 11.5px;
  color: var(--studio-muted);
}
.crucible-studio-prop-label {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-prop > :is(input, select, button, svg) { min-inline-size: 0; }
.crucible-studio-prop > input:is([type="number"], [type="text"], [data-length="true"]),
.crucible-studio-prop > select,
.crucible-studio-prop > input[type="color"],
.crucible-studio-prop > .crucible-studio-switch,
.crucible-studio-prop > .crucible-studio-sun-control,
.crucible-studio-prop-unit { grid-column: 2; grid-row: 1; }
.crucible-studio-prop > input:is([type="number"], [type="text"], [data-length="true"]),
.crucible-studio-prop > select {
  min-block-size: 28px;
  padding-block: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.crucible-studio-prop > input:is([type="number"], [data-length="true"]) {
  padding-inline-end: var(--studio-number-inset);
  text-align: end;
  appearance: textfield;
}
.crucible-studio-prop > input[type="number"]::-webkit-inner-spin-button,
.crucible-studio-prop > input[type="number"]::-webkit-outer-spin-button { appearance: none; }
/* A choice reads like a number: its text ends at the digits' edge and the arrow sits in the unit slot. */
.crucible-studio-prop > select {
  padding-inline-end: var(--studio-number-inset);
  text-align: end;
  text-align-last: end;
  justify-content: flex-end;
  background-position: calc(100% - 15px) 12px, calc(100% - 10px) 12px;
}
.crucible-studio-prop-unit {
  justify-self: end;
  inline-size: var(--studio-unit-slot);
  margin-inline-end: var(--studio-value-edge);
  font-size: 11px;
  text-align: start;
  color: var(--studio-muted);
  pointer-events: none;
}
/* A colour is a field like the number fields: same height, radius and soft fill, with its swatch ending at the digits' edge. */
.crucible-studio-prop > input[type="color"] {
  inline-size: 100%;
  block-size: 28px;
  padding: 4px var(--studio-number-inset) 4px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 7%, transparent);
}
.crucible-studio-prop > input[type="color"]::-webkit-color-swatch-wrapper { padding: 0; }
.crucible-studio-prop > input[type="color"]::-webkit-color-swatch {
  flex: none;
  inline-size: 44px;
  margin-inline-start: auto;
  /* An edge in the muted text colour, so a near-white colour still shows on the soft field (3:1 in both themes). */
  border: 1px solid var(--studio-muted);
  border-radius: 5px;
}
/* A row whose condition fails (the f-stop while depth of field is off) stays readable but dimmed. */
.crucible-studio-prop[data-dimmed="true"] > :not(.crucible-studio-prop-head) { opacity: 0.55; }
/* A property slider is a field like the number fields (same height, radius and soft fill) that fills from the left up to
   its value, with a full-height line as the handle at the fill's edge and the value and unit written inside, where a number field has them. */
.crucible-studio-prop > input[type="range"] {
  --studio-range-thumb: 2px;
  grid-column: 2;
  grid-row: 1;
  block-size: 28px;
  border-radius: 8px;
  overflow: hidden;
  background:
    linear-gradient(to right, color-mix(in srgb, var(--studio-text) 42%, transparent) var(--studio-range-edge), transparent var(--studio-range-edge)) 0 100% / 100% 2px no-repeat,
    color-mix(in srgb, var(--studio-text) 7%, transparent);
  cursor: ew-resize;
}
.crucible-studio-prop > input[type="range"]:hover:not(:disabled) {
  background:
    linear-gradient(to right, color-mix(in srgb, var(--studio-text) 56%, transparent) var(--studio-range-edge), transparent var(--studio-range-edge)) 0 100% / 100% 2px no-repeat,
    color-mix(in srgb, var(--studio-text) 10%, transparent);
}
.crucible-studio-prop > input[type="range"]::-webkit-slider-runnable-track {
  block-size: 28px;
  background: none;
}
.crucible-studio-prop > input[type="range"]::-moz-range-track {
  block-size: 28px;
  background: none;
}
.crucible-studio-prop > input[type="range"]::-webkit-slider-thumb {
  inline-size: var(--studio-range-thumb);
  block-size: 3px;
  margin-block-start: 25px;
  border: 0;
  border-radius: 0;
  background: color-mix(in srgb, var(--studio-text) 45%, transparent);
}
.crucible-studio-prop > input[type="range"]::-moz-range-thumb {
  inline-size: var(--studio-range-thumb);
  block-size: 3px;
  margin-block-start: 25px;
  border: 0;
  border-radius: 0;
  background: color-mix(in srgb, var(--studio-text) 45%, transparent);
}
.crucible-studio-prop > input[type="range"]:is(:hover, :active, :focus-visible):not(:disabled)::-webkit-slider-thumb { background: var(--studio-text); box-shadow: none; transform: none; }
.crucible-studio-prop > input[type="range"]:is(:hover, :active, :focus-visible):not(:disabled)::-moz-range-thumb { background: var(--studio-text); box-shadow: none; transform: none; }
/* Like the other fields, the ring sits on the slider's own edge. */
.crucible-studio-prop > input[type="range"]:focus-visible {
  outline-width: 1px;
  outline-offset: -1px;
}
.crucible-studio-prop[data-control="slider"] > output {
  position: relative;
  z-index: 1;
  grid-column: 2;
  grid-row: 1;
  justify-self: end;
  margin-inline-end: var(--studio-number-inset);
  pointer-events: none;
}
.crucible-studio-prop > output {
  text-align: end;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.crucible-studio-prop[data-control="sunpad"] .crucible-studio-prop-head {
  align-self: start;
  padding-block-start: 8px;
}
/* The pad and its angle fields need more room than the value column, so they take the whole row under the label and stay
   side by side; only a panel narrower than both drops the fields under the pad. */
.crucible-studio-prop:has(> .crucible-studio-sun-control) { row-gap: 8px; }
.crucible-studio-prop > .crucible-studio-sun-control { grid-column: 1 / -1; grid-row: 2; }
.crucible-studio-sun-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-inline-size: 0;
}
.crucible-studio-sun-readout {
  display: grid;
  gap: 2px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--studio-text);
}
.crucible-studio-sun-readout span {
  color: var(--studio-muted);
}
.crucible-studio-sun-angle {
  display: grid;
  grid-template-columns: 16px 44px auto;
  align-items: center;
  gap: 4px;
}
.crucible-studio-sun-angle input {
  inline-size: 44px;
  block-size: 22px;
  padding-inline: 6px;
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-panel);
  color: var(--studio-text);
  font: inherit;
  font-variant-numeric: tabular-nums;
  text-align: end;
  appearance: textfield;
}
.crucible-studio-sun-angle input::-webkit-inner-spin-button { appearance: none; }
.crucible-studio-prop .crucible-studio-sunpad {
  inline-size: 72px;
  block-size: 72px;
  flex: none;
}
.crucible-studio-prop > .crucible-studio-switch { justify-self: end; }
.crucible-studio button.crucible-studio-switch {
  position: relative;
  justify-content: flex-start;
  min-inline-size: 34px;
  inline-size: 34px;
  min-block-size: 20px;
  block-size: 20px;
  padding: 2px;
  border: 1.5px solid color-mix(in srgb, var(--studio-text) 55%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
}
.crucible-studio button.crucible-studio-switch::before {
  content: "";
  position: absolute;
  inset-block: -4px;
  inset-inline: -2px;
}
.crucible-studio-switch-knob {
  inline-size: 13px;
  block-size: 13px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--studio-text) 70%, transparent);
  transition: transform var(--studio-motion-quick) var(--studio-ease-out);
}
.crucible-studio button.crucible-studio-switch[aria-checked="true"] {
  border-color: var(--studio-text);
  background: var(--studio-text);
}
.crucible-studio-switch[aria-checked="true"] .crucible-studio-switch-knob {
  background: var(--studio-bg);
  transform: translateX(13px);
}
.crucible-studio-switch[aria-checked="mixed"] .crucible-studio-switch-knob { transform: translateX(6.5px); }
.crucible-studio-properties .crucible-studio-field { gap: 4px; }
.crucible-studio-properties .crucible-studio-field-head {
  justify-content: flex-start;
  gap: 4px;
  min-block-size: 20px;
}
/* A vector is its label above one line of fields; the axis letter sits inside each field. */
.crucible-studio-properties .crucible-studio-vector {
  grid-template-columns: none;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 4px;
}
.crucible-studio-properties .crucible-studio-vector label {
  position: relative;
  display: block;
}
.crucible-studio-properties .crucible-studio-axis-scrub {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 8px;
  z-index: 1;
  font-size: 11px;
}
.crucible-studio-properties .crucible-studio-vector input {
  min-block-size: 28px;
  padding-block: 4px;
  padding-inline: 22px 8px;
  text-align: end;
  appearance: textfield;
}
.crucible-studio-properties .crucible-studio-vector input::-webkit-inner-spin-button,
.crucible-studio-properties .crucible-studio-vector input::-webkit-outer-spin-button { appearance: none; }
/* Equal chips on one line while their names fit; in a narrow panel they wrap to a second line rather than cut a name. */
.crucible-studio-chips-row { flex-wrap: wrap; }
/* The four lighting setups wrap as a block: four across while each name still fits, else two by two, never a lone chip
   stretched over a row of its own. The basis flips between a quarter and a half at a row of 260px. */
.crucible-studio-chips-row.crucible-studio-setup-row-chips button {
  flex: 0 0 max(calc(25% - 3px), min(calc(50% - 2px), calc((260px - 100%) * 999)));
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-chips-row button {
  flex: 1 1 0;
  min-inline-size: max-content;
  min-block-size: 26px;
  padding: 2px 4px;
  font-size: 11px;
  text-transform: capitalize;
}
.crucible-studio-chips-row button[data-focal] { text-transform: none; }
.crucible-studio-driven-mark {
  display: inline-flex;
  align-items: center;
  color: var(--studio-text);
}
.crucible-studio-driven-mark .crucible-studio-icon {
  inline-size: 14px;
  block-size: 14px;
}
/* A driven row is read-only: its text stays at the muted colour instead of fading, so it keeps its contrast. */
.crucible-studio-properties [data-driven="true"] input { color: var(--studio-muted); }
.crucible-studio-properties [data-driven="true"] :is(button, svg.crucible-studio-sunpad) { opacity: 0.6; }
.crucible-studio-properties [data-driven="true"] .crucible-studio-driven-mark { opacity: 1; }
.crucible-studio-field-head .crucible-studio-driven-mark[hidden] { display: none; }
.crucible-studio-field[data-driven="true"] input { color: var(--studio-muted); }
.crucible-studio-field-head > span:has(> .crucible-studio-driven-mark) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.crucible-studio-sunpad {
  width: 120px;
  height: 120px;
  border-radius: 999px;
  background: radial-gradient(circle at 50% 50%, var(--studio-surface), var(--studio-bg));
  border: 1px solid var(--studio-border);
  cursor: crosshair;
  touch-action: none;
}`;
