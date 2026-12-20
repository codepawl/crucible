import { glassVolume, packVolumes, separateOpaque } from './flush-glass-volumes.js';
import { glassSphereRadius, glassEllipsoid } from './primitive-depth.js';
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
  const layout = {};
  let previous;
  let tree;
  let accumulate;
  return (views, incomplete, globalPlanes, allowVolumes = true) => {
    const surfaces = views.filter(raySurface).map(view => {
      const own = view.source.clipPlanes;
      if (own == null) return { ...view, planes: globalPlanes };
      const planes = new Float32Array(own.length * 4);
      packClipPlanes(own, planes);
      return { ...view, planes };
    });
    const keys = surfaces.map(view => {
      const { geometry, matrix, planes, source: { material, castShadow } } = view;
      return [allowVolumes, geometry, view.source.name, material.glassBoundary, material.dielectricPriority, glassEllipsoid(view), material.normalMap, material.doubleSided, material.mediumContinues, material.opacity,
        ...(material.attenuationColor ?? []), material.attenuationDistance, ...matrix, ...(material.color ?? []), ...(material.emissiveColor ?? []), material.emission, material.metallic, material.roughness, material.transmission, material.ior, material.thickness, material.alphaMode, material.map, castShadow, ...(planes ?? [])];
    });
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
    }, history => { accumulate = history; }, layout, allowVolumes);
    accumulate?.(tree);
    previous = complete ? keys : null;
    return tree;
  };
}

// Preorder, four RGBA texels per node. A box carries the first index after
// its subtree. A leaf carries a triangle and the material's diffuse and
// emissive colours. Both shaders walk this without a recursion stack.
export function glassTree(views, accurate, incomplete, recordHistory, layout = {}, allowVolumes = true) {
  const shells = views.filter(view => view.source.material.transmission > 0);
  const boundaries = new Map();
  const volumes = allowVolumes ? shells.map(view => glassVolume(view, boundaries)) : [];
  const eligible = volumes.length > 0 && volumes.every(Boolean) &&
    !views.some(view => view.source.material.alphaMode === 'mask') &&
    !(volumes.length > 1 && volumes.some(volume => volume.view.source.material.map));
  const triangles = [];
  const materials = [];
  const media = [];
  let shell = 0;
  let flatShells = true;
  let sphere;
  let traceOpaque = true;
  const maps = rayMaterials();
  const clips = [];
  const maximum = accurate ? 262144 : 32768;
  const instanced = eligible && (volumes.length > 24 || views.reduce((sum, view) => sum + view.geometry.indices.length / 3, 0) > maximum);
  const unique = new Set();
  let cost = 0;
  const point = vec3.create();
  for (const view of views) {
    const { geometry, matrix, source } = view;
    const material = source.material;
    if (!raySurface(view)) continue;
    const id = material.transmission > 0 ? ++shell : 0;
    const radius = id === 1 && !material.glassBoundary ? glassSphereRadius(view) : 0;
    const { indices, positions } = geometry;
    if (!id && material.alphaMode === 'mask') traceOpaque = false;
    if (instanced && id && (volumes[id - 1].analytic || unique.has(volumes[id - 1].boundary.geometry))) continue;
    const mesh = instanced && id ? volumes[id - 1].boundary.geometry : geometry;
    cost += mesh.indices.length / 3;
    if (cost > maximum) {
      traceOpaque = false;
      if (id) flatShells = false;
      incomplete('glass ray geometry', indices.length / 3);
      continue;
    }
    if (instanced && id) {
      unique.add(mesh);
      continue;
    }
    if (radius) sphere = { centerRadius: [matrix[12], matrix[13], matrix[14], radius], first: triangles.length, count: indices.length / 3 };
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
  const volumeStart = texels + maps.length;
  const packed = eligible && traceOpaque && !(shell === 1 && sphere)
    ? packVolumes(volumes, accurate, layout.meshHistory ??= new WeakMap()) : null;
  const data = new Float32Array(Math.ceil((volumeStart + (packed?.length ?? 0)) / 4096) * 4096);
  data.set([count, metadata / 4, texels / 4, accurate ? 5 : 2]);
  for (const [index, record] of materials.entries()) data.set(record, metadata + index * 12);
  data[4] = clipStart / 4;
  data[5] = mediumStart / 4;
  data[6] = indirectStart / 4;
  data[7] = shell;
  data[9] = Number(shell > 0 && flatShells && triangles.length <= 1024);
  // A single smooth ball has an exact exit. Keep its triangles for secondary
  // rays and shadows, which can still hit it from elsewhere in the scene.
  if (shell === 1 && sphere && !instanced) {
    data[9] = 1;
    data.set(sphere.centerRadius, 12);
  }
  data.set(media, mediumStart);
  data.set(clips, clipStart);
  maps.append(data, texels);
  let cursor = 1;
  let refit = false;
  function emit(first, last) {
    const base = cursor++ * 16;
    if (last === first + 1) {
      data.set(triangles[first], base);
      return;
    }
    const middle = Math.floor((first + last) / 2);
    if (refit) {
      const left = cursor * 16;
      emit(first, middle);
      const right = cursor * 16;
      emit(middle, last);
      for (let axis = 0; axis < 3; axis++) {
        let minimum = Infinity;
        let maximum = -Infinity;
        for (const child of [left, right]) {
          minimum = Math.min(minimum, data[child + axis], data[child + 4 + axis]);
          maximum = Math.max(maximum, data[child + axis], data[child + 4 + axis]);
          if (data[child + 15] < 0) {
            minimum = Math.min(minimum, data[child + 8 + axis]);
            maximum = Math.max(maximum, data[child + 8 + axis]);
          }
        }
        data[base + axis] = minimum;
        data[base + axis + 4] = maximum;
      }
      data[base + 15] = cursor;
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
    emit(first, middle);
    emit(middle, last);
    data[base + 15] = cursor;
  }
  if (!clips.length) recordHistory?.(diffuseHistory(triangles, media, accurate));
  if (packed) {
    data[9] = 1;
    data[11] = volumeStart / 4;
    // Keep the opaque and mesh ranges contiguous. Analytic shells only
    // need triangle leaves for later reflected rays.
    const kind = triangle => {
      const id = media[(-triangle[15] - 1) * 4];
      return id ? (volumes[id - 1].analytic ? 2 : 1) : 0;
    };
    const topology = views.flatMap(view => [view.geometry.indices, view.geometry.indices.length]);
    const kinds = triangles.map(kind);
    refit = layout.topology?.length === topology.length && topology.every((value, i) => value === layout.topology[i]) &&
      kinds.length === layout.kinds.length && kinds.every((value, i) => value === layout.kinds[i]);
    if (refit) {
      const original = triangles.slice();
      for (const [i, index] of layout.order.entries()) triangles[i] = original[index];
    } else triangles.sort((a, b) => kind(a) - kind(b));
    let first = 0;
    for (let group = 0; group < 3; group++) {
      let end = first;
      while (end < triangles.length && kind(triangles[end]) === group) end++;
      if (end > first) emit(first, end);
      if (group === 0) {
        data[10] = cursor;
        packed[1] = separateOpaque(volumes, triangles, end) ? cursor : 1;
      }
      if (group === 1) packed[2] = cursor;
      first = end;
    }
    if (!refit) {
      layout.topology = topology;
      layout.kinds = kinds;
      layout.order = triangles.map(triangle => -triangle[15] - 1);
    }
    data.set(packed, volumeStart);
    data.volumeInfo = {
      bodies: shell, queue: packed.queue, meshes: packed[7 + 24 * shell], batches: packed[6 + 24 * shell],
      thin: volumes.filter(volume => volume.boundary?.kind === 'thin').length,
      repaired: volumes.filter(volume => volume.boundary?.kind === 'repair').length,
      solidified: volumes.filter(volume => volume.boundary?.kind === 'solidify').length,
    };
    data[0] = cursor - 1;
  } else if (data[15] && traceOpaque && triangles.length - sphere.count <= 1024) {
    // An outgoing ray cannot re-enter its own sphere. Put the opaque tree
    // first, then keep the full range available to reflected rays.
    const ball = triangles.splice(sphere.first, sphere.count);
    if (triangles.length) emit(0, triangles.length);
    data[10] = cursor;
    for (const face of ball) triangles.push(face);
    emit(triangles.length - ball.length, triangles.length);
    data[0] = cursor - 1;
  } else if (count) emit(0, triangles.length);
  return data;
}
