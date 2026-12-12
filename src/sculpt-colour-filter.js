import { createMeshData } from './mesh-data.js';

// The colour filter of the whole-mesh sculpt filters: { filter: 'colour', op, amount, color, strength, iterations, useMask }
// changes the `color` corner attribute that the color brush and the vertex_color edit write. Ops (red, green, blue in 0 to 1):
//   fill        mixes every colour toward `color`
//   hue         turns the hue by `amount` of a full turn (0.5 is the opposite colour)
//   saturation  saturation * (1 + amount)
//   value       value * (1 + amount), the largest channel
//   brightness  each channel + amount
//   contrast    (channel - 0.5) * (1 + amount) + 0.5
//   smooth      mixes each vertex colour toward the mean colour of its neighbour vertices, `iterations` times
// `strength` (0 to 1, default 1) is how far each corner moves from its old colour to the result. A vertex with mask 1 keeps
// its colour and mask 0.5 moves half as far, unless `useMask` is false. The result is clamped to 0..1. The positions are
// untouched. A mesh with no `color` corner attribute is refused. It runs through sculptFilterMesh, not inside a sculpt edit.

export const COLOUR_FILTER = 'colour';
export const COLOUR_OPS = Object.freeze(['fill', 'hue', 'saturation', 'value', 'brightness', 'contrast', 'smooth']);
export const MAX_COLOUR_ITERATIONS = 64;
const COLOUR_KEYS = ['filter', 'op', 'amount', 'color', 'strength', 'iterations', 'useMask'];
const AMOUNT_OPS = ['hue', 'saturation', 'value', 'brightness', 'contrast'];

function fail(field, value, expected) {
  return new TypeError(`Colour filter ${field} must be ${expected}; got ${JSON.stringify(value)?.slice(0, 40)}.`);
}

function inRange(value, minimum, maximum) {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function normalizeColourEntry(entry) {
  for (const key of Object.keys(entry)) {
    if (!COLOUR_KEYS.includes(key)) throw fail(key, entry[key], `one of ${COLOUR_KEYS.join(', ')}; remove "${key.slice(0, 32)}"`);
  }
  if (!COLOUR_OPS.includes(entry.op)) throw fail('op', entry.op, `one of ${COLOUR_OPS.join(', ')}`);
  const strength = entry.strength === undefined ? 1 : entry.strength;
  if (!inRange(strength, 0, 1)) throw fail('strength', strength, 'a number from 0 to 1, such as 1');
  const iterations = entry.iterations === undefined ? 1 : entry.iterations;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_COLOUR_ITERATIONS) throw fail('iterations', iterations, `a whole number from 1 to ${MAX_COLOUR_ITERATIONS}, such as 4`);
  const useMask = entry.useMask === undefined ? true : entry.useMask;
  if (typeof useMask !== 'boolean') throw fail('useMask', useMask, 'true or false');
  if (AMOUNT_OPS.includes(entry.op) && !inRange(entry.amount, -1, 1)) throw fail('amount', entry.amount, `a number from -1 to 1 for ${entry.op}, such as 0.2`);
  const color = entry.color;
  if (entry.op === 'fill' && !(Array.isArray(color) && color.length === 3 && color.every(channel => inRange(channel, 0, 1)))) {
    throw fail('color', color, 'three numbers from 0 to 1 (red, green, blue) for fill, such as [1, 0.2, 0]');
  }
  return { op: entry.op, amount: entry.amount, color, strength, iterations, useMask };
}

const clampUnit = value => Math.min(1, Math.max(0, value));

function toHsv([red, green, blue]) {
  const high = Math.max(red, green, blue);
  const spread = high - Math.min(red, green, blue);
  let hue = 0;
  if (spread > 0) {
    if (high === red) hue = ((green - blue) / spread + 6) % 6;
    else if (high === green) hue = (blue - red) / spread + 2;
    else hue = (red - green) / spread + 4;
  }
  return [hue / 6, high === 0 ? 0 : spread / high, high];
}

function fromHsv([hue, saturation, value]) {
  const sector = (((hue % 1) + 1) % 1) * 6;
  const channel = offset => {
    const position = (sector + offset) % 6;
    return value * (1 - saturation * Math.max(0, Math.min(position, 4 - position, 1)));
  };
  return [channel(5), channel(3), channel(1)];
}

function recolour(colour, entry) {
  if (entry.op === 'fill') return entry.color;
  if (entry.op === 'brightness') return colour.map(channel => clampUnit(channel + entry.amount));
  if (entry.op === 'contrast') return colour.map(channel => clampUnit((channel - 0.5) * (1 + entry.amount) + 0.5));
  const [hue, saturation, value] = toHsv(colour);
  if (entry.op === 'hue') return fromHsv([hue + entry.amount, saturation, value]).map(clampUnit);
  if (entry.op === 'saturation') return fromHsv([hue, clampUnit(saturation * (1 + entry.amount)), value]).map(clampUnit);
  return fromHsv([hue, saturation, clampUnit(value * (1 + entry.amount))]).map(clampUnit);
}

/** The vertices that share a face edge with each vertex. */
function vertexNeighbours(mesh) {
  const neighbours = Array.from({ length: mesh.vertexCount }, () => new Set());
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const size = mesh.faceOffsets[face + 1] - start;
    for (let index = 0; index < size; index++) {
      const here = mesh.cornerVertices[start + index];
      const next = mesh.cornerVertices[start + (index + 1) % size];
      if (here === next) continue;
      neighbours[here].add(next);
      neighbours[next].add(here);
    }
  }
  return neighbours;
}

function vertexMeans(mesh, colors) {
  const sums = new Float64Array(mesh.vertexCount * 3);
  const counts = new Uint32Array(mesh.vertexCount);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const vertex = mesh.cornerVertices[corner];
    counts[vertex]++;
    for (let channel = 0; channel < 3; channel++) sums[vertex * 3 + channel] += colors[corner * 3 + channel];
  }
  return { sums, counts };
}

/** Where each corner of a vertex is pulled by `smooth`: the mean of the neighbours' mean colours (null when it has none). */
function smoothTargets(mesh, colors, neighbours) {
  const { sums, counts } = vertexMeans(mesh, colors);
  return neighbours.map(around => {
    const target = [0, 0, 0];
    let used = 0;
    for (const other of around) {
      if (counts[other] === 0) continue;
      used++;
      for (let channel = 0; channel < 3; channel++) target[channel] += sums[other * 3 + channel] / counts[other];
    }
    return used === 0 ? null : target.map(sum => sum / used);
  });
}

function pass(mesh, colors, entry, weights, neighbours) {
  const next = Float64Array.from(colors);
  const targets = entry.op === 'smooth' ? smoothTargets(mesh, colors, neighbours) : null;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const vertex = mesh.cornerVertices[corner];
    const share = weights[vertex] * entry.strength;
    if (share === 0) continue;
    const old = [colors[corner * 3], colors[corner * 3 + 1], colors[corner * 3 + 2]];
    const goal = targets ? targets[vertex] : recolour(old, entry);
    if (!goal) continue;
    for (let channel = 0; channel < 3; channel++) next[corner * 3 + channel] = old[channel] + share * (goal[channel] - old[channel]);
  }
  return next;
}

/** Recolour the `color` corner attribute of a mesh. Returns `{ mesh, movedVertices: 0, changedCorners }`. */
export function sculptColourFilterMesh(mesh, rawEntry) {
  const entry = normalizeColourEntry(rawEntry);
  const existing = mesh.attributes.corner?.color;
  if (!existing) throw new RangeError('The colour filter needs corner colours and this mesh has none; paint with a color stroke or a vertex_color edit first.');
  if (existing.size !== 3) throw new RangeError(`The colour filter needs 3-component corner colours (red, green, blue) and this mesh's color has ${existing.size}; repaint it with a color stroke or a vertex_color edit to get 3.`);
  const mask = mesh.attributes.point.mask?.size === 1 ? mesh.attributes.point.mask.data : null;
  const weights = new Float64Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) weights[vertex] = entry.useMask && mask ? 1 - clampUnit(mask[vertex]) : 1;
  const neighbours = entry.op === 'smooth' ? vertexNeighbours(mesh) : null;
  const iterations = entry.op === 'smooth' ? entry.iterations : 1;
  let colors = Float64Array.from(existing.data);
  for (let round = 0; round < iterations; round++) colors = pass(mesh, colors, entry, weights, neighbours);
  const result = Float32Array.from(colors);
  let changedCorners = 0;
  for (let slot = 0; slot < result.length; slot += 3) {
    if (result[slot] !== existing.data[slot] || result[slot + 1] !== existing.data[slot + 1] || result[slot + 2] !== existing.data[slot + 2]) changedCorners++;
  }
  const attributes = { ...mesh.attributes, corner: { ...mesh.attributes.corner, color: { data: result, size: 3 } } };
  const painted = createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
  return { mesh: painted, movedVertices: 0, changedCorners };
}
