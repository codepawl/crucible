import { invalidField } from './field-error.js';

// Reference images: drawings (front, side, top) pinned behind the model while a person or an agent works. They live in
// environment.referenceImages, name an image of the scene's catalog and are drawn by previews as an
// unlit plane. They are never scene parts, so a final render, a pack and every export (GLB, mesh files) are built without them.

export const REFERENCE_IMAGE_LIMITS = Object.freeze({ maxImages: 8, maxSizeMetres: 1000, maxOffsetMetres: 10000, defaultOpacity: 0.5 });
export const REFERENCE_IMAGE_VIEWS = Object.freeze(['front', 'side', 'top']);
export const REFERENCE_PART_PREFIX = 'reference-image-';

const ASSET_ID = /^[a-f0-9]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const FIELDS = ['id', 'image', 'view', 'opacity', 'size', 'offset'];
const EXAMPLE = '[{ "id": "front-drawing", "image": "<64 hex catalog image ID>", "view": "front", "opacity": 0.5, "size": 2, "offset": [0, 0, 0] }]';

function checkedNumber(path, value, minimum, maximum, example) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw invalidField(path, value, `a number from ${minimum} to ${maximum}, such as ${example}`, TypeError);
  }
  return value;
}

function normalizeEntry(entry, path, index) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw invalidField(path, entry, `an object like ${EXAMPLE.slice(1, -1)}`, TypeError);
  }
  for (const key of Object.keys(entry)) {
    if (!FIELDS.includes(key)) throw invalidField(`${path}.${key}`, entry[key], `no such field; use one of ${FIELDS.join(', ')}`, TypeError);
  }
  const id = entry.id ?? `reference-${index + 1}`;
  if (typeof id !== 'string' || !IDENTIFIER.test(id)) {
    throw invalidField(`${path}.id`, id, 'a name of 1 to 64 letters, digits, dots, dashes or underscores, such as "front-drawing"', TypeError);
  }
  if (typeof entry.image !== 'string' || !ASSET_ID.test(entry.image.toLowerCase())) {
    throw invalidField(`${path}.image`, entry.image, 'the 64 hexadecimal characters of a catalog image asset ID; scene_asset_catalog lists them. No URLs or file paths', TypeError);
  }
  if (!REFERENCE_IMAGE_VIEWS.includes(entry.view)) {
    throw invalidField(`${path}.view`, entry.view, `one of ${REFERENCE_IMAGE_VIEWS.join(', ')}`, TypeError);
  }
  const opacity = entry.opacity === undefined ? REFERENCE_IMAGE_LIMITS.defaultOpacity : checkedNumber(`${path}.opacity`, entry.opacity, 0, 1, '0.5');
  const size = checkedNumber(`${path}.size`, entry.size, 1e-3, REFERENCE_IMAGE_LIMITS.maxSizeMetres, '2 (the height of the image in metres)');
  const result = { id, image: entry.image.toLowerCase(), view: entry.view, opacity, size };
  if (entry.offset !== undefined) {
    const limit = REFERENCE_IMAGE_LIMITS.maxOffsetMetres;
    if (!Array.isArray(entry.offset) || entry.offset.length !== 3) throw invalidField(`${path}.offset`, entry.offset, 'three numbers [x, y, z] in metres, such as [0, 0, 0]', TypeError);
    result.offset = entry.offset.map((component, axis) => checkedNumber(`${path}.offset[${axis}]`, component, -limit, limit, '0'));
  }
  return result;
}

/** Validates environment.referenceImages and returns it normalized, or null for none (null or []). At most 8, with distinct IDs. */
export function normalizeReferenceImages(value, path = 'environment.referenceImages') {
  if (value === null || (Array.isArray(value) && value.length === 0)) return null;
  if (!Array.isArray(value)) throw invalidField(path, value, `a list of at most ${REFERENCE_IMAGE_LIMITS.maxImages} entries, such as ${EXAMPLE}; null or [] removes them all`, TypeError);
  if (value.length > REFERENCE_IMAGE_LIMITS.maxImages) {
    throw invalidField(path, `${value.length} entries`, `at most ${REFERENCE_IMAGE_LIMITS.maxImages} entries; remove some, or pass [] to remove all`);
  }
  const entries = value.map((entry, index) => normalizeEntry(entry, `${path}[${index}]`, index));
  const seen = new Set();
  for (const [index, entry] of entries.entries()) {
    if (seen.has(entry.id)) throw invalidField(`${path}[${index}].id`, entry.id, 'an ID that no other reference image uses');
    seen.add(entry.id);
  }
  return entries;
}

/** The catalog image IDs a recipe or edit list names as reference images. Only the preview host loads them; a web export or pack never does. */
export function referenceImageIds(value) {
  const ids = new Set();
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (Array.isArray(node.referenceImages)) {
      for (const entry of node.referenceImages) {
        if (typeof entry?.image === 'string' && ASSET_ID.test(entry.image.toLowerCase())) ids.add(entry.image.toLowerCase());
      }
    }
    for (const child of Object.values(node)) visit(child, depth + 1);
  };
  visit(value, 0);
  return [...ids];
}

/** A recipe without its reference images, for a final render or an export: they are for previews only. Returns the recipe itself when it has none. */
export function withoutReferenceImages(recipe) {
  if (!recipe?.environment || !Object.hasOwn(recipe.environment, 'referenceImages')) return recipe;
  const { referenceImages: _previewOnly, ...environment } = recipe.environment;
  return { ...recipe, environment };
}

/** The reference images as scene_inspect lists them: id, view, opacity and size. */
export function describeReferenceImages(entries) {
  return (entries ?? []).map(({ id, view, opacity, size }) => ({ id, view, opacity, size }));
}
