import { MAX_SELECTED_ELEMENTS, MERGE_TARGETS } from './mesh-operations.js';

// Planning helpers for Studio edit mode commands: convert the current vertex, edge or face selection
// into deterministic recipe edit entries (`make_face`, `fill_holes`, `grid_fill`, `bridge_edge_loops`,
// `subdivide_edges`, `symmetrize`, `dissolve_*`, `merge_verts`).

const SYMMETRIZE_AXES = Object.freeze(['x', 'y', 'z']);
const SYMMETRIZE_KEEP = Object.freeze(['positive', 'negative']);

/** The vertices a selection of `mode` covers: the picked ones, the ends of picked edges, or the corners of picked faces. */
export function verticesOfSelection(mesh, mode, selected) {
  const vertices = new Set();
  for (const element of selected) {
    if (mode === 'vertex') {
      vertices.add(element);
    } else if (mode === 'edge') {
      vertices.add(mesh.edgeVertices[element * 2]);
      vertices.add(mesh.edgeVertices[element * 2 + 1]);
    } else {
      for (let corner = mesh.faceOffsets[element]; corner < mesh.faceOffsets[element + 1]; corner += 1) {
        vertices.add(mesh.cornerVertices[corner]);
      }
    }
  }
  return vertices;
}

/** The edges a selection covers: the picked ones, those between two picked vertices, or those around a picked face. */
export function edgesOfSelection(mesh, mode, selected) {
  if (mode === 'edge') {
    return [...selected].sort((first, second) => first - second);
  }
  if (mode === 'vertex') {
    const edges = [];
    for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
      if (selected.has(mesh.edgeVertices[edge * 2]) && selected.has(mesh.edgeVertices[edge * 2 + 1])) {
        edges.push(edge);
      }
    }
    return edges;
  }
  const edges = new Set();
  for (const face of selected) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner += 1) {
      edges.add(mesh.cornerEdges[corner]);
    }
  }
  return [...edges].sort((first, second) => first - second);
}

function edgePairsOf(mesh, edges) {
  return edges.map(edge => [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]]);
}

function pickedVerticesInOrder(mesh, mode, selected) {
  if (mode === 'vertex') {
    return [...selected];
  }
  return [...verticesOfSelection(mesh, mode, selected)].sort((first, second) => first - second);
}

function refuseTooManyElements(count, noun, verb) {
  if (count > MAX_SELECTED_ELEMENTS) {
    throw new RangeError(`${verb} more than ${MAX_SELECTED_ELEMENTS} ${noun} at once is not possible; pick fewer.`);
  }
}

/** The log entry for F (Make face or edge): connects two vertices on a face, or creates a face from 3+ vertices. */
export function planMeshMakeFace(mesh, mode, selected) {
  const vertices = pickedVerticesInOrder(mesh, mode, selected);
  if (vertices.length < 2) {
    throw new RangeError('Pick at least two vertices on a face to make an edge, or three or more vertices to make a face.');
  }
  refuseTooManyElements(vertices.length, 'vertices', 'Making a face from');
  return { op: 'make_face', vertices };
}

/** The log entry for Fill: fills the selected vertices/loop with a face, or caps all open boundaries when nothing is picked. */
export function planMeshFill(mesh, mode, selected) {
  if (selected.size === 0) {
    return { op: 'fill_holes' };
  }
  const vertices = pickedVerticesInOrder(mesh, mode, selected);
  if (vertices.length < 3) {
    throw new RangeError('Fill needs a closed boundary loop or at least three vertices; pick a loop or clear the selection to fill all open holes.');
  }
  refuseTooManyElements(vertices.length, 'vertices', 'Filling');
  return { op: 'make_face', vertices };
}

/** The log entry for Grid Fill: fills closed even-sided boundary loops in the selection with quad grids. */
export function planMeshGridFill(mesh, mode, selected) {
  const edges = edgesOfSelection(mesh, mode, selected);
  if (edges.length === 0) {
    throw new RangeError('Grid Fill needs a closed boundary loop of edges: pick an open loop first.');
  }
  refuseTooManyElements(edges.length, 'edges', 'Grid-filling');
  return { op: 'grid_fill', edges: { edges: edgePairsOf(mesh, edges) } };
}

/** The log entry for Bridge Edge Loops: joins two boundary loops in the selection with a strip of quads. */
export function planMeshBridge(mesh, mode, selected, { segments = 1, twistOffset = 0 } = {}) {
  if (!Number.isInteger(segments) || segments < 1 || segments > 64) {
    throw new RangeError(`Bridge segments must be a whole number from 1 to 64, not ${String(segments)}.`);
  }
  if (!Number.isInteger(twistOffset) || twistOffset < -4096 || twistOffset > 4096) {
    throw new RangeError(`Bridge twist offset must be a whole number from -4096 to 4096, not ${String(twistOffset)}.`);
  }
  const edges = edgesOfSelection(mesh, mode, selected);
  if (edges.length === 0) {
    throw new RangeError('Bridge Edge Loops needs two open boundary loops: pick the edges or vertices of two loops first.');
  }
  refuseTooManyElements(edges.length, 'edges', 'Bridging');
  return { op: 'bridge_edge_loops', edges: { edges: edgePairsOf(mesh, edges) }, segments, twistOffset };
}

/** The log entry for Subdivide: splits the selected edges (and subdivides quads across them). */
export function planMeshSubdivide(mesh, mode, selected, { cuts = 1 } = {}) {
  if (!Number.isInteger(cuts) || cuts < 1 || cuts > 16) {
    throw new RangeError(`Subdivide cuts must be a whole number from 1 to 16, not ${String(cuts)}.`);
  }
  const edges = edgesOfSelection(mesh, mode, selected);
  if (edges.length === 0) {
    throw new RangeError('Subdivide needs at least one edge: pick an edge, two vertices that share one, or a face.');
  }
  refuseTooManyElements(edges.length, 'edges', 'Subdividing');
  return { op: 'subdivide_edges', edges: { edges: edgePairsOf(mesh, edges) }, cuts };
}

/** The faces whose every corner vertex belongs to `vertexSet`, and the covered vertices. */
export function facesInsideVertexSet(mesh, vertexSet) {
  const faces = [];
  const covered = new Set();
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const first = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let inside = true;
    for (let corner = first; corner < end && inside; corner += 1) {
      inside = vertexSet.has(mesh.cornerVertices[corner]);
    }
    if (!inside) continue;
    faces.push(face);
    for (let corner = first; corner < end; corner += 1) covered.add(mesh.cornerVertices[corner]);
  }
  return { faces, covered };
}

function facesOfSelection(mesh, mode, selected) {
  if (mode === 'face') return [...selected].sort((first, second) => first - second);
  return facesInsideVertexSet(mesh, verticesOfSelection(mesh, mode, selected)).faces;
}

/** The log entry that dissolves the selection as `kind` ("vertices", "edges" or "faces"), from the Delete menu. */
export function planMeshDissolve(mesh, mode, selected, kind) {
  if (kind === 'vertices') {
    const vertices = [...verticesOfSelection(mesh, mode, selected)].sort((first, second) => first - second);
    if (vertices.length === 0) throw new RangeError('Pick a vertex, edge or face to dissolve first.');
    refuseTooManyElements(vertices.length, 'vertices', 'Dissolving');
    return { op: 'dissolve_verts', verts: { vertices } };
  }
  if (kind === 'edges') {
    const edges = edgesOfSelection(mesh, mode, selected);
    if (edges.length === 0) throw new RangeError('Dissolve Edges needs at least one edge: pick an edge, two vertices that share one, or a face.');
    refuseTooManyElements(edges.length, 'edges', 'Dissolving');
    return { op: 'dissolve_edges', edges: { edges: edgePairsOf(mesh, edges) }, removeStraight: true };
  }
  if (kind === 'faces') {
    const faces = facesOfSelection(mesh, mode, selected);
    if (faces.length === 0) throw new RangeError('Dissolve Faces needs at least one whole face: pick a face, or every vertex of one.');
    refuseTooManyElements(faces.length, 'faces', 'Dissolving');
    return { op: 'dissolve_faces', select: { faces } };
  }
  throw new RangeError(`Unknown dissolve kind "${String(kind)}"; use one of vertices, edges, faces.`);
}

/** The log entry that merges the selected vertices at `at` (center, first, last or collapse), from the Merge menu. */
export function planMeshMerge(mesh, mode, selected, at) {
  if (!MERGE_TARGETS.includes(at)) throw new RangeError(`Unknown merge target "${String(at)}"; use one of ${MERGE_TARGETS.join(', ')}.`);
  if ((at === 'first' || at === 'last') && mode !== 'vertex') {
    throw new RangeError('At First and At Last follow the order the vertices were picked, so they work in vertex mode (key 1).');
  }
  const vertices = pickedVerticesInOrder(mesh, mode, selected);
  if (vertices.length < 2) throw new RangeError('Pick at least two vertices to merge.');
  refuseTooManyElements(vertices.length, 'vertices', 'Merging');
  return { op: 'merge_verts', vertices, at };
}

/** The log entry for Symmetrize: cuts the mesh along an axis plane and mirrors the kept side. */
export function planMeshSymmetrize(_mesh, _mode, _selected, { axis = 'x', keep = 'positive' } = {}) {
  if (!SYMMETRIZE_AXES.includes(axis)) {
    throw new RangeError(`Unknown symmetrize axis "${String(axis)}"; use one of ${SYMMETRIZE_AXES.join(', ')}.`);
  }
  if (!SYMMETRIZE_KEEP.includes(keep)) {
    throw new RangeError(`Unknown symmetrize keep side "${String(keep)}"; use one of ${SYMMETRIZE_KEEP.join(', ')}.`);
  }
  return { op: 'symmetrize', axis, keep };
}

function roundCoordinate(value) {
  return Number(value.toFixed(4));
}

function roundPoint(point) {
  return [roundCoordinate(point[0]), roundCoordinate(point[1]), roundCoordinate(point[2])];
}

/** The log entry for Shift+N (Recalculate normals). */
export function planMeshRecalcNormals({ inside = false } = {}) {
  return { op: 'recalc_normals', inside: Boolean(inside) };
}

/** The log entry for Shift+E (Toggle edge crease between 1 and 0 on the selected edges). */
export function planMeshCrease(mesh, mode, selected) {
  const edges = edgesOfSelection(mesh, mode, selected);
  if (edges.length === 0) {
    throw new RangeError('Pick at least one edge, face, or two connected vertices to toggle crease.');
  }
  refuseTooManyElements(edges.length, 'edges', 'Creasing');
  const existing = mesh.attributes.edge?.crease?.data;
  const allCreased = existing ? edges.every(edge => existing[edge] >= 0.5) : false;
  return { op: 'mark_edge', edges: { edges: edgePairsOf(mesh, edges) }, crease: allCreased ? 0 : 1 };
}

/** The log entry for toggling boolean edge attributes (`seam` or `sharp`) via `mark_edge`. */
export function planMeshMarkEdge(mesh, mode, selected, attribute) {
  if (attribute !== 'seam' && attribute !== 'sharp') {
    throw new RangeError(`Unknown edge attribute "${String(attribute)}"; use seam or sharp.`);
  }
  const edges = edgesOfSelection(mesh, mode, selected);
  if (edges.length === 0) {
    throw new RangeError(`Pick at least one edge, face, or two connected vertices to toggle ${attribute}.`);
  }
  refuseTooManyElements(edges.length, 'edges', `Marking ${attribute} on`);
  const existing = mesh.attributes.edge?.[attribute]?.data;
  const allMarked = existing ? edges.every(edge => existing[edge] !== 0) : false;
  return { op: 'mark_edge', edges: { edges: edgePairsOf(mesh, edges) }, [attribute]: !allMarked };
}

/** The log entry for J (Connect two or more vertices along faces). */
export function planMeshConnectVerts(mesh, mode, selected) {
  const vertices = pickedVerticesInOrder(mesh, mode, selected);
  if (vertices.length < 2) {
    throw new RangeError('Pick at least two vertices to connect.');
  }
  refuseTooManyElements(vertices.length, 'vertices', 'Connecting');
  return { op: 'connect_verts', vertices };
}

/** The log entry for V (Rip vertices or edges apart). */
export function planMeshRip(mesh, mode, selected) {
  if (mode === 'edge') {
    const edges = edgesOfSelection(mesh, mode, selected);
    if (edges.length === 0) {
      throw new RangeError('Pick at least one edge to rip.');
    }
    refuseTooManyElements(edges.length, 'edges', 'Ripping');
    return { op: 'rip', edges: { edges: edgePairsOf(mesh, edges) } };
  }
  const vertices = pickedVerticesInOrder(mesh, mode, selected);
  if (vertices.length === 0) {
    throw new RangeError('Pick at least one vertex, edge or face to rip.');
  }
  refuseTooManyElements(vertices.length, 'vertices', 'Ripping');
  return { op: 'rip', verts: { vertices } };
}

/** The log entry for GG / Shift+V (Slide edges or vertices by factor in [-1, 1]). */
export function planMeshSlide(mesh, mode, selected, factor = 0) {
  if (!Number.isFinite(factor)) {
    throw new RangeError('Slide factor must be a finite number.');
  }
  const clamped = roundCoordinate(Math.max(-1, Math.min(1, factor)));
  if (mode === 'edge') {
    const edges = edgesOfSelection(mesh, mode, selected);
    if (edges.length === 0) {
      throw new RangeError('Pick at least one edge to slide.');
    }
    refuseTooManyElements(edges.length, 'edges', 'Sliding');
    return { op: 'slide', edges: { edges: edgePairsOf(mesh, edges) }, factor: clamped };
  }
  const vertices = pickedVerticesInOrder(mesh, mode, selected);
  if (vertices.length === 0) {
    throw new RangeError('Pick at least one vertex, edge or face to slide.');
  }
  refuseTooManyElements(vertices.length, 'vertices', 'Sliding');
  return { op: 'slide', verts: { vertices }, factor: clamped };
}

/** The log entry for K (Knife cut across faces along local polyline `points` in `direction`). */
export function planMeshKnife(points, direction, { through = false } = {}) {
  if (!Array.isArray(points) || points.length < 2 || points.length > 64) {
    throw new RangeError('Knife cut needs between 2 and 64 points.');
  }
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) {
      throw new TypeError('Knife cut points must be finite [x, y, z] coordinates.');
    }
  }
  if (!Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite) || direction.every(value => value === 0)) {
    throw new TypeError('Knife cut direction must be a nonzero finite [x, y, z] vector.');
  }
  return {
    op: 'knife_project',
    path: points.map(roundPoint),
    direction: roundPoint(direction),
    through: Boolean(through),
  };
}

/** The log entry for Delete Faces: removes the selected whole faces (refuses removing every face). */
export function planMeshDeleteFaces(mesh, mode, selected) {
  const faces = facesOfSelection(mesh, mode, selected);
  if (faces.length === 0) {
    throw new RangeError('Delete Faces needs at least one whole face: pick a face, or every vertex of one.');
  }
  if (faces.length >= mesh.faceCount) {
    throw new RangeError('Cannot delete every face of the mesh; leave at least one face or delete the object in Object mode.');
  }
  refuseTooManyElements(faces.length, 'faces', 'Deleting');
  return { op: 'delete', select: { faces } };
}

/** The log entry for Delete Loose: removes vertices and edges not attached to any face. */
export function planMeshDeleteLoose() {
  return { op: 'delete_loose' };
}

/** The log entry for Merge by Distance: welds vertices closer than `distance`. */
export function planMeshMergeByDistance(distance = 0.001) {
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0 || distance > 1000) {
    throw new RangeError(`Merge distance must be a finite number from 0 to 1000, not ${String(distance)}.`);
  }
  return { op: 'merge_by_distance', distance: roundCoordinate(distance) };
}

/** The log entry for Flip Normals: reverses winding on selected whole faces, or all faces when nothing is picked. */
export function planMeshFlipNormals(mesh, mode, selected) {
  if (selected.size === 0) {
    return { op: 'flip_normals', select: { all: true } };
  }
  const faces = facesOfSelection(mesh, mode, selected);
  if (faces.length === 0) {
    throw new RangeError('Flip Normals needs whole faces or an empty selection: pick faces, or clear the selection to flip all.');
  }
  refuseTooManyElements(faces.length, 'faces', 'Flipping');
  return { op: 'flip_normals', select: { faces } };
}

function validateScaleComponents(scale) {
  if (typeof scale === 'number') {
    if (!Number.isFinite(scale) || scale === 0 || Math.abs(scale) > 1000) {
      throw new RangeError(`Transform scale must be a non-zero finite number up to 1000, not ${String(scale)}.`);
    }
    return roundCoordinate(scale);
  }
  if (!Array.isArray(scale) || scale.length !== 3 || !scale.every(value => typeof value === 'number' && Number.isFinite(value) && value !== 0 && Math.abs(value) <= 1000)) {
    throw new RangeError('Transform scale must be a non-zero number or three non-zero finite numbers [x, y, z].');
  }
  return scale.map(roundCoordinate);
}

/**
 * The log entry for Edit Mode Rotate / Scale (`transform_selection`): rotates and/or scales the picked vertices
 * (using `select: { faces }` when they cover whole faces, else `verts: { vertices }`), with optional `pivot` and `falloff`.
 */
export function planMeshTransform(mesh, mode, selected, { pivot, rotation, scale, falloff = null } = {}) {
  const vertexSet = verticesOfSelection(mesh, mode, selected);
  if (vertexSet.size === 0) {
    throw new RangeError('Pick a vertex, edge or face to transform first.');
  }
  if (rotation === undefined && scale === undefined) {
    throw new RangeError('Transform selection needs a rotation, a scale, or both.');
  }
  const entry = { op: 'transform_selection' };
  const { faces, covered } = facesInsideVertexSet(mesh, vertexSet);
  if (faces.length > 0 && covered.size === vertexSet.size) {
    entry.select = { faces };
  } else {
    refuseTooManyElements(vertexSet.size, 'vertices', 'Transforming');
    entry.verts = { vertices: [...vertexSet].sort((first, second) => first - second) };
  }
  if (pivot !== undefined) {
    if (!Array.isArray(pivot) || pivot.length !== 3 || !pivot.every(Number.isFinite)) {
      throw new TypeError('Transform pivot must be a finite [x, y, z] point.');
    }
    entry.pivot = roundPoint(pivot);
  }
  if (rotation !== undefined) {
    if (!rotation || typeof rotation !== 'object' || !Array.isArray(rotation.axis) || rotation.axis.length !== 3 || !rotation.axis.every(Number.isFinite) || rotation.axis.every(value => value === 0)) {
      throw new TypeError('Transform rotation axis must be a nonzero finite [x, y, z] vector.');
    }
    if (typeof rotation.angle !== 'number' || !Number.isFinite(rotation.angle) || Math.abs(rotation.angle) > 2 * Math.PI) {
      throw new RangeError('Transform rotation angle must be a finite number in radians between -2*PI and 2*PI.');
    }
    entry.rotation = { axis: roundPoint(rotation.axis), angle: roundCoordinate(rotation.angle) };
  }
  if (scale !== undefined) {
    entry.scale = validateScaleComponents(scale);
  }
  if (falloff) {
    entry.falloff = { radius: falloff.radius, curve: falloff.curve };
  }
  return entry;
}
