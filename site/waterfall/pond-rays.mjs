import { blink, lid } from './pond-frog.mjs';
import { vec3 } from 'gl-matrix';

// Stackless BVH. Each box stores the address after its subtree. Leaves
// contain triples of world-space vertices and a linear reflection colour.
export function buildTree(parts) {
  const triangles = [];
  for (const part of parts) {
    const label = part.label,
      jet = /^waterfall-\d+$/.test(label);
    if (!jet && !/^(riverbed|fallstone|lily-|reed-frog-|duckweed-)/.test(label)) continue;
    const { positions, indices } = part.geometry,
      transform = part.matrix;
    const rock = label.startsWith('fallstone') || label === 'riverbed';
    const tint =
      label === 'riverbed'
        ? part.material.color
        : rock
          ? [0.084, 0.076, 0.066]
          : jet
            ? [0.64, 0.72, 0.74]
            : part.material.color;
    const point = (i) => vec3.transformMat4([], positions.subarray(3 * i, 3 * i + 3), transform);
    const add = (a, b, component) => {
      const v = [point(a), point(b), point(component)];
      if (rock && (v.every((_point) => _point[1] < 0.07) || v.every((_point2) => _point2[2] < -10.94))) return;
      const center = [0, 1, 2].map((k) => (v[0][k] + v[1][k] + v[2][k]) / 3);
      triangles.push({
        v,
        center,
        tint,
        part,
        ids: [a, b, component],
        rock,
      });
    };
    // Downsample known parametric grids, retaining both boundary rows.
    const grid = jet
      ? [24, 68, 4]
      : {
          7257: [176, 40, 4],
          589: [18, 30, 3],
          7921: [88, 88, 4],
          1961: [52, 36, 4],
        }[positions.length / 3];
    if (grid && !rock) {
      const [w, h, stride] = grid;
      for (let y = 0; y < h; y += stride)
        for (let x = 0; x < w; x += stride) {
          const a = y * (w + 1) + x,
            b = a + Math.min(w - x, stride),
            distance = Math.min(h - y, stride) * (w + 1);
          add(a, b, a + distance);
          add(b, b + distance, a + distance);
        }
    } else for (let i = 0; i < indices.length; i += 3) add(indices[i], indices[i + 1], indices[i + 2]);
  }
  const packed = [0, 0, 0, 0, 0, 0, 0, 0],
    nodes = [],
    moving = [];
  function node(list) {
    const at = packed.length;
    if (!list[0].rock) nodes.push(at);
    const lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity];
    for (const tri of list)
      for (const v of tri.v)
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], v[k]);
          hi[k] = Math.max(hi[k], v[k]);
        }
    const leaf = list.length <= 6;
    packed.push(...lo, 0, ...hi, leaf ? list.length : 0);
    if (leaf) {
      for (const { v, tint, part, ids, rock } of list) {
        if (!rock)
          moving.push({
            at: packed.length,
            part,
            ids,
            eyelid: part.material.snippet === lid,
          });
        for (let k = 0; k < 3; k++) packed.push(...v[k], tint[k]);
      }
    } else {
      let axis = 0;
      for (let k = 1; k < 3; k++) if (hi[k] - lo[k] > hi[axis] - lo[axis]) axis = k;
      list.sort((a, b) => a.center[axis] - b.center[axis]);
      const mid = list.length >> 1;
      node(list.slice(0, mid));
      node(list.slice(mid));
    }
    packed[at + 3] = packed.length / 4;
  }
  // Contiguous moving subtree first. Static rocks never need to be uploaded again.
  const live = triangles.filter((t) => !t.rock),
    rocks = triangles.filter((t) => t.rock);
  node(live);
  const split = packed.length;
  if (rocks.length) node(rocks);
  packed[3] = packed.length / 4;
  nodes.unshift(0);
  const data = new Float32Array(Math.ceil(packed.length / 4096) * 4096);
  data.set(packed);
  const rows = Math.ceil(split / 4096);
  // Each shared vertex is transformed once per pose, even on a dense pad.
  // Precompute the scatter map in tree order, including the eyelid triangles.
  const batches = new Map();
  const offsets = new Uint32Array(moving.length);
  const corners = new Uint32Array(moving.length * 3);
  const lids = [];
  let length = 0;
  for (const [row, { part, ids, at, eyelid }] of moving.entries()) {
    if (!batches.has(part)) batches.set(part, new Map());
    const vertices = batches.get(part);
    offsets[row] = at;
    for (let k = 0; k < 3; k++) {
      const id = ids[k];
      if (!vertices.has(id)) {
        vertices.set(id, length);
        length += 3;
      }
      corners[3 * row + k] = vertices.get(id);
    }
    if (eyelid) {
      const { uvs } = part.geometry;
      lids.push({ at, bend: 0.12 * Math.sin(2 * Math.PI * uvs[2 * ids[0]]), limit: Math.cos(Math.PI * uvs[2 * ids[0] + 1]) });
    }
  }
  const world = new Float32Array(length);
  const transforms = Array.from(batches, ([part, vertices]) => {
    const source = Uint32Array.from(vertices.keys(), id => id * 3);
    const target = Uint32Array.from(vertices.values());
    return { part, source, target };
  });
  batches.clear();
  function refit(t) {
    const closure = blink(t);
    for (const { part, source, target } of transforms) {
      const { positions, morphTargets } = part.geometry;
      const transform = part.matrix;
      const weights = part.morph?.weights;
      for (let j = 0; j < source.length; j++) {
        const i = source[j];
        let x = positions[i];
        let y = positions[i + 1];
        let z = positions[i + 2];
        if (weights) {
          for (let k = 0; k < weights.length; k++) {
            const delta = morphTargets[k].positions;
            x += weights[k] * delta[i];
            y += weights[k] * delta[i + 1];
            z += weights[k] * delta[i + 2];
          }
        }
        for (let axis = 0; axis < 3; axis++)
          world[target[j] + axis] =
            transform[axis] * x + transform[axis + 4] * y + transform[axis + 8] * z + transform[axis + 12];
      }
    }
    for (let j = 0; j < offsets.length; j++) {
      for (let k = 0; k < 3; k++) {
        const at = offsets[j] + 4 * k;
        const vertex = corners[3 * j + k];
        data[at] = world[vertex];
        data[at + 1] = world[vertex + 1];
        data[at + 2] = world[vertex + 2];
      }
    }
    for (const { at, bend, limit } of lids) {
      if (limit <= -1.04 + 2.12 * closure + bend * closure * (1 - closure)) continue;
      data.copyWithin(at + 4, at, at + 3);
      data.copyWithin(at + 8, at, at + 3);
    }
    // Reverse pre-order ensures child bounds are current before each parent.
    for (let j = nodes.length - 1; j >= 0; j--) {
      const baseOffset = nodes[j],
        count = data[baseOffset + 7],
        first = baseOffset + 8,
        second = data[first + 3] * 4;
      for (let k = 0; k < 3; k++) {
        let lo = Infinity,
          hi = -Infinity;
        if (count) {
          for (let i = first + k; i < first + 12 * count; i += 4) {
            lo = Math.min(lo, data[i]);
            hi = Math.max(hi, data[i]);
          }
        } else {
          lo = data[first + k];
          hi = data[first + k + 4];
          if (second < data[baseOffset + 3] * 4) {
            lo = Math.min(lo, data[second + k]);
            hi = Math.max(hi, data[second + k + 4]);
          }
        }
        data[baseOffset + k] = lo;
        data[baseOffset + 4 + k] = hi;
      }
    }
  }
  refit(0);
  return {
    data,
    refit,
    rows,
    moving,
    nodes,
  };
}
