// An in-between key: for each channel of a node that has a key before and after a time, a key at that time a chosen
// fraction of the way from the previous key to the next one, whatever easing the segment has.
import { quat } from 'gl-matrix';
import { stripKeyHandleTypes } from './animation-key-handles.js';
import {
  BLEND_FACTOR_RANGE,
  BREAKDOWN_FACTOR_RANGE,
  PUSH_FACTOR_RANGE,
  RELAX_FACTOR_RANGE,
  blendToNeighbourKeys,
  breakdownKeys,
  pushKeys,
  relaxKeys,
} from './animation-key-inbetweens.js';
import { nodeTracksOf, validatedKeyTime } from './studio-node-poses.js';
import { KEYFRAME_TIME_TOLERANCE } from './studio-property-keys.js';
import { registerStudioStyle } from './studio-registry.js';
import { roundValue, roundVector } from './studio-rounding.js';

export const DEFAULT_IN_BETWEEN_FACTOR = 0.5;

// Channels whose values blend: a switch (`visible`) has nothing between its two states, and a spline key carries tangents a blend cannot make.
const BLENDABLE_PROPERTIES = Object.freeze(['translation', 'rotation', 'scale', 'opacity']);

export function validatedInBetweenFactor(factor = DEFAULT_IN_BETWEEN_FACTOR) {
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0 || factor > 1) {
    throw new RangeError(`factor must be a number from 0 to 1 (0.5 is halfway), got ${JSON.stringify(factor)}.`);
  }
  return factor;
}

function blendedValue(property, previousValue, nextValue, factor) {
  if (property === 'rotation') {
    return roundVector(quat.slerp(quat.create(), previousValue, nextValue, factor));
  }
  if (typeof previousValue === 'number') {
    return roundValue(previousValue + (nextValue - previousValue) * factor);
  }
  return roundVector(previousValue.map((component, axis) => component + (nextValue[axis] - component) * factor));
}

function keyBefore(keyframes, time) {
  return keyframes.filter(keyframe => keyframe.time < time - KEYFRAME_TIME_TOLERANCE).at(-1);
}

function keyAfter(keyframes, time) {
  return keyframes.find(keyframe => keyframe.time > time + KEYFRAME_TIME_TOLERANCE);
}

function canBlend(track) {
  return BLENDABLE_PROPERTIES.includes(track.property) && track.interpolation !== 'CUBICSPLINE';
}

/** Copies of `tracks` with the node's in-between keys written at `time`; throws when no channel has a key on each side. */
export function insertInBetweenKeysInTracks(tracks, nodeId, time, factor = DEFAULT_IN_BETWEEN_FACTOR) {
  const amount = validatedInBetweenFactor(factor);
  const nextTracks = tracks.map(track => structuredClone(track));
  let written = 0;
  for (const track of nodeTracksOf(nextTracks, nodeId).filter(canBlend)) {
    const previous = keyBefore(track.keyframes, time);
    const next = keyAfter(track.keyframes, time);
    if (!previous || !next) {
      continue;
    }
    const value = blendedValue(track.property, previous.value, next.value, amount);
    track.keyframes = track.keyframes.filter(keyframe => Math.abs(keyframe.time - time) >= KEYFRAME_TIME_TOLERANCE);
    track.keyframes.push({ time, value });
    track.keyframes.sort((first, second) => first.time - second.time);
    written += 1;
  }
  if (written === 0) {
    throw new RangeError(`Node "${nodeId}" needs a key on each side of ${time} s on a position, rotation, scale or opacity channel to add an in-between key there. Key the part before and after that time first.`);
  }
  return nextTracks;
}

export const BREAKDOWN_PERCENT_RANGE = Object.freeze([BREAKDOWN_FACTOR_RANGE[0] * 100, BREAKDOWN_FACTOR_RANGE[1] * 100]);
export const DEFAULT_BREAKDOWN_PERCENT = 50;
export const PUSH_RELAX_PERCENT_RANGE = Object.freeze([-100, 100]);
export const DEFAULT_PUSH_RELAX_PERCENT = 0;
export const BLEND_NEIGHBOUR_PERCENT_RANGE = Object.freeze([BLEND_FACTOR_RANGE[0] * 100, BLEND_FACTOR_RANGE[1] * 100]);
export const DEFAULT_BLEND_NEIGHBOUR_PERCENT = 0;

export const TIMELINE_INBETWEEN_SLIDERS_CSS = `
.crucible-studio-timeline-inbetween-panel {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: var(--studio-space-8);
  min-inline-size: 0;
  padding-top: var(--studio-space-8);
  border-top: 1px solid var(--studio-border);
}

.crucible-studio-timeline-slider-group {
  display: flex;
  flex-direction: column;
  gap: var(--studio-space-4);
  min-inline-size: 0;
}

.crucible-studio-timeline-slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8);
  font-size: 12px;
}

.crucible-studio-timeline-slider-head output {
  min-inline-size: 44px;
  text-align: right;
  font-family: var(--studio-font-mono);
  font-size: 11px;
  color: var(--studio-muted);
}

.crucible-studio-timeline-slider-row {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}

.crucible-studio-timeline-header .crucible-studio-timeline-controls .crucible-studio-timeline-slider-row input[type="range"] {
  flex: 1 1 auto;
  min-inline-size: 0;
  inline-size: auto;
  border: 0;
  background: transparent;
  accent-color: var(--studio-accent);
  padding: 0;
}

.crucible-studio-timeline-slider-row button {
  flex: 0 0 auto;
  min-block-size: 24px;
  padding: 0 var(--studio-space-8);
  font-size: 11.5px;
  cursor: pointer;
}

.crucible-studio-timeline-inbetween-wrap {
  display: contents;
}

.crucible-studio button.crucible-studio-timeline-sliders-toggle {
  display: none;
  min-block-size: 24px;
  padding: 0 var(--studio-space-8);
  font-size: 12px;
  cursor: pointer;
}

.crucible-studio-timeline-drawer-toggle {
  order: 1;
}

@container (min-width: 1360px) {
  .crucible-studio-timeline-dock .crucible-studio-timeline-header {
    flex-wrap: wrap;
    align-items: center;
    row-gap: var(--studio-space-8);
  }
  .crucible-studio-timeline-dock .crucible-studio-timeline-header .crucible-studio-timeline-controls {
    flex: 0 1 auto;
    max-inline-size: 100%;
    flex-wrap: wrap;
    gap: var(--studio-space-4);
    align-items: center;
    justify-content: flex-end;
  }
  .crucible-studio-timeline-dock .crucible-studio-timeline-header .crucible-studio-timeline-controls > div.crucible-studio-timeline-group {
    flex-wrap: nowrap;
    align-items: center;
    gap: var(--studio-space-4);
  }
  .crucible-studio-timeline-drawer-toggle {
    order: 0;
  }
  .crucible-studio-timeline-inbetween-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }
  .crucible-studio button.crucible-studio-timeline-sliders-toggle {
    display: inline-flex;
    align-items: center;
  }
  .crucible-studio-timeline-inbetween-panel {
    display: none;
    position: absolute;
    inset-block-end: calc(100% + var(--studio-space-8));
    inset-inline-end: 0;
    z-index: 10;
    inline-size: 300px;
    max-inline-size: min(300px, calc(100vw - 2 * var(--studio-space-8)));
    padding: var(--studio-space-8);
    border: 1px solid var(--studio-border);
    border-radius: var(--studio-radius-control);
    background: var(--studio-panel);
    box-shadow: var(--studio-shadow);
  }
  .crucible-studio-timeline-inbetween-panel[data-open="true"] {
    display: flex;
    flex-direction: column;
  }
}
`;

registerStudioStyle(TIMELINE_INBETWEEN_SLIDERS_CSS);

function matchingNodeOrChannelTracks(tracks, id, { kind = 'node', property } = {}) {
  const normalizedTargetId = id ?? null;
  const sourceTracks = kind === 'node' && property === undefined && normalizedTargetId !== null
    ? nodeTracksOf(tracks, normalizedTargetId)
    : (Array.isArray(tracks) ? tracks : []).filter(track => (
      track
      && (track.kind ?? 'node') === kind
      && (track.id ?? null) === normalizedTargetId
      && (property === undefined || track.property === property)
    ));
  return sourceTracks.filter(track => !track.muted && Array.isArray(track.keyframes));
}

function singletonSurrogateId(kind) {
  return `__studio_singleton_${kind ?? 'node'}`;
}

function runWithInBetweenEngine(tracks, selection, executor) {
  const originalIdState = tracks.map(track => ({
    hadOwnId: Boolean(track && Object.hasOwn(track, 'id')),
    id: track?.id,
  }));
  const mappedTracks = tracks.map(track => (
    track && (track.id === null || track.id === undefined)
      ? { ...track, id: singletonSurrogateId(track.kind) }
      : track
  ));
  const mappedSelection = selection.map(entry => (
    entry.id === null || entry.id === undefined
      ? { ...entry, id: singletonSurrogateId(entry.kind) }
      : entry
  ));
  const result = executor(mappedTracks, mappedSelection);
  const withoutSurrogateIds = result.tracks.map((track, index) => {
    const state = originalIdState[index];
    if (!state || (state.id !== null && state.id !== undefined)) {
      return track;
    }
    const { id: _omitted, ...withoutId } = track;
    return withoutId;
  });
  const restoredTracks = stripKeyHandleTypes(withoutSurrogateIds).map((track, index) => {
    const state = originalIdState[index];
    return state && state.hadOwnId && (state.id === null || state.id === undefined)
      ? { ...track, id: state.id }
      : track;
  });
  return {
    tracks: restoredTracks,
    report: result.report,
  };
}

function buildInteriorSelection(candidateTracks, times) {
  if (!Array.isArray(times) || times.length === 0) {
    return candidateTracks.map(track => ({
      kind: track.kind ?? 'node',
      id: track.id,
      property: track.property,
    }));
  }
  const entries = [];
  for (const track of candidateTracks) {
    const matched = track.keyframes
      .filter(keyframe => times.some(targetTime => Math.abs(keyframe.time - targetTime) <= KEYFRAME_TIME_TOLERANCE))
      .map(keyframe => keyframe.time);
    if (matched.length > 0) {
      entries.push({
        kind: track.kind ?? 'node',
        id: track.id,
        property: track.property,
        times: matched,
      });
    }
  }
  return entries;
}

/** Places a breakdown key at `time` across channels that bracket `time`, with factor in [-0.5, 1.5]. */
export function applyBreakdownKeysToTracks(tracks, id, time, factor = DEFAULT_IN_BETWEEN_FACTOR, { kind = 'node', property } = {}) {
  const keyTime = validatedKeyTime(time, 'time');
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < BREAKDOWN_FACTOR_RANGE[0] || factor > BREAKDOWN_FACTOR_RANGE[1]) {
    throw new RangeError(`Breakdown factor must be a number from ${BREAKDOWN_FACTOR_RANGE[0]} to ${BREAKDOWN_FACTOR_RANGE[1]}.`);
  }
  const candidates = matchingNodeOrChannelTracks(tracks, id, { kind, property }).filter(track => (
    track.keyframes.length >= 2
    && track.keyframes[0].time < keyTime - KEYFRAME_TIME_TOLERANCE
    && track.keyframes[track.keyframes.length - 1].time > keyTime + KEYFRAME_TIME_TOLERANCE
  ));
  const targetLabel = id ?? kind;
  if (candidates.length === 0) {
    throw new RangeError(`No unlocked channel on ${targetLabel} has keyframes before and after ${keyTime} s for breakdown.`);
  }
  const selection = candidates.map(track => ({
    kind: track.kind ?? 'node',
    id: track.id ?? null,
    property: track.property,
  }));
  return runWithInBetweenEngine(tracks, selection, (mappedTracks, mappedSelection) => (
    breakdownKeys(mappedTracks, { time: keyTime, factor, selection: mappedSelection })
  ));
}

/** Pushes (positive factor) or relaxes (negative factor) interior keys between neighbouring keys. */
export function applyPushRelaxKeysToTracks(tracks, id, factor, { kind = 'node', property, times } = {}) {
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor === 0 || factor < -RELAX_FACTOR_RANGE[1] || factor > PUSH_FACTOR_RANGE[1]) {
    throw new RangeError(`Push / Relax factor must be non-zero between -${RELAX_FACTOR_RANGE[1]} and ${PUSH_FACTOR_RANGE[1]}.`);
  }
  const candidates = matchingNodeOrChannelTracks(tracks, id, { kind, property }).filter(track => track.keyframes.length >= 3);
  const targetLabel = id ?? kind;
  if (candidates.length === 0) {
    throw new RangeError(`Push / Relax needs at least one channel on ${targetLabel} with an interior keyframe between two neighbours.`);
  }
  const selection = buildInteriorSelection(candidates, times);
  if (selection.length === 0) {
    throw new RangeError('Select an interior keyframe between two neighbouring keys to push or relax.');
  }
  const outcome = runWithInBetweenEngine(tracks, selection, (mappedTracks, mappedSelection) => (
    factor < 0
      ? relaxKeys(mappedTracks, { selection: mappedSelection, factor: Math.abs(factor) })
      : pushKeys(mappedTracks, { selection: mappedSelection, factor })
  ));
  if (outcome.report.changedKeys === 0) {
    throw new RangeError('Selected keyframes are endpoints; choose an interior keyframe between two neighbours.');
  }
  return outcome;
}

/** Blends interior keys toward the previous (negative) or next (positive) neighbour keyframe. */
export function applyBlendToNeighbourKeysToTracks(tracks, id, factor, { kind = 'node', property, times } = {}) {
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor === 0 || factor < BLEND_FACTOR_RANGE[0] || factor > BLEND_FACTOR_RANGE[1]) {
    throw new RangeError(`Blend to Neighbour factor must be non-zero between ${BLEND_FACTOR_RANGE[0]} and ${BLEND_FACTOR_RANGE[1]}.`);
  }
  const candidates = matchingNodeOrChannelTracks(tracks, id, { kind, property }).filter(track => track.keyframes.length >= 3);
  const targetLabel = id ?? kind;
  if (candidates.length === 0) {
    throw new RangeError(`Blend to Neighbour needs at least one channel on ${targetLabel} with an interior keyframe between two neighbours.`);
  }
  const selection = buildInteriorSelection(candidates, times);
  if (selection.length === 0) {
    throw new RangeError('Select an interior keyframe between two neighbouring keys to blend.');
  }
  const outcome = runWithInBetweenEngine(tracks, selection, (mappedTracks, mappedSelection) => (
    blendToNeighbourKeys(mappedTracks, { selection: mappedSelection, factor })
  ));
  if (outcome.report.changedKeys === 0) {
    throw new RangeError('Selected keyframes are endpoints; choose an interior keyframe between two neighbours.');
  }
  return outcome;
}
