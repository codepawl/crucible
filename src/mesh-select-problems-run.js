import { cornerFaces, edgeCornerTable, faceParts } from './mesh-topology.js';

// The checker side of selecting by problem (see mesh-select-problems.js): runs the lint and turns the elements it found into a mask.

function edgeMaskFromFaces(mesh, faceMask) {
  const table = edgeCornerTable(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const edgeMask = new Uint8Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    for (let corner = table.edgeOffsets[edge]; corner < table.edgeOffsets[edge + 1]; corner++) {
      if (faceMask[facesOfCorners[table.edgeCorners[corner]]]) edgeMask[edge] = 1;
    }
  }
  return edgeMask;
}

function faceMaskFromEdges(mesh, edgeMask) {
  const table = edgeCornerTable(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const faceMask = new Uint8Array(mesh.faceCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!edgeMask[edge]) continue;
    for (let corner = table.edgeOffsets[edge]; corner < table.edgeOffsets[edge + 1]; corner++) {
      faceMask[facesOfCorners[table.edgeCorners[corner]]] = 1;
    }
  }
  return faceMask;
}

function vertexMaskFromEdges(mesh, edgeMask) {
  const vertexMask = new Uint8Array(mesh.vertexCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!edgeMask[edge]) continue;
    vertexMask[mesh.edgeVertices[edge * 2]] = 1;
    vertexMask[mesh.edgeVertices[edge * 2 + 1]] = 1;
  }
  return vertexMask;
}

function vertexMaskFromFaces(mesh, faceMask) {
  const vertexMask = new Uint8Array(mesh.vertexCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!faceMask[face]) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) vertexMask[mesh.cornerVertices[corner]] = 1;
  }
  return vertexMask;
}

function maskOf(length, indices) {
  const mask = new Uint8Array(length);
  for (const index of indices) mask[index] = 1;
  return mask;
}

function faceMaskOfParts(mesh, parts) {
  const { facePart } = faceParts(mesh);
  const wanted = new Set(parts);
  const faceMask = new Uint8Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    if (wanted.has(facePart[face])) faceMask[face] = 1;
  }
  return faceMask;
}

/** Mask of the `kind` ('faces', 'edges' or 'verts') of problem `code`; `spec` says which element kind it is found on. */
export function selectProblemMask(mesh, code, spec, kind, lintMesh) {
  const report = lintMesh(mesh, { geometry: Boolean(spec.geometry), topology: Boolean(spec.geometry), collect: true });
  const found = report.problems.find(problem => problem.kind === code);
  const elements = found?.elements ?? [];
  if (spec.found === 'vertex') return maskOf(mesh.vertexCount, elements);
  let faceMask;
  let edgeMask;
  if (spec.found === 'edge') {
    edgeMask = maskOf(mesh.edgeCount, elements);
    faceMask = spec.flipFaces ? maskOf(mesh.faceCount, found?.flipFaces ?? []) : faceMaskFromEdges(mesh, edgeMask);
  } else {
    faceMask = spec.found === 'part' ? faceMaskOfParts(mesh, elements) : maskOf(mesh.faceCount, elements);
    edgeMask = edgeMaskFromFaces(mesh, faceMask);
  }
  if (kind === 'faces') return faceMask;
  if (kind === 'edges') return edgeMask;
  return spec.found === 'edge' ? vertexMaskFromEdges(mesh, edgeMask) : vertexMaskFromFaces(mesh, faceMask);
}
