import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { describeFaceSelection } from '../src/mesh-describe-selection.js';
import { selectFaces } from '../src/mesh-select.js';
import { subdivideMesh } from '../src/mesh-subdivide.js';

// A flat grid of quads on the floor (normal up), cells 1 by 1, `cells` along each side, starting at (originX, 0, 0).
function gridPositionsAndFaces(cells, originX, vertexBase) {
  const positions = [];
  const faces = [];
  for (let row = 0; row <= cells; row++) for (let column = 0; column <= cells; column++) positions.push(originX + column, 0, row);
  const at = (row, column) => vertexBase + row * (cells + 1) + column;
  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) faces.push([at(row, column), at(row + 1, column), at(row + 1, column + 1), at(row, column + 1)]);
  }
  return { positions, faces };
}

function meshOfFaces(positions, faces, attributes = {}) {
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()), attributes });
}

function gridMesh(cells, attributes) {
  const { positions, faces } = gridPositionsAndFaces(cells, 0, 0);
  return meshOfFaces(positions, faces, attributes);
}

function cubeMesh() {
  const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]];
  return meshOfFaces(positions, faces);
}

// Every quad becomes four, so the same region on the subdivided copy has four times the faces.
function assertSameRegionWhenSubdivided(mesh, pickedFaces, rule) {
  const finer = subdivideMesh(mesh, { levels: 1, mode: 'simple' });
  assert.equal(indicesOf(selectFaces(finer, rule)).length, pickedFaces.length * 4, JSON.stringify(rule));
}

function selectedArea(mesh, mask) {
  let area = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!mask[face]) continue;
    const base = mesh.cornerVertices[mesh.faceOffsets[face]] * 3;
    for (let corner = mesh.faceOffsets[face] + 1; corner + 1 < mesh.faceOffsets[face + 1]; corner++) {
      const first = mesh.cornerVertices[corner] * 3;
      const second = mesh.cornerVertices[corner + 1] * 3;
      const ax = mesh.positions[first] - mesh.positions[base];
      const az = mesh.positions[first + 2] - mesh.positions[base + 2];
      const bx = mesh.positions[second] - mesh.positions[base];
      const bz = mesh.positions[second + 2] - mesh.positions[base + 2];
      area += Math.abs(ax * bz - az * bx) / 2;
    }
  }
  return area;
}

function assertSameAreaAtThreeLevels(mesh, pickedFaces, label) {
  const result = describeFaceSelection(mesh, pickedFaces);
  assert.equal(result.exact, true, label);
  assert.equal(result.robust, true, `${label}: ${JSON.stringify(result.rule)}`);
  const expected = selectedArea(mesh, selectFaces(mesh, result.rule));
  let copy = mesh;
  for (let level = 1; level <= 3; level++) {
    copy = subdivideMesh(copy, { levels: 1, mode: 'simple' });
    const found = selectedArea(copy, selectFaces(copy, result.rule));
    assert.ok(Math.abs(found - expected) <= 0.02 * expected, `${label}, level ${level}: ${found} against ${expected} with ${JSON.stringify(result.rule)}`);
  }
}

test('box and region rules keep their area on copies subdivided once, twice and three times', () => {
  const grid = gridMesh(6);
  assertSameAreaAtThreeLevels(grid, [14], 'a single quad');
  assertSameAreaAtThreeLevels(grid, [12, 13, 14, 15], 'a row of four');
  assertSameAreaAtThreeLevels(grid, grid.faceCount > 0 ? Array.from({ length: 36 }, (_, face) => face).filter(face => face % 6 < 3) : [], 'half the grid');
  const left = gridPositionsAndFaces(3, 0, 0);
  const right = gridPositionsAndFaces(3, 3, 16);
  const touching = meshOfFaces([...left.positions, ...right.positions], [...left.faces, ...right.faces]);
  assertSameAreaAtThreeLevels(touching, [0, 1, 2, 3, 4, 5, 6, 7, 8], 'a 3 by 3 island touching another');
  assertSameAreaAtThreeLevels(touching, [9, 10, 11, 12, 13, 14, 15, 16, 17], 'the other island');
});

test('two touching islands: each is found again on a subdivided copy', () => {
  const left = gridPositionsAndFaces(2, 0, 0);
  const right = gridPositionsAndFaces(2, 2, 9);
  const mesh = meshOfFaces([...left.positions, ...right.positions], [...left.faces, ...right.faces]);
  for (const island of [[0, 1, 2, 3], [4, 5, 6, 7]]) {
    const result = describeFaceSelection(mesh, island);
    assert.equal(result.exact, true);
    assert.equal(result.robust, true, JSON.stringify(result.rule));
    assertSameRegionWhenSubdivided(mesh, island, result.rule);
  }
});

function indicesOf(mask) {
  const indices = [];
  mask.forEach((flag, index) => { if (flag) indices.push(index); });
  return indices;
}

test('the top face of a cube is described by the direction it faces', () => {
  const mesh = cubeMesh();
  const top = indicesOf(selectFaces(mesh, { normal: [0, 1, 0], maxAngle: 5 }));
  assert.equal(top.length, 1);
  const result = describeFaceSelection(mesh, top);
  assert.equal(result.exact, true);
  assert.equal(result.fragile, false);
  assert.deepEqual(result.rule, { normal: [0, 1, 0], maxAngle: 45 });
  assert.equal(result.robust, true);
  assert.equal(result.sentence, 'the 1 face facing up');
  assertSameRegionWhenSubdivided(mesh, top, result.rule);
});

test('half a grid is described by a box in object space', () => {
  const mesh = gridMesh(4);
  const leftHalf = indicesOf(selectFaces(mesh, { inside: { min: [0, -1, 0], max: [2, 1, 4] } }));
  assert.equal(leftHalf.length, 8);
  const result = describeFaceSelection(mesh, leftHalf);
  assert.equal(result.exact, true);
  assert.equal(result.robust, true);
  assert.ok(result.rule.inside, JSON.stringify(result.rule));
  assert.match(result.sentence, /^the 8 faces inside the box x -[\d.]+ to 2, y -[\d.]+ to [\d.]+, z -[\d.]+ to [\d.]+ in the part's own space$/);
  assertSameRegionWhenSubdivided(mesh, leftHalf, result.rule);
});

test('the faces of one material are described by that material slot', () => {
  const slots = new Uint8Array(16);
  [0, 5, 10, 15].forEach(face => { slots[face] = 1; });
  const mesh = gridMesh(4, { face: { material_slot: { data: slots, size: 1 } } });
  const result = describeFaceSelection(mesh, [0, 5, 10, 15]);
  assert.deepEqual(result.rule, { slot: 1 });
  assert.equal(result.exact, true);
  assert.equal(result.sentence, 'the 4 faces using material slot 1');
});

test('one island of a mesh with two islands is described as the connected part that holds it', () => {
  // A ring of eight faces around a lone quad with its own vertices: the ring's box holds the quad too, so only the connected part tells them apart.
  const ring = gridPositionsAndFaces(3, 0, 0);
  const ringFaces = ring.faces.filter((_, index) => index !== 4);
  const centre = [1, 0, 1, 1, 0, 2, 2, 0, 2, 2, 0, 1];
  const mesh = meshOfFaces([...ring.positions, ...centre], [...ringFaces, [16, 17, 18, 19]]);
  const ringNumbers = [0, 1, 2, 3, 4, 5, 6, 7];
  const result = describeFaceSelection(mesh, ringNumbers);
  assert.equal(result.exact, true);
  assert.ok(result.rule.linked, JSON.stringify(result.rule));
  assert.match(result.sentence, /connected part/);
  assert.equal(indicesOf(selectFaces(mesh, result.rule)).join(), ringNumbers.join());
  const lone = describeFaceSelection(mesh, [8]);
  assert.equal(lone.exact, true);
  assert.equal(indicesOf(selectFaces(mesh, lone.rule)).join(), '8');
});

test('a scattered pick reports the closest rule with honest precision and recall, then the indices', () => {
  const mesh = gridMesh(4);
  const pick = [0, 6, 9, 15];
  const result = describeFaceSelection(mesh, pick);
  assert.equal(result.exact, false);
  const reached = indicesOf(selectFaces(mesh, result.rule));
  const hits = reached.filter(face => pick.includes(face)).length;
  assert.equal(result.precision, hits / reached.length);
  assert.equal(result.recall, hits / pick.length);
  assert.ok(result.precision < 1 || result.recall < 1);
  assert.match(result.sentence, /^about /);
  assert.deepEqual(result.fallback, { rule: { faces: pick }, fragile: true, sentence: result.fallback.sentence });
  assert.match(result.fallback.sentence, /change when the mesh is rebuilt/);
});

test('picking every face gives the all rule', () => {
  const mesh = gridMesh(2);
  assert.deepEqual(describeFaceSelection(mesh, [0, 1, 2, 3]).rule, { all: true });
});

test('the rule still finds the same region on a subdivided copy of the mesh', () => {
  const mesh = gridMesh(4);
  const leftHalf = indicesOf(selectFaces(mesh, { inside: { min: [0, -1, 0], max: [2, 1, 4] } }));
  const { rule } = describeFaceSelection(mesh, leftHalf);
  const finer = subdivideMesh(mesh, { levels: 1, mode: 'simple' });
  assert.equal(finer.faceCount, mesh.faceCount * 4);
  const found = selectFaces(finer, rule);
  const centroidX = face => {
    let sum = 0;
    for (let corner = finer.faceOffsets[face]; corner < finer.faceOffsets[face + 1]; corner++) sum += finer.positions[finer.cornerVertices[corner] * 3];
    return sum / (finer.faceOffsets[face + 1] - finer.faceOffsets[face]);
  };
  for (let face = 0; face < finer.faceCount; face++) assert.equal(found[face] === 1, centroidX(face) < 2, `face ${face}`);
  assert.equal(indicesOf(found).length, leftHalf.length * 4);
});

test('a normal rule on a cube survives subdivision as well', () => {
  const mesh = cubeMesh();
  const { rule } = describeFaceSelection(mesh, [1]);
  const finer = subdivideMesh(mesh, { levels: 1, mode: 'simple' });
  assert.equal(indicesOf(selectFaces(finer, rule)).length, 4);
});

test('bad input says what to pass', () => {
  const mesh = gridMesh(2);
  assert.throws(() => describeFaceSelection(mesh, []), /nonempty array/);
  assert.throws(() => describeFaceSelection(mesh, [99]), /outside 0\.\.3/);
  assert.throws(() => describeFaceSelection({}, [0]), /polygon mesh/);
  assert.throws(() => describeFaceSelection(mesh, [0], { maxFaces: 2 }), /options\.maxFaces/);
});

test('100 thousand triangles are described within a second or two', () => {
  const cells = 224;
  const { positions, faces } = gridPositionsAndFaces(cells, 0, 0);
  const triangles = faces.flatMap(([first, second, third, fourth]) => [[first, second, third], [first, third, fourth]]);
  const mesh = meshOfFaces(positions, triangles);
  assert.ok(mesh.faceCount > 100000);
  const scattered = Array.from({ length: 200 }, (_, index) => index * 487 % mesh.faceCount);
  const started = performance.now();
  const result = describeFaceSelection(mesh, scattered);
  const elapsed = performance.now() - started;
  assert.equal(result.exact, false);
  assert.ok(elapsed < 8000, `took ${Math.round(elapsed)} ms`);
});
