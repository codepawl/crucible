// The pure rules of dragging keys in the Animate timeline lanes: which keys a rectangle covers, how far a group of
// selected keys may move together, and the readout text. No DOM here, so the rules are tested without a screen.
import { SCRUB_THUMB_WIDTH } from './studio-timeline-keys.js';

/** A key is as wide as this many pixels for a click or a selection rectangle, wider than the 11 px diamond drawn. */
export const KEY_HIT_WIDTH = 20;
/** One drag step in free time (Alt held), in seconds. */
export const FREE_DRAG_STEP = 0.001;
/** The closest two keys of one channel may sit in free time (Alt held), in seconds. */
export const FREE_DRAG_GAP = 0.01;

const TIME_DECIMALS = 1000;
const STEP_EPSILON = 1e-9;

const roundTime = time => Math.round(time * TIME_DECIMALS) / TIME_DECIMALS;

/** The key of one channel and time, as one string, so a selection is a set. */
export function keyIdentity({ kind, id, property, time }) {
  return `${kind}|${id ?? ''}|${property}|${Math.round(time * TIME_DECIMALS)}`;
}

export function trackIdentity({ kind, id, property }) {
  return `${kind}|${id ?? ''}|${property}`;
}

/**
 * The frame delta, in seconds, a group of keys moves by for a pointer that travelled `rawDelta` seconds.
 * The delta is a whole number of `unit` steps (one frame, or a thousandth of a second in free time). It is cut back so no key
 * goes below 0 or past `duration`, and no key lands on or crosses an unselected key of its own channel: it stops `minGap`
 * short of that neighbour. Selected keys of one channel keep their order because they all move by the same delta.
 * `moving` is `[{ track, time }]`; `fixedByTrack` maps a track identity to the times of its unselected keys.
 */
export function clampKeyDelta({ moving, fixedByTrack, duration, rawDelta, unit, minGap }) {
  if (moving.length === 0) {
    return 0;
  }
  let lowest = -Math.min(...moving.map(key => key.time));
  let highest = duration - Math.max(...moving.map(key => key.time));
  for (const key of moving) {
    for (const fixedTime of fixedByTrack.get(key.track) ?? []) {
      if (fixedTime < key.time) {
        lowest = Math.max(lowest, fixedTime - key.time + minGap);
      } else if (fixedTime > key.time) {
        highest = Math.min(highest, fixedTime - key.time - minGap);
      }
    }
  }
  const lowestSteps = Math.ceil(Math.min(lowest, 0) / unit - STEP_EPSILON);
  const highestSteps = Math.floor(Math.max(highest, 0) / unit + STEP_EPSILON);
  const steps = Math.min(highestSteps, Math.max(lowestSteps, Math.round(rawDelta / unit)));
  return roundTime(steps * unit);
}

/** The time a key lands at after a delta, rounded to a thousandth of a second like every stored key time. */
export function movedTime(time, delta) {
  return roundTime(time + delta);
}

/** The text of the drag readout: whole frames, or seconds in free time. */
export function dragReadoutText(delta, { fps, free }) {
  if (free) {
    return `${delta > 0 ? '+' : ''}${delta.toFixed(3)} s`;
  }
  const frames = Math.round(delta * fps);
  return `${frames > 0 ? '+' : ''}${frames} f`;
}

/** The rectangle every key of a lane hits: 20 px wide at the key's time, the height of the lane. */
export function keyHitRect({ time, duration, laneLeft, laneWidth, laneTop, laneHeight }) {
  const travel = Math.max(0, laneWidth - SCRUB_THUMB_WIDTH);
  const fraction = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
  const centre = laneLeft + SCRUB_THUMB_WIDTH / 2 + travel * fraction;
  return { left: centre - KEY_HIT_WIDTH / 2, right: centre + KEY_HIT_WIDTH / 2, top: laneTop, bottom: laneTop + laneHeight };
}

export function rectanglesOverlap(first, second) {
  return first.left <= second.right && first.right >= second.left && first.top <= second.bottom && first.bottom >= second.top;
}

/** The rectangle between two pointer positions. */
export function rectangleBetween(startX, startY, x, y) {
  return { left: Math.min(startX, x), right: Math.max(startX, x), top: Math.min(startY, y), bottom: Math.max(startY, y) };
}
