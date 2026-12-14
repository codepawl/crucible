import { boneNodeId } from './rig.js';

const MAX_LISTED_NAMES = 24;

function listed(names) {
  const shown = names.slice(0, MAX_LISTED_NAMES).join(', ') || 'none';
  return names.length > MAX_LISTED_NAMES ? `${shown} and ${names.length - MAX_LISTED_NAMES} more` : shown;
}

/**
 * A bone target is `{ kind: "bone", id: <armature id>, bone: <bone name>, property, component }`. A bone is a node of the
 * recipe, so it resolves to the node target that sets the same pose channel. The other fields are checked with a node target.
 */
export function resolveBoneTarget(target, armatures, label) {
  const { id, bone, ...channel } = target;
  const armature = armatures.find(candidate => candidate.id === id);
  if (!armature) {
    throw new RangeError(`${label} armature was not found: ${JSON.stringify(id)}; pass the id of one of the recipe's armatures (${listed(armatures.map(candidate => candidate.id))}).`);
  }
  if (!armature.bones.some(candidate => candidate.name === bone)) {
    throw new RangeError(`${label} bone ${JSON.stringify(bone)} is not in armature ${JSON.stringify(id)}; pass one of its bones (${listed(armature.bones.map(candidate => candidate.name))}).`);
  }
  return { ...channel, kind: 'node', id: boneNodeId(armature, bone) };
}
