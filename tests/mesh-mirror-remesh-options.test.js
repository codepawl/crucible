import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { box, cylinder } from '../src/geometry.js';
import { applyMeshEdits, evaluateMeshStack, meshFromGeometry } from '../src/mesh.js';
import { createMeshData } from '../src/mesh-data.js';
import { faceParts } from '../src/mesh-topology.js';
import { remeshWithFinish } from '../src/mesh-remesh-finish.js';

const run = (mesh, edit) => applyMeshEdits(mesh, [edit]).mesh;
const unitBox = () => meshFromGeometry(box(0, 1));
const moved = (mesh, offset) => run(mesh, { op: 'translate', select: { all: true }, offset });
const round = value => Math.round(value * 1e4) / 1e4;
const uniqueCoordinates = (mesh, axis) => [...new Set(Array.from({ length: mesh.vertexCount }, (_, vertex) => round(mesh.positions[vertex * 3 + axis])))].sort((a, b) => a - b);

function digest(mesh) {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.cornerVertices, mesh.faceOffsets]) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  return hash.digest('hex').slice(0, 16);
}

// Digests recorded from origin/main before the options existed: leaving the new fields out must not change one byte.
test('mirror and remesh without the new options give the same bytes as before', () => {
  const shifted = moved(unitBox(), [1.5, 0.75, 2.25]);
  const drum = meshFromGeometry(cylinder(12, 0));
  assert.equal(digest(run(shifted, { op: 'mirror' })), '92b8ea7a36889752');
  assert.equal(digest(run(shifted, { op: 'mirror', axes: ['x', 'z'] })), '2e7b2ffa35daa932');
  assert.equal(digest(run(drum, { op: 'mirror', axes: ['x'], bisect: true })), '55751f7eddbb46a1');
  assert.equal(digest(run(drum, { op: 'mirror', axes: ['x'], bisect: true, flip: true })), '8662010f2d07183a');
  assert.equal(digest(run(unitBox(), { op: 'remesh', resolution: 12 })), 'f3d152f1901a0933');
  assert.equal(digest(run(unitBox(), { op: 'remesh', mode: 'sharp', resolution: 12, adaptivity: 0.5 })), 'f2676a1c9216aa3c');
});

test('a center moves the mirror plane: x = 1 mirrored about x = 2 lands on x = 3', () => {
  const mirrored = run(moved(unitBox(), [1.5, 0, 0]), { op: 'mirror', center: [2, 0, 0] });
  assert.deepEqual(uniqueCoordinates(mirrored, 0), [1, 2, 3]);
  assert.equal(mirrored.faceCount, 10, 'the faces on the plane at x = 2 are shared and removed');
  const throughOrigin = run(moved(unitBox(), [1.5, 0, 0]), { op: 'mirror' });
  assert.deepEqual(uniqueCoordinates(throughOrigin, 0), [-2, -1, 1, 2], 'without a center the plane is still x = 0');
});

test('a center on y mirrors about y = center only when axis is y', () => {
  const mirrored = run(moved(unitBox(), [0, 1.5, 0]), { op: 'mirror', axis: 'y', center: [0, 3, 0] });
  assert.deepEqual(uniqueCoordinates(mirrored, 1), [1, 2, 4, 5]);
  assert.deepEqual(uniqueCoordinates(mirrored, 0), [-0.5, 0.5], 'the x extent is unchanged');
});

test('a frame given as translation and rotation mirrors about that frame', () => {
  const quarterTurnAboutZ = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const mirrored = run(moved(unitBox(), [0, 1.5, 0]), { op: 'mirror', translation: [0, 3, 0], rotation: quarterTurnAboutZ });
  assert.deepEqual(uniqueCoordinates(mirrored, 1), [1, 2, 4, 5], 'the frame x axis points along world y, so the plane is y = 3');
  assert.deepEqual(uniqueCoordinates(mirrored, 0), [-0.5, 0.5]);
});

test('clipping holds the vertices that would cross the plane on it, and flip picks the other source side', () => {
  const crossing = moved(unitBox(), [0.2, 0, 0]);
  assert.deepEqual(uniqueCoordinates(run(crossing, { op: 'mirror' }), 0), [-0.7, -0.3, 0.3, 0.7], 'without clipping the part inside the plane overlaps its image');
  const clipped = run(crossing, { op: 'mirror', clipping: true });
  assert.deepEqual(uniqueCoordinates(clipped, 0), [-0.7, 0, 0.7], 'the vertex at x = -0.3 sits on the plane');
  const crossingNegative = moved(unitBox(), [-0.2, 0, 0]);
  assert.deepEqual(uniqueCoordinates(run(crossingNegative, { op: 'mirror', clipping: true }), 0), [-0.3, 0, 0.3], 'the positive side is the source, so x = -0.7 and -0.3 are held on the plane');
  assert.deepEqual(uniqueCoordinates(run(crossingNegative, { op: 'mirror', clipping: true, flip: true }), 0), [-0.7, 0, 0.7], 'flip makes the negative side the source and holds x = 0.3 on the plane');
});

// A box with one uv per corner: u is the vertex x position plus 0.5 (before the box moves), v is its y position plus 0.5.
function boxWithUv(offset) {
  const base = moved(unitBox(), offset);
  const uv = new Float32Array(base.cornerCount * 2);
  for (let corner = 0; corner < base.cornerCount; corner++) {
    const vertex = base.cornerVertices[corner];
    uv[corner * 2] = (base.positions[vertex * 3] + 0.5) * 0.25;
    uv[corner * 2 + 1] = (base.positions[vertex * 3 + 1] + 0.5) * 0.25;
  }
  const withUv = createMeshData({
    positions: base.positions, faceOffsets: base.faceOffsets, cornerVertices: base.cornerVertices,
    edgeVertices: base.edgeVertices, cornerEdges: base.cornerEdges,
    attributes: { corner: { uv: { data: uv, size: 2 } } },
  });
  return withUv;
}

function faceUvs(mesh) {
  const tagged = mesh.attributes.face['tag:mirror.mirrored'].data;
  return Array.from({ length: mesh.faceCount }, (_, face) => ({
    mirrored: tagged[face] === 1,
    uvs: Array.from({ length: mesh.faceOffsets[face + 1] - mesh.faceOffsets[face] }, (__, at) => {
      const corner = mesh.faceOffsets[face] + at;
      return [round(mesh.attributes.corner.uv.data[corner * 2]), round(mesh.attributes.corner.uv.data[corner * 2 + 1])];
    }),
  }));
}

test('mirrorU turns u into 1 - u on the mirrored half only, and mirrorV does the same for v', () => {
  const source = boxWithUv([1.5, 0, 0]);
  const plain = faceUvs(run(source, { op: 'mirror', name: 'mirror' }));
  const flippedU = faceUvs(run(source, { op: 'mirror', name: 'mirror', mirrorU: true }));
  const flippedV = faceUvs(run(source, { op: 'mirror', name: 'mirror', mirrorV: true }));
  const both = faceUvs(run(source, { op: 'mirror', name: 'mirror', mirrorU: true, mirrorV: true }));
  assert.ok(plain.some(face => face.mirrored) && plain.some(face => !face.mirrored));
  plain.forEach((face, index) => {
    const turnU = ([u, v]) => [round(1 - u), v];
    const turnV = ([u, v]) => [u, round(1 - v)];
    assert.deepEqual(flippedU[index].uvs, face.mirrored ? face.uvs.map(turnU) : face.uvs, `u of face ${index}`);
    assert.deepEqual(flippedV[index].uvs, face.mirrored ? face.uvs.map(turnV) : face.uvs, `v of face ${index}`);
    assert.deepEqual(both[index].uvs, face.mirrored ? face.uvs.map(turnU).map(turnV) : face.uvs, `both of face ${index}`);
  });
  const sample = flippedU.find(face => face.mirrored).uvs[0];
  assert.ok(sample[0] > 0.5, `a mirrored corner with u under 0.5 flips above it, got ${sample}`);
});

test('mirrorGroups gives the mirrored half the weights of the opposite side group', () => {
  const grouped = applyMeshEdits(moved(unitBox(), [1.5, 0, 0]), [
    { op: 'vertex_group', name: 'arm.L', select: { all: true }, weight: 0.8 },
    { op: 'vertex_group', name: 'spine', select: { all: true }, weight: 0.3 },
  ]).mesh;
  const mirrored = run(grouped, { op: 'mirror', mirrorGroups: true });
  const weights = name => mirrored.attributes.point[`group:${name}`].data;
  for (let vertex = 0; vertex < mirrored.vertexCount; vertex++) {
    const onSource = mirrored.positions[vertex * 3] > 0;
    assert.equal(round(weights('arm.L')[vertex]), onSource ? 0.8 : 0, `arm.L at vertex ${vertex}`);
    assert.equal(round(weights('arm.R')[vertex]), onSource ? 0 : 0.8, `arm.R at vertex ${vertex}`);
    assert.equal(round(weights('spine')[vertex]), 0.3, `an unsided group is copied as it is, vertex ${vertex}`);
  }
  assert.equal(Object.keys(run(grouped, { op: 'mirror' }).attributes.point).length, 0, 'without the option the groups are dropped as before');
});

test('mirrorGroups swaps lower case and underscore suffixes and leaves other planes alone', () => {
  const grouped = applyMeshEdits(moved(unitBox(), [1.5, 0, 0]), [{ op: 'vertex_group', name: 'leg_l', select: { all: true }, weight: 1 }]).mesh;
  const mirrored = run(grouped, { op: 'mirror', mirrorGroups: true });
  assert.ok(mirrored.attributes.point['group:leg_r'], 'leg_l pairs with leg_r');
  const alongY = run(moved(grouped, [-1.5, 1.5, 0]), { op: 'mirror', axis: 'y', mirrorGroups: true });
  assert.deepEqual(Object.keys(alongY.attributes.point), ['group:leg_l'], 'only the x plane swaps sides');
  assert.ok(alongY.attributes.point['group:leg_l'].data.every(weight => weight === 1));
});

test('mirror options work in a stack node and keep the same tags', () => {
  const evaluated = evaluateMeshStack(moved(unitBox(), [1.5, 0, 0]), [{ op: 'mirror', center: [2, 0, 0] }]).mesh;
  assert.deepEqual(uniqueCoordinates(evaluated, 0), [1, 2, 3]);
  assert.ok(evaluated.attributes.face['tag:mirror-s1.mirrored'], 'the stack node default name tags the mirrored half');
});

test('bad mirror input names the value and what to pass', () => {
  const bad = (fields, pattern) => assert.throws(() => run(moved(unitBox(), [1.5, 0, 0]), { op: 'mirror', ...fields }), pattern);
  bad({ center: [1, 2] }, /edits\[0\]\.center.*\[1,2\].*array of three numbers/s);
  bad({ center: [0, 0, Infinity] }, /center/);
  bad({ center: [0, 0, 0], translation: [0, 0, 0] }, /translation.*left out when center is given/s);
  bad({ rotation: [0, 0, 0, 0] }, /rotation.*nonzero XYZW quaternion/s);
  bad({ rotation: [0, 1] }, /rotation.*XYZW quaternion of four numbers/s);
  bad({ clipping: 'yes' }, /clipping.*true or false/s);
  bad({ mirrorU: 1 }, /mirrorU.*true or false/s);
  bad({ clipping: true, bisect: true }, /clipping.*left out when bisect is true/s);
  bad({ mirrorGroups: true, bisect: true }, /mirrorGroups.*left out when bisect is true/s);
  bad({ flip: true }, /flip.*used with bisect: true/s);
});

// Two shells, a unit cube and a speck of a tenth of its size, apart so the grid keeps them as two pieces.
function cubeAndSpeck() {
  const big = unitBox();
  const positions = new Float32Array(big.positions.length * 2);
  positions.set(big.positions);
  for (let vertex = 0; vertex < big.vertexCount; vertex++) {
    positions[(big.vertexCount + vertex) * 3] = 1.25 + big.positions[vertex * 3] * 0.1;
    positions[(big.vertexCount + vertex) * 3 + 1] = big.positions[vertex * 3 + 1] * 0.1;
    positions[(big.vertexCount + vertex) * 3 + 2] = big.positions[vertex * 3 + 2] * 0.1;
  }
  const cornerVertices = new Uint32Array(big.cornerCount * 2);
  cornerVertices.set(big.cornerVertices);
  for (let corner = 0; corner < big.cornerCount; corner++) cornerVertices[big.cornerCount + corner] = big.cornerVertices[corner] + big.vertexCount;
  const faceOffsets = new Uint32Array(big.faceCount * 2 + 1);
  faceOffsets.set(big.faceOffsets);
  for (let face = 1; face <= big.faceCount; face++) faceOffsets[big.faceCount + face] = big.cornerCount + big.faceOffsets[face];
  return createMeshData({ positions, faceOffsets, cornerVertices });
}

test('removeDisconnected drops the speck, keeps the big cube as it is, and threshold decides the cut', () => {
  const both = cubeAndSpeck();
  const options = { mode: 'sharp', voxelSize: 0.05 };
  const everything = remeshWithFinish(both, options).mesh;
  assert.equal(faceParts(everything).partCount, 2, 'the plain remesh keeps both shells');
  const bigOnly = remeshWithFinish(both, { ...options, removeDisconnected: true }).mesh;
  assert.equal(faceParts(bigOnly).partCount, 1);
  const bigAlone = remeshWithFinish(unitBox(), options).mesh;
  assert.equal(bigOnly.vertexCount, bigAlone.vertexCount, 'the big cube keeps every vertex');
  assert.ok(everything.vertexCount > bigOnly.vertexCount);
  const lowThreshold = remeshWithFinish(both, { ...options, removeDisconnected: true, threshold: 0.001 }).mesh;
  assert.equal(lowThreshold.vertexCount, everything.vertexCount, 'a threshold below the speck share keeps the speck');
  const keepNone = remeshWithFinish(both, { ...options, removeDisconnected: true, threshold: 0 }).mesh;
  assert.equal(keepNone.vertexCount, everything.vertexCount, 'threshold 0 drops nothing');
});

test('removeDisconnected runs as a remesh edit and a stack node, and its errors name the value', () => {
  const both = cubeAndSpeck();
  const edit = { op: 'remesh', mode: 'sharp', voxelSize: 0.05, removeDisconnected: true };
  const applied = run(both, edit);
  assert.equal(faceParts(applied).partCount, 1);
  assert.equal(evaluateMeshStack(both, [edit]).mesh.vertexCount, applied.vertexCount);
  assert.throws(() => run(both, { ...edit, threshold: 2 }), /edits\[0\]\.threshold.*2/s);
  assert.throws(() => run(both, { ...edit, removeDisconnected: undefined, threshold: 0.5 }), /threshold.*left out unless removeDisconnected is true/s);
  assert.throws(() => run(both, { ...edit, removeDisconnected: 'yes' }), /removeDisconnected.*true or false/s);
  assert.throws(() => remeshWithFinish(both, { mode: 'sharp', voxelSize: 0.05, removeDisconnected: true, threshold: -1 }), /threshold/);
});

test('clipping a mesh that lies wholly on the far side says which way to turn', () => {
  const negative = moved(unitBox(), [-1.5, 0, 0]);
  assert.throws(() => run(negative, { op: 'mirror', clipping: true }), /clipping held every vertex on the x plane.*negative side.*Set flip to true/s);
  assert.deepEqual(uniqueCoordinates(run(negative, { op: 'mirror', clipping: true, flip: true }), 0), [-2, -1, 1, 2]);
});
