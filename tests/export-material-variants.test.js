import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { exportGlb } from '../src/export.js';
import { box } from '../src/geometry.js';

const red = { color: [1, 0, 0], metallic: 0, roughness: 1 };
const green = { color: [0, 1, 0], metallic: 0, roughness: 0.5 };
const blue = { color: [0, 0, 1], metallic: 1, roughness: 0.25 };

function readJson(binary) {
  const view = new DataView(binary);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(binary, 20, view.getUint32(12, true))));
}

function twoParts() {
  const shift = mat4.fromTranslation(mat4.create(), [2, 0, 0]);
  return [
    { name: 'Body', geometry: box(), material: red, matrix: mat4.create() },
    { name: 'Lid', geometry: box(), material: green, matrix: shift },
  ];
}

function digest(binary) {
  return createHash('sha256').update(new Uint8Array(binary)).digest('hex');
}

test('without variants the bytes match the output recorded from origin/main', () => {
  assert.equal(digest(exportGlb(twoParts().slice(0, 1))), 'a684d1b08e5604aa517f4b346e9efdd715ff3816bac1d3eac3ad353481889d58');
  assert.equal(digest(exportGlb(twoParts())), '8222b2f051d430cccf495c14b68468c990546ae9bc913765348db4c4c2925fdf');
  const json = readJson(exportGlb(twoParts()));
  assert.equal(json.extensions, undefined);
  assert.equal(json.meshes[0].primitives[0].extensions, undefined);
});

test('variants write the root list and per-primitive mappings, merging variants that share a material', () => {
  const json = readJson(exportGlb(twoParts(), {
    variants: [
      { name: 'night', materials: { Body: blue, Lid: blue } },
      { name: 'day', materials: { Body: green } },
      { name: 'dusk', materials: { Body: blue } },
    ],
  }));
  // Materials in write order: 0 red (Body), 1 blue (Body's night variant), 2 green (Body's day variant, which Lid's own material then reuses).
  assert.deepEqual(json.extensions, { KHR_materials_variants: { variants: [{ name: 'night' }, { name: 'day' }, { name: 'dusk' }] } });
  assert.ok(json.extensionsUsed.includes('KHR_materials_variants'));
  assert.equal(json.extensionsRequired, undefined);
  assert.equal(json.materials.length, 3);
  const [bodyMesh, lidMesh] = json.meshes;
  assert.deepEqual(bodyMesh.primitives[0].extensions, {
    KHR_materials_variants: { mappings: [{ material: 1, variants: [0, 2] }, { material: 2, variants: [1] }] },
  });
  assert.deepEqual(lidMesh.primitives[0].extensions, { KHR_materials_variants: { mappings: [{ material: 1, variants: [0] }] } });
  assert.equal(bodyMesh.primitives[0].material, 0);
  assert.equal(lidMesh.primitives[0].material, 2);
});

test('a part name stands for that part material, and shared meshes with different mappings stay separate', () => {
  const geometry = box();
  const parts = [
    { name: 'A', geometry, material: red, matrix: mat4.create() },
    { name: 'B', geometry, material: red, matrix: mat4.fromTranslation(mat4.create(), [3, 0, 0]) },
  ];
  const json = readJson(exportGlb(parts, { variants: [{ name: 'other', materials: { A: green } }, { name: 'same', materials: { B: 'A' } }] }));
  assert.equal(json.meshes.length, 2);
  assert.deepEqual(json.meshes[0].primitives[0].extensions.KHR_materials_variants.mappings, [{ material: 1, variants: [0] }]);
  assert.deepEqual(json.meshes[1].primitives[0].extensions.KHR_materials_variants.mappings, [{ material: 0, variants: [1] }]);
});

test('variant refusals say what to pass', () => {
  const run = variants => exportGlb(twoParts(), { variants });
  assert.throws(() => run([]), /nonempty array/);
  assert.throws(() => run('x'), /nonempty array/);
  assert.throws(() => run(Array.from({ length: 17 }, (_, index) => ({ name: `v${index}`, materials: {} }))), /at most 16 variants, got 17/);
  assert.doesNotThrow(() => run(Array.from({ length: 16 }, (_, index) => ({ name: `v${index}`, materials: { Body: blue } }))));
  assert.throws(() => run([{ name: 'a', materials: { Body: blue } }, { name: 'a', materials: {} }]), /"a" twice/);
  assert.throws(() => run([{ name: '', materials: {} }]), /name must be a string/);
  assert.throws(() => run([{ name: 'a' }]), /needs materials/);
  assert.throws(() => run([{ name: 'a', materials: { Roof: blue } }]), /node "Roof", which is not a part. Pass one of Body, Lid/);
  assert.throws(() => run([{ name: 'a', materials: { Body: 'Roof' } }]), /material of part "Roof"/);
  assert.throws(() => run([{ name: 'a', materials: { Body: 5 } }]), /material record or the name of a part/);
  assert.throws(() => run([{ name: 'a', materials: { Body: { ...blue, alphaMode: 'weird' } } }]), /variant "a" node "Body" has a material the exporter cannot write: .*alphaMode/);
  const unwrapped = [{ name: 'Body', geometry: { ...box(), uvs: undefined }, material: red, matrix: mat4.create() }];
  assert.throws(() => exportGlb(unwrapped, { variants: [{ name: 'a', materials: { Body: { ...blue, map: { width: 1, height: 1, data: new Uint8Array(4) } } } }] }), /GLB part Body has textures but its geometry has no uvs/);
});

test('the importer reads the file back, draws the default materials and names the unread extension', async () => {
  const { parseGltf } = await import('../src/gltf.js');
  const binary = exportGlb(twoParts(), { variants: [{ name: 'night', materials: { Body: blue } }] });
  const parsed = await parseGltf(binary);
  assert.equal(parsed.parts.length, 2);
  assert.deepEqual(parsed.parts.map(part => Array.from(part.material.color).map(value => Math.round(value))), [[1, 0, 0], [0, 1, 0]]);
  assert.ok(parsed.warnings.includes('KHR_materials_variants is read on demand: pass the import to readMaterialVariants, then applyMaterialVariant by name.'));
});
