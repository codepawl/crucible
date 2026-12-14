// How one person likes Studio set up. It is kept in the browser, never in the scene recipe: two people who open the
// same scene keep their own snap steps and their own panels.

import { KEYMAP_PRESET_IDS } from './studio-keymap.js';
import { normalizeKeyOverrides } from './studio-key-overrides.js';
import { normalizeMouseOverrides } from './studio-mouse-map.js';
import { ALL_MOUSE_MAPS } from './studio-mouse-presets.js';
import { SNAP_TARGET_IDS } from './studio-snapping.js';
import { STUDIO_LENGTH_UNITS } from './studio-units.js';
import { DEFAULT_THOUGHT_BUBBLE_MODE, THOUGHT_BUBBLE_MODES } from './studio-agent-thought.js';

export const STUDIO_PREFERENCES_KEY = 'crucible-studio-preferences';

export const STUDIO_GIZMO_PIXELS = Object.freeze({ small: 58, medium: 74, large: 92 });
// The size of the whole interface, in percent. The desktop app zooms its page by the factor; 100% is a little smaller than the
// page drawn at its own size, which read too large on a desktop screen.
export const STUDIO_INTERFACE_SCALES = Object.freeze([80, 90, 100, 110, 125]);
const INTERFACE_BASE_ZOOM = 0.9;
/** The page zoom for an interface size in percent. */
export function interfaceZoomOf(scalePercent) {
  return Math.round(INTERFACE_BASE_ZOOM * scalePercent) / 100;
}
// The text size of the Agent chat, which a host draws in the page and reads as --studio-chat-font-size.
export const STUDIO_CHAT_TEXT_PIXELS = Object.freeze({ small: 12, medium: 13.5, large: 15, larger: 17 });

export const STUDIO_PREFERENCE_CHOICES = Object.freeze({
  moveSnapStep: Object.freeze([0.05, 0.1, 0.25, 0.5, 1]),
  rotateSnapDegrees: Object.freeze([5, 10, 15, 30, 45, 90]),
  lengthUnit: STUDIO_LENGTH_UNITS,
  snapTarget: SNAP_TARGET_IDS,
  transformOrientation: Object.freeze(['global', 'local']),
  transformPivot: Object.freeze(['active', 'bounds-center', 'median', 'individual']),
  gizmoSize: Object.freeze(Object.keys(STUDIO_GIZMO_PIXELS)),
  chatTextSize: Object.freeze(Object.keys(STUDIO_CHAT_TEXT_PIXELS)),
  interfaceScale: STUDIO_INTERFACE_SCALES,
  startWorkspace: Object.freeze(['build', 'look', 'animate']),
  theme: Object.freeze(['system', 'light', 'dark']),
  performance: Object.freeze(['automatic', 'light', 'balanced', 'sharp']),
  keymap: KEYMAP_PRESET_IDS,
  // Motion: follow the system's reduced-motion setting, or reduce Studio's own motion whatever the system says.
  motion: Object.freeze(['system', 'reduced']),
  // Which way the wheel and a pinch zoom: normal brings the scene closer when the wheel scrolls up.
  zoomDirection: Object.freeze(['normal', 'inverted']),
  // How viewport scrolling behaves: auto detects two-finger trackpad orbit vs notched mouse wheel zoom.
  trackpadNavigation: Object.freeze(['auto', 'trackpad', 'mouse']),
  // How much the bubble beside the agent cursor says: the latest line, a few lines, or nothing.
  agentThoughtBubble: THOUGHT_BUBBLE_MODES,
});

// The snap steps are the presets above or any number in these bounds (0.0001 m is a tenth of a millimetre), so a step can be typed.
export const STUDIO_SNAP_STEP_RANGES = Object.freeze({
  moveSnapStep: Object.freeze({ least: 0.0001, most: 100 }),
  rotateSnapDegrees: Object.freeze({ least: 0.1, most: 180 }),
});

export const STUDIO_PANEL_WIDTH = Object.freeze({ least: 240, most: 520, initial: 284 });

// A docked column folded to icons is this wide; a drag folds or unfolds it once it goes this far past the narrowest width.
export const STUDIO_PANEL_RAIL = Object.freeze({ width: 40, snapPixels: 80 });

// The Scene card's share of the panel column, in percent. Zero leaves it as tall as its rows need.
export const STUDIO_SCENE_SHARE = Object.freeze({ least: 15, most: 75, automatic: 0 });

// Floating panels only: each card has its own width and height, in pixels. Zero leaves a size automatic, which is the
// column width and the Scene share (or the rest of the column for Properties) that the docked column uses.
export const STUDIO_CARD_SIZE = Object.freeze({ automatic: 0, leastHeight: 96, mostHeight: 1600 });

// The Agent card sits at the foot of the column. Automatic is this tall; it never takes more than this share of the column.
export const STUDIO_AGENT_CARD = Object.freeze({ automaticHeight: 240, mostShare: 0.55 });

function panelWidthInRange(value) {
  return Math.round(Math.min(STUDIO_PANEL_WIDTH.most, Math.max(STUDIO_PANEL_WIDTH.least, value)));
}

function sceneShareInRange(value) {
  if (value <= STUDIO_SCENE_SHARE.automatic) {
    return STUDIO_SCENE_SHARE.automatic;
  }
  return Math.round(Math.min(STUDIO_SCENE_SHARE.most, Math.max(STUDIO_SCENE_SHARE.least, value)));
}

function cardWidthInRange(value) {
  if (value === STUDIO_CARD_SIZE.automatic) {
    return STUDIO_CARD_SIZE.automatic;
  }
  return panelWidthInRange(value);
}

function cardHeightInRange(value) {
  if (value === STUDIO_CARD_SIZE.automatic) {
    return STUDIO_CARD_SIZE.automatic;
  }
  return Math.round(Math.min(STUDIO_CARD_SIZE.mostHeight, Math.max(STUDIO_CARD_SIZE.leastHeight, value)));
}

// Preferences that are a size: a saved number outside the range is pulled back into it.
const STUDIO_PREFERENCE_SIZES = Object.freeze({
  panelWidth: panelWidthInRange,
  leftPanelWidth: panelWidthInRange,
  sceneShare: sceneShareInRange,
  sceneWidth: cardWidthInRange,
  propertiesWidth: cardWidthInRange,
  sceneHeight: cardHeightInRange,
  propertiesHeight: cardHeightInRange,
  agentHeight: cardHeightInRange,
});

export const STUDIO_PREFERENCE_DEFAULTS = Object.freeze({
  panelWidth: STUDIO_PANEL_WIDTH.initial,
  leftPanelWidth: STUDIO_PANEL_WIDTH.initial,
  sceneShare: STUDIO_SCENE_SHARE.automatic,
  sceneWidth: STUDIO_CARD_SIZE.automatic,
  propertiesWidth: STUDIO_CARD_SIZE.automatic,
  sceneHeight: STUDIO_CARD_SIZE.automatic,
  propertiesHeight: STUDIO_CARD_SIZE.automatic,
  agentHeight: STUDIO_CARD_SIZE.automatic,
  // A docked column folded to a strip of icons (studio-panel-rail.js).
  panelRailed: false,
  leftPanelRailed: false,
  sceneMinimized: false,
  propertiesMinimized: false,
  historyVisible: false,
  historyMinimized: false,
  // The Agent card exists only when a host offers a chat; these remember how the person left it.
  agentVisible: true,
  agentMinimized: false,
  propertyGroupsOpen: Object.freeze({}),
  // Property tabs the person switched off in the strip's Visible Tabs menu, by tab id.
  hiddenTabs: Object.freeze([]),
  panelsFloating: false,
  moveSnapStep: 0.25,
  rotateSnapDegrees: 15,
  lengthUnit: 'm',
  snapEnabled: false,
  snapTarget: 'increment',
  transformOrientation: 'local',
  transformPivot: 'bounds-center',
  gizmoSize: 'medium',
  chatTextSize: 'medium',
  interfaceScale: 100,
  startWorkspace: 'build',
  theme: 'system',
  performance: 'automatic',
  keymap: 'crucible',
  numberPad: false,
  numberPadNoticeShown: false,
  // What a person changed in each keymap preset, by preset: { crucible: { 'tool.select': { key: 'v' } } }.
  keyOverrides: Object.freeze({}),
  // What a person changed in the mouse map, for every preset: { 'undo.back': { button: 1, modifiers: {} } }.
  mouseOverrides: Object.freeze({}),
  motion: 'system',
  zoomDirection: 'normal',
  trackpadNavigation: 'auto',
  setupDone: false,
  gridVisible: true,
  frameGuideVisible: false,
  readoutVisible: true,
  viewWidgetVisible: true,
  agentCursorVisible: true,
  agentEditAnnounce: true,
  agentThoughtBubble: DEFAULT_THOUGHT_BUBBLE_MODE,
  aiAutoAttachSelection: true,
  aiPanelCollapsedOnStart: false,
});

// Which property groups a person opened or folded, by group id. Only true and false entries are kept.
function propertyGroupStatesOf(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return {};
  }
  return Object.fromEntries(Object.entries(candidate).filter(([, open]) => typeof open === 'boolean'));
}

// Tab ids are short words; a damaged entry or a list longer than any Studio has is cut down.
const HIDDEN_TABS_LIMIT = 32;
function hiddenTabsOf(candidate) {
  if (!Array.isArray(candidate)) return [];
  const ids = candidate.filter(id => typeof id === 'string' && /^[a-z][a-zA-Z0-9-]{0,39}$/.test(id));
  return [...new Set(ids)].slice(0, HIDDEN_TABS_LIMIT);
}

/** The preferences in `value` that are valid, over the defaults. Anything unknown or out of range is dropped. */
export function normalizeStudioPreferences(value) {
  const preferences = { ...STUDIO_PREFERENCE_DEFAULTS };
  if (!value || typeof value !== 'object') {
    return preferences;
  }
  for (const [name, fallback] of Object.entries(STUDIO_PREFERENCE_DEFAULTS)) {
    const candidate = value[name];
    const choices = STUDIO_PREFERENCE_CHOICES[name];
    const sizeInRange = STUDIO_PREFERENCE_SIZES[name];
    if (name === 'propertyGroupsOpen') {
      preferences[name] = propertyGroupStatesOf(candidate);
    } else if (name === 'hiddenTabs') {
      preferences[name] = hiddenTabsOf(candidate);
    } else if (name === 'keyOverrides') {
      // Normalized below once `numberPad` has been resolved.
    } else if (name === 'mouseOverrides') {
      preferences[name] = normalizeMouseOverrides(candidate, ALL_MOUSE_MAPS);
    } else if (STUDIO_SNAP_STEP_RANGES[name]) {
      const range = STUDIO_SNAP_STEP_RANGES[name];
      if (Number.isFinite(candidate) && candidate >= range.least && candidate <= range.most) {
        preferences[name] = candidate;
      }
    } else if (sizeInRange) {
      if (Number.isFinite(candidate)) {
        preferences[name] = sizeInRange(candidate);
      }
    } else if (choices) {
      if (choices.includes(candidate)) {
        preferences[name] = candidate;
      }
    } else if (typeof candidate === typeof fallback) {
      preferences[name] = candidate;
    }
  }
  preferences.keyOverrides = normalizeKeyOverrides(value.keyOverrides, { numberPad: preferences.numberPad });
  return preferences;
}

/** Reads the saved preferences. A browser that blocks storage, or a damaged entry, gives the defaults. */
// A profile that saved before version 2 holds the old default pivot "active" as if it were a choice. It moves to the new default
// once; a profile stamped with the version keeps whatever it holds, so picking Active part afterwards sticks.
export const STUDIO_PREFERENCES_VERSION = 2;

function migrateStoredPreferences(stored) {
  if (!stored || typeof stored !== 'object' || (stored.preferencesVersion ?? 0) >= STUDIO_PREFERENCES_VERSION) return stored;
  return stored.transformPivot === 'active' ? { ...stored, transformPivot: STUDIO_PREFERENCE_DEFAULTS.transformPivot } : stored;
}

/** Loads the saved preferences, with the old default pivot of a profile from before version 2 moved to the new default once. */
export function loadStudioPreferences(storage) {
  try {
    const saved = storage?.getItem(STUDIO_PREFERENCES_KEY);
    return normalizeStudioPreferences(saved ? migrateStoredPreferences(JSON.parse(saved)) : null);
  } catch {
    return normalizeStudioPreferences(null);
  }
}

/** Saves the preferences and reports whether the browser kept them. */
export function saveStudioPreferences(storage, preferences) {
  try {
    storage.setItem(STUDIO_PREFERENCES_KEY, JSON.stringify({ ...normalizeStudioPreferences(preferences), preferencesVersion: STUDIO_PREFERENCES_VERSION }));
    return true;
  } catch {
    return false;
  }
}
