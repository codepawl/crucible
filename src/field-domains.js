import { TAG_PREFIX, meshTags, vertexGroupWeights } from './mesh-data.js';
import { NAMED_ATTRIBUTE_PREFIX, readAttributeOnDomain, readNamedAttribute } from './mesh-named-attributes.js';
import { faceNormals } from './mesh-normals.js';
import { MAX_FIELD_ELEMENTS, MAX_FIELD_WORK, meshFieldContext, registerFieldDomain, registerFieldSource } from './mesh-fields.js';
import { compileNode, constantScalar, nameFailingElement, scalarValue, vectorValue } from './expression.js';
import {
  edgeAngles, faceAreaValues, installDomainReads, islandIndices, meshOf, neighborValues, settingsOf, topologyOf,
} from './field-mesh-inputs.js';

// The edge and face-corner domains of a mesh field. An edge is one of mesh.edgeCount edges, in the order the mesh stores
// them, and a corner is one of mesh.cornerCount face corners, in storage order. A value moves between domains by one
// rule each, and every move is linear in the mesh:
//
//   point -> edge    mean of the two ends          edge -> point    mean of the edges that meet there
//   point -> corner  copy                          corner -> point  mean of the corners at the point
//   face -> edge     mean of the faces around it   edge -> face     mean of the edges of the face
//   face -> corner   copy                          corner -> face   mean of the corners of the face
//   edge -> corner   copy (the edge from this corner to the next corner of its face)
//   corner -> edge   mean of the corners whose edge it is
//   point <-> face   mean over the corners that join them
//
// A point, edge or face nothing touches reads 0.

export const FIELD_DOMAINS = Object.freeze(['point', 'edge', 'face', 'corner']);

const topologies = new WeakMap();

function fieldError(message) {
  return new TypeError(`Field expression: ${message}`);
}

/** Faces around each edge in face order, the face of each corner and the edge ends; built once per mesh. */
export function domainTopology(mesh) {
  let topology = topologies.get(mesh);
  if (topology) return topology;
  const cornerFaces = new Uint32Array(mesh.cornerCount);
  const edgeFaces = Array.from({ length: mesh.edgeCount }, () => []);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      cornerFaces[corner] = face;
      const faces = edgeFaces[mesh.cornerEdges[corner]];
      if (faces[faces.length - 1] !== face) faces.push(face);
    }
  }
  const edgeEnds = Array.from({ length: mesh.edgeCount }, (_, edge) => [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]]);
  topology = { cornerFaces, edgeFaces, edgeEnds, cornerEdges: mesh.cornerEdges };
  topologies.set(mesh, topology);
  return topology;
}

export function domainSize(mesh, domain) {
  if (domain === 'point') return mesh.vertexCount;
  if (domain === 'edge') return mesh.edgeCount;
  if (domain === 'face') return mesh.faceCount;
  return mesh.cornerCount;
}

// The element of a domain that each corner belongs to; null for the corner domain itself.
function cornerElements(mesh, domain) {
  if (domain === 'point') return mesh.cornerVertices;
  if (domain === 'edge') return mesh.cornerEdges;
  if (domain === 'face') return domainTopology(mesh).cornerFaces;
  return null;
}

function averageEnds(mesh, values, width) {
  const averages = new Float64Array(mesh.edgeCount * width);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    for (let channel = 0; channel < width; channel++) averages[edge * width + channel] = (values[first * width + channel] + values[second * width + channel]) / 2;
  }
  return averages;
}

function divideByCounts(sums, counts, width) {
  for (let element = 0; element < counts.length; element++) {
    for (let channel = 0; channel < width; channel++) sums[element * width + channel] = counts[element] ? sums[element * width + channel] / counts[element] : 0;
  }
  return sums;
}

function averageAtPoints(mesh, edgeValues, width) {
  const sums = new Float64Array(mesh.vertexCount * width);
  const counts = new Uint32Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    for (const vertex of [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]]) {
      counts[vertex]++;
      for (let channel = 0; channel < width; channel++) sums[vertex * width + channel] += edgeValues[edge * width + channel];
    }
  }
  return divideByCounts(sums, counts, width);
}

/** Move `width` numbers per element from one domain to another by the rules above. Returns the input when the domains match. */
export function convertDomain(mesh, values, width, from, to) {
  if (from === to) return values;
  if (from === 'point' && to === 'edge') return averageEnds(mesh, values, width);
  if (from === 'edge' && to === 'point') return averageAtPoints(mesh, values, width);
  const sources = cornerElements(mesh, from);
  const targets = cornerElements(mesh, to);
  const result = new Float64Array(domainSize(mesh, to) * width);
  const counts = new Uint32Array(domainSize(mesh, to));
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const source = sources ? sources[corner] : corner;
    const target = targets ? targets[corner] : corner;
    counts[target]++;
    for (let channel = 0; channel < width; channel++) result[target * width + channel] += values[source * width + channel];
  }
  return divideByCounts(result, counts, width);
}

function normalizeRows(values) {
  for (let offset = 0; offset < values.length; offset += 3) {
    const length = Math.hypot(values[offset], values[offset + 1], values[offset + 2]);
    if (length === 0) continue;
    values[offset] /= length;
    values[offset + 1] /= length;
    values[offset + 2] /= length;
  }
  return values;
}

// ---------------------------------------------------------------------------------------------------------------
// Topology reads that only these domains add.

export function edgeLengths(mesh) {
  const lengths = new Float64Array(mesh.edgeCount);
  const { positions } = mesh;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2] * 3;
    const second = mesh.edgeVertices[edge * 2 + 1] * 3;
    lengths[edge] = Math.hypot(positions[first] - positions[second], positions[first + 1] - positions[second + 1], positions[first + 2] - positions[second + 2]);
  }
  return lengths;
}

/** 1 for an edge with exactly one face, else 0 (an edge with no face or with more than two is not a border). */
export function boundaryEdges(mesh) {
  return Float64Array.from(domainTopology(mesh).edgeFaces, faces => (faces.length === 1 ? 1 : 0));
}

/** Faces around each edge, 0 for an edge no face uses. */
export function edgeFaceCounts(mesh) {
  return Float64Array.from(domainTopology(mesh).edgeFaces, faces => faces.length);
}

/** Edges that share an end with each edge. */
export function edgeNeighborCounts(mesh) {
  const degrees = new Uint32Array(mesh.vertexCount);
  for (let end = 0; end < mesh.edgeVertices.length; end++) degrees[mesh.edgeVertices[end]]++;
  return Float64Array.from({ length: mesh.edgeCount }, (_, edge) => degrees[mesh.edgeVertices[edge * 2]] + degrees[mesh.edgeVertices[edge * 2 + 1]] - 2);
}

/** Interior angle in radians at every corner, 0 to 2 pi: above pi where the face bends inward. A flat face has no turn, so its corners read 0 or pi. */
export function cornerAngles(mesh) {
  const { normals } = faceNormals(mesh);
  const { positions, cornerVertices, faceOffsets } = mesh;
  const angles = new Float64Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = faceOffsets[face];
    const end = faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const here = cornerVertices[corner] * 3;
      const next = cornerVertices[corner + 1 < end ? corner + 1 : start] * 3;
      const previous = cornerVertices[corner > start ? corner - 1 : end - 1] * 3;
      const ax = positions[next] - positions[here];
      const ay = positions[next + 1] - positions[here + 1];
      const az = positions[next + 2] - positions[here + 2];
      const bx = positions[previous] - positions[here];
      const by = positions[previous + 1] - positions[here + 1];
      const bz = positions[previous + 2] - positions[here + 2];
      const turn = (ay * bz - az * by) * normals[face * 3] + (az * bx - ax * bz) * normals[face * 3 + 1] + (ax * by - ay * bx) * normals[face * 3 + 2];
      const angle = Math.atan2(turn, ax * bx + ay * by + az * bz);
      angles[corner] = angle < 0 ? angle + 2 * Math.PI : angle;
    }
  }
  return angles;
}

export function cornerIndicesInFace(mesh) {
  const indices = new Float64Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) indices[corner] = corner - mesh.faceOffsets[face];
  }
  return indices;
}

// ---------------------------------------------------------------------------------------------------------------
// The contexts an expression runs over.

function domainContext(mesh, domain, loadSurface) {
  const cache = {};
  const fromPoints = (values, width) => convertDomain(mesh, values, width, 'point', domain);
  return {
    mesh,
    domain,
    count: domainSize(mesh, domain),
    positions: () => (cache.positions ??= fromPoints(mesh.positions, 3)),
    normals: () => {
      if (cache.normals) return cache.normals;
      const flat = convertDomain(mesh, faceNormals(mesh).normals, 3, 'face', domain);
      cache.normals = domain === 'edge' ? normalizeRows(flat) : flat;
      return cache.normals;
    },
    loadSurface,
    group: name => fromPoints(vertexGroupWeights(mesh, name), 1),
    attribute: (name, width, sourceDomain) => {
      if (!sourceDomain && mesh.attributes.point[NAMED_ATTRIBUTE_PREFIX + name]) return fromPoints(readNamedAttribute(mesh, name, width, true), width);
      return readAttributeOnDomain(mesh, name, width, domain, sourceDomain);
    },
    tag: name => {
      const attribute = mesh.attributes.face[TAG_PREFIX + name];
      if (!attribute) throw new RangeError(`Unknown tag ${name}. Known tags: ${meshTags(mesh).join(', ') || 'none'}.`);
      return convertDomain(mesh, attribute.data, 1, 'face', domain);
    },
  };
}

registerFieldDomain('edge', (mesh, loadSurface) => domainContext(mesh, 'edge', loadSurface));
registerFieldDomain('corner', (mesh, loadSurface) => domainContext(mesh, 'corner', loadSurface));

// ---------------------------------------------------------------------------------------------------------------
// Mesh inputs on these domains. field-mesh-inputs.js asks domainReads for the edge and corner values of the inputs it owns.

const EVERY_DOMAIN = FIELD_DOMAINS;
const fromFaces = (mesh, domain, values) => convertDomain(mesh, values, 1, 'face', domain);
const fromEdges = (mesh, domain, values) => convertDomain(mesh, values, 1, 'edge', domain);

const READS = new Map([
  ['faceArea', { domains: EVERY_DOMAIN, read: (mesh, domain) => fromFaces(mesh, domain, faceAreaValues(mesh, 'face')) }],
  ['edgeAngle', {
    domains: EVERY_DOMAIN,
    read: (mesh, domain) => (domain === 'edge' ? edgeAngles(mesh, domainTopology(mesh)).edge : fromFaces(mesh, domain, edgeAngles(mesh, topologyOf(mesh)).face)),
  }],
  ['island', {
    domains: EVERY_DOMAIN,
    read: (mesh, domain) => {
      const { point } = islandIndices(mesh);
      if (domain === 'edge') return Float64Array.from({ length: mesh.edgeCount }, (_, edge) => point[mesh.edgeVertices[edge * 2]]);
      return Float64Array.from(mesh.cornerVertices, vertex => point[vertex]);
    },
  }],
  ['neighbors', {
    domains: EVERY_DOMAIN,
    read: (mesh, domain, read) => (domain === 'edge' ? (read === 'faces' ? edgeFaceCounts(mesh) : edgeNeighborCounts(mesh)) : fromFaces(mesh, domain, neighborValues(mesh, 'face', read))),
  }],
  ['edgeLength', { domains: EVERY_DOMAIN, read: (mesh, domain) => fromEdges(mesh, domain, edgeLengths(mesh)) }],
  ['isBoundary', { domains: EVERY_DOMAIN, read: (mesh, domain) => fromEdges(mesh, domain, boundaryEdges(mesh)).map(value => (value > 0 ? 1 : 0)) }],
  ['cornerAngle', { domains: ['point', 'face', 'corner'], read: (mesh, domain) => convertDomain(mesh, cornerAngles(mesh), 1, 'corner', domain) }],
  ['cornerIndex', { domains: ['corner'], read: mesh => cornerIndicesInFace(mesh) }],
]);

function domainReads(name, mesh, domain, read) {
  const entry = READS.get(name);
  if (!entry || !entry.domains.includes(domain)) {
    const valid = [...READS].filter(([, other]) => other.domains.includes(domain)).map(([input]) => input);
    throw fieldError(`${name} is not defined on the ${domain} domain. Mesh inputs on the ${domain} domain: ${valid.join(', ')}; attr, noise and random work on every domain.`);
  }
  return entry.read(mesh, domain, read);
}

function compileRead(name) {
  return (node, state) => {
    settingsOf(node, name, []);
    const context = meshOf(state.context, name);
    if (!context) return constantScalar(0);
    const values = domainReads(name, context.mesh, context.domain);
    return scalarValue(index => values[index]);
  };
}

// Evaluates the value over the elements of another domain, then moves it to the domain of the expression.
function compileOnDomain(node, state, depth) {
  const settings = settingsOf(node, 'onDomain', ['domain', 'value']);
  if (!FIELD_DOMAINS.includes(settings.domain)) throw fieldError(`onDomain domain must be one of ${FIELD_DOMAINS.join(', ')}.`);
  if (settings.value === undefined) throw fieldError('onDomain needs "value": an expression to evaluate over that domain, such as {"edgeLength":{}}.');
  const outer = state.context;
  const context = meshOf(outer, 'onDomain');
  if (!context) return compileNode(settings.value, state, depth + 1);
  const inner = meshFieldContext(context.mesh, settings.domain, outer.loadSurface);
  state.context = inner;
  let compiled;
  try {
    compiled = compileNode(settings.value, state, depth + 1);
  } finally {
    state.context = outer;
  }
  if (compiled.kind !== 'scalar' && compiled.kind !== 'vector') throw fieldError('onDomain "value" needs a number or a vector.');
  if (inner.count > MAX_FIELD_ELEMENTS) throw new RangeError(`Field expression: ${inner.count} elements is over the limit of ${MAX_FIELD_ELEMENTS}, so onDomain cannot run over the ${settings.domain} domain.`);
  if (inner.count * state.nodeCount > MAX_FIELD_WORK) throw new RangeError(`Field expression: ${state.nodeCount} nodes over ${inner.count} elements is over the work limit of ${MAX_FIELD_WORK}.`);
  const width = compiled.kind === 'vector' ? 3 : 1;
  const parts = width === 3 ? compiled.parts : [compiled.evaluate];
  const values = new Float64Array(inner.count * width);
  for (let index = 0; index < inner.count; index++) {
    for (let channel = 0; channel < width; channel++) {
      let value;
      try {
        value = parts[channel](index);
      } catch (error) {
        throw nameFailingElement(error, index);
      }
      values[index * width + channel] = Number.isFinite(value) ? value : 0;
    }
  }
  const moved = convertDomain(context.mesh, values, width, settings.domain, outer.domain);
  if (width === 1) return scalarValue(index => moved[index]);
  return vectorValue(index => moved[index * 3], index => moved[index * 3 + 1], index => moved[index * 3 + 2]);
}

installDomainReads(domainReads);
for (const name of ['edgeLength', 'isBoundary', 'cornerAngle', 'cornerIndex']) registerFieldSource(name, compileRead(name));
registerFieldSource('onDomain', compileOnDomain);
