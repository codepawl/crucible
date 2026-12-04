// The Help menu of Studio: the sheet of keys for the active keymap and the link to the Studio guide.
// The sheet reads its labels from the keymap each time it is filled, so a preset or a rebound key shows its new label.
import { keyLabel, shortcutRowsFor } from './studio-keymap.js';
import { DEFAULT_MOUSE_MAP, describeMouseAction, formatMousePress } from './studio-mouse-map.js';

// GitHub shows the guide as a page. The site serves the same file as raw markdown, which a person would read unformatted.
export const STUDIO_GUIDE_URL = 'https://github.com/codepawl/crucible/blob/main/docs/studio.md';

// The groups of the sheet, in reading order, with the icon at the head of each.
const SHEET_GROUPS = Object.freeze([
  Object.freeze({ title: 'File', icon: 'save' }),
  Object.freeze({ title: 'History', icon: 'undo' }),
  Object.freeze({ title: 'Selection', icon: 'check' }),
  Object.freeze({ title: 'Mouse', icon: 'select' }),
  Object.freeze({ title: 'Mouse view', icon: 'camera' }),
  Object.freeze({ title: 'Mouse buttons', icon: 'select' }),
  Object.freeze({ title: 'Clipboard and objects', icon: 'duplicate' }),
  Object.freeze({ title: 'Hierarchy', icon: 'link' }),
  Object.freeze({ title: 'Transform and tools', icon: 'translate' }),
  Object.freeze({ title: 'Animation', icon: 'keyframe' }),
  Object.freeze({ title: 'View', icon: 'camera' }),
  Object.freeze({ title: 'Mesh editing', icon: 'meshVertex' }),
  Object.freeze({ title: 'Mesh tools', icon: 'meshEdge' }),
  Object.freeze({ title: 'Mesh surface', icon: 'tierBalanced' }),
  Object.freeze({ title: 'Mesh selection', icon: 'meshFace' }),
  Object.freeze({ title: 'Holding an object', icon: 'handle' }),
  Object.freeze({ title: 'Axis or plane while holding', icon: 'grid' }),
  Object.freeze({ title: 'Help and settings', icon: 'help' }),
]);

// The group of an action is read from its id prefix; these ids sit in another group than their prefix says.
const GROUP_BY_PREFIX = Object.freeze({
  file: 'File',
  select: 'Selection',
  tool: 'Transform and tools',
  view: 'View',
  animate: 'Animation',
  mesh: 'Mesh editing',
  sculpt: 'Mesh surface',
  modal: 'Holding an object',
  settings: 'Help and settings',
  help: 'Help and settings',
  add: 'Clipboard and objects',
  edit: 'Clipboard and objects',
});
const GROUP_BY_ACTION = Object.freeze({
  'edit.undo': 'History',
  'edit.redo': 'History',
  'edit.deselect': 'Selection',
  'edit.hide': 'Selection',
  'edit.showAll': 'Selection',
  'edit.parent': 'Hierarchy',
  'edit.clearParent': 'Hierarchy',
  'edit.resetPosition': 'Transform and tools',
  'edit.resetRotation': 'Transform and tools',
  'edit.resetScale': 'Transform and tools',
  'snap.toggle': 'Transform and tools',
  'mesh.enter': 'Mesh editing',
  'mesh.selectNone': 'Mesh selection',
  'mesh.invertSelection': 'Mesh selection',
  'mesh.circleSelect': 'Mesh selection',
  'mesh.boxSelect': 'Mesh selection',
  'mesh.selectLinked': 'Mesh selection',
  'mesh.selectLinkedSelection': 'Mesh selection',
  'mesh.growSelection': 'Mesh selection',
  'mesh.shrinkSelection': 'Mesh selection',
  'mesh.separate': 'Mesh tools',
  'mesh.makeFace': 'Mesh tools',
  'mesh.deleteMenu': 'Mesh tools',
  'mesh.mergeMenu': 'Mesh tools',
  'mesh.proportional': 'Mesh tools',
  'mesh.bevel': 'Mesh tools',
  'mesh.loopCut': 'Mesh tools',
  'mesh.slide': 'Mesh surface',
  'mesh.knife': 'Mesh surface',
  'mesh.crease': 'Mesh surface',
  'mesh.connectVerts': 'Mesh surface',
  'mesh.rip': 'Mesh surface',
  'mesh.recalcNormals': 'Mesh surface',
  'modal.axisX': 'Axis or plane while holding',
  'modal.axisY': 'Axis or plane while holding',
  'modal.axisZ': 'Axis or plane while holding',
  'modal.planeX': 'Axis or plane while holding',
  'modal.planeY': 'Axis or plane while holding',
  'modal.planeZ': 'Axis or plane while holding',
});

// Actions that only hold keys back while editing a mesh: Settings gives them no row.
const SETTINGS_HIDDEN_ACTIONS = Object.freeze(['mesh.noop']);

// A keymap whose tool keys do not pick an object up names its tools by the move they start.
const TOOL_LABELS_WITHOUT_GRAB = Object.freeze({ 'tool.translate': 'Move', 'tool.rotate': 'Rotate', 'tool.scale': 'Scale' });

/** The name of an action in the sheet and in Settings: a keymap whose tool keys only select a tool names them by the move they start. */
export function sheetLabelOf(keymap, item) {
  return keymap.toolKeysGrab ? item.label : TOOL_LABELS_WITHOUT_GRAB[item.id] ?? item.label;
}

/** The group title an action belongs to in the sheet. */
export function sheetGroupOf(actionId) {
  return GROUP_BY_ACTION[actionId] ?? GROUP_BY_PREFIX[actionId.split('.')[0]];
}

function keysOfAction(keymap, actionId, bindingCount) {
  const labels = [];
  for (let bindingIndex = 0; bindingIndex < bindingCount; bindingIndex += 1) {
    const label = keyLabel(keymap, actionId, bindingIndex);
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels.join(', ');
}

const MOUSE_VIEW_ACTION_IDS = Object.freeze(['view.orbit', 'view.pan']);

// One row per press of the map, so a changed press shows as its own line; the wheel is not in the map and always zooms.
function mouseMapRows(mouseMap) {
  const rows = mouseMap.map(row => ({ action: row.action, label: describeMouseAction(row.action), keys: formatMousePress(row), mouseRowId: row.id }));
  return {
    view: [...rows.filter(row => MOUSE_VIEW_ACTION_IDS.includes(row.action)), { label: 'Zoom', keys: 'Wheel' }],
    buttons: rows.filter(row => !MOUSE_VIEW_ACTION_IDS.includes(row.action)),
  };
}

function mouseRows(keymap) {
  const rows = shortcutRowsFor(keymap);
  return rows.slice(rows.length - keymap.mouse.length);
}

/**
 * The sheet as `[{ title, icon, rows: [{ label, keys, actionId? }] }]`: every action of the keymap that has a key, grouped by what a
 * person is doing. Settings reads the same groups with `includeUnbound`, so an action whose key was cleared can still be set again;
 * the mouse rows have no `actionId`, and the ones in the mouse map carry its `mouseRowId`.
 */
export function shortcutSheetGroups(keymap, { includeUnbound = false, omittedActionIds = [], mouseMap = DEFAULT_MOUSE_MAP } = {}) {
  const rowsByGroup = new Map(SHEET_GROUPS.map(group => [group.title, []]));
  for (const item of keymap.actions) {
    if (omittedActionIds.includes(item.id)) continue;
    if (item.bindings.length === 0 && !includeUnbound) continue;
    if (includeUnbound && SETTINGS_HIDDEN_ACTIONS.includes(item.id)) continue;
    const title = sheetGroupOf(item.id);
    if (!rowsByGroup.has(title)) throw new RangeError(`Keymap action "${item.id}" has no group in the shortcut sheet: add its id or prefix to studio-help.js.`);
    const label = sheetLabelOf(keymap, item);
    rowsByGroup.get(title).push({ label, keys: keysOfAction(keymap, item.id, item.bindings.length), actionId: item.id });
  }
  const mapRows = mouseMapRows(mouseMap);
  rowsByGroup.get('Mouse view').push(...mapRows.view.map(({ label, keys, mouseRowId }) => ({ label, keys, mouseRowId })));
  rowsByGroup.get('Mouse buttons').push(...mapRows.buttons.map(({ label, keys, mouseRowId }) => ({ label, keys, mouseRowId })));
  rowsByGroup.get('Mouse').push(
    { label: 'Add or remove from the selection', keys: 'Shift + click' },
    { label: 'Snap to a step or an angle', keys: 'Shift + drag' },
    { label: 'Object menu', keys: 'Right click' },
    { label: 'Scrub a number', keys: 'Drag X, Y or Z' },
    ...mouseRows(keymap).map(({ label, keys }) => ({ label, keys })),
  );
  return SHEET_GROUPS
    .map(group => ({ ...group, rows: rowsByGroup.get(group.title) }))
    .filter(group => group.rows.length > 0);
}

/** How many columns the sheet takes in a window this wide: four at desktop width so all groups fit on screen, tapering to one when narrow. */
export function sheetColumnCount(windowWidth) {
  if (windowWidth >= 1120) return 4;
  if (windowWidth >= 900) return 3;
  return windowWidth > 760 ? 2 : 1;
}

/** Splits the groups into `columnCount` columns, keeping their order and never cutting a group, so the tallest column is as short as it can be. */
export function balanceSheetColumns(groups, columnCount = 2) {
  const weight = group => group.rows.length + 1;
  const heightOf = (from, to) => groups.slice(from, to).reduce((sum, group) => sum + weight(group), 0);
  let best = null;
  const search = (cuts, from) => {
    if (cuts.length === columnCount - 1) {
      const bounds = [0, ...cuts, groups.length];
      const tallest = Math.max(...bounds.slice(1).map((end, index) => heightOf(bounds[index], end)));
      if (best === null || tallest < best.tallest) best = { tallest, bounds };
      return;
    }
    for (let cut = from; cut <= groups.length; cut += 1) search([...cuts, cut], cut);
  };
  search([], 0);
  return best.bounds.slice(1).map((end, index) => groups.slice(best.bounds[index], end));
}

/** Marks `element` with data-above and data-more while rows are hidden above or below its visible part, so fades can say that it scrolls. */
export function watchScrollFades(element) {
  const sync = () => {
    const hiddenBelow = (element.scrollHeight ?? 0) - (element.clientHeight ?? 0) - (element.scrollTop ?? 0);
    if (hiddenBelow > 1) element.dataset.more = 'true';
    else delete element.dataset.more;
    if ((element.scrollTop ?? 0) > 1) element.dataset.above = 'true';
    else delete element.dataset.above;
  };
  element.addEventListener('scroll', sync);
  return sync;
}

/** Opens the Studio guide through the host's `openExternal` hook, or in a new tab that cannot reach back into Studio. */
export function openStudioGuide({ openExternal, windowReference, url = STUDIO_GUIDE_URL } = {}) {
  if (typeof openExternal === 'function') return openExternal(url);
  return windowReference?.open?.(url, '_blank', 'noopener,noreferrer') ?? null;
}
