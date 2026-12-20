import { diffuseHistory } from './flush-indirect.js';
import { packClipPlanes } from './clip-plane-pack.js';
import { rayMaterials, triangleMaterial } from './flush-ray-materials.js';
import { vec3 } from 'gl-matrix';

function raySurface(view) {
  const { material } = view.source;
  return material.transmission > 0 || !['blend', 'add'].includes(material.alphaMode);
}

// The camera can move without changing the world tree. Animated and live views
// carry fresh geometry. Snapshot mutable matrices and material channels by value.
export function cachedGlassTree(accurate) {
  let previous;
  let tree;
  let accumulate;
  return (views, incomplete, globalPlanes) => {
    const surfaces = views.filter(raySurface).map(view => {
      const own = view.source.clipPlanes;
      if (own == null) return { ...view, planes: globalPlanes };
      const planes = new Float32Array(own.length * 4);
      packClipPlanes(own, planes);
      return { ...view, planes };
    });
    const keys = surfaces.map(({ geometry, matrix, planes, source: { material, castShadow } }) => [
      geometry, ...matrix, ...(material.color ?? []), ...(material.emissiveColor ?? []), material.emission, material.metallic, material.roughness, material.transmission, material.ior, material.thickness, material.map, castShadow, ...(planes ?? []),
    ]);
    if (previous?.length === keys.length && keys.every((key, i) =>
      key.length === previous[i].length && key.every((value, j) => value === previous[i][j]))) {
      accumulate?.(tree);
      return tree;
    }
    accumulate = null;
    let complete = true;
    tree = glassTree(surfaces, accurate, (part, count) => {
      complete = false;
      incomplete(part, count);
    }, history => { accumulate = history; });
    accumulate?.(tree);
    previous = complete ? keys : null;
    return tree;
  };
}

// Preorder, four RGBA texels per node. A box carries the first index after
// its subtree. A leaf carries a triangle and the material's diffuse and
// emissive colours. Both shaders walk this without a recursion stack.
export function glassTree(views, accurate, incomplete, recordHistory) {
  const triangles = [];
  const materials = [];
  const media = [];
  let shell = 0;
  let flatShells = true;
  const maps = rayMaterials();
  const clips = [];
  const maximum = accurate ? 262144 : 32768;
  const point = vec3.create();
  for (const view of views) {
    const { geometry, matrix, source } = view;
    const material = source.material;
    if (!raySurface(view)) continue;
    const id = material.transmission > 0 ? ++shell : 0;
    const { indices, positions } = geometry;
    if (triangles.length + indices.length / 3 > maximum) {
      if (id) flatShells = false;
      incomplete('glass ray geometry', indices.length / 3);
      continue;
    }
    // A facet normal is exact for flat-shaded glass. Preserve smooth back-face
    // normals from the raster pass whenever memory allows.
    if (id && material.thickness > 0 && flatShells) {
      const { normals } = geometry;
      flatShells = Boolean(normals && !source.skin && !source.morph);
      for (let i = 0; flatShells && i < indices.length; i += 3) {
        for (let axis = 0; axis < 3; axis++) {
          const n = normals[indices[i] * 3 + axis];
          if (n !== normals[indices[i + 1] * 3 + axis] || n !== normals[indices[i + 2] * 3 + axis]) flatShells = false;
        }
      }
    }
    const map = maps.texture(material.map);
    // The sign of the plane address carries the shadow flag. 1 means no planes.
    let clip = 1;
    if (view.planes?.length) {
      clip = 2 + clips.length / 4;
      clips.push(view.planes.length / 4, 0, 0, 0, ...view.planes);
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
      materials.push(triangleMaterial(view, face, map, clip));
      media.push(id, material.ior ?? 1.5, material.transmission ?? 0, material.thickness ?? 0);
      record[15] = -materials.length;
      triangles.push(record);
    }
  }
  const count = Math.max(0, triangles.length * 2 - 1);
  const metadata = (count + 1) * 16;
  const clipStart = metadata + materials.length * 12;
  const mediumStart = clipStart + clips.length;
  const indirectStart = mediumStart + media.length;
  const texels = indirectStart + media.length;
  const data = new Float32Array(Math.ceil((texels + maps.length) / 4096) * 4096);
  data.set([count, metadata / 4, texels / 4, accurate ? 5 : 2]);
  for (const [index, record] of materials.entries()) data.set(record, metadata + index * 12);
  data[4] = clipStart / 4;
  data[5] = mediumStart / 4;
  data[6] = indirectStart / 4;
  data[7] = shell;
  data[9] = Number(shell > 0 && flatShells && triangles.length <= 1024);
  data.set(media, mediumStart);
  data.set(clips, clipStart);
  maps.append(data, texels);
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
  if (!clips.length) recordHistory?.(diffuseHistory(triangles, media, accurate));
  if (count) emit(0, triangles.length);
  return data;
}
