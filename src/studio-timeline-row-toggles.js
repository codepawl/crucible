// The show and lock toggles at the end of each Animate timeline row, and the styles of the key drag (rectangle, readout, locked rows).
// Show is the Scene list eye: it writes the part's own `visible` flag. Lock is Studio view state that is not written to
// scene.json: a lane lock keeps the keys of a part (or of one channel) from being selected, moved, deleted or written by a
// person, in the timeline and in every panel (the controller refuses them through studio-key-lock.js).
// The lock set lives with the controller, so it survives selection changes and switching workspaces. A lock follows the part
// id: deleting a part drops its lock (`prune`), and a new part that reuses the name starts unlocked.
import { registerStudioStyle } from './studio-registry.js';
import { lockedRowMessage } from './studio-key-lock.js';

export { lockedRowMessage };

const locksByController = new WeakMap();

const entryKey = ({ kind, id, property }) => `${kind}:${id ?? ''}${property === undefined ? '' : `:${property}`}`;
const groupEntry = ({ kind, id }) => ({ kind, id: id ?? null });
const channelEntry = ({ kind, id, property }) => ({ kind, id: id ?? null, property });

function nodeNameIn(controller, nodeId) {
  const node = controller.exportRecipe().nodes.find(candidate => candidate.id === nodeId);
  return node?.label ?? nodeId;
}

/**
 * The timeline locks of one controller: whole parts and single channels. A locked part locks every channel under it.
 * The first call for a controller registers the key lock guard; `announce` (the latest one passed) carries its status line sentences.
 */
export function timelineLocksFor(controller, announce = null) {
  if (!locksByController.has(controller)) {
    const locks = createTimelineLocks();
    locksByController.set(controller, locks);
    controller.setKeyLockGuard?.({
      isLocked: channel => locks.isLocked(channel),
      nameOf: channel => nodeNameIn(controller, channel.id),
      announce: message => locks.announce(message),
    });
  }
  const locks = locksByController.get(controller);
  if (announce) {
    locks.setAnnouncer(announce);
  }
  return locks;
}

export function createTimelineLocks() {
  const entries = new Map();
  let announcer = () => {};
  const toggle = entry => {
    const key = entryKey(entry);
    return entries.delete(key) ? false : Boolean(entries.set(key, entry));
  };
  return {
    announce: message => announcer(message),
    setAnnouncer(next) {
      announcer = next;
    },
    isGroupLocked: target => entries.has(entryKey(groupEntry(target))),
    isChannelLockedByGroup: target => entries.has(entryKey(groupEntry(target))),
    isLocked: target => entries.has(entryKey(groupEntry(target))) || entries.has(entryKey(channelEntry(target))),
    /** True when the part or any one of its channels is locked: an action that touches every channel of the part must wait. */
    isPartLocked: target => {
      const part = groupEntry(target);
      return [...entries.values()].some(entry => entry.kind === part.kind && entry.id === part.id);
    },
    toggleGroup: target => toggle(groupEntry(target)),
    toggleChannel: target => toggle(channelEntry(target)),
    /** Drops the locks of node parts that are no longer in the scene. */
    prune(liveNodeIds) {
      for (const [key, entry] of entries) {
        if (entry.kind === 'node' && !liveNodeIds.has(entry.id)) {
          entries.delete(key);
        }
      }
    },
    /** What a row must rebuild on. */
    signature: () => [...entries.keys()].sort().join(','),
  };
}

/** Add key writes every channel of the selected part, so a lock on the part or on one channel refuses it with the lock message. */
export function addKeyUnlessLocked(controller, announce) {
  const nodeId = controller.selectedNodeId;
  if (nodeId && timelineLocksFor(controller, announce).isPartLocked({ kind: 'node', id: nodeId })) {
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
export function createRowToggles({ documentReference, createElement, createIconButton, controller, locks, group = null, channel = null, name, hidden = false, muteState = 'none', onMute = null, onChange }) {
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
  if (onMute) {
    const pressed = muteState === 'all' ? 'true' : (muteState === 'some' ? 'mixed' : 'false');
    const mute = createIconButton(muteState === 'all' ? 'mute' : 'sound', `${muteState === 'all' ? 'Unmute' : 'Mute'} ${name}`, {
      className: 'crucible-studio-keyrow-toggle crucible-studio-keyrow-mute',
      dataset: { mute: muteState },
      attributes: { 'aria-pressed': pressed },
    });
    mute.addEventListener('click', event => {
      event.stopPropagation();
      onMute(muteState !== 'all');
    });
    column.append(mute);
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
.crucible-studio .crucible-studio-keyrow .crucible-studio-keyrow-title { padding-inline-end: calc(var(--studio-space-8) + var(--studio-timeline-toggles-width, 80px)); }
.crucible-studio-keyrow-toggles {
  position: absolute;
  inset-block: 0;
  inset-inline-end: var(--studio-space-8);
  inline-size: var(--studio-timeline-toggles-width, 80px);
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
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-mute[data-mute="none"] { opacity: 0.5; }
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-mute:not([data-mute="none"]) { color: var(--studio-text); }
.crucible-studio-keyrow:hover .crucible-studio-keyrow-mute[data-mute="none"],
.crucible-studio-keyrow:focus-within .crucible-studio-keyrow-mute[data-mute="none"] { opacity: 1; }
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-lock[data-lock="none"] { opacity: 0.5; }
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-lock[data-lock="own"] { color: var(--studio-text); }
.crucible-studio .crucible-studio-keyrow-toggles button.crucible-studio-keyrow-lock[data-lock="inherited"] { color: var(--studio-muted); cursor: default; }
.crucible-studio-keyrow:hover .crucible-studio-keyrow-lock[data-lock="none"],
.crucible-studio-keyrow:focus-within .crucible-studio-keyrow-lock[data-lock="none"] { opacity: 1; }
.crucible-studio .crucible-studio-keyrow[data-hidden="true"] .crucible-studio-keyrow-title { color: var(--studio-muted); }
.crucible-studio .crucible-studio-keyrow[data-locked="true"] .crucible-studio-keylane { cursor: not-allowed; }
.crucible-studio .crucible-studio-keyrow[data-locked="true"] .crucible-studio-lane-key { cursor: not-allowed; opacity: 0.4; }
/* A muted row reads fainter than a locked one, and its name goes quiet like a hidden part's, so the two states never look alike. */
.crucible-studio .crucible-studio-keyrow[data-muted="true"] .crucible-studio-lane-key,
.crucible-studio .crucible-studio-keyrow[data-muted="true"] .crucible-studio-lane-key-merged { opacity: 0.22; }
.crucible-studio .crucible-studio-keyrow[data-muted="true"] .crucible-studio-keyrow-title { color: var(--studio-muted); }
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
