import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { box } from '../src/geometry.js';
import { applyMeshEdits, meshFromGeometry, evaluateMeshStack, loadMirrorAboutNode } from '../src/mesh.js';
import { createAgentScene } from '../src/agent-scene.js';

const { mirrorMeshAboutNode, nodeMirrorPlanes } = await loadMirrorAboutNode();

// A mirror about another node: the plane passes through that node's world origin, perpendicular to its chosen local axis.
// Every expected number below is worked out by hand from a unit box (corners at plus and minus 0.5).

const TOLERANCE = 1e-5;
const IDENTITY = Array.from(mat4.create());
const unitBox = () => meshFromGeometry(box(0, 1));
const moved = (mesh, offset) => applyMeshEdits(mesh, [{ op: 'translate', select: { all: true }, offset }]).mesh;
const placement = ({ translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1] }) => Array.from(mat4.fromRotationTranslationScale(new Float64Array(16), rotation, translation, scale));
const quarterTurn = Math.SQRT1_2;
const aboutY = [0, quarterTurn, 0, quarterTurn];
const aboutZ = [0, 0, quarterTurn, quarterTurn];
const eighthTurnAboutZ = [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)];

const vertexAt = (mesh, index) => [mesh.positions[index * 3], mesh.positions[index * 3 + 1], mesh.positions[index * 3 + 2]];
const vertices = mesh => Array.from({ length: mesh.vertexCount }, (_, index) => vertexAt(mesh, index));
const uniqueCoordinates = (mesh, axis) => [...new Set(vertices(mesh).map(vertex => Math.round(vertex[axis] * 1e4) / 1e4))].sort((a, b) => a - b);
const hasVertex = (mesh, expected) => vertices(mesh).some(vertex => vertex.every((value, axis) => Math.abs(value - expected[axis]) <= TOLERANCE));

function assertCloseTo(actual, expected, label) {
  expected.forEach((value, axis) => assert.ok(Math.abs(actual[axis] - value) <= TOLERANCE, `${label}: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`));
}

function sortedVertices(mesh) {
  return vertices(mesh).map(vertex => vertex.map(value => Math.round(value * 1e4) / 1e4)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

test('a reference at the origin gives the plain mirror, byte for byte', () => {
  const source = moved(unitBox(), [1.5, 0, 0]);
  const plain = applyMeshEdits(source, [{ op: 'mirror' }]).mesh;
  const viaNode = mirrorMeshAboutNode(source, { meshWorld: IDENTITY, referenceWorld: IDENTITY });
  assert.deepEqual(Array.from(viaNode.positions), Array.from(plain.positions));
  assert.deepEqual(Array.from(viaNode.cornerVertices), Array.from(plain.cornerVertices));
  assert.deepEqual(uniqueCoordinates(viaNode, 0), [-2, -1, 1, 2]);
  assert.equal(viaNode.faceCount, 12);
});

test('a reference moved to x = 2 mirrors about x = 2 and shares the faces on the plane', () => {
  const mirrored = mirrorMeshAboutNode(moved(unitBox(), [1.5, 0, 0]), { meshWorld: IDENTITY, referenceWorld: placement({ translation: [2, 0, 0] }) });
  assert.deepEqual(uniqueCoordinates(mirrored, 0), [1, 2, 3]);
  assert.equal(mirrored.vertexCount, 12, 'the four corners on the plane are shared');
  assert.equal(mirrored.faceCount, 10, 'the faces lying in the plane on both halves are removed');
});

test('a reference turned 90 degrees about Y turns the x mirror into a z mirror', () => {
  const source = moved(unitBox(), [0, 0, 1.5]);
  const mirrored = mirrorMeshAboutNode(source, { meshWorld: IDENTITY, referenceWorld: placement({ rotation: aboutY }) });
  assert.deepEqual(uniqueCoordinates(mirrored, 2), [-2, -1, 1, 2]);
  assert.deepEqual(uniqueCoordinates(mirrored, 0), [-0.5, 0.5], 'x is untouched');
  const plain = applyMeshEdits(source, [{ op: 'mirror', axis: 'z' }]).mesh;
  assert.deepEqual(sortedVertices(mirrored), sortedVertices(plain));
});

test('the reference axis picks the plane: its y axis, turned about Z, mirrors x', () => {
  const source = moved(unitBox(), [1.5, 0, 0]);
  const mirrored = mirrorMeshAboutNode(source, { meshWorld: IDENTITY, referenceWorld: placement({ rotation: aboutZ }), axis: 'y' });
  assert.deepEqual(uniqueCoordinates(mirrored, 0), [-2, -1, 1, 2], 'a quarter turn about Z sends its y axis onto world -x');
  const wrongAxis = mirrorMeshAboutNode(source, { meshWorld: IDENTITY, referenceWorld: placement({ rotation: aboutZ }), axis: 'x' });
  assert.deepEqual(uniqueCoordinates(wrongAxis, 0), [1, 2], 'its x axis is world y, so the mirror flips y about 0 and leaves x alone');
});

test('a mesh node that is moved and turned gets the plane in its own space', () => {
  // The node sits at world (5, 0, 0) turned 90 degrees about Z, so local x is world y.
  // A reference at world (5, 3, 0), axis y, is the world plane y = 3, which is local x = 3.
  const meshWorld = placement({ translation: [5, 0, 0], rotation: aboutZ });
  const referenceWorld = placement({ translation: [5, 3, 0] });
  const [plane] = nodeMirrorPlanes({ meshWorld, referenceWorld, axes: ['y'] });
  assertCloseTo(plane.point, [3, 0, 0], 'point');
  assertCloseTo(plane.normal, [1, 0, 0], 'normal');
  const mirrored = mirrorMeshAboutNode(moved(unitBox(), [1.5, 0, 0]), { meshWorld, referenceWorld, axis: 'y' });
  assert.deepEqual(uniqueCoordinates(mirrored, 0), [1, 2, 4, 5], 'x in 1 to 2 reflects about x = 3 into 4 to 5');
  assert.deepEqual(uniqueCoordinates(mirrored, 1), [-0.5, 0.5]);
  assert.equal(mirrored.faceCount, 12, 'the two boxes do not touch');
});

test('a mesh node with uneven scale gets the true world reflection', () => {
  // Node scale (2, 1, 1) turned 45 degrees about Z; the reference sits at the world origin and its y axis is the plane normal.
  // Local (0.5, 0.5, 0.5) is world (2*0.5, 0.5) turned 45 degrees = (0.35355, 1.06066); reflecting y gives (0.35355, -1.06066),
  // which back in local space is (-0.25, -1, 0.5).
  const meshWorld = placement({ rotation: eighthTurnAboutZ, scale: [2, 1, 1] });
  const mirrored = mirrorMeshAboutNode(unitBox(), { meshWorld, referenceWorld: IDENTITY, axis: 'y' });
  assert.ok(hasVertex(mirrored, [-0.25, -1, 0.5]), 'the reflected corner is where the world reflection puts it');
  assert.ok(hasVertex(mirrored, [0.5, 0.5, 0.5]), 'the original corner stays');
  // Local (1, 0.5, 0.5) of the box moved by 0.5 is world (1.06066, 1.76777), reflected (1.06066, -1.76777), local (-0.25, -2, 0.5).
  const bar = mirrorMeshAboutNode(moved(unitBox(), [0.5, 0, 0]), { meshWorld, referenceWorld: IDENTITY, axis: 'y' });
  assert.ok(hasVertex(bar, [-0.25, -2, 0.5]));
});

test('two axes at once give four copies about the reference', () => {
  const referenceWorld = placement({ translation: [2, 3, 0] });
  const mirrored = mirrorMeshAboutNode(moved(unitBox(), [1.5, 2.5, 0]), { meshWorld: IDENTITY, referenceWorld, axes: ['x', 'y'] });
  assert.deepEqual(uniqueCoordinates(mirrored, 0), [1, 2, 3]);
  assert.deepEqual(uniqueCoordinates(mirrored, 1), [2, 3, 4]);
  assert.equal(mirrored.vertexCount, 18, 'three by three by two corners, the copies welded on both planes');
  const plain = applyMeshEdits(unitBox(), [{ op: 'mirror', axes: ['x', 'y'] }]).mesh;
  const viaNode = mirrorMeshAboutNode(unitBox(), { meshWorld: IDENTITY, referenceWorld: IDENTITY, axes: ['x', 'y'] });
  assert.deepEqual(sortedVertices(viaNode), sortedVertices(plain));
});

test('merge decides whether vertices near the plane are shared, in the mesh node\'s own units', () => {
  const nearPlane = moved(unitBox(), [1.49975, 0, 0]);
  const referenceWorld = placement({ translation: [2, 0, 0] });
  assert.equal(mirrorMeshAboutNode(nearPlane, { meshWorld: IDENTITY, referenceWorld }).vertexCount, 12, 'a gap of 0.0005 is inside the default merge of 0.001');
  assert.equal(mirrorMeshAboutNode(nearPlane, { meshWorld: IDENTITY, referenceWorld, merge: 0 }).vertexCount, 16, 'merge 0 keeps both halves apart');
  // A node scaled to 0.5 and a reference at world x = 1: the plane is local x = 2, and a local gap of 0.0015 is larger than the merge.
  const halfSize = placement({ scale: [0.5, 0.5, 0.5] });
  const wide = moved(unitBox(), [1.4985, 0, 0]);
  assert.equal(mirrorMeshAboutNode(wide, { meshWorld: halfSize, referenceWorld: placement({ translation: [1, 0, 0] }) }).vertexCount, 16, 'the merge is not stretched to the world gap');
});

test('bisect and clipping act on the side of the reference plane', () => {
  const crossing = moved(unitBox(), [2, 0, 0]);
  const referenceWorld = placement({ translation: [2.25, 0, 0] });
  const bisected = mirrorMeshAboutNode(crossing, { meshWorld: IDENTITY, referenceWorld, bisect: true });
  assert.deepEqual(uniqueCoordinates(bisected, 0), [2, 2.25, 2.5], 'the part below x = 2.25 is cut away and the kept half 2.25 to 2.5 is mirrored to 2 to 2.25');
  const clipped = mirrorMeshAboutNode(crossing, { meshWorld: IDENTITY, referenceWorld, clipping: true });
  assert.deepEqual(uniqueCoordinates(clipped, 0), [2, 2.25, 2.5], 'clipping holds the far side onto the plane, then the kept half is mirrored');
});

test('mirrorGroups and the mirrored tag work about the reference plane', () => {
  const source = moved(unitBox(), [1.5, 0, 0]);
  const mirrored = mirrorMeshAboutNode(source, { meshWorld: IDENTITY, referenceWorld: placement({ translation: [2, 0, 0] }), name: 'half' });
  assert.ok(mirrored.attributes.face['tag:half.mirrored'], 'faces of the mirrored half carry the tag');
});

test('a reference with no scale along the chosen axis is refused and says what to pass', () => {
  const flat = placement({ scale: [0, 1, 1] });
  assert.throws(() => mirrorMeshAboutNode(unitBox(), { meshWorld: IDENTITY, referenceWorld: flat }), /scale along its x axis is not 0.*choose another axis/);
  assert.doesNotThrow(() => mirrorMeshAboutNode(unitBox(), { meshWorld: IDENTITY, referenceWorld: flat, axis: 'y' }), 'another axis of the same reference is fine');
  assert.throws(() => mirrorMeshAboutNode(unitBox(), { meshWorld: IDENTITY, referenceWorld: placement({ scale: [1, 1, 1e-9] }), axis: 'z' }), /scale along its z axis/);
});

test('bad matrices and a flattened mesh node are refused', () => {
  assert.throws(() => mirrorMeshAboutNode(unitBox(), { meshWorld: [1, 2], referenceWorld: IDENTITY }), /16 finite numbers/);
  assert.throws(() => mirrorMeshAboutNode(unitBox(), { meshWorld: IDENTITY, referenceWorld: [...IDENTITY.slice(0, 15), Number.NaN] }), /16 finite numbers/);
  assert.throws(() => mirrorMeshAboutNode(unitBox(), { meshWorld: placement({ scale: [1, 0, 1] }), referenceWorld: IDENTITY }), /does not flatten any axis/);
  assert.throws(() => mirrorMeshAboutNode(unitBox(), { meshWorld: IDENTITY, referenceWorld: IDENTITY, axis: 'w' }), /axis/);
});

function sceneRecipe(planeTranslation, mirrorFields = {}, nodeFields = {}) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'half', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'translate', select: { all: true }, offset: [1.5, 0, 0] }], stack: [{ op: 'mirror', planeNode: 'plane', ...mirrorFields }] }],
    materials: [{ id: 'paint', color: [0.6, 0.6, 0.6] }],
    nodes: [{ id: 'body', geometry: 'half', material: 'paint', ...nodeFields }, { id: 'plane', translation: planeTranslation }],
  };
}

const bodyPositions = scene => Array.from(scene.parts.find(part => part.name === 'body').geometry.positions);
const columnValues = (positions, axis) => [...new Set(Array.from({ length: positions.length / 3 }, (_, index) => Math.round(positions[index * 3 + axis] * 1e4) / 1e4))].sort((a, b) => a - b);

test('a recipe stack node takes planeNode, and the mesh follows when that node moves', () => {
  const scene = createAgentScene(sceneRecipe([2, 0, 0]));
  assert.deepEqual(columnValues(bodyPositions(scene), 0), [1, 2, 3]);
  scene.apply([{ type: 'set-node', id: 'plane', translation: [4, 0, 0] }], { expectedRevision: 0 });
  assert.deepEqual(columnValues(bodyPositions(scene), 0), [1, 2, 6, 7], 'x in 1 to 2 reflects about x = 4 into 6 to 7');
});

test('a recipe plane follows the mesh node placement and the plane node parent', () => {
  const scene = createAgentScene({ ...sceneRecipe([1, 0, 0], {}, { translation: [0, 5, 0] }), nodes: [{ id: 'body', geometry: 'half', material: 'paint', translation: [0, 5, 0] }, { id: 'rig', translation: [1, 0, 0] }, { id: 'plane', parent: 'rig', translation: [1, 0, 0] }] });
  assert.deepEqual(columnValues(bodyPositions(scene), 0), [1, 2, 3], 'the plane is at world x = 2 through its parent, which is local x = 2');
});

test('a recipe edit with planeNode matches the library function on the same matrices', () => {
  const scene = createAgentScene(sceneRecipe([2, 0, 0], { axes: ['x'] }));
  const expected = mirrorMeshAboutNode(moved(unitBox(), [1.5, 0, 0]), { meshWorld: IDENTITY, referenceWorld: placement({ translation: [2, 0, 0] }) });
  assert.deepEqual(columnValues(bodyPositions(scene), 0), uniqueCoordinates(expected, 0));
});

test('planeNode is refused for a missing node, the mesh node itself, a mix with center and a bad type', () => {
  assert.throws(() => createAgentScene({ ...sceneRecipe([2, 0, 0], { planeNode: 'ghost' }) }), /stack\[0\]\.planeNode.*no node "ghost"/);
  assert.throws(() => createAgentScene(sceneRecipe([2, 0, 0], { planeNode: 'body' })), /other than the node that draws this mesh/);
  assert.throws(() => createAgentScene(sceneRecipe([2, 0, 0], { center: [1, 0, 0] })), /center.*left out when planeNode is given/);
  assert.throws(() => createAgentScene(sceneRecipe([2, 0, 0], { planeNode: 7 })), /planeNode.*the ID of another node/);
});

test('planeNode outside a scene recipe says to build it in a recipe or pass matrices', () => {
  assert.throws(() => applyMeshEdits(unitBox(), [{ op: 'mirror', planeNode: 'plane' }]), /only a scene recipe can look up a node/);
  assert.throws(() => evaluateMeshStack(unitBox(), [{ op: 'mirror', planeNode: 'plane' }]), /only a scene recipe can look up a node/);
});

test('without planeNode the mirror leaves the plain mirror untouched', () => {
  const source = moved(unitBox(), [1.5, 0, 0]);
  const plain = applyMeshEdits(source, [{ op: 'mirror', center: [2, 0, 0] }]).mesh;
  const viaNode = mirrorMeshAboutNode(source, { meshWorld: IDENTITY, referenceWorld: placement({ translation: [2, 0, 0] }) });
  assert.deepEqual(sortedVertices(viaNode), sortedVertices(plain));
});

// One mesh is built per geometry, so a plane read from one node cannot fit a second placement of it (refused, not guessed).
const PLACEMENT_FIX = /Give each node its own geometry.*center, translation and rotation/;

test('two nodes drawing one planeNode geometry are refused, in either node order', () => {
  const recipe = sceneRecipe([2, 0, 0]);
  const second = { id: 'body2', geometry: 'half', material: 'paint', translation: [10, 0, 0] };
  const [body, plane] = recipe.nodes;
  assert.throws(() => createAgentScene({ ...recipe, nodes: [body, second, plane] }), error => /"half".*drawn by 2 nodes \("body", "body2"\)/.test(error.message) && PLACEMENT_FIX.test(error.message));
  assert.throws(() => createAgentScene({ ...recipe, nodes: [second, body, plane] }), error => /"half".*drawn by 2 nodes \("body2", "body"\)/.test(error.message) && PLACEMENT_FIX.test(error.message));
});

test('a node with an instances grid drawing a planeNode geometry is refused', () => {
  const recipe = sceneRecipe([2, 0, 0], {}, { instances: { grid: { counts: [2, 1, 1], spacing: [10, 0, 0] } } });
  assert.throws(() => createAgentScene(recipe), error => /"half"/.test(error.message) && /instances|drawn by 2 nodes/.test(error.message) && PLACEMENT_FIX.test(error.message));
});

test('a planeNode geometry that no node draws is refused and says to add a node', () => {
  const recipe = sceneRecipe([2, 0, 0]);
  const unused = { ...recipe, nodes: recipe.nodes.filter(node => node.id !== 'body') };
  assert.throws(() => createAgentScene(unused), /"half".*drawn by a node.*Add a node whose geometry is "half"/);
});

test('a planeNode geometry drawn by one node still builds', () => {
  const scene = createAgentScene(sceneRecipe([2, 0, 0]));
  assert.deepEqual(columnValues(bodyPositions(scene), 0), [1, 2, 3]);
});

// Another geometry that names a planeNode geometry would build it for the wrong node (the plane reads the placement of the drawing node).
const REFERENCE_FIX = /Put the mirror with planeNode on the geometry the node draws.*center, translation and rotation/;

function recipeWithReferrer(referrer) {
  const recipe = sceneRecipe([2, 0, 0]);
  const other = { id: 'other', type: 'mesh', base: { type: 'box', bevel: 0 }, ...referrer };
  return {
    ...recipe,
    geometries: [...recipe.geometries, other],
    nodes: [...recipe.nodes, { id: 'o', geometry: 'other', material: 'paint', translation: [5, 0, 0] }],
  };
}

const REFERENCE_KINDS = {
  join: { edits: [{ op: 'join', geometry: 'half' }] },
  'boolean cutter': { edits: [{ op: 'boolean', operation: 'difference', cutter: { geometry: 'half' } }] },
  'array cap': { edits: [{ op: 'array', count: 2, endCap: { geometry: 'half' } }] },
  'shrinkwrap target': { edits: [{ op: 'shrinkwrap', target: { geometry: 'half' } }] },
  'stack join': { stack: [{ op: 'join', geometry: 'half' }] },
};

for (const [kind, referrer] of Object.entries(REFERENCE_KINDS)) {
  test(`a planeNode geometry used by another geometry through a ${kind} is refused even when a node draws it`, () => {
    assert.throws(() => createAgentScene(recipeWithReferrer(referrer)), error => /"half"/.test(error.message) && /geometry "other"/.test(error.message) && REFERENCE_FIX.test(error.message));
  });
}

test('a fragment or dented geometry whose source is a planeNode geometry is refused', () => {
  const dent = { type: 'dented', source: 'half', stiffness: 1000, maxDepth: 0.2, radius: 0.5, impacts: [{ point: [0, 0, 1], direction: [0, 0, -1], impulse: 100 }] };
  for (const referrer of [{ type: 'fragment', source: 'half', seed: 1, cells: 3, index: 0 }, dent]) {
    const recipe = recipeWithReferrer({});
    recipe.geometries[1] = { id: 'other', ...referrer };
    assert.throws(() => createAgentScene(recipe), error => /"half"/.test(error.message) && /geometry "other"/.test(error.message) && REFERENCE_FIX.test(error.message), referrer.type);
  }
});

test('a node that scatters instances on a planeNode geometry surface is refused', () => {
  const recipe = sceneRecipe([2, 0, 0]);
  recipe.geometries.push({ id: 'blade', type: 'box' });
  recipe.nodes.push({ id: 'grass', geometry: 'blade', material: 'paint', translation: [5, 0, 0], instances: { surface: { geometry: 'half', count: 4 } } });
  assert.throws(() => createAgentScene(recipe), error => /"half"/.test(error.message) && /node "grass"/.test(error.message) && REFERENCE_FIX.test(error.message));
});

function recipeWithGrass(instances, grassFields = {}) {
  const recipe = sceneRecipe([2, 0, 0]);
  recipe.geometries.push({ id: 'blade', type: 'box' }, { id: 'rock', type: 'box' });
  recipe.nodes.push({ id: 'grass', geometry: 'blade', material: 'paint', translation: [5, 0, 0], ...grassFields, instances: { scatter: { count: 20, min: [-4, 0, -4], max: [4, 1, 4] }, ...instances } });
  return recipe;
}

const SURFACE_EXPRESSIONS = {
  'nearest in where': surface => ({ where: { nearest: { surface, read: 'distance' } } }),
  'raycast in where': surface => ({ where: { raycast: { surface, direction: [0, -1, 0], read: 'distance', miss: 1 } } }),
  'nearest in a density add': surface => ({ place: { density: { add: [{ nearest: { surface, read: 'distance' } }, 1] } } }),
};

for (const [kind, expression] of Object.entries(SURFACE_EXPRESSIONS)) {
  test(`a node whose instances read the planeNode geometry as a bare surface through ${kind} is refused`, () => {
    assert.throws(() => createAgentScene(recipeWithGrass(expression('half'))), error => /"half"/.test(error.message) && /node "grass"/.test(error.message) && REFERENCE_FIX.test(error.message));
  });

  test(`the same ${kind} naming an unrelated geometry still builds`, () => {
    assert.doesNotThrow(() => createAgentScene(recipeWithGrass(expression('rock'))));
  });
}

test('a label or property equal to the planeNode geometry id is not a reference', () => {
  const recipe = recipeWithGrass({}, { label: 'half', properties: { surface: 'half', nearest: 'half' } });
  assert.deepEqual(columnValues(bodyPositions(createAgentScene(recipe)), 0), [1, 2, 3]);
});

test('the mirror on the joining geometry itself builds and mirrors about the plane in world space', () => {
  const recipe = recipeWithReferrer({ edits: [{ op: 'join', geometry: 'half' }], stack: [{ op: 'mirror', planeNode: 'plane' }] });
  recipe.geometries[0] = { id: 'half', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'translate', select: { all: true }, offset: [1.5, 0, 0] }] };
  const scene = createAgentScene(recipe);
  const joined = Array.from(scene.parts.find(part => part.name === 'o').geometry.positions);
  const worldX = columnValues(joined, 0).map(value => Math.round((value + 5) * 1e4) / 1e4);
  // The box at the node spans world x = 4.5 to 5.5 and the joined half 6 to 7; about the world plane x = 2 they land at -1.5 to -0.5 and -3 to -2.
  assert.deepEqual(worldX, [-3, -2, -1.5, -0.5, 4.5, 5.5, 6, 7]);
});

test('a geometry that no other geometry refers to is not affected by the reference check', () => {
  const recipe = recipeWithReferrer({ edits: [{ op: 'translate', select: { all: true }, offset: [0, 1, 0] }] });
  assert.deepEqual(columnValues(bodyPositions(createAgentScene(recipe)), 0), [1, 2, 3]);
});
