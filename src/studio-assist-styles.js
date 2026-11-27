// Styles of the Assist card (studio-assist.js): suggestions as full-width rows with an icon, "Try 3" as a row of small
// buttons, and the variations as three pictures in a row with their names close under them. A picture still being drawn is
// an empty slot: dashed, on a quiet surface. "Nothing to suggest" is an empty state of the same kind.
import { registerStudioStyle } from './studio-registry.js';

registerStudioStyle(`
.crucible-studio-assist { position: relative; overflow: clip; overflow-clip-margin: 4px; display: grid; gap: var(--studio-space-12); padding: 0 var(--studio-space-12) var(--studio-space-12); }
.crucible-studio-assist [hidden] { display: none !important; }
.crucible-studio-assist-list { display: grid; gap: var(--studio-space-4); }
.crucible-studio-assist-agent {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-block-size: 36px;
  padding: 0 var(--studio-space-4) 0 var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-accent) 14%, transparent);
  font-size: 12px;
}
.crucible-studio-assist-agent-text { flex: 1; min-inline-size: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.crucible-studio button.crucible-studio-assist-keep,
.crucible-studio button.crucible-studio-assist-undo {
  min-block-size: 28px;
  padding: 0 var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  font-size: 12px;
  background: transparent;
}
.crucible-studio button.crucible-studio-assist-keep { background: color-mix(in srgb, var(--studio-text) 12%, transparent); font-weight: 600; }
.crucible-studio button.crucible-studio-assist-undo:hover { background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
.crucible-studio button.crucible-studio-assist-suggestion {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  inline-size: 100%;
  min-block-size: 32px;
  padding: 0 var(--studio-space-8);
  justify-content: flex-start;
  text-align: start;
  border-radius: var(--studio-radius-control);
  background: transparent;
}
.crucible-studio button.crucible-studio-assist-suggestion:hover,
.crucible-studio button.crucible-studio-assist-suggestion:focus-visible { background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
.crucible-studio-assist-empty {
  margin: 0;
  padding: var(--studio-space-8);
  border: 1px dashed var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
  color: var(--studio-muted);
  font-size: 12px;
  text-align: center;
}
.crucible-studio-assist-kinds { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--studio-space-4); }
.crucible-studio-assist-kinds-title { grid-column: 1 / -1; font-size: 12px; font-weight: 600; }
.crucible-studio button.crucible-studio-assist-kind {
  display: inline-flex;
  justify-content: center;
  min-inline-size: 0;
  align-items: center;
  gap: var(--studio-space-4);
  min-block-size: 28px;
  padding: 0 var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  font-size: 12px;
  background: transparent;
}
.crucible-studio button.crucible-studio-assist-kind:hover:not(:disabled) { background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
.crucible-studio button.crucible-studio-assist-kind[aria-pressed="true"] { background: color-mix(in srgb, var(--studio-text) 14%, transparent); }
.crucible-studio button.crucible-studio-assist-kind:disabled { opacity: 0.45; }
.crucible-studio-assist-variations {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--studio-space-12) var(--studio-space-8);
}
.crucible-studio button.crucible-studio-assist-variation {
  display: grid;
  justify-items: stretch;
  gap: var(--studio-space-4);
  min-inline-size: 0;
  min-block-size: 0;
  padding: 0;
  text-align: start;
  background: transparent;
}
.crucible-studio-assist-thumb {
  display: block;
  aspect-ratio: 8 / 5;
  overflow: hidden;
  border: 1px dashed var(--studio-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 4%, transparent);
}
.crucible-studio-assist-thumb:has(img:not([hidden])) { border-style: solid; border-color: transparent; }
.crucible-studio-assist-thumb img { display: block; inline-size: 100%; block-size: 100%; object-fit: cover; }
.crucible-studio-assist-variation:hover .crucible-studio-assist-thumb,
.crucible-studio-assist-variation:focus-visible .crucible-studio-assist-thumb { outline: 2px solid var(--studio-text); outline-offset: 1px; }
.crucible-studio-assist-name {
  overflow: hidden;
  font-size: 11.5px;
  color: var(--studio-muted);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.crucible-studio-assist-variation:hover .crucible-studio-assist-name { color: var(--studio-text); }
.crucible-studio button.crucible-studio-assist-again {
  grid-column: 1 / -1;
  justify-self: start;
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-block-size: 28px;
  padding: 0 var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  font-size: 12px;
  background: transparent;
}
.crucible-studio button.crucible-studio-assist-again:hover { background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
.crucible-studio-assist-canvas {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  inline-size: 192px;
  block-size: 120px;
  visibility: hidden;
  pointer-events: none;
}
`);
