import { mat4 } from 'gl-matrix';

function localMatrix(node) {
  return mat4.fromRotationTranslationScale(new Float64Array(16), node.rotation ?? [0, 0, 0, 1], node.translation ?? [0, 0, 0], node.scale ?? [1, 1, 1]);
}

/** The world matrix of a recipe node (column-major): its own placement multiplied by its parents', read from `nodesById`. */
export function nodeWorldMatrix(nodesById, node) {
  const matrix = localMatrix(node);
  const seen = new Set([node.id]);
  let parent = node.parent === null || node.parent === undefined ? undefined : nodesById.get(node.parent);
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    mat4.multiply(matrix, localMatrix(parent), matrix);
    parent = parent.parent === null || parent.parent === undefined ? undefined : nodesById.get(parent.parent);
  }
  return matrix;
}
