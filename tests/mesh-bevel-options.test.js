import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { box } from '../src/geometry.js';
import { createMeshData } from '../src/mesh-data.js';
import { lintMesh } from '../src/mesh-lint.js';
import { meshFromGeometry, cornerNormals } from '../src/mesh.js';
import { bevelEdges } from '../src/mesh-bevel.js';
import { bevelWithOptions } from '../src/mesh-bevel-options.js';
import { curveChords, curveProfileValue } from '../src/mesh-bevel-profile.js';
import { applyMeshEdits, evaluateMeshStack, normalizeMeshEdits, normalizeMeshStack } from '../src/mesh-recipe.js';

const cube = () => meshFromGeometry(box(0, 1));
const ALONG_Z = { along: [0, 0, 1] };

function digest(mesh) {
  const hash = createHash('sha256');
  for (const part of [mesh.positions, mesh.faceOffsets, mesh.cornerVertices]) hash.update(Buffer.from(part.buffer, part.byteOffset, part.byteLength));
  for (const domain of ['point', 'edge', 'face', 'corner']) {
    for (const [name, attribute] of Object.entries(mesh.attributes[domain] ?? {}).sort()) {
      hash.update(`${domain}:${name}:${attribute.size}`);
      hash.update(Buffer.from(attribute.data.buffer, attribute.data.byteOffset, attribute.data.byteLength));
    }
  }
  return hash.digest('hex').slice(0, 16);
}

function bevelFaceFlags(mesh, name = 'bevel') {
  const flags = new Uint8Array(mesh.faceCount);
  for (const tag of [`tag:${name}.strip`, `tag:${name}.corner`]) {
    const attribute = mesh.attributes.face[tag];
    if (attribute) for (let face = 0; face < mesh.faceCount; face++) flags[face] ||= attribute.data[face];
  }
  return flags;
}

function cornerNormalOf(mesh, corner) {
  return [...mesh.attributes.corner.normal.data.subarray(corner * 3, corner * 3 + 3)];
}

function faceNormalOf(mesh, face) {
  const [first, second, third] = [0, 1, 2].map(offset => mesh.cornerVertices[mesh.faceOffsets[face] + offset] * 3);
  const edgeA = [0, 1, 2].map(axis => mesh.positions[second + axis] - mesh.positions[first + axis]);
  const edgeB = [0, 1, 2].map(axis => mesh.positions[third + axis] - mesh.positions[second + axis]);
  const cross = [edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1], edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2], edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]];
  const length = Math.hypot(...cross);
  return cross.map(component => Math.round((component / length) * 1e6) / 1e6 + 0);
}

const isAxisAligned = normal => normal.every(component => component === 0 || Math.abs(component) === 1);

// Digests of the bevel as origin/main produced it, before the options existed.
const PINNED_DEFAULTS = [
  { rule: ALONG_Z, options: { width: 0.1 }, digest: '32ff18f4b412c0a4' },
  { rule: { all: true }, options: { width: 0.1, segments: 3 }, digest: '6f57655e1aa0aee2' },
  { rule: { angle: 30 }, options: { width: 0.12, segments: 4, profile: 0.7 }, digest: '4e19d0036298f6fd' },
  { rule: { all: true }, options: { width: 0.1, segments: 2, affect: 'vertices' }, digest: 'e8c46bb3b87ec50d' },
];

test('without the new options the bevel is byte for byte what it was', () => {
  for (const { rule, options, digest: expected } of PINNED_DEFAULTS) {
    assert.equal(digest(bevelWithOptions(cube(), rule, options).mesh), expected, JSON.stringify(options));
    assert.equal(digest(bevelEdges(cube(), rule, options).mesh), expected);
  }
});

test('hardenNormals keeps every original face flat up to the bevel and blends the new faces', () => {
  const options = { width: 0.1, segments: 3 };
  const plain = bevelWithOptions(cube(), ALONG_Z, options).mesh;
  const hardened = bevelWithOptions(cube(), ALONG_Z, { ...options, hardenNormals: true }).mesh;
  const isBevel = bevelFaceFlags(hardened);
  assert.equal(plain.attributes.corner.normal, undefined);
  const smoothed = cornerNormals(plain, { sharpAngle: Math.PI / 3 });
  let tiltedOriginalCorners = 0;
  let originalCorners = 0;
  for (let face = 0; face < hardened.faceCount; face++) {
    for (let corner = hardened.faceOffsets[face]; corner < hardened.faceOffsets[face + 1]; corner++) {
      if (isBevel[face]) continue;
      originalCorners++;
      assert.deepEqual(cornerNormalOf(hardened, corner).map(component => Math.round(component * 1e6) / 1e6 + 0), faceNormalOf(hardened, face), `original face ${face} corner ${corner} is its own face normal`);
      const group = smoothed.groupOfCorner[corner] * 3;
      const smooth = [...smoothed.groupNormals.subarray(group, group + 3)];
      if (!isAxisAligned(smooth.map(component => Math.abs(component) < 1e-6 ? 0 : component))) tiltedOriginalCorners++;
    }
  }
  assert.equal(originalCorners, 48, 'the six old faces, with the extra corners the bevel gave them');
  assert.ok(tiltedOriginalCorners > 0, 'the default smoothing tilts some original corners');
  // A strip face next to the cube face: its two boundary corners take that face's normal, its two inner corners a blend at 30 degrees.
  let blended = 0;
  for (let face = 0; face < hardened.faceCount; face++) {
    if (!isBevel[face]) continue;
    for (let corner = hardened.faceOffsets[face]; corner < hardened.faceOffsets[face + 1]; corner++) {
      const normal = cornerNormalOf(hardened, corner);
      assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-6, 'unit length');
      assert.ok(Math.abs(normal[2]) < 1e-6, 'a bevel along z has no z component');
      if (!isAxisAligned(normal)) {
        blended++;
        assert.ok(Math.abs(normal[0] * normal[1]) > 0.1, 'tilts toward the outside of the corner');
      }
    }
  }
  assert.ok(blended > 0, 'the inner ring of the bevel is blended, not flat');
});

test('with one segment the chamfer corners take the normals of the faces they meet', () => {
  const hardened = bevelWithOptions(cube(), { edges: [[0, 1]] }, { width: 0.1, hardenNormals: true }).mesh;
  const isBevel = bevelFaceFlags(hardened);
  const stripFace = isBevel.indexOf(1);
  const normals = [];
  for (let corner = hardened.faceOffsets[stripFace]; corner < hardened.faceOffsets[stripFace + 1]; corner++) normals.push(cornerNormalOf(hardened, corner));
  assert.equal(normals.length, 4);
  assert.ok(normals.every(isAxisAligned), 'each chamfer corner copies an axis aligned face normal');
  assert.equal(new Set(normals.map(normal => normal.join())).size, 2, 'two different faces meet the chamfer');
});

test('faceStrength marks the old faces strong and the new faces weak, and weighted_normal reads it', () => {
  const strengthened = bevelWithOptions(cube(), ALONG_Z, { width: 0.1, segments: 3, faceStrength: true }).mesh;
  const isBevel = bevelFaceFlags(strengthened);
  const strength = strengthened.attributes.face.face_strength.data;
  const strong = [...strength].filter(value => value === 2).length;
  const weak = [...strength].filter(value => value === 0).length;
  assert.equal(weak, isBevel.reduce((sum, flag) => sum + flag, 0));
  assert.equal(weak, 12);
  assert.equal(strong, 6);
  assert.equal(bevelWithOptions(cube(), ALONG_Z, { width: 0.1, segments: 3 }).mesh.attributes.face.face_strength, undefined);

  const shaded = (extra) => applyMeshEdits(cube(), [
    { op: 'bevel', edges: ALONG_Z, width: 0.1, segments: 3, ...extra },
    { op: 'weighted_normal', angle: 60, faceInfluence: true },
  ]).mesh;
  const flatCorners = mesh => {
    const flags = bevelFaceFlags(mesh, 'bevel-1');
    let flat = 0;
    for (let face = 0; face < mesh.faceCount; face++) {
      if (flags[face]) continue;
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) if (isAxisAligned(cornerNormalOf(mesh, corner))) flat++;
    }
    return flat;
  };
  assert.equal(flatCorners(shaded({ faceStrength: true })), 48, 'every original corner keeps its flat normal');
  assert.ok(flatCorners(shaded({})) < 48, 'without strengths the weighted normals tilt the original corners');
});

test('material points exactly the new faces at the slot and leaves the others alone', () => {
  const prepared = applyMeshEdits(cube(), [{ op: 'tag', select: { all: true }, name: 'solid' }, { op: 'material_slot', select: { tag: 'solid' }, slot: 3 }]).mesh;
  const result = bevelWithOptions(prepared, { all: true }, { width: 0.1, segments: 2, material: 5 }).mesh;
  const isBevel = bevelFaceFlags(result);
  const slots = result.attributes.face.material_slot.data;
  let bevelCount = 0;
  for (let face = 0; face < result.faceCount; face++) {
    if (isBevel[face]) bevelCount++;
    assert.equal(slots[face], isBevel[face] ? 5 : 3, `face ${face}`);
  }
  assert.equal(bevelCount, 12 * 2 + 8 * 3, 'strips plus corner patches');
  assert.equal(result.faceCount - bevelCount, 6);
  const fresh = bevelWithOptions(cube(), ALONG_Z, { width: 0.1, material: 1 }).mesh;
  assert.equal([...fresh.attributes.face.material_slot.data].filter(slot => slot === 1).length, 4);
});

function ringPoints(mesh) {
  const points = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const [x, y, z] = mesh.positions.subarray(vertex * 3, vertex * 3 + 3);
    if (z > 0.49 && x > 0.39 && y > 0.39) points.push([x, y]);
  }
  return points.sort((first, second) => first[0] - second[0] || first[1] - second[1]);
}

test('a straight line profile is the chamfer, vertex for vertex', () => {
  for (const segments of [1, 3, 4]) {
    for (const rule of [ALONG_Z, { all: true }]) {
      const line = bevelWithOptions(cube(), rule, { width: 0.1, segments, profile: [[0, 1], [1, 0]] }).mesh;
      const chamfer = bevelEdges(cube(), rule, { width: 0.1, segments, profile: 0.25 }).mesh;
      assert.equal(line.vertexCount, chamfer.vertexCount);
      assert.deepEqual([...line.faceOffsets], [...chamfer.faceOffsets]);
      assert.deepEqual([...line.cornerVertices], [...chamfer.cornerVertices]);
      for (let index = 0; index < line.positions.length; index++) assert.ok(Math.abs(line.positions[index] - chamfer.positions[index]) < 1e-6, `segments ${segments} position ${index}`);
    }
  }
  assert.equal(curveProfileValue([[0, 1], [1, 0]]), 0.25);
});

test('a two step profile puts the ring points where the curve says', () => {
  // The square profile through the corner: the middle ring point sits on the original edge, which stays sharp.
  const square = bevelWithOptions(cube(), ALONG_Z, { width: 0.1, segments: 2, profile: [[0, 1], [1, 1], [1, 0]] }).mesh;
  const squarePoints = ringPoints(square);
  assert.equal(squarePoints.length, 3);
  assert.ok(squarePoints.some(([x, y]) => Math.abs(x - 0.5) < 1e-6 && Math.abs(y - 0.5) < 1e-6), 'the middle point is the corner');
  // An uneven curve: halfway along its length is 0.309 into the second leg, at (0.2764, 0.3618).
  const uneven = bevelWithOptions(cube(), ALONG_Z, { width: 0.1, segments: 2, profile: [[0, 1], [0, 0.5], [1, 0]] }).mesh;
  const middle = ringPoints(uneven).find(([x, y]) => x > 0.41 && x < 0.49 && y > 0.41 && y < 0.49);
  assert.ok(Math.abs(middle[0] - 0.43618) < 1e-4 && Math.abs(middle[1] - 0.42764) < 1e-4, `got ${middle}`);
  // Four steps along a staircase land on its corners and the middle of its riser.
  const stairs = ringPoints(bevelWithOptions(cube(), ALONG_Z, { width: 0.1, segments: 4, profile: [[0, 1], [0.5, 1], [0.5, 0], [1, 0]] }).mesh);
  const expected = [[0.4, 0.45], [0.4, 0.5], [0.45, 0.45], [0.5, 0.4], [0.5, 0.45]];
  assert.equal(stairs.length, expected.length);
  stairs.forEach((point, index) => assert.ok(Math.abs(point[0] - expected[index][0]) < 1e-6 && Math.abs(point[1] - expected[index][1]) < 1e-6, `point ${index}: ${point}`));
});

test('curve samples are evenly spaced along the curve and end on its ends', () => {
  const { xValues, yValues } = curveChords([[0, 1], [0.5, 1], [0.5, 0], [1, 0]], 4);
  assert.deepEqual([...xValues], [0, 0.5, 0.5, 0.5, 1]);
  assert.deepEqual([...yValues], [1, 1, 0.5, 0, 0]);
});

test('the options also work as an edit and as a stack node', () => {
  const options = { op: 'bevel', edges: ALONG_Z, width: 0.1, segments: 3, hardenNormals: true, faceStrength: true, material: 2, profile: [[0, 1], [0.5, 0.8], [1, 0]] };
  const edited = applyMeshEdits(cube(), [options]);
  assert.equal(edited.results[0].profile, curveProfileValue([[0, 1], [0.5, 0.8], [1, 0]]));
  const stacked = evaluateMeshStack(cube(), [options]).mesh;
  assert.deepEqual([...stacked.positions], [...edited.mesh.positions]);
  assert.deepEqual([...stacked.attributes.corner.normal.data], [...edited.mesh.attributes.corner.normal.data]);
  assert.deepEqual([...stacked.attributes.face.face_strength.data], [...edited.mesh.attributes.face.face_strength.data]);
  assert.deepEqual([...stacked.attributes.face.material_slot.data], [...edited.mesh.attributes.face.material_slot.data]);
  assert.ok(edited.mesh.attributes.corner.normal && edited.mesh.attributes.face.face_strength && edited.mesh.attributes.face.material_slot);
});

test('bad input errors name the value and what to pass', () => {
  const bevel = extra => () => normalizeMeshEdits([{ op: 'bevel', edges: ALONG_Z, width: 0.1, ...extra }]);
  const tooMany = Array.from({ length: 33 }, (_, index) => [index / 32, 1 - index / 32]);
  assert.throws(bevel({ profile: [[0, 1], [0.6, 0.2], [0.4, 0.5], [1, 0]] }), /edits\[0\]\.profile: got \[\[0,1\],\[0\.6,0\.2\].*point 2 goes back/);
  assert.throws(bevel({ profile: [[0, 1], [1.5, 0.5], [1, 0]] }), /profile: got .*1\.5.*each coordinate from 0 to 1/);
  assert.throws(bevel({ profile: tooMany }), /profile: got .*expected a list of 2 to 32 points/);
  assert.throws(bevel({ profile: [[0, 1]] }), /profile: got \[\[0,1\]\].*2 to 32 points/);
  assert.throws(bevel({ profile: [[0, 0.9], [1, 0]] }), /starting at \[0, 1\]/);
  assert.throws(bevel({ profile: [[0, 1], [1, 0.1]] }), /ending at \[1, 0\]/);
  assert.throws(bevel({ profile: 'round' }), /profile: got "round"; expected a number from 0 to 1.*or a list of 2 to 32 points/);
  assert.throws(bevel({ profile: 1.5 }), /profile: got 1\.5; expected a number from 0 to 1.*or a list/);
  assert.throws(bevel({ material: 16 }), /material: got 16; expected a whole number from 0 to 15/);
  assert.throws(bevel({ hardenNormals: 'yes' }), /hardenNormals: got "yes"; expected true or false/);
  assert.throws(() => bevelEdges(cube(), ALONG_Z, { width: 0.1, profile: tooMany }), /bevelEdges profile: got .*expected a list of 2 to 32 points/);
  assert.doesNotThrow(bevel({ profile: 0.3 }));
  assert.throws(() => normalizeMeshStack([{ op: 'bevel', edges: ALONG_Z, width: 0.1, profile: 'round' }]), /^TypeError: stack\[0\]\.profile: got "round"/);
  assert.equal(normalizeMeshEdits([{ op: 'bevel', edges: ALONG_Z, width: 0.1 }])[0].hardenNormals, undefined);
});

test('vertex bevels take the options too', () => {
  const result = bevelWithOptions(cube(), { all: true }, { width: 0.1, segments: 2, affect: 'vertices', hardenNormals: true, faceStrength: true, material: 1 }).mesh;
  assert.ok(result.attributes.corner.normal);
  assert.equal(result.attributes.corner.normal.data.length, result.cornerCount * 3);
});

test('faceStrength keeps the strengths a mesh already has on its old faces and writes 0 on the new ones', () => {
  const base = cube();
  const marked = createMeshData({
    positions: base.positions, faceOffsets: base.faceOffsets, cornerVertices: base.cornerVertices, edgeVertices: base.edgeVertices, cornerEdges: base.cornerEdges,
    attributes: { ...base.attributes, face: { ...base.attributes.face, face_strength: { data: new Uint8Array(base.faceCount).fill(1), size: 1 } } },
  });
  const result = bevelWithOptions(marked, ALONG_Z, { width: 0.1, segments: 3, faceStrength: true }).mesh;
  const isBevel = bevelFaceFlags(result);
  const strength = result.attributes.face.face_strength.data;
  for (let face = 0; face < result.faceCount; face++) assert.equal(strength[face], isBevel[face] ? 0 : 1, `face ${face}`);
  assert.equal(isBevel.reduce((sum, flag) => sum + flag, 0), 12);
});

test('a later bevel on a mesh with a corner normal attribute leaves no zero-length normals', () => {
  const edits = [{ op: 'weighted_normal', angle: 60 }, { op: 'bevel', name: 'later', edges: { along: [1, 0, 0] }, width: 0.05, segments: 2 }];
  const { mesh } = applyMeshEdits(cube(), edits);
  const data = mesh.attributes.corner.normal.data;
  assert.equal(data.length, mesh.cornerCount * 3);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    assert.ok(Math.abs(Math.hypot(data[corner * 3], data[corner * 3 + 1], data[corner * 3 + 2]) - 1) < 1e-4, `corner ${corner} has a unit normal`);
  }
  const hardenedFirst = applyMeshEdits(cube(), [{ op: 'bevel', name: 'first', edges: ALONG_Z, width: 0.1, segments: 2, hardenNormals: true }, { op: 'bevel', name: 'second', edges: { along: [1, 0, 0] }, width: 0.04 }]).mesh;
  const hardened = hardenedFirst.attributes.corner.normal.data;
  for (let corner = 0; corner < hardenedFirst.cornerCount; corner++) assert.ok(Math.hypot(hardened[corner * 3], hardened[corner * 3 + 1], hardened[corner * 3 + 2]) > 0.99, `corner ${corner}`);
});

test('a curve that dips inside the chamfer line still gives a clean three edge corner', () => {
  const corner = { edges: [[0, 1], [0, 2], [0, 4]] };
  const curve = [[0, 1], [0.3, 0.6], [0.7, 0.3], [1, 0]];
  const mesh = bevelWithOptions(cube(), corner, { width: 0.2, segments: 4, profile: curve }).mesh;
  const kinds = lintMesh(mesh, { geometry: true, collect: true }).problems.map(problem => problem.kind);
  assert.ok(!kinds.includes('self-intersection'), kinds.join());
  assert.ok(!kinds.includes('non-planar-quad'), kinds.join());
});
