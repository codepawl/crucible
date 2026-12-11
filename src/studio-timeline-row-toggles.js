// The show and lock toggles at the end of each Animate timeline row, and the styles of the key drag (rectangle, readout, locked rows).
// Show is the Scene list eye: it writes the part's own `visible` flag. Lock is Studio view state that is not written to
// scene.json: a lane lock keeps the keys of a part (or of one channel) from being selected, moved or deleted in the timeline.
// The lock set lives with the controller, so it survives selection changes and switching workspaces.
import { registerStudioStyle } from './studio-registry.js';

const locksByController = new WeakMap();

const groupLockKey = ({ kind, id }) => `${kind}:${id ?? ''}`;
const channelLockKey = ({ kind, id, property }) => `${kind}:${id ?? ''}:${property}`;

/** The timeline locks of one controller: whole parts and single channels. A locked part locks every channel under it. */
export function timelineLocksFor(controller) {
  if (!locksByController.has(controller)) {
    locksByController.set(controller, createTimelineLocks());
  }
  return locksByController.get(controller);
}

export function createTimelineLocks() {
  const locked = new Set();
  return {
    isGroupLocked: target => locked.has(groupLockKey(target)),
    isChannelLockedByGroup: target => locked.has(groupLockKey(target)),
    isLocked: target => locked.has(groupLockKey(target)) || locked.has(channelLockKey(target)),
    /** True when the part or any one of its channels is locked: an action that touches every channel of the part must wait. */
    isPartLocked: target => {
      const partKey = groupLockKey(target);
      return [...locked].some(key => key === partKey || key.startsWith(`${partKey}:`));
    },
    toggleGroup(target) {
      const key = groupLockKey(target);
      return locked.delete(key) ? false : Boolean(locked.add(key));
    },
    toggleChannel(target) {
      const key = channelLockKey(target);
      return locked.delete(key) ? false : Boolean(locked.add(key));
    },
    /** What a row must rebuild on. */
    signature: () => [...locked].sort().join(','),
  };
}

/** The sentence the status line shows when a locked row refuses an edit. */
export function lockedRowMessage(name, action) {
  return `${name} is locked, so its keys cannot be ${action}. Unlock it with the lock button on its row.`;
}

/** Add key writes every channel of the selected part, so a lock on the part or on one channel refuses it with the lock message. */
export function addKeyUnlessLocked(controller, announce) {
  const nodeId = controller.selectedNodeId;
  if (nodeId && timelineLocksFor(controller).isPartLocked({ kind: 'node', id: nodeId })) {
    announce(lockedRowMessage(nodeId, 'added'));
    return;
  }
  controller.insertNodeKeyframe();
  announce(`Keyframed at ${controller.motionTime.toFixed(2)} s`);
}

/**
 * The toggle column of one row: the eye (parts only) and the lock. The column is one fixed width, so the buttons line up
 * down every row, and a channel row leaves the eye's place empty.
 */
export function createRowToggles({ documentReference, createElement, createIconButton, controller, locks, group = null, channel = null, name, hidden = false, onChange }) {
  const column = createElement(documentReference, 'span', { className: 'crucible-studio-keyrow-toggles' });
  if (group && group.kind === 'node' && group.id) {
    const eye = createIconButton(hidden ? 'eyeOff' : 'eye', `${hidden ? 'Show' : 'Hide'} ${name}`, {
      className: 'crucible-studio-keyrow-toggle crucible-studio-keyrow-eye',
      dataset: { hidden: hidden ? 'true' : 'false' },
    });
    eye.addEventListener('click', event => {
      event.stopPropagation();
      controller.updateNodeTransform(group.id, { visible: hidden });
    });
    column.append(eye);
  }
  const subject = channel ?? group;
  const inherited = channel !== null && locks.isChannelLockedByGroup(channel);
  const isLocked = locks.isLocked(subject);
  const lock = createIconButton('lock', inherited ? `${name} is locked because its part is locked` : `${isLocked ? 'Unlock' : 'Lock'} ${name} keys`, {
    className: 'crucible-studio-keyrow-toggle crucible-studio-keyrow-lock',
    dataset: { lock: inherited ? 'inherited' : (isLocked ? 'own' : 'none') },
    attributes: { 'aria-pressed': isLocked ? 'true' : 'false' },
  });
  if (inherited) {
    lock.setAttribute('aria-disabled', 'true');
  }
  lock.addEventListener('click', event => {
    event.stopPropagation();
    if (inherited) {
      return;
    }
    if (channel) {
      locks.toggleChannel(channel);
    } else {
      locks.toggleGroup(group);
    }
    onChange();
  });
  column.append(lock);
  return column;
}

registerStudioStyle(`
.crucible-studio-keyrows { position: relative; }
.crucible-studio .crucible-studio-keyrow .crucible-studio-keyrow-title { padding-inline-end: calc(var(--studio-space-8) + var(--studio-timeline-toggles-width, 52px)); }
.crucible-studio-keyrow-toggles {
  position: absolute;
  inset-block: 0;
  inset-inline-end: var(--studio-space-8);
  inline-size: var(--studio-timeline-toggles-width, 52px);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-toggle {
  flex: none;
  inline-size: 24px;
  min-inline-size: 0;
  block-size: 24px;
  min-block-size: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--studio-icon);
}
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-toggle:hover { color: var(--studio-text); }
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-toggle:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: -2px; }
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-lock[data-lock="none"] { opacity: 0.5; }
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-lock[data-lock="own"] { color: var(--studio-text); }
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-lock[data-lock="inherited"] { color: var(--studio-muted); cursor: default; }
.crucible-studio-keyrow:hover .crucible-studio-keyrow-lock[data-lock="none"],
.crucible-studio-keyrow:focus-within .crucible-studio-keyrow-lock[data-lock="none"] { opacity: 1; }
.crucible-studio .crucible-studio-keyrow[data-hidden="true"] .crucible-studio-keyrow-title { color: var(--studio-muted); }
.crucible-studio .crucible-studio-keyrow[data-locked="true"] .crucible-studio-keylane { cursor: not-allowed; }
.crucible-studio .crucible-studio-keyrow[data-locked="true"] .crucible-studio-lane-key { cursor: not-allowed; opacity: 0.4; }
/* A selected key is drawn by its accent diamond alone; the generic pressed-button fill would add a grey square behind it in the light theme. */
.crucible-studio .crucible-studio-keyrows button.crucible-studio-lane-key[aria-pressed="true"] { background: transparent; }
.crucible-studio-keybox {
  position: absolute;
  z-index: 6;
  pointer-events: none;
  border: 1px solid var(--studio-accent);
  background: color-mix(in srgb, var(--studio-accent) 14%, transparent);
}
.crucible-studio-keydrag-readout {
  position: absolute;
  z-index: 6;
  inset-block-start: 50%;
  transform: translate(var(--studio-space-12), -50%);
  padding: 0 var(--studio-space-4);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  color: var(--studio-text);
  font-family: var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  line-height: 20px;
  pointer-events: none;
  white-space: nowrap;
}
.crucible-studio-keyrows[data-dragging="true"] { cursor: ew-resize; user-select: none; }
`);
