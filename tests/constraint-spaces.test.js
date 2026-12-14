import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mat4, quat, vec3 } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { createSpaceConverter } from '../src/constraint-spaces.js';
import { createNodeConstraintEvaluator, normalizeConstraints } from '../src/node-constraints.js';

const DEGREES = Math.PI / 180;
const turn = (axis, degrees) => Array.from(quat.setAxisAngle(new Float64Array(4), vec3.normalize(new Float64Array(3), axis), degrees * DEGREES));
const cosine30 = Math.cos(30 * DEGREES);
const sine30 = Math.sin(30 * DEGREES);

function closeTo(actual, expected, label, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length, label);
  expected.forEach((value, index) => {
    assert.ok(Math.abs(actual[index] - value) <= tolerance, `${label}: ${JSON.stringify(Array.from(actual))} vs ${JSON.stringify(expected)}`);
  });
}

function evaluate(hierarchy, constraintInputs, bases = new Map(), armatures = []) {
  const ids = new Set(hierarchy.map(node => node.id));
  const constraints = normalizeConstraints(constraintInputs, ids, ids, new Map(), armatures);
  return createNodeConstraintEvaluator({ hierarchy, constraints }).evaluate(0, bases).nodes;
}

const rotationColumns = frame => Array.from(mat4.fromQuat(new Float64Array(16), frame.rotation)).filter((_, index) => index % 4 !== 3 && index < 11);

test('existing world and local constraints keep their exact output (digest pinned from origin/main)', () => {
  const hierarchy = [
    { id: 'group', translation: [10, 0, 0] },
    { id: 'owner', parent: 'group', translation: [1, 2, 3] },
    { id: 'target', translation: [4, 5, 6] },
  ];
  const cases = [
    [{ type: 'copy_location', node: 'owner', target: 'target', axes: ['x', 'z'] }, [-6, 2, 6]],
    [{ type: 'copy_location', node: 'owner', target: 'target', axes: ['x', 'z'], space: 'local' }, [4, 2, 6]],
    [{ type: 'limit_location', node: 'owner', x: [0, 5] }, [-5, 2, 3]],
    [{ type: 'limit_location', node: 'owner', y: [3, 4], space: 'local' }, [1, 3, 3]],
  ];
  const results = cases.map(([constraint]) => Array.from(evaluate(hierarchy, [constraint]).get('owner').translation));
  cases.forEach(([constraint, expected], index) => closeTo(results[index], expected, JSON.stringify(constraint), 0));
  assert.equal(createHash('sha256').update(JSON.stringify(results)).digest('hex'), 'f89f2d2dcf7825d225751b588638fc2e55df3a2f52d89f015eb9309c4c6ea2ad');
});

test('normalizing a constraint with a plain space keeps the original shape', () => {
  const ids = new Set(['a', 'b']);
  const [plain] = normalizeConstraints([{ type: 'copy_location', node: 'a', target: 'b', space: 'local' }], ids, ids);
  assert.equal(plain.space, 'local');
  assert.equal(plain.ownerSpace, undefined);
  const [defaulted] = normalizeConstraints([{ type: 'copy_location', node: 'a', target: 'b' }], ids, ids);
  assert.equal(defaulted.space, 'world');
});

// The bone B is turned 90 degrees about z at rest. The target T is posed 30 degrees about x, and the constraint copies
// that x rotation onto B. In local space B's channels are measured along its own axes, so the turn is about B's own x,
// which is the parent's +y: result = Ry(30) * Rz(90), columns (0,1,0), (-cos30,0,sin30), (sin30,0,cos30).
// In local_with_parent they are measured along the parent's axes, so the turn is about the parent's x:
// result = Rx(30) * Rz(90), columns (0,cos30,sin30), (-1,0,0), (0,-sin30,cos30).
const boneRig = [
  { id: 'parent', translation: [3, 0, 0], rotation: turn([0, 1, 0], 90) },
  { id: 'bone', parent: 'parent', rotation: turn([0, 0, 1], 90) },
  { id: 'target' },
];
const targetPosed = new Map([['target', { rotation: turn([1, 0, 0], 30) }]]);
const copyX = extra => ({ type: 'copy_rotation', node: 'bone', target: 'target', axes: ['x'], ...extra });

test('copy_rotation in local turns about the bone own x, in local_with_parent about the parent x', () => {
  const local = evaluate(boneRig, [copyX({ space: 'local' })], targetPosed).get('bone');
  closeTo(rotationColumns(local), [0, 1, 0, -cosine30, 0, sine30, sine30, 0, cosine30], 'local');
  const withParent = evaluate(boneRig, [copyX({ space: 'local_with_parent' })], targetPosed).get('bone');
  closeTo(rotationColumns(withParent), [0, cosine30, sine30, -1, 0, 0, 0, -sine30, cosine30], 'local_with_parent');
});

test('the generic path matches the original local path, and owner and target spaces are independent', () => {
  const original = evaluate(boneRig, [copyX({ space: 'local' })], targetPosed).get('bone');
  const generic = evaluate(boneRig, [copyX({ ownerSpace: 'local', targetSpace: 'local' })], targetPosed).get('bone');
  closeTo(generic.rotation, Array.from(original.rotation), 'ownerSpace and targetSpace local');
  // Target read in local_with_parent (its rest is the identity, so it equals local), owner still in local.
  const mixed = evaluate(boneRig, [copyX({ ownerSpace: 'local', targetSpace: 'local_with_parent' })], targetPosed).get('bone');
  closeTo(mixed.rotation, Array.from(original.rotation), 'local owner, local_with_parent target');
  // Owner in local_with_parent, target in world: the target's world x turn is 30 degrees about world x.
  const worldTarget = evaluate(boneRig, [copyX({ ownerSpace: 'local_with_parent', targetSpace: 'world' })], targetPosed).get('bone');
  closeTo(rotationColumns(worldTarget), [0, cosine30, sine30, -1, 0, 0, 0, -sine30, cosine30], 'local_with_parent owner, world target');
});

// The space object is turned 90 degrees about y at the origin, so its +x points along world (0, 0, -1).
const spaceRig = [
  { id: 'frame', rotation: turn([0, 1, 0], 90) },
  { id: 'owner' },
  { id: 'target', translation: [1, 0, 0] },
];
const inFrame = { type: 'custom', node: 'frame' };

test('copy_location in a custom space moves the owner along the space object x, to world (0, 0, -1)', () => {
  const owner = evaluate(spaceRig, [{ type: 'copy_location', node: 'owner', target: 'target', ownerSpace: inFrame }]).get('owner');
  closeTo(owner.translation, [0, 0, -1], 'custom owner space');
  const unrotated = evaluate(spaceRig, [{ type: 'copy_location', node: 'owner', target: 'target' }]).get('owner');
  closeTo(unrotated.translation, [1, 0, 0], 'world copy for comparison');
});

test('a custom target space reads the target in the space object frame', () => {
  const shifted = [{ id: 'frame', translation: [5, 0, 0], rotation: turn([0, 1, 0], 90) }, ...spaceRig.slice(1)];
  // The owner at the origin is (0, 0, -5) in the frame and the target at world (1, 0, 0) is (0, 0, -4). Copying z in the
  // frame sets the owner to (0, 0, -4) in the frame, which is world (5, 0, 0) + (-4, 0, 0) = (1, 0, 0).
  const both = evaluate(shifted, [{ type: 'copy_location', node: 'owner', target: 'target', axes: ['z'], space: inFrame }]).get('owner');
  closeTo(both.translation, [1, 0, 0], 'both spaces custom');
  const targetOnly = evaluate(shifted, [{ type: 'copy_location', node: 'owner', target: 'target', axes: ['z'], targetSpace: inFrame }]).get('owner');
  closeTo(targetOnly.translation, [0, 0, -4], 'only the target read in the frame, written into world z');
});

test('limit_location in a custom space clamps along the space object axes', () => {
  const rig = [spaceRig[0], { id: 'owner', translation: [0, 0, -3] }];
  // World (0, 0, -3) is (3, 0, 0) in the frame; x limited to [0, 1] gives (1, 0, 0), which is world (0, 0, -1).
  const clamped = evaluate(rig, [{ type: 'limit_location', node: 'owner', x: [0, 1], space: inFrame }]).get('owner');
  closeTo(clamped.translation, [0, 0, -1], 'frame x clamp');
  const worldClamp = evaluate(rig, [{ type: 'limit_location', node: 'owner', x: [0, 1] }]).get('owner');
  closeTo(worldClamp.translation, [0, 0, -3], 'the same range on world x leaves it');
});

function roundTripView() {
  const restLocals = [
    mat4.fromRotationTranslationScale(new Float64Array(16), turn([0, 0, 1], 90), [1, 2, 3], [1, 1, 1]),
    mat4.fromRotationTranslationScale(new Float64Array(16), turn([1, 1, 0], 40), [0, 1, 0], [2, 1, 3]),
    mat4.fromRotationTranslationScale(new Float64Array(16), turn([0, 1, 1], -70), [-4, 0, 2], [1, 1, 1]),
  ];
  const poses = [
    mat4.fromRotationTranslationScale(new Float64Array(16), turn([1, 0, 0], 25), [0.5, 0, 0], [1, 1, 1]),
    mat4.fromRotationTranslationScale(new Float64Array(16), turn([0, 1, 0], -35), [0, 0.25, 0], [1, 1.5, 1]),
    mat4.fromRotationTranslationScale(new Float64Array(16), turn([0, 0, 1], 80), [0, 0, -1], [1, 1, 1]),
  ];
  const locals = restLocals.map((rest, index) => mat4.multiply(new Float64Array(16), rest, poses[index]));
  const worlds = [locals[0]];
  worlds.push(mat4.multiply(new Float64Array(16), worlds[0], locals[1]));
  worlds.push(mat4.multiply(new Float64Array(16), worlds[1], locals[2]));
  const parents = [-1, 0, 1];
  const view = { worlds, localMatrix: index => locals[index], parentWorld: index => (parents[index] < 0 ? mat4.create() : worlds[parents[index]]) };
  const converter = createSpaceConverter({
    indexById: new Map([['a', 0], ['b', 1], ['c', 2]]),
    restMatrices: restLocals,
    restRotations: [turn([0, 0, 1], 90), turn([1, 1, 0], 40), turn([0, 1, 1], -70)].map(rotation => mat4.fromQuat(new Float64Array(16), rotation)),
  });
  return { view, converter, locals, poses, restLocals };
}

test('converting into a space and back is the identity to 1e-9 for every space and node', () => {
  const { view, converter } = roundTripView();
  const specs = ['world', 'local', 'local_with_parent', { type: 'custom', node: 'a' }, { type: 'custom', node: 'c' }];
  for (const spec of specs) {
    for (let index = 0; index < 3; index++) {
      const inside = converter.into(spec, index, view);
      closeTo(converter.out(spec, index, inside, view), Array.from(view.worlds[index]), `${JSON.stringify(spec)} node ${index}`);
    }
  }
});

test('local_with_parent is Rrot * P * inverse(Rrot) and is the identity at rest', () => {
  const { view, converter, poses, restLocals } = roundTripView();
  const rotationOfRest = mat4.fromQuat(new Float64Array(16), turn([1, 1, 0], 40));
  const expected = [rotationOfRest, poses[1], mat4.invert(new Float64Array(16), rotationOfRest)].reduce((product, matrix) => mat4.multiply(new Float64Array(16), product, matrix));
  closeTo(converter.into('local_with_parent', 1, view), Array.from(expected), 'node b');
  const atRest = { ...view, localMatrix: index => restLocals[index] };
  closeTo(converter.into('local_with_parent', 1, atRest), Array.from(mat4.create()), 'rest gives the identity');
});

test('a node with an identity rest has the same local_with_parent and local matrix', () => {
  const rig = [{ id: 'root', translation: [1, 0, 0], rotation: turn([0, 1, 0], 33) }, { id: 'owner' }, { id: 'target' }];
  const bases = new Map([['owner', { translation: [0, 2, 0], rotation: turn([0, 0, 1], 20) }], ['target', { translation: [0, 0, 4] }]]);
  const constraint = { type: 'copy_location', node: 'owner', target: 'target', axes: ['z'] };
  const withParent = evaluate(rig.map(node => (node.id === 'root' ? node : { ...node, parent: 'root' })), [{ ...constraint, space: 'local_with_parent' }], bases).get('owner');
  const local = evaluate(rig.map(node => (node.id === 'root' ? node : { ...node, parent: 'root' })), [{ ...constraint, space: 'local' }], bases).get('owner');
  closeTo(withParent.translation, Array.from(local.translation), 'translation');
  closeTo(withParent.rotation, Array.from(local.rotation), 'rotation');
});

test('every constraint that takes a space accepts the new spaces through the evaluator', () => {
  const rig = [{ id: 'frame', rotation: turn([0, 1, 0], 90) }, { id: 'owner', translation: [1, 2, 3], scale: [2, 2, 2] }, { id: 'target', translation: [4, 5, 6], scale: [3, 3, 3] }];
  const types = [
    { type: 'copy_location', target: 'target' },
    { type: 'copy_rotation', target: 'target' },
    { type: 'copy_scale', target: 'target' },
    { type: 'limit_location', x: [0, 1] },
    { type: 'limit_rotation', y: [-10, 10] },
    { type: 'limit_scale', x: [1, 1.5] },
    { type: 'transformation', target: 'target', source: 'translation', destination: 'scale', map: ['x', 'y', 'z'], fromMin: [0, 0, 0], fromMax: [10, 10, 10], toMin: [1, 1, 1], toMax: [2, 2, 2] },
    { type: 'action', target: 'target', source: 'translation', axis: 'x', min: 0, max: 10, destination: 'translation', keys: [{ at: 0, value: [0, 0, 0] }, { at: 1, value: [1, 1, 1] }] },
    { type: 'maintain_volume' },
  ];
  for (const base of types) {
    for (const spec of ['local_with_parent', inFrame]) {
      const constraint = { node: 'owner', ...base };
      const hasTarget = base.target !== undefined;
      const poses = [{ ...constraint, ownerSpace: spec }, ...(hasTarget ? [{ ...constraint, targetSpace: spec }, { ...constraint, space: spec }] : [{ ...constraint, space: spec }])];
      for (const input of poses) {
        const node = evaluate(rig, [input]).get('owner');
        assert.ok([...node.translation, ...node.rotation, ...node.scale].every(Number.isFinite), JSON.stringify(input));
      }
    }
  }
});

test('a space object that is the owner, or under the owner, is refused with what to pass', () => {
  const rig = [{ id: 'owner' }, { id: 'child', parent: 'owner' }, { id: 'grandchild', parent: 'child' }, { id: 'other' }, { id: 'target' }];
  const copy = space => [{ type: 'copy_location', node: 'owner', target: 'target', ownerSpace: space }];
  assert.throws(() => evaluate(rig, copy({ type: 'custom', node: 'owner' })), /ownerSpace space object, which is the constrained node itself.*Pass another node/);
  assert.throws(() => evaluate(rig, copy({ type: 'custom', node: 'grandchild' })), /sits under the constrained node owner/);
  assert.throws(() => evaluate(rig, [{ type: 'copy_location', node: 'owner', target: 'target', targetSpace: { type: 'custom', node: 'child' } }]), /targetSpace space object, which sits under/);
  const accepted = evaluate([{ id: 'owner', parent: 'other' }, { id: 'other' }, { id: 'target' }], copy({ type: 'custom', node: 'other' }));
  assert.ok(accepted.has('owner'), 'an ancestor of the owner is a fine space object');
});

test('bad space values name the allowed spaces and how to pass a custom one', () => {
  const rig = [{ id: 'owner' }, { id: 'target' }];
  const fail = (input, pattern) => assert.throws(() => evaluate(rig, [{ type: 'copy_location', node: 'owner', target: 'target', ...input }]), pattern);
  fail({ space: 'pose' }, /space must be one of world, local, local_with_parent, custom/);
  fail({ ownerSpace: 'custom' }, /custom needs the space object: pass \{ "type": "custom", "node"/);
  fail({ ownerSpace: { type: 'custom', node: 'missing' } }, /needs the ID of a node in this recipe; got "missing"/);
  fail({ ownerSpace: { type: 'custom', node: 'target', depth: 2 } }, /unknown field "depth"/);
  fail({ targetSpace: 'local', headTail: 0.5, boneLength: 1 }, /headTail reads the target in world space/);
  assert.throws(() => evaluate(rig, [{ type: 'limit_location', node: 'owner', x: [0, 1], targetSpace: 'local' }]), /Unknown or unsupported Motion constraint 0 field: targetSpace/);
});

test('a custom space can name a bone by armature and bone', () => {
  const armatures = [{ id: 'rig', prefix: 'rig-', bones: [{ name: 'arm' }] }];
  const rig = [{ id: 'rig-arm', rotation: turn([0, 1, 0], 90) }, { id: 'owner', translation: [0, 0, -3] }];
  const owner = evaluate(rig, [{ type: 'limit_location', node: 'owner', x: [0, 1], space: { type: 'custom', id: 'rig', bone: 'arm' } }], new Map(), armatures).get('owner');
  closeTo(owner.translation, [0, 0, -1], 'bone space clamp');
  assert.throws(() => evaluate(rig, [{ type: 'limit_location', node: 'owner', x: [0, 1], space: { type: 'custom', id: 'rig', bone: 'leg' } }], new Map(), armatures), /bone "leg" is not in armature "rig"/);
});

test('the same input gives the same bytes', () => {
  const input = [copyX({ ownerSpace: 'local_with_parent', targetSpace: inFrame }), { type: 'limit_location', node: 'bone', x: [-1, 1], space: inFrame }];
  const rig = [...boneRig, { id: 'frame', rotation: turn([0, 1, 0], 90) }];
  const digest = () => createHash('sha256').update(JSON.stringify([...evaluate(rig, input, targetPosed)].map(([id, frame]) => [id, ...Object.values(frame).map(part => Array.from(part))]))).digest('hex');
  assert.equal(digest(), digest());
});

test('a recipe with a custom owner space places the node in the built scene', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.6, 0.6] }],
    nodes: [
      { id: 'frame', geometry: 'box', material: 'paint', rotation: turn([0, 1, 0], 90) },
      { id: 'owner', geometry: 'box', material: 'paint' },
      { id: 'target', geometry: 'box', material: 'paint', translation: [1, 0, 0] },
    ],
    motion: { duration: 1, tracks: [], constraints: [{ node: 'owner', type: 'copy_location', target: 'target', ownerSpace: { type: 'custom', node: 'frame' } }] },
  });
  scene.sampleMotion(0);
  closeTo(Array.from(scene.parts.find(part => part.name === 'owner').matrix).slice(12, 15), [0, 0, -1], 'owner position', 1e-6);
});

test('a custom space is read where its owner constraint sits in the list, and two nodes may use each other as space', () => {
  const rig = [
    { id: 'driver', rotation: turn([0, 1, 0], 90) },
    { id: 'owner' },
    { id: 'goal', translation: [1, 0, 0] },
    { id: 'mover', translation: [3, 0, 0] },
  ];
  const moveDriver = { type: 'copy_location', node: 'driver', target: 'mover' };
  const placeOwner = { type: 'copy_location', node: 'owner', target: 'goal', ownerSpace: { type: 'custom', node: 'driver' } };
  // The goal's x of 1 is read along the driver's x axis, which a 90 degree turn about y points at world (0, 0, -1).
  closeTo(evaluate(rig, [placeOwner, moveDriver]).get('owner').translation, [0, 0, -1], 'driver still at the origin');
  closeTo(evaluate(rig, [moveDriver, placeOwner]).get('owner').translation, [3, 0, -1], 'driver already moved to (3, 0, 0)');
  const mutual = [
    { type: 'copy_location', node: 'driver', target: 'goal', ownerSpace: { type: 'custom', node: 'owner' } },
    placeOwner,
  ];
  assert.doesNotThrow(() => evaluate(rig, mutual), 'two constraints using each other as space run in list order');
});

test('a location constraint in a stretched custom frame keeps the owner rotation and scale', () => {
  const turned = Array.from(quat.setAxisAngle(new Float64Array(4), [0, 0, 1], 45 * DEGREES));
  const rig = [{ id: 'frame', scale: [2, 1, 1] }, { id: 'owner', rotation: turned }];
  const inFrame = { type: 'custom', node: 'frame' };
  for (const constraint of [{ type: 'limit_location', node: 'owner', x: [-10, 10], ownerSpace: inFrame }]) {
    const owner = evaluate(rig, [constraint]).get('owner');
    closeTo(owner.rotation, turned, 'rotation is unchanged');
    closeTo(owner.scale, [1, 1, 1], 'scale is unchanged');
  }
});

test('a constraint that reads its target point does not move the owner parent frame', () => {
  const rig = [{ id: 'parent' }, { id: 'owner', parent: 'parent' }];
  const owner = evaluate(rig, [{ type: 'copy_location', node: 'owner', target: 'parent', ownerSpace: 'local', targetSpace: 'world', headTail: 1, boneLength: 2 }]).get('owner');
  closeTo(owner.translation, [0, 2, 0], 'the owner sits at the tail of its parent bone');
});

test('geometry_attribute that applies only the position in a stretched custom frame keeps the owner rotation and scale', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'sheet', type: 'plane', segments: 1 }, { id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.6, 0.6] }],
    nodes: [
      { id: 'frame', scale: [2, 1, 1] },
      { id: 'owner', geometry: 'box', material: 'paint', rotation: turn([0, 0, 1], 45) },
      { id: 'target', geometry: 'sheet', material: 'paint', translation: [1, 2, 3] },
    ],
    motion: { duration: 1, tracks: [], constraints: [{ node: 'owner', type: 'geometry_attribute', target: 'target', apply: ['position'], ownerSpace: { type: 'custom', node: 'frame' } }] },
  });
  scene.sampleMotion(0);
  const matrix = scene.parts.find(part => part.name === 'owner').matrix;
  const root = Math.SQRT1_2;
  closeTo(matrix.slice(0, 3), [root, root, 0], 'x axis keeps the 45 degree turn at scale 1', 1e-6);
  closeTo(matrix.slice(4, 7), [-root, root, 0], 'y axis keeps the 45 degree turn at scale 1', 1e-6);
});
