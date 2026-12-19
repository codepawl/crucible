import { vec3 } from 'gl-matrix';

function raySurface(view) {
  const { material, clipPlanes } = view.source;
  return !(material.transmission > 0 || ['blend', 'add'].includes(material.alphaMode) || clipPlanes?.length);
}

// The camera can move without changing the world tree. Animated and live views
// carry fresh geometry. Snapshot mutable matrices and material channels by value.
export function cachedGlassTree(accurate) {
  let previous;
  let tree;
  return (views, incomplete) => {
    const surfaces = views.filter(raySurface);
    const keys = surfaces.map(({ geometry, matrix, source: { material } }) => [
      geometry, ...matrix, ...(material.color ?? []), ...(material.emissiveColor ?? []), material.emission,
    ]);
    if (previous?.length === keys.length && keys.every((key, i) =>
      key.length === previous[i].length && key.every((value, j) => value === previous[i][j]))) return tree;
    let complete = true;
    tree = glassTree(surfaces, accurate, (part, count) => {
      complete = false;
      incomplete(part, count);
    });
    previous = complete ? keys : null;
    return tree;
  };
}

// Preorder, four RGBA texels per node. A box carries the first index after
// its subtree. A leaf carries a triangle and the material's diffuse and
// emissive colours. Both shaders walk this without a recursion stack.
export function glassTree(views, accurate, incomplete) {
  const triangles = [];
  const maximum = accurate ? 262144 : 32768;
  const point = vec3.create();
  for (const view of views) {
    const { geometry, matrix, source } = view;
    const material = source.material;
    if (!raySurface(view)) continue;
    const { indices, positions } = geometry;
    if (triangles.length + indices.length / 3 > maximum) {
      incomplete('glass ray geometry', indices.length / 3);
      continue;
    }
    const color = material.color ?? [1, 1, 1];
    const emission = material.emissiveColor ?? color;
    for (let face = 0; face < indices.length; face += 3) {
      const record = new Float32Array(16);
      for (let corner = 0; corner < 3; corner++) {
        const start = indices[face + corner] * 3;
        vec3.set(point, positions[start], positions[start + 1], positions[start + 2]);
        vec3.transformMat4(point, point, matrix);
        const offset = 4 * corner;
        record.set(point, offset);
        record[offset + 3] = emission[corner] * (material.emission ?? 0);
        record[12 + corner] = color[corner];
      }
      record[15] = -1;
      triangles.push(record);
    }
  }
  const count = Math.max(0, triangles.length * 2 - 1);
  const data = new Float32Array(Math.ceil((count + 1) / 256) * 4096);
  data[0] = count;
  let cursor = 1;
  function emit(first, last) {
    const base = cursor++ * 16;
    if (last === first + 1) {
      data.set(triangles[first], base);
      return;
    }
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let index = first; index < last; index++) {
      const triangle = triangles[index];
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], triangle[axis], triangle[4 + axis], triangle[8 + axis]);
        high[axis] = Math.max(high[axis], triangle[axis], triangle[4 + axis], triangle[8 + axis]);
      }
    }
    data.set(low, base);
    data.set(high, base + 4);
    const extent = high.map((value, i) => value - low[i]);
    const axis = extent.indexOf(Math.max(...extent));
    const center = record => record[axis] + record[axis + 4] + record[axis + 8];
    const sorted = triangles.slice(first, last).sort((a, b) => center(a) - center(b));
    for (let i = first; i < last; i++) triangles[i] = sorted[i - first];
    const middle = Math.floor((first + last) / 2);
    emit(first, middle);
    emit(middle, last);
    data[base + 15] = cursor;
  }
  if (count) emit(0, triangles.length);
  return data;
}
