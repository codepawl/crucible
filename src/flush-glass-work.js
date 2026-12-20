import { vec4 } from 'gl-matrix';

// A dense queue covers only the projected rectangle of a deep group.
// One slot per pixel makes continuation deterministic without atomic appends.
export function glassWorkPlan(renderer, tree, bytes, flip) {
  const info = tree.volumeInfo;
  if (!info?.queue || !info.eye || !renderer.inverseViewProjection || renderer.projection?.[15] === 1) return null;
  const start = tree[11] * 4;
  const control = start + 4 + 24 * info.bodies;
  const root = start + 4 * tree[control];
  const { width, height } = renderer.canvas;
  let left = width;
  let right = 0;
  let bottom = height;
  let top = 0;
  for (let corner = 0; corner < 8; corner++) {
    const point = vec4.fromValues(tree[root + (corner & 1 ? 4 : 0)], tree[root + (corner & 2 ? 5 : 1)], tree[root + (corner & 4 ? 6 : 2)], 1);
    vec4.transformMat4(point, point, renderer.viewProjection);
    if (point[3] <= 0) return null;
    const x = (point[0] / point[3] + 1) * width / 2;
    const y = ((flip ? -1 : 1) * point[1] / point[3] + 1) * height / 2;
    left = Math.min(left, Math.max(0, Math.floor(x) - 1));
    bottom = Math.min(bottom, Math.max(0, Math.floor(y) - 1));
    right = Math.max(right, Math.min(width, Math.ceil(x) + 1));
    top = Math.max(top, Math.min(height, Math.ceil(y) + 1));
  }
  const columns = right - left;
  const rows = top - bottom;
  const size = columns * rows * 48;
  if (columns <= 0 || rows <= 0 || size > Math.min(bytes, 64 * 1048576)) return null;
  const uniforms = new Float32Array(28);
  uniforms.set(renderer.inverseViewProjection);
  uniforms.set([...info.eye, 1], 16);
  uniforms.set([left, bottom, columns, rows], 20);
  uniforms.set([width, height, 0, 0], 24);
  return { columns, rows, uniforms, size, passes: Math.min(info.batches, 16) };
}
