// Scene exports use local transforms. Only infer distances between root primitives in a common frame.
const ORIGIN = [0, 0, 0];
const UNIT = [1, 1, 1];
const IDENTITY = [0, 0, 0, 1];
const axes = [0, 1, 2];

function rounded(value) {
  return typeof value === 'number' ? Number(value.toPrecision(5)) : value;
}

function same(values, defaults) {
  return !values || (values.length === defaults.length && values.every((v, i) => v === defaults[i]));
}

function halfSize(geo) {
  if (geo.type === 'box') {
    const size = geo.size ?? [geo.width, geo.height, geo.depth];
    return Array.isArray(size) && size.length === 3 ? size.map(value => value / 2) : null;
  }
  if (geo.type === 'sphere') return [geo.radius, geo.radius, geo.radius];
  if (geo.type === 'cylinder' || geo.type === 'cone') {
    const radius = geo.radius ?? Math.max(geo.radiusBottom ?? 0, geo.radiusTop ?? 0);
    return [radius, geo.height / 2, radius];
  }
  if (geo.type === 'torus') return UNIT.map(() => geo.radius + (geo.tube ?? geo.tubeRadius));
  return null;
}

function primitiveBounds(node) {
  const { geo, rotation = IDENTITY, scale = UNIT, translation = ORIGIN } = node;
  if (node.parent || !geo || node.visible === false) return null;
  if (geo.type === 'line' && geo.from && geo.to && same(rotation, IDENTITY) && same(scale, UNIT)) {
    const ends = [geo.from, geo.to].map(point => axes.map(i => point[i] + translation[i]));
    const radius = geo.radius ?? 0;
    return { node, ends, radius, min: axes.map(i => Math.min(ends[0][i], ends[1][i]) - radius),
      max: axes.map(i => Math.max(ends[0][i], ends[1][i]) + radius) };
  }
  const half = halfSize(geo);
  if (!half || rotation.length !== 4 || !half.every(v => Number.isFinite(v) && v > 0)) return null;
  // Absolute rotation matrix times local half extents encloses the rotated shape.
  const [x, y, z, w] = rotation;
  const rows = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
  const size = rows.map(row => row.reduce((sum, v, i) => sum + Math.abs(v * scale[i]) * half[i], 0));
  return { node, min: axes.map(i => translation[i] - size[i]), max: axes.map(i => translation[i] + size[i]) };
}

function gap(a, b) {
  return Math.hypot(...axes.map(i => Math.max(0, a.min[i] - b.max[i], b.min[i] - a.max[i])));
}

function nearest(part, point, others) {
  const source = point ? { min: point, max: point } : part;
  let distance = Infinity;
  let neighbor;
  for (const other of others) {
    if (other === part) continue;
    const separation = gap(source, other) - (point ? part.radius : 0);
    if (separation <= 0) return null;
    if (separation < distance) {
      distance = separation;
      neighbor = other;
    }
  }
  if (!neighbor || distance < Math.max(0.0001, (part.radius ?? 0) * 0.5)) return null;
  return [part.node.id, point ? (point === part.ends[0] ? 'from' : 'to') : 'body', neighbor.node.id, rounded(distance)];
}

function supportGap(part, bounds) {
  const { node, min, max } = part;
  if (!same(node.rotation, IDENTITY) || !['box', 'cylinder'].includes(node.geo.type)) return null;
  const height = max[1] - min[1];
  if (height < 3 * Math.max(max[0] - min[0], max[2] - min[2])) return null;
  const below = bounds.filter(other => other !== part && other.max[1] < max[1]
    && other.min[0] <= max[0] && other.max[0] >= min[0] && other.min[2] <= max[2] && other.max[2] >= min[2]);
  below.sort((a, b) => b.max[1] - a.max[1]);
  if (!below.length) return null;
  const distance = min[1] - below[0].max[1];
  if (distance < height * 0.002 || distance > height * 0.25) return null;
  return [node.id, 'bottom', below[0].node.id, rounded(distance)];
}

const difference = (a, b) => axes.map(i => a[i] - b[i]);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
function unit(vector) {
  const length = Math.hypot(...vector);
  return vector.map(v => length ? v / length : 0);
}

// Two rods starting at the same joint can merge into a single stroke in projection.
// Compare their directions perpendicular to the viewing ray at the shared endpoint.
export function overlapHints(nodes, camera) {
  if (!camera.eye || camera.projection === 'orthographic') return [];
  const joints = new Map();
  const overlaps = [];
  for (const node of nodes) {
    if (node.geo?.type !== 'line') continue;
    const ends = primitiveBounds(node)?.ends;
    if (!ends) continue;
    for (const [index, start] of ends.entries()) {
      const ray = unit(difference(start, camera.eye));
      const axis = difference(ends[1 - index], start);
      const direction = unit(axis);
      const depth = dot(axis, ray);
      const projected = unit(difference(axis, ray.map(v => v * depth)));
      const key = encode(start);
      const others = joints.get(key) ?? [];
      for (const other of others) {
        if (dot(direction, other.direction) < 0.995 && dot(projected, other.projected) > 0.995) {
          overlaps.push([other.id, node.id]);
        }
        if (overlaps.length >= 4) return overlaps;
      }
      others.push({ id: node.id, direction, projected });
      joints.set(key, others);
    }
  }
  return overlaps;
}

export function gapHints(nodes) {
  const bounds = nodes.map(primitiveBounds).filter(Boolean);
  return bounds.flatMap(part => part.ends
    ? part.ends.map(point => nearest(part, point, bounds))
    : [supportGap(part, bounds) ?? nearest(part, null, bounds)])
    .filter(Boolean).sort((a, b) => a[3] - b[3]).slice(0, 6);
}

function similar(a, b) {
  if (a?.mapped || b?.mapped || a?.pattern || b?.pattern) return false;
  if (!Array.isArray(a?.color) || !Array.isArray(b?.color) || a.id === b.id || a.emission !== b.emission) return false;
  return Math.abs(a.metallic - b.metallic) < 0.12 && Math.abs(a.roughness - b.roughness) < 0.15
    && Math.hypot(...axes.map(i => Math.sqrt(a.color[i]) - Math.sqrt(b.color[i]))) < 0.12;
}

export function materialHints(scene, labels) {
  const materials = new Map(scene.materials.map(material => [material.id, material]));
  const byNode = new Map(scene.nodes.map(n => [n.id, materials.get(n.material)]));
  const pairs = new Map();
  for (const label of labels) {
    const a = byNode.get(label.id);
    for (const id of label.touching ?? []) {
      const b = byNode.get(id);
      if (!similar(a, b)) continue;
      const key = JSON.stringify([a.id, b.id].sort());
      if (!pairs.has(key)) pairs.set(key, [label.id, id]);
      if (pairs.size >= 4) return [...pairs.values()];
    }
  }
  return [...pairs.values()];
}

function nodeRow(node) {
  const row = [node.id, node.material, node.geo, node.translation ?? ORIGIN];
  if (!same(node.rotation, IDENTITY)) row.push({ rotation: node.rotation });
  if (!same(node.scale, UNIT)) row.push({ scale: node.scale });
  if (node.parent) row.push({ parent: node.parent });
  if (node.visible === false) row.push({ hidden: true });
  return row;
}

function encode(data) {
  return JSON.stringify(data, (_, value) => rounded(value));
}

// Samples lie on the visible surface, even for hollow or partly occluded objects.
export function compositionHints(labels) {
  return labels.filter(label => label.visible && Number.isFinite(label.x) && Number.isFinite(label.y) && label.visiblePixels > 0)
    .sort((a, b) => b.visiblePixels - a.visiblePixels).slice(0, 5)
    .map(label => [label.id, Math.round(label.x / 4.8), Math.round(label.y / 3.2),
      Math.round(label.visiblePixels / 153.6) / 10]);
}

function finishRow(material) {
  const row = [material.id, material.color, material.roughness, material.metallic, material.emission];
  if (material.optics) row.push(material.optics);
  if (material.pattern) row.push(material.pattern);
  if (material.mapped) row.push('map');
  if (material.tag && material.tag !== 'surface') row.push(material.tag);
  return row;
}

export function visualContext(scene, hints, changed, last, verifying = false) {
  const lines = [];
  const gaps = gapHints(scene.nodes);
  const similarPairs = materialHints(scene, hints);
  const overlaps = overlapHints(scene.nodes, scene.camera);
  const visibility = hints.filter(h => h.unavailable || !h.visible || h.touchesFrame || h.visiblePixels < 16)
    .map(h => h.unavailable ? ['unavailable'] : [h.id, h.offscreen ? 'outside' : !h.visible ? 'hidden' : h.touchesFrame ? 'edge' : 'tiny', ...(h.occluded_by ?? []).slice(0, 2)]);
  if (visibility.length) lines.push('Visibility (then occluders): ' + encode(visibility));
  if (gaps.length) lines.push('Possible gaps [part,end,nearest bounds,distance]: ' + encode(gaps));
  if (overlaps.length) lines.push('Nearly overlapping lines at the same joint in this view: ' + encode(overlaps));
  if (similarPairs.length) lines.push('Adjacent similar finishes: ' + encode(similarPairs));
  if (last) return lines.join('\n');
  lines.push('Camera ' + encode(scene.camera));
  const coverage = compositionHints(hints);
  if (coverage.length) lines.push('Largest watched parts [id,surface x%,y% from top,frame area%] ' + encode(coverage));
  lines.push('Materials [id,linear RGB,roughness,metallic,emission,optional pattern/map/tag] ' + encode(scene.materials.map(finishRow)));
  lines.push('Nodes [id,material,geo,translation,optional fields]. rotation is quaternion xyzw. For add-node use {id,material,geo,translation}.');
  const priority = new Set([...changed, ...coverage.map(row => row[0]), ...visibility.map(h => h[0]), ...gaps.flatMap(h => [h[0], h[2]])]);
  const nodes = [...scene.nodes].sort((a, b) => Number(priority.has(b.id)) - Number(priority.has(a.id)));
  let remaining = verifying ? 2000 : 6400;
  let omitted = scene.omittedNodes;
  for (const node of nodes) {
    const row = encode(nodeRow(node));
    if (row.length > remaining) {
      omitted++;
      continue;
    }
    remaining -= row.length;
    lines.push(row);
  }
  if (omitted) lines.push(omitted + ' nodes omitted. Never infer absence from this list.');
  return lines.join('\n');
}