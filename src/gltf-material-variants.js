// KHR_materials_variants on import: the file keeps each primitive's own material and names looks that swap a material per primitive.
// The listed variants have the shape exportGlb takes in options.variants, so an import followed by an export round-trips.
export const MATERIAL_VARIANTS_EXTENSION = 'KHR_materials_variants';
export const MAX_IMPORTED_MATERIAL_VARIANTS = 256;

const stateByVariantList = new WeakMap();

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
  const materialIndexes = new Set();
  (document.meshes ?? []).forEach((mesh, meshIndex) => {
    (mesh.primitives ?? []).forEach((primitive, primitiveIndex) => {
      const materialByVariant = readPrimitiveMappings(document, meshIndex, primitiveIndex, names.length);
      if (!materialByVariant) return;
      byPrimitive.set(`${meshIndex}:${primitiveIndex}`, materialByVariant);
      for (const material of materialByVariant.values()) materialIndexes.add(material);
    });
  });
  return { names, byPrimitive, materialIndexes: [...materialIndexes].sort((a, b) => a - b) };
}

/**
 * Checks the extension block and every primitive's mappings, so a bad file is refused before geometry is decoded.
 * `load` asks the decoder for the materials only a variant uses; `list` then builds `[{ name, materials: { <part name>: <material record> } }]` for the parts a variant maps, and remembers each
 * part's default material. `convert(decodedMaterial)` returns the material record the importer gives a part.
 */
export function read(document) {
  const plan = readMaterialVariantPlan(document);
  const variantMaterials = new Map();
  const load = (loadMaterial, pending) => {
    for (const index of plan.materialIndexes) pending.push(loadMaterial(index).then(material => variantMaterials.set(index, material)));
  };
  const list = (bindings, parts, convertMaterial, limits, maps, definitions) => {
    const convert = decoded => convertMaterial(decoded, limits, maps, definitions[decoded.materialIndex]);
    return listVariants(plan, variantMaterials, bindings, parts, convert);
  };
  return { load, list };
}

function listVariants(plan, variantMaterials, bindings, parts, convert) {
  const records = new Map();
  const recordOf = index => {
    if (!records.has(index)) records.set(index, convert(variantMaterials.get(index)));
    return records.get(index);
  };
  const choices = plan.names.map(() => []);
  bindings.forEach((binding, partIndex) => {
    const { meshes, primitives } = binding.node.association;
    const materialByVariant = plan.byPrimitive.get(`${meshes}:${primitives}`);
    if (!materialByVariant) return;
    for (const [variantIndex, materialIndex] of materialByVariant) choices[variantIndex].push([partIndex, recordOf(materialIndex)]);
  });
  const variants = plan.names.map((name, variantIndex) => ({
    name,
    materials: Object.fromEntries(choices[variantIndex].map(([partIndex, material]) => [parts[partIndex].name, material])),
  }));
  stateByVariantList.set(variants, { parts, defaults: parts.map(part => part.material), choices: new Map(plan.names.map((name, index) => [name, choices[index]])) });
  return variants;
}

function stateOf(imported) {
  const state = stateByVariantList.get(imported?.variants);
  if (!state) throw new TypeError('This import has no material variants. Pass the result of parseGltf or loadGltf for a file that uses KHR_materials_variants.');
  return state;
}

/** Puts every part back on the material its primitive has in the file. */
export function restoreDefaultMaterials(imported) {
  const state = stateOf(imported);
  state.parts.forEach((part, index) => { part.material = state.defaults[index]; });
  return imported.parts;
}

/** Swaps the material of the parts the named variant maps; every other part is on its default material. Changes the parts in place. */
export function applyMaterialVariant(imported, name) {
  const state = stateOf(imported);
  if (!state.choices.has(name)) throw new RangeError(`Material variant "${name}" is not in the file. Pass one of ${[...state.choices.keys()].map(known => `"${known}"`).join(', ')}.`);
  restoreDefaultMaterials(imported);
  for (const [partIndex, material] of state.choices.get(name)) state.parts[partIndex].material = material;
  return imported.parts;
}
