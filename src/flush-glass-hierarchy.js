import { glassSphereRadius } from './primitive-depth.js';

// Two RGBA texels per branching node. The skip address makes both levels
// stackless. Each mesh has one object-space tree shared by all instances.
function bounds(items, first, last) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let index = first; index < last; index++) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], items[index].low[axis]);
      high[axis] = Math.max(high[axis], items[index].high[axis]);
    }
  }
  return { low, high };
}

function build(data, items, first, last, refit) {
  const { low, high } = bounds(items, first, last);
  const offset = data.length;
  const leaf = last - first === 1;
  data.push(...low, leaf ? items[first].id : 0, ...high, 0);
  if (!leaf) {
    if (!refit) {
      const extents = high.map((value, axis) => value - low[axis]);
      const axis = extents.indexOf(Math.max(...extents));
      const center = item => item.low[axis] + item.high[axis];
      const ordered = items.slice(first, last).sort((a, b) => center(a) - center(b));
      for (let i = first; i < last; i++) items[i] = ordered[i - first];
    }
    const middle = Math.floor((first + last) / 2);
    build(data, items, first, middle, refit);
    build(data, items, middle, last, refit);
  }
  data[offset + 7] = data.length / 4;
  return { low, high };
}

function meshTree(data, geometry, normals, history) {
  const items = [];
  const { positions, indices } = geometry;
  const start = data.length / 4;
  for (let i = 0; i < indices.length; i += 3) {
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    items.push({ low, high, id: data.length / 4 });
    for (let j = i; j < i + 3; j++) {
      const vertex = indices[j] * 3;
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[vertex + axis];
        low[axis] = Math.min(low[axis], value);
        high[axis] = Math.max(high[axis], value);
        data.push(value);
      }
      data.push(0);
    }
    for (let j = i; j < i + 3; j++) {
      const vertex = indices[j] * 3;
      data.push(normals?.[vertex] ?? 0, normals?.[vertex + 1] ?? 0, normals?.[vertex + 2] ?? 0, 0);
    }
  }
  const root = data.length / 4;
  const refit = history.order?.length === items.length;
  const ordered = refit ? history.order.map(index => items[index]) : items;
  const box = build(data, ordered, 0, items.length, refit);
  if (!refit) history.order = ordered.map(item => (item.id - start) / 6);
  return { ...box, root, end: data.length / 4, start };
}

function worldBox(volume, mesh, id) {
  const { matrix } = volume.view;
  const low = [];
  const high = [];
  for (let axis = 0; axis < 3; axis++) {
    let minimum = matrix[12 + axis];
    let maximum = minimum;
    if (mesh) {
      for (let j = 0; j < 3; j++) {
        const scale = matrix[4 * j + axis];
        minimum += Math.min(scale * mesh.low[j], scale * mesh.high[j]);
        maximum += Math.max(scale * mesh.low[j], scale * mesh.high[j]);
      }
    } else {
      const radius = Math.hypot(matrix[axis], matrix[axis + 4], matrix[axis + 8]);
      minimum -= radius;
      maximum += radius;
    }
    low.push(minimum);
    high.push(maximum);
  }
  return { low, high, id, size: (high[0] - low[0]) * (high[1] - low[1]) * (high[2] - low[2]) };
}

// A separate sphere in air admits an exact entry-to-exit chord. Exclude
// touching bounds too, since those must participate in priority resolution.
function isolated(body, data, start) {
  for (let node = start; node < data.length;) {
    const skip = data[node + 7] * 4;
    let outside = false;
    for (let axis = 0; axis < 3; axis++) {
      if (body.low[axis] > data[node + 4 + axis] || body.high[axis] < data[node + axis]) outside = true;
    }
    if (!outside && data[node + 3] && data[node + 3] !== body.id) return false;
    node = outside ? skip : node + 8;
  }
  return true;
}

export function volumeHierarchy(volumes, accurate, normalsFor, history) {
  const control = 4 + 24 * volumes.length;
  const data = Array(control + 4).fill(0);
  const meshes = new Map();
  const bodies = [];
  let crossings = 0;
  for (const [index, volume] of volumes.entries()) {
    const { view, inverse, analytic, boundary } = volume;
    const { source, matrix } = view;
    const { material } = source;
    const offset = 4 + 24 * index;
    const priority = material.dielectricPriority ?? 0;
    if (!Number.isFinite(priority)) throw new RangeError('Pass a finite number for dielectricPriority.');
    const channels = [];
    for (let i = 0; i < 3; i++) {
      data[offset + i] = matrix[12 + i];
      for (let j = 0; j < 3; j++) data[offset + 4 + 4 * i + j] = inverse[i * 3 + j];
      const tint = material.attenuationColor?.[i] ?? 1;
      data[offset + 16 + i] = Math.log(Math.min(1, Math.max(0.001, tint))) / (material.attenuationDistance ?? Infinity);
      data[offset + 20 + i] = (material.color?.[i] ?? 1) * material.transmission;
      channels.push(data[offset + 16 + i], data[offset + 20 + i]);
    }
    data[offset + 19] = material.ior ?? 1.5;
    data[offset + 3] = analytic ? 1 : boundary.kind === 'thin' ? -1 : 0;
    let mesh;
    if (!analytic) {
      const geometry = boundary.geometry;
      mesh = meshes.get(geometry);
      if (!mesh) {
        const key = source.geometry?.indices ?? geometry.indices;
        if (!history.has(key)) history.set(key, {});
        mesh = meshTree(data, geometry, normalsFor(volume), history.get(key));
        meshes.set(geometry, mesh);
      }
      data[offset + 11] = mesh.root;
      data[offset + 15] = mesh.end;
      data[offset + 23] = boundary.kind === 'thin' ? material.thickness : mesh.start + 3;
    }
    crossings += analytic ? 2 : boundary.geometry.indices.length / 3;
    const box = worldBox(volume, mesh, index + 1);
    const key = [source.name ?? '', data[offset + 19], ...channels, material.roughness, material.metallic, ...matrix].join('/');
    bodies.push({ ...box, priority, key });
  }
  // Larger priority wins. At equal priority narrower solids take precedence,
  // then a stable material key resolves exact duplicates independent of draw order.
  bodies.sort((a, b) => a.priority - b.priority || b.size - a.size || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  bodies.forEach(({ id }, rank) => { data[4 + (id - 1) * 24 + 7] = rank + 1; });
  data[0] = volumes.length;
  data[3] = accurate ? 64 : 24;
  data[control] = data.length / 4;
  const root = build(data, bodies, 0, bodies.length, false);
  for (const body of bodies) {
    const volume = volumes[body.id - 1];
    if (bodies.length < 2 || !volume.analytic) continue;
    const radius = glassSphereRadius(volume.view);
    if (radius && isolated(body, data, data[control] * 4)) data[4 + (body.id - 1) * 24 + 11] = radius;
  }
  const total = bodies.reduce((sum, body) => sum + body.size, 0);
  const extent = root.high.reduce((size, value, axis) => size * (value - root.low[axis]), 1);
  data[control + 1] = data.length / 4;
  data[control + 2] = Math.ceil((crossings + 1) / data[3]) + (accurate ? 4 : 1);
  data[control + 3] = meshes.size;
  const packed = new Float32Array(data);
  // Avoid dispatching empty continuation rounds for a field of separate lenses.
  packed.queue = bodies.length >= 9 && total >= extent * 2;
  return packed;
}
