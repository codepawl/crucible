import { DOMAINS, GROUP_PREFIX, TAG_PREFIX, VECTOR_PREFIX, createMeshData } from './mesh-data.js';
import { NAMED_ATTRIBUTE_PREFIX, isValidAttributeName, registerAttributeReader } from './mesh-named-attributes.js';
import { isRotationData, registerAttributeTools } from './mesh-attribute-tools.js';
import { MAX_FIELD_ELEMENTS, evaluateField, meshFieldContext } from './mesh-fields.js';

// Mesh data on points, edges, faces and corners, with six value types (#3885). Storage is the existing one: every
// attribute is { data, size } in mesh.attributes[domain][name], so every edit that already carries attributes carries
// these too. The type is read from the array, never stored beside it, so it cannot go stale through an edit:
//
//   float   Float32Array, 1 number          float2  Float32Array, 2 numbers       float3  Float32Array, 3 numbers
//   color   Float32Array, 4 numbers: red, green, blue, alpha, linear light, alpha not multiplied in, 0 to 1 usual
//   int     Int32Array (or Uint16/Uint32), 1 number      bool    Uint8Array, 1 number that is 0 or 1
//
// Indexing. A point is a vertex. An edge is a pair in mesh.edgeVertices, in the order that array stores them. A corner is
// one entry of mesh.cornerVertices: the corners of face f are faceOffsets[f] to faceOffsets[f + 1] - 1, and corner c
// starts the edge mesh.cornerEdges[c] (the edge to the next corner of its face). Those orders do not change in
// set, remove, rename or convert, and every edit that keeps topology keeps them.

export const ATTRIBUTE_TYPES = Object.freeze(['float', 'float2', 'float3', 'color', 'int', 'bool']);
export const MAX_USER_ATTRIBUTES = 32;
export const MAX_ATTRIBUTE_ELEMENTS = 1_000_000;
const SIZE_OF_TYPE = Object.freeze({ float: 1, float2: 2, float3: 3, color: 4, int: 1, bool: 1 });
const BUILT_IN_NAMES = new Set(['uv', 'color', 'normal', 'sharp', 'seam', 'crease', 'bevel_weight', 'smooth', 'mask', 'material_slot', 'face_strength', 'face_set']);
const BUILT_IN_PREFIXES = [TAG_PREFIX, GROUP_PREFIX, VECTOR_PREFIX];
const LUMINANCE = Object.freeze([0.2126, 0.7152, 0.0722]);
const INT_MINIMUM = -2147483648;
const INT_MAXIMUM = 2147483647;
const FORBIDDEN_ATTRIBUTE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isBuiltInAttributeName(name) {
  return BUILT_IN_NAMES.has(name) || BUILT_IN_PREFIXES.some(prefix => name.startsWith(prefix));
}

function domainCount(mesh, domain) {
  if (domain === 'point') return mesh.vertexCount;
  if (domain === 'edge') return mesh.edgeCount;
  if (domain === 'face') return mesh.faceCount;
  return mesh.cornerCount;
}

function requireDomain(domain) {
  if (!DOMAINS.includes(domain)) throw new TypeError(`domain must be one of ${DOMAINS.join(', ')}; got ${JSON.stringify(domain)}.`);
  return domain;
}

function requireType(type) {
  if (!ATTRIBUTE_TYPES.includes(type)) throw new TypeError(`type must be one of ${ATTRIBUTE_TYPES.join(', ')}; got ${JSON.stringify(type)}.`);
  return type;
}

function describeAttribute(attribute) {
  const { data, size } = attribute;
  if (data instanceof Uint8Array) return size === 1 ? 'bool' : 'int';
  if (data instanceof Float32Array) return size === 4 ? 'color' : { 1: 'float', 2: 'float2', 3: 'float3' }[size] ?? 'float';
  return 'int';
}

function userAttributeCount(mesh) {
  return listAttributes(mesh).filter(entry => !entry.builtin).length;
}

/** Every attribute of the mesh as { name, domain, type, size, count, builtin }, point first and then edge, face, corner, each by name. */
export function listAttributes(mesh) {
  const entries = [];
  for (const domain of DOMAINS) {
    for (const name of Object.keys(mesh.attributes[domain]).sort()) {
      const attribute = mesh.attributes[domain][name];
      const userNamed = name.startsWith(NAMED_ATTRIBUTE_PREFIX) || !isBuiltInAttributeName(name);
      entries.push({ name, domain, type: describeAttribute(attribute), size: attribute.size, count: domainCount(mesh, domain), builtin: !userNamed });
    }
  }
  return entries;
}

function locate(mesh, name, domain) {
  if (typeof name !== 'string') throw new TypeError('name must be the attribute name, a string.');
  const found = (domain ? [requireDomain(domain)] : DOMAINS).filter(candidate => Object.hasOwn(mesh.attributes[candidate], name));
  if (found.length === 1) return found[0];
  const known = listAttributes(mesh).map(entry => `${entry.name} (${entry.domain})`).join(', ') || 'none';
  if (found.length === 0) throw new RangeError(`Unknown attribute ${name}${domain ? ` on the ${domain} domain` : ''}. Known attributes: ${known}.`);
  throw new RangeError(`Attribute ${name} exists on ${found.join(' and ')}; pass domain: one of ${found.join(', ')}.`);
}

/** One attribute as { name, domain, type, size, count, data }. `domain` may be left out when the name is on one domain only. */
export function getAttribute(mesh, name, domain) {
  const where = locate(mesh, name, domain);
  const attribute = mesh.attributes[where][name];
  return { name, domain: where, type: describeAttribute(attribute), size: attribute.size, count: domainCount(mesh, where), data: attribute.data };
}

function withAttributes(mesh, attributes) {
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
}

function withAttribute(mesh, domain, name, attribute) {
  if (FORBIDDEN_ATTRIBUTE_KEYS.has(name)) {
    throw new RangeError(`${name} is a reserved attribute name.`);
  }
  const attributes = Object.create(null);
  for (const each of DOMAINS) {
    attributes[each] = Object.assign(Object.create(null), mesh.attributes[each]);
  }
  if (attribute) attributes[domain][name] = attribute;
  else delete attributes[domain][name];
  return withAttributes(mesh, attributes);
}

function requireUserName(name, verb) {
  if (FORBIDDEN_ATTRIBUTE_KEYS.has(name)) {
    throw new RangeError(`${name} is a reserved attribute name.`);
  }
  if (!isValidAttributeName(name)) {
    throw new TypeError(`${verb} needs a name of 1 to 48 letters, digits, dots, dashes or underscores that starts with a letter or digit; got ${JSON.stringify(name)}.`);
  }
  if (isBuiltInAttributeName(name)) {
    throw new RangeError(`${name} is a built-in attribute that its own edit writes; pick another name for your data, for example ${name}_2.`);
  }
}

function allocate(type, count) {
  const size = SIZE_OF_TYPE[type];
  if (type === 'int') return new Int32Array(count * size);
  if (type === 'bool') return new Uint8Array(count * size);
  return new Float32Array(count * size);
}

function storeValue(type, value, label) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number, got ${typeof value === 'number' ? String(value) : JSON.stringify(value)}; pass a finite number such as 0 instead.`);
  }
  if (type === 'bool') {
    if (value !== 0 && value !== 1) throw new RangeError(`${label}: a bool takes true, false, 0 or 1, got ${value}.`);
    return value;
  }
  if (type === 'int' && (!Number.isInteger(value) || value < INT_MINIMUM || value > INT_MAXIMUM)) {
    throw new RangeError(`${label}: an int takes a whole number from ${INT_MINIMUM} to ${INT_MAXIMUM}, got ${value}.`);
  }
  return value;
}

function fillData(type, count, { values, value }, name) {
  const size = SIZE_OF_TYPE[type];
  const data = allocate(type, count);
  if ((values === undefined) === (value === undefined)) throw new TypeError(`setAttribute ${name} needs either values (${count * size} numbers, ${count} elements of ${size}) or value (one constant), not both and not neither.`);
  if (values !== undefined) {
    if (values.length !== count * size) throw new RangeError(`setAttribute ${name} as ${type} needs ${count * size} values (${count} elements of ${size}), got ${values.length}.`);
    for (let index = 0; index < data.length; index++) data[index] = storeValue(type, values[index], `${name} value ${index}`);
    return data;
  }
  const constant = Array.isArray(value) ? value : [value];
  if (constant.length !== size) throw new RangeError(`setAttribute ${name} as ${type} takes a constant of ${size} number${size === 1 ? '' : 's'}, got ${constant.length}.`);
  const stored = constant.map((entry, channel) => storeValue(type, entry, `${name} constant ${channel}`));
  for (let element = 0; element < count; element++) data.set(stored, element * size);
  return data;
}

function requireRoom(mesh, domain, name) {
  if (domainCount(mesh, domain) > MAX_ATTRIBUTE_ELEMENTS) throw new RangeError(`${name}: a ${domain} domain of ${domainCount(mesh, domain)} elements is over the limit of ${MAX_ATTRIBUTE_ELEMENTS}; split the mesh first.`);
  if (!Object.hasOwn(mesh.attributes[domain], name) && userAttributeCount(mesh) >= MAX_USER_ATTRIBUTES) {
    throw new RangeError(`A mesh holds at most ${MAX_USER_ATTRIBUTES} user attributes; remove one with removeAttribute first.`);
  }
}

/**
 * A copy of the mesh with attribute `name` set on `domain` as `type`: all values (`values`, a flat array of
 * count x size numbers) or one constant (`value`). A name that exists on that domain is replaced; the input is not changed.
 */
export function setAttribute(mesh, { name, domain, type, values, value }) {
  requireUserName(name, 'setAttribute');
  requireDomain(domain);
  requireType(type);
  requireRoom(mesh, domain, name);
  const data = fillData(type, domainCount(mesh, domain), { values, value }, name);
  return withAttribute(mesh, domain, name, { data, size: SIZE_OF_TYPE[type] });
}

/**
 * A copy where attribute `name` leaves domain `from` for domain `to` holding `values`, one number per channel of every target element.
 * The stored name stays as it is, so a name that a field edit wrote (such as attr:heat) survives the move; setAttribute would refuse it.
 */
export function moveAttributeValues(mesh, name, from, to, values) {
  const source = getAttribute(mesh, name, from);
  const data = allocate(source.type, domainCount(mesh, to));
  if (values.length !== data.length) throw new RangeError(`moveAttributeValues ${name} needs ${data.length} values for the ${to} domain, got ${values.length}.`);
  data.set(values);
  return withAttribute(withAttribute(mesh, from, name, null), to, name, { data, size: source.size });
}

/** A copy without the attribute. Built-in attributes are refused: their own edit owns them. */
export function removeAttribute(mesh, name, domain) {
  const where = locate(mesh, name, domain);
  const entry = listAttributes(mesh).find(each => each.name === name && each.domain === where);
  if (entry.builtin) throw new RangeError(`${name} is a built-in attribute and stays; remove only your own data. List it with listAttributes to see which are yours.`);
  return withAttribute(mesh, where, name, null);
}

/** A copy with the attribute under a new name. Refuses built-in names on either side and a new name that is taken on that domain. */
export function renameAttribute(mesh, from, to, domain) {
  const where = locate(mesh, from, domain);
  const entry = listAttributes(mesh).find(each => each.name === from && each.domain === where);
  if (entry.builtin) throw new RangeError(`${from} is a built-in attribute and keeps its name; rename only your own data.`);
  requireUserName(to, 'renameAttribute');
  if (Object.hasOwn(mesh.attributes[where], to)) throw new RangeError(`Cannot rename ${from} to ${to}: the ${where} domain already has ${to}. Remove it first or pick another name.`);
  const attribute = mesh.attributes[where][from];
  return withAttribute(withAttribute(mesh, where, from, null), where, to, attribute);
}

// ---------------------------------------------------------------------------------------------------------------
// Moving values between domains. Each target element collects the source elements below and then takes their mean
// (float, float2, float3, color) or their mode (int, bool); an element nothing reaches gets 0.
//
//   point -> edge    both ends                    edge -> point    the edges that meet there
//   point -> face    the vertices of the face     face -> point    the faces around the point (plain mean, not by area)
//   point -> corner  the point (copy)             corner -> point  the corners at the point
//   edge -> face     the edges of the face        face -> edge     the faces around the edge
//   edge -> corner   the edge that starts there   corner -> edge   the corners whose edge it is
//   face -> corner   the face (copy)              corner -> face   the corners of the face
//
// The mode is the value seen most often, the smaller value on a tie. A bool is true when more than half are true.

function faceOfCorner(mesh) {
  const faces = new Uint32Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face++) faces.fill(face, mesh.faceOffsets[face], mesh.faceOffsets[face + 1]);
  return faces;
}

function elementOfCorner(mesh, domain) {
  if (domain === 'point') return mesh.cornerVertices;
  if (domain === 'edge') return mesh.cornerEdges;
  if (domain === 'face') return faceOfCorner(mesh);
  return Uint32Array.from({ length: mesh.cornerCount }, (_, corner) => corner);
}

export function sourceLists(mesh, from, to) {
  const lists = Array.from({ length: domainCount(mesh, to) }, () => []);
  if (from === 'point' && to === 'edge') {
    for (let edge = 0; edge < mesh.edgeCount; edge++) lists[edge].push(mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]);
    return lists;
  }
  if (from === 'edge' && to === 'point') {
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      lists[mesh.edgeVertices[edge * 2]].push(edge);
      lists[mesh.edgeVertices[edge * 2 + 1]].push(edge);
    }
    return lists;
  }
  const sources = elementOfCorner(mesh, from);
  const targets = elementOfCorner(mesh, to);
  for (let corner = 0; corner < mesh.cornerCount; corner++) lists[targets[corner]].push(sources[corner]);
  return lists;
}

function meanOf(rows, sources, size, out) {
  for (const source of sources) {
    for (let channel = 0; channel < size; channel++) out[channel] += rows[source * size + channel];
  }
  for (let channel = 0; channel < size; channel++) out[channel] /= sources.length;
}

function modeOf(rows, sources, type) {
  const counts = new Map();
  for (const source of sources) counts.set(rows[source], (counts.get(rows[source]) ?? 0) + 1);
  if (type === 'bool') return (counts.get(1) ?? 0) * 2 > sources.length ? 1 : 0;
  let best = 0;
  let bestCount = 0;
  for (const [value, count] of [...counts].sort((a, b) => a[0] - b[0])) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function moveRows(mesh, rows, type, from, to) {
  if (from === to) return rows;
  const size = SIZE_OF_TYPE[type];
  const lists = sourceLists(mesh, from, to);
  const moved = new Float64Array(lists.length * size);
  const mean = new Float64Array(size);
  const discrete = type === 'int' || type === 'bool';
  for (let target = 0; target < lists.length; target++) {
    if (lists[target].length === 0) continue;
    if (discrete) {
      moved[target] = modeOf(rows, lists[target], type);
      continue;
    }
    mean.fill(0);
    meanOf(rows, lists[target], size, mean);
    moved.set(mean, target * size);
  }
  return moved;
}

// ---------------------------------------------------------------------------------------------------------------
// Moving values between types. Every type goes through a plain row of numbers.
//
//   to float:  float2 and float3 give their length, color gives its luminance (0.2126 r + 0.7152 g + 0.0722 b), int and bool their value
//   to float2 / float3:  a float repeats; float2 gains 0 or loses z; color gives r, g (, b); int and bool repeat
//   to color:  a float, int or bool is grey with alpha 1; float2 and float3 give r, g, b with 0 filling and alpha 1
//   to int:  the float rounded to the nearest whole number (halves go up); vectors and colors go through float first
//   to bool:  true when the float is above `threshold` (default 0.5); vectors and colors go through float first

function scalarOfRow(row, type) {
  if (type === 'float2' || type === 'float3') return Math.hypot(...row);
  if (type === 'color') return LUMINANCE[0] * row[0] + LUMINANCE[1] * row[1] + LUMINANCE[2] * row[2];
  return row[0];
}

function convertRow(row, from, to, threshold) {
  if (from === to) return row;
  const scalar = scalarOfRow(row, from);
  if (to === 'float') return [scalar];
  if (to === 'int') return [Math.max(INT_MINIMUM, Math.min(INT_MAXIMUM, Math.floor(scalar + 0.5)))];
  if (to === 'bool') return [scalar > threshold ? 1 : 0];
  const vectorLike = from === 'float2' || from === 'float3' || from === 'color';
  const parts = vectorLike ? [row[0], row[1], from === 'float2' ? 0 : row[2]] : [scalar, scalar, scalar];
  if (to === 'float2') return parts.slice(0, 2);
  if (to === 'float3') return parts;
  return [...parts, vectorLike && from === 'color' ? row[3] : 1];
}

function convertTypeRows(rows, from, to, threshold) {
  if (from === to) return rows;
  const fromSize = SIZE_OF_TYPE[from];
  const count = rows.length / fromSize;
  const converted = [];
  for (let element = 0; element < count; element++) converted.push(...convertRow(Array.from(rows.subarray(element * fromSize, (element + 1) * fromSize)), from, to, threshold));
  return Float64Array.from(converted);
}

function requireConvertible(entry, name) {
  if (SIZE_OF_TYPE[entry.type] !== entry.size) {
    throw new RangeError(`${name} holds ${entry.size} numbers per element, which none of ${ATTRIBUTE_TYPES.join(', ')} describes; convert only attributes of those types.`);
  }
}

/**
 * A copy with attribute `name` moved to `domain` and `type` (either may be left out to keep it), by the rules above.
 * `from` names the source domain when the name is on several; `threshold` is the float to bool cut (default 0.5).
 */
export function convertAttribute(mesh, name, { domain, type, from, threshold = 0.5 } = {}) {
  const source = getAttribute(mesh, name, from);
  requireConvertible(source, name);
  if (isRotationData(source.data)) throw new RangeError(`${name} is a rotation; convertAttribute would average it as a colour. Use convertRotationAttribute(mesh, name, { domain }) from loadAttributeSampling() instead.`);
  const targetDomain = domain === undefined ? source.domain : requireDomain(domain);
  const targetType = type === undefined ? source.type : requireType(type);
  if (typeof threshold !== 'number' || !Number.isFinite(threshold)) throw new TypeError(`threshold must be a finite number, got ${JSON.stringify(threshold)}.`);
  if (targetDomain === source.domain && targetType === source.type) return mesh;
  if (Math.max(source.count, domainCount(mesh, targetDomain)) > MAX_ATTRIBUTE_ELEMENTS) {
    throw new RangeError(`convertAttribute works on up to ${MAX_ATTRIBUTE_ELEMENTS} elements; split the mesh first.`);
  }
  if (targetDomain !== source.domain && Object.hasOwn(mesh.attributes[targetDomain], name)) {
    throw new RangeError(`Cannot move ${name} to the ${targetDomain} domain: it already has ${name}. Remove or rename that one first.`);
  }
  const typed = convertTypeRows(Float64Array.from(source.data), source.type, targetType, threshold);
  const moved = moveRows(mesh, typed, targetType, source.domain, targetDomain);
  const data = allocate(targetType, domainCount(mesh, targetDomain));
  data.set(moved);
  const removed = withAttribute(mesh, source.domain, name, null);
  return withAttribute(removed, targetDomain, name, { data, size: SIZE_OF_TYPE[targetType] });
}

// ---------------------------------------------------------------------------------------------------------------
// Field language. A field reads an attribute by name on the domain it runs on; the stored domain moves by the rules above
// (the field language always takes the mean, also for int and bool). Values enter as numbers and vectors:
//   type "number": float, int and bool give their value, float2 and float3 are refused (read them as a vector), color gives its luminance
//   type "vector": float3 gives x y z, float2 gives x y 0, color gives r g b, a float, int or bool is refused (read it as a number)

function fieldRows(attribute, type, width, name) {
  if (width === 1) {
    if (attribute.size === 2 || attribute.size === 3) throw new RangeError(`Attribute ${name} is a ${type}; read it with "type": "vector".`);
    return Float64Array.from({ length: attribute.data.length / attribute.size }, (_, element) => scalarOfRow(Array.from(attribute.data.subarray(element * attribute.size, (element + 1) * attribute.size)), type));
  }
  if (attribute.size === 1) throw new RangeError(`Attribute ${name} is a ${type}; read it with "type": "number".`);
  const rows = new Float64Array((attribute.data.length / attribute.size) * 3);
  for (let element = 0; element < rows.length / 3; element++) {
    for (let channel = 0; channel < Math.min(3, attribute.size); channel++) rows[element * 3 + channel] = attribute.data[element * attribute.size + channel];
  }
  return rows;
}

function meanRows(mesh, rows, width, from, to) {
  if (from === to) return rows;
  const lists = sourceLists(mesh, from, to);
  const moved = new Float64Array(lists.length * width);
  for (let target = 0; target < lists.length; target++) {
    if (lists[target].length === 0) continue;
    for (const source of lists[target]) {
      for (let channel = 0; channel < width; channel++) moved[target * width + channel] += rows[source * width + channel];
    }
    for (let channel = 0; channel < width; channel++) moved[target * width + channel] /= lists[target].length;
  }
  return moved;
}

function readForField(mesh, name, width, domain, sourceDomain) {
  const candidates = sourceDomain ? [requireDomain(sourceDomain)] : [domain, ...DOMAINS.filter(each => each !== domain)];
  const where = candidates.find(each => Object.hasOwn(mesh.attributes[each], name));
  if (!where) {
    const known = listAttributes(mesh).filter(entry => !entry.builtin).map(entry => `${entry.name} (${entry.domain})`).join(', ') || 'none';
    throw new RangeError(`Unknown attribute ${name}${sourceDomain ? ` on the ${sourceDomain} domain` : ''}. Known attributes: ${known}. Make one with a store_attribute edit or setAttribute before this one.`);
  }
  const attribute = mesh.attributes[where][name];
  const rows = fieldRows(attribute, describeAttribute(attribute), width, name);
  return meanRows(mesh, rows, width, where, domain);
}

registerAttributeReader(readForField);
registerAttributeTools({ DOMAINS, MAX_ATTRIBUTE_ELEMENTS, getAttribute, setAttribute, removeAttribute, sourceLists });

/**
 * Capture a field expression into an attribute of `domain` and `type`: the expression runs over that domain's elements and
 * the numbers are stored by the type rules (int rounds, bool is "not 0", color takes a vector as r, g, b with alpha 1).
 */
export function captureField(mesh, expression, { name, domain, type }) {
  requireUserName(name, 'captureField');
  requireDomain(domain);
  requireType(type);
  requireRoom(mesh, domain, name);
  const context = meshFieldContext(mesh, domain);
  if (context.count > MAX_FIELD_ELEMENTS) throw new RangeError(`captureField over ${context.count} ${domain} elements is over the limit of ${MAX_FIELD_ELEMENTS}.`);
  const vectorType = type === 'float2' || type === 'float3' || type === 'color';
  const result = evaluateField(expression, context, { kind: vectorType ? 'vector' : 'scalar' });
  const data = allocate(type, context.count);
  for (let element = 0; element < context.count; element++) {
    const row = vectorType ? [result.values[element * 3], result.values[element * 3 + 1], result.values[element * 3 + 2]] : [result.values[element]];
    const stored = type === 'bool' ? [row[0] === 0 ? 0 : 1] : convertRow(row, vectorType ? 'float3' : 'float', type, 0.5);
    data.set(stored, element * SIZE_OF_TYPE[type]);
  }
  return withAttribute(mesh, domain, name, { data, size: SIZE_OF_TYPE[type] });
}
