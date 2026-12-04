import { prepareStrokes, expandSymmetryStrokes, normalizeSymmetry, applyStroke } from './sculpt-strokes.js';
import { createMeshData } from './mesh-data.js';
import { vertexNormals } from './mesh-normals.js';
import { selectedVertices, withPositions } from './mesh-field-edits.js';
import { MAX_SCULPT_STROKES, MAX_SCULPT_VISITS } from './mesh-operations.js';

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

function meshWithSculptResult(mesh, positions, maskArray) {
  if (!maskArray) {
    return withPositions(mesh, positions);
  }
  return createMeshData({
    positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: {
      ...mesh.attributes,
      point: {
        ...mesh.attributes.point,
        mask: { data: maskArray, size: 1 },
      },
    },
  });
}

/** Refuse an edit whose strokes are too many, or whose vertex visits would run too long, before it starts. */
export function checkSculptBudget(mesh, strokeCount) {
  if (strokeCount > MAX_SCULPT_STROKES) throw new RangeError(`A sculpt edit takes at most ${MAX_SCULPT_STROKES} strokes. Split the work into several sculpt edits.`);
  if (mesh.vertexCount * strokeCount > MAX_SCULPT_VISITS) throw new RangeError('Sculpting would visit too many vertices. Use fewer strokes or a coarser mesh.');
}

/** Apply strokes to the vertices of the faces `select` picks (every face without a rule). */
export function sculptMesh(mesh, { select, strokes, symmetry }) {
  if (!Array.isArray(strokes)) throw new TypeError('A sculpt edit needs strokes: an array such as [{ "type": "inflate", "center": [0, 0, 0], "radius": 1, "strength": 0.1 }].');
  const prepared = prepareStrokes(strokes);
  const symmetryAxes = normalizeSymmetry(symmetry);
  if (sculptAccelerator) {
    const selectionMask = select ? selectedVertices(mesh, select) : null;
    const accelerated = sculptAccelerator(mesh, prepared, {
      selectionMask,
      symmetry: symmetryAxes,
    });
    if (accelerated) {
      return {
        mesh: meshWithSculptResult(mesh, accelerated.positions, accelerated.mask),
        movedVertices: accelerated.movedVertices,
      };
    }
  }

  const expanded = expandSymmetryStrokes(prepared, symmetryAxes);
  const existingMask = mesh.attributes.point.mask?.size === 1 ? mesh.attributes.point.mask.data : null;
  const needsMaskOutput = Boolean(existingMask) || expanded.some(stroke => stroke.type === 'mask' || stroke.type === 'smooth_mask');
  const needsNeighbours = expanded.some(stroke => stroke.type === 'smooth' || stroke.type === 'smooth_mask');
  const groups = strokeGroups(mesh, needsNeighbours, existingMask);
  for (const stroke of expanded) applyStroke(groups, stroke);
  const flags = selectedVertices(mesh, select);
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
  return { mesh: meshWithSculptResult(mesh, positions, maskOutput), movedVertices };
}
