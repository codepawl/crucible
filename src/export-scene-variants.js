import { MAX_MATERIAL_VARIANTS } from './export-material-variants.js';
import { invalidField, rejectThreeObject } from './field-error.js';

// Normalizes and resolves KHR_materials_variants for scene_export_glb and recipe.output.variants (#4067 / #4198).
// A variant maps each target node/part name to a recipe material ID, another part name, or a bounded inline PBR record.

export const MAX_EXPORT_VARIANTS = MAX_MATERIAL_VARIANTS;
const MAX_VARIANT_NAME_LENGTH = 128;
const MAX_VARIANT_ENTRIES = 256;
const ALPHA_MODES = Object.freeze(['opaque', 'mask', 'blend', 'add']);
const INLINE_COLOR_FIELDS = Object.freeze(['color', 'emissiveColor', 'sheenColor', 'specularColor']);
const INLINE_UNIT_FIELDS = Object.freeze(['metallic', 'roughness', 'opacity', 'alphaCutoff', 'clearcoat', 'clearcoatRoughness', 'transmission', 'sheenRoughness', 'iridescence']);
const INLINE_NONNEGATIVE_FIELDS = Object.freeze(['emission', 'thickness', 'specular', 'iridescenceThickness']);
const INLINE_BOOLEAN_FIELDS = Object.freeze(['doubleSided', 'unlit']);
const INLINE_ALLOWED_FIELDS = new Set([
  ...INLINE_COLOR_FIELDS, ...INLINE_UNIT_FIELDS, ...INLINE_NONNEGATIVE_FIELDS, ...INLINE_BOOLEAN_FIELDS,
  'alphaMode', 'ior', 'iridescenceIor',
]);

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function checkedColor(field, value, allowHdr = false) {
  const max = allowHdr ? 1000 : 1;
  const valid = Array.isArray(value)
    && value.length === 3
    && value.every(component => typeof component === 'number' && Number.isFinite(component) && component >= 0 && component <= max);
  if (!valid) {
    throw invalidField(field, value, `three linear numbers [r, g, b] from 0 to ${max}, such as [0.8, 0.2, 0.1]`);
  }
  return [value[0], value[1], value[2]];
}

function checkedNumber(field, value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw invalidField(field, value, `a finite number from ${min} to ${max}`);
  }
  return value;
}

function normalizeInlineMaterial(record, path) {
  rejectThreeObject(record, path);
  const normalized = {};
  for (const [key, value] of Object.entries(record)) {
    if (!INLINE_ALLOWED_FIELDS.has(key)) {
      throw invalidField(`${path}.${key}`, value, `one of ${[...INLINE_ALLOWED_FIELDS].join(', ')} (or reference a scene material ID by string)`, TypeError);
    }
    if (INLINE_COLOR_FIELDS.includes(key)) {
      normalized[key] = checkedColor(`${path}.${key}`, value, key === 'emissiveColor');
    } else if (INLINE_UNIT_FIELDS.includes(key)) {
      normalized[key] = checkedNumber(`${path}.${key}`, value, 0, 1);
    } else if (INLINE_NONNEGATIVE_FIELDS.includes(key)) {
      normalized[key] = checkedNumber(`${path}.${key}`, value, 0, 10000);
    } else if (INLINE_BOOLEAN_FIELDS.includes(key)) {
      if (typeof value !== 'boolean') throw invalidField(`${path}.${key}`, value, 'true or false', TypeError);
      normalized[key] = value;
    } else if (key === 'alphaMode') {
      if (!ALPHA_MODES.includes(value)) throw invalidField(`${path}.alphaMode`, value, `one of ${ALPHA_MODES.join(', ')}`, TypeError);
      normalized.alphaMode = value;
    } else if (key === 'ior' || key === 'iridescenceIor') {
      normalized[key] = checkedNumber(`${path}.${key}`, value, 1, 3);
    }
  }
  return normalized;
}

/**
 * Validates and copies an export `variants` list: 1 to 16 `{ name, materials: { <partName>: <materialId | partName | inlineRecord> } }`.
 * Safe for both MCP tool arguments and `recipe.output.variants`.
 */
export function normalizeExportVariants(variants, path = 'variants') {
  if (!Array.isArray(variants) || variants.length === 0) {
    throw new TypeError(`${path} must be a non-empty array of { name, materials }.`);
  }
  if (variants.length > MAX_EXPORT_VARIANTS) {
    throw new RangeError(`${path} takes at most ${MAX_EXPORT_VARIANTS} variants, got ${variants.length}. Pass fewer.`);
  }
  const seenNames = new Set();
  return variants.map((variant, index) => {
    if (!isPlainRecord(variant)) {
      throw new TypeError(`${path}[${index}] must be { name, materials }.`);
    }
    const extraKey = Object.keys(variant).find(key => key !== 'name' && key !== 'materials');
    if (extraKey !== undefined) {
      throw invalidField(`${path}[${index}].${extraKey}`, variant[extraKey], 'only name and materials', TypeError);
    }
    const { name, materials } = variant;
    if (typeof name !== 'string' || name.length === 0 || name.length > MAX_VARIANT_NAME_LENGTH) {
      throw new TypeError(`${path}[${index}].name must be a string of 1 to ${MAX_VARIANT_NAME_LENGTH} characters.`);
    }
    if (seenNames.has(name)) {
      throw new RangeError(`${path} has the name "${name}" twice. Give each variant its own name.`);
    }
    seenNames.add(name);
    if (!isPlainRecord(materials) || Object.keys(materials).length === 0) {
      throw new TypeError(`${path} variant "${name}" needs a non-empty materials map { <partName>: <materialId | partName | materialRecord> }.`);
    }
    const entries = Object.entries(materials);
    if (entries.length > MAX_VARIANT_ENTRIES) {
      throw new RangeError(`${path} variant "${name}" maps ${entries.length} nodes; the limit is ${MAX_VARIANT_ENTRIES}.`);
    }
    const normalizedMaterials = {};
    for (const [nodeId, value] of entries) {
      if (nodeId.length === 0 || nodeId.length > MAX_VARIANT_NAME_LENGTH) {
        throw new TypeError(`${path} variant "${name}" has an invalid node name ${JSON.stringify(nodeId)}.`);
      }
      if (typeof value === 'string') {
        if (value.length === 0 || value.length > MAX_VARIANT_NAME_LENGTH) {
          throw new TypeError(`${path} variant "${name}" node "${nodeId}" material reference must be a non-empty string up to ${MAX_VARIANT_NAME_LENGTH} characters.`);
        }
        normalizedMaterials[nodeId] = value;
      } else if (isPlainRecord(value)) {
        normalizedMaterials[nodeId] = normalizeInlineMaterial(value, `${path}[${index}].materials.${nodeId}`);
      } else {
        throw new TypeError(`${path} variant "${name}" node "${nodeId}" needs a scene material ID, a part name, or a material record.`);
      }
    }
    return { name, materials: normalizedMaterials };
  });
}

/**
 * Resolves a recipe material ID to a renderer material view for `part` using the scene's internal maps.
 * Kept in this lazy module so `src/agent-scene.js` stays within its line-growth limit.
 */
export function resolveRecipeMaterialForPart(materialId, part, { materialHandles, geometries, recipe, moduleOf }) {
  const handle = materialHandles?.get(materialId);
  if (!handle) return undefined;
  if (handle.output.assetGraph) {
    return moduleOf('assetGraph').assetGraphView(handle.output, part.geometry, part.name, part.matrix);
  }
  if (handle.output.pattern) {
    return moduleOf('patterns').materialViewForGeometry(handle.output, part.geometry, part.name, handle.holder.images, part.matrix);
  }
  if (handle.output.bakeFrom) {
    return moduleOf('bakeDetail').bakedDetailView(handle.output, part.geometry, part.name, geometries, recipe, materialHandles);
  }
  return handle.output;
}

/**
 * Resolves normalized `variants` against live scene `parts` and recipe/asset materials (`resolveMaterial(materialId, part)`).
 * Returns the array ready for `exportGlb(parts, { variants })` / `exportGlbWithMeshopt(parts, { variants })`.
 */
export function resolveSceneExportVariants(variants, { parts, resolveMaterial, materialIds = [] }) {
  const normalized = normalizeExportVariants(variants);
  const partsByName = new Map(parts.map(part => [part.name, part]));
  const partNames = [...partsByName.keys()];
  return normalized.map(variant => {
    const resolvedMaterials = {};
    for (const [nodeId, value] of Object.entries(variant.materials)) {
      const targetPart = partsByName.get(nodeId);
      if (!targetPart) {
        throw new RangeError(`GLB export variant "${variant.name}" names node "${nodeId}", which is not an exported part. Pass one of ${partNames.join(', ')}.`);
      }
      if (typeof value === 'string') {
        const sceneMaterial = resolveMaterial?.(value, targetPart);
        if (sceneMaterial !== undefined) {
          resolvedMaterials[nodeId] = sceneMaterial;
        } else if (partsByName.has(value)) {
          resolvedMaterials[nodeId] = value;
        } else {
          const choices = [...new Set([...materialIds, ...partNames])].join(', ');
          throw new RangeError(`GLB export variant "${variant.name}" node "${nodeId}" names "${value}", which is neither a scene material ID nor a part name. Pass one of ${choices}, or an inline material record.`);
        }
      } else {
        resolvedMaterials[nodeId] = { color: [0.8, 0.8, 0.8], roughness: 0.5, metallic: 0, ...value };
      }
    }
    return { name: variant.name, materials: resolvedMaterials };
  });
}
