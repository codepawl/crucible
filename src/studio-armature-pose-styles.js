// Studio token styles for the lazy-loaded Armature bone editing tools and Pose Library controls.
import { registerStudioStyle } from './studio-registry.js';

export const ARMATURE_TOOLS_CSS = `
.crucible-studio-armature-section {
  display: flex;
  flex-direction: column;
  gap: var(--studio-space-8);
  padding-top: var(--studio-space-8);
  border-top: 1px solid var(--studio-border);
}

.crucible-studio-armature-heading {
  font-size: 11px;
  font-weight: 600;
  color: var(--studio-muted);
  letter-spacing: 0.02em;
}

.crucible-studio-armature-vector-field {
  display: flex;
  flex-direction: column;
  gap: var(--studio-space-4);
  min-width: 0;
}

.crucible-studio-armature-vector {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--studio-space-4);
  min-width: 0;
}

.crucible-studio-armature-vector input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: var(--studio-space-4);
  border-radius: var(--studio-radius-control);
  border: 1px solid var(--studio-border);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-family: var(--studio-font-mono);
  font-size: 11.5px;
}

.crucible-studio-armature-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}

.crucible-studio-armature-buttons button {
  flex: 1 1 88px;
  min-width: 0;
  padding: var(--studio-space-4) var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  border: 1px solid var(--studio-border);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 11.5px;
  cursor: pointer;
}

.crucible-studio-armature-buttons button:hover:not(:disabled) {
  background: var(--studio-tab-hover);
}

.crucible-studio-armature-buttons button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
`;

export const POSE_LIBRARY_CSS = `
.crucible-studio-pose-section {
  display: flex;
  flex-direction: column;
  gap: var(--studio-space-8);
  padding-top: var(--studio-space-8);
  border-top: 1px solid var(--studio-border);
}

.crucible-studio-pose-heading {
  font-size: 11px;
  font-weight: 600;
  color: var(--studio-muted);
  letter-spacing: 0.02em;
}

.crucible-studio-pose-slider-row {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-width: 0;
}

.crucible-studio-pose-slider-row input[type="range"] {
  flex: 1 1 auto;
  min-width: 0;
  accent-color: var(--studio-accent);
}

.crucible-studio-pose-slider-row output {
  min-width: 40px;
  text-align: right;
  font-family: var(--studio-font-mono);
  font-size: 11px;
  color: var(--studio-muted);
}

.crucible-studio-pose-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}

.crucible-studio-pose-buttons button {
  flex: 1 1 88px;
  min-width: 0;
  padding: var(--studio-space-4) var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  border: 1px solid var(--studio-border);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 11.5px;
  cursor: pointer;
}

.crucible-studio-pose-buttons button:hover:not(:disabled) {
  background: var(--studio-tab-hover);
}

.crucible-studio-pose-buttons button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.crucible-studio-pose-json {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  min-height: 76px;
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  border: 1px solid var(--studio-border);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-family: var(--studio-font-mono);
  font-size: 11px;
  resize: vertical;
}

.crucible-studio-pose-file-input {
  display: none;
}
`;

registerStudioStyle(ARMATURE_TOOLS_CSS);
registerStudioStyle(POSE_LIBRARY_CSS);
