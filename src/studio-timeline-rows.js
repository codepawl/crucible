// The Animate timeline's dope-sheet rows: one row per animated property of the selected object (or every animated track
// across the scene in "All animated" mode), with keys as diamonds. Clicking selects a key, dragging retimes it, and the
// inline editor edits time, value, easing, or deletes the key as one undo step.
import { EASING_NAMES } from './easing.js';
import './studio-timeline-rows-styles.js';
import { eulerDegreesToQuaternion, quaternionToEulerDegrees } from './studio-controller.js';
import { nodeAnimatedEntries, POSE_PROPERTIES } from './studio-property-keys.js';
import { KEY_NUDGE_STEP, KEY_TIME_STEP, keyMarkerOffset, keyTimeFromPointer, snapKeyTime } from './studio-timeline-keys.js';

const ROW_TITLES = Object.freeze({
  translation: 'Position',
  rotation: 'Rotation',
  scale: 'Scale',
  visible: 'Visible',
  opacity: 'Opacity',
  color: 'Color',
  emissiveColor: 'Emissive',
  emission: 'Emission',
  metallic: 'Metallic',
  roughness: 'Roughness',
  eye: 'Camera Eye',
  target: 'Camera Target',
  fov: 'FOV',
  roll: 'Roll',
  weight: 'Weight',
  position: 'Position',
  direction: 'Direction',
  intensity: 'Intensity',
  oceanTime: 'Ocean Time',
});
const KIND_LABELS = Object.freeze({
  camera: 'Camera',
  sun: 'Sun',
  environment: 'World',
  effects: 'Effects',
});
const AXIS_NAMES = Object.freeze(['X', 'Y', 'Z']);
const KEY_TIME_TOLERANCE = 0.005;
const DRAG_THRESHOLD_PIXELS = 3;
const NUDGE_DIRECTION_BY_KEY = Object.freeze({ ArrowLeft: -1, ArrowRight: 1 });
const LINEAR_EASING = 'linear';
const DOPE_SHEET_SCOPES = Object.freeze(['selected', 'all']);

function sameTime(first, second) {
  return Math.abs(first - second) < KEY_TIME_TOLERANCE;
}

function sameTrack(first, second) {
  return Boolean(first && second && first.kind === second.kind && first.id === second.id && first.property === second.property);
}

function propertyTitle(property) {
  return ROW_TITLES[property] ?? property;
}

function groupNameFor(entry) {
  return entry.id ?? KIND_LABELS[entry.kind] ?? entry.kind;
}

function groupKeyFor(entry) {
  return `${entry.kind}:${entry.id ?? ''}`;
}

/** The entries of one part together, in the order the parts first appear. */
function groupEntries(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = groupKeyFor(entry);
    if (!groups.has(key)) {
      groups.set(key, { key, kind: entry.kind, id: entry.id ?? null, name: groupNameFor(entry), entries: [] });
    }
    groups.get(key).entries.push(entry);
  }
  return [...groups.values()];
}

function rowTitleFor(entry, scope) {
  const title = propertyTitle(entry.property);
  if (scope !== 'all') {
    return title;
  }
  return `${groupNameFor(entry)}: ${title}`;
}

/** The numbers an editor shows for a key value: rotation as degrees, scalars as [value], vectors as they are. */
export function keyValueForEditor(property, value) {
  if (property === 'rotation') {
    return quaternionToEulerDegrees(value);
  }
  return typeof value === 'number' ? [value] : value;
}

/** The key value a controller stores for editor numbers: the inverse of keyValueForEditor. */
export function keyValueFromEditor(property, numbers, scalar = false) {
  if (property === 'rotation') {
    return eulerDegreesToQuaternion(numbers);
  }
  return scalar ? numbers[0] : numbers;
}

export function createTimelineRows({
  documentReference,
  createElement,
  createIcon,
  createIconButton,
  controller,
  announce,
  isDeleteKey,
  initialScope = 'selected',
  onSelectionChange = null,
}) {
  let scope = DOPE_SHEET_SCOPES.includes(initialScope) ? initialScope : 'selected';
  let selection = null;
  let shownSignature = '';
  let shownDuration = 4;
  let dragState = null;
  let suppressClick = false;
  let playheads = [];
  const collapsedGroups = new Set();

  let keyMarkers = [];
  let placedAt = '';
  const rowsElement = createElement(documentReference, 'div', { className: 'crucible-studio-keyrows', attributes: { role: 'group', 'aria-label': 'Keys' } });
  const timeInput = createElement(documentReference, 'input', { type: 'number', step: String(KEY_TIME_STEP), min: '0', attributes: { 'aria-label': 'Key time in seconds' } });
  const valueInputs = AXIS_NAMES.map(axis => createElement(documentReference, 'input', { type: 'number', step: '0.05', attributes: { 'aria-label': `Key ${axis}` } }));
  const easingSelect = createElement(documentReference, 'select', { attributes: { 'aria-label': 'Key easing' } });
  const deleteButton = createIconButton('remove', 'Delete key', { className: 'crucible-studio-mini-btn' });
  // Each field carries a short visible label, in the same compact label and field pairing as the settings.
  function labelledField(labelText, control, extraClass = '') {
    const label = createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: labelText });
    const field = createElement(documentReference, 'label', { className: `crucible-studio-timeline-group crucible-studio-keyfield ${extraClass}`.trim() }, label, control);
    return { field, label };
  }
  const timeField = labelledField('Time (s)', timeInput);
  const valueFields = valueInputs.map((input, index) => labelledField(AXIS_NAMES[index].toUpperCase(), input));
  const easingField = labelledField('Easing', easingSelect, 'crucible-studio-keyfield-easing');
  const editorElement = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-keyeditor', hidden: true, attributes: { role: 'group', 'aria-label': 'Key' } },
    timeField.field,
    ...valueFields.map(entry => entry.field),
    easingField.field,
    deleteButton,
  );

  function visibleEntries() {
    if (scope === 'all') {
      return controller.allPropertyKeys();
    }
    const nodeId = controller.selectedNodeId;
    if (!nodeId) {
      return [];
    }
    const tracks = controller.exportRecipe().motion?.tracks ?? [];
    return nodeAnimatedEntries(tracks, nodeId);
  }

  function selectedEntry(entries = visibleEntries()) {
    return selection ? entries.find(entry => sameTrack(entry, selection)) ?? null : null;
  }

  function selectedKey(entry = selectedEntry()) {
    return entry?.keys.find(key => sameTime(key.time, selection.time)) ?? null;
  }

  function notifySelection() {
    onSelectionChange?.(selection ? { kind: selection.kind, id: selection.id, property: selection.property } : null);
  }

  function run(change) {
    try {
      change();
    } catch (error) {
      announce(error);
    }
  }

  function isLegacyPoseTrack(target) {
    return target.kind === 'node' && POSE_PROPERTIES.includes(target.property);
  }

  function commitKeyUpdate(target, fromTime, patch) {
    if (isLegacyPoseTrack(target)) {
      controller.updatePropertyKeyframe(target.id, target.property, fromTime, patch);
    } else {
      controller.updateChannelKeyframe(target, fromTime, patch);
    }
  }

  function commitKeyDelete(target, time) {
    if (isLegacyPoseTrack(target)) {
      controller.deletePropertyKeyframe(target.id, target.property, time);
    } else {
      controller.deleteChannelKeyframe(target, time);
    }
  }

  function selectKey(target, time) {
    selection = { kind: target.kind, id: target.id, property: target.property, time };
    run(() => controller.setMotionTime(time));
    notifySelection();
    sync(shownDuration);
  }

  function retimeKey(target, fromTime, toTime) {
    if (sameTime(fromTime, toTime)) {
      return;
    }
    run(() => {
      commitKeyUpdate(target, fromTime, { time: toTime });
      selection = { kind: target.kind, id: target.id, property: target.property, time: toTime };
      controller.setMotionTime(toTime);
      notifySelection();
    });
  }

  function deleteKey(target, time) {
    run(() => {
      commitKeyDelete(target, time);
      selection = null;
      notifySelection();
      announce(`Deleted the ${propertyTitle(target.property).toLowerCase()} key at ${time.toFixed(2)} s`);
    });
  }

  function finishDrag(commit) {
    const finished = dragState;
    if (!finished) {
      return;
    }
    dragState = null;
    documentReference.removeEventListener('keydown', cancelDragOnEscape, true);
    if (finished.moved) {
      suppressClick = true;
      setTimeout(() => {
        suppressClick = false;
      }, 0);
    }
    if (commit && finished.moved) {
      retimeKey(finished.target, finished.time, finished.previewTime);
    } else {
      finished.marker.style.insetInlineStart = keyMarkerOffset(finished.time, finished.duration);
    }
    sync(shownDuration, { force: finished.moved });
  }

  function cancelDragOnEscape(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finishDrag(false);
    }
  }

  function moveDrag(event) {
    if (!dragState || (!dragState.moved && Math.abs(event.clientX - dragState.startX) < DRAG_THRESHOLD_PIXELS)) {
      return;
    }
    dragState.moved = true;
    const lane = dragState.lane.getBoundingClientRect();
    const rawTime = keyTimeFromPointer({ clientX: event.clientX, left: lane.left, width: lane.width, duration: dragState.duration });
    dragState.previewTime = snapKeyTime(rawTime, dragState.duration);
    dragState.marker.style.insetInlineStart = keyMarkerOffset(dragState.previewTime, dragState.duration);
  }

  function handleKeydown(event, target, time, duration) {
    const direction = NUDGE_DIRECTION_BY_KEY[event.key];
    if (direction !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      retimeKey(target, time, snapKeyTime(time + direction * (event.shiftKey ? KEY_TIME_STEP : KEY_NUDGE_STEP), duration));
    } else if (isDeleteKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      deleteKey(target, time);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation();
    }
  }

  function createKeyMarker({ target, time, duration, lane }) {
    const title = rowTitleFor(target, scope);
    const label = `${title} key at ${time.toFixed(2)} s`;
    const pressed = sameTrack(selection, target) && sameTime(selection.time, time);
    const marker = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-lane-key',
      title: label,
      dataset: { property: target.property, kind: target.kind, targetId: target.id ?? '', time: String(time) },
      attributes: { 'aria-label': label, 'aria-pressed': pressed ? 'true' : 'false' },
    });
    marker.style.insetInlineStart = keyMarkerOffset(time, duration);
    keyMarkers.push(marker);
    marker.addEventListener('click', () => {
      if (!suppressClick) {
        selectKey(target, time);
      }
    });
    marker.addEventListener('keydown', event => handleKeydown(event, target, time, duration));
    marker.addEventListener('pointerdown', event => {
      if (event.button !== 0) {
        return;
      }
      dragState = { marker, lane, target, time, duration, startX: event.clientX, moved: false, previewTime: time };
      marker.setPointerCapture?.(event.pointerId);
      documentReference.addEventListener('keydown', cancelDragOnEscape, true);
    });
    marker.addEventListener('pointermove', moveDrag);
    marker.addEventListener('pointerup', () => finishDrag(true));
    marker.addEventListener('pointercancel', () => finishDrag(false));
    marker.addEventListener('lostpointercapture', () => finishDrag(false));
    return marker;
  }

  function createRow(entry, duration) {
    const target = { kind: entry.kind, id: entry.id, property: entry.property };
    const lane = createElement(documentReference, 'div', { className: 'crucible-studio-keylane' });
    const playhead = createElement(documentReference, 'span', { className: 'crucible-studio-keyplayhead', attributes: { 'aria-hidden': 'true' } });
    playheads.push(playhead);
    lane.append(playhead, ...entry.keys.map(key => createKeyMarker({ target, time: key.time, duration, lane })));
    const titleText = rowTitleFor(entry, scope);
    return createElement(
      documentReference,
      'div',
      {
        className: 'crucible-studio-keyrow',
        dataset: { property: entry.property, kind: entry.kind, targetId: entry.id ?? '' },
      },
      createElement(documentReference, 'span', { className: 'crucible-studio-keyrow-title', textContent: propertyTitle(entry.property), title: titleText }),
      lane,
    );
  }

  function toggleGroup(group) {
    if (collapsedGroups.has(group.key)) {
      collapsedGroups.delete(group.key);
    } else {
      collapsedGroups.add(group.key);
    }
    sync(shownDuration, { force: true });
  }

  function selectGroupPart(group) {
    if (group.kind === 'node' && group.id) {
      run(() => controller.selectNode(group.id));
    }
  }

  function isGroupSelected(group) {
    return group.kind === 'node' && group.id !== null && group.id === controller.selectedNodeId;
  }

  /** One header row per part: collapse arrow, name, keyed-channel count, and the merged keys of its channels, collapsed or not. */
  function createGroupHeader(group, duration) {
    const collapsed = collapsedGroups.has(group.key);
    const arrow = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-keygroup-arrow',
      attributes: { 'aria-expanded': collapsed ? 'false' : 'true', 'aria-label': `${collapsed ? 'Expand' : 'Collapse'} ${group.name}` },
    });
    arrow.addEventListener('click', event => {
      event.stopPropagation();
      toggleGroup(group);
    });
    const count = group.entries.length;
    const title = createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-keyrow-title crucible-studio-keygroup-title', title: group.name },
      arrow,
      createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-keygroup-name', textContent: group.name, title: `Select ${group.name}` }),
      createElement(documentReference, 'span', { className: 'crucible-studio-keygroup-count', textContent: String(count), title: `${count} keyed channel${count === 1 ? '' : 's'}` }),
    );
    title.addEventListener('click', () => selectGroupPart(group));
    const lane = createElement(documentReference, 'div', { className: 'crucible-studio-keylane' });
    const times = [...new Set(group.entries.flatMap(entry => entry.keys.map(key => key.time)))];
    lane.append(...times.map(time => {
      const merged = createElement(documentReference, 'span', { className: 'crucible-studio-lane-key-merged', dataset: { time: String(time) }, attributes: { 'aria-hidden': 'true' } });
      merged.style.insetInlineStart = keyMarkerOffset(time, duration);
      return merged;
    }));
    return createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-keyrow crucible-studio-keygroup', dataset: { group: group.key, collapsed: collapsed ? 'true' : 'false', selected: isGroupSelected(group) ? 'true' : 'false' } },
      title,
      lane,
    );
  }

  function createGroupRows(group, duration) {
    const header = createGroupHeader(group, duration);
    if (collapsedGroups.has(group.key)) {
      return [header];
    }
    const selected = isGroupSelected(group);
    const rows = group.entries.map(entry => {
      const row = createRow(entry, duration);
      row.dataset.selected = selected ? 'true' : 'false';
      return row;
    });
    return [header, ...rows];
  }

  // The playheads and the on-playhead marks move only when the time or the duration changed since they were last placed.
  function placePlayheads(duration) {
    const placement = `${controller.motionTime}|${duration}`;
    if (placement === placedAt) {
      return;
    }
    placedAt = placement;
    for (const playhead of playheads) {
      playhead.style.insetInlineStart = keyMarkerOffset(controller.motionTime, duration);
    }
    for (const marker of keyMarkers) {
      marker.dataset.onPlayhead = sameTime(Number(marker.dataset.time), controller.motionTime) ? 'true' : 'false';
    }
  }

  function easingOptionsFor(currentEasing) {
    const names = [LINEAR_EASING, ...EASING_NAMES.filter(name => name !== LINEAR_EASING)];
    if (!names.includes(currentEasing)) {
      names.push(currentEasing);
    }
    return names.map(name => createElement(documentReference, 'option', { value: name, textContent: name }));
  }

  function syncEditor(entries) {
    const entry = selectedEntry(entries);
    const key = entry ? selectedKey(entry) : null;
    editorElement.hidden = !key;
    if (!key) {
      return;
    }
    const easing = key.easing ?? LINEAR_EASING;
    const isScalar = typeof key.value === 'number';
    const numbers = keyValueForEditor(entry.property, key.value);
    timeInput.value = String(key.time);
    valueInputs.forEach((input, index) => {
      const shown = !isScalar || index === 0;
      input.hidden = !shown;
      valueFields[index].field.hidden = !shown;
      valueFields[index].label.textContent = isScalar ? 'Value' : AXIS_NAMES[index].toUpperCase();
      if (shown) {
        input.value = String(numbers[index]);
      }
    });
    easingSelect.replaceChildren(...easingOptionsFor(easing));
    easingSelect.value = easing;
    easingSelect.disabled = !entry.canEase;
  }

  function editSelectedKey(buildPatch) {
    const entry = selectedEntry();
    const key = entry ? selectedKey(entry) : null;
    if (!entry || !key) {
      return;
    }
    const target = { kind: entry.kind, id: entry.id, property: entry.property };
    const isScalar = typeof key.value === 'number';
    run(() => {
      const patch = buildPatch(entry.property, isScalar);
      commitKeyUpdate(target, selection.time, patch);
      if (patch.time !== undefined) {
        selection = { ...target, time: patch.time };
        controller.setMotionTime(patch.time);
      }
    });
    sync(shownDuration, { force: true });
  }

  timeInput.addEventListener('change', () => editSelectedKey(() => ({ time: snapKeyTime(Number(timeInput.value), Math.max(shownDuration, Number(timeInput.value))) })));
  valueInputs.forEach(input => input.addEventListener('change', () => editSelectedKey((property, isScalar) => ({
    value: keyValueFromEditor(property, valueInputs.map(valueInput => Number(valueInput.value)), isScalar),
  }))));
  easingSelect.addEventListener('change', () => editSelectedKey(() => ({ easing: easingSelect.value === LINEAR_EASING ? null : easingSelect.value })));
  deleteButton.addEventListener('click', () => {
    if (selection) {
      deleteKey(selection, selection.time);
    }
  });

  function setScope(nextScope) {
    if (!DOPE_SHEET_SCOPES.includes(nextScope)) {
      throw new RangeError(`Timeline scope must be "selected" or "all", got ${JSON.stringify(nextScope)}.`);
    }
    if (scope === nextScope) {
      return scope;
    }
    scope = nextScope;
    sync(shownDuration, { force: true });
    return scope;
  }

  function getScope() {
    return scope;
  }

  function getSelectedTrack() {
    return selection ? { kind: selection.kind, id: selection.id, property: selection.property } : null;
  }

  /** Rebuilds the rows when the visible keys, scope, duration or selected key change, and moves the playheads. */
  function sync(duration, { force = false } = {}) {
    shownDuration = duration;
    if (dragState) {
      return;
    }
    const entries = visibleEntries();
    if (selection && !selectedKey(selectedEntry(entries))) {
      selection = null;
      notifySelection();
    }
    const signature = JSON.stringify([scope, controller.selectedNodeId, duration, selection, entries, [...collapsedGroups]]);
    if (force || signature !== shownSignature) {
      shownSignature = signature;
      playheads = [];
      keyMarkers = [];
      placedAt = '';
      const keptFocus = documentReference.activeElement?.closest?.('.crucible-studio-keyrows') ?? null;
      rowsElement.replaceChildren(...groupEntries(entries).flatMap(group => createGroupRows(group, duration)));
      syncEditor(entries);
      if (keptFocus) {
        (rowsElement.querySelector('.crucible-studio-lane-key[aria-pressed="true"]') ?? rowsElement.querySelector('.crucible-studio-lane-key'))?.focus();
      }
    }
    rowsElement.hidden = entries.length === 0;
    placePlayheads(duration);
  }

  return { rowsElement, editorElement, setScope, getScope, getSelectedTrack, sync };
}
