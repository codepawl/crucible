// Fields of a set-node operation that move or show a node without changing the graph's shape, the geometry or the materials.
const POSE_EDIT_FIELDS = new Set(['type', 'id', 'translation', 'rotation', 'scale', 'visible']);
const TRANSFORM_FIELDS = ['translation', 'rotation', 'scale'];

/** The IDs of the nodes a batch of set-node operations moves, or null when the batch edits anything besides pose and visibility. */
export function poseEditNodeIds(operations) {
  const movedNodes = new Set();
  for (const operation of operations) {
    if (operation.type !== 'set-node' || Object.keys(operation).some(field => !POSE_EDIT_FIELDS.has(field))) return null;
    if (TRANSFORM_FIELDS.some(field => Object.hasOwn(operation, field))) movedNodes.add(operation.id);
  }
  return movedNodes;
}
