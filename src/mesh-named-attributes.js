import { createMeshData } from './mesh-data.js';
import { editField } from './mesh-edit-field.js';

// Named point attributes written by a store_attribute edit: "attr:<name>", one finite number or one vector of three numbers
// per vertex, with no 0 to 1 limit. They are plain point attributes, so every edit and modifier that keeps or remaps
// point attributes carries them the way it carries vertex groups, and one that drops groups drops them too. A field
// reads one back with { "attr": "attribute", "name": "heat", "type": "number" | "vector" }.
//   { "op": "store_attribute", "name": "heat", "type": "number", "value": { "mul": [{ "attr": "position", "component": "y" }, 40] } }

export const NAMED_ATTRIBUTE_PREFIX = 'attr:';
export const MAX_NAMED_ATTRIBUTES = 16;
export const NAMED_ATTRIBUTE_TYPES = Object.freeze(['number', 'vector']);
const MAX_STORED_MAGNITUDE = 3e38;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

/** The values of an attribute of any domain by name, moved onto `domain` and given as numbers (or vectors for width 3). */
export function readAttributeOnDomain(mesh, name, width, domain, sourceDomain) {
  if (!attributeReader) throw new RangeError(`Unknown attribute ${name}. Reading attributes of other domains needs the mesh module: it loads with any mesh edit.`);
  return attributeReader(mesh, name, width, domain, sourceDomain);
}

let attributeReader = null;

/** mesh-attributes.js registers how a field reads data on any domain; a bundle that never loads it keeps only the point reads below. */
export function registerAttributeReader(read) {
  attributeReader = read;
}

export function isValidAttributeName(name) {
  return typeof name === 'string' && NAME_PATTERN.test(name);
}

function typeOfWidth(width) {
  return width === 3 ? 'vector' : 'number';
}

/** Names of the named attributes of a mesh, without the prefix. */
export function namedAttributeNames(mesh) {
  return Object.keys(mesh.attributes.point).filter(name => name.startsWith(NAMED_ATTRIBUTE_PREFIX)).map(name => name.slice(NAMED_ATTRIBUTE_PREFIX.length));
}

/** Validate a store_attribute edit: a type and the field expression that gives the value (the name is checked by the recipe). */
export function normalizeStoreAttributeEdit(edit, normalized, index, checkedField) {
  if (!NAMED_ATTRIBUTE_TYPES.includes(edit.type)) throw editField(index, 'type', edit.type, `one of ${NAMED_ATTRIBUTE_TYPES.join(', ')}`);
  if (edit.value === undefined) throw editField(index, 'value', edit.value, 'a field expression, such as 2.5 for a number or [0, 1, 0] for a vector');
  normalized.type = edit.type;
  normalized.value = checkedField(edit.value, index, 'value', edit.type === 'vector' ? 'vector' : 'scalar');
}

/**
 * The values of a named attribute for each point (or the average over the corners of each face), as a Float64Array of
 * `width` numbers per element. A name that does not exist, or one stored with the other type, throws and says what to do.
 */
export function readNamedAttribute(mesh, name, width, isPoint, sourceDomain) {
  const attribute = sourceDomain ? undefined : mesh.attributes.point[NAMED_ATTRIBUTE_PREFIX + name];
  if (!attribute && attributeReader) return attributeReader(mesh, name, width, isPoint ? 'point' : 'face', sourceDomain);
  if (!attribute) {
    throw new RangeError(`Unknown attribute ${name}. Known attributes: ${namedAttributeNames(mesh).join(', ') || 'none'}. Make one with a store_attribute edit before this one.`);
  }
  if (attribute.size !== width) {
    throw new RangeError(`Attribute ${name} is a ${typeOfWidth(attribute.size)}; read it with "type": "${typeOfWidth(attribute.size)}".`);
  }
  if (isPoint) return Float64Array.from(attribute.data);
  const averages = new Float64Array(mesh.faceCount * width);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      for (let channel = 0; channel < width; channel++) averages[face * width + channel] += attribute.data[mesh.cornerVertices[corner] * width + channel];
    }
    for (let channel = 0; channel < width; channel++) averages[face * width + channel] /= end - start;
  }
  return averages;
}

/**
 * Write `values` (width numbers per vertex) into the named attribute for the flagged vertices; the others keep their value
 * (0 in a new attribute). Returns the new mesh and the count of vertices written.
 */
export function storeNamedAttribute(mesh, { name, type, values, flags }) {
  const width = type === 'vector' ? 3 : 1;
  const key = NAMED_ATTRIBUTE_PREFIX + name;
  const existing = mesh.attributes.point[key];
  if (!existing && namedAttributeNames(mesh).length >= MAX_NAMED_ATTRIBUTES) {
    throw new RangeError(`A mesh holds at most ${MAX_NAMED_ATTRIBUTES} named attributes; reuse a name from ${namedAttributeNames(mesh).join(', ')}.`);
  }
  if (existing && existing.size !== width) {
    const held = typeOfWidth(existing.size);
    throw new RangeError(`Attribute ${name} already holds a ${held}; store a ${held} or pick another name.`);
  }
  const data = existing ? Float32Array.from(existing.data) : new Float32Array(mesh.vertexCount * width);
  let storedVertices = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!flags[vertex]) continue;
    storedVertices++;
    for (let channel = 0; channel < width; channel++) {
      const value = values[vertex * width + channel];
      if (Math.abs(value) > MAX_STORED_MAGNITUDE) throw new RangeError(`Attribute ${name} cannot hold ${value}; keep values within +-${MAX_STORED_MAGNITUDE}, for example by clamping the expression.`);
      data[vertex * width + channel] = value;
    }
  }
  const point = { ...mesh.attributes.point, [key]: { data, size: width } };
  const stored = createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes: { ...mesh.attributes, point },
  });
  return { mesh: stored, storedVertices };
}
