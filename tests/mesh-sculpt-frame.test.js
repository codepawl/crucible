import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, applyMeshEdits, normalizeMeshEdits } from '../src/mesh.js';
import { sculptMesh } from '../src/mesh-sculpt.js';

const GRID = 9;
const STEP = 0.25;

// A bowl-shaped grid of quads, so the normals differ from vertex to vertex.
function bowlMesh() {
  const positions = [];
  for (let row = 0; row < GRID; row++) {
    for (let column = 0; column < GRID; column++) {
      const x = (column - 4) * STEP;
      const y = (row - 4) * STEP;
      positions.push(x, y, (x * x + y * y) * 0.5);
    }
  }
  const faces = [];
  for (let row = 0; row < GRID - 1; row++) {
    for (let column = 0; column < GRID - 1; column++) {
      const corner = row * GRID + column;
      faces.push([corner, corner + 1, corner + GRID + 1, corner + GRID]);
    }
  }
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()), attributes: { point: {} } });
}

// A grid on whole numbers, for the digest pins: no trigonometry, so the bytes do not depend on the machine.
function wholeNumberMesh() {
  const positions = [];
  for (let row = 0; row < 7; row++) {
    for (let column = 0; column < 7; column++) positions.push(column - 3, row - 3, (column + row) % 2);
  }
  const faces = [];
  for (let row = 0; row < 6; row++) {
    for (let column = 0; column < 6; column++) {
      const corner = row * 7 + column;
      faces.push([corner, corner + 1, corner + 8, corner + 7]);
    }
  }
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()), attributes: { point: {} } });
}

// Recorded from the code on origin/main before the frame option existed.
const MIRROR_DIGEST = 'a32e86f1eab84da988de26876b034b6b2404cee7f21f86a8defde101fbc28aa2';
const RADIAL_DIGEST = '05904f24de05d92467cfd47cf4b3a7e916725dc6e49e293a5f77e70d90326f82';

const digest = positions => createHash('sha256').update(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength)).digest('hex');

// Rodrigues rotation matrix about a unit axis, written here so the test does not lean on the code it checks.
function rotationAbout(axis, radians) {
  const [x, y, z] = axis;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const t = 1 - cosine;
  return [
    [t * x * x + cosine, t * x * y - sine * z, t * x * z + sine * y],
    [t * x * y + sine * z, t * y * y + cosine, t * y * z - sine * x],
    [t * x * z - sine * y, t * y * z + sine * x, t * z * z + cosine],
  ];
}

const AXIS = [1 / 3, 2 / 3, 2 / 3];
const ANGLE = 1.2;
const ROTATION = rotationAbout(AXIS, ANGLE);
const ORIGIN = [0.3, -0.2, 0.25];
const HALF = Math.sin(ANGLE / 2);
const QUATERNION = [AXIS[0] * HALF, AXIS[1] * HALF, AXIS[2] * HALF, Math.cos(ANGLE / 2)];
const BASIS = [0, 1, 2].map(column => ROTATION.map(row => row[column]));

const rotate = vector => ROTATION.map(row => row[0] * vector[0] + row[1] * vector[1] + row[2] * vector[2]);
const toWorldPoint = point => rotate(point).map((value, axis) => value + ORIGIN[axis]);

function toWorldMesh(localMesh) {
  const positions = new Float32Array(localMesh.positions.length);
  for (let vertex = 0; vertex < localMesh.vertexCount; vertex++) {
    positions.set(toWorldPoint(Array.from(localMesh.positions.subarray(vertex * 3, vertex * 3 + 3))), vertex * 3);
  }
  return { ...localMesh, positions };
}

function toWorldPositions(localPositions) {
  return toWorldMesh({ positions: localPositions, vertexCount: localPositions.length / 3 }).positions;
}

const localStrokes = [
  { type: 'inflate', center: [0.45, 0.35, 0.2], radius: 0.5, strength: 0.3 },
  { type: 'grab', center: [-0.4, 0.3, 0.15], radius: 0.45, strength: 1, delta: [0.1, -0.2, 0.1] },
  { type: 'displace', center: [0.3, -0.5, 0.1], radius: 0.4, strength: 0.2, direction: [0.3, 0.4, 0.5] },
];
const worldStrokes = localStrokes.map(stroke => ({
  ...stroke,
  center: toWorldPoint(stroke.center),
  ...(stroke.delta ? { delta: rotate(stroke.delta) } : {}),
  ...(stroke.direction ? { direction: rotate(stroke.direction) } : {}),
}));

const localMesh = bowlMesh();
const worldMesh = toWorldMesh(localMesh);
const frames = [
  { name: 'rotation', frame: { origin: ORIGIN, rotation: QUATERNION } },
  { name: 'axes', frame: { origin: ORIGIN, axes: BASIS } },
];

function maxDifference(first, second) {
  assert.equal(first.length, second.length);
  let largest = 0;
  for (let index = 0; index < first.length; index++) largest = Math.max(largest, Math.abs(first[index] - second[index]));
  return largest;
}

function assertFrameIdentity(options, label) {
  for (const { name, frame } of frames) {
    const inFrame = sculptMesh(localMesh, { strokes: localStrokes, ...options }).mesh.positions;
    const framed = sculptMesh(worldMesh, { strokes: worldStrokes, ...options, frame }).mesh.positions;
    const difference = maxDifference(framed, toWorldPositions(inFrame));
    assert.ok(difference < 1e-6, `${label} with ${name}: largest difference ${difference}`);
    const ignored = sculptMesh(worldMesh, { strokes: worldStrokes, ...options }).mesh.positions;
    assert.ok(maxDifference(framed, ignored) > 1e-3, `${label} with ${name}: the frame changed nothing`);
  }
}

for (const axis of ['x', 'y', 'z']) {
  test(`mirror about the local ${axis} plane equals mirroring in the frame`, () => {
    assertFrameIdentity({ symmetry: [axis] }, `mirror ${axis}`);
  });
}

test('mirror about two local planes equals mirroring in the frame', () => {
  assertFrameIdentity({ symmetry: ['x', 'y'] }, 'mirror xy');
});

for (const count of [2, 3, 8]) {
  for (const axis of ['x', 'y', 'z']) {
    test(`radial count ${count} about the local ${axis} axis equals the same radial in the frame`, () => {
      assertFrameIdentity({ radial: { axis, count } }, `radial ${axis} x${count}`);
    });
  }
}

test('mirror and radial together, with a radial centre in frame coordinates', () => {
  assertFrameIdentity({ symmetry: ['x'], radial: { axis: 'z', count: 3, center: [0.1, -0.1, 0] } }, 'mirror and radial');
});

test('the frame origin is the mirror plane position', () => {
  const stroke = { type: 'inflate', center: [1, 0, 0], radius: 1.5, strength: 0.4 };
  const mesh = wholeNumberMesh();
  const framed = sculptMesh(mesh, { strokes: [stroke], symmetry: ['x'], frame: { origin: [2, 0, 0], rotation: [0, 0, 0, 1] } }).mesh.positions;
  const plain = sculptMesh(mesh, { strokes: [{ ...stroke, center: [3, 0, 0] }] }).mesh.positions;
  const both = sculptMesh(mesh, { strokes: [stroke, { ...stroke, center: [3, 0, 0] }] }).mesh.positions;
  assert.ok(maxDifference(framed, both) < 1e-6);
  assert.ok(maxDifference(framed, plain) > 1e-3);
});

test('without a frame the bytes match origin/main', () => {
  const mesh = wholeNumberMesh();
  const strokes = [{ type: 'inflate', center: [1, 0, 0], radius: 2, strength: 0.5 }, { type: 'grab', center: [-1, 1, 0], radius: 2, strength: 1, delta: [1, 0, 2] }];
  assert.equal(digest(sculptMesh(mesh, { strokes, symmetry: ['x', 'y'] }).mesh.positions), MIRROR_DIGEST);
  assert.equal(digest(sculptMesh(mesh, { strokes, radial: { axis: 'z', count: 2 } }).mesh.positions), RADIAL_DIGEST);
  assert.equal(digest(sculptMesh(mesh, { strokes, symmetry: ['x'], frame: undefined }).mesh.positions), digest(sculptMesh(mesh, { strokes, symmetry: ['x'] }).mesh.positions));
});

test('a frame with no symmetry or radial leaves the bytes alone', () => {
  const mesh = wholeNumberMesh();
  const strokes = [{ type: 'inflate', center: [1, 0, 0], radius: 2, strength: 0.5 }];
  const framed = sculptMesh(mesh, { strokes, frame: { origin: [1, 2, 3], rotation: QUATERNION } }).mesh.positions;
  assert.equal(digest(framed), digest(sculptMesh(mesh, { strokes }).mesh.positions));
});

test('a recipe edit takes a frame and stores it normalized', () => {
  const strokes = [localStrokes[0]];
  const [edit] = normalizeMeshEdits([{ op: 'sculpt', strokes, symmetry: ['x'], frame: { origin: ORIGIN, rotation: QUATERNION } }]);
  assert.deepEqual(edit.frame.origin, ORIGIN);
  assert.ok(maxDifference(edit.frame.axes.flat(), BASIS.flat()) < 1e-12);
  const viaRecipe = applyMeshEdits(worldMesh, [{ op: 'sculpt', strokes: [worldStrokes[0]], symmetry: ['x'], frame: { origin: ORIGIN, rotation: QUATERNION } }]).mesh.positions;
  const direct = sculptMesh(worldMesh, { strokes: [worldStrokes[0]], symmetry: ['x'], frame: { origin: ORIGIN, rotation: QUATERNION } }).mesh.positions;
  assert.deepEqual(viaRecipe, direct);
});

test('a bad frame is refused with what to pass', () => {
  const strokes = [localStrokes[0]];
  const refuse = (frame, pattern) => {
    assert.throws(() => sculptMesh(localMesh, { strokes, symmetry: ['x'], frame }), pattern);
    assert.throws(() => normalizeMeshEdits([{ op: 'sculpt', strokes, symmetry: ['x'], frame }]), /edits\[0\]\.frame/);
  };
  refuse({ rotation: [0, 0, 0, 2] }, /unit quaternion/);
  refuse({ rotation: [0, 0, 0] }, /four finite numbers/);
  refuse({ axes: [[2, 0, 0], [0, 1, 0], [0, 0, 1]] }, /unit length and at right angles/);
  refuse({ axes: [[1, 0, 0], [1, 0, 0], [0, 0, 1]] }, /unit length and at right angles/);
  refuse({ axes: [[1, 0, 0], [0, 1, 0], [0, 0, -1]] }, /right-handed/);
  refuse({ axes: [[1, 0, 0], [0, 1, 0]] }, /three vectors/);
  refuse({ origin: [0, Number.NaN, 0], rotation: [0, 0, 0, 1] }, /origin of three finite numbers/);
  refuse({ origin: [Infinity, 0, 0], rotation: [0, 0, 0, 1] }, /origin of three finite numbers/);
  refuse({ origin: [0, 0], rotation: [0, 0, 0, 1] }, /origin of three finite numbers/);
  refuse({ origin: [0, 0, 0] }, /exactly one of/);
  refuse({ rotation: [0, 0, 0, 1], axes: BASIS }, /exactly one of/);
  refuse({ rotation: [0, 0, 0, 1], scale: 2 }, /remove "scale"/);
  refuse('x', /an object/);
});

test('a frame cannot sit with a filter entry', () => {
  assert.throws(
    () => sculptMesh(localMesh, { strokes: [{ filter: 'smooth', strength: 1 }, ...localStrokes], symmetry: ['x'], frame: { rotation: QUATERNION } }),
    /cannot be combined with a filter or detail entry/,
  );
});
