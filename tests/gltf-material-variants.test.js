import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGltf } from '../src/gltf.js';
import { loadGltfMaterialVariants } from '../src/mesh.js';

async function importWithVariants(source, options) {
  const imported = await parseGltf(source, options);
  const { readMaterialVariants } = await loadGltfMaterialVariants();
  await readMaterialVariants(imported, source, options);
  return imported;
}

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
function variantFile({ withExtension = true, edit = () => {}, extraBinary = new Uint8Array(0) } = {}) {
  const binary = new Uint8Array(Math.ceil((POSITIONS.byteLength + extraBinary.length) / 4) * 4);
  binary.set(new Uint8Array(POSITIONS.buffer.slice(0)));
  binary.set(extraBinary, POSITIONS.byteLength);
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
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: POSITIONS.byteLength }],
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
  const imported = await importWithVariants(variantFile());
  assert.deepEqual(imported.variants.map(variant => variant.name), ['day', 'night']);
  const [day, night] = imported.variants;
  assert.deepEqual(Object.keys(day.materials), ['Mapped']);
  assert.deepEqual(day.materials.Mapped.color, [0, 0, 1]);
  assert.equal(day.materials.Mapped.metallic, 1);
  assert.equal(day.materials.Mapped.roughness, 0.25);
  assert.deepEqual(Object.keys(night.materials), ['Mapped']);
  assert.deepEqual(night.materials.Mapped.color, [1, 0, 0]);
  assert.equal(night.materials.Mapped.metallic, 0);
});

test('applyMaterialVariant swaps the mapped part and leaves the unmapped part on its default; restore undoes it', async () => {
  const { applyMaterialVariant, restoreDefaultMaterials } = await loadGltfMaterialVariants();
  const imported = await importWithVariants(variantFile());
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
  const imported = await importWithVariants(variantFile({ edit: document => {
    document.materials.push({ name: 'green', pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] } });
    document.meshes[0].primitives[0].extensions[EXTENSION].mappings = [{ material: 2, variants: [0, 1] }];
  } }));
  assert.deepEqual(imported.variants[0].materials.Mapped.color, [0, 1, 0]);
  assert.equal(imported.variants[0].materials.Mapped, imported.variants[1].materials.Mapped);
  assert.deepEqual(partNamed(imported, 'Mapped').material.color, [1, 0, 0]);
});

test('the static import has no variants key, and a file without the extension lists none and refuses applying one', async () => {
  const { applyMaterialVariant, readMaterialVariants } = await loadGltfMaterialVariants();
  assert.equal('variants' in await parseGltf(variantFile()), false);
  const source = variantFile({ withExtension: false });
  const imported = await parseGltf(source);
  assert.deepEqual(await readMaterialVariants(imported, source), []);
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
    await assert.rejects(importWithVariants(variantFile({ edit })), { message });
  }
});

test('readMaterialVariants takes the Blob given to loadGltf, and applying one by name works on that result', async () => {
  const { loadGltf } = await import('../src/gltf.js');
  const { applyMaterialVariant, readMaterialVariants } = await loadGltfMaterialVariants();
  const blob = new Blob([variantFile()]);
  const imported = await loadGltf(blob);
  await readMaterialVariants(imported, blob);
  assert.deepEqual(imported.variants.map(variant => variant.name), ['day', 'night']);
  applyMaterialVariant(imported, 'day');
  assert.deepEqual(partNamed(imported, 'Mapped').material.color, [0, 0, 1]);
});

test('a source that is not the imported file is refused with the first differing part', async () => {
  const { readMaterialVariants } = await loadGltfMaterialVariants();
  const original = variantFile();
  const imported = await parseGltf(original);
  const refused = [
    [variantFile({ edit: document => { document.nodes[0].name = 'Other'; } }), /part 0 \("Mapped"\) differs from the source: the source's part is named "Other"\. Pass the same source and options/],
    [variantFile({ extraBinary: new Float32Array(9).buffer.byteLength ? new Uint8Array(36) : null, edit: document => { document.accessors[0].count = 6; delete document.accessors[0].min; delete document.accessors[0].max; document.bufferViews[0].byteLength = 72; } }), /part 0 \("Mapped"\) differs from the source: the source has 6 vertices and the import has 3/],
    [variantFile({ edit: document => { document.materials[0].name = 'crimson'; } }), /part 0 \("Mapped"\) differs from the source: the source's default material is "crimson" and the import has "red"/],
    [variantFile({ edit: document => { document.meshes[1].primitives[0].material = 1; } }), /part 1 \("Loose"\) differs from the source: the source's default material is "blue" and the import has "red"/],
  ];
  for (const [source, message] of refused) {
    await assert.rejects(readMaterialVariants(imported, source), { message });
  }
  assert.equal('variants' in imported, false);
  assert.deepEqual((await readMaterialVariants(imported, original)).map(variant => variant.name), ['day', 'night']);
});

const PAINTED_PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4AWI6k2b8H4SZGKAAAAAA//8VS4tGAAAABklEQVQDAEBuBM3uhq5wAAAAAElFTkSuQmCC', 'base64'));

function paintedVariantFile() {
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const extraBinary = new Uint8Array(uvs.byteLength + PAINTED_PNG.length);
  extraBinary.set(new Uint8Array(uvs.buffer));
  extraBinary.set(PAINTED_PNG, uvs.byteLength);
  return variantFile({ extraBinary, edit: document => {
    document.bufferViews.push({ buffer: 0, byteOffset: POSITIONS.byteLength, byteLength: uvs.byteLength }, { buffer: 0, byteOffset: POSITIONS.byteLength + uvs.byteLength, byteLength: PAINTED_PNG.length });
    document.accessors.push({ bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' });
    document.images = [{ bufferView: 2, mimeType: 'image/png' }];
    document.textures = [{ source: 0 }];
    document.materials.push({ name: 'painted', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } });
    for (const mesh of document.meshes) mesh.primitives[0].attributes.TEXCOORD_0 = 1;
    document.meshes[0].primitives[0].extensions[EXTENSION].mappings = [{ material: 2, variants: [0] }];
  } });
}

async function withCountedBitmaps(run) {
  const previousBitmap = globalThis.createImageBitmap;
  const counts = { created: 0, closed: 0 };
  globalThis.createImageBitmap = async () => {
    counts.created += 1;
    return { width: 2, height: 2, close() { counts.closed += 1; } };
  };
  try {
    return await run(counts);
  } finally {
    if (previousBitmap) globalThis.createImageBitmap = previousBitmap;
    else delete globalThis.createImageBitmap;
  }
}

test('a variant-only material with an embedded texture on a mesh with UVs keeps its map', async () => {
  await withCountedBitmaps(async () => {
    const imported = await importWithVariants(paintedVariantFile());
    const painted = imported.variants.find(variant => variant.name === 'day').materials.Mapped;
    assert.ok(painted.map, 'the variant material carries its base color map');
    assert.equal(painted.name, 'painted');
    assert.equal(partNamed(imported, 'Mapped').material.map, undefined);
    imported.dispose?.();
  });
});

test('disposing the asset releases the bitmaps of the variant layers too', async () => {
  await withCountedBitmaps(async counts => {
    const imported = await importWithVariants(paintedVariantFile());
    assert.ok(counts.created >= 1, 'the variant layer decoded the variant-only image');
    assert.equal(counts.closed, 0);
    imported.dispose();
    assert.equal(counts.closed, counts.created);
  });
});

test('a failed read releases every image it had already decoded', async () => {
  await withCountedBitmaps(async counts => {
    const imported = await parseGltf(paintedVariantFile());
    const { readMaterialVariants } = await loadGltfMaterialVariants();
    const other = variantFile({ edit: document => { document.materials[0].name = 'crimson'; } });
    await assert.rejects(readMaterialVariants(imported, other), /default material is "crimson"/);
    imported.dispose();
    assert.equal(counts.closed, counts.created);
  });
});

test('a material named like an internal marker is an authored name, not a marker', async () => {
  const imported = await importWithVariants(variantFile({ edit: document => {
    document.materials.push({ name: 'variant-marker:999:0:x' });
    document.meshes[1].primitives[0].material = 2;
  } }));
  assert.equal(partNamed(imported, 'Loose').material.name, 'variant-marker:999:0:x');
  assert.deepEqual(imported.variants.map(variant => Object.keys(variant.materials)), [['Mapped'], ['Mapped']]);
});

test('an empty or over-long default material name reads like the import does', async () => {
  const longName = 'n'.repeat(300);
  for (const name of ['', longName]) {
    const imported = await importWithVariants(variantFile({ edit: document => { document.materials[0].name = name; } }));
    assert.equal(imported.variants.length, 2);
  }
});

test('another source that differs only in a mapped primitive default colour is refused', async () => {
  const imported = await parseGltf(variantFile());
  const { readMaterialVariants } = await loadGltfMaterialVariants();
  const other = variantFile({ edit: document => { document.materials[0].pbrMetallicRoughness.baseColorFactor = [0, 1, 0, 1]; } });
  await assert.rejects(readMaterialVariants(imported, other), /part 0 \("Mapped"\) differs from the source: the source's default base colour/);
});

test('reading the variants again after applying one keeps the first defaults', async () => {
  const unnamed = variantFile({ edit: document => { for (const material of document.materials) delete material.name; } });
  const imported = await importWithVariants(unnamed);
  const { applyMaterialVariant, readMaterialVariants, restoreDefaultMaterials } = await loadGltfMaterialVariants();
  const redColor = [...partNamed(imported, 'Mapped').material.color];
  applyMaterialVariant(imported, 'day');
  await readMaterialVariants(imported, unnamed);
  restoreDefaultMaterials(imported);
  assert.deepEqual(partNamed(imported, 'Mapped').material.color, redColor);
});

test('a null or false extension block is refused, and a missing one gives an empty list', async () => {
  const { readMaterialVariants } = await loadGltfMaterialVariants();
  for (const block of [null, false]) {
    const source = variantFile({ edit: document => { document.extensions[EXTENSION] = block; } });
    await assert.rejects(readMaterialVariants(await parseGltf(source), source), /variants must be an array/);
  }
});

function sharedMeshFile(edit) {
  return variantFile({ edit: document => {
    document.nodes = [{ name: 'A', mesh: 0 }, { name: 'B', mesh: 0 }, { name: 'C', mesh: 0 }];
    document.scenes[0].nodes = [0, 1, 2];
    document.meshes = [document.meshes[0]];
    edit?.(document);
  } });
}

test('a variant applies to every node that shares the mapped mesh and restore undoes all of them', async () => {
  const imported = await importWithVariants(sharedMeshFile());
  const { applyMaterialVariant, restoreDefaultMaterials } = await loadGltfMaterialVariants();
  assert.deepEqual(imported.parts.map(part => part.material.name), ['red', 'red', 'red']);
  applyMaterialVariant(imported, 'day');
  assert.deepEqual(imported.parts.map(part => part.material.name), ['blue', 'blue', 'blue']);
  assert.deepEqual(imported.variants.find(variant => variant.name === 'day').materials && Object.keys(imported.variants.find(variant => variant.name === 'day').materials), ['A', 'B', 'C']);
  restoreDefaultMaterials(imported);
  assert.deepEqual(imported.parts.map(part => part.material.name), ['red', 'red', 'red']);
});

test('a shared mesh with two primitives maps each primitive on its own across all its nodes', async () => {
  const imported = await importWithVariants(sharedMeshFile(document => {
    const second = { attributes: { POSITION: 0 }, material: 0, extensions: { [EXTENSION]: { mappings: [{ material: 1, variants: [1] }] } } };
    document.meshes[0].primitives.push(second);
  }));
  const { applyMaterialVariant } = await loadGltfMaterialVariants();
  assert.equal(imported.parts.length, 6);
  const names = () => imported.parts.map(part => part.material.name).join(',');
  applyMaterialVariant(imported, 'day');
  assert.equal(names(), 'blue,red,blue,red,blue,red');
  applyMaterialVariant(imported, 'night');
  assert.equal(names(), 'red,blue,red,blue,red,blue');
});
