import assert from 'node:assert/strict';
import test from 'node:test';
import { box, cylinder, sphere } from '../src/geometry.js';
import { meshFromGeometry, evaluateMeshStack, normalizeMeshStack } from '../src/mesh.js';
import { loadMeshBooleans } from '../src/mesh-boolean.js';
import { STACK_OPERATIONS } from '../src/mesh-operations.js';
import { MAX_SCREW_STEPS, MAX_SCREW_ITERATIONS } from '../src/mesh-generator-modifiers.js';
import { MAX_SMOOTH_ITERATIONS } from '../src/mesh-modifiers.js';
import { MAX_LAPLACIAN_ITERATIONS } from '../src/mesh-deform-modifiers.js';
import { MAX_REMESH_RESOLUTION } from '../src/mesh-remesh.js';
import { MAX_OCEAN_RESOLUTION } from '../src/mesh-ocean-modifier.js';
import { MAX_BUILD_FRAME, MAX_BUILD_SEED } from '../src/mesh-build-modifier.js';
import { MAXIMUM_NORMAL_WEIGHT } from '../src/mesh-normal-modifiers.js';
import {
  AGENT_ONLY_OPERATIONS, MODIFIERS, MODIFIER_CHOICE_GROUPS, MODIFIER_GROUP_TITLES, MODIFIER_LIMITS, MODIFIER_NAMES,
  modifierFieldValue, modifierIdOf, withModifierField,
} from '../src/studio-modifier-catalog.js';

await loadMeshBooleans();

// A sharp cube. Deformers run on it subdivided twice so they have vertices to move; UV pack/warp run after a projection
// so UVs exist; normal repair runs on a cube whose faces were flipped inward.
const cube = () => meshFromGeometry(box(0));
const stackBefore = id => {
  if (MODIFIERS[id].group === 'deform') return [{ op: 'subdivide', levels: 2 }];
  if (id === 'uv_pack' || id === 'uv_warp') return [{ op: 'uv_project', mode: 'cube', pack: false }];
  if (id === 'recalc_normals') return [{ op: 'recalc_normals', inside: true }];
  return [];
};
const resolveCutter = spec => {
  if (spec.type === 'sphere') return meshFromGeometry(sphere(spec.segments ?? 16, spec.rings ?? 12));
  if (spec.type === 'cylinder') return meshFromGeometry(cylinder(spec.segments ?? 24, 0));
  return meshFromGeometry(box(0));
};
const evalOptions = { resolveCutter, resolveJoinMesh: () => meshFromGeometry(sphere(16, 12)) };

// What a modifier can change: the counts, the positions and the per-corner and per-point data (normals, UVs, groups).
function fingerprint(mesh) {
  const attributes = {};
  for (const [domain, entries] of Object.entries(mesh.attributes ?? {})) {
    for (const [name, attribute] of Object.entries(entries ?? {})) attributes[`${domain}.${name}`] = Array.from(attribute.data, value => Math.round(value * 1e5)).join(',');
  }
  return JSON.stringify({
    vertices: mesh.vertexCount,
    faces: mesh.faceCount,
    corners: Array.from(mesh.cornerVertices),
    positions: Array.from(mesh.positions, value => Math.round(value * 1e5)),
    attributes,
  });
}

test('every stack operation of the recipe has a row in the menu or is named as agent-only with the reason', () => {
  const covered = new Set(MODIFIER_NAMES.map(id => MODIFIERS[id].op));
  for (const operation of STACK_OPERATIONS) {
    assert.ok(covered.has(operation) || Object.hasOwn(AGENT_ONLY_OPERATIONS, operation), `${operation} has no row and is not named as agent-only`);
  }
  for (const operation of [...covered, ...Object.keys(AGENT_ONLY_OPERATIONS)]) assert.ok(STACK_OPERATIONS.includes(operation), `${operation} is not a stack operation`);
  for (const operation of Object.keys(AGENT_ONLY_OPERATIONS)) assert.equal(covered.has(operation), false, `${operation} is both a row and agent-only`);
});

test('the catalog limits are the limits of the recipe', () => {
  assert.equal(MODIFIER_LIMITS.screwSteps, MAX_SCREW_STEPS);
  assert.equal(MODIFIER_LIMITS.screwIterations, MAX_SCREW_ITERATIONS);
  assert.equal(MODIFIER_LIMITS.smoothIterations, MAX_SMOOTH_ITERATIONS);
  assert.equal(MODIFIER_LIMITS.laplacianIterations, MAX_LAPLACIAN_ITERATIONS);
  assert.equal(MODIFIER_LIMITS.remeshResolution, MAX_REMESH_RESOLUTION);
  assert.equal(MODIFIER_LIMITS.oceanResolution, MAX_OCEAN_RESOLUTION);
  assert.equal(MODIFIER_LIMITS.buildFrame, MAX_BUILD_FRAME);
  assert.equal(MODIFIER_LIMITS.seed, MAX_BUILD_SEED);
  assert.equal(MODIFIER_LIMITS.normalWeight, MAXIMUM_NORMAL_WEIGHT);
  assert.doesNotThrow(() => normalizeMeshStack([{ op: 'triangulate', minVertices: MODIFIER_LIMITS.triangulateVertices }]));
  assert.throws(() => normalizeMeshStack([{ op: 'triangulate', minVertices: MODIFIER_LIMITS.triangulateVertices + 1 }]), /minVertices/);
  assert.doesNotThrow(() => normalizeMeshStack([{ op: 'displace', field: { noise: { scale: MODIFIER_LIMITS.noiseScale, seed: MODIFIER_LIMITS.seed } } }]));
  assert.throws(() => normalizeMeshStack([{ op: 'displace', field: { noise: { scale: MODIFIER_LIMITS.noiseScale + 1 } } }]), /scale/);
});

test('the menu groups hold every row once, in the group order, each group named', () => {
  assert.deepEqual(MODIFIER_CHOICE_GROUPS.map(group => group.group), Object.keys(MODIFIER_GROUP_TITLES));
  assert.deepEqual(MODIFIER_CHOICE_GROUPS.flatMap(group => group.choices.map(choice => choice.operation)).sort(), [...MODIFIER_NAMES].sort());
  for (const group of MODIFIER_CHOICE_GROUPS) assert.ok(group.choices.length > 0 && group.title.length > 0);
  assert.deepEqual(MODIFIER_CHOICE_GROUPS[0].choices.slice(0, 5).map(choice => choice.operation), ['subdivide', 'mirror', 'array', 'bevel', 'solidify'], 'the everyday five lead the menu');
});

for (const id of MODIFIER_NAMES) {
  test(`${id}: the node it adds is one the recipe takes, it edits that node again, and it changes a cube`, () => {
    const node = MODIFIERS[id].create();
    assert.doesNotThrow(() => normalizeMeshStack([node]));
    assert.equal(modifierIdOf(node), id);
    const before = evaluateMeshStack(cube(), stackBefore(id), evalOptions).mesh;
    const evaluated = evaluateMeshStack(cube(), [...stackBefore(id), node], evalOptions);
    assert.notEqual(fingerprint(evaluated.mesh), fingerprint(before), `${id} left the cube as it was`);
    assert.equal(fingerprint(evaluateMeshStack(cube(), [...stackBefore(id), node], evalOptions).mesh), fingerprint(evaluated.mesh), `${id} gives the same mesh every time`);
  });

  test(`${id}: every field takes its lowest and highest value, and a field left out reads as the recipe's default`, () => {
    const node = MODIFIERS[id].create();
    for (const field of MODIFIERS[id].fields) {
      if (field.visible && !field.visible(node)) continue;
      if (field.control === 'integer' || field.control === 'number') {
        const edges = field.exclusiveMinimum ? [field.max] : [field.min, field.max];
        for (const value of edges) assert.doesNotThrow(() => normalizeMeshStack([withModifierField(node, id, field, value)]), `${id}.${field.key} = ${value}`);
      }
      if (field.control === 'choice') {
        for (const option of field.choices) assert.doesNotThrow(() => normalizeMeshStack([withModifierField(node, id, field, option.value)]), `${id}.${field.key} = ${option.value}`);
      }
      if (field.get) continue;
      const { [field.key]: unused, ...without } = node;
      // A field the recipe needs (a bevel width, the two ends of a warp) has no default to compare with.
      let normalized;
      try {
        normalized = normalizeMeshStack([without])[0];
      } catch {
        continue;
      }
      if (normalized[field.key] === undefined) continue;
      assert.deepEqual(modifierFieldValue(without, field), normalized[field.key], `${id}.${field.key} left out`);
    }
  });
}

test('Build keeps a seed only for a random order and an axis only for an axis order', () => {
  const order = MODIFIERS.build.fields.find(field => field.key === 'order');
  const random = MODIFIERS.build.create();
  const byIndex = withModifierField(random, 'build', order, 'index');
  assert.equal(byIndex.seed, undefined);
  assert.doesNotThrow(() => normalizeMeshStack([byIndex]));
  const axisField = MODIFIERS.build.fields.find(field => field.key === 'axis');
  const alongY = withModifierField(withModifierField(byIndex, 'build', order, 'axis'), 'build', axisField, 'x');
  assert.equal(alongY.axis, 'x');
  assert.doesNotThrow(() => normalizeMeshStack([alongY]));
  assert.equal(withModifierField(alongY, 'build', order, 'random').axis, undefined);
});

test('Displace edits the scale and seed inside its noise and keeps the other noise settings', () => {
  const scale = MODIFIERS.displace.fields.find(field => field.key === 'scale');
  const seed = MODIFIERS.displace.fields.find(field => field.key === 'seed');
  const node = { op: 'displace', field: { noise: { scale: 3, seed: 0, octaves: 3 } }, strength: 0.2 };
  const edited = withModifierField(withModifierField(node, 'displace', scale, 6), 'displace', seed, 9);
  assert.deepEqual(edited.field, { noise: { scale: 6, seed: 9, octaves: 3 } });
  assert.equal(modifierFieldValue(edited, scale), 6);
  assert.equal(modifierIdOf(edited), 'displace');
  assert.equal(modifierIdOf({ op: 'displace', field: { mul: [{ noise: { scale: 2 } }, 2] } }), null, 'a field expression the panel cannot edit has no row');
});

test('the four simple deform rows are told apart by their mode, and a node a row cannot edit has none', () => {
  assert.deepEqual(['twist', 'bend', 'taper', 'stretch'].map(mode => modifierIdOf({ op: 'simple_deform', mode })), ['twist', 'bend', 'taper', 'stretch']);
  assert.equal(modifierIdOf({ op: 'remesh', voxelSize: 0.1 }), 'remesh');
  assert.equal(modifierIdOf({ op: 'skin', radius: { attr: 'radius' } }), null);
  assert.equal(modifierIdOf({ op: 'join', geometry: 'other' }), null);
});
