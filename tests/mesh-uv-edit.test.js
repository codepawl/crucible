import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { edgeCornerTable } from '../src/mesh-topology.js';
import * as meshModule from '../src/mesh.js';
import { loadUvEdits } from '../src/mesh.js';
import {
  uvIslands, weldUvs, stitchUvs, ripUvs, relaxUvs, minimizeUvStretch, uvStretch, MAX_MINIMIZE_WORK,
} from '../src/mesh-uv-edit.js';

/** Flat grid of quads in the XY plane, one unit apart, with corner uv from `uvOfCorner(vertexX, vertexY, face)`. */
function gridMesh(columns, rows, uvOfCorner, positionOfVertex = (x, y) => [x, y, 0]) {
  const stride = columns + 1;
  const positions = new Float32Array(stride * (rows + 1) * 3);
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= columns; x++) positions.set(positionOfVertex(x, y), (y * stride + x) * 3);
  }
  const cornerVertices = [];
  const cornerUv = [];
  const faceOffsets = [0];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const face = y * columns + x;
      for (const [offsetX, offsetY] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        cornerVertices.push((y + offsetY) * stride + x + offsetX);
        cornerUv.push(...uvOfCorner(x + offsetX, y + offsetY, face));
      }
      faceOffsets.push(cornerVertices.length);
    }
  }
  return createMeshData({
    positions, faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices),
    attributes: { corner: { uv: { data: Float32Array.from(cornerUv), size: 2 } } },
  });
}

const connectedGrid = (columns, rows, scaleU = 1, scaleV = 1) => gridMesh(columns, rows, (x, y) => [x * scaleU, y * scaleV]);
const uvAt = (mesh, corner) => [mesh.attributes.corner.uv.data[corner * 2], mesh.attributes.corner.uv.data[corner * 2 + 1]];
const assertClose = (actual, expected, message = '') => {
  assert.ok(Math.abs(actual - expected) < 1e-5, `${message} expected ${expected}, got ${actual}`);
};

function sharedEdgeOf(mesh) {
  const table = edgeCornerTable(mesh);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] === 2) return edge;
  }
  throw new Error('no shared edge');
}

/** Two unit quads side by side; the second is unwrapped apart, turned a quarter and doubled in uv. */
function twoQuadsApart() {
  return gridMesh(2, 1, (x, y, face) => (face === 0 ? [x, y] : [10 - 2 * y, 4 + 2 * (x - 1)]));
}

test('uvIslands finds the two faces of a layout that is apart and one island once joined', () => {
  assert.equal(uvIslands(twoQuadsApart()).islands.length, 2);
  const joined = uvIslands(connectedGrid(2, 1));
  assert.deepEqual(joined.islands, [[0, 1]]);
  assert.deepEqual([...joined.islandOfFace], [0, 0]);
});

test('stitchUvs joins two quads unwrapped apart so the seam uv coincide and one island remains', () => {
  const mesh = twoQuadsApart();
  const before = Float32Array.from(mesh.attributes.corner.uv.data);
  const result = stitchUvs(mesh, { edges: [sharedEdgeOf(mesh)] });
  assert.equal(result.stitched, 1);
  assert.deepEqual(result.skipped, []);
  assert.equal(uvIslands(result.mesh).islands.length, 1);
  assert.deepEqual([...mesh.attributes.corner.uv.data], [...before], 'input mesh stays untouched');
  // Face 0 is the fixed island (tie on size goes to the second); face 1 is turned and halved back into the unit grid.
  assert.deepEqual([...result.mesh.attributes.corner.uv.data.slice(0, 8)], [0, 0, 1, 0, 1, 1, 0, 1]);
  const expectedSecond = [[1, 0], [2, 0], [2, 1], [1, 1]];
  expectedSecond.forEach(([expectedU, expectedV], index) => {
    const [actualU, actualV] = uvAt(result.mesh, 4 + index);
    assertClose(actualU, expectedU, `corner ${4 + index} u`);
    assertClose(actualV, expectedV, `corner ${4 + index} v`);
  });
});

test('stitchUvs moves the island with fewer faces and reports edges it skips', () => {
  const mesh = gridMesh(3, 1, (x, y, face) => (face === 2 ? [x + 20, y] : [x, y]));
  const seam = [...Array(mesh.edgeCount).keys()].find(edge => {
    const ends = [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]].sort((first, second) => first - second);
    return ends[0] === 2 && ends[1] === 6;
  });
  const result = stitchUvs(mesh, { edges: [seam, sharedEdgeOf(mesh)] });
  assert.equal(result.stitched, 1);
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0].reason, /not a uv seam/);
  assert.deepEqual([...result.mesh.attributes.corner.uv.data.slice(0, 8)], [0, 0, 1, 0, 1, 1, 0, 1], 'the two-face island keeps its uv');
  assert.equal(uvIslands(result.mesh).islands.length, 1);
});

test('weldUvs merges exactly the corners of one vertex within the distance and honours the selection', () => {
  const centerUvs = [[0.5, 0.5], [0.5005, 0.5], [0.5, 0.7], [0.9, 0.5]];
  const mesh = gridMesh(2, 2, (x, y, face) => (x === 1 && y === 1 ? centerUvs[face] : [x * 0.5, y * 0.5]));
  const centerCorners = [2, 4 + 3, 8 + 1, 12 + 0];
  assert.deepEqual(centerCorners.map(corner => mesh.cornerVertices[corner]), [4, 4, 4, 4]);
  const close = weldUvs(mesh, { distance: 0.001 });
  assert.equal(close.welded, 2);
  const [merged] = uvAt(close.mesh, centerCorners[0]);
  assertClose(merged, 0.50025);
  assert.deepEqual(uvAt(close.mesh, centerCorners[0]), uvAt(close.mesh, centerCorners[1]));
  assert.deepEqual(uvAt(close.mesh, centerCorners[2]), [Math.fround(0.5), Math.fround(0.7)], 'a corner beyond the distance stays');
  const wide = weldUvs(mesh, { distance: 0.25 });
  const [wideU, wideV] = uvAt(wide.mesh, centerCorners[0]);
  assertClose(wideU, (0.5 + 0.5005 + 0.5) / 3);
  assertClose(wideV, (0.5 + 0.5 + 0.7) / 3);
  assert.deepEqual(uvAt(wide.mesh, centerCorners[3]), [Math.fround(0.9), Math.fround(0.5)], 'the far corner stays');
  const selected = weldUvs(mesh, { distance: 0.25, selection: [centerCorners[0], centerCorners[2]] });
  assert.deepEqual(uvAt(selected.mesh, centerCorners[1]), [Math.fround(0.5005), Math.fround(0.5)], 'an unselected corner stays');
  assert.equal(weldUvs(mesh, { distance: 0 }).welded, 0);
});

test('ripUvs gives a face its own island with the same uv and weld by distance 0 keeps it apart', () => {
  const mesh = connectedGrid(2, 1);
  const ripped = ripUvs(mesh, { faces: [1] });
  assert.equal(ripped.ripped, 4);
  assert.deepEqual([...ripped.mesh.attributes.corner.uv.data], [...mesh.attributes.corner.uv.data]);
  assert.deepEqual([...ripped.mesh.positions], [...mesh.positions]);
  assert.deepEqual(uvIslands(ripped.mesh).islands, [[0], [1]]);
  assert.equal(uvIslands(mesh).islands.length, 1, 'input mesh stays one island');
  const stillApart = weldUvs(ripped.mesh, { distance: 0 });
  assert.equal(uvIslands(stillApart.mesh).islands.length, 2);
  const rejoined = weldUvs(ripped.mesh, { distance: 0, includeRipped: true });
  assert.equal(uvIslands(rejoined.mesh).islands.length, 1);
  const byCorners = ripUvs(mesh, { corners: [4, 5, 6, 7] });
  assert.deepEqual(uvIslands(byCorners.mesh).islands, [[0], [1]]);
});

test('relaxUvs returns a displaced interior uv to the neighbour mean and leaves the border alone', () => {
  const displaced = gridMesh(2, 2, (x, y) => (x === 1 && y === 1 ? [0.8, 0.9] : [x * 0.5, y * 0.5]));
  const result = relaxUvs(displaced, { iterations: 1 });
  assert.equal(result.moved, 1);
  const uv = result.mesh.attributes.corner.uv.data;
  for (let corner = 0; corner < displaced.cornerCount; corner++) {
    const vertex = displaced.cornerVertices[corner];
    const [expectedU, expectedV] = vertex === 4 ? [0.5, 0.5] : [displaced.positions[vertex * 3] * 0.5, displaced.positions[vertex * 3 + 1] * 0.5];
    assert.deepEqual([uv[corner * 2], uv[corner * 2 + 1]], [Math.fround(expectedU), Math.fround(expectedV)], `corner ${corner}`);
  }
  const pinned = relaxUvs(displaced, { iterations: 5, pinned: { vertices: [4] } });
  assert.equal(pinned.moved, 0);
  assert.deepEqual([...pinned.mesh.attributes.corner.uv.data], [...displaced.attributes.corner.uv.data]);
  const byCorner = relaxUvs(displaced, { iterations: 5, pinned: { corners: [2] } });
  assert.equal(byCorner.moved, 0, 'one pinned corner holds its whole uv point');
});

test('relaxUvs holds an island border even when the island is cut from its neighbour', () => {
  const mesh = gridMesh(3, 1, (x, y, face) => [x * 0.5 + (face === 2 ? 3 : 0), y * 0.5 + (x === 1 && y === 0 && face === 0 ? 0.1 : 0)]);
  const result = relaxUvs(mesh, { iterations: 10 });
  assert.equal(result.moved, 0, 'every point of a one-row strip lies on the border');
});

/** Squashed plane unwrap: the grid takes a quarter of its width in uv. */
const squashed = () => connectedGrid(5, 5, 0.25, 1);

function orientationCounts(mesh) {
  const uv = mesh.attributes.corner.uv.data;
  let negative = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    for (let corner = start + 1; corner < mesh.faceOffsets[face + 1] - 1; corner++) {
      const area = (uv[corner * 2] - uv[start * 2]) * (uv[(corner + 1) * 2 + 1] - uv[start * 2 + 1])
        - (uv[(corner + 1) * 2] - uv[start * 2]) * (uv[corner * 2 + 1] - uv[start * 2 + 1]);
      if (area <= 0) negative++;
    }
  }
  return negative;
}

test('minimizeUvStretch lowers the energy of a squashed plane without flipping a triangle', () => {
  const mesh = squashed();
  const result = minimizeUvStretch(mesh, { iterations: 30 });
  assert.ok(result.energy.before > 2, `squash starts clearly stretched, got ${result.energy.before}`);
  assert.ok(result.energy.after < result.energy.before * 0.8, `energy ${result.energy.before} to ${result.energy.after}`);
  assert.deepEqual(result.flipped, { before: 0, after: 0 });
  assert.equal(orientationCounts(result.mesh), 0);
  assert.equal(uvStretch(result.mesh).flipped.some(Boolean), false);
  assert.ok(result.moved > 0);
  assert.deepEqual([...mesh.attributes.corner.uv.data], [...squashed().attributes.corner.uv.data], 'input mesh stays untouched');
  assert.deepEqual([...minimizeUvStretch(mesh, { iterations: 30 }).mesh.attributes.corner.uv.data], [...result.mesh.attributes.corner.uv.data], 'deterministic');
});

test('minimizeUvStretch keeps pinned corners and vertices byte-identical and makes more progress with more iterations', () => {
  const mesh = squashed();
  const pinnedVertices = [0, 5, 35];
  const result = minimizeUvStretch(mesh, { iterations: 30, pinned: { vertices: pinnedVertices, corners: [10] } });
  const before = mesh.attributes.corner.uv.data;
  const after = result.mesh.attributes.corner.uv.data;
  let checked = 0;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (!pinnedVertices.includes(mesh.cornerVertices[corner]) && corner !== 10) continue;
    checked++;
    assert.deepEqual([after[corner * 2], after[corner * 2 + 1]], [before[corner * 2], before[corner * 2 + 1]]);
  }
  assert.ok(checked >= 4);
  assert.ok(result.energy.after < result.energy.before);
  const short = minimizeUvStretch(mesh, { iterations: 1, pinned: { vertices: pinnedVertices, corners: [10] } });
  assert.ok(short.energy.after < short.energy.before);
  assert.ok(result.energy.after < short.energy.after, 'more iterations lower the energy further');
});

test('minimizeUvStretch keeps a layout that is already undistorted', () => {
  const result = minimizeUvStretch(connectedGrid(3, 3, 0.2, 0.2), { iterations: 10 });
  assertClose(result.energy.before, 1);
  assertClose(result.energy.after, 1);
  assert.equal(result.moved, 0);
});

test('uvStretch is 1 for area and angle on every face of an undistorted unwrap and shows a squash', () => {
  const even = uvStretch(connectedGrid(3, 2, 0.1, 0.1));
  for (const value of [...even.areaStretch, ...even.angleStretch]) assertClose(value, 1);
  assertClose(even.energy, 1);
  assert.equal(even.areaStretch.length, 6);
  const squash = uvStretch(squashed());
  for (const value of squash.angleStretch) assertClose(value, 4);
  for (const value of squash.areaStretch) assertClose(value, 1, 'a uniform squash keeps one density');
  const uneven = uvStretch(gridMesh(2, 1, (x, y, face) => (face === 1 ? [x * 3, y * 3] : [x, y])));
  assert.ok(uneven.areaStretch[1] > uneven.areaStretch[0] * 8, 'the face drawn three times larger takes more of the area');
  const mirrored = uvStretch(gridMesh(1, 1, (x, y) => [-x, y]));
  assert.deepEqual([...mirrored.flipped], [1]);
});

test('bad input errors name the value and what to pass', () => {
  const mesh = connectedGrid(2, 2);
  const noUv = createMeshData({ positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices });
  assert.throws(() => relaxUvs(noUv), /no corner uv.*uv_unwrap/);
  assert.throws(() => relaxUvs(mesh, { iterations: 0 }), /iterations was 0.*1 to 200/);
  assert.throws(() => minimizeUvStretch(mesh, { iterations: 201 }), /iterations was 201.*1 to 200/);
  assert.throws(() => minimizeUvStretch(mesh, { iterations: 1.5 }), /iterations was 1.5/);
  assert.throws(() => weldUvs(mesh, { distance: -1 }), /distance was -1.*0 to 1/);
  assert.throws(() => weldUvs(mesh, { selection: [99] }), /selection contains 99.*0 to 15/);
  assert.throws(() => stitchUvs(mesh, { edges: [1000] }), /edges contains 1000/);
  assert.throws(() => stitchUvs(mesh, {}), /edges was undefined/);
  assert.throws(() => ripUvs(mesh, {}), /exactly one of/);
  assert.throws(() => ripUvs(mesh, { faces: [0], corners: [0] }), /exactly one of/);
  assert.throws(() => ripUvs(mesh, { faces: [4] }), /faces contains 4.*0 to 3/);
  assert.throws(() => relaxUvs(mesh, { pinned: [1] }), /pinned was \[1\].*corners/);
  assert.throws(() => relaxUvs(mesh, { pinned: { vertices: [99] } }), /pinned.vertices contains 99/);
  assert.throws(() => uvIslands(null), /no corner uv/);
});

test('a flat 40 by 40 unwrap relaxes and minimizes within a generous time bound', () => {
  const mesh = connectedGrid(40, 40, 0.1, 0.02);
  const started = performance.now();
  relaxUvs(mesh, { iterations: 5 });
  minimizeUvStretch(mesh, { iterations: 2 });
  uvStretch(mesh);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 20000, `took ${elapsed} ms`);
});

test('loadUvEdits gives the uv edit functions and the entry does not export them statically', async () => {
  const loaded = await loadUvEdits();
  assert.equal(loaded.stitchUvs, stitchUvs);
  assert.equal(loaded.minimizeUvStretch, minimizeUvStretch);
  assert.equal(meshModule.minimizeUvStretch, undefined, 'a static export would put the code in every mesh entry');
});

/** Layout with one cluster of interior uv that the surface pulls to within 0.007 of an unguarded flip. */
function flipPressureMesh() {
  const surface = new Map([[5, [0.25098100975155824, 0.5429654691368342, 0]], [6, [2.575223745405674, 0.4825301360338926, 0]],
    [9, [0.6523905716836452, 2.5940404761582614, 0]], [10, [2.4012860864400865, 2.7007404413074254, 0]]]);
  const layout = new Map([[5, [0.3111651197630301, 0.40119212843881036]], [6, [0.7157553393831504, 0.36990070323234336]],
    [9, [0.4081133724233885, 0.594197733228463]], [10, [0.6446339058451354, 0.7107621251507369]]]);
  return gridMesh(3, 3, (x, y) => layout.get(y * 4 + x) ?? [x / 3, y / 3], (x, y) => surface.get(y * 4 + x) ?? [x, y, 0]);
}

function smallestTriangleArea(mesh) {
  const uv = mesh.attributes.corner.uv.data;
  let smallest = Infinity;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    for (let corner = start + 1; corner < mesh.faceOffsets[face + 1] - 1; corner++) {
      const area = (uv[corner * 2] - uv[start * 2]) * (uv[(corner + 1) * 2 + 1] - uv[start * 2 + 1])
        - (uv[(corner + 1) * 2] - uv[start * 2]) * (uv[corner * 2 + 1] - uv[start * 2 + 1]);
      smallest = Math.min(smallest, area);
    }
  }
  return smallest;
}

test('minimizeUvStretch never flips a triangle under flip pressure and the energy never rises with more iterations', () => {
  const mesh = flipPressureMesh();
  assert.ok(smallestTriangleArea(mesh) > 0.03);
  let previousEnergy = Infinity;
  let closest = Infinity;
  for (let iterations = 1; iterations <= 20; iterations++) {
    const result = minimizeUvStretch(mesh, { iterations });
    const smallest = smallestTriangleArea(result.mesh);
    assert.ok(smallest > 0, `iterations ${iterations}: a triangle has area ${smallest}`);
    assert.equal(result.flipped.after, 0);
    assert.ok(result.energy.after <= previousEnergy + 1e-12, `iterations ${iterations}: energy rose to ${result.energy.after} from ${previousEnergy}`);
    previousEnergy = result.energy.after;
    closest = Math.min(closest, smallest);
  }
  assert.ok(closest < 0.01, `the layout must come close to a flip to test the guard, got ${closest}`);
});

test('minimizeUvStretch refuses a layout with a zero-area uv triangle and uvStretch reports it as Infinity', () => {
  const collapsedFace = gridMesh(3, 3, (x, y, face) => (face === 4 ? [0.5, 0.5] : [x / 3, y / 3]));
  assert.throws(() => minimizeUvStretch(collapsedFace, { iterations: 5 }), /1 face\(s\) have zero uv area \(first: face 4\).*uv_unwrap.*relaxUvs/);
  assert.throws(() => minimizeUvStretch(gridMesh(2, 2, () => [0, 0])), /4 face\(s\) have zero uv area/);
  const report = uvStretch(collapsedFace);
  assert.equal(report.angleStretch[4], Infinity);
  assert.equal(report.energy, Infinity);
  assert.ok(Number.isFinite(report.angleStretch[0]));
  assert.equal(uvStretch(gridMesh(2, 2, () => [0, 0])).energy, Infinity);
});

test('minimizeUvStretch refuses more work than vertices times iterations allows and says what to pass', () => {
  const large = connectedGrid(100, 100, 0.01, 0.01);
  const allowed = Math.floor(MAX_MINIMIZE_WORK / large.vertexCount);
  assert.equal(large.vertexCount, 10201);
  assert.throws(() => minimizeUvStretch(large, { iterations: 200 }), new RegExp(`10201 vertices times 200 iterations is 2040200.*limit of ${MAX_MINIMIZE_WORK}.*iterations of ${allowed} or fewer`));
  const inside = minimizeUvStretch(large, { iterations: allowed });
  assert.ok(inside.energy.after <= inside.energy.before, 'the largest allowed iteration count runs');
});

function edgeBetween(mesh, low, high) {
  return [...Array(mesh.edgeCount).keys()].find(edge => {
    const ends = [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]].sort((first, second) => first - second);
    return ends[0] === low && ends[1] === high;
  });
}

test('stitchUvs joins every seam of a long strip of islands in one call', () => {
  const columns = 60;
  const strip = gridMesh(columns, 1, (x, y, face) => [x + face * 3, y]);
  const table = edgeCornerTable(strip);
  const seams = [...Array(strip.edgeCount).keys()].filter(edge => table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] === 2);
  assert.equal(uvIslands(strip).islands.length, columns);
  const result = stitchUvs(strip, { edges: seams });
  assert.equal(result.stitched, columns - 1);
  assert.deepEqual(result.skipped, []);
  assert.equal(uvIslands(result.mesh).islands.length, 1);
});

test('stitchUvs refuses an edge shared by three faces and says how many it borders', () => {
  const fin = createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1]),
    faceOffsets: Uint32Array.from([0, 3, 6, 9]),
    cornerVertices: Uint32Array.from([0, 1, 2, 1, 0, 3, 0, 1, 4]),
    attributes: { corner: { uv: { data: Float32Array.from([0, 0, 1, 0, 0, 1, 5, 0, 6, 0, 5, 1, 9, 0, 10, 0, 9, 1]), size: 2 } } },
  });
  const result = stitchUvs(fin, { edges: [edgeBetween(fin, 0, 1)] });
  assert.equal(result.stitched, 0);
  assert.match(result.skipped[0].reason, /borders 3 face\(s\); a seam needs exactly 2/);
});

test('stitchUvs skips a seam whose two sides already belong to one island', () => {
  const mesh = gridMesh(3, 3, (x, y, face) => (face === 1 && x === 1 && y === 0 ? [x / 3 + 0.3, y / 3] : [x / 3, y / 3]));
  assert.equal(uvIslands(mesh).islands.length, 1, 'the other faces around vertex 5 keep the two sides joined');
  const result = stitchUvs(mesh, { edges: [edgeBetween(mesh, 1, 5)] });
  assert.equal(result.stitched, 0);
  assert.match(result.skipped[0].reason, /lies inside one island/);
});

test('stitchUvs carries an island turned 30 degrees and halved back onto its neighbour', () => {
  const turn = Math.PI / 6;
  const mesh = gridMesh(3, 1, (x, y, face) => {
    if (face !== 2) return [x, y];
    const u = (x - 2) * 0.5;
    const v = y * 0.5;
    return [7 + u * Math.cos(turn) - v * Math.sin(turn), 4 + u * Math.sin(turn) + v * Math.cos(turn)];
  });
  const result = stitchUvs(mesh, { edges: [edgeBetween(mesh, 2, 6)] });
  assert.equal(result.stitched, 1);
  assert.equal(uvIslands(result.mesh).islands.length, 1);
  [[8, 2, 0], [9, 3, 0], [10, 3, 1], [11, 2, 1]].forEach(([corner, expectedU, expectedV]) => {
    const [actualU, actualV] = uvAt(result.mesh, corner);
    assertClose(actualU, expectedU, `corner ${corner} u`);
    assertClose(actualV, expectedV, `corner ${corner} v`);
  });
  assert.deepEqual([...result.mesh.attributes.corner.uv.data.slice(0, 16)], [...mesh.attributes.corner.uv.data.slice(0, 16)], 'the larger island does not move');
});
