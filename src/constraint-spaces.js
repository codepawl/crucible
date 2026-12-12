import { mat4 } from 'gl-matrix';
import { resolveBoneTarget } from './motion-driver-targets.js';

// Owner and target spaces of a constraint. A space turns a node's world matrix into the matrix a constraint edits, and
// back. With S the matrix in the space, W the node's world matrix, L its local matrix under the parent's world matrix Q,
// R its rest local matrix, Rrot the rotation part of R, and P = inverse(R) * L the pose channels:
//   world              S = W
//   local              S = L                                  (W = Q * S)
//   local_with_parent  S = Rrot * P * inverse(Rrot)           (W = Q * R * inverse(Rrot) * S * Rrot)
//   custom             S = inverse(Ws) * W, Ws the world matrix of a named node or bone   (W = Ws * S)
// local_with_parent measures the pose channels along the parent's axes instead of the node's own rest axes, and it
// is the identity at rest. With an identity rest it equals local.

export const CONSTRAINT_SPACE_NAMES = ['world', 'local', 'local_with_parent', 'custom'];
const PLAIN_SPACES = ['world', 'local', 'local_with_parent'];
const CUSTOM_FORMS = '{ "type": "custom", "node": "<node id>" }, or { "type": "custom", "id": "<armature id>", "bone": "<bone name>" }';

function invertOrThrow(matrix, what) {
  const inverse = mat4.invert(new Float64Array(16), matrix);
  if (!inverse) throw new RangeError(`${what} has a singular matrix (a zero scale), so a constraint cannot use it as a space; give it a scale above 0.`);
  return inverse;
}

function customSpaceFrom(value, label, visibleIds, armatures) {
  const bone = value.bone !== undefined || value.id !== undefined;
  const allowed = bone ? ['type', 'id', 'bone'] : ['type', 'node'];
  const unknown = Object.keys(value).find(key => !allowed.includes(key));
  if (unknown) throw new RangeError(`${label} has the unknown field ${JSON.stringify(unknown)}; pass ${CUSTOM_FORMS}.`);
  const node = bone ? resolveBoneTarget({ id: value.id, bone: value.bone }, armatures, label).id : value.node;
  if (typeof node !== 'string' || !visibleIds.has(node)) {
    throw new RangeError(`${label} custom space needs the ID of a node in this recipe; got ${JSON.stringify(node)}. Pass ${CUSTOM_FORMS}.`);
  }
  return { type: 'custom', node };
}

function spaceSpecFrom(value, label, visibleIds, armatures) {
  if (typeof value === 'string' && PLAIN_SPACES.includes(value)) return value;
  if (value && typeof value === 'object' && value.type === 'custom') return customSpaceFrom(value, label, visibleIds, armatures);
  if (value === 'custom') throw new RangeError(`${label} custom needs the space object: pass ${CUSTOM_FORMS}.`);
  throw new RangeError(`${label} must be one of ${CONSTRAINT_SPACE_NAMES.join(', ')}; got ${JSON.stringify(value)}. For custom, pass ${CUSTOM_FORMS}.`);
}

export function spaceKind(spec) {
  return typeof spec === 'string' ? spec : spec.type;
}

/**
 * The space fields of one constraint. `space` sets both spaces; ownerSpace and targetSpace override it. world or local
 * alone keeps the original shape, { space }; anything else returns { ownerSpace, targetSpace? } with every space spelled out.
 */
export function constraintSpacesFrom(input, { label, hasTarget, visibleIds, armatures = [] }) {
  const { space, ownerSpace, targetSpace } = input;
  if (ownerSpace === undefined && targetSpace === undefined && (space === undefined || space === 'world' || space === 'local')) {
    return { space: space ?? 'world' };
  }
  const spec = (value, name) => spaceSpecFrom(value ?? space ?? 'world', `${label} ${value === undefined && space !== undefined ? 'space' : name}`, visibleIds, armatures);
  const result = { ownerSpace: spec(ownerSpace, 'ownerSpace') };
  if (hasTarget) result.targetSpace = spec(targetSpace, 'targetSpace');
  return result;
}

/** A custom space object may not be the constrained node or sit under it: its world matrix would follow the constraint. */
export function checkSpaceObjects(constraint, indexById, parentIndices) {
  const ownerIndex = indexById.get(constraint.node);
  for (const field of ['ownerSpace', 'targetSpace']) {
    const spec = constraint[field];
    if (!spec || spaceKind(spec) !== 'custom') continue;
    for (let at = indexById.get(spec.node); at >= 0; at = parentIndices[at]) {
      if (at !== ownerIndex) continue;
      const relation = spec.node === constraint.node ? 'is the constrained node itself' : `sits under the constrained node ${constraint.node}`;
      throw new RangeError(`The ${constraint.type} constraint on node ${constraint.node} uses ${spec.node} as its ${field} space object, which ${relation}, so the space would move with the constraint. Pass another node, one that is not ${constraint.node} or one of its descendants.`);
    }
  }
}

/**
 * Converts matrices between world and a space. `hierarchy` gives the rest local matrices and `restRotations` their
 * rotation parts as 4 x 4 matrices; `view` is { worlds, localMatrix(index), parentWorld(index) } for the pose at hand.
 */
export function createSpaceConverter({ indexById, restMatrices, restRotations }) {
  const restInverses = new Map();
  const restInverse = index => {
    if (!restInverses.has(index)) restInverses.set(index, invertOrThrow(restMatrices[index], 'The rest pose of a node'));
    return restInverses.get(index);
  };
  const restRotationInverses = restRotations.map(matrix => mat4.transpose(new Float64Array(16), matrix));
  const multiply = (...matrices) => matrices.reduce((product, matrix) => mat4.multiply(new Float64Array(16), product, matrix));

  function spaceWorld(spec, view) {
    return view.worlds[indexById.get(spec.node)];
  }

  return {
    into(spec, index, view) {
      const kind = spaceKind(spec);
      if (kind === 'world') return view.worlds[index];
      if (kind === 'local') return view.localMatrix(index);
      if (kind === 'local_with_parent') {
        const pose = multiply(restInverse(index), view.localMatrix(index));
        return multiply(restRotations[index], pose, restRotationInverses[index]);
      }
      return multiply(invertOrThrow(spaceWorld(spec, view), `Space object ${spec.node}`), view.worlds[index]);
    },
    out(spec, index, matrix, view) {
      const kind = spaceKind(spec);
      if (kind === 'world') return matrix;
      if (kind === 'local') return multiply(view.parentWorld(index), matrix);
      if (kind === 'local_with_parent') {
        return multiply(view.parentWorld(index), restMatrices[index], restRotationInverses[index], matrix, restRotations[index]);
      }
      return multiply(spaceWorld(spec, view), matrix);
    },
  };
}
