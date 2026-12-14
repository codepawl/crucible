import { MATERIAL_SLOT_ATTRIBUTE, MAX_MATERIAL_SLOTS } from './mesh-operations.js';
import { cornerFaces, edgeCornerTable } from './mesh-topology.js';
import { faceNormals, vertexNormals } from './mesh-normals.js';

// Selection by material slot or face set (faces), and the `similar` rule for edges and vertices. These load with the mesh
// module (mesh-select-rules.js registers them), so a bundle that never edits a mesh does not carry them. Every rule is
// deterministic and linear in the mesh, plus a sort of the seed values.
//
//   face rule    { "slot": 1 }                                       faces assigned to material slot 1 (the position in the geometry's slots list)
//   face rule    { "faceSet": 3 }                                    faces of sculpt face set 3
//   edge rule    { "similar": { "from": edgeRule, "by": "length", "threshold": 0.1 } }
//   vertex rule  { "similar": { "from": vertexRule, "by": "valence" } }

export const MAX_LISTED_IDS = 16;
export const MAX_SIMILAR_VERTEX_NORMAL_SEEDS = 256;
export const EDGE_SIMILAR_METRICS = Object.freeze(['length', 'angle', 'sharp', 'crease']);
export const VERTEX_SIMILAR_METRICS = Object.freeze(['valence', 'normal']);
const FACE_SET_ATTRIBUTE = 'face_set';

export const SLOT_SELECTION_NOTES = `Face rules {"slot":n} (faces assigned to material slot n, a position in the geometry slots list; a slot no face uses is refused with the slots in use) and {"faceSet":id} (faces of that sculpt face set; an unknown id is refused with the ids present). {"similar":{"from":rule,"by":...,"threshold":...}} also works on edges (by length, relative tolerance default 0.1; angle between the two faces, degrees default 10; sharp; crease, absolute default 0.01) and on vertices (by valence; normal, degrees default 10, at most ${MAX_SIMILAR_VERTEX_NORMAL_SEEDS} seed vertices); sharp, crease and valence take no threshold.`;

function ruleError(name, message) {
  return new TypeError(`Selection rule ${name}: ${message}`);
}

function describeValue(value) {
  return JSON.stringify(value) ?? String(value);
}

function listCapped(entries) {
  const shown = entries.slice(0, MAX_LISTED_IDS).join(', ');
  return entries.length > MAX_LISTED_IDS ? `${shown}, and ${entries.length - MAX_LISTED_IDS} more` : shown || 'none';
}

function assertOnlyKeys(name, node, allowed) {
  const extra = Object.keys(node).filter(key => key !== name && !allowed.includes(key));
  if (extra.length) throw ruleError(name, `unknown fields ${extra.join(', ')}; this rule takes ${[name, ...allowed].join(', ')}.`);
}

function faceCountsByValue(values, faceCount) {
  const counts = new Map();
  for (let face = 0; face < faceCount; face += 1) counts.set(values[face], (counts.get(values[face]) ?? 0) + 1);
  return [...counts.entries()].sort((first, second) => first[0] - second[0]);
}

function maskOfFacesWith(values, faceCount, wanted) {
  const mask = new Uint8Array(faceCount);
  for (let face = 0; face < faceCount; face += 1) if (values[face] === wanted) mask[face] = 1;
  return mask;
}

function slotMask(mesh, node) {
  assertOnlyKeys('slot', node, []);
  const slot = node.slot;
  if (typeof slot === 'string') {
    throw ruleError('slot', `got the material id ${describeValue(slot)}, but a mesh edit only knows slot positions; pass the whole number position of ${describeValue(slot)} in the geometry slots list, from 0 to ${MAX_MATERIAL_SLOTS - 1}.`);
  }
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_MATERIAL_SLOTS) {
    throw ruleError('slot', `must be a whole number from 0 to ${MAX_MATERIAL_SLOTS - 1}; got ${describeValue(slot)}.`);
  }
  const slots = mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data;
  const values = slots ?? new Uint8Array(mesh.faceCount);
  const inUse = faceCountsByValue(values, mesh.faceCount);
  if (!inUse.some(([value]) => value === slot)) {
    throw ruleError('slot', `no face uses slot ${slot}; slots in use: ${listCapped(inUse.map(([value, count]) => `${value} (${count} faces)`))}. Assign faces with a material_slot edit first, or pass one of those.`);
  }
  return maskOfFacesWith(values, mesh.faceCount, slot);
}

function faceSetMask(mesh, node) {
  assertOnlyKeys('faceSet', node, []);
  const id = node.faceSet;
  if (!Number.isInteger(id) || id < 0) throw ruleError('faceSet', `must be a whole number of 0 or more; got ${describeValue(id)}.`);
  const attribute = mesh.attributes.face[FACE_SET_ATTRIBUTE];
  const present = attribute?.size === 1 ? faceCountsByValue(attribute.data, mesh.faceCount) : [];
  if (!present.some(([value]) => value === id)) {
    throw ruleError('faceSet', `no face belongs to face set ${id}; ids present: ${listCapped(present.map(([value, count]) => `${value} (${count} faces)`))}. Paint face sets with a sculpt faceSet stroke first, or pass one of those.`);
  }
  return maskOfFacesWith(attribute.data, mesh.faceCount, id);
}

/** The mask for a `slot` or `faceSet` face rule. */
export function selectFaceLeaf(mesh, kind, node) {
  return kind === 'slot' ? slotMask(mesh, node) : faceSetMask(mesh, node);
}

function similarSpec(node, metrics, element) {
  const spec = node.similar;
  if (Object.keys(node).length !== 1 || !spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw ruleError('similar', `an ${element} rule needs { from, by, threshold? } alone.`);
  }
  const extra = Object.keys(spec).filter(key => key !== 'from' && key !== 'by' && key !== 'threshold');
  if (extra.length) throw ruleError('similar', `unknown fields ${extra.join(', ')}; an ${element} rule takes from, by, threshold.`);
  if (!metrics.includes(spec.by)) throw ruleError('similar', `by must be one of ${metrics.join(', ')} for ${element === 'vertex' ? 'vertices' : 'edges'}; got ${describeValue(spec.by)}.`);
  return spec;
}

function thresholdOf(spec, fallback, maximum, label) {
  const value = spec.threshold ?? fallback;
  if (!Number.isFinite(value) || value < 0 || value > maximum) {
    throw ruleError('similar', `threshold for ${spec.by} is ${label} from 0 to ${maximum}; got ${describeValue(spec.threshold)}.`);
  }
  return value;
}

function refuseThreshold(spec) {
  if (spec.threshold !== undefined) throw ruleError('similar', `${spec.by} takes no threshold; remove it (got ${describeValue(spec.threshold)}).`);
}

/** Mask of the elements whose value lies within `halfWidth(seedValue)` of some seed value; NaN values never match. Sorts the seeds, merges their intervals, and binary searches each element. */
function maskNearSeedValues(values, seedElements, halfWidth) {
  const centers = seedElements.map(element => values[element]).filter(Number.isFinite).sort((first, second) => first - second);
  const starts = [];
  const ends = [];
  for (const center of centers) {
    const low = center - halfWidth(center);
    const high = center + halfWidth(center);
    if (ends.length && low <= ends[ends.length - 1]) ends[ends.length - 1] = Math.max(ends[ends.length - 1], high);
    else {
      starts.push(low);
      ends.push(high);
    }
  }
  const mask = new Uint8Array(values.length);
  for (let element = 0; element < values.length; element += 1) {
    const value = values[element];
    if (!Number.isFinite(value)) continue;
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= value) low = middle + 1;
      else high = middle;
    }
    if (low > 0 && value <= ends[low - 1]) mask[element] = 1;
  }
  return mask;
}

function indicesOf(mask) {
  const indices = [];
  for (let index = 0; index < mask.length; index += 1) if (mask[index]) indices.push(index);
  return indices;
}

function edgeLengths(mesh) {
  const lengths = new Float64Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    const first = mesh.edgeVertices[edge * 2] * 3;
    const second = mesh.edgeVertices[edge * 2 + 1] * 3;
    lengths[edge] = Math.hypot(mesh.positions[first] - mesh.positions[second], mesh.positions[first + 1] - mesh.positions[second + 1], mesh.positions[first + 2] - mesh.positions[second + 2]);
  }
  return lengths;
}

/** Degrees between the two faces of each edge; NaN for an edge that does not have exactly two faces. */
function edgeAngles(mesh) {
  const table = edgeCornerTable(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const { normals } = faceNormals(mesh);
  const angles = new Float64Array(mesh.edgeCount).fill(Number.NaN);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) continue;
    const first = facesOfCorners[table.edgeCorners[table.edgeOffsets[edge]]] * 3;
    const second = facesOfCorners[table.edgeCorners[table.edgeOffsets[edge] + 1]] * 3;
    const cosine = normals[first] * normals[second] + normals[first + 1] * normals[second + 1] + normals[first + 2] * normals[second + 2];
    angles[edge] = Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;
  }
  return angles;
}

function edgeColumn(mesh, name, by) {
  const column = mesh.attributes.edge?.[name]?.data;
  if (!column) {
    const have = EDGE_SIMILAR_METRICS.filter(metric => metric === 'length' || metric === 'angle' || mesh.attributes.edge?.[metric]);
    throw ruleError('similar', `this mesh has no ${name} marks on its edges, so it cannot match by ${by}; use one of ${have.join(', ')}, or mark edges first.`);
  }
  return column;
}

/** The edge mask of `{ similar: { from, by, threshold? } }`; `selectInner` evaluates the `from` edge rule. */
export function selectSimilarEdges(mesh, node, selectInner) {
  const spec = similarSpec(node, EDGE_SIMILAR_METRICS, 'edge');
  const by = spec.by;
  const flagOrValue = by === 'sharp' || by === 'crease' ? edgeColumn(mesh, by, by) : null;
  if (by === 'sharp') refuseThreshold(spec);
  const tolerance = by === 'length' ? thresholdOf(spec, 0.1, 10, 'a relative tolerance') : by === 'angle' ? thresholdOf(spec, 10, 180, 'degrees') : by === 'crease' ? thresholdOf(spec, 0.01, 100, 'an absolute tolerance') : 0;
  const seeds = indicesOf(selectInner(spec.from));
  const mask = new Uint8Array(mesh.edgeCount);
  if (seeds.length === 0) return mask;
  if (by === 'sharp') {
    const seedFlags = new Set(seeds.map(edge => (flagOrValue[edge] > 0 ? 1 : 0)));
    for (let edge = 0; edge < mesh.edgeCount; edge += 1) if (seedFlags.has(flagOrValue[edge] > 0 ? 1 : 0)) mask[edge] = 1;
    return mask;
  }
  if (by === 'length') return maskNearSeedValues(edgeLengths(mesh), seeds, length => tolerance * Math.max(length, 1e-9) + 1e-9);
  if (by === 'angle') return maskNearSeedValues(edgeAngles(mesh), seeds, () => tolerance + 1e-6);
  return maskNearSeedValues(Float64Array.from(flagOrValue), seeds, () => tolerance + 1e-9);
}

function vertexValences(mesh) {
  const valences = new Uint32Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    valences[mesh.edgeVertices[edge * 2]] += 1;
    valences[mesh.edgeVertices[edge * 2 + 1]] += 1;
  }
  return valences;
}

function normalMask(mesh, seeds, degrees) {
  if (seeds.length > MAX_SIMILAR_VERTEX_NORMAL_SEEDS) {
    throw ruleError('similar', `by normal compares every vertex with every seed, so it takes at most ${MAX_SIMILAR_VERTEX_NORMAL_SEEDS} seed vertices; the from rule selects ${seeds.length}. Narrow it, for example with one vertex per direction.`);
  }
  const normals = vertexNormals(mesh);
  const minimumCosine = Math.cos(degrees * Math.PI / 180) - 1e-6;
  const mask = new Uint8Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
    const base = vertex * 3;
    if (normals[base] === 0 && normals[base + 1] === 0 && normals[base + 2] === 0) continue;
    for (const seed of seeds) {
      const other = seed * 3;
      if (normals[base] * normals[other] + normals[base + 1] * normals[other + 1] + normals[base + 2] * normals[other + 2] >= minimumCosine) {
        mask[vertex] = 1;
        break;
      }
    }
  }
  return mask;
}

/** The vertex mask of `{ similar: { from, by, threshold? } }`; `selectInner` evaluates the `from` vertex rule. */
export function selectSimilarVertices(mesh, node, selectInner) {
  const spec = similarSpec(node, VERTEX_SIMILAR_METRICS, 'vertex');
  if (spec.by === 'valence') refuseThreshold(spec);
  const degrees = spec.by === 'normal' ? thresholdOf(spec, 10, 180, 'degrees') : 0;
  const seeds = indicesOf(selectInner(spec.from));
  const mask = new Uint8Array(mesh.vertexCount);
  if (seeds.length === 0) return mask;
  if (spec.by === 'normal') return normalMask(mesh, seeds, degrees);
  const valences = vertexValences(mesh);
  const seedValences = new Set(seeds.map(vertex => valences[vertex]));
  for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) if (seedValences.has(valences[vertex])) mask[vertex] = 1;
  return mask;
}
