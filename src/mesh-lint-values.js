// The numbers beside the verdict of the mesh check: how big the mesh is and how many elements each finding touches.
// lintMesh does not build them, so the checks inside booleans and retopo pay nothing; lintMeshWithValues is for a caller that prints them.
import { lintMesh, partVolumes } from './mesh-lint.js';
import { faceNormals } from './mesh-normals.js';
import { edgeCornerTable, faceParts } from './mesh-topology.js';

const SIGNIFICANT_DIGITS = 6;

function rounded(value) {
  return Number(value.toPrecision(SIGNIFICANT_DIGITS));
}

function faceSizeCounts(mesh) {
  const counts = { triangles: 0, quads: 0, ngons: 0 };
  for (let face = 0; face < mesh.faceCount; face++) {
    const corners = mesh.faceOffsets[face + 1] - mesh.faceOffsets[face];
    if (corners === 3) counts.triangles++;
    else if (corners === 4) counts.quads++;
    else if (corners > 4) counts.ngons++;
  }
  return counts;
}

function nonManifoldVertexCount(mesh, table) {
  const marked = new Uint8Array(mesh.vertexCount);
  let count = 0;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] <= 2) continue;
    for (const vertex of [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]]) {
      if (marked[vertex]) continue;
      marked[vertex] = 1;
      count++;
    }
  }
  return count;
}

// Vertices that sit exactly where an earlier vertex sits. A welded mesh has none.
function duplicateVertexCount(mesh) {
  const seen = new Set();
  let duplicates = 0;
  const positions = mesh.positions;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const key = `${positions[vertex * 3]},${positions[vertex * 3 + 1]},${positions[vertex * 3 + 2]}`;
    if (seen.has(key)) duplicates++;
    else seen.add(key);
  }
  return duplicates;
}

function countOf(problems, kind) {
  return problems.find(problem => problem.kind === kind)?.count ?? 0;
}

/**
 * The values table of one mesh: element counts, face sizes, parts, the elements behind each finding, bounds size,
 * surface area and, when every part is closed, volume (null otherwise). Lengths are in the mesh's own unit.
 * `report` is the lintMesh result of the same mesh.
 */
export function meshValues(mesh, report) {
  const table = edgeCornerTable(mesh);
  const { facePart, partCount } = faceParts(mesh, table);
  let surfaceArea = 0;
  for (const area of faceNormals(mesh).areas) surfaceArea += area;
  let volume = null;
  if (partCount > 0 && report.parts.closed === partCount) {
    volume = 0;
    for (const partVolume of partVolumes(mesh, facePart, partCount)) volume += partVolume;
  }
  const { problems, bounds } = report;
  return {
    vertices: mesh.vertexCount,
    edges: mesh.edgeCount,
    faces: mesh.faceCount,
    ...faceSizeCounts(mesh),
    parts: partCount,
    looseVertices: countOf(problems, 'loose-vertex'),
    boundaryEdges: countOf(problems, 'boundary-edge'),
    nonManifoldEdges: countOf(problems, 'non-manifold-edge'),
    nonManifoldVertices: nonManifoldVertexCount(mesh, table),
    degenerateFaces: countOf(problems, 'degenerate-face'),
    duplicateVertices: duplicateVertexCount(mesh),
    inconsistentEdges: countOf(problems, 'inconsistent-winding'),
    invertedParts: countOf(problems, 'inverted-part'),
    size: bounds.max.map((high, axis) => rounded(high - bounds.min[axis])),
    surfaceArea: rounded(surfaceArea),
    volume: volume === null ? null : rounded(volume),
  };
}

/** The mesh check result with `values` added. A separate function, so the bundles that only check a mesh do not carry the table. */
export function lintMeshWithValues(mesh, options) {
  const report = lintMesh(mesh, options);
  return { ...report, values: meshValues(mesh, report) };
}
