import { prepareStrokes, expandSymmetryStrokes, normalizeSymmetry, applyStroke } from './sculpt-strokes.js';
import { createMeshData } from './mesh-data.js';
import { vertexNormals } from './mesh-normals.js';
import { selectedVertices, withPositions } from './mesh-field-edits.js';
import { selectFaces } from './mesh-select.js';
import { MAX_SCULPT_STROKES, MAX_SCULPT_VISITS } from './mesh-operations.js';
import { isSculptFilterEntry, requireSculptFilters } from './sculpt-filter-hooks.js';
import { normalizeRadial, expandRadialStrokes } from './sculpt-radial.js';
import { normalizeFrame, expandInFrame } from './sculpt-frame.js';
import { isSurfaceBrushStroke, requireSurfaceBrushes } from './sculpt-brush-hooks.js';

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
  const allowedFaces = select ? selectFaces(mesh, select) : null;
  for (const stroke of faceSetStrokes) {
    const value = stroke.strength > 0 ? Math.max(1, Math.round(stroke.strength)) : 0;
    const radiusSquared = stroke.radius * stroke.radius;
    for (let face = 0; face < mesh.faceCount; face++) {
      const start = mesh.faceOffsets[face];
      const end = mesh.faceOffsets[face + 1];
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      const anySelected = !allowedFaces || allowedFaces[face] === 1;
      let anyVertexInRadius = false;
      const cornerCount = end - start;
      for (let corner = start; corner < end; corner++) {
        const vertex = mesh.cornerVertices[corner];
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

/** Apply strokes to the vertices of the faces `select` picks (every face without a rule). */
export function sculptMesh(mesh, { select, strokes, symmetry, radial, frame }) {
  if (!Array.isArray(strokes)) throw new TypeError('A sculpt edit needs strokes: an array such as [{ "type": "inflate", "center": [0, 0, 0], "radius": 1, "strength": 0.1 }].');
  const frameSetting = normalizeFrame(frame);
  const detailEntry = strokes.find(entry => entry?.filter === 'detail');
  if (frameSetting && (detailEntry || strokes.some(isSculptFilterEntry))) throw new TypeError('Sculpt frame places the mirror planes and radial axis of brush strokes and cannot be combined with a filter or detail entry. Put the filter in its own sculpt edit.');
  if (detailEntry) return requireSculptFilters(detailEntry).detail(mesh, { select, strokes, symmetry, radial }, sculptMesh);
  const hasFilters = strokes.some(isSculptFilterEntry);
  const hasSurfaceBrushes = strokes.some(isSurfaceBrushStroke);
  if (hasFilters && hasSurfaceBrushes) throw new TypeError('A sculpt edit cannot mix a filter entry with a clayThumb, boundary or color stroke. Put the filter in its own sculpt edit.');
  const prepared = hasFilters ? null : strokes.map(stroke => (isSurfaceBrushStroke(stroke) ? requireSurfaceBrushes(stroke).prepare(stroke) : prepareStrokes([stroke])[0]));
  const symmetryAxes = normalizeSymmetry(symmetry);
  const radialSetting = normalizeRadial(radial);
  if (radialSetting && hasFilters) throw new TypeError('Sculpt radial repeats brush strokes and cannot be combined with a filter entry. Put the filter in its own sculpt edit.');
  if (sculptAccelerator && !hasFilters && !hasSurfaceBrushes && !radialSetting && !frameSetting) {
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

  const expandLocal = strokesToExpand => (radialSetting ? expandRadialStrokes(mesh, strokesToExpand, symmetryAxes, radialSetting) : expandSymmetryStrokes(strokesToExpand, symmetryAxes));
  const framed = frameSetting && (radialSetting || symmetryAxes.length > 0);
  const expanded = framed ? expandInFrame(prepared, frameSetting, expandLocal) : radialSetting ? expandRadialStrokes(mesh, prepared, symmetryAxes, radialSetting) : hasFilters ? requireSculptFilters(strokes.find(isSculptFilterEntry)).expand(mesh, strokes, symmetryAxes) : expandSymmetryStrokes(prepared, symmetryAxes);
  const existingMask = mesh.attributes.point.mask?.size === 1 ? mesh.attributes.point.mask.data : null;
  const needsMaskOutput = Boolean(existingMask) || expanded.some(stroke => stroke.type === 'mask' || stroke.type === 'smooth_mask' || stroke.type === 'invert_mask');
  const needsNeighbours = expanded.some(stroke => stroke.type === 'smooth' || stroke.type === 'smooth_mask' || stroke.type === 'slideRelax');
  const groups = strokeGroups(mesh, needsNeighbours, existingMask);
  const flags = selectedVertices(mesh, select);
  const surfaceRun = hasSurfaceBrushes ? requireSurfaceBrushes(expanded.find(isSurfaceBrushStroke)).createRun(mesh, groups, flags) : null;
  for (const stroke of expanded) {
    if (stroke.filter) requireSculptFilters(stroke).run(mesh, groups, stroke, flags);
    else if (surfaceRun && isSurfaceBrushStroke(stroke)) surfaceRun.apply(stroke);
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
  const sculpted = meshWithSculptResult(mesh, positions, maskOutput, faceSetOutput);
  return { mesh: surfaceRun ? surfaceRun.withColors(sculpted) : sculpted, movedVertices };
}
