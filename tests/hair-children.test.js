import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAgentScene } from '../src/agent-scene.js';
import { posedVertexPositions } from '../src/skinning.js';

const SEGMENTS = 4;
const RINGS = SEGMENTS + 1;
const SIDES = 3;
const GUIDES = 10;
const CHILDREN = 3;
const RADIUS = 0.05;
const EPSILON = 1e-5;
// Hash of the plain-hair positions built on origin/main before this change (guides 10, seed 5, no new option).
const PLAIN_HAIR_SHA256 = 'b7a384469c447f703b26281d5845661f9132abed171e7ae0dbf6d3713b0f439f';

function headRecipe(system = {}, count = GUIDES) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'head', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [{ id: 'head', geometry: 'head', material: 'fur' }, { id: 'fur', geometry: 'strands', material: 'fur' }],
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'head', seed: 5, count, length: 0.2, segments: SEGMENTS, droop: 0.3, ...system }] },
  };
}

const furPositions = scene => scene.parts.find(part => part.name === 'fur').geometry.positions;
const hashOf = array => createHash('sha256').update(Buffer.from(array.buffer, array.byteOffset, array.byteLength)).digest('hex');
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function ringCentre(positions, strand, ring) {
  const centre = [0, 0, 0];
  for (let corner = 0; corner < SIDES; corner++) {
    const offset = ((strand * RINGS + ring) * SIDES + corner) * 3;
    for (let axis = 0; axis < 3; axis++) centre[axis] += positions[offset + axis] / SIDES;
  }
  return centre;
}

const strandCount = positions => positions.length / (RINGS * SIDES * 3);

test('a scene with none of the new options keeps the bytes built before this change', () => {
  assert.equal(hashOf(furPositions(createAgentScene(headRecipe()))), PLAIN_HAIR_SHA256);
});

test('children add the exact count after each guide and report it', () => {
  const scene = createAgentScene(headRecipe({ children: { count: CHILDREN, radius: RADIUS } }));
  assert.equal(strandCount(furPositions(scene)), GUIDES * (1 + CHILDREN));
  assert.equal(scene.inspect({}).particles.systems[0].strands, GUIDES * (1 + CHILDREN));
});

test('every child root is within radius of its guide root, and guides are the plain strands', () => {
  const plain = furPositions(createAgentScene(headRecipe()));
  const grown = furPositions(createAgentScene(headRecipe({ children: { count: CHILDREN, radius: RADIUS } })));
  for (let guide = 0; guide < GUIDES; guide++) {
    const guideRoot = ringCentre(grown, guide * (1 + CHILDREN), 0);
    assert.ok(distance(guideRoot, ringCentre(plain, guide, 0)) < EPSILON);
    for (let child = 1; child <= CHILDREN; child++) {
      const gap = distance(ringCentre(grown, guide * (1 + CHILDREN) + child, 0), guideRoot);
      assert.ok(gap <= RADIUS + EPSILON, `child ${child} of guide ${guide} is ${gap} from its guide root`);
      assert.ok(gap > 0);
    }
  }
});

test('clump 1 brings every child tip onto its guide tip and clump 0 leaves them apart', () => {
  const tipGaps = clump => {
    const positions = furPositions(createAgentScene(headRecipe({ children: { count: CHILDREN, radius: RADIUS, clump } })));
    const gaps = [];
    for (let guide = 0; guide < GUIDES; guide++) {
      const guideTip = ringCentre(positions, guide * (1 + CHILDREN), SEGMENTS);
      for (let child = 1; child <= CHILDREN; child++) gaps.push(distance(ringCentre(positions, guide * (1 + CHILDREN) + child, SEGMENTS), guideTip));
    }
    return gaps;
  };
  assert.ok(Math.max(...tipGaps(1)) < EPSILON);
  assert.ok(Math.min(...tipGaps(0)) > EPSILON);
});

test('roughness and length variation move the children and keep the roots in range', () => {
  const options = { count: CHILDREN, radius: RADIUS, roughness: 0.02, lengthVariation: 0.5, clump: 1 };
  const positions = furPositions(createAgentScene(headRecipe({ children: options })));
  const guideTip = ringCentre(positions, 0, SEGMENTS);
  assert.ok(distance(ringCentre(positions, 1, SEGMENTS), guideTip) > 1e-3);
  assert.ok(distance(ringCentre(positions, 1, 0), ringCentre(positions, 0, 0)) <= RADIUS + EPSILON);
});

test('the same seed gives the same bytes, another seed gives other children', () => {
  const build = seed => hashOf(furPositions(createAgentScene(headRecipe({ children: { count: CHILDREN, radius: RADIUS, roughness: 0.01, seed } }))));
  assert.equal(build(7), build(7));
  assert.notEqual(build(7), build(8));
});

test('adding a guide leaves the earlier guides and their children byte-identical', () => {
  const children = { count: CHILDREN, radius: RADIUS, roughness: 0.01, lengthVariation: 0.3 };
  const few = furPositions(createAgentScene(headRecipe({ children })));
  const more = furPositions(createAgentScene(headRecipe({ children }, GUIDES + 1)));
  assert.equal(strandCount(more), (GUIDES + 1) * (1 + CHILDREN));
  assert.deepEqual(Buffer.from(more.buffer, 0, few.byteLength), Buffer.from(few.buffer));
});

test('children over the strand cap are refused with the numbers and what to lower', () => {
  assert.throws(() => createAgentScene(headRecipe({ children: { count: 32 } }, 1000)), /33000 strands[\s\S]*1000 guides with 32 children each is 33000: lower count to 248/);
  assert.throws(() => createAgentScene(headRecipe({ children: { count: 33 } })), /children\.count[\s\S]*1 to 32/);
  assert.throws(() => createAgentScene(headRecipe({ children: { count: 2, spread: 1 } })), /spread/);
  assert.throws(() => createAgentScene(headRecipe({ children: { count: 2, clump: 2 } })), /clump/);
});

// A flat grid of 4 by 4 cells, 2 m wide, with a vertex group "fuzz" made by the given edit.
function gridRecipe(system, groupEdit, surfaceNode = { scale: [2, 1, 2] }) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'skin', type: 'mesh', base: { type: 'plane', segments: 4 }, edits: groupEdit ? [{ op: 'vertex_group', name: 'fuzz', select: { all: true }, ...groupEdit }] : [] },
      { id: 'strands', type: 'box' },
    ],
    materials: [{ id: 'fur' }],
    nodes: [{ id: 'skin', geometry: 'skin', material: 'fur', ...surfaceNode }, { id: 'fur', geometry: 'strands', material: 'fur' }],
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'skin', seed: 3, count: 800, length: 0.1, segments: SEGMENTS, droop: 0, lean: 0, ...system }] },
  };
}

function rootXs(scene) {
  const positions = furPositions(scene);
  return Array.from({ length: strandCount(positions) }, (_, strand) => ringCentre(positions, strand, 0)[0]);
}

test('a density map of zero leaves no roots there, one keeps them, and a half map keeps about half', () => {
  const plain = rootXs(createAgentScene(gridRecipe({})));
  const ramp = rootXs(createAgentScene(gridRecipe({ density: { attribute: 'fuzz' } }, { gradient: { axis: 'x', range: [-0.25, 0.25], weights: [0, 1] } })));
  assert.equal(plain.length, 800);
  assert.ok(ramp.every(x => x >= -0.5 - EPSILON), 'a root grew where the map is 0');
  const keptRight = ramp.filter(x => x > 0.5).length;
  assert.equal(keptRight, plain.filter(x => x > 0.5).length, 'where the map is 1 every root stays');
  const half = rootXs(createAgentScene(gridRecipe({ density: { attribute: 'fuzz' } }, { weight: 0.5 }))).length;
  // Seed 3, 800 roots: the kept share is binomial with a standard deviation of about 14, so 400 plus or minus 60 is over four of them.
  assert.ok(Math.abs(half - 400) <= 60, `${half} roots kept at density 0.5`);
});

test('a map of all ones equals no map byte for byte', () => {
  const none = furPositions(createAgentScene(gridRecipe({})));
  const ones = furPositions(createAgentScene(gridRecipe({ density: { attribute: 'fuzz' } }, { weight: 1 })));
  assert.deepEqual(Buffer.from(ones.buffer), Buffer.from(none.buffer));
});

test('a density name the mesh lacks, or a map with no weight, is refused with what to pass', () => {
  assert.throws(() => createAgentScene(gridRecipe({ density: { attribute: 'missing' } }, { weight: 1 })), /missing[\s\S]*known groups: fuzz/);
  assert.throws(() => createAgentScene(gridRecipe({ density: { attribute: 'fuzz' } }, { weight: 0 })), /kept 0 of 800 roots/);
  assert.throws(() => createAgentScene(gridRecipe({ density: { attribute: 7 } }, { weight: 1 })), /density\.attribute[\s\S]*vertex group/);
  assert.throws(() => createAgentScene(gridRecipe({ density: { channel: 'r' } }, { weight: 1 })), /channel/);
});

// A grid standing in the XY plane, bound to two bones along x; the tip bone turns 90 degrees about z at t = 1, which bends the sheet.
function bentSheetRecipe(system) {
  const turn = Math.SQRT1_2;
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'sheet', type: 'plane', segments: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur' }],
    armatures: [{ id: 'rig', bones: [
      { name: 'base', parent: null, head: [-1, 0, 0], tail: [0, 0, 0] },
      { name: 'tip', parent: 'base', head: [0, 0, 0], tail: [1, 0, 0] },
    ] }],
    nodes: [{ id: 'sheet', geometry: 'sheet', material: 'fur', scale: [2, 1, 1], rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], skin: { armature: 'rig', maxInfluences: 2 } }, { id: 'fur', geometry: 'strands', material: 'fur' }],
    motion: { duration: 1, tracks: [{ kind: 'node', id: 'tip', property: 'rotation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [0, 0, turn, turn] }] }] },
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'sheet', seed: 2, count: 24, length: 0.1, segments: SEGMENTS, droop: 0, lean: 0, ...system }] },
  };
}

const subtractVectors = (first, second) => first.map((value, axis) => value - second[axis]);
const dotVectors = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
const crossVectors = (first, second) => [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];

// The triangle of the surface that holds the point (its projection falls inside): the point's height above it and its unit normal.
function containingFace(point, positions, indices) {
  let best = { height: Infinity, normal: [0, 0, 1] };
  for (let corner = 0; corner < indices.length; corner += 3) {
    const [origin, second, third] = [0, 1, 2].map(offset => Array.from(positions.subarray(indices[corner + offset] * 3, indices[corner + offset] * 3 + 3)));
    const edgeOne = subtractVectors(second, origin);
    const edgeTwo = subtractVectors(third, origin);
    const normal = crossVectors(edgeOne, edgeTwo);
    const length = Math.hypot(...normal);
    if (length < 1e-12) continue;
    const unit = normal.map(value => value / length);
    const offset = subtractVectors(point, origin);
    const height = dotVectors(offset, unit);
    const foot = offset.map((value, axis) => value - height * unit[axis]);
    const along = dotVectors(crossVectors(foot, edgeTwo), unit) / length;
    const across = dotVectors(crossVectors(edgeOne, foot), unit) / length;
    if (along >= -1e-4 && across >= -1e-4 && along + across <= 1 + 1e-4 && Math.abs(height) < Math.abs(best.height)) best = { height, normal: unit };
  }
  return best;
}

test('on a skinned sheet bent 90 degrees, roots sit on the deformed surface and strands follow the face normal', () => {
  const scene = createAgentScene(bentSheetRecipe({ skinned: true }));
  const rest = furPositions(createAgentScene(bentSheetRecipe({ skinned: true })));
  scene.sampleMotion(1);
  const sheet = scene.parts.find(part => part.name === 'sheet');
  const posed = posedVertexPositions(sheet);
  const bent = furPositions(scene);
  assert.equal(strandCount(bent), 24);
  let moved = 0;
  for (let strand = 0; strand < 24; strand++) {
    const root = ringCentre(bent, strand, 0);
    const face = containingFace(root, posed, sheet.geometry.indices);
    assert.ok(Math.abs(face.height) < EPSILON, `strand ${strand} root is ${face.height} off the posed surface`);
    const direction = ringCentre(bent, strand, 1).map((value, axis) => value - root[axis]);
    const length = Math.hypot(...direction);
    const alignment = Math.abs(dotVectors(direction, face.normal)) / length;
    assert.ok(alignment > 0.999, `strand ${strand} leaves the face at ${alignment}`);
    if (distance(root, ringCentre(rest, strand, 0)) > 0.1) moved++;
  }
  assert.ok(moved > 0, 'the posed roots moved with the surface');
});

test('skinned hair at the rest pose lies on the rest surface, and without the option it stays put', () => {
  const skinned = createAgentScene(bentSheetRecipe({ skinned: true }));
  skinned.sampleMotion(0);
  const plain = furPositions(createAgentScene(bentSheetRecipe({})));
  const atRest = furPositions(skinned);
  for (let strand = 0; strand < 24; strand++) assert.ok(distance(ringCentre(atRest, strand, 0), ringCentre(plain, strand, 0)) < EPSILON);
  const unskinned = createAgentScene(bentSheetRecipe({}));
  unskinned.sampleMotion(1);
  assert.deepEqual(Buffer.from(furPositions(unskinned).buffer), Buffer.from(plain.buffer));
});

test('skinned on a surface with no skin is refused with what to add', () => {
  assert.throws(() => createAgentScene(gridRecipe({ skinned: true })), /skinned[\s\S]*skin \{ armature \}/);
  assert.throws(() => createAgentScene(gridRecipe({ skinned: 'yes' })), /skinned[\s\S]*true or false/);
});

test('children and density are named when they are not objects, with what to pass', () => {
  for (const [field, value] of [['children', 5], ['children', null], ['density', 'fuzz'], ['density', null]]) {
    assert.throws(() => createAgentScene(gridRecipe({ [field]: value }, { weight: 1 })), new RegExp(`particles\\.systems\\[0\\]\\.${field}[\\s\\S]*plain object`));
  }
});

test('a refusal about the surface names the particle system it is in', () => {
  const recipe = gridRecipe({ density: { attribute: 'missing' } }, { weight: 1 });
  recipe.nodes.push({ id: 'fur0', geometry: 'strands', material: 'fur' });
  recipe.particles.systems.unshift({ type: 'hair', node: 'fur0', surface: 'skin', count: 5, length: 0.1, segments: SEGMENTS });
  assert.throws(() => createAgentScene(recipe), /particles\.systems\[1\]\.density\.attribute/);
});

test('editing the hair surface geometry rebuilds the hair', () => {
  const scene = createAgentScene(gridRecipe({ count: 20 }, { weight: 1 }));
  const before = Float32Array.from(furPositions(scene));
  const edit = { op: 'translate', select: { all: true }, offset: [0, 1, 0] };
  scene.apply([{ type: 'edit-mesh', geometry: 'skin', edits: [edit] }], { expectedRevision: scene.revision });
  const after = furPositions(scene);
  assert.equal(after.length, before.length);
  assert.ok(after.some((value, index) => Math.abs(value - before[index]) > 0.5), 'the hair stayed where the old surface was');
});
