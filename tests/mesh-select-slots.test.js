import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import '../src/mesh-select-rules.js';
import { createMeshData } from '../src/mesh-data.js';
import { selectFaces } from '../src/mesh-select.js';
import { selectEdges, edgeFaces } from '../src/mesh-bevel.js';
import { selectVertices } from '../src/mesh-dissolve.js';
import { getPatternRules, registerPatternRules } from '../src/mesh-select-hooks.js';
import { applyMeshEdits } from '../src/mesh-recipe.js';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { SLOT_SELECTION_NOTES } from '../src/mesh-select-slots.js';

// Selection by material slot and face set, and the similar rule for edges and vertices (#3873).

function meshOf(positionList, faceList, attributes) {
  const faceOffsets = new Uint32Array(faceList.length + 1);
  faceList.forEach((face, index) => { faceOffsets[index + 1] = faceOffsets[index] + face.length; });
  return createMeshData({
    positions: new Float32Array(positionList.flat()),
    faceOffsets,
    cornerVertices: new Uint32Array(faceList.flat()),
    ...(attributes ? { attributes } : {}),
  });
}

// Vertex index is x + 2y + 4z over the corners of a box of the given width, height and depth.
const BOX_FACES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];

function cuboid(width, height, depth, faceAttributes = {}) {
  const positions = [];
  for (let index = 0; index < 8; index += 1) positions.push([(index & 1) * width, ((index >> 1) & 1) * height, ((index >> 2) & 1) * depth]);
  return meshOf(positions, BOX_FACES, { face: faceAttributes, point: {}, edge: {} });
}

const indicesOf = mask => [...mask].flatMap((value, index) => (value ? [index] : []));
const faces = (mesh, rule) => indicesOf(selectFaces(mesh, rule));
const edges = (mesh, rule) => indicesOf(selectEdges(mesh, rule, edgeFaces(mesh)));
const vertices = (mesh, rule) => indicesOf(selectVertices(mesh, rule));
const slotted = slotList => cuboid(1, 1, 1, { material_slot: { data: Uint8Array.from(slotList), size: 1 } });

function edgeBetween(mesh, first, second) {
  return indicesOf(selectEdges(mesh, { edges: [[first, second]] }, edgeFaces(mesh)))[0];
}

test('a cube with two slots selects the 4 and the 2 faces assigned to each', () => {
  const mesh = slotted([0, 1, 0, 0, 1, 0]);
  assert.deepEqual(faces(mesh, { slot: 0 }), [0, 2, 3, 5]);
  assert.deepEqual(faces(mesh, { slot: 1 }), [1, 4]);
});

test('a mesh without slots has every face in slot 0 and refuses the others', () => {
  const mesh = cuboid(1, 1, 1);
  assert.equal(faces(mesh, { slot: 0 }).length, 6);
  assert.throws(() => faces(mesh, { slot: 1 }), /Selection rule slot: no face uses slot 1; slots in use: 0 \(6 faces\)/);
});

test('an unknown slot is refused with the slots in use, and bad values name the rule and what to pass', () => {
  const mesh = slotted([0, 1, 0, 0, 1, 0]);
  assert.throws(() => faces(mesh, { slot: 3 }), /slot: no face uses slot 3; slots in use: 0 \(4 faces\), 1 \(2 faces\)/);
  assert.throws(() => faces(mesh, { slot: -1 }), /slot: must be a whole number from 0 to 15; got -1/);
  assert.throws(() => faces(mesh, { slot: 1.5 }), /slot: must be a whole number from 0 to 15; got 1.5/);
  assert.throws(() => faces(mesh, { slot: 'wood' }), /slot: got the material id "wood".*position/);
  assert.throws(() => faces(mesh, { slot: 0, extra: 1 }), /slot: unknown fields extra/);
});

test('a mesh with three face sets selects each exactly and refuses an unknown id with the ids present', () => {
  const mesh = cuboid(1, 1, 1, { face_set: { data: Uint32Array.from([5, 5, 7, 9, 9, 9]), size: 1 } });
  assert.deepEqual(faces(mesh, { faceSet: 5 }), [0, 1]);
  assert.deepEqual(faces(mesh, { faceSet: 7 }), [2]);
  assert.deepEqual(faces(mesh, { faceSet: 9 }), [3, 4, 5]);
  assert.throws(() => faces(mesh, { faceSet: 4 }), /faceSet: no face belongs to face set 4; ids present: 5 \(2 faces\), 7 \(1 faces\), 9 \(3 faces\)/);
  assert.throws(() => faces(mesh, { faceSet: 'a' }), /faceSet: must be a whole number of 0 or more; got "a"/);
  assert.throws(() => faces(cuboid(1, 1, 1), { faceSet: 1 }), /faceSet: no face belongs to face set 1; ids present: none/);
});

test('the list of ids in a refusal is capped', () => {
  const count = 40;
  const strip = [];
  const positions = [];
  for (let column = 0; column <= count; column += 1) positions.push([column, 0, 0], [column, 1, 0]);
  for (let column = 0; column < count; column += 1) strip.push([column * 2, column * 2 + 2, column * 2 + 3, column * 2 + 1]);
  const mesh = meshOf(positions, strip, { face: { face_set: { data: Uint32Array.from({ length: count }, (_, index) => index + 1), size: 1 } } });
  assert.throws(() => faces(mesh, { faceSet: 99 }), /1 \(1 faces\).*16 \(1 faces\), and 24 more/);
});

test('slot and faceSet rules nest inside and, or and not', () => {
  const mesh = cuboid(1, 1, 1, {
    material_slot: { data: Uint8Array.from([0, 1, 0, 0, 1, 0]), size: 1 },
    face_set: { data: Uint32Array.from([5, 5, 7, 9, 9, 9]), size: 1 },
  });
  assert.deepEqual(faces(mesh, { and: [{ slot: 0 }, { not: { faceSet: 9 } }] }), [0, 2]);
  assert.deepEqual(faces(mesh, { or: [{ slot: 1 }, { faceSet: 7 }] }), [1, 2, 4]);
  assert.deepEqual(faces(mesh, { not: { slot: 0 } }), [1, 4]);
  assert.deepEqual(faces(mesh, { grow: { faceSet: 7 }, steps: 1 }).length, 5);
  assert.deepEqual(faces(mesh, { checker: { slot: 0 }, every: 2 }), [0, 3]);
});

test('similar edges by length on a 2 by 1 by 1 box selects the 4 long edges from one long seed', () => {
  const mesh = cuboid(2, 1, 1);
  const longEdge = edgeBetween(mesh, 0, 1);
  const found = edges(mesh, { similar: { from: { edges: [[0, 1]] }, by: 'length' } });
  assert.equal(found.length, 4);
  assert.ok(found.includes(longEdge));
  for (const edge of found) assert.equal(Math.abs(mesh.positions[mesh.edgeVertices[edge * 2] * 3] - mesh.positions[mesh.edgeVertices[edge * 2 + 1] * 3]), 2);
  const short = edges(mesh, { similar: { from: { edges: [[0, 2]] }, by: 'length' } });
  assert.equal(short.length, 8);
  assert.equal(edges(mesh, { similar: { from: { edges: [[0, 2]] }, by: 'length', threshold: 1.5 } }).length, 12);
  assert.deepEqual(edges(mesh, { similar: { from: { angle: 180 }, by: 'length' } }), []);
});

test('similar edges by angle matches the bend between the two faces and skips boundary edges', () => {
  const positions = [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0], [2, 0, 0], [2, 1, 0], [2, 0, 1], [2, 1, 1]];
  const mesh = meshOf(positions, [[0, 2, 3, 1], [2, 4, 5, 3], [4, 6, 7, 5]]);
  const flat = edgeBetween(mesh, 2, 3);
  const bent = edgeBetween(mesh, 4, 5);
  assert.deepEqual(edges(mesh, { similar: { from: { edges: [[2, 3]] }, by: 'angle' } }), [flat]);
  assert.deepEqual(edges(mesh, { similar: { from: { edges: [[4, 5]] }, by: 'angle' } }), [bent]);
  assert.deepEqual(edges(mesh, { similar: { from: { edges: [[2, 3]] }, by: 'angle', threshold: 90 } }), [flat, bent].sort((first, second) => first - second));
  assert.deepEqual(edges(mesh, { similar: { from: { edges: [[0, 1]] }, by: 'angle' } }), []);
});

test('similar edges by sharp and crease follow the marks, and refuse a mesh without them', () => {
  const plain = cuboid(2, 1, 1);
  assert.throws(() => edges(plain, { similar: { from: { all: true }, by: 'sharp' } }), /similar: this mesh has no sharp marks on its edges.*length, angle/);
  const { mesh } = applyMeshEdits(plain, [
    { op: 'mark_edge', edges: { along: [1, 0, 0] }, sharp: true, crease: 1 },
    { op: 'mark_edge', edges: { edges: [[0, 2]] }, crease: 2 },
  ]);
  assert.equal(edges(mesh, { similar: { from: { edges: [[0, 1]] }, by: 'sharp' } }).length, 4);
  assert.equal(edges(mesh, { similar: { from: { edges: [[0, 2]] }, by: 'sharp' } }).length, 8);
  assert.equal(edges(mesh, { similar: { from: { edges: [[0, 1]] }, by: 'crease' } }).length, 4);
  assert.equal(edges(mesh, { similar: { from: { edges: [[0, 2]] }, by: 'crease' } }).length, 1);
  assert.equal(edges(mesh, { similar: { from: { edges: [[0, 2]] }, by: 'crease', threshold: 1 } }).length, 5);
});

test('similar vertices by valence picks the vertices with the same number of edges as the seed', () => {
  const positions = [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0.5, 1, 0.5]];
  const pyramid = meshOf(positions, [[0, 3, 2, 1], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]]);
  assert.deepEqual(vertices(pyramid, { valence: 4 }), [4]);
  assert.deepEqual(vertices(pyramid, { similar: { from: { vertices: [4] }, by: 'valence' } }), [4]);
  assert.deepEqual(vertices(pyramid, { similar: { from: { vertices: [0] }, by: 'valence' } }), [0, 1, 2, 3]);
  assert.deepEqual(vertices(pyramid, { similar: { from: { vertices: [0, 4] }, by: 'valence' } }), [0, 1, 2, 3, 4]);
  assert.deepEqual(vertices(pyramid, { similar: { from: { vertices: [] }, by: 'valence' } }), []);
});

test('similar vertices by normal groups the vertices that face the same way', () => {
  const mesh = cuboid(1, 1, 1);
  assert.deepEqual(vertices(mesh, { similar: { from: { vertices: [0] }, by: 'normal' } }), [0]);
  assert.equal(vertices(mesh, { similar: { from: { vertices: [0] }, by: 'normal', threshold: 71 } }).length, 4);
  assert.equal(vertices(mesh, { similar: { from: { vertices: [0] }, by: 'normal', threshold: 180 } }).length, 8);
});

test('similar refuses bad input with the rule, the value and what to pass', () => {
  const mesh = cuboid(2, 1, 1);
  const bad = (rule, pattern) => assert.throws(() => edges(mesh, rule), pattern);
  bad({ similar: { from: { all: true }, by: 'color' } }, /similar: by must be one of length, angle, sharp, crease for edges; got "color"/);
  bad({ similar: { from: { all: true }, by: 'length', threshold: -1 } }, /similar: threshold for length is a relative tolerance from 0 to 10; got -1/);
  bad({ similar: { from: { all: true }, by: 'angle', threshold: 200 } }, /threshold for angle is degrees from 0 to 180; got 200/);
  bad({ similar: { from: { all: true }, by: 'length', extra: 1 } }, /similar: unknown fields extra/);
  bad({ similar: { from: { all: true }, by: 'length' }, other: 1 }, /similar: an edge rule needs/);
  assert.throws(() => vertices(mesh, { similar: { from: { all: true }, by: 'valence', threshold: 1 } }), /valence takes no threshold; remove it \(got 1\)/);
  assert.throws(() => vertices(mesh, { similar: { from: { all: true }, by: 'length' } }), /by must be one of valence, normal for vertices; got "length"/);
});

test('by normal refuses more than 256 seed vertices and names how to narrow them', () => {
  const count = 300;
  const positions = [];
  for (let index = 0; index < count; index += 1) positions.push([index, 0, 0]);
  const mesh = meshOf(positions, [[0, 1, 2]]);
  assert.throws(() => vertices(mesh, { similar: { from: { all: true }, by: 'normal' } }), /takes at most 256 seed vertices; the from rule selects 300/);
});

test('similar edges and the new face rules give the same result on a repeat run', () => {
  const mesh = cuboid(2, 1, 1, { material_slot: { data: Uint8Array.from([0, 1, 0, 0, 1, 0]), size: 1 } });
  assert.deepEqual(edges(mesh, { similar: { from: { edges: [[0, 1]] }, by: 'length' } }), edges(mesh, { similar: { from: { edges: [[0, 1]] }, by: 'length' } }));
  assert.deepEqual(faces(mesh, { slot: 1 }), faces(mesh, { slot: 1 }));
});

test('a rule without the registered module says how to load it', () => {
  const registered = getPatternRules();
  registerPatternRules(null);
  try {
    assert.throws(() => faces(cuboid(1, 1, 1), { slot: 0 }), /"slot" needs the mesh module/);
    assert.throws(() => edges(cuboid(1, 1, 1), { similar: { from: { all: true }, by: 'length' } }), /"similar" needs the mesh module/);
    assert.throws(() => vertices(cuboid(1, 1, 1), { similar: { from: { all: true }, by: 'valence' } }), /"similar" needs the mesh module/);
  } finally {
    registerPatternRules(registered);
  }
});

test('the core capabilities stay short and the meshEdits topic notes carry the new rules', () => {
  assert.ok(!AGENT_SCENE_CAPABILITIES.meshEdits.selections.includes(SLOT_SELECTION_NOTES));
  assert.match(SLOT_SELECTION_NOTES, /slot.*faceSet.*similar/s);
});

test('a scene_apply edit selects by slot when only the lazy mesh module is loaded', () => {
  const script = `
    import { createAgentScene } from '${new URL('../src/agent-scene.js', import.meta.url).href}';
    import { loadAgentSceneModules } from '${new URL('../src/agent-scene-modules.js', import.meta.url).href}';
    const recipe = {
      format: 'crucible.scene', schemaVersion: 1,
      geometries: [{ id: 'block', type: 'mesh', base: { type: 'box', bevel: 0 }, slots: ['red', 'blue'], edits: [{ op: 'material_slot', select: { faces: [0, 1] }, slot: 1 }] }],
      materials: [{ id: 'red', color: [1, 0, 0] }, { id: 'blue', color: [0, 0, 1] }],
      nodes: [{ id: 'body', geometry: 'block', material: 'red' }],
    };
    await loadAgentSceneModules(recipe);
    const scene = createAgentScene(recipe);
    const operation = { type: 'edit-mesh', geometry: 'block', edits: [{ op: 'delete', select: { slot: 1 } }] };
    await loadAgentSceneModules(operation);
    await scene.apply([operation], { expectedRevision: 0 });
    const again = { type: 'edit-mesh', geometry: 'block', edits: [{ op: 'delete', select: { slot: 1 } }] };
    try {
      await scene.apply([again], { expectedRevision: scene.revision });
      console.log('no refusal');
    } catch (error) {
      console.log('refused: ' + error.message);
    }
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /refused: .*no face uses slot 1; slots in use: 0 \(4 faces\)/);
});
