import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGltf } from '../src/gltf.js';
import { loadGltfMaterialVariants } from '../src/mesh.js';

const POSITIONS = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const EXTENSION = 'KHR_materials_variants';

function buildGlb(document, binary) {
  const json = new TextEncoder().encode(JSON.stringify(document));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const glb = new Uint8Array(28 + jsonLength + binary.length);
  const header = new DataView(glb.buffer);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, glb.length, true);
  header.setUint32(12, jsonLength, true);
  header.setUint32(16, 0x4e4f534a, true);
  glb.fill(32, 20, 20 + jsonLength);
  glb.set(json, 20);
  header.setUint32(20 + jsonLength, binary.length, true);
  header.setUint32(24 + jsonLength, 0x004e4942, true);
  glb.set(binary, 28 + jsonLength);
  return glb.buffer;
}

// Two triangles on two nodes. Material 0 is red and material 1 is blue. "Mapped" maps day to 1 and night to 0 and has default 0.
// "Loose" has no mapping and keeps material 0 in every look.
function variantFile({ withExtension = true, edit = () => {} } = {}) {
  const binary = new Uint8Array(POSITIONS.buffer.slice(0));
  const mappedPrimitive = { attributes: { POSITION: 0 }, material: 0 };
  if (withExtension) mappedPrimitive.extensions = { [EXTENSION]: { mappings: [{ material: 1, variants: [0] }, { material: 0, variants: [1] }] } };
  const document = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'Mapped', mesh: 0 }, { name: 'Loose', mesh: 1 }],
    meshes: [{ name: 'MappedMesh', primitives: [mappedPrimitive] }, { name: 'LooseMesh', primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ name: 'red', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], metallicFactor: 0, roughnessFactor: 0.5 } }, { name: 'blue', pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1], metallicFactor: 1, roughnessFactor: 0.25 } }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binary.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  };
  if (withExtension) {
    document.extensionsUsed = [EXTENSION];
    document.extensions = { [EXTENSION]: { variants: [{ name: 'day' }, { name: 'night' }] } };
  }
  edit(document);
  return buildGlb(document, binary);
}

const partNamed = (imported, name) => imported.parts.find(part => part.name === name);

test('the importer lists the variant names and the material each variant maps per part, in the shape exportGlb takes', async () => {
  const imported = await parseGltf(variantFile());
  assert.deepEqual(imported.variants.map(variant => variant.name), ['day', 'night']);
  const [day, night] = imported.variants;
  assert.deepEqual(Object.keys(day.materials), ['Mapped']);
  assert.deepEqual(day.materials.Mapped.color, [0, 0, 1]);
  assert.equal(day.materials.Mapped.metallic, 1);
  assert.equal(day.materials.Mapped.roughness, 0.25);
  assert.deepEqual(Object.keys(night.materials), ['Mapped']);
  assert.deepEqual(night.materials.Mapped.color, [1, 0, 0]);
  assert.equal(night.materials.Mapped.metallic, 0);
  assert.equal(imported.warnings.some(warning => warning.includes(EXTENSION)), false);
});

test('applyMaterialVariant swaps the mapped part and leaves the unmapped part on its default; restore undoes it', async () => {
  const { applyMaterialVariant, restoreDefaultMaterials } = await loadGltfMaterialVariants();
  const imported = await parseGltf(variantFile());
  const defaultMapped = partNamed(imported, 'Mapped').material;
  const defaultLoose = partNamed(imported, 'Loose').material;
  assert.deepEqual(defaultMapped.color, [1, 0, 0]);
  applyMaterialVariant(imported, 'day');
  assert.deepEqual(partNamed(imported, 'Mapped').material.color, [0, 0, 1]);
  assert.equal(partNamed(imported, 'Loose').material, defaultLoose);
  applyMaterialVariant(imported, 'night');
  assert.deepEqual(partNamed(imported, 'Mapped').material.color, [1, 0, 0]);
  applyMaterialVariant(imported, 'day');
  restoreDefaultMaterials(imported);
  assert.equal(partNamed(imported, 'Mapped').material, defaultMapped);
  assert.equal(partNamed(imported, 'Loose').material, defaultLoose);
  assert.throws(() => applyMaterialVariant(imported, 'dusk'), /"dusk" is not in the file\. Pass one of "day", "night"/);
});

test('a variant-only material is converted for the variant and the default stays', async () => {
  const imported = await parseGltf(variantFile({ edit: document => {
    document.materials.push({ name: 'green', pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] } });
    document.meshes[0].primitives[0].extensions[EXTENSION].mappings = [{ material: 2, variants: [0, 1] }];
  } }));
  assert.deepEqual(imported.variants[0].materials.Mapped.color, [0, 1, 0]);
  assert.equal(imported.variants[0].materials.Mapped, imported.variants[1].materials.Mapped);
  assert.deepEqual(partNamed(imported, 'Mapped').material.color, [1, 0, 0]);
});

test('a file without the extension has no variants key and applying one is refused', async () => {
  const { applyMaterialVariant } = await loadGltfMaterialVariants();
  const imported = await parseGltf(variantFile({ withExtension: false }));
  assert.equal('variants' in imported, false);
  assert.deepEqual(imported.parts.map(part => part.material.color), [[1, 0, 0], [1, 0, 0]]);
  assert.throws(() => applyMaterialVariant(imported, 'day'), /no material variants/);
});

test('a bad extension block is refused with the mesh, primitive and index', async () => {
  const refusals = [
    [document => { document.meshes[0].primitives[0].extensions[EXTENSION].mappings[0].variants = [5]; }, /meshes\[0\] "MappedMesh"\.primitives\[0\]\.mappings\[0\]\.variants\[0\] is 5, but the file declares 2 variant\(s\)/],
    [document => { document.meshes[0].primitives[0].extensions[EXTENSION].mappings[1].material = 9; }, /meshes\[0\] "MappedMesh"\.primitives\[0\]\.mappings\[1\]\.material is 9, but the file has 2 material\(s\)/],
    [document => { document.meshes[0].primitives[0].extensions[EXTENSION].mappings = { material: 0 }; }, /meshes\[0\] "MappedMesh"\.primitives\[0\]\.extensions\.KHR_materials_variants\.mappings must be an array/],
    [document => { document.meshes[0].primitives[0].extensions[EXTENSION].mappings[1].variants = [0]; }, /mappings\[1\]\.variants\[0\] repeats variant 0/],
    [document => { document.extensions[EXTENSION].variants = [{ name: 'a' }, { name: 'a' }]; }, /repeats the name "a"/],
    [document => { document.extensions[EXTENSION].variants = 'day'; }, /variants must be an array/],
  ];
  for (const [edit, message] of refusals) {
    await assert.rejects(parseGltf(variantFile({ edit })), { message });
  }
});

test('loadGltf returns the same variants, and applying one by name works on that result', async () => {
  const { loadGltf } = await import('../src/gltf.js');
  const { applyMaterialVariant } = await loadGltfMaterialVariants();
  const imported = await loadGltf(new Blob([variantFile()]));
  assert.deepEqual(imported.variants.map(variant => variant.name), ['day', 'night']);
  applyMaterialVariant(imported, 'day');
  assert.deepEqual(partNamed(imported, 'Mapped').material.color, [0, 0, 1]);
});
