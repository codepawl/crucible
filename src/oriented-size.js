// The size of a drawn part along its own axes, in world metres: the extent of its geometry on each local axis times the length
// of that axis of its world matrix. measure (scene_inspect) and set-dimensions (scene_apply) share it so they always agree.
export const MEASURE_UNITS = Object.freeze({ m: 1, cm: 100, mm: 1000, in: 1 / 0.0254, ft: 1 / 0.3048 });

export function localBounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], positions[offset + axis]);
      max[axis] = Math.max(max[axis], positions[offset + axis]);
    }
  }
  return { min, max };
}

export function columnLength(matrix, column) {
  return Math.hypot(matrix[column * 4], matrix[column * 4 + 1], matrix[column * 4 + 2]);
}

/** `[width, height, depth]` of positions drawn through a column-major world matrix. */
export function orientedSize(positions, worldMatrix) {
  const { min, max } = localBounds(positions);
  return [0, 1, 2].map(axis => (max[axis] - min[axis]) * columnLength(worldMatrix, axis));
}
