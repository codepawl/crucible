import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, applyMeshEdits, sculptFilterMesh } from '../src/mesh.js';
import { MAX_CLOTH_EDGE_UPDATES, CLOTH_MODES, CLOTH_MAX_SWEEPS, CLOTH_STEP_FRACTION, clothEdgeUpdates } from '../src/sculpt-cloth-filter.js';

function buildMesh(positions, faces, mask) {
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => {
    faceOffsets[index + 1] = faceOffsets[index] + face.length;
  });
  const attributes = { point: mask ? { mask: { data: Float32Array.from(mask), size: 1 } } : {} };
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()), attributes });
}

// A flat sheet of `cells` by `cells` quads in the x-z plane, from 0 to 1, with the outer ring of vertices masked.
function pinnedSheet(cells, pinBorder = true) {
  const positions = [];
  const mask = [];
  for (let row = 0; row <= cells; row++) {
    for (let column = 0; column <= cells; column++) {
      positions.push(column / cells, 0, row / cells);
      const onBorder = row === 0 || column === 0 || row === cells || column === cells;
      mask.push(pinBorder && onBorder ? 1 : 0);
    }
  }
  const faces = [];
  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) {
      const first = row * (cells + 1) + column;
      faces.push([first, first + 1, first + cells + 2, first + cells + 1]);
    }
  }
  return buildMesh(positions, faces, mask);
}

// A closed sphere of triangles: an octahedron split `levels` times and pushed out to radius 1.
function sphereMesh(levels = 2, upperHalfOnly = false) {
  let vertices = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  let triangles = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]];
  for (let level = 0; level < levels; level++) {
    const midpoints = new Map();
    const midpoint = (first, second) => {
      const key = first < second ? `${first}:${second}` : `${second}:${first}`;
      if (!midpoints.has(key)) {
        const mean = vertices[first].map((value, axis) => (value + vertices[second][axis]) / 2);
        const length = Math.hypot(...mean);
        vertices.push(mean.map(value => value / length));
        midpoints.set(key, vertices.length - 1);
      }
      return midpoints.get(key);
    };
    const next = [];
    for (const [first, second, third] of triangles) {
      const ab = midpoint(first, second);
      const bc = midpoint(second, third);
      const ca = midpoint(third, first);
      next.push([first, ab, ca], [ab, second, bc], [ca, bc, third], [ab, bc, ca]);
    }
    triangles = next;
  }
  if (upperHalfOnly) {
    const kept = triangles.filter(triangle => triangle.every(vertex => vertices[vertex][1] > -1e-9));
    const used = [...new Set(kept.flat())].sort((first, second) => first - second);
    const newIndex = new Map(used.map((vertex, index) => [vertex, index]));
    return buildMesh(used.flatMap(vertex => vertices[vertex]), kept.map(triangle => triangle.map(vertex => newIndex.get(vertex))));
  }
  return buildMesh(vertices.flat(), triangles);
}

// The sheet with only its two corners on one side held, which is the hardest case for the edge limit.
function cornerPinnedSheet(cells) {
  const free = pinnedSheet(cells, false);
  const mask = new Float32Array(free.vertexCount);
  mask[0] = 1;
  mask[cells] = 1;
  return createMeshData({ positions: free.positions, faceOffsets: free.faceOffsets, cornerVertices: free.cornerVertices, attributes: { point: { mask: { data: mask, size: 1 } } } });
}

// The longest and shortest edge of `after` as a share of the same edge in `before`, and the farthest any vertex moved.
function edgeRatios(before, after) {
  const seen = new Set();
  let longest = 0;
  let shortest = Infinity;
  for (let face = 0; face < before.faceCount; face++) {
    const start = before.faceOffsets[face];
    const size = before.faceOffsets[face + 1] - start;
    for (let corner = 0; corner < size; corner++) {
      const first = before.cornerVertices[start + corner];
      const second = before.cornerVertices[start + ((corner + 1) % size)];
      const key = Math.min(first, second) * before.vertexCount + Math.max(first, second);
      if (seen.has(key)) continue;
      seen.add(key);
      const ratio = Math.hypot(...pointAt(after, first).map((value, axis) => value - pointAt(after, second)[axis])) / Math.hypot(...pointAt(before, first).map((value, axis) => value - pointAt(before, second)[axis]));
      longest = Math.max(longest, ratio);
      shortest = Math.min(shortest, ratio);
    }
  }
  return { longest, shortest };
}

function farthestMove(before, after) {
  let farthest = 0;
  for (let vertex = 0; vertex < before.vertexCount; vertex++) {
    farthest = Math.max(farthest, Math.hypot(...pointAt(after, vertex).map((value, axis) => value - pointAt(before, vertex)[axis])));
  }
  return farthest;
}

function pointAt(mesh, vertex) {
  return [0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis]);
}

function meanEdgeLength(mesh) {
  let total = 0;
  let count = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const size = mesh.faceOffsets[face + 1] - start;
    for (let corner = 0; corner < size; corner++) {
      const first = pointAt(mesh, mesh.cornerVertices[start + corner]);
      const second = pointAt(mesh, mesh.cornerVertices[start + ((corner + 1) % size)]);
      total += Math.hypot(...first.map((value, axis) => value - second[axis]));
      count++;
    }
  }
  return total / count;
}

function signedVolume(mesh) {
  let volume = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const [first, second, third] = [0, 1, 2].map(corner => pointAt(mesh, mesh.cornerVertices[mesh.faceOffsets[face] + corner]));
    const cross = [second[1] * third[2] - second[2] * third[1], second[2] * third[0] - second[0] * third[2], second[0] * third[1] - second[1] * third[0]];
    volume += (first[0] * cross[0] + first[1] * cross[1] + first[2] * cross[2]) / 6;
  }
  return volume;
}

function surfaceArea(mesh) {
  let area = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const [first, second, third] = [0, 1, 2].map(corner => pointAt(mesh, mesh.cornerVertices[mesh.faceOffsets[face] + corner]));
    const u = second.map((value, axis) => value - first[axis]);
    const v = third.map((value, axis) => value - first[axis]);
    area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return area;
}

function digestOf(mesh) {
  return createHash('sha256').update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength)).digest('hex');
}

const cloth = (mode, extra = {}) => ({ filter: 'cloth', mode, ...extra });

test('the existing filters give the same bytes as before the cloth filter existed', () => {
  const side = 4;
  const positions = [];
  const faces = [];
  for (let row = 0; row <= side; row++) for (let column = 0; column <= side; column++) positions.push(column, row, (row * 3 + column * 5) % 4);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const first = row * (side + 1) + column;
      faces.push([first, first + 1, first + side + 2, first + side + 1]);
    }
  }
  const mesh = buildMesh(positions, faces);
  const hash = createHash('sha256');
  for (const filter of ['smooth', 'inflate', 'relax', 'sharpen', 'enhance']) {
    hash.update(Buffer.from(sculptFilterMesh(mesh, { filter, strength: 0.5, iterations: 3 }).mesh.positions.buffer));
  }
  assert.equal(hash.digest('hex'), '3a6d3cbb22949063531e743f010822d9267c7400a80b03b98984959fb2b8e362');
});

test('gravity sags a flat sheet with a pinned border downward and keeps the mean edge length within 10 percent', () => {
  const sheet = pinnedSheet(16);
  const { mesh: sagged, movedVertices } = sculptFilterMesh(sheet, cloth('gravity', { strength: 0.5, iterations: 64 }));
  const centre = (8 * 17 + 8);
  assert.ok(pointAt(sagged, centre)[1] < -0.1, `centre y is ${pointAt(sagged, centre)[1]}`);
  assert.equal(movedVertices, 15 * 15);
  for (let vertex = 0; vertex < sheet.vertexCount; vertex++) {
    const row = Math.floor(vertex / 17);
    const column = vertex % 17;
    const onBorder = row === 0 || column === 0 || row === 16 || column === 16;
    if (onBorder) assert.deepEqual(pointAt(sagged, vertex), pointAt(sheet, vertex), `border vertex ${vertex} stayed`);
    else assert.ok(pointAt(sagged, vertex)[1] < 0, `vertex ${vertex} went down`);
  }
  const ratio = meanEdgeLength(sagged) / meanEdgeLength(sheet);
  assert.ok(ratio > 0.97 && ratio < 1.1, `mean edge length ratio ${ratio}`);
});

test('gravity follows the axis: the default is down and [1, 0, 0] pulls toward +x, which a flipped sign would reverse', () => {
  const sheet = pinnedSheet(8);
  const centre = 4 * 9 + 4;
  const down = sculptFilterMesh(sheet, cloth('gravity', { iterations: 8 })).mesh;
  const explicitDown = sculptFilterMesh(sheet, cloth('gravity', { iterations: 8, axis: [0, -1, 0] })).mesh;
  assert.equal(digestOf(down), digestOf(explicitDown));
  const sideways = sculptFilterMesh(sheet, cloth('gravity', { iterations: 8, axis: [5, 0, 0] })).mesh;
  assert.ok(pointAt(sideways, centre)[0] > 0.5 + 0.01);
  assert.ok(Math.abs(pointAt(sideways, centre)[1]) < 1e-9);
  const up = sculptFilterMesh(sheet, cloth('gravity', { iterations: 8, axis: [0, 1, 0] })).mesh;
  assert.ok(pointAt(up, centre)[1] > 0.01);
});

test('strength scales the push and strength 0 leaves the mesh as it was', () => {
  const sheet = pinnedSheet(8);
  const centre = 4 * 9 + 4;
  const none = sculptFilterMesh(sheet, cloth('gravity', { strength: 0, iterations: 8 })).mesh;
  assert.equal(digestOf(none), digestOf(sheet));
  const low = sculptFilterMesh(sheet, cloth('gravity', { strength: 0.25, iterations: 8 })).mesh;
  const high = sculptFilterMesh(sheet, cloth('gravity', { strength: 1, iterations: 8 })).mesh;
  assert.ok(pointAt(high, centre)[1] < pointAt(low, centre)[1] && pointAt(low, centre)[1] < 0);
});

test('more iterations sag further; the mask holds a vertex at 1 and moves one at 0.5 less than one at 0', () => {
  const free = pinnedSheet(8, false);
  const few = sculptFilterMesh(free, cloth('gravity', { iterations: 2 })).mesh;
  const many = sculptFilterMesh(free, cloth('gravity', { iterations: 6 })).mesh;
  assert.ok(pointAt(many, 40)[1] < pointAt(few, 40)[1]);
  const mask = new Float32Array(free.vertexCount);
  mask[40] = 1;
  mask[41] = 0.5;
  const masked = createMeshData({ positions: free.positions, faceOffsets: free.faceOffsets, cornerVertices: free.cornerVertices, attributes: { point: { mask: { data: mask, size: 1 } } } });
  const result = sculptFilterMesh(masked, cloth('gravity', { iterations: 1, strength: 1 })).mesh;
  assert.deepEqual(pointAt(result, 40), pointAt(masked, 40));
  const halfMoved = pointAt(result, 41)[1];
  const fullMoved = pointAt(result, 42)[1];
  assert.ok(halfMoved < 0 && Math.abs(halfMoved) < Math.abs(fullMoved));
  const ignoringMask = sculptFilterMesh(masked, cloth('gravity', { iterations: 1, strength: 1, useMask: false })).mesh;
  assert.ok(pointAt(ignoringMask, 40)[1] < 0);
});

test('inflate raises the volume of a closed sphere and strength 0 does not', () => {
  const sphere = sphereMesh();
  const before = signedVolume(sphere);
  const inflated = sculptFilterMesh(sphere, cloth('inflate', { strength: 1, iterations: 8 })).mesh;
  assert.ok(signedVolume(inflated) > before * 1.05, `${before} to ${signedVolume(inflated)}`);
  assert.equal(digestOf(sculptFilterMesh(sphere, cloth('inflate', { strength: 0, iterations: 8 })).mesh), digestOf(sphere));
});

test('expand moves every vertex of a sphere away from its centre', () => {
  const sphere = sphereMesh();
  const expanded = sculptFilterMesh(sphere, cloth('expand', { strength: 1, iterations: 8 })).mesh;
  for (let vertex = 0; vertex < sphere.vertexCount; vertex++) {
    assert.ok(Math.hypot(...pointAt(expanded, vertex)) > 1.001, `vertex ${vertex}`);
  }
});

test('pinch lowers the surface area of a closed sphere', () => {
  const sphere = sphereMesh();
  const before = surfaceArea(sphere);
  const pinched = sculptFilterMesh(sphere, cloth('pinch', { strength: 1, iterations: 8 })).mesh;
  assert.ok(surfaceArea(pinched) < before * 0.97, `${before} to ${surfaceArea(pinched)}`);
});

test('the same input gives the same bytes and the input mesh is not changed', () => {
  const sheet = pinnedSheet(8);
  const copy = Float32Array.from(sheet.positions);
  for (const mode of CLOTH_MODES) {
    const first = sculptFilterMesh(sheet, cloth(mode, { iterations: 5 })).mesh;
    const second = sculptFilterMesh(sheet, cloth(mode, { iterations: 5 })).mesh;
    assert.equal(digestOf(first), digestOf(second), mode);
  }
  assert.deepEqual(sheet.positions, copy);
});

test('inside a sculpt edit the filter runs in order with strokes and vertices of hidden faces stay', () => {
  const free = pinnedSheet(8, false);
  const mask = new Float32Array(free.vertexCount);
  for (let row = 0; row <= 8; row++) for (let column = 0; column <= 2; column++) mask[row * 9 + column] = 1;
  const marked = createMeshData({ positions: free.positions, faceOffsets: free.faceOffsets, cornerVertices: free.cornerVertices, attributes: { point: { mask: { data: mask, size: 1 } } } });
  const edit = strokes => applyMeshEdits(marked, [{ op: 'sculpt', strokes }]).mesh;
  const hidden = edit([{ filter: 'hide', maskAbove: 0.5 }, cloth('gravity', { iterations: 4, strength: 1, useMask: false })]);
  const shown = edit([cloth('gravity', { iterations: 4, strength: 1, useMask: false })]);
  assert.deepEqual(pointAt(hidden, 0 * 9 + 0), pointAt(marked, 0));
  assert.ok(pointAt(shown, 0 * 9 + 0)[1] < 0);
  assert.ok(pointAt(hidden, 4 * 9 + 6)[1] < 0, 'a free vertex still sags');
  assert.equal(digestOf(edit([cloth('gravity', { iterations: 4 })])), digestOf(sculptFilterMesh(marked, cloth('gravity', { iterations: 4 })).mesh));
});

test('bad cloth input is refused with what to pass', () => {
  const sheet = pinnedSheet(4);
  assert.throws(() => sculptFilterMesh(sheet, { filter: 'cloth' }), /mode must be one of gravity, inflate, expand, pinch/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('wind')), /mode must be one of gravity, inflate, expand, pinch; got "wind"/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('gravity', { strength: 2 })), /strength must be a number from 0 to 1 for cloth/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('gravity', { iterations: 65 })), /iterations must be a whole number from 1 to 64/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('gravity', { iterations: 0 })), /iterations must be a whole number from 1 to 64/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('gravity', { axis: [0, 0, 0] })), /axis must be three finite numbers that are not all zero/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('gravity', { axis: [0, 1] })), /axis must be three finite numbers/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('inflate', { axis: [0, 1, 0] })), /axis must be left out unless mode is gravity/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('gravity', { useMask: 'yes' })), /useMask must be true or false/);
  assert.throws(() => sculptFilterMesh(sheet, cloth('gravity', { speed: 1 })), /one of filter, mode, strength, iterations, axis, useMask for cloth; remove "speed"/);
  assert.throws(() => applyMeshEdits(sheet, [{ op: 'sculpt', strokes: [cloth('gravity', { iterations: 99 })] }]), /edits\[0\].*iterations/);
});

// The documented bounds (docs/sculpt.md, Cloth filter). Measured worst over the matrix: border pin 1.094, sphere 1.057,
// hemisphere 1.069, two-corner pin 1.170; shortest edge 0.948 (pinch).
const LONGEST_EDGE_BOUND = 1.1;
const LONGEST_EDGE_BOUND_TWO_CORNER_PIN = 1.18;
const SHORTEST_EDGE_BOUND = 0.94;
const DISPLACEMENT_BOUND = 1.05;

const boundCases = [
  { name: 'border-pinned sheet', mode: 'gravity', make: () => pinnedSheet(32), bound: LONGEST_EDGE_BOUND },
  { name: 'two-corner-pinned sheet', mode: 'gravity', make: () => cornerPinnedSheet(32), bound: LONGEST_EDGE_BOUND_TWO_CORNER_PIN },
  { name: 'sphere', mode: 'inflate', make: () => sphereMesh(3), bound: LONGEST_EDGE_BOUND },
  { name: 'sphere', mode: 'expand', make: () => sphereMesh(3), bound: LONGEST_EDGE_BOUND },
  { name: 'open hemisphere', mode: 'inflate', make: () => sphereMesh(3, true), bound: LONGEST_EDGE_BOUND },
  { name: 'open hemisphere', mode: 'expand', make: () => sphereMesh(3, true), bound: LONGEST_EDGE_BOUND },
  { name: 'sphere', mode: 'pinch', make: () => sphereMesh(3), bound: LONGEST_EDGE_BOUND },
];

test('no edge ends longer or shorter than the documented ratio, and nothing moves past the push bound, over the whole matrix', () => {
  for (const { name, mode, make, bound } of boundCases) {
    const mesh = make();
    const meanEdge = meanEdgeLength(mesh);
    for (const strength of [0.25, 0.5, 1]) {
      for (const iterations of [1, 8, 64]) {
        const result = sculptFilterMesh(mesh, cloth(mode, { strength, iterations })).mesh;
        const { longest, shortest } = edgeRatios(mesh, result);
        const label = `${name} ${mode} strength ${strength} iterations ${iterations}`;
        assert.ok(longest <= bound, `${label}: longest edge ratio ${longest}`);
        assert.ok(shortest >= SHORTEST_EDGE_BOUND, `${label}: shortest edge ratio ${shortest}`);
        const pushBound = iterations * strength * CLOTH_STEP_FRACTION * meanEdge;
        assert.ok(farthestMove(mesh, result) <= pushBound * DISPLACEMENT_BOUND + 1e-9, `${label}: moved ${farthestMove(mesh, result)} of ${pushBound}`);
      }
    }
  }
});

test('expand on an open hemisphere stays inside the push bound instead of drifting to twice the size', () => {
  const hemisphere = sphereMesh(3, true);
  const expanded = sculptFilterMesh(hemisphere, cloth('expand', { strength: 1, iterations: 64 })).mesh;
  const meanRadius = mesh => {
    let total = 0;
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) total += Math.hypot(...pointAt(mesh, vertex));
    return total / mesh.vertexCount;
  };
  assert.ok(meanRadius(expanded) < meanRadius(hemisphere) * 1.15, `${meanRadius(hemisphere)} to ${meanRadius(expanded)}`);
});

test('the work limit counts the real sweeps, the real edges of an open mesh and the inflate normal pass, and refuses before any work', () => {
  const huge = pinnedSheet(300);
  const started = performance.now();
  assert.throws(() => sculptFilterMesh(huge, cloth('gravity', { iterations: 64 })), /cloth filter would run about \d+ edge corrections and the limit is 40000000; pass fewer iterations or a coarser mesh/);
  assert.ok(performance.now() - started < 4000, 'the refusal came before the solver ran');
  const sheet98 = pinnedSheet(98);
  const gravityWork = clothEdgeUpdates(sheet98, { iterations: 64, mode: 'gravity' });
  assert.ok(gravityWork <= MAX_CLOTH_EDGE_UPDATES && gravityWork > MAX_CLOTH_EDGE_UPDATES * 0.9, `gravity work ${gravityWork}`);
  assert.throws(() => sculptFilterMesh(sheet98, cloth('inflate', { iterations: 64 })), /cloth filter would run about \d+ edge corrections/);
  const triangles = [];
  const trianglePositions = [];
  for (let triangle = 0; triangle < 7000; triangle++) {
    trianglePositions.push(triangle, 0, 0, triangle, 1, 0, triangle, 0, 1);
    triangles.push([triangle * 3, triangle * 3 + 1, triangle * 3 + 2]);
  }
  const loose = buildMesh(trianglePositions, triangles);
  assert.ok(loose.cornerVertices.length / 2 * 64 * CLOTH_MAX_SWEEPS < MAX_CLOTH_EDGE_UPDATES, 'half the corners would have passed');
  assert.throws(() => sculptFilterMesh(loose, cloth('gravity', { iterations: 64 })), /cloth filter would run about 43008000 edge corrections/);
});

test('the largest accepted sheet at 64 iterations finishes in time and bulges', () => {
  const big = pinnedSheet(95);
  const started = performance.now();
  const result = sculptFilterMesh(big, cloth('inflate', { iterations: 64, strength: 1 })).mesh;
  const elapsed = performance.now() - started;
  assert.ok(Math.abs(pointAt(result, 48 * 96 + 48)[1]) > 0.01);
  // About 3 s on a loaded laptop (load average 25); the bound leaves room for a slow, instrumented CI run.
  assert.ok(elapsed < 120000, `took ${elapsed} ms`);
});
