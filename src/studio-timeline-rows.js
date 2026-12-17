// The Animate timeline's dope-sheet rows: one row per animated property of the selected object (or every animated track
// across the scene in "All animated" mode), with keys as diamonds. Clicking selects a key, dragging retimes it, and the
// inline editor edits time, value, easing, or deletes the key as one undo step.
import { EASING_NAMES } from './easing.js';
import './studio-timeline-rows-styles.js';
import { eulerDegreesToQuaternion, quaternionToEulerDegrees } from './studio-controller.js';
import { nodeAnimatedEntries, POSE_PROPERTIES } from './studio-property-keys.js';
import { KEY_NUDGE_STEP, KEY_TIME_STEP, keyMarkerOffset, keyTimeFromPointer, snapKeyTime } from './studio-timeline-keys.js';
import { FREE_DRAG_GAP, FREE_DRAG_STEP, clampKeyDelta, dragReadoutText, keyHitRect, keyIdentity, movedTime, rectangleBetween, rectanglesOverlap, trackIdentity } from './studio-timeline-key-drag.js';
import { createRowToggles, timelineLocksFor } from './studio-timeline-row-toggles.js';
import { lockedRowMessage } from './studio-key-lock.js';

const DEFAULT_FPS = 24;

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
  waveTime: 'Wave Time',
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
  let boxState = null;
  let suppressClick = false;
  const locks = timelineLocksFor(controller, announce);
  // Every selected key by identity. `selection` is the one key the editor shows: set only while exactly one key is selected.
  let selectedKeys = new Map();
  let hiddenNodeIds = new Set();
  let playheads = [];
  // The summary lane of each part by group key, so a key drag can redraw its merged diamonds without rebuilding the rows.
  let summaryLanes = new Map();
  const collapsedGroups = new Set();

  let keyMarkers = [];
  const markerInfo = new WeakMap();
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

  function visibleEntries(recipe = null) {
    if (scope === 'all') {
      return controller.allPropertyKeys();
    }
    const nodeId = controller.selectedNodeId;
    if (!nodeId) {
      return [];
    }
    const tracks = (recipe ?? controller.exportRecipe()).motion?.tracks ?? [];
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

  function keyOf(target, time) {
    return { kind: target.kind, id: target.id, property: target.property, time };
  }

  function replaceSelection(keys) {
    selectedKeys = new Map(keys.map(key => [keyIdentity(key), key]));
    selection = keys.length === 1 ? { ...keys[0] } : null;
  }

  function isKeySelected(target, time) {
    return selectedKeys.has(keyIdentity(keyOf(target, time)));
  }

  function isTargetLocked(target) {
    return locks.isLocked(target);
  }

  function refuseLocked(target, action) {
    announce(lockedRowMessage(rowTitleFor(target, 'all'), action));
  }

  function selectKey(target, time) {
    replaceSelection([keyOf(target, time)]);
    run(() => controller.setMotionTime(time));
    notifySelection();
    sync(shownDuration);
  }

  function toggleKeyInSelection(target, time) {
    const identity = keyIdentity(keyOf(target, time));
    const keys = [...selectedKeys.values()];
    replaceSelection(selectedKeys.has(identity) ? keys.filter(key => keyIdentity(key) !== identity) : [...keys, keyOf(target, time)]);
    notifySelection();
    sync(shownDuration);
  }

  function retimeKey(target, fromTime, toTime) {
    if (sameTime(fromTime, toTime)) {
      return;
    }
    if (isTargetLocked(target)) {
      refuseLocked(target, 'moved');
      return;
    }
    run(() => {
      commitKeyUpdate(target, fromTime, { time: toTime });
      replaceSelection([keyOf(target, toTime)]);
      controller.setMotionTime(toTime);
      notifySelection();
    });
  }

  function deleteKey(target, time) {
    if (isTargetLocked(target)) {
      refuseLocked(target, 'deleted');
      return;
    }
    run(() => {
      commitKeyDelete(target, time);
      replaceSelection([]);
      notifySelection();
      announce(`Deleted the ${propertyTitle(target.property).toLowerCase()} key at ${time.toFixed(2)} s`);
    });
  }

  /** Deletes every selected key that is not locked as one undo step. */
  function deleteSelectedKeys() {
    const keys = [...selectedKeys.values()];
    const deletable = keys.filter(key => !isTargetLocked(key));
    if (deletable.length === 0) {
      refuseLocked(keys[0], 'deleted');
      return;
    }
    run(() => {
      controller.deleteChannelKeyframes(deletable.map(key => ({ target: key, time: key.time })));
      replaceSelection(keys.filter(key => isTargetLocked(key)));
      notifySelection();
      announce(`Deleted ${deletable.length} key${deletable.length === 1 ? '' : 's'}`);
    });
    sync(shownDuration, { force: true });
  }

  function finishDrag(commit) {
    const finished = dragState;
    if (!finished) {
      return;
    }
    dragState = null;
    documentReference.removeEventListener('keydown', cancelDragOnEscape, true);
    rowsElement.dataset.dragging = 'false';
    finished.readout?.remove();
    if (finished.moved) {
      suppressClick = true;
      setTimeout(() => {
        suppressClick = false;
      }, 0);
    }
    if (commit && finished.moved && finished.delta !== 0) {
      commitMoves(finished);
    } else {
      for (const moving of finished.moving) {
        moving.marker.style.insetInlineStart = keyMarkerOffset(moving.time, finished.duration);
      }
    }
    sync(shownDuration, { force: finished.moved });
  }

  /** Moves every dragged key by one delta as one undo step. The keys leading the drag go first, so none lands on a key still waiting to move. */
  function commitMoves(finished) {
    const { moving, delta } = finished;
    const ordered = [...moving].sort((first, second) => (delta > 0 ? second.time - first.time : first.time - second.time));
    const moves = ordered.map(entry => ({ target: entry.target, time: entry.time, toTime: movedTime(entry.time, delta) }));
    const stayingSelected = [...selectedKeys.values()].filter(isTargetLocked);
    run(() => {
      controller.moveChannelKeyframes(moves);
      replaceSelection([...stayingSelected, ...moves.map(move => keyOf(move.target, move.toTime))]);
      controller.setMotionTime(movedTime(finished.time, delta));
      notifySelection();
    });
  }

  function paintSelection(identities = new Set(selectedKeys.keys())) {
    for (const marker of keyMarkers) {
      const info = markerInfo.get(marker);
      marker.setAttribute('aria-pressed', identities.has(keyIdentity(keyOf(info.target, info.time))) ? 'true' : 'false');
    }
  }

  function fixedTimesByTrack() {
    const moving = new Set([...selectedKeys.values()].filter(key => !isTargetLocked(key)).map(keyIdentity));
    const fixed = new Map();
    for (const entry of visibleEntries()) {
      const track = trackIdentity(entry);
      const times = entry.keys.filter(key => !moving.has(keyIdentity(keyOf(entry, key.time)))).map(key => key.time);
      fixed.set(track, times);
    }
    return fixed;
  }

  function beginKeyDrag(event, marker, target, time, duration, lane) {
    if (event.button !== 0 || event.shiftKey) {
      return;
    }
    if (isTargetLocked(target)) {
      refuseLocked(target, 'moved');
      return;
    }
    if (!isKeySelected(target, time)) {
      replaceSelection([keyOf(target, time)]);
      paintSelection();
    }
    const moving = keyMarkers
      .map(candidate => ({ marker: candidate, ...markerInfo.get(candidate) }))
      .filter(candidate => isKeySelected(candidate.target, candidate.time) && !isTargetLocked(candidate.target))
      .map(candidate => ({ ...candidate, track: trackIdentity(candidate.target) }));
    const fps = controller.exportRecipe().output?.fps ?? DEFAULT_FPS;
    dragState = {
      marker, lane, target, time, duration, startX: event.clientX, moved: false, delta: 0, fps,
      laneBox: lane.getBoundingClientRect(), moving, fixedByTrack: fixedTimesByTrack(), readout: null,
    };
    rowsElement.dataset.dragging = 'true';
    marker.setPointerCapture?.(event.pointerId);
    documentReference.addEventListener('keydown', cancelDragOnEscape, true);
  }

  function showReadout(text) {
    if (!dragState.readout) {
      dragState.readout = createElement(documentReference, 'span', { className: 'crucible-studio-keydrag-readout', attributes: { 'aria-hidden': 'true' } });
      dragState.lane.append(dragState.readout);
    }
    dragState.readout.textContent = text;
    dragState.readout.style.insetInlineStart = dragState.marker.style.insetInlineStart;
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
    const { laneBox, duration, fps } = dragState;
    const timeAt = clientX => keyTimeFromPointer({ clientX, left: laneBox.left, width: laneBox.width, duration });
    const free = event.altKey === true;
    dragState.delta = clampKeyDelta({
      moving: dragState.moving,
      fixedByTrack: dragState.fixedByTrack,
      duration,
      rawDelta: timeAt(event.clientX) - timeAt(dragState.startX),
      unit: free ? FREE_DRAG_STEP : 1 / fps,
      minGap: free ? FREE_DRAG_GAP : 1 / fps,
    });
    for (const moving of dragState.moving) {
      moving.marker.style.insetInlineStart = keyMarkerOffset(movedTime(moving.time, dragState.delta), duration);
    }
    followDragInSummaries();
    showReadout(dragReadoutText(dragState.delta, { fps, free }));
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
      if (selectedKeys.size > 1 && isKeySelected(target, time)) {
        deleteSelectedKeys();
      } else {
        deleteKey(target, time);
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation();
    }
  }

  function createKeyMarker({ target, time, duration, lane }) {
    const title = rowTitleFor(target, scope);
    const label = `${title} key at ${time.toFixed(2)} s`;
    const pressed = isKeySelected(target, time);
    const marker = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-lane-key',
      title: label,
      dataset: { property: target.property, kind: target.kind, targetId: target.id ?? '', time: String(time) },
      attributes: { 'aria-label': label, 'aria-pressed': pressed ? 'true' : 'false' },
    });
    marker.style.insetInlineStart = keyMarkerOffset(time, duration);
    keyMarkers.push(marker);
    markerInfo.set(marker, { target, time, lane, duration });
    marker.addEventListener('click', event => {
      if (suppressClick) {
        return;
      }
      if (isTargetLocked(target)) {
        refuseLocked(target, 'selected');
      } else if (event.shiftKey) {
        toggleKeyInSelection(target, time);
      } else {
        selectKey(target, time);
      }
    });
    marker.addEventListener('keydown', event => handleKeydown(event, target, time, duration));
    marker.addEventListener('pointerdown', event => beginKeyDrag(event, marker, target, time, duration, lane));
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
    const toggles = createRowToggles({
      documentReference, createElement, createIconButton, controller, locks, channel: target, name: titleText, onChange: forceSync,
      muteState: entry.muted ? 'all' : 'none', onMute: muted => setMuted([target], muted),
    });
    return createElement(
      documentReference,
      'div',
      {
        className: 'crucible-studio-keyrow',
        dataset: { property: entry.property, kind: entry.kind, targetId: entry.id ?? '', muted: entry.muted ? 'true' : 'false', locked: isTargetLocked(target) ? 'true' : 'false' },
      },
      createElement(documentReference, 'span', { className: 'crucible-studio-keyrow-title', textContent: propertyTitle(entry.property), title: titleText }, toggles),
      lane,
    );
  }

  const channelTarget = ({ kind, id, property }) => ({ kind, id, property });

  function muteStateOf(group) {
    const mutedCount = group.entries.filter(entry => entry.muted).length;
    if (mutedCount === 0) return 'none';
    return mutedCount === group.entries.length ? 'all' : 'some';
  }

  function setMuted(targets, muted) {
    run(() => controller.setTracksMuted(targets, muted));
  }

  function forceSync() {
    sync(shownDuration, { force: true });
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

  /** The merged diamonds of a part: one per distinct time over its channels, with `shifts` (key identity to new time) applied. */
  function mergedMarks(group, duration, shifts) {
    const times = group.entries.flatMap(entry => entry.keys.map(key => shifts.get(keyIdentity(keyOf(entry, key.time))) ?? key.time));
    return [...new Set(times)].map(time => {
      const merged = createElement(documentReference, 'span', { className: 'crucible-studio-lane-key-merged', dataset: { time: String(time) }, attributes: { 'aria-hidden': 'true' } });
      merged.style.insetInlineStart = keyMarkerOffset(time, duration);
      return merged;
    });
  }

  /** Moves the merged diamonds of every part a drag touches, so a summary row follows its keys while they are dragged. */
  function followDragInSummaries() {
    const { moving, delta, duration } = dragState;
    const shifts = new Map(moving.map(entry => [keyIdentity(keyOf(entry.target, entry.time)), movedTime(entry.time, delta)]));
    const touched = new Set(moving.map(entry => `${entry.target.kind}:${entry.target.id ?? ''}`));
    for (const groupKey of touched) {
      const summary = summaryLanes.get(groupKey);
      summary?.lane.querySelectorAll('.crucible-studio-lane-key-merged').forEach(mark => mark.remove());
      summary?.lane.append(...mergedMarks(summary.group, duration, shifts));
    }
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
      createRowToggles({
        documentReference, createElement, createIconButton, controller, locks, group, name: group.name, hidden: hiddenNodeIds.has(group.id), onChange: forceSync,
        muteState: muteStateOf(group), onMute: muted => setMuted(group.entries.map(channelTarget), muted),
      }),
    );
    title.addEventListener('click', () => selectGroupPart(group));
    const lane = createElement(documentReference, 'div', { className: 'crucible-studio-keylane' });
    summaryLanes.set(group.key, { lane, group });
    lane.append(...mergedMarks(group, duration, new Map()));
    return createElement(
      documentReference,
      'div',
      {
        className: 'crucible-studio-keyrow crucible-studio-keygroup',
        dataset: {
          group: group.key,
          collapsed: collapsed ? 'true' : 'false',
          selected: isGroupSelected(group) ? 'true' : 'false',
          locked: locks.isGroupLocked(group) ? 'true' : 'false',
          muted: muteStateOf(group) === 'all' ? 'true' : 'false',
          hidden: hiddenNodeIds.has(group.id) ? 'true' : 'false',
        },
      },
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
      row.dataset.hidden = hiddenNodeIds.has(group.id) ? 'true' : 'false';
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
    editorElement.hidden = !key || isTargetLocked(entry);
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
        replaceSelection([{ ...target, time: patch.time }]);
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

  function keyHitsOnScreen() {
    const laneBoxes = new Map();
    return keyMarkers.map(marker => {
      const { target, time, lane, duration } = markerInfo.get(marker);
      if (!laneBoxes.has(lane)) {
        laneBoxes.set(lane, lane.getBoundingClientRect());
      }
      const box = laneBoxes.get(lane);
      const rect = keyHitRect({ time, duration, laneLeft: box.left, laneWidth: box.width, laneTop: box.top, laneHeight: box.height });
      return { key: keyOf(target, time), rect, locked: isTargetLocked(target) };
    });
  }

  function beginBoxSelect(event) {
    const clicked = event.target;
    if (event.button !== 0 || dragState || boxState || !clicked?.closest || clicked.closest('button') || !clicked.closest('.crucible-studio-keylane')) {
      return;
    }
    const rowsBox = rowsElement.getBoundingClientRect();
    boxState = {
      startX: event.clientX, startY: event.clientY, rowsBox, hits: keyHitsOnScreen(), moved: false, rectangle: null, picked: [],
      base: event.shiftKey ? [...selectedKeys.values()] : [], additive: event.shiftKey === true,
    };
    rowsElement.setPointerCapture?.(event.pointerId);
    documentReference.addEventListener('keydown', cancelBoxOnEscape, true);
  }

  function moveBoxSelect(event) {
    if (!boxState || (!boxState.moved && Math.hypot(event.clientX - boxState.startX, event.clientY - boxState.startY) < DRAG_THRESHOLD_PIXELS)) {
      return;
    }
    boxState.moved = true;
    const covered = rectangleBetween(boxState.startX, boxState.startY, event.clientX, event.clientY);
    if (!boxState.rectangle) {
      boxState.rectangle = createElement(documentReference, 'span', { className: 'crucible-studio-keybox', attributes: { 'aria-hidden': 'true' } });
      rowsElement.append(boxState.rectangle);
    }
    const { rowsBox } = boxState;
    const style = boxState.rectangle.style;
    style.insetInlineStart = `${covered.left - rowsBox.left}px`;
    style.insetBlockStart = `${covered.top - rowsBox.top}px`;
    style.inlineSize = `${covered.right - covered.left}px`;
    style.blockSize = `${covered.bottom - covered.top}px`;
    boxState.picked = boxState.hits.filter(hit => !hit.locked && rectanglesOverlap(hit.rect, covered)).map(hit => hit.key);
    paintSelection(new Set([...boxState.base, ...boxState.picked].map(keyIdentity)));
  }

  function finishBoxSelect(commit) {
    const finished = boxState;
    if (!finished) {
      return;
    }
    boxState = null;
    documentReference.removeEventListener('keydown', cancelBoxOnEscape, true);
    finished.rectangle?.remove();
    if (commit && (finished.moved || !finished.additive)) {
      replaceSelection(finished.moved ? [...finished.base, ...finished.picked] : []);
      notifySelection();
    }
    sync(shownDuration, { force: true });
    if (commit && finished.moved) {
      rowsElement.querySelector('.crucible-studio-lane-key[aria-pressed="true"]')?.focus?.({ preventScroll: true });
    }
  }

  function cancelBoxOnEscape(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finishBoxSelect(false);
    }
  }

  rowsElement.addEventListener('pointerdown', beginBoxSelect);
  rowsElement.addEventListener('pointermove', moveBoxSelect);
  rowsElement.addEventListener('pointerup', () => finishBoxSelect(true));
  rowsElement.addEventListener('pointercancel', () => finishBoxSelect(false));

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
    if (dragState || boxState) {
      return;
    }
    const recipe = controller.exportRecipe();
    const entries = visibleEntries(recipe);
    const presentKeys = new Set(entries.flatMap(entry => entry.keys.map(key => keyIdentity(keyOf(entry, key.time)))));
    const keptKeys = [...selectedKeys.values()].filter(key => presentKeys.has(keyIdentity(key)));
    if (keptKeys.length !== selectedKeys.size || (selection && !selectedKey(selectedEntry(entries)))) {
      replaceSelection(keptKeys);
      notifySelection();
    }
    locks.prune(new Set(recipe.nodes.map(node => node.id)));
    hiddenNodeIds = new Set(recipe.nodes.filter(node => node.visible === false).map(node => node.id));
    const signature = JSON.stringify([scope, controller.selectedNodeId, duration, [...selectedKeys.keys()], entries, [...collapsedGroups], locks.signature(), [...hiddenNodeIds]]);
    if (force || signature !== shownSignature) {
      shownSignature = signature;
      playheads = [];
      summaryLanes = new Map();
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

  return {
    rowsElement,
    editorElement,
    setScope,
    getScope,
    getSelectedTrack,
    getSelectedKeys: () => [...selectedKeys.values()],
    sync,
  };
}
