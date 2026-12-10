import { prepareStrokes, expandSymmetryStrokes, normalizeSymmetry, applyStroke } from './sculpt-strokes.js';
import { createMeshData } from './mesh-data.js';
import { vertexNormals } from './mesh-normals.js';
import { selectedVertices, withPositions } from './mesh-field-edits.js';
import { MAX_SCULPT_STROKES, MAX_SCULPT_VISITS } from './mesh-operations.js';
import { isSculptFilterEntry, requireSculptFilters } from './sculpt-filter-hooks.js';

// The sculpt mesh edit: brush strokes on the vertices of the selected faces. The stroke maths is shared with
// sculptGeometry. Vertices outside the selection stay where they are, so a tag confines a stroke to a region;
// mask strokes protect masked vertices across consecutive strokes and persist in mesh.attributes.point.mask.

let sculptAccelerator = null;

/** Install an optional Rust or WASM accelerator function for `sculptMesh`, or pass `null` to clear it. */
export function setSculptAccelerator(accelerator) {
  if (accelerator !== null && typeof accelerator !== 'function') {
    throw new TypeError('Sculpt accelerator must be a function or null.');
  }
  sculptAccelerator = accelerator;
}

/** The vertices as stroke groups: a point, a unit normal, initial mask weight, and neighbouring groups when smoothing. */
function strokeGroups(mesh, needsNeighbours, initialMask) {
  const normals = vertexNormals(mesh);
  const groups = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const offset = vertex * 3;
    const rawMask = initialMask ? initialMask[vertex] : 0;
    groups.push({
      point: Array.from(mesh.positions.subarray(offset, offset + 3)),
      normal: Array.from(normals.subarray(offset, offset + 3)),
      neighbors: needsNeighbours ? new Set() : null,
      mask: Math.max(0, Math.min(1, rawMask)),
    });
  }
  if (needsNeighbours) {
    for (let edge = 0; edge < mesh.edgeVertices.length; edge += 2) {
      const first = mesh.edgeVertices[edge];
      const second = mesh.edgeVertices[edge + 1];
      groups[first].neighbors.add(second);
      groups[second].neighbors.add(first);
    }
  }
  return groups;
}

function meshWithSculptResult(mesh, positions, maskArray, faceSetArray) {
  if (!maskArray && !faceSetArray) {
    return withPositions(mesh, positions);
  }
  const attributes = { ...mesh.attributes };
  if (maskArray) {
    attributes.point = {
      ...mesh.attributes.point,
      mask: { data: maskArray, size: 1 },
    };
  }
  if (faceSetArray) {
    attributes.face = {
      ...mesh.attributes.face,
      face_set: { data: faceSetArray, size: 1 },
    };
  }
  return createMeshData({
    positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes,
  });
}

function paintFaceSets(mesh, expanded, select) {
  const existing = mesh.attributes.face?.face_set?.size === 1 ? mesh.attributes.face.face_set.data : null;
  const faceSetStrokes = expanded.filter(stroke => stroke.type === 'faceSet' && stroke.strength !== 0);
  if (!existing && faceSetStrokes.length === 0) return null;
  const faceSets = existing ? Uint32Array.from(existing) : new Uint32Array(mesh.faceCount);
  if (faceSetStrokes.length === 0) return faceSets;
  const allowedFaces = select ? selectedVertices(mesh, select) : null;
  for (const stroke of faceSetStrokes) {
    const value = stroke.strength > 0 ? Math.max(1, Math.round(stroke.strength)) : 0;
    const radiusSquared = stroke.radius * stroke.radius;
    for (let face = 0; face < mesh.faceCount; face++) {
      const start = mesh.faceOffsets[face];
      const end = mesh.faceOffsets[face + 1];
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let anySelected = !allowedFaces;
      let anyVertexInRadius = false;
      const cornerCount = end - start;
      for (let corner = start; corner < end; corner++) {
        const vertex = mesh.cornerVertices[corner];
        if (allowedFaces?.[vertex]) anySelected = true;
        const base = vertex * 3;
        const pointX = mesh.positions[base];
        const pointY = mesh.positions[base + 1];
        const pointZ = mesh.positions[base + 2];
        sumX += pointX;
        sumY += pointY;
        sumZ += pointZ;
        const distanceSquared = (pointX - stroke.center[0]) ** 2
          + (pointY - stroke.center[1]) ** 2
          + (pointZ - stroke.center[2]) ** 2;
        if (distanceSquared <= radiusSquared) anyVertexInRadius = true;
      }
      if (!anySelected) continue;
      const centerDeltaX = sumX / cornerCount - stroke.center[0];
      const centerDeltaY = sumY / cornerCount - stroke.center[1];
      const centerDeltaZ = sumZ / cornerCount - stroke.center[2];
      if (anyVertexInRadius || centerDeltaX * centerDeltaX + centerDeltaY * centerDeltaY + centerDeltaZ * centerDeltaZ <= radiusSquared) {
        faceSets[face] = value;
      }
    }
  }
  return faceSets;
}

/** Refuse an edit whose strokes are too many, or whose vertex visits would run too long, before it starts. */
export function checkSculptBudget(mesh, strokeCount) {
  if (strokeCount > MAX_SCULPT_STROKES) throw new RangeError(`A sculpt edit takes at most ${MAX_SCULPT_STROKES} strokes. Split the work into several sculpt edits.`);
  if (mesh.vertexCount * strokeCount > MAX_SCULPT_VISITS) throw new RangeError('Sculpting would visit too many vertices. Use fewer strokes or a coarser mesh.');
}

/** Strokes and whole-mesh filter entries (sculpt-filters.js) in their given order; filters are not mirrored. */
function prepareEntries(mesh, entries, symmetryAxes) {
  const rules = requireSculptFilters(entries.find(isSculptFilterEntry));
  const prepared = entries.map(entry => (isSculptFilterEntry(entry) ? rules.prepare(entry) : prepareStrokes([entry])[0]));
  rules.check(mesh, prepared);
  return prepared.flatMap(entry => (entry.filter ? [entry] : expandSymmetryStrokes([entry], symmetryAxes)));
}

/** Run a filter entry on the stroke groups: the selected vertices move, held back by their mask unless the entry ignores it. */
function applyFilterEntry(mesh, groups, entry, selection) {
  const weights = new Float64Array(mesh.vertexCount);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    weights[vertex] = selection[vertex] ? (entry.useMask ? 1 - (groups[vertex].mask ?? 0) : 1) : 0;
  }
  const current = new Float32Array(mesh.vertexCount * 3);
  groups.forEach((group, vertex) => current.set(group.point, vertex * 3));
  const moved = requireSculptFilters(entry).apply(withPositions(mesh, current), entry, weights);
  for (let vertex = 0; vertex < weights.length; vertex++) {
    if (weights[vertex] > 0) groups[vertex].point = Array.from(moved.subarray(vertex * 3, vertex * 3 + 3));
  }
}

/** Apply strokes to the vertices of the faces `select` picks (every face without a rule). */
export function sculptMesh(mesh, { select, strokes, symmetry }) {
  if (!Array.isArray(strokes)) throw new TypeError('A sculpt edit needs strokes: an array such as [{ "type": "inflate", "center": [0, 0, 0], "radius": 1, "strength": 0.1 }].');
  const hasFilters = strokes.some(isSculptFilterEntry);
  const prepared = hasFilters ? null : prepareStrokes(strokes);
  const symmetryAxes = normalizeSymmetry(symmetry);
  if (sculptAccelerator && !hasFilters) {
    const selectionMask = select ? selectedVertices(mesh, select) : null;
    const accelerated = sculptAccelerator(mesh, prepared, {
      selectionMask,
      symmetry: symmetryAxes,
    });
    if (accelerated) {
      return {
        mesh: meshWithSculptResult(mesh, accelerated.positions, accelerated.mask, null),
        movedVertices: accelerated.movedVertices,
      };
    }
  }

  const expanded = hasFilters ? prepareEntries(mesh, strokes, symmetryAxes) : expandSymmetryStrokes(prepared, symmetryAxes);
  const existingMask = mesh.attributes.point.mask?.size === 1 ? mesh.attributes.point.mask.data : null;
  const needsMaskOutput = Boolean(existingMask) || expanded.some(stroke => stroke.type === 'mask' || stroke.type === 'smooth_mask' || stroke.type === 'invert_mask');
  const needsNeighbours = expanded.some(stroke => stroke.type === 'smooth' || stroke.type === 'smooth_mask' || stroke.type === 'slideRelax');
  const groups = strokeGroups(mesh, needsNeighbours, existingMask);
  const flags = selectedVertices(mesh, select);
  for (const stroke of expanded) {
    if (stroke.filter) applyFilterEntry(mesh, groups, stroke, flags);
    else applyStroke(groups, stroke);
  }
  const positions = new Float32Array(mesh.positions);
  const maskOutput = needsMaskOutput ? new Float32Array(mesh.vertexCount) : null;
  let movedVertices = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!flags[vertex]) {
      if (maskOutput) maskOutput[vertex] = existingMask ? Math.max(0, Math.min(1, existingMask[vertex])) : 0;
      continue;
    }
    const moved = groups[vertex].point;
    const changed = moved.some((value, axis) => Math.fround(value) !== positions[vertex * 3 + axis]);
    if (changed) movedVertices++;
    positions.set(moved, vertex * 3);
    if (maskOutput) maskOutput[vertex] = groups[vertex].mask;
  }
  const faceSetOutput = paintFaceSets(mesh, expanded, select);
  return { mesh: meshWithSculptResult(mesh, positions, maskOutput, faceSetOutput), movedVertices };
}
