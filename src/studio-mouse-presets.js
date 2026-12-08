// The mouse of each keymap preset: the button rows (see studio-mouse-map.js) and the wheel rows. The wheel rows are
// `{ id, modifiers, action }`; the row with the most held modifiers wins, as in the button map.
import { DEFAULT_MOUSE_MAP, mouseMapOf } from './studio-mouse-map.js';

const WHEEL_ACTION_LABELS = Object.freeze({
  'view.zoom': 'Zoom',
  'view.panHorizontal': 'Pan sideways',
  'view.panVertical': 'Pan up and down',
  'timeline.step': 'Step the timeline by one frame',
});

function wheelRow(id, modifierNames, action) {
  return Object.freeze({ id, modifiers: Object.freeze(Object.fromEntries(modifierNames.map(name => [name, true]))), action });
}

export const ZOOM_ONLY_WHEEL = Object.freeze([wheelRow('zoom.wheel', [], 'view.zoom')]);

// Crucible: left selects and right opens the object menu, so the view lives on the middle button: drag orbits, Shift pans, Ctrl zooms, a click
// sets the orbit point. Alt + left orbits and Space + left pans for a mouse or pad without a middle button.
const CRUCIBLE_MOUSE_MAP = mouseMapOf(['select.boxLeft', 'orbit.altLeft', 'pan.spaceLeft', 'orbit.middle', 'pan.shiftMiddle', 'zoom.ctrlMiddle', 'pivot.middle', 'undo.back', 'redo.forward']);
const CRUCIBLE_WHEEL_MAP = Object.freeze([
  wheelRow('zoom.wheel', [], 'view.zoom'),
  wheelRow('pan.shiftWheel', ['shift'], 'view.panHorizontal'),
  wheelRow('pan.ctrlWheel', ['ctrl'], 'view.panVertical'),
  wheelRow('timeline.altWheel', ['alt'], 'timeline.step'),
]);

// The Blender preset, after the default keymap of that program's 3D viewport (its manual's Navigation page and its default keymap file):
// MMB orbits, Shift+MMB pans, Ctrl+MMB zooms, Alt+MMB click centres the view on the point under the pointer, the wheel zooms,
// Ctrl+wheel pans sideways, Shift+wheel pans up and down and Alt+wheel steps the frame. LMB drag is the Select Box tool and RMB opens the context menu.
const BLENDER_MOUSE_MAP = mouseMapOf(['select.boxLeft', 'orbit.middle', 'pan.shiftMiddle', 'zoom.ctrlMiddle', 'pivot.altMiddle', 'undo.back', 'redo.forward']);
const BLENDER_WHEEL_MAP = Object.freeze([
  wheelRow('zoom.wheel', [], 'view.zoom'),
  wheelRow('pan.ctrlWheel', ['ctrl'], 'view.panHorizontal'),
  wheelRow('pan.shiftWheel', ['shift'], 'view.panVertical'),
  wheelRow('timeline.altWheel', ['alt'], 'timeline.step'),
]);

/** The button rows and wheel rows each preset starts from; the Maya preset and the Cinema 4D preset keep the map they always had (`DEFAULT_MOUSE_MAP`). */
export const MOUSE_PRESETS = Object.freeze({
  crucible: Object.freeze({ mouseMap: CRUCIBLE_MOUSE_MAP, wheelMap: CRUCIBLE_WHEEL_MAP }),
  blender: Object.freeze({ mouseMap: BLENDER_MOUSE_MAP, wheelMap: BLENDER_WHEEL_MAP }),
  maya: Object.freeze({ mouseMap: DEFAULT_MOUSE_MAP, wheelMap: ZOOM_ONLY_WHEEL }),
  cinema4d: Object.freeze({ mouseMap: DEFAULT_MOUSE_MAP, wheelMap: ZOOM_ONLY_WHEEL }),
});

export const ALL_MOUSE_MAPS = Object.freeze(Object.values(MOUSE_PRESETS).map(preset => preset.mouseMap));

/** The wheel action a turn starts under these held keys, or null; the row with the most held modifiers wins. */
export function findWheelAction(wheelMap, { shiftKey = false, altKey = false, ctrlKey = false }) {
  const held = { shift: Boolean(shiftKey), alt: Boolean(altKey), ctrl: Boolean(ctrlKey) };
  let best = null;
  let bestCount = -1;
  for (const row of wheelMap) {
    const required = Object.keys(row.modifiers);
    if (!required.every(name => held[name]) || required.length <= bestCount) continue;
    best = row;
    bestCount = required.length;
  }
  return best ? best.action : null;
}

/** The words for a wheel row's turn, such as "Shift + wheel". */
export function formatWheelPress(row) {
  const words = Object.keys(row.modifiers).map(name => `${name[0].toUpperCase()}${name.slice(1)}`);
  return words.length === 0 ? 'Wheel' : `${words.join(' + ')} + wheel`;
}

export function describeWheelAction(actionId) {
  return WHEEL_ACTION_LABELS[actionId] ?? actionId;
}
