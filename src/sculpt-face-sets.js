import { withFaceAttributes } from './mesh-convert.js';
import { DOMAINS, createMeshData } from './mesh-data.js';
import { faceNormals } from './mesh-normals.js';
import { MATERIAL_SLOT_ATTRIBUTE } from './mesh-operations.js';
import { selectFaces } from './mesh-select.js';
import { cornerFaces, edgeCornerTable } from './mesh-topology.js';

// Face sets: named groups of faces for sculpting one region at a time. A face set is one whole number per face in the face
// attribute `face_set` (Uint32, 0 = no set), the attribute the Studio face set brush and the { "faceSet": id } selection rule
// already use. Names live in a plain { id: name } record that you pass in and get back, because a mesh attribute holds only
// numbers. Every function returns a new mesh and leaves its input alone; ids follow the lowest face index of each region, so
// one mesh always gives the same ids.

export const FACE_SET_ATTRIBUTE = 'face_set';
export const MAX_FACE_SET_FACES = 1_000_000;
export const MAX_FACE_SET_STEPS = 64;
export const MAX_FACE_SET_FEATHER = 16;
export const MAX_FACE_SET_NAME_LENGTH = 64;
const MAX_LISTED_IDS = 16;
const MAX_PAIRED_EDGE_FACES = 4;
const UV_TOLERANCE = 1e-6;
const COSINE_TOLERANCE = 1e-9;

function fail(name, message) {
  return new RangeError(`${name}: ${message}`);
}

function checkMesh(mesh, name) {
  if (!mesh || typeof mesh.faceCount !== 'number' || !mesh.attributes) throw new TypeError(`${name}: pass a polygon mesh from createMeshData.`);
  if (mesh.faceCount > MAX_FACE_SET_FACES) throw fail(name, `the mesh has ${mesh.faceCount} faces; at most ${MAX_FACE_SET_FACES} are supported. Split the mesh or decimate it first.`);
}

function checkOptions(options, allowed, name) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError(`${name}: options must be an object like { ${allowed[0]} }.`);
  const extra = Object.keys(options).filter(key => !allowed.includes(key));
  if (extra.length) throw new TypeError(`${name}: unknown option ${extra.join(', ')}; this function takes ${allowed.join(', ')}.`);
}

function checkWholeNumber(value, minimum, maximum, label, name) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw fail(name, `${label} must be a whole number from ${minimum} to ${maximum}; got ${JSON.stringify(value)}.`);
}

function readIds(mesh) {
  const attribute = mesh.attributes.face[FACE_SET_ATTRIBUTE];
  return attribute?.size === 1 ? Uint32Array.from(attribute.data) : new Uint32Array(mesh.faceCount);
}

function faceCountsById(ids) {
  const counts = new Map();
  for (const id of ids) if (id > 0) counts.set(id, (counts.get(id) ?? 0) + 1);
  return new Map([...counts.entries()].sort((first, second) => first[0] - second[0]));
}

function describeKnown(counts) {
  const entries = [...counts.entries()].map(([id, faces]) => `${id} (${faces} faces)`);
  const shown = entries.slice(0, MAX_LISTED_IDS).join(', ');
  if (entries.length === 0) return 'none yet; create sets first with faceSetsFromNormals, faceSetsFromLooseParts, faceSetsFromMaterials, faceSetsFromSeams or faceSetFromSelection';
  return entries.length > MAX_LISTED_IDS ? `${shown}, and ${entries.length - MAX_LISTED_IDS} more` : shown;
}

function requireKnownIds(ids, wanted, name) {
  const counts = faceCountsById(ids);
  for (const id of wanted) {
    if (!Number.isInteger(id) || id < 1) throw fail(name, `a face set id must be a whole number of 1 or more; got ${JSON.stringify(id)}. Known ids: ${describeKnown(counts)}.`);
    if (!counts.has(id)) throw fail(name, `face set ${id} does not exist. Known ids: ${describeKnown(counts)}.`);
  }
  return counts;
}

function readNames(names, name) {
  if (names === undefined) return {};
  if (names === null || typeof names !== 'object' || Array.isArray(names)) throw new TypeError(`${name}: names must be an object like { "1": "left arm" }.`);
  return names;
}

function keptNames(names, counts) {
  const kept = {};
  for (const [id, label] of Object.entries(names)) if (counts.has(Number(id))) kept[id] = label;
  return kept;
}

/** The counts of a mesh's face sets: `{ setCount, sets: [{ id, name, faces }], unassigned }`, ids ascending. */
export function summarizeFaceSets(mesh, names = {}) {
  checkMesh(mesh, 'summarizeFaceSets');
  const ids = readIds(mesh);
  const counts = faceCountsById(ids);
  const sets = [...counts.entries()].map(([id, faces]) => ({ id, name: names[id] ?? null, faces }));
  const assigned = sets.reduce((total, set) => total + set.faces, 0);
  return { setCount: sets.length, sets, unassigned: mesh.faceCount - assigned };
}

function finish(mesh, ids, names, extra = {}) {
  const counts = faceCountsById(ids);
  const next = withFaceAttributes(mesh, { [FACE_SET_ATTRIBUTE]: { data: ids, size: 1 } });
  return { mesh: next, names: keptNames(names, counts), summary: summarizeFaceSets(next, names), ...extra };
}

/** The faces on each edge: face `faceAt(index)` for index from `offsets[edge]` to `offsets[edge + 1]`. */
function edgeFaceRows(mesh) {
  const table = edgeCornerTable(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const faceAt = index => facesOfCorners[table.edgeCorners[index]];
  return { offsets: table.edgeOffsets, faceAt };
}

/**
 * Faces that share an edge, as rows: `neighbors` and `edges` hold the other face and the shared edge. An edge shared by
 * more than 4 faces links its faces in a chain instead of in every pair, so the table stays linear in the corners.
 */
function faceAdjacency(mesh) {
  const { offsets: edgeOffsets, faceAt } = edgeFaceRows(mesh);
  const offsets = new Uint32Array(mesh.faceCount + 1);
  const forEachLink = visit => {
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const start = edgeOffsets[edge];
      const end = edgeOffsets[edge + 1];
      if (end - start > MAX_PAIRED_EDGE_FACES) {
        for (let index = start + 1; index < end; index++) visit(faceAt(index - 1), faceAt(index), edge);
        continue;
      }
      for (let first = start; first < end; first++) {
        for (let second = first + 1; second < end; second++) visit(faceAt(first), faceAt(second), edge);
      }
    }
  };
  forEachLink((first, second) => {
    offsets[first + 1]++;
    offsets[second + 1]++;
  });
  for (let face = 0; face < mesh.faceCount; face++) offsets[face + 1] += offsets[face];
  const neighbors = new Uint32Array(offsets[mesh.faceCount]);
  const edges = new Uint32Array(offsets[mesh.faceCount]);
  const fill = offsets.slice(0, mesh.faceCount);
  forEachLink((first, second, edge) => {
    neighbors[fill[first]] = second;
    edges[fill[first]++] = edge;
    neighbors[fill[second]] = first;
    edges[fill[second]++] = edge;
  });
  return { offsets, neighbors, edges };
}

/** Flood fill across edges where `joins(face, neighbor, edge)` holds; region ids count up from the lowest seed face index. */
function labelRegions(mesh, joins) {
  const { offsets, neighbors, edges } = faceAdjacency(mesh);
  const ids = new Uint32Array(mesh.faceCount);
  const stack = [];
  let regionCount = 0;
  for (let seed = 0; seed < mesh.faceCount; seed++) {
    if (ids[seed]) continue;
    regionCount++;
    ids[seed] = regionCount;
    stack.push(seed);
    while (stack.length) {
      const face = stack.pop();
      for (let index = offsets[face]; index < offsets[face + 1]; index++) {
        const neighbor = neighbors[index];
        if (ids[neighbor] || !joins(face, neighbor, edges[index])) continue;
        ids[neighbor] = regionCount;
        stack.push(neighbor);
      }
    }
  }
  return ids;
}

/** One set per connected part (faces joined through shared edges). */
export function faceSetsFromLooseParts(mesh, options = {}) {
  checkMesh(mesh, 'faceSetsFromLooseParts');
  checkOptions(options, ['names'], 'faceSetsFromLooseParts');
  const { names } = options;
  return finish(mesh, labelRegions(mesh, () => true), readNames(names, 'faceSetsFromLooseParts'));
}

/** One set per material slot in use, numbered by the first face that uses each slot; named "material slot N". */
export function faceSetsFromMaterials(mesh) {
  checkMesh(mesh, 'faceSetsFromMaterials');
  const slots = mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data;
  const idOfSlot = new Map();
  const ids = new Uint32Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    const slot = slots ? slots[face] : 0;
    if (!idOfSlot.has(slot)) idOfSlot.set(slot, idOfSlot.size + 1);
    ids[face] = idOfSlot.get(slot);
  }
  const names = {};
  for (const [slot, id] of idOfSlot) names[id] = `material slot ${slot}`;
  return finish(mesh, ids, names);
}

function cornerOnEdge(mesh, face, edge) {
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) if (mesh.cornerEdges[corner] === edge) return corner;
  return -1;
}

function nextCorner(mesh, corner, face) {
  return corner + 1 === mesh.faceOffsets[face + 1] ? mesh.faceOffsets[face] : corner + 1;
}

function uvAtVertex(mesh, uv, face, corner, vertex) {
  const used = mesh.cornerVertices[corner] === vertex ? corner : nextCorner(mesh, corner, face);
  return [uv[used * 2], uv[used * 2 + 1]];
}

function uvContinuousAcross(mesh, uv, edge, first, second) {
  const cornerFirst = cornerOnEdge(mesh, first, edge);
  const cornerSecond = cornerOnEdge(mesh, second, edge);
  const endpoints = [mesh.cornerVertices[cornerFirst], mesh.cornerVertices[nextCorner(mesh, cornerFirst, first)]];
  return endpoints.every(vertex => {
    const [firstU, firstV] = uvAtVertex(mesh, uv, first, cornerFirst, vertex);
    const [secondU, secondV] = uvAtVertex(mesh, uv, second, cornerSecond, vertex);
    return Math.abs(firstU - secondU) <= UV_TOLERANCE && Math.abs(firstV - secondV) <= UV_TOLERANCE;
  });
}

/** Regions bounded by edges marked in the edge attribute `seam` or where the corner UVs break; needs one of the two. */
export function faceSetsFromSeams(mesh, options = {}) {
  checkMesh(mesh, 'faceSetsFromSeams');
  checkOptions(options, ['names'], 'faceSetsFromSeams');
  const { names } = options;
  const marks = mesh.attributes.edge.seam?.data;
  const uv = mesh.attributes.corner.uv?.size === 2 ? mesh.attributes.corner.uv.data : null;
  if (!marks && !uv) throw fail('faceSetsFromSeams', 'the mesh has no UVs (corner attribute "uv") and no seam marks (edge attribute "seam"), so there is nothing to split on. Add UVs or mark seam edges first, or use faceSetsFromNormals.');
  const joins = (face, neighbor, edge) => !(marks && marks[edge] > 0) && !(uv && !uvContinuousAcross(mesh, uv, edge, face, neighbor));
  return finish(mesh, labelRegions(mesh, joins), readNames(names, 'faceSetsFromSeams'));
}

function checkAngle(angle, name) {
  if (typeof angle !== 'number' || !Number.isFinite(angle) || angle < 0 || angle > 180) throw fail(name, `angle is degrees from 0 to 180, such as 30; got ${JSON.stringify(angle)}.`);
}

function angleJoiner(mesh, angle) {
  const normals = faceNormals(mesh).normals;
  const minimumCosine = Math.cos(angle * Math.PI / 180) - COSINE_TOLERANCE;
  return (first, second) => normals[first * 3] * normals[second * 3] + normals[first * 3 + 1] * normals[second * 3 + 1] + normals[first * 3 + 2] * normals[second * 3 + 2] >= minimumCosine;
}

/** Flood fill: a face joins its neighbour while the angle between their normals is at most `angle` degrees (default 30). */
export function faceSetsFromNormals(mesh, options = {}) {
  checkMesh(mesh, 'faceSetsFromNormals');
  checkOptions(options, ['angle', 'names'], 'faceSetsFromNormals');
  const { angle = 30, names } = options;
  checkAngle(angle, 'faceSetsFromNormals');
  return finish(mesh, labelRegions(mesh, angleJoiner(mesh, angle)), readNames(names, 'faceSetsFromNormals'));
}

/** Regions bounded by edges marked in the edge attribute `sharp`; `angle` also splits where the faces bend past it. */
export function faceSetsFromSharpEdges(mesh, options = {}) {
  checkMesh(mesh, 'faceSetsFromSharpEdges');
  checkOptions(options, ['angle', 'names'], 'faceSetsFromSharpEdges');
  const { angle, names } = options;
  const marks = mesh.attributes.edge.sharp?.data;
  if (angle !== undefined) checkAngle(angle, 'faceSetsFromSharpEdges');
  if (!marks && angle === undefined) throw fail('faceSetsFromSharpEdges', 'the mesh has no sharp marks (edge attribute "sharp"); mark edges sharp or pass { angle } in degrees, such as 30.');
  const flat = angle === undefined ? () => true : angleJoiner(mesh, angle);
  const joins = (face, neighbor, edge) => !(marks && marks[edge] > 0) && flat(face, neighbor);
  return finish(mesh, labelRegions(mesh, joins), readNames(names, 'faceSetsFromSharpEdges'));
}

/** Put the faces of any selection rule (see selectFaces) into one set: `id` (default the next free id), `name`. Faces leave their old set. */
export function faceSetFromSelection(mesh, rule, options = {}) {
  checkMesh(mesh, 'faceSetFromSelection');
  checkOptions(options, ['id', 'name', 'names'], 'faceSetFromSelection');
  const { id, name, names } = options;
  const mask = selectFaces(mesh, rule);
  const ids = readIds(mesh);
  const known = readNames(names, 'faceSetFromSelection');
  const counts = faceCountsById(ids);
  const target = id ?? Math.max(0, ...counts.keys()) + 1;
  checkWholeNumber(target, 1, 0xffffffff, 'id', 'faceSetFromSelection');
  if (!mask.some(Boolean)) throw fail('faceSetFromSelection', 'the selection rule matched no faces, so no set was made. Check the rule with selectFaces.');
  for (let face = 0; face < mesh.faceCount; face++) if (mask[face]) ids[face] = target;
  if (name !== undefined) checkSetName(name, 'faceSetFromSelection');
  return finish(mesh, ids, name === undefined ? known : { ...known, [target]: name }, { id: target });
}

function checkSetName(name, functionName) {
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_FACE_SET_NAME_LENGTH) throw fail(functionName, `a face set name must be 1 to ${MAX_FACE_SET_NAME_LENGTH} characters; got ${JSON.stringify(name)?.slice(0, 40)}.`);
}

/**
 * Grow a set by `steps` rings of faces that share an edge (1 to 64); stops at open borders. By default the ring takes faces of
 * other sets too; `onlyUnassigned: true` grows only into faces that are in no set. The summary adds `takenFromOtherSets` (faces
 * that left another set) and `emptiedSets` (ids of sets that lost their last face).
 */
export function expandFaceSet(mesh, id, steps = 1, options = {}) {
  checkMesh(mesh, 'expandFaceSet');
  checkOptions(options, ['names', 'onlyUnassigned'], 'expandFaceSet');
  const { onlyUnassigned = false, names } = options;
  checkWholeNumber(steps, 1, MAX_FACE_SET_STEPS, 'steps', 'expandFaceSet');
  if (typeof onlyUnassigned !== 'boolean') throw fail('expandFaceSet', `onlyUnassigned must be true or false; got ${JSON.stringify(onlyUnassigned)}.`);
  const ids = readIds(mesh);
  const original = ids.slice();
  requireKnownIds(ids, [id], 'expandFaceSet');
  const { offsets, faceAt } = edgeFaceRows(mesh);
  for (let step = 0; step < steps; step++) {
    const before = ids.slice();
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      let touchesSet = false;
      for (let index = offsets[edge]; index < offsets[edge + 1]; index++) if (before[faceAt(index)] === id) touchesSet = true;
      if (!touchesSet) continue;
      for (let index = offsets[edge]; index < offsets[edge + 1]; index++) {
        const face = faceAt(index);
        if (!onlyUnassigned || before[face] === 0) ids[face] = id;
      }
    }
  }
  const result = finish(mesh, ids, readNames(names, 'expandFaceSet'));
  const remaining = faceCountsById(ids);
  const taken = original.reduce((total, value, face) => total + (value !== 0 && value !== id && ids[face] === id ? 1 : 0), 0);
  const emptied = [...faceCountsById(original).keys()].filter(other => !remaining.has(other));
  return { ...result, summary: { ...result.summary, takenFromOtherSets: taken, emptiedSets: emptied } };
}

/** Peel `steps` rings off a set (1 to 64): faces that touch a face outside the set, or an open border, leave it and become unassigned. On an inner region this undoes expandFaceSet, but faces an expand took from another set stay unassigned. */
export function shrinkFaceSet(mesh, id, steps = 1, options = {}) {
  checkMesh(mesh, 'shrinkFaceSet');
  checkOptions(options, ['names'], 'shrinkFaceSet');
  const { names } = options;
  checkWholeNumber(steps, 1, MAX_FACE_SET_STEPS, 'steps', 'shrinkFaceSet');
  const ids = readIds(mesh);
  requireKnownIds(ids, [id], 'shrinkFaceSet');
  const { offsets, faceAt } = edgeFaceRows(mesh);
  for (let step = 0; step < steps; step++) {
    const before = ids.slice();
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const count = offsets[edge + 1] - offsets[edge];
      let leaving = count === 1;
      for (let index = offsets[edge]; index < offsets[edge + 1]; index++) if (before[faceAt(index)] !== id) leaving = true;
      if (!leaving) continue;
      for (let index = offsets[edge]; index < offsets[edge + 1]; index++) if (before[faceAt(index)] === id) ids[faceAt(index)] = 0;
    }
  }
  return finish(mesh, ids, readNames(names, 'shrinkFaceSet'));
}

/** Fold several sets into one: `into` (default the lowest of `idList`). It keeps its own name; without one it takes the first name among the merged sets (lowest id first). */
export function mergeFaceSets(mesh, idList, options = {}) {
  checkMesh(mesh, 'mergeFaceSets');
  checkOptions(options, ['into', 'names'], 'mergeFaceSets');
  const { into, names } = options;
  if (!Array.isArray(idList) || idList.length < 2) throw fail('mergeFaceSets', 'pass an array of at least two face set ids, such as [1, 2].');
  const ids = readIds(mesh);
  requireKnownIds(ids, idList, 'mergeFaceSets');
  const target = into ?? Math.min(...idList);
  if (!idList.includes(target)) throw fail('mergeFaceSets', `into must be one of the merged ids ${idList.join(', ')}; got ${JSON.stringify(target)}.`);
  const merging = new Set(idList);
  for (let face = 0; face < mesh.faceCount; face++) if (merging.has(ids[face])) ids[face] = target;
  const known = readNames(names, 'mergeFaceSets');
  const carriedName = known[target] ?? [...idList].sort((first, second) => first - second).map(other => known[other]).find(label => label !== undefined);
  return finish(mesh, ids, carriedName === undefined ? known : { ...known, [target]: carriedName });
}

/** Remove every face set (the attribute goes), or only the sets in `idList`. */
export function clearFaceSets(mesh, idList, options = {}) {
  checkMesh(mesh, 'clearFaceSets');
  checkOptions(options, ['names'], 'clearFaceSets');
  const { names } = options;
  const known = readNames(names, 'clearFaceSets');
  if (idList === undefined) {
    const attributes = Object.fromEntries(DOMAINS.map(domain => [domain, { ...mesh.attributes[domain] }]));
    delete attributes.face[FACE_SET_ATTRIBUTE];
    const cleared = createMeshData({
      positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
      edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
    });
    return { mesh: cleared, names: {}, summary: summarizeFaceSets(cleared) };
  }
  if (!Array.isArray(idList) || idList.length === 0) throw fail('clearFaceSets', 'pass an array of face set ids to clear, or leave it out to clear all of them.');
  const ids = readIds(mesh);
  requireKnownIds(ids, idList, 'clearFaceSets');
  const clearing = new Set(idList);
  for (let face = 0; face < mesh.faceCount; face++) if (clearing.has(ids[face])) ids[face] = 0;
  return finish(mesh, ids, known);
}

/** Give a set a name. The mesh comes back unchanged; the new names record has the name under the id. */
export function renameFaceSet(mesh, id, name, options = {}) {
  checkMesh(mesh, 'renameFaceSet');
  checkOptions(options, ['names'], 'renameFaceSet');
  const { names } = options;
  const ids = readIds(mesh);
  const counts = requireKnownIds(ids, [id], 'renameFaceSet');
  checkSetName(name, 'renameFaceSet');
  const next = { ...keptNames(readNames(names, 'renameFaceSet'), counts), [id]: name };
  return { mesh, names: next, summary: summarizeFaceSets(mesh, next) };
}

function vertexNeighborRows(mesh) {
  const offsets = new Uint32Array(mesh.vertexCount + 1);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    offsets[mesh.edgeVertices[edge * 2] + 1]++;
    offsets[mesh.edgeVertices[edge * 2 + 1] + 1]++;
  }
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) offsets[vertex + 1] += offsets[vertex];
  const neighbors = new Uint32Array(offsets[mesh.vertexCount]);
  const fill = offsets.slice(0, mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    neighbors[fill[first]++] = second;
    neighbors[fill[second]++] = first;
  }
  return { offsets, neighbors };
}

function featherVertexValues(mesh, values, rounds) {
  const { offsets, neighbors } = vertexNeighborRows(mesh);
  let current = Float64Array.from(values);
  for (let round = 0; round < rounds; round++) {
    const next = new Float64Array(current.length);
    for (let vertex = 0; vertex < current.length; vertex++) {
      const count = offsets[vertex + 1] - offsets[vertex];
      let sum = 0;
      for (let index = offsets[vertex]; index < offsets[vertex + 1]; index++) sum += current[neighbors[index]];
      next[vertex] = count === 0 ? current[vertex] : 0.5 * current[vertex] + 0.5 * sum / count;
    }
    current = next;
  }
  return Float32Array.from(current);
}

/**
 * A per-vertex mask in the form the sculpt filters take (1 holds a vertex still, 0 lets it move): 0 on every vertex of the
 * set and 1 elsewhere, so a filter only touches the set. `invert` swaps that to protect the set; `feather` (0 to 16 rounds)
 * softens the edge of the region.
 */
export function maskFromFaceSet(mesh, id, options = {}) {
  checkMesh(mesh, 'maskFromFaceSet');
  checkOptions(options, ['invert', 'feather'], 'maskFromFaceSet');
  const { invert = false, feather = 0 } = options;
  if (typeof invert !== 'boolean') throw fail('maskFromFaceSet', `invert must be true or false; got ${JSON.stringify(invert)}.`);
  checkWholeNumber(feather, 0, MAX_FACE_SET_FEATHER, 'feather', 'maskFromFaceSet');
  const ids = readIds(mesh);
  requireKnownIds(ids, [id], 'maskFromFaceSet');
  const held = invert ? 0 : 1;
  const values = new Float32Array(mesh.vertexCount).fill(held);
  for (let face = 0; face < mesh.faceCount; face++) {
    if (ids[face] !== id) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) values[mesh.cornerVertices[corner]] = 1 - held;
  }
  return feather === 0 ? values : featherVertexValues(mesh, values, feather);
}

/** The mesh with `maskFromFaceSet` stored as its vertex mask, ready for a filter entry with `useMask` on. */
export function withFaceSetMask(mesh, id, options) {
  const mask = maskFromFaceSet(mesh, id, options);
  const attributes = Object.fromEntries(DOMAINS.map(domain => [domain, { ...mesh.attributes[domain] }]));
  attributes.point.mask = { data: mask, size: 1 };
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
}

/**
 * Which faces stay visible when sets are hidden: `{ hide: [ids] }` hides those sets, `{ show: [ids] }` shows only those.
 * Id 0 means the faces in no set. Returns `{ visible, visibleFaces, hiddenCount }`: a byte per face, and the visible face
 * indices (usable as the selection rule { faces }).
 */
export function visibleFacesFromFaceSets(mesh, options = {}) {
  checkMesh(mesh, 'visibleFacesFromFaceSets');
  checkOptions(options, ['hide', 'show'], 'visibleFacesFromFaceSets');
  const { hide, show } = options;
  if ((hide === undefined) === (show === undefined)) throw fail('visibleFacesFromFaceSets', 'pass exactly one of { hide: [ids] } or { show: [ids] }.');
  const listed = hide ?? show;
  if (!Array.isArray(listed)) throw fail('visibleFacesFromFaceSets', `${hide ? 'hide' : 'show'} must be an array of face set ids, such as [2].`);
  const ids = readIds(mesh);
  requireKnownIds(ids, listed.filter(id => id !== 0), 'visibleFacesFromFaceSets');
  const listedIds = new Set(listed);
  const visible = new Uint8Array(mesh.faceCount);
  const visibleFaces = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    visible[face] = listedIds.has(ids[face]) === (show !== undefined) ? 1 : 0;
    if (visible[face]) visibleFaces.push(face);
  }
  return { visible, visibleFaces: Uint32Array.from(visibleFaces), hiddenCount: mesh.faceCount - visibleFaces.length };
}

/** Edge indices (ascending) that separate two different face sets, for drawing outlines; `id` keeps only the outline of that set. */
export function faceSetBoundaryEdges(mesh, options = {}) {
  checkMesh(mesh, 'faceSetBoundaryEdges');
  checkOptions(options, ['id'], 'faceSetBoundaryEdges');
  const { id } = options;
  const ids = readIds(mesh);
  if (id !== undefined) requireKnownIds(ids, [id], 'faceSetBoundaryEdges');
  const table = edgeCornerTable(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const boundary = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const members = new Set();
    for (let index = table.edgeOffsets[edge]; index < table.edgeOffsets[edge + 1]; index++) members.add(ids[facesOfCorners[table.edgeCorners[index]]]);
    const separates = members.size > 1 && (id === undefined ? [...members].some(value => value > 0) : members.has(id));
    if (separates) boundary.push(edge);
  }
  return Uint32Array.from(boundary);
}
