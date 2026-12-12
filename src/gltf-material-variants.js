// KHR_materials_variants on import: the file keeps each primitive's own material and names looks that swap a material per primitive.
// The listed variants have the shape exportGlb takes in options.variants, so an import followed by an export round-trips.
// Nothing here is in the static import path: parseGltf ignores the extension and readMaterialVariants reads it on demand.
export const MATERIAL_VARIANTS_EXTENSION = 'KHR_materials_variants';
export const MAX_IMPORTED_MATERIAL_VARIANTS = 256;

const stateByImported = new WeakMap();

function meshLabel(document, meshIndex) {
  const name = document.meshes[meshIndex]?.name;
  return typeof name === 'string' && name ? `meshes[${meshIndex}] "${name}"` : `meshes[${meshIndex}]`;
}

function readVariantNames(document) {
  const block = document.extensions[MATERIAL_VARIANTS_EXTENSION];
  const list = block?.variants;
  if (!Array.isArray(list)) throw new TypeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: extensions.${MATERIAL_VARIANTS_EXTENSION}.variants must be an array of { name }. Pass the list of named variants.`);
  if (list.length > MAX_IMPORTED_MATERIAL_VARIANTS) throw new RangeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: the file declares ${list.length} variants and the importer reads at most ${MAX_IMPORTED_MATERIAL_VARIANTS}. Pass a file with fewer.`);
  const names = [];
  list.forEach((variant, index) => {
    const name = variant?.name;
    if (typeof name !== 'string' || name.length === 0 || name.length > 128) throw new TypeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: variants[${index}].name must be a string of 1 to 128 characters.`);
    if (names.includes(name)) throw new RangeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: variants[${index}] repeats the name "${name}". Give each variant its own name.`);
    names.push(name);
  });
  return names;
}

function readPrimitiveMappings(document, meshIndex, primitiveIndex, variantCount) {
  const where = `${meshLabel(document, meshIndex)}.primitives[${primitiveIndex}]`;
  const block = document.meshes[meshIndex].primitives[primitiveIndex].extensions?.[MATERIAL_VARIANTS_EXTENSION];
  if (block === undefined) return null;
  if (!Array.isArray(block?.mappings)) throw new TypeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: ${where}.extensions.${MATERIAL_VARIANTS_EXTENSION}.mappings must be an array of { material, variants }.`);
  const materialByVariant = new Map();
  block.mappings.forEach((mapping, mappingIndex) => {
    const at = `${where}.mappings[${mappingIndex}]`;
    const material = mapping?.material;
    if (!Number.isInteger(material) || material < 0 || material >= (document.materials?.length ?? 0)) {
      throw new RangeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: ${at}.material is ${JSON.stringify(material)}, but the file has ${document.materials?.length ?? 0} material(s). Pass an index from 0 to ${(document.materials?.length ?? 0) - 1}.`);
    }
    if (!Array.isArray(mapping.variants)) throw new TypeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: ${at}.variants must be an array of variant indices.`);
    mapping.variants.forEach((variantIndex, position) => {
      if (!Number.isInteger(variantIndex) || variantIndex < 0 || variantIndex >= variantCount) {
        throw new RangeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: ${at}.variants[${position}] is ${JSON.stringify(variantIndex)}, but the file declares ${variantCount} variant(s). Pass an index from 0 to ${variantCount - 1}.`);
      }
      if (materialByVariant.has(variantIndex)) throw new RangeError(`glTF ${MATERIAL_VARIANTS_EXTENSION}: ${at}.variants[${position}] repeats variant ${variantIndex}, which ${where} already maps. Map each variant once per primitive.`);
      materialByVariant.set(variantIndex, material);
    });
  });
  return materialByVariant;
}

function readMaterialVariantPlan(document) {
  const names = readVariantNames(document);
  const byPrimitive = new Map();
  (document.meshes ?? []).forEach((mesh, meshIndex) => {
    (mesh.primitives ?? []).forEach((primitive, primitiveIndex) => {
      const materialByVariant = readPrimitiveMappings(document, meshIndex, primitiveIndex, names.length);
      if (materialByVariant) byPrimitive.set(`${meshIndex}:${primitiveIndex}`, materialByVariant);
    });
  });
  return { names, byPrimitive };
}

function distinctMaterials(materialByVariant) {
  return [...new Set(materialByVariant.values())];
}

async function readSourceBytes(source) {
  if (typeof source?.arrayBuffer === 'function') return source.arrayBuffer();
  if (source instanceof ArrayBuffer || typeof source === 'string') return source;
  throw new TypeError('readMaterialVariants expects the ArrayBuffer or glTF JSON string given to parseGltf, or a File or Blob. Pass the same source.');
}

function isGlb(bytes) {
  return bytes.byteLength >= 20 && new DataView(bytes).getUint32(0, true) === 0x46546c67;
}

function documentOf(bytes) {
  if (typeof bytes === 'string') return JSON.parse(bytes);
  if (!isGlb(bytes)) return JSON.parse(new TextDecoder().decode(bytes));
  return JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, new DataView(bytes).getUint32(12, true))));
}

// Writes the edited document back in the container the source came in and keeps every other chunk byte for byte.
function sourceWith(bytes, document) {
  const text = JSON.stringify(document);
  if (typeof bytes === 'string') return text;
  const json = new TextEncoder().encode(text);
  if (!isGlb(bytes)) return json.buffer;
  const view = new DataView(bytes);
  const rest = new Uint8Array(bytes, 20 + view.getUint32(12, true));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const glb = new Uint8Array(20 + jsonLength + rest.length);
  const header = new DataView(glb.buffer);
  glb.set(new Uint8Array(bytes, 0, 20));
  header.setUint32(8, glb.length, true);
  header.setUint32(12, jsonLength, true);
  glb.fill(32, 20, 20 + jsonLength);
  glb.set(json, 20);
  glb.set(rest, 20 + jsonLength);
  return glb.buffer;
}

// A marker prefix no authored material name starts with, so a material that is named like a marker is never read as one.
function markerPrefixFor(document) {
  const names = (document.materials ?? []).map(material => (typeof material?.name === 'string' ? material.name : ''));
  let prefix = 'variant-marker:';
  while (names.some(name => name.startsWith(prefix))) prefix = `variant-marker-${prefix.length}:`;
  return prefix;
}

// Layer n gives every mapped primitive its n-th distinct variant material under a marker name, so one import per layer decodes the variant materials with their textures.
function layerDocument(document, plan, layer, prefix) {
  const copy = structuredClone(document);
  const markerIndexes = new Map();
  for (const [key, materialByVariant] of plan.byPrimitive) {
    const choices = distinctMaterials(materialByVariant);
    const material = choices[Math.min(layer, choices.length - 1)];
    const [meshIndex, primitiveIndex] = key.split(':').map(Number);
    const markerKey = `${key}:${material}`;
    if (!markerIndexes.has(markerKey)) {
      markerIndexes.set(markerKey, copy.materials.length);
      copy.materials.push({ ...document.materials[material], name: `${prefix}${markerKey}` });
    }
    copy.meshes[meshIndex].primitives[primitiveIndex].material = markerIndexes.get(markerKey);
  }
  return copy;
}

function markedPrimitiveKey(part, prefix) {
  const name = part.material.name;
  if (typeof name !== 'string' || !name.startsWith(prefix)) return null;
  return name.slice(prefix.length).split(':').slice(0, 2).join(':');
}

function sameColor(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Math.abs(value - right[index]) < 1e-6);
}

function describeDifference(index, imported, what) {
  return `readMaterialVariants: part ${index} ("${imported.name}") differs from the source: ${what}. Pass the same source and options that were given to the importer.`;
}

// The baseline is the source imported as it is, so its parts must be the parts of `imported` (on their default materials); a source that is another file of the same shape would attach the wrong looks.
function assertSameImport(defaults, imported, baseline) {
  imported.parts.forEach((part, index) => {
    const again = baseline.parts[index];
    const defaultMaterial = defaults[index];
    if (again.name !== part.name) throw new RangeError(describeDifference(index, part, `the source's part is named "${again.name}"`));
    const vertexCount = again.geometry.positions.length / 3;
    const importedVertexCount = part.geometry.positions.length / 3;
    if (vertexCount !== importedVertexCount) throw new RangeError(describeDifference(index, part, `the source has ${vertexCount} vertices and the import has ${importedVertexCount}`));
    if (again.geometry.indices.length !== part.geometry.indices.length) throw new RangeError(describeDifference(index, part, `the source has ${again.geometry.indices.length} indices and the import has ${part.geometry.indices.length}`));
    if ((again.material.name ?? undefined) !== (defaultMaterial.name ?? undefined)) throw new RangeError(describeDifference(index, part, `the source's default material is ${JSON.stringify(again.material.name)} and the import has ${JSON.stringify(defaultMaterial.name)}`));
    if (defaultMaterial.color && again.material.color && !sameColor(defaultMaterial.color, again.material.color)) throw new RangeError(describeDifference(index, part, `the source's default base colour is ${JSON.stringify(again.material.color)} and the import has ${JSON.stringify(defaultMaterial.color)}`));
  });
}

function withOriginalName(record, definition) {
  if (typeof definition.name === 'string' && definition.name) record.name = definition.name.slice(0, 256);
  else delete record.name;
  return record;
}

/**
 * Lists the material variants of a file that parseGltf or loadGltf imported, as `[{ name, materials: { <part name>: <material record> } }]` (the shape exportGlb takes in
 * options.variants), and attaches the list to `imported` as `variants` so applyMaterialVariant can use it. Pass the source and options you gave the importer: the ArrayBuffer or glTF JSON string,
 * or the File or Blob given to loadGltf, with the same `resources`. A file without the extension gives an empty list. A bad extension block is refused with the mesh, primitive and index.
 * A material that only a variant uses is decoded with its textures. Glass thickness is not derived for it.
 */
export async function readMaterialVariants(imported, source, options = {}) {
  const bytes = await readSourceBytes(source);
  const document = documentOf(bytes);
  if (!document.extensions || !(MATERIAL_VARIANTS_EXTENSION in document.extensions)) return [];
  const plan = readMaterialVariantPlan(document);
  const { parseGltf } = await import('./gltf.js');
  const { sharedTextures, strict, ...importOptions } = options;
  const layerCount = Math.max(1, ...[...plan.byPrimitive.values()].map(materialByVariant => distinctMaterials(materialByVariant).length));
  const prefix = markerPrefixFor(document);
  const previous = stateByImported.get(imported);
  const defaults = previous ? previous.defaults : imported.parts.map(part => part.material);
  const layers = [];
  try {
    const baseline = await parseGltf(bytes, importOptions);
    try {
      if (baseline.parts.length !== imported.parts.length) throw new RangeError(`readMaterialVariants: the source imports ${baseline.parts.length} part(s) but the result has ${imported.parts.length}. Pass the source and options you gave the importer.`);
      assertSameImport(defaults, imported, baseline);
    } finally {
      baseline.dispose();
    }
    for (let layer = 0; layer < layerCount; layer++) {
      layers.push(await parseGltf(sourceWith(bytes, layerDocument(document, plan, layer, prefix)), importOptions));
    }
  } catch (error) {
    layers.forEach(layerImport => layerImport.dispose());
    throw error;
  }
  const choices = plan.names.map(() => []);
  // Parts of nodes that share a mesh share one material record, and withOriginalName renames it, so every marker is read before the first rename.
  const markerKeys = layers[0].parts.map(part => markedPrimitiveKey(part, prefix));
  imported.parts.forEach((part, partIndex) => {
    const key = markerKeys[partIndex];
    if (!key) return;
    const materialByVariant = plan.byPrimitive.get(key);
    for (const [variantIndex, materialIndex] of materialByVariant) {
      const layer = distinctMaterials(materialByVariant).indexOf(materialIndex);
      choices[variantIndex].push([partIndex, withOriginalName(layers[layer].parts[partIndex].material, document.materials[materialIndex])]);
    }
  });
  const variants = plan.names.map((name, variantIndex) => ({
    name,
    materials: Object.fromEntries(choices[variantIndex].map(([partIndex, material]) => [imported.parts[partIndex].name, material])),
  }));
  const state = previous ?? { defaults, layers: [] };
  state.choices = new Map(plan.names.map((name, index) => [name, choices[index]]));
  // The layer imports own the variant materials' images, so they are released with the asset and not earlier: an applied variant may still show them.
  state.layers.push(...layers);
  if (!previous) {
    const disposeImport = imported.dispose;
    imported.dispose = () => {
      disposeImport();
      state.layers.forEach(layerImport => layerImport.dispose());
    };
  }
  stateByImported.set(imported, state);
  imported.variants = variants;
  return variants;
}

function stateOf(imported) {
  const state = stateByImported.get(imported);
  if (!state) throw new TypeError('This import has no material variants. Call readMaterialVariants(imported, source) on the result of parseGltf or loadGltf first, for a file that uses KHR_materials_variants.');
  return state;
}

/** Puts every part back on the material its primitive has in the file. */
export function restoreDefaultMaterials(imported) {
  const state = stateOf(imported);
  imported.parts.forEach((part, index) => { part.material = state.defaults[index]; });
  return imported.parts;
}

/** Swaps the material of the parts the named variant maps; every other part is on its default material. Changes the parts in place. */
export function applyMaterialVariant(imported, name) {
  const state = stateOf(imported);
  if (!state.choices.has(name)) throw new RangeError(`Material variant "${name}" is not in the file. Pass one of ${[...state.choices.keys()].map(known => `"${known}"`).join(', ')}.`);
  restoreDefaultMaterials(imported);
  for (const [partIndex, material] of state.choices.get(name)) imported.parts[partIndex].material = material;
  return imported.parts;
}
