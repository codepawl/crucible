import {
  beatGridMarkers,
  FILM_TIMELINE_LIMITS,
  filmTimelineDuration,
  filmTimelineShotStarts,
  sampleFilmTimeline,
} from './film-timeline.js';
import { selectedAgentItems } from './studio-agent-context.js';
import { registerStudioStyle } from './studio-registry.js';

const STYLE_MARKER = 'crucible-studio-sequencer-styles';
const TRANSITION_MODES = Object.freeze(['Cut', 'Crossfade', 'Dip to Black']);
const OVERLAY_KINDS = Object.freeze(['Title Card', 'Lower Third', 'Vignette', 'Timecode']);
const EXPORT_FORMATS = Object.freeze(['PNG Sequence', 'MP4 Clip', 'EXR Frames']);

const AI_STORYBOARD_PRESETS = Object.freeze([
  Object.freeze({ id: 'auto-cut', label: 'Auto-cut dynamic sequence', prompt: 'Auto-cut a dynamic multi-angle camera sequence across the scene subjects.' }),
  Object.freeze({ id: 'tighten-30s', label: 'Tighten pacing for 30s reel', prompt: 'Tighten shot durations and cuts so the full sequence lands within a crisp 30s reel.' }),
  Object.freeze({ id: 'match-beat', label: 'Match camera transitions to beat', prompt: 'Align shot cuts and transitions to the active beat grid markers.' }),
]);

export const STUDIO_SEQUENCER_CSS = `
/* ${STYLE_MARKER} */
.crucible-studio .crucible-studio-sequencer-body { padding: var(--studio-space-12); }
.crucible-studio-seq {
  display: grid;
  gap: var(--studio-space-12);
  align-content: start;
}
.crucible-studio-seq [hidden] { display: none; }
.crucible-studio-seq-card {
  display: grid;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
}
.crucible-studio-seq-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  font-size: 11.5px;
  font-weight: 600;
}
.crucible-studio-seq-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-seq-row > select,
.crucible-studio-seq-row > input {
  min-inline-size: 0;
  flex: 1;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  color: var(--studio-text);
  font-size: 11.5px;
}
.crucible-studio-seq-tracks {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-seq-lane {
  display: grid;
  gap: var(--studio-space-4);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-bg);
  border: 1px solid var(--studio-border);
}
.crucible-studio-seq-lane-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--studio-muted);
}
.crucible-studio-seq-strips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-seq-strip {
  min-inline-size: 0;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  font-size: 11px;
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  border: 1px solid var(--studio-border);
}
.crucible-studio .crucible-studio-seq-strip[aria-selected="true"] {
  border-color: var(--studio-accent);
  background: color-mix(in srgb, var(--studio-accent) 18%, var(--studio-panel));
  color: var(--studio-text);
}
.crucible-studio-seq-field {
  display: grid;
  grid-template-columns: 78px minmax(0, 1fr);
  align-items: center;
  gap: var(--studio-space-8);
  font-size: 11.5px;
  color: var(--studio-muted);
}
.crucible-studio-seq-field input,
.crucible-studio-seq-field select {
  inline-size: 100%;
  min-inline-size: 0;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  color: var(--studio-text);
  font-size: 11.5px;
}
.crucible-studio-seq-preview {
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  border: 1px solid var(--studio-border);
  font-size: 11.5px;
  color: var(--studio-text);
}
.crucible-studio-seq-list {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-seq-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  padding: var(--studio-space-4) var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  border: 1px solid var(--studio-border);
  font-size: 11.5px;
}
.crucible-studio-seq-ai {
  display: grid;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-accent) 8%, var(--studio-surface));
  border: 1px solid color-mix(in srgb, var(--studio-accent) 28%, transparent);
}
.crucible-studio-seq-ai-presets {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-seq-ai-presets > button {
  min-inline-size: 0;
  min-block-size: 28px;
  justify-content: flex-start;
  padding: var(--studio-space-4) var(--studio-space-8);
  font-size: 11px;
  background: var(--studio-panel);
  border-color: var(--studio-border);
}
`;

registerStudioStyle(STUDIO_SEQUENCER_CSS);

function ensurePanelStyles(documentReference) {
  const styleElement = documentReference?.getElementById?.('crucible-studio-styles');
  if (styleElement && typeof styleElement.textContent === 'string' && !styleElement.textContent.includes(STYLE_MARKER)) {
    styleElement.textContent += `\n${STUDIO_SEQUENCER_CSS}`;
  }
}

function askStoryboardAgent({ controller, prompt, announce, label }) {
  const items = selectedAgentItems(controller);
  const askHost = globalThis.crucibleShell?.agentContext?.ask;
  if (typeof askHost === 'function') {
    askHost({ prompt, items });
    announce(`${label} sent to agent`);
    return true;
  }
  announce(`${label}: ${prompt}`);
  return false;
}

function safeShotName(baseName, existingNames) {
  const cleaned = String(baseName || 'shot').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 18) || 'shot';
  if (!existingNames.has(cleaned)) return cleaned;
  let counter = 2;
  while (counter < 999) {
    const candidate = `${cleaned.slice(0, 18)}-${counter}`;
    if (!existingNames.has(candidate)) return candidate;
    counter += 1;
  }
  return `shot-${Date.now().toString(36).slice(-6)}`;
}

function roundSeconds(value) {
  return Math.round(value * 1000) / 1000;
}

/** Splits the shot covering `splitTime` into two valid shots, preserving total duration. */
export function splitShotAtTime(shots, splitTime) {
  if (!Array.isArray(shots) || shots.length === 0) {
    throw new RangeError('Add at least one shot before splitting.');
  }
  if (shots.length >= FILM_TIMELINE_LIMITS.maxShots) {
    throw new RangeError(`Timeline already has the maximum ${FILM_TIMELINE_LIMITS.maxShots} shots.`);
  }
  const starts = filmTimelineShotStarts({ shots });
  const targetIndex = starts.findIndex(entry => splitTime > entry.start + FILM_TIMELINE_LIMITS.minShotSeconds - 1e-6 && splitTime < entry.start + entry.duration - FILM_TIMELINE_LIMITS.minShotSeconds + 1e-6);
  if (targetIndex < 0) {
    throw new RangeError('Move the playhead at least 0.1s inside a shot to split it.');
  }
  const entry = starts[targetIndex];
  const original = shots[targetIndex];
  const firstDuration = roundSeconds(splitTime - entry.start);
  const secondDuration = roundSeconds(entry.duration - firstDuration);
  const existingNames = new Set(shots.map(shot => shot.name));
  const secondName = safeShotName(`${original.name}-b`, existingNames);

  const firstShot = { ...structuredClone(original), duration: firstDuration };
  delete firstShot.endAt;
  if (firstShot.dip !== undefined && firstShot.dip / 2 > firstDuration) {
    firstShot.dip = Math.max(0.05, roundSeconds(firstDuration * 2 - 0.01));
  }

  const secondShot = { ...structuredClone(original), name: secondName, duration: secondDuration };
  delete secondShot.endAt;
  delete secondShot.dip;
  if (original.motionStart !== undefined) {
    secondShot.motionStart = roundSeconds(original.motionStart + firstDuration);
  }

  const nextShots = shots.slice();
  nextShots.splice(targetIndex, 1, firstShot, secondShot);
  return { shots: nextShots, firstShotName: firstShot.name, secondShotName: secondName };
}

/** Reorders a shot at `index` by `delta` (-1 left, +1 right) immutably. */
export function reorderShots(shots, index, delta) {
  const targetIndex = index + delta;
  if (index < 0 || index >= shots.length || targetIndex < 0 || targetIndex >= shots.length) {
    return shots.slice();
  }
  const nextShots = shots.map(shot => structuredClone(shot));
  const [moved] = nextShots.splice(index, 1);
  nextShots.splice(targetIndex, 0, moved);
  return nextShots;
}

/** Creates the Video / Shot Sequencer panel (V1 Shots, V2 Overlays, A1 Audio Cues, Transitions, Batch Queue, AI Assist). */
export function createSequencerPanel({ documentReference, controller, announce, builders }) {
  ensurePanelStyles(documentReference);
  const { createElement, createIcon } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-seq' });

  let playheadTime = 0;
  let selectedShotName = null;
  let playingPreview = false;
  let previewTimer = null;
  let exportFormat = EXPORT_FORMATS[0];
  let nextOverlayNumber = 1;
  let nextMarkerNumber = 1;

  // Sequencer metadata not stored inside strict film-timeline.js shots (crossfade blends, V2 overlays, export queue)
  const crossfadeByShotName = new Map();
  const overlayStrips = [];
  const queuedShots = new Set();

  function run(action) {
    try {
      action();
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error));
    }
  }

  function commitTimeline(recipe, nextTimeline) {
    const cleaned = nextTimeline && nextTimeline.shots?.length > 0 ? { shots: nextTimeline.shots } : null;
    if (cleaned) {
      if (nextTimeline.markers?.length) cleaned.markers = nextTimeline.markers;
      if (nextTimeline.beatGrid) cleaned.beatGrid = nextTimeline.beatGrid;
    }
    controller.applyImportOperations([{ type: 'set-timeline', timeline: cleaned }], { detail: { kind: 'timeline' } });
    sync();
  }

  function cameraSnapshot(recipe) {
    const camera = recipe.camera ?? { eye: [0, 2, 6], target: [0, 0, 0], up: [0, 1, 0], fov: 45 };
    return {
      eye: camera.eye.slice(),
      target: camera.target.slice(),
      up: (camera.up ?? [0, 1, 0]).slice(),
      ...(camera.fov !== undefined ? { fov: camera.fov } : {}),
    };
  }

  // AI Storyboard & Cut Assist
  const aiPromptInput = createElement(documentReference, 'input', {
    type: 'text',
    placeholder: 'Ask AI to cut shots or adjust pacing...',
    attributes: { 'aria-label': 'AI Storyboard Assist prompt' },
  });
  const aiAskButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Ask AI',
    attributes: { 'aria-label': 'Send storyboard prompt to AI' },
  });
  if (createIcon) aiAskButton.prepend(createIcon(documentReference, 'agent'));
  aiAskButton.addEventListener('click', () => {
    const prompt = aiPromptInput.value.trim() || 'Build a well-paced camera shot sequence from this scene.';
    askStoryboardAgent({ controller, prompt, announce, label: 'AI Storyboard Assist' });
  });

  const aiPresetButtons = AI_STORYBOARD_PRESETS.map(preset => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: preset.label,
      attributes: { 'aria-label': preset.label },
    });
    button.addEventListener('click', () => {
      askStoryboardAgent({ controller, prompt: preset.prompt, announce, label: preset.label });
    });
    return button;
  });

  const aiCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-seq-ai', attributes: { role: 'region', 'aria-label': 'AI Storyboard Assist' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-head' }, createElement(documentReference, 'span', { textContent: 'AI Storyboard & Cut Assist' })),
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-row' }, aiPromptInput, aiAskButton),
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-ai-presets' }, ...aiPresetButtons),
  );

  // Top Sequencer Toolbar & Playhead Preview
  const addShotButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add Shot' });
  const splitButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Split' });
  const addOverlayButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add Overlay' });
  const addAudioCueButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add Audio Cue' });
  if (createIcon) addShotButton.prepend(createIcon(documentReference, 'camera'));

  const playButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Preview',
    attributes: { 'aria-label': 'Play sequencer preview', 'aria-pressed': 'false' },
  });
  if (createIcon) playButton.prepend(createIcon(documentReference, 'play'));
  const playheadInput = createElement(documentReference, 'input', {
    type: 'range',
    min: '0',
    max: '2',
    step: '0.05',
    value: '0',
    attributes: { 'aria-label': 'Sequencer playhead' },
  });
  const previewReadout = createElement(documentReference, 'div', { className: 'crucible-studio-seq-preview' });

  // Multi-track lanes: V1 Shots, V2 Overlays, A1 Audio Cues
  const v1Strips = createElement(documentReference, 'div', { className: 'crucible-studio-seq-strips' });
  const v2Strips = createElement(documentReference, 'div', { className: 'crucible-studio-seq-strips' });
  const a1Strips = createElement(documentReference, 'div', { className: 'crucible-studio-seq-strips' });

  const tracksCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-seq-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-row' }, addShotButton, splitButton, addOverlayButton, addAudioCueButton),
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-row' }, playButton, playheadInput),
    previewReadout,
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-seq-tracks' },
      createElement(documentReference, 'div', { className: 'crucible-studio-seq-lane', dataset: { track: 'v1' } }, createElement(documentReference, 'span', { className: 'crucible-studio-seq-lane-label', textContent: 'V1 Shots' }), v1Strips),
      createElement(documentReference, 'div', { className: 'crucible-studio-seq-lane', dataset: { track: 'v2' } }, createElement(documentReference, 'span', { className: 'crucible-studio-seq-lane-label', textContent: 'V2 Overlays' }), v2Strips),
      createElement(documentReference, 'div', { className: 'crucible-studio-seq-lane', dataset: { track: 'a1' } }, createElement(documentReference, 'span', { className: 'crucible-studio-seq-lane-label', textContent: 'A1 Audio Cues' }), a1Strips),
    ),
  );

  // Selected Shot Inspector (Trim, Reorder, Transition, Delete)
  const shotNameInput = createElement(documentReference, 'input', { type: 'text', attributes: { 'aria-label': 'Shot name' } });
  const shotDurationInput = createElement(documentReference, 'input', { type: 'number', min: '0.1', max: '30', step: '0.1', attributes: { 'aria-label': 'Shot duration' } });
  const transitionSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Shot transition' } },
    ...TRANSITION_MODES.map(mode => createElement(documentReference, 'option', { value: mode, textContent: mode })),
  );
  const dipDurationInput = createElement(documentReference, 'input', { type: 'number', min: '0.05', max: '4', step: '0.05', value: '0.4', attributes: { 'aria-label': 'Transition duration' } });
  const moveLeftButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Move Left' });
  const moveRightButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Move Right' });
  const deleteShotButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Delete Shot' });
  const shotInspectorBody = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-seq-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-head' }, createElement(documentReference, 'span', { textContent: 'Shot Trim & Transition' })),
    createElement(documentReference, 'label', { className: 'crucible-studio-seq-field' }, createElement(documentReference, 'span', { textContent: 'Shot Name' }), shotNameInput),
    createElement(documentReference, 'label', { className: 'crucible-studio-seq-field' }, createElement(documentReference, 'span', { textContent: 'Duration (s)' }), shotDurationInput),
    createElement(documentReference, 'label', { className: 'crucible-studio-seq-field' }, createElement(documentReference, 'span', { textContent: 'Transition' }), transitionSelect),
    createElement(documentReference, 'label', { className: 'crucible-studio-seq-field' }, createElement(documentReference, 'span', { textContent: 'Fade (s)' }), dipDurationInput),
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-row' }, moveLeftButton, moveRightButton, deleteShotButton),
  );

  // Beat Grid & Batch Export Shot Queue
  const bpmInput = createElement(documentReference, 'input', { type: 'number', min: '40', max: '300', step: '1', value: '120', attributes: { 'aria-label': 'Beat grid BPM' } });
  const beatCountInput = createElement(documentReference, 'input', { type: 'number', min: '1', max: '64', step: '1', value: '8', attributes: { 'aria-label': 'Beat count' } });
  const applyBeatsButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Apply Beats' });

  const exportFormatSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Batch export format' } },
    ...EXPORT_FORMATS.map(format => createElement(documentReference, 'option', { value: format, textContent: format })),
  );
  exportFormatSelect.addEventListener('change', () => { exportFormat = exportFormatSelect.value; });
  const queueAllButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Queue All' });
  const clearQueueButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Clear' });
  const runExportQueueButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Export Queue' });
  if (createIcon) runExportQueueButton.prepend(createIcon(documentReference, 'export'));
  const exportQueueList = createElement(documentReference, 'div', { className: 'crucible-studio-seq-list' });

  const exportCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-seq-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-head' }, createElement(documentReference, 'span', { textContent: 'Beat Grid & Batch Export Queue' })),
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-row' }, bpmInput, beatCountInput, applyBeatsButton),
    createElement(documentReference, 'div', { className: 'crucible-studio-seq-row' }, exportFormatSelect, queueAllButton, clearQueueButton, runExportQueueButton),
    exportQueueList,
  );

  element.append(aiCard, tracksCard, shotInspectorBody, exportCard);

  // Event handlers
  addShotButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const existingShots = recipe.timeline?.shots ?? [];
      const existingNames = new Set(existingShots.map(shot => shot.name));
      const shotName = safeShotName(`shot-${existingShots.length + 1}`, existingNames);
      const currentTotal = existingShots.reduce((total, shot) => total + shot.duration, 0);
      const remaining = Math.max(0, FILM_TIMELINE_LIMITS.maxTotalSeconds - currentTotal);
      if (remaining < FILM_TIMELINE_LIMITS.minShotSeconds) {
        throw new RangeError(`Timeline reached the ${FILM_TIMELINE_LIMITS.maxTotalSeconds}s limit.`);
      }
      const duration = Math.min(2, roundSeconds(remaining));
      const shot = { name: shotName, duration, camera: cameraSnapshot(recipe) };
      if (recipe.motion || recipe.physics || recipe.cloth) shot.motionStart = 0;
      const nextTimeline = { ...(recipe.timeline ?? {}), shots: [...existingShots, shot] };
      commitTimeline(recipe, nextTimeline);
      selectedShotName = shotName;
      queuedShots.add(shotName);
      announce(`Added camera shot "${shotName}"`);
    });
  });

  splitButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const shots = recipe.timeline?.shots ?? [];
      const result = splitShotAtTime(shots, playheadTime);
      commitTimeline(recipe, { ...(recipe.timeline ?? {}), shots: result.shots });
      selectedShotName = result.secondShotName;
      queuedShots.add(result.secondShotName);
      announce(`Split shot into ${result.firstShotName} and ${result.secondShotName}`);
    });
  });

  addOverlayButton.addEventListener('click', () => {
    const kind = OVERLAY_KINDS[(nextOverlayNumber - 1) % OVERLAY_KINDS.length];
    overlayStrips.push({
      id: `overlay-${nextOverlayNumber}`,
      kind,
      start: roundSeconds(playheadTime),
      duration: 1.5,
    });
    nextOverlayNumber += 1;
    sync();
    announce(`Added V2 overlay "${kind}"`);
  });

  addAudioCueButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const shots = recipe.timeline?.shots ?? [];
      if (shots.length === 0) {
        throw new RangeError('Add at least one shot before adding audio cue markers.');
      }
      const total = filmTimelineDuration({ shots });
      const clampedTime = Math.max(0, Math.min(total, roundSeconds(playheadTime)));
      const existingMarkers = recipe.timeline?.markers ?? [];
      const existingNames = new Set(existingMarkers.map(marker => marker.name));
      let cueName = `cue-${nextMarkerNumber++}`;
      while (existingNames.has(cueName)) cueName = `cue-${nextMarkerNumber++}`;
      const nextMarkers = [...existingMarkers, { name: cueName, time: clampedTime }];
      commitTimeline(recipe, { ...(recipe.timeline ?? {}), shots, markers: nextMarkers });
      announce(`Added audio cue "${cueName}" at ${clampedTime.toFixed(2)}s`);
    });
  });

  applyBeatsButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const shots = recipe.timeline?.shots ?? [];
      if (shots.length === 0) {
        throw new RangeError('Add at least one shot before applying a beat grid.');
      }
      const bpm = Math.max(1, Math.min(400, Number(bpmInput.value)));
      const count = Math.max(1, Math.min(256, Math.round(Number(beatCountInput.value))));
      const beatGrid = { bpm, offset: 0, count };
      beatGridMarkers(beatGrid);
      commitTimeline(recipe, { ...(recipe.timeline ?? {}), shots, beatGrid });
      announce(`Applied ${bpm} BPM beat grid (${count} beats)`);
    });
  });

  function updateSelectedShot(mutator) {
    run(() => {
      const recipe = controller.exportRecipe();
      const shots = (recipe.timeline?.shots ?? []).map(shot => structuredClone(shot));
      const index = shots.findIndex(shot => shot.name === selectedShotName);
      if (index < 0) return;
      mutator(shots, index);
      commitTimeline(recipe, { ...(recipe.timeline ?? {}), shots });
    });
  }

  shotNameInput.addEventListener('change', () => {
    const nextName = shotNameInput.value.trim();
    if (!nextName) {
      sync();
      return;
    }
    updateSelectedShot((shots, index) => {
      const oldName = shots[index].name;
      shots[index].name = nextName;
      if (crossfadeByShotName.has(oldName)) {
        crossfadeByShotName.set(nextName, crossfadeByShotName.get(oldName));
        crossfadeByShotName.delete(oldName);
      }
      if (queuedShots.has(oldName)) {
        queuedShots.delete(oldName);
        queuedShots.add(nextName);
      }
      selectedShotName = nextName;
    });
  });

  shotDurationInput.addEventListener('change', () => {
    const nextDuration = Math.max(0.1, Math.min(30, Number(shotDurationInput.value)));
    updateSelectedShot((shots, index) => {
      shots[index].duration = roundSeconds(nextDuration);
      delete shots[index].endAt;
      if (shots[index].dip !== undefined && shots[index].dip / 2 > nextDuration) {
        shots[index].dip = Math.max(0.05, roundSeconds(nextDuration * 2 - 0.01));
      }
    });
  });

  transitionSelect.addEventListener('change', () => {
    const mode = transitionSelect.value;
    const fadeSeconds = Math.max(0.05, Math.min(4, Number(dipDurationInput.value) || 0.4));
    updateSelectedShot((shots, index) => {
      const shot = shots[index];
      if (mode === 'Cut') {
        delete shot.dip;
        crossfadeByShotName.delete(shot.name);
      } else if (mode === 'Crossfade') {
        delete shot.dip;
        crossfadeByShotName.set(shot.name, fadeSeconds);
      } else {
        crossfadeByShotName.delete(shot.name);
        const previousDuration = index === 0 ? Infinity : shots[index - 1].duration;
        const maxDip = Math.min(4, shot.duration * 2, previousDuration * 2);
        shot.dip = Math.max(0.05, roundSeconds(Math.min(fadeSeconds, maxDip)));
      }
    });
  });

  dipDurationInput.addEventListener('change', () => {
    if (transitionSelect.value === 'Cut') return;
    transitionSelect.dispatchEvent({ type: 'change' });
  });

  moveLeftButton.addEventListener('click', () => {
    updateSelectedShot((shots, index) => {
      const reordered = reorderShots(shots, index, -1);
      shots.splice(0, shots.length, ...reordered);
    });
  });

  moveRightButton.addEventListener('click', () => {
    updateSelectedShot((shots, index) => {
      const reordered = reorderShots(shots, index, 1);
      shots.splice(0, shots.length, ...reordered);
    });
  });

  deleteShotButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const remaining = (recipe.timeline?.shots ?? []).filter(shot => shot.name !== selectedShotName);
      queuedShots.delete(selectedShotName);
      selectedShotName = remaining[0]?.name ?? null;
      commitTimeline(recipe, remaining.length > 0 ? { ...(recipe.timeline ?? {}), shots: remaining } : null);
      announce('Deleted shot');
    });
  });

  function seekPreview(nextTime) {
    const recipe = controller.exportRecipe();
    const shots = recipe.timeline?.shots ?? [];
    const total = shots.length > 0 ? filmTimelineDuration({ shots }) : 0;
    playheadTime = Math.max(0, Math.min(total, nextTime));
    if (shots.length > 0) {
      const sample = sampleFilmTimeline({ shots }, recipe, playheadTime);
      if (sample.motionTime !== null) {
        try {
          controller.setMotionTime(sample.motionTime);
        } catch {
          // Static recipes or scenes without active motion tracks keep sequencer preview independent.
        }
      }
    }
    syncPreview();
  }

  playheadInput.addEventListener('input', () => {
    seekPreview(Number(playheadInput.value));
  });

  function stopPreview() {
    playingPreview = false;
    if (previewTimer !== null) {
      clearInterval(previewTimer);
      previewTimer = null;
    }
    playButton.setAttribute('aria-pressed', 'false');
    playButton.textContent = 'Preview';
  }

  playButton.addEventListener('click', () => {
    if (playingPreview) {
      stopPreview();
      return;
    }
    const shots = controller.exportRecipe().timeline?.shots ?? [];
    if (shots.length === 0) {
      announce('Add shots to preview the sequence.');
      return;
    }
    playingPreview = true;
    playButton.setAttribute('aria-pressed', 'true');
    playButton.textContent = 'Stop';
    previewTimer = setInterval(() => {
      const latestShots = controller.exportRecipe().timeline?.shots ?? [];
      const total = latestShots.length > 0 ? filmTimelineDuration({ shots: latestShots }) : 0;
      if (total <= 0) {
        stopPreview();
        return;
      }
      const next = playheadTime + 0.1;
      seekPreview(next > total ? 0 : next);
    }, 100);
  });

  queueAllButton.addEventListener('click', () => {
    for (const shot of controller.exportRecipe().timeline?.shots ?? []) {
      queuedShots.add(shot.name);
    }
    syncExportQueue();
  });

  clearQueueButton.addEventListener('click', () => {
    queuedShots.clear();
    syncExportQueue();
  });

  runExportQueueButton.addEventListener('click', () => {
    const shots = controller.exportRecipe().timeline?.shots ?? [];
    const selected = shots.filter(shot => queuedShots.has(shot.name));
    if (selected.length === 0) {
      announce('Queue at least one shot to batch export.');
      return;
    }
    announce(`Batch export queued: ${selected.map(shot => shot.name).join(', ')} (${exportFormat})`);
  });

  function syncPreview() {
    const recipe = controller.exportRecipe();
    const shots = recipe.timeline?.shots ?? [];
    if (shots.length === 0) {
      playheadInput.max = '1';
      playheadInput.value = '0';
      previewReadout.textContent = 'No shots in sequence yet. Click Add Shot to capture camera.';
      return;
    }
    const total = filmTimelineDuration({ shots });
    playheadTime = Math.max(0, Math.min(total, playheadTime));
    playheadInput.max = String(total);
    playheadInput.value = String(playheadTime);
    const sample = sampleFilmTimeline({ shots }, recipe, playheadTime);
    const crossfade = crossfadeByShotName.get(sample.shotName);
    const transitionNote = crossfade ? `Crossfade ${crossfade.toFixed(2)}s` : `Brightness ${Math.round(sample.brightness * 100)}%`;
    previewReadout.textContent = `Shot: ${sample.shotName} (${sample.shotTime.toFixed(2)}s) | Total ${playheadTime.toFixed(2)} / ${total.toFixed(2)}s | ${transitionNote}`;
  }

  function syncExportQueue() {
    const shots = controller.exportRecipe().timeline?.shots ?? [];
    if (shots.length === 0) {
      exportQueueList.replaceChildren(createElement(documentReference, 'p', {
        className: 'crucible-studio-panel-empty',
        textContent: 'No shots available for batch export.',
      }));
      return;
    }
    exportQueueList.replaceChildren(...shots.map(shot => {
      const checked = queuedShots.has(shot.name);
      const toggleButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: checked ? 'Queued' : 'Skip',
        attributes: { 'aria-label': `Queue shot ${shot.name}`, 'aria-pressed': checked ? 'true' : 'false' },
      });
      toggleButton.addEventListener('click', () => {
        if (queuedShots.has(shot.name)) queuedShots.delete(shot.name);
        else queuedShots.add(shot.name);
        syncExportQueue();
      });
      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-seq-item' },
        createElement(documentReference, 'span', { textContent: `${shot.name} (${shot.duration.toFixed(2)}s)` }),
        toggleButton,
      );
    }));
  }

  function sync() {
    const recipe = controller.exportRecipe();
    const shots = recipe.timeline?.shots ?? [];
    if (!selectedShotName || !shots.some(shot => shot.name === selectedShotName)) {
      selectedShotName = shots[0]?.name ?? null;
    }

    // V1 Shots track
    if (shots.length === 0) {
      v1Strips.replaceChildren(createElement(documentReference, 'p', { className: 'crucible-studio-panel-empty', textContent: 'Empty V1 track' }));
    } else {
      v1Strips.replaceChildren(...shots.map(shot => {
        const button = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-seq-strip',
          textContent: `${shot.name} (${shot.duration.toFixed(1)}s)`,
          attributes: { 'aria-selected': shot.name === selectedShotName ? 'true' : 'false' },
        });
        button.addEventListener('click', () => {
          selectedShotName = shot.name;
          run(() => {
            if (shot.camera) controller.applyBookmark(shot.name);
          });
          sync();
        });
        return button;
      }));
    }

    // V2 Overlays track
    if (overlayStrips.length === 0) {
      v2Strips.replaceChildren(createElement(documentReference, 'p', { className: 'crucible-studio-panel-empty', textContent: 'Empty V2 overlay track' }));
    } else {
      v2Strips.replaceChildren(...overlayStrips.map((overlay, index) => {
        const button = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-seq-strip',
          textContent: `${overlay.kind} @ ${overlay.start.toFixed(1)}s`,
          attributes: { 'aria-label': `Remove overlay ${overlay.kind}` },
        });
        button.addEventListener('click', () => {
          overlayStrips.splice(index, 1);
          sync();
        });
        return button;
      }));
    }

    // A1 Audio Cues track (listed markers + beat grid)
    const listedMarkers = recipe.timeline?.markers ?? [];
    const beats = recipe.timeline?.beatGrid ? beatGridMarkers(recipe.timeline.beatGrid) : [];
    if (listedMarkers.length === 0 && beats.length === 0) {
      a1Strips.replaceChildren(createElement(documentReference, 'p', { className: 'crucible-studio-panel-empty', textContent: 'No audio cue markers' }));
    } else {
      const markerButtons = listedMarkers.map(marker => {
        const button = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-seq-strip',
          textContent: `${marker.name} (${marker.time.toFixed(1)}s)`,
          attributes: { 'aria-label': `Jump to marker ${marker.name}` },
        });
        button.addEventListener('click', () => seekPreview(marker.time));
        return button;
      });
      const beatSummary = beats.length > 0
        ? [createElement(documentReference, 'span', { className: 'crucible-studio-panel-empty', textContent: `${beats.length} beat cues` })]
        : [];
      a1Strips.replaceChildren(...markerButtons, ...beatSummary);
    }

    // Selected Shot Inspector
    const activeShot = shots.find(shot => shot.name === selectedShotName) ?? null;
    shotInspectorBody.hidden = !activeShot;
    if (activeShot) {
      shotNameInput.value = activeShot.name;
      shotDurationInput.value = String(activeShot.duration);
      const mode = activeShot.dip !== undefined
        ? 'Dip to Black'
        : crossfadeByShotName.has(activeShot.name)
          ? 'Crossfade'
          : 'Cut';
      transitionSelect.value = mode;
      dipDurationInput.value = String(activeShot.dip ?? crossfadeByShotName.get(activeShot.name) ?? 0.4);
    }

    syncPreview();
    syncExportQueue();
  }

  return {
    element,
    sync,
    getOverlays: () => overlayStrips.map(overlay => ({ ...overlay })),
    getQueuedShots: () => [...queuedShots],
    dispose() {
      stopPreview();
    },
  };
}
