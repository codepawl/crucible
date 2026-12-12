// KHR_materials_variants on export: the file keeps each primitive's own material and adds named looks that swap a material per node.
export const MATERIAL_VARIANTS_EXTENSION = 'KHR_materials_variants';
export const MAX_MATERIAL_VARIANTS = 16;

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function resolveMaterial(value, nodeId, variantName, partsByName) {
  const where = `GLB export variants: variant "${variantName}" node "${nodeId}"`;
  if (typeof value === 'string') {
    const source = partsByName.get(value);
    if (!source) throw new RangeError(`${where} names the material of part "${value}", which is not in the parts. Pass a part name from ${[...partsByName.keys()].join(', ')}, or a material record.`);
    return source.material;
  }
  if (!isPlainRecord(value)) throw new TypeError(`${where} needs a material record or the name of a part whose material to use, not ${value === null ? 'null' : typeof value}.`);
  return value;
}

/**
 * Checks `options.variants` against the parts and returns `{ names, choices }`, where `choices` maps a part name to
 * `[{ variantIndex, material }]`. Errors say what to pass.
 */
export function planMaterialVariants(variants, parts) {
  if (!Array.isArray(variants) || variants.length === 0) throw new TypeError('GLB export variants must be a nonempty array of { name, materials }.');
  if (variants.length > MAX_MATERIAL_VARIANTS) throw new RangeError(`GLB export variants takes at most ${MAX_MATERIAL_VARIANTS} variants, got ${variants.length}. Pass fewer.`);
  const partsByName = new Map(parts.map(part => [part.name, part]));
  const names = [];
  const choices = new Map();
  variants.forEach((variant, variantIndex) => {
    if (!isPlainRecord(variant)) throw new TypeError(`GLB export variants[${variantIndex}] must be { name, materials }.`);
    const { name, materials } = variant;
    if (typeof name !== 'string' || name.length === 0 || name.length > 128) throw new TypeError(`GLB export variants[${variantIndex}].name must be a string of 1 to 128 characters.`);
    if (names.includes(name)) throw new RangeError(`GLB export variants has the name "${name}" twice. Give each variant its own name.`);
    if (!isPlainRecord(materials)) throw new TypeError(`GLB export variant "${name}" needs materials: { <part name>: <material record or part name> }.`);
    names.push(name);
    for (const [nodeId, value] of Object.entries(materials)) {
      if (!partsByName.has(nodeId)) throw new RangeError(`GLB export variant "${name}" names node "${nodeId}", which is not a part. Pass one of ${[...partsByName.keys()].join(', ')}.`);
      choices.set(nodeId, [...choices.get(nodeId) ?? [], { variantIndex, material: resolveMaterial(value, nodeId, name, partsByName) }]);
    }
  });
  return { names, choices };
}

/** The KHR_materials_variants mappings of one primitive: variants that share a material share one mapping. */
export function mappingsForNode(plan, nodeId, materialIndexOf, variantNameOf) {
  const byMaterial = new Map();
  for (const { variantIndex, material } of plan.choices.get(nodeId) ?? []) {
    let materialIndex;
    try {
      materialIndex = materialIndexOf(material);
    } catch (error) {
      throw new error.constructor(`GLB export variant "${variantNameOf(variantIndex)}" node "${nodeId}" has a material the exporter cannot write: ${error.message}`);
    }
    byMaterial.set(materialIndex, [...byMaterial.get(materialIndex) ?? [], variantIndex]);
  }
  return [...byMaterial].map(([material, variantIndexes]) => ({ material, variants: variantIndexes }));
}
