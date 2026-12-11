import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData, applyMeshEdits, normalizeMeshEdits } from '../src/mesh.js';
import { sculptMesh } from '../src/mesh-sculpt.js';

const SECTORS = 24;
const RINGS = 12;

// A flat disc in the z = 0 plane: a centre vertex, RINGS rings of SECTORS vertices, so a 15 degree step maps vertices onto vertices.
function discMesh() {
  const positions = [0, 0, 0];
  for (let ring = 1; ring <= RINGS; ring++) {
    for (let sector = 0; sector < SECTORS; sector++) {
      const angle = (2 * Math.PI * sector) / SECTORS;
      positions.push(Math.cos(angle) * ring / RINGS * 1.2, Math.sin(angle) * ring / RINGS * 1.2, 0);
    }
  }
  const ringVertex = (ring, sector) => 1 + (ring - 1) * SECTORS + (sector % SECTORS);
  const faces = [];
  for (let sector = 0; sector < SECTORS; sector++) faces.push([0, ringVertex(1, sector), ringVertex(1, sector + 1)]);
  for (let ring = 1; ring < RINGS; ring++) {
    for (let sector = 0; sector < SECTORS; sector++) {
      faces.push([ringVertex(ring, sector), ringVertex(ring + 1, sector), ringVertex(ring + 1, sector + 1), ringVertex(ring, sector + 1)]);
    }
  }
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()), attributes: { point: {} } });
}

const mesh = discMesh();
const run = options => sculptMesh(mesh, options).mesh.positions;
const inflate = center => ({ type: 'inflate', center, radius: 0.3, strength: 0.2 });
const grab = (center, delta) => ({ type: 'grab', center, radius: 0.3, strength: 1, delta });

function vertexAfterSectors(vertex, sectorShift) {
  if (vertex === 0) return 0;
  const ring = Math.floor((vertex - 1) / SECTORS);
  const sector = (vertex - 1) % SECTORS;
  return 1 + ring * SECTORS + ((sector + sectorShift) % SECTORS);
}

test('count 6 about z gives a result that a 60 degree turn maps onto itself', () => {
  const positions = run({ strokes: [inflate([0.6, 0.1, 0]), inflate([0.3, 0.7, 0])], radial: { axis: 'z', count: 6 } });
  const shift = SECTORS / 6;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const turned = vertexAfterSectors(vertex, shift);
    // z of a vertex equals z of its turned vertex only if the pattern repeats every 60 degrees.
    assert.ok(Math.abs(positions[vertex * 3 + 2] - positions[turned * 3 + 2]) < 1e-5, `vertex ${vertex}`);
  }
  assert.ok(positions.some((value, index) => index % 3 === 2 && value > 0.05), 'the stroke moved something');
});

test('a grab drag turns with the dab', () => {
  const radial = run({ strokes: [grab([0.6, 0, 0], [0, 0.3, 0])], radial: { axis: 'z', count: 4 } });
  const single = run({ strokes: [grab([0, 0.6, 0], [-0.3, 0, 0])] });
  const ringVertex = 1 + 6 * SECTORS + 6;
  const near = ringVertex - 1;
  for (const vertex of [near, ringVertex, ringVertex + 1]) {
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(Math.abs(radial[vertex * 3 + axis] - single[vertex * 3 + axis]) < 1e-5, `vertex ${vertex} axis ${axis}`);
    }
  }
  assert.ok(radial[ringVertex * 3] < mesh.positions[ringVertex * 3] - 0.05, 'moved along the turned drag (negative x)');
});

test('a dab on the axis is applied once, and a shifted axis moves the pivot', () => {
  for (const stroke of [inflate([0, 0, 0]), grab([0, 0, 0], [0, 0, 0.2])]) {
    assert.deepEqual(run({ strokes: [stroke], radial: { axis: 'z', count: 6 } }), run({ strokes: [stroke] }));
  }
  const shifted = run({ strokes: [inflate([0.5, 0.5, 0])], radial: { axis: 'z', count: 6, center: [0.5, 0.5, 0] } });
  assert.deepEqual(shifted, run({ strokes: [inflate([0.5, 0.5, 0])] }));
  const offAxis = run({ strokes: [inflate([0.5, 0, 0])], radial: { axis: 'z', count: 2, center: [0.25, 0, 0] } });
  const explicit = run({ strokes: [inflate([0.5, 0, 0]), inflate([0, 0, 0])] });
  for (let index = 0; index < offAxis.length; index++) assert.ok(Math.abs(offAxis[index] - explicit[index]) < 1e-5);
});

test('mirror symmetry applies first, and coincident copies are applied once', () => {
  const combined = run({ strokes: [inflate([0.5, 0.2, 0])], symmetry: ['x'], radial: { axis: 'z', count: 2 } });
  const explicit = run({ strokes: [[0.5, 0.2, 0], [-0.5, 0.2, 0], [-0.5, -0.2, 0], [0.5, -0.2, 0]].map(inflate) });
  for (let index = 0; index < combined.length; index++) assert.ok(Math.abs(combined[index] - explicit[index]) < 1e-5);
  const coincident = run({ strokes: [inflate([0.5, 0, 0])], symmetry: ['x'], radial: { axis: 'z', count: 2 } });
  assert.deepEqual(coincident, run({ strokes: [inflate([0.5, 0, 0]), inflate([-0.5, 0, 0])] }));
});

test('radial works through the sculpt edit and is deterministic', () => {
  const edit = { op: 'sculpt', strokes: [inflate([0.6, 0.1, 0])], radial: { axis: 'z', count: 5 } };
  const first = applyMeshEdits(mesh, [edit]).mesh.positions;
  assert.deepEqual(first, applyMeshEdits(mesh, [edit]).mesh.positions);
  assert.deepEqual(first, run({ strokes: edit.strokes, radial: edit.radial }));
});

test('without the radial field the result is byte identical', () => {
  const strokes = [inflate([0.6, 0.1, 0]), grab([0.2, 0.3, 0], [0.1, 0, 0.1])];
  const plain = run({ strokes, symmetry: ['x', 'y'] });
  assert.deepEqual(plain, run({ strokes, symmetry: ['x', 'y'], radial: undefined }));
  assert.deepEqual(Buffer.from(plain.buffer), Buffer.from(run({ strokes, symmetry: ['x', 'y'], radial: null }).buffer));
});

test('radial errors say what to pass', () => {
  const strokes = [inflate([0.6, 0, 0])];
  const bad = [
    [{ axis: 'w', count: 4 }, /axis of x, y, z/],
    [{ axis: 'z', count: 1 }, /integer from 2 to 64/],
    [{ axis: 'z', count: 65 }, /integer from 2 to 64/],
    [{ axis: 'z', count: 2.5 }, /integer from 2 to 64/],
    [{ axis: 'z' }, /integer from 2 to 64/],
    [{ axis: 'z', count: 4, center: [0, 0] }, /three finite numbers/],
    [{ axis: 'z', count: 4, center: [0, NaN, 0] }, /three finite numbers/],
    [{ axis: 'z', count: 4, angle: 3 }, /remove "angle"/],
    ['z', /an object/],
  ];
  for (const [radial, message] of bad) {
    assert.throws(() => sculptMesh(mesh, { strokes, radial }), message);
    assert.throws(() => normalizeMeshEdits([{ op: 'sculpt', strokes, radial }]), /edits\[0\]\.radial/);
  }
  assert.throws(() => sculptMesh(mesh, { strokes: [{ filter: 'smooth', strength: 1 }, ...strokes], radial: { axis: 'z', count: 3 } }), /cannot be combined with a filter/);
});
