import { createMeshBuilder, normalized } from './vegetation-geometry.js';

/** A lobed blade rooted at the origin, facing +Y with its central tip on -Z. */
export function createMapleLeaf({ lobes = 7, length = 0.1, fold = 0.18 } = {}) {
  if (lobes !== 5 && lobes !== 7) {
    throw new RangeError('Maple leaf lobes must be 5 or 7.');
  }
  if (!Number.isFinite(length) || length < 0.001 || length > 10) {
    throw new RangeError('Maple leaf length must be between 0.001 and 10 metres.');
  }
  if (!Number.isFinite(fold) || fold < 0 || fold > 1) {
    throw new RangeError('Maple leaf fold must be between 0 and 1.');
  }

  const builder = createMeshBuilder();
  const base = builder.addVertex([0, 0, 0], [0, 1, 0], 0.5, 0.5);
  const half = (lobes - 1) / 2;
  const spacing = Math.PI * 0.56 / half;
  // Each tip has two shoulders. Adjacent lobes share the bottom of the notch.
  const profile = [0.29, 0.62, 1, 0.62];
  let previous;
  for (let index = 0; index <= lobes * 4; index++) {
    const offset = index / 4 - lobes / 2;
    const radius = profile[index % 4] * (1 - 0.42 * (offset / half) ** 2);
    const x = radius * Math.sin(offset * spacing);
    const z = -radius * Math.cos(offset * spacing);
    const position = [length * x, -length * fold * x * x, length * z];
    const normal = normalized([2 * fold * x, 1, 0]);
    const current = builder.addVertex(position, normal, 0.5 + x / 2, 0.5 + z / 2);
    if (index > 0) builder.addTriangle(base, current, previous);
    previous = current;
  }
  return builder.build();
}
