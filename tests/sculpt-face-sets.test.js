import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  createMeshData, deriveEdges, applyMeshEdits, sculptFilterMesh,
  faceSetsFromLooseParts, faceSetsFromMaterials, faceSetsFromSeams, faceSetsFromNormals, faceSetsFromSharpEdges, faceSetFromSelection,
  expandFaceSet, shrinkFaceSet, mergeFaceSets, clearFaceSets, renameFaceSet, summarizeFaceSets,
  maskFromFaceSet, withFaceSetMask, visibleFacesFromFaceSets, faceSetBoundaryEdges, FACE_SET_ATTRIBUTE,
} from '../src/mesh.js';
import { decimateMesh } from '../src/mesh-decimate.js';
import { MAX_FACE_SET_FACES } from '../src/sculpt-face-sets.js';

// Face sets from loose parts, materials, seams, normals and selections, then grown, shrunk and used as masks (#3901).

const BOX_FACES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];

function buildMesh({ positions, faces, point = {}, face = {}, corner = {}, edge }) {
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((entry, index) => { faceOffsets[index + 1] = faceOffsets[index] + entry.length; });
  const cornerVertices = new Uint32Array(faces.flat());
  const attributes = { point, face, corner };
  if (!edge) return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices, attributes });
  const derived = deriveEdges(positions.length / 3, faceOffsets, cornerVertices);
  const marks = new Float32Array(derived.edgeCount);
  for (let index = 0; index < derived.edgeCount; index++) marks[index] = edge(derived.edgeVertices[index * 2], derived.edgeVertices[index * 2 + 1]) ? 1 : 0;
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices, edgeVertices: derived.edgeVertices, cornerEdges: derived.cornerEdges, attributes: { ...attributes, edge: { [edge.attribute ?? 'seam']: { data: marks, size: 1 } } } });
}

function cubePositions(origin = 0) {
  const positions = [];
  for (let index = 0; index < 8; index++) positions.push((index & 1) + origin, (index >> 1) & 1, (index >> 2) & 1);
  return positions;
}

const cube = (extra = {}) => buildMesh({ positions: cubePositions(), faces: BOX_FACES, ...extra });

function twoCubes() {
  return buildMesh({ positions: [...cubePositions(0), ...cubePositions(5)], faces: [...BOX_FACES, ...BOX_FACES.map(face => face.map(vertex => vertex + 8))] });
}

// A flat grid of size x size quads in the XY plane, with open borders.
function gridMesh(size, extra = {}) {
  const positions = [];
  for (let row = 0; row <= size; row++) for (let column = 0; column <= size; column++) positions.push(column, row, 0);
  const faces = [];
  for (let row = 0; row < size; row++) for (let column = 0; column < size; column++) {
    const base = row * (size + 1) + column;
    faces.push([base, base + 1, base + size + 2, base + size + 1]);
  }
  return buildMesh({ positions, faces, ...extra });
}

// A closed sphere: triangle caps and quad rings. `ringOf` maps a vertex to its ring row (0 for the north pole).
function sphereMesh(columns, rows, { edge, corner } = {}) {
  const positions = [0, 0, 1];
  for (let row = 1; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const polar = Math.PI * row / rows;
      const azimuth = 2 * Math.PI * column / columns;
      positions.push(Math.sin(polar) * Math.cos(azimuth), Math.sin(polar) * Math.sin(azimuth), Math.cos(polar));
    }
  }
  positions.push(0, 0, -1);
  const ring = (row, column) => 1 + (row - 1) * columns + (column % columns);
  const bottom = positions.length / 3 - 1;
  const faces = [];
  const unwrapped = [];
  const pushFace = (vertices, columnsOfCorners) => {
    faces.push(vertices);
    unwrapped.push(columnsOfCorners);
  };
  for (let column = 0; column < columns; column++) pushFace([0, ring(1, column), ring(1, column + 1)], [column + 0.5, column, column + 1]);
  for (let row = 1; row < rows - 1; row++) {
    for (let column = 0; column < columns; column++) pushFace([ring(row, column), ring(row + 1, column), ring(row + 1, column + 1), ring(row, column + 1)], [column, column, column + 1, column + 1]);
  }
  for (let column = 0; column < columns; column++) pushFace([bottom, ring(rows - 1, column + 1), ring(rows - 1, column)], [column + 0.5, column + 1, column]);
  const uv = new Float32Array(faces.flat().length * 2);
  let corners = 0;
  unwrapped.forEach(entry => entry.forEach(columnValue => { uv[corners * 2] = columnValue / columns; corners++; }));
  return buildMesh({ positions, faces, ...(edge ? { edge } : {}), ...(corner ? { corner: { uv: { data: uv, size: 2 } } } : {}) });
}

const faceSetIds = mesh => [...mesh.attributes.face[FACE_SET_ATTRIBUTE].data];
const hashOf = mesh => createHash('sha256').update(Buffer.from(mesh.attributes.face[FACE_SET_ATTRIBUTE].data.buffer)).digest('hex');

test('two separate cubes give two sets with the ids ordered by lowest face index', () => {
  const { mesh, summary } = faceSetsFromLooseParts(twoCubes());
  assert.deepEqual(faceSetIds(mesh), [1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2]);
  assert.equal(summary.setCount, 2);
  assert.deepEqual(summary.sets.map(set => set.faces), [6, 6]);
  assert.equal(summary.unassigned, 0);
});

test('face order changes which id a part gets but never which faces go together', () => {
  const original = twoCubes();
  const order = [6, 0, 7, 1, 8, 2, 9, 3, 10, 4, 11, 5];
  const faces = order.map(index => [...original.cornerVertices.subarray(original.faceOffsets[index], original.faceOffsets[index + 1])]);
  const shuffled = buildMesh({ positions: [...original.positions], faces });
  const ids = faceSetIds(faceSetsFromLooseParts(shuffled).mesh);
  assert.deepEqual(ids, order.map(index => (index >= 6 ? 1 : 2)));
});

test('a cube by normals gives six sets at 30 degrees and one at 100', () => {
  const six = faceSetsFromNormals(cube(), { angle: 30 });
  assert.deepEqual(faceSetIds(six.mesh), [1, 2, 3, 4, 5, 6]);
  const one = faceSetsFromNormals(cube(), { angle: 100 });
  assert.deepEqual(faceSetIds(one.mesh), [1, 1, 1, 1, 1, 1]);
  assert.equal(faceSetsFromNormals(cube()).summary.setCount, 6, 'the default angle is 30');
  assert.equal(faceSetsFromNormals(cube(), { angle: 90 }).summary.setCount, 1, 'a right angle joins at exactly 90');
});

test('a flat grid with one bent row splits where the angle passes the threshold', () => {
  const positions = [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0, 0, 2, 1, 1, 2, 1, 2, 2, 1];
  const strip = buildMesh({ positions, faces: [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]] });
  assert.equal(faceSetsFromNormals(strip, { angle: 20 }).summary.setCount, 2);
  assert.equal(faceSetsFromNormals(strip, { angle: 60 }).summary.setCount, 1);
});

test('a sphere with a UV seam stays one set, and seam marks around the equator split it in two', () => {
  const seamed = sphereMesh(8, 4, { corner: true });
  assert.equal(faceSetsFromSeams(seamed).summary.setCount, 1, 'a cut from pole to pole leaves the sphere in one piece');
  const equator = sphereMesh(8, 4, { edge: Object.assign((first, second) => first >= 9 && first <= 16 && second >= 9 && second <= 16, { attribute: 'seam' }) });
  const { mesh, summary } = faceSetsFromSeams(equator);
  assert.equal(summary.setCount, 2);
  assert.deepEqual(summary.sets.map(set => set.faces), [16, 16]);
  assert.equal(mesh.attributes.face[FACE_SET_ATTRIBUTE].data[0], 1);
});

test('UV islands split faces where the corner UVs break and join them where they match', () => {
  const positions = [];
  for (let column = 0; column <= 4; column++) positions.push(column, 0, 0, column, 1, 0);
  const faces = [0, 1, 2, 3].map(column => [column * 2, column * 2 + 2, column * 2 + 3, column * 2 + 1]);
  const uv = [];
  faces.forEach((_, column) => {
    const shift = column >= 2 ? 10 : 0;
    uv.push(column + shift, 0, column + 1 + shift, 0, column + 1 + shift, 1, column + shift, 1);
  });
  const strip = buildMesh({ positions, faces, corner: { uv: { data: Float32Array.from(uv), size: 2 } } });
  assert.deepEqual(faceSetIds(faceSetsFromSeams(strip).mesh), [1, 1, 2, 2]);
});

test('faceSetsFromSeams explains what to add when the mesh has neither UVs nor seam marks', () => {
  assert.throws(() => faceSetsFromSeams(cube()), /no UVs .* no seam marks .*Add UVs or mark seam edges/s);
});

test('one set per material slot, numbered by first use, with names', () => {
  const slots = cube({ face: { material_slot: { data: Uint8Array.from([2, 2, 0, 0, 5, 0]), size: 1 } } });
  const { mesh, names, summary } = faceSetsFromMaterials(slots);
  assert.deepEqual(faceSetIds(mesh), [1, 1, 2, 2, 3, 2]);
  assert.deepEqual(names, { 1: 'material slot 2', 2: 'material slot 0', 3: 'material slot 5' });
  assert.deepEqual(summary.sets.map(set => set.faces), [2, 3, 1]);
  assert.equal(faceSetsFromMaterials(cube()).summary.setCount, 1, 'no slot attribute means every face is in slot 0');
});

test('sharp marks bound the sets, and an angle can stand in for marks', () => {
  const marked = sphereMesh(8, 4, { edge: Object.assign((first, second) => first >= 9 && first <= 16 && second >= 9 && second <= 16, { attribute: 'sharp' }) });
  assert.equal(faceSetsFromSharpEdges(marked).summary.setCount, 2);
  assert.equal(faceSetsFromSharpEdges(cube(), { angle: 30 }).summary.setCount, 6);
  assert.throws(() => faceSetsFromSharpEdges(cube()), /no sharp marks .*pass \{ angle \}/s);
});

test('a selection rule makes a set, takes faces from older sets, and names it', () => {
  const grid = gridMesh(4);
  const first = faceSetFromSelection(grid, { faces: [0, 1, 2] }, { name: 'strip' });
  assert.equal(first.id, 1);
  assert.deepEqual(first.names, { 1: 'strip' });
  const second = faceSetFromSelection(first.mesh, { faces: [2, 3] }, { names: first.names });
  assert.equal(second.id, 2);
  assert.deepEqual(faceSetIds(second.mesh).slice(0, 5), [1, 1, 2, 2, 0]);
  assert.equal(second.summary.unassigned, 12);
  const chosen = faceSetFromSelection(grid, { normal: [0, 0, 1], maxAngle: 5 }, { id: 7 });
  assert.equal(chosen.id, 7);
  assert.equal(chosen.summary.sets[0].faces, 16);
  assert.throws(() => faceSetFromSelection(grid, { inside: { min: [50, 50, 50], max: [60, 60, 60] } }), /matched no faces/);
  assert.throws(() => faceSetFromSelection(grid, { faces: [0] }, { id: 0 }), /id must be a whole number from 1/);
});

test('expanding by one ring adds exactly the faces that share an edge, and shrinking undoes it on an inner region', () => {
  const grid = gridMesh(7);
  const centre = 3 * 7 + 3;
  const seeded = faceSetFromSelection(grid, { faces: [centre] }).mesh;
  const expanded = expandFaceSet(seeded, 1, 1).mesh;
  const members = faceSetIds(expanded).flatMap((id, face) => (id === 1 ? [face] : []));
  assert.deepEqual(members, [centre - 7, centre - 1, centre, centre + 1, centre + 7]);
  assert.deepEqual(faceSetIds(shrinkFaceSet(expanded, 1, 1).mesh), faceSetIds(seeded));
  const twice = expandFaceSet(seeded, 1, 2).mesh;
  assert.deepEqual(faceSetIds(shrinkFaceSet(twice, 1, 2).mesh), faceSetIds(seeded));
});

test('expanding stops at the mesh border and never wraps', () => {
  const grid = gridMesh(5);
  const corner = faceSetFromSelection(grid, { faces: [0] }).mesh;
  assert.equal(expandFaceSet(corner, 1, 1).summary.sets[0].faces, 3);
  assert.equal(expandFaceSet(corner, 1, 30).summary.sets[0].faces, 25);
  assert.equal(shrinkFaceSet(expandFaceSet(corner, 1, 30).mesh, 1, 1).summary.sets[0].faces, 9, 'shrink peels the open border too');
});

test('expanding takes faces from a neighbouring set and shrinking leaves them unassigned', () => {
  const strip = gridMesh(4);
  const two = faceSetFromSelection(faceSetFromSelection(strip, { faces: [0, 1] }).mesh, { faces: [2, 3] }).mesh;
  assert.deepEqual(faceSetIds(expandFaceSet(two, 1, 1).mesh).slice(0, 4), [1, 1, 1, 2]);
  assert.equal(shrinkFaceSet(two, 2, 3).summary.setCount, 1, 'a set shrunk away is gone');
});

test('merge, clear and rename edit the ids and the names record', () => {
  const sets = faceSetsFromNormals(cube());
  const merged = mergeFaceSets(sets.mesh, [3, 5], { names: { 3: 'side', 5: 'other' } });
  assert.deepEqual(faceSetIds(merged.mesh), [1, 2, 3, 4, 3, 6]);
  assert.deepEqual(merged.names, { 3: 'side' });
  assert.deepEqual(faceSetIds(mergeFaceSets(sets.mesh, [3, 5], { into: 5 }).mesh), [1, 2, 5, 4, 5, 6]);
  const partlyCleared = clearFaceSets(sets.mesh, [1, 2]);
  assert.deepEqual(faceSetIds(partlyCleared.mesh), [0, 0, 3, 4, 5, 6]);
  assert.equal(partlyCleared.summary.unassigned, 2);
  const cleared = clearFaceSets(sets.mesh);
  assert.equal(cleared.mesh.attributes.face[FACE_SET_ATTRIBUTE], undefined);
  assert.equal(cleared.summary.setCount, 0);
  const renamed = renameFaceSet(sets.mesh, 2, 'left arm', { names: { 2: 'old', 9: 'gone' } });
  assert.deepEqual(renamed.names, { 2: 'left arm' });
  assert.equal(renamed.summary.sets[1].name, 'left arm');
  assert.equal(renamed.mesh, sets.mesh);
});

test('a mask from a set limits a smooth filter to that set and leaves every other vertex identical', () => {
  const base = sphereMesh(12, 8);
  const bumpy = buildMesh({
    positions: Array.from(base.positions, (value, index) => value * (1 + 0.1 * Math.sin(index * 1.7))),
    faces: Array.from({ length: base.faceCount }, (_, face) => [...base.cornerVertices.subarray(base.faceOffsets[face], base.faceOffsets[face + 1])]),
  });
  const north = faceSetFromSelection(bumpy, { inside: { min: [-2, -2, 0.2], max: [2, 2, 2] } }).mesh;
  const limited = withFaceSetMask(north, 1);
  const result = sculptFilterMesh(limited, { filter: 'smooth', strength: 1, iterations: 3 }).mesh;
  const inSet = new Set();
  const ids = north.attributes.face[FACE_SET_ATTRIBUTE].data;
  for (let face = 0; face < north.faceCount; face++) {
    if (ids[face] === 1) for (let corner = north.faceOffsets[face]; corner < north.faceOffsets[face + 1]; corner++) inSet.add(north.cornerVertices[corner]);
  }
  let moved = 0;
  for (let vertex = 0; vertex < north.vertexCount; vertex++) {
    const before = Buffer.from(north.positions.buffer, north.positions.byteOffset + vertex * 12, 12);
    const after = Buffer.from(result.positions.buffer, result.positions.byteOffset + vertex * 12, 12);
    if (inSet.has(vertex)) moved += before.equals(after) ? 0 : 1;
    else assert.ok(before.equals(after), `vertex ${vertex} outside the set must not move`);
  }
  assert.ok(moved > 0, 'vertices inside the set move');
  assert.ok(inSet.size < north.vertexCount);
});

test('mask values: set free, rest held, invert swaps them, feather makes in-between values', () => {
  const grid = gridMesh(4);
  const set = faceSetFromSelection(grid, { faces: [5] }).mesh;
  const mask = maskFromFaceSet(set, 1);
  assert.equal(mask.constructor, Float32Array);
  assert.equal(mask.length, set.vertexCount);
  assert.deepEqual([...mask].filter(value => value === 0).length, 4);
  assert.deepEqual([...mask].filter(value => value === 1).length, set.vertexCount - 4);
  assert.deepEqual([...maskFromFaceSet(set, 1, { invert: true })], [...mask].map(value => 1 - value));
  const soft = maskFromFaceSet(set, 1, { feather: 2 });
  assert.ok([...soft].some(value => value > 0 && value < 1));
  assert.ok([...soft].every(value => value >= 0 && value <= 1));
  assert.deepEqual([...soft], [...maskFromFaceSet(set, 1, { feather: 2 })]);
});

test('hide and show give the visible faces and a byte per face', () => {
  const sets = faceSetsFromNormals(cube()).mesh;
  const hidden = visibleFacesFromFaceSets(sets, { hide: [2, 3] });
  assert.deepEqual([...hidden.visibleFaces], [0, 3, 4, 5]);
  assert.deepEqual([...hidden.visible], [1, 0, 0, 1, 1, 1]);
  assert.equal(hidden.hiddenCount, 2);
  assert.deepEqual([...visibleFacesFromFaceSets(sets, { show: [2] }).visibleFaces], [1]);
  const partial = faceSetFromSelection(cube(), { faces: [0] }).mesh;
  assert.deepEqual([...visibleFacesFromFaceSets(partial, { hide: [0] }).visibleFaces], [0], 'id 0 hides the faces that are in no set');
});

test('boundary edges separate different sets, and an id keeps one outline', () => {
  const top = faceSetFromSelection(cube(), { faces: [3] }).mesh;
  assert.equal(faceSetBoundaryEdges(top).length, 4);
  const sets = faceSetsFromNormals(cube()).mesh;
  assert.equal(faceSetBoundaryEdges(sets).length, 12);
  assert.equal(faceSetBoundaryEdges(sets, { id: 1 }).length, 4);
  assert.equal(faceSetBoundaryEdges(faceSetsFromLooseParts(cube()).mesh).length, 0);
  const edges = faceSetBoundaryEdges(sets);
  assert.deepEqual([...edges], [...edges].sort((first, second) => first - second));
});

test('every error names the problem and what to pass', () => {
  const sets = faceSetsFromNormals(cube()).mesh;
  assert.throws(() => expandFaceSet(sets, 9, 1), /face set 9 does not exist\. Known ids: 1 \(1 faces\), 2 \(1 faces\)/);
  assert.throws(() => expandFaceSet(cube(), 1, 1), /Known ids: none yet; create sets first/);
  assert.throws(() => shrinkFaceSet(sets, 1.5, 1), /whole number of 1 or more/);
  assert.throws(() => expandFaceSet(sets, 1, 0), /steps must be a whole number from 1 to 64; got 0/);
  assert.throws(() => expandFaceSet(sets, 1, 65), /steps must be a whole number from 1 to 64; got 65/);
  assert.throws(() => faceSetsFromNormals(cube(), { angle: -1 }), /angle is degrees from 0 to 180/);
  assert.throws(() => faceSetsFromNormals(cube(), { angle: 181 }), /angle is degrees from 0 to 180/);
  assert.throws(() => faceSetsFromNormals(cube(), { angle: Number.NaN }), /angle is degrees from 0 to 180/);
  assert.throws(() => maskFromFaceSet(sets, 1, { feather: 17 }), /feather must be a whole number from 0 to 16; got 17/);
  assert.throws(() => maskFromFaceSet(sets, 1, { invert: 'yes' }), /invert must be true or false/);
  assert.throws(() => mergeFaceSets(sets, [1]), /at least two face set ids/);
  assert.throws(() => mergeFaceSets(sets, [1, 2], { into: 4 }), /into must be one of the merged ids 1, 2/);
  assert.throws(() => mergeFaceSets(sets, [1, 8]), /face set 8 does not exist/);
  assert.throws(() => clearFaceSets(sets, []), /array of face set ids to clear/);
  assert.throws(() => renameFaceSet(sets, 1, ''), /name must be 1 to 64 characters/);
  assert.throws(() => renameFaceSet(sets, 1, 'x'.repeat(65)), /name must be 1 to 64 characters/);
  assert.throws(() => visibleFacesFromFaceSets(sets, {}), /exactly one of \{ hide: \[ids\] \} or \{ show: \[ids\] \}/);
  assert.throws(() => visibleFacesFromFaceSets(sets, { hide: [1], show: [2] }), /exactly one of/);
  assert.throws(() => visibleFacesFromFaceSets(sets, { hide: 1 }), /hide must be an array/);
  assert.throws(() => visibleFacesFromFaceSets(sets, { hide: [1], extra: 1 }), /unknown option extra/);
  assert.throws(() => faceSetsFromNormals(null), /pass a polygon mesh/);
  assert.throws(() => faceSetsFromLooseParts(cube(), { names: [] }), /names must be an object/);
});

test('a mesh past the face cap is refused before any work', () => {
  const huge = { faceCount: MAX_FACE_SET_FACES + 1, attributes: {} };
  assert.throws(() => faceSetsFromNormals(huge), new RegExp(`has ${MAX_FACE_SET_FACES + 1} faces; at most ${MAX_FACE_SET_FACES} are supported`));
  assert.throws(() => expandFaceSet(huge, 1, 1), /at most 1000000 are supported/);
});

test('the same mesh gives the same bytes twice and the input is never changed', () => {
  const source = sphereMesh(10, 6);
  const before = Buffer.from(source.positions.buffer).toString('hex');
  const first = faceSetsFromNormals(source, { angle: 40 }).mesh;
  const second = faceSetsFromNormals(source, { angle: 40 }).mesh;
  assert.equal(hashOf(first), hashOf(second));
  assert.equal(Buffer.from(source.positions.buffer).toString('hex'), before);
  assert.equal(source.attributes.face[FACE_SET_ATTRIBUTE], undefined);
  const grown = expandFaceSet(first, 1, 2).mesh;
  assert.deepEqual(faceSetIds(first), faceSetIds(faceSetsFromNormals(source, { angle: 40 }).mesh), 'an edit leaves the mesh it was given alone');
  assert.equal(hashOf(grown), hashOf(expandFaceSet(first, 1, 2).mesh));
});

test('the face_set attribute is the one the selection rule reads', () => {
  const sets = faceSetsFromNormals(cube()).mesh;
  const result = applyMeshEdits(sets, [{ op: 'delete', select: { faceSet: 2 } }]).mesh;
  assert.equal(result.faceCount, 5);
});

test('which edits keep the face sets: subdivide, sculpt, join, mirror and inset keep them; decimate drops them', () => {
  const sets = faceSetsFromNormals(cube()).mesh;
  const subdivided = applyMeshEdits(sets, [{ op: 'subdivide', levels: 1 }]).mesh;
  assert.deepEqual(faceSetIds(subdivided).slice(0, 8), [1, 1, 1, 1, 2, 2, 2, 2]);
  const sculpted = applyMeshEdits(sets, [{ op: 'sculpt', strokes: [{ filter: 'smooth' }] }]).mesh;
  assert.deepEqual(faceSetIds(sculpted), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(faceSetIds(sculptFilterMesh(sets, { filter: 'smooth' }).mesh), [1, 2, 3, 4, 5, 6]);
  assert.equal(applyMeshEdits(sets, [{ op: 'mirror', axis: 'x' }]).mesh.attributes.face[FACE_SET_ATTRIBUTE].data.length, 10);
  assert.ok(applyMeshEdits(sets, [{ op: 'inset_region', select: { faces: [0] }, thickness: 0.1 }]).mesh.attributes.face[FACE_SET_ATTRIBUTE]);
  assert.equal(decimateMesh(sets, { ratio: 0.5 }).mesh.attributes.face[FACE_SET_ATTRIBUTE], undefined);
});

test('summarizeFaceSets counts sets, faces per set and unassigned faces', () => {
  const partial = faceSetFromSelection(gridMesh(3), { faces: [0, 1, 2, 3] }, { name: 'row' });
  assert.deepEqual(summarizeFaceSets(partial.mesh, partial.names), { setCount: 1, sets: [{ id: 1, name: 'row', faces: 4 }], unassigned: 5 });
});

test('an unknown option name throws and lists the allowed ones, in every function family', () => {
  const sets = faceSetsFromNormals(cube()).mesh;
  assert.throws(() => faceSetsFromNormals(cube(), { angel: 3 }), /unknown option angel; this function takes angle, names/);
  assert.throws(() => faceSetsFromLooseParts(cube(), { angle: 3 }), /unknown option angle; this function takes names/);
  assert.throws(() => faceSetsFromSeams(cube(), { x: 1 }), /unknown option x/);
  assert.throws(() => faceSetsFromSharpEdges(cube(), { angel: 3 }), /unknown option angel; this function takes angle, names/);
  assert.throws(() => faceSetFromSelection(cube(), { all: true }, { nmae: 'a' }), /unknown option nmae; this function takes id, name, names/);
  assert.throws(() => expandFaceSet(sets, 1, 1, { onlyUnassgined: true }), /unknown option onlyUnassgined; this function takes names, onlyUnassigned/);
  assert.throws(() => shrinkFaceSet(sets, 1, 1, { x: 1 }), /unknown option x/);
  assert.throws(() => mergeFaceSets(sets, [1, 2], { intoo: 1 }), /unknown option intoo; this function takes into, names/);
  assert.throws(() => clearFaceSets(sets, [1], { x: 1 }), /unknown option x/);
  assert.throws(() => renameFaceSet(sets, 1, 'a', { x: 1 }), /unknown option x/);
  assert.throws(() => maskFromFaceSet(sets, 1, { feathr: 1 }), /unknown option feathr; this function takes invert, feather/);
  assert.throws(() => withFaceSetMask(sets, 1, { feathr: 1 }), /unknown option feathr/);
  assert.throws(() => faceSetBoundaryEdges(sets, { ids: 1 }), /unknown option ids; this function takes id/);
  assert.throws(() => faceSetsFromNormals(cube(), null), /options must be an object/);
});

test('expanding reports the faces it took from other sets and the sets it emptied', () => {
  const strip = gridMesh(4);
  const first = faceSetFromSelection(strip, { faces: [0, 1] }).mesh;
  const second = faceSetFromSelection(first, { faces: [2] }).mesh;
  const third = faceSetFromSelection(second, { faces: [3] }).mesh;
  const taken = expandFaceSet(third, 1, 1);
  assert.deepEqual(faceSetIds(taken.mesh).slice(0, 4), [1, 1, 1, 3]);
  assert.equal(taken.summary.takenFromOtherSets, 1);
  assert.deepEqual(taken.summary.emptiedSets, [2]);
  assert.equal(taken.summary.setCount, 2);
  const free = expandFaceSet(first, 1, 1);
  assert.equal(free.summary.takenFromOtherSets, 0);
  assert.deepEqual(free.summary.emptiedSets, []);
});

test('onlyUnassigned grows into faces in no set and leaves other sets whole', () => {
  const strip = gridMesh(4);
  const base = faceSetFromSelection(faceSetFromSelection(strip, { faces: [0, 1] }).mesh, { faces: [2] }).mesh;
  const grown = expandFaceSet(base, 1, 3, { onlyUnassigned: true });
  assert.deepEqual(faceSetIds(grown.mesh).slice(0, 4), [1, 1, 2, 0]);
  assert.equal(grown.summary.takenFromOtherSets, 0);
  assert.equal(grown.summary.sets[1].faces, 1, 'set 2 keeps its single face');
  assert.throws(() => expandFaceSet(base, 1, 1, { onlyUnassigned: 'yes' }), /onlyUnassigned must be true or false/);
});

test('merging keeps the target name, or carries the merged set name over when the target has none', () => {
  const sets = faceSetsFromNormals(cube()).mesh;
  assert.deepEqual(mergeFaceSets(sets, [1, 2], { names: { 1: 'a', 2: 'b' } }).names, { 1: 'a' });
  assert.deepEqual(mergeFaceSets(sets, [1, 2], { names: { 2: 'b' } }).names, { 1: 'b' });
  assert.deepEqual(mergeFaceSets(sets, [3, 5], { into: 5, names: { 3: 'side' } }).names, { 5: 'side' });
  assert.deepEqual(mergeFaceSets(sets, [1, 2], { names: { 6: 'other' } }).names, { 6: 'other' });
});

test('a 3000-face fan on one edge gives one region and expands in one step', () => {
  const count = 3000;
  const positions = [0, 0, 0, 1, 0, 0];
  const faces = [];
  for (let index = 0; index < count; index++) {
    positions.push(Math.cos(index), Math.sin(index), 1 + index * 0.001);
    faces.push([0, 1, 2 + index]);
  }
  const fan = buildMesh({ positions, faces });
  const parts = faceSetsFromLooseParts(fan);
  assert.equal(parts.summary.setCount, 1);
  assert.equal(parts.summary.sets[0].faces, count);
  const seeded = faceSetFromSelection(fan, { faces: [0] }).mesh;
  assert.equal(expandFaceSet(seeded, 1, 1).summary.sets[0].faces, count, 'every face on the shared edge is a neighbour');
  assert.equal(faceSetsFromNormals(fan, { angle: 180 }).summary.setCount, 1);
});
