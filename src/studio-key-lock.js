// The one gate in front of every key the Studio controller writes for a person. The timeline registers a guard (`isLocked`,
// `nameOf`, `announce`); with none registered nothing is locked. Agent edits go through the scene and undo and redo replay
// recorded recipes, so neither passes here.
import { POSE_PROPERTIES } from './studio-property-keys.js';

/** The sentence the status line shows when a locked row refuses an edit. */
export function lockedRowMessage(name, action) {
  return `${name} is locked, so its keys cannot be ${action}. Unlock it with the lock button on its row.`;
}

const channelIdentity = track => `${track.kind}\u0000${track.id ?? ''}\u0000${track.property}`;

/** The channels `{ kind, id, property }` whose track is new, gone or different between two track lists. */
export function changedChannels(beforeTracks = [], afterTracks = []) {
  const before = new Map(beforeTracks.map(track => [channelIdentity(track), track]));
  const after = new Map(afterTracks.map(track => [channelIdentity(track), track]));
  const changed = [];
  for (const identity of new Set([...before.keys(), ...after.keys()])) {
    const track = after.get(identity) ?? before.get(identity);
    if (JSON.stringify(before.get(identity)) !== JSON.stringify(after.get(identity))) {
      changed.push({ kind: track.kind, id: track.id ?? null, property: track.property });
    }
  }
  return changed;
}

export function createKeyLockGate() {
  let guard = null;
  const noticedSessions = new WeakSet();
  const firstLocked = channels => (guard ? channels.find(channel => guard.isLocked(channel)) : undefined);

  return {
    setGuard(nextGuard) {
      guard = nextGuard;
    },
    /** Throws the lock sentence when any of the channels is locked. */
    assertUnlocked(channels) {
      const hit = firstLocked(channels);
      if (hit) {
        throw new RangeError(lockedRowMessage(guard.nameOf(hit), 'changed'));
      }
    },
    assertTracksUnlocked(beforeTracks, afterTracks) {
      if (guard) {
        this.assertUnlocked(changedChannels(beforeTracks, afterTracks));
      }
    },
    /**
     * `poseKeys` (motion, nodeId, pose, time) wrapped for auto-key: a locked channel gets no key but the pose edit itself still
     * applies. The status line says so once per `session` (a drag), or every time when no session is given.
     */
    guardPoseKeys(poseKeys) {
      return (motion, nodeId, pose, time, session = null) => {
        const locked = POSE_PROPERTIES.filter(property => pose[property] !== undefined && guard?.isLocked({ kind: 'node', id: nodeId, property }));
        if (locked.length === 0) {
          return poseKeys(motion, nodeId, pose, time);
        }
        if (!session || !noticedSessions.has(session)) {
          guard.announce(`${guard.nameOf({ kind: 'node', id: nodeId, property: locked[0] })} is locked, so no key was written. Unlock it with the lock button on its row.`);
        }
        if (session) {
          noticedSessions.add(session);
        }
        const unlockedPose = Object.fromEntries(Object.entries(pose).filter(([property]) => !locked.includes(property)));
        return poseKeys(motion, nodeId, unlockedPose, time);
      };
    },
  };
}
