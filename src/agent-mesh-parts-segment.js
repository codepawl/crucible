import { MATERIAL_SLOT_ATTRIBUTE, MAX_SELECTED_ELEMENTS } from './mesh-operations.js';
import { faceNormals } from './mesh-normals.js';
import { edgeCornerTable, UnionFind } from './mesh-topology.js';

export const SEGMENT_MODES = Object.freeze(['loose', 'material', 'semantic']);
export const PIVOT_MODES = Object.freeze(['keep', 'centroid', 'bottom_center']);

const CONCAVE_VALLEY_ANGLE_DEG = 20;

function faceCentroids(mesh) {
  const centroids = new Float64Array(mesh.faceCount * 3);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const count = Math.max(1, end - start);
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner];
      sx += mesh.positions[vertex * 3];
      sy += mesh.positions[vertex * 3 + 1];
      sz += mesh.positions[vertex * 3 + 2];
    }
    centroids[face * 3] = sx / count;
    centroids[face * 3 + 1] = sy / count;
    centroids[face * 3 + 2] = sz / count;
  }
  return centroids;
}

function segmentLoose(mesh) {
  const sets = new UnionFind(mesh.faceCount);
  const firstFaceOfVertex = new Int32Array(mesh.vertexCount).fill(-1);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner];
      if (firstFaceOfVertex[vertex] === -1) {
        firstFaceOfVertex[vertex] = face;
      } else {
        sets.union(firstFaceOfVertex[vertex], face);
      }
    }
  }
  return groupFacesByRoot(sets, mesh.faceCount);
}

function segmentMaterial(mesh, table, cornerToFace) {
  const sets = new UnionFind(mesh.faceCount);
  const materialData = mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const start = table.edgeOffsets[edge];
    const end = table.edgeOffsets[edge + 1];
    if (end - start < 2) continue;
    const baseFace = cornerToFace[table.edgeCorners[start]];
    const baseSlot = materialData ? materialData[baseFace] : 0;
    for (let index = start + 1; index < end; index++) {
      const otherFace = cornerToFace[table.edgeCorners[index]];
      const otherSlot = materialData ? materialData[otherFace] : 0;
      if (baseSlot === otherSlot) {
        sets.union(baseFace, otherFace);
      }
    }
  }
  return groupFacesByRoot(sets, mesh.faceCount);
}

function mergeSmallIslands(regions, minFaces, mesh, table, cornerToFace) {
  if (minFaces <= 1 || regions.length <= 1) return regions;
  const faceRegion = new Int32Array(mesh.faceCount);
  const regionFaces = regions.map((faces, regionId) => {
    for (const face of faces) faceRegion[face] = regionId;
    return [...faces];
  });
  const alive = new Uint8Array(regions.length).fill(1);
  let aliveCount = regions.length;

  for (;;) {
    let smallestId = -1;
    let smallestCount = minFaces;
    for (let regionId = 0; regionId < regionFaces.length; regionId++) {
      if (!alive[regionId]) continue;
      if (regionFaces[regionId].length < smallestCount) {
        smallestCount = regionFaces[regionId].length;
        smallestId = regionId;
      }
    }
    if (smallestId < 0 || aliveCount <= 1) break;

    const sharedCounts = new Map();
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const start = table.edgeOffsets[edge];
      const end = table.edgeOffsets[edge + 1];
      if (end - start !== 2) continue;
      const r0 = faceRegion[cornerToFace[table.edgeCorners[start]]];
      const r1 = faceRegion[cornerToFace[table.edgeCorners[start + 1]]];
      if (r0 === r1) continue;
      if (r0 === smallestId) sharedCounts.set(r1, (sharedCounts.get(r1) ?? 0) + 1);
      else if (r1 === smallestId) sharedCounts.set(r0, (sharedCounts.get(r0) ?? 0) + 1);
    }
    if (sharedCounts.size === 0) break;

    let bestTarget = -1;
    let bestWeight = -1;
    for (const [neighborId, shared] of sharedCounts.entries()) {
      if (!alive[neighborId]) continue;
      const neighborSize = regionFaces[neighborId].length;
      const currentBestSize = bestTarget >= 0 ? regionFaces[bestTarget].length : -1;
      if (
        shared > bestWeight
        || (shared === bestWeight && neighborSize > currentBestSize)
        || (shared === bestWeight && neighborSize === currentBestSize && neighborId < bestTarget)
      ) {
        bestWeight = shared;
        bestTarget = neighborId;
      }
    }
    if (bestTarget < 0) break;

    for (const face of regionFaces[smallestId]) {
      faceRegion[face] = bestTarget;
      regionFaces[bestTarget].push(face);
    }
    regionFaces[smallestId] = [];
    alive[smallestId] = 0;
    aliveCount--;
  }

  return regionFaces
    .filter((_, regionId) => alive[regionId] && regionFaces[regionId].length > 0)
    .map(faces => faces.sort((first, second) => first - second));
}

function segmentSemantic(mesh, table, cornerToFace, { creaseAngle, minFaces }) {
  const { normals } = faceNormals(mesh);
  const centroids = faceCentroids(mesh);
  const seamData = mesh.attributes.edge.seam?.data;
  const sharpData = mesh.attributes.edge.sharp?.data;
  const materialData = mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data;
  const creaseCosine = Math.cos((creaseAngle * Math.PI) / 180);
  const valleyCosine = Math.cos((Math.min(creaseAngle, CONCAVE_VALLEY_ANGLE_DEG) * Math.PI) / 180);
  const sets = new UnionFind(mesh.faceCount);

  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const start = table.edgeOffsets[edge];
    const end = table.edgeOffsets[edge + 1];
    if (end - start !== 2) continue;
    if (seamData?.[edge] || sharpData?.[edge]) continue;
    const faceA = cornerToFace[table.edgeCorners[start]];
    const faceB = cornerToFace[table.edgeCorners[start + 1]];
    if (materialData && materialData[faceA] !== materialData[faceB]) continue;

    const dot = Math.max(
      -1,
      Math.min(
        1,
        normals[faceA * 3] * normals[faceB * 3]
          + normals[faceA * 3 + 1] * normals[faceB * 3 + 1]
          + normals[faceA * 3 + 2] * normals[faceB * 3 + 2],
      ),
    );
    if (dot < creaseCosine) continue;

    const dx = centroids[faceB * 3] - centroids[faceA * 3];
    const dy = centroids[faceB * 3 + 1] - centroids[faceA * 3 + 1];
    const dz = centroids[faceB * 3 + 2] - centroids[faceA * 3 + 2];
    const concavity = dx * normals[faceA * 3] + dy * normals[faceA * 3 + 1] + dz * normals[faceA * 3 + 2];
    if (concavity > 1e-6 && dot < valleyCosine) continue;

    sets.union(faceA, faceB);
  }

  const regions = groupFacesByRoot(sets, mesh.faceCount);
  return mergeSmallIslands(regions, minFaces, mesh, table, cornerToFace);
}

function groupFacesByRoot(sets, faceCount) {
  const groups = new Map();
  for (let face = 0; face < faceCount; face++) {
    const root = sets.find(face);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(face);
  }
  return [...groups.values()];
}

export function sortPartFaceLists(partLists) {
  return partLists
    .filter(list => list.length > 0)
    .map(list => [...list].sort((first, second) => first - second))
    .sort((first, second) => {
      if (second.length !== first.length) return second.length - first.length;
      return first[0] - second[0];
    });
}

/**
 * Pure-JS fallback for mesh segmentation (`loose`, `material`, `semantic`).
 * Returns sorted face lists (largest part first, deterministic tie-break by lowest face index).
 */
export function segmentFacesFallback(mesh, { mode = 'semantic', creaseAngle = 35, minFaces = 4 } = {}) {
  if (mesh.faceCount === 0) return [];
  if (mode === 'loose') {
    return sortPartFaceLists(segmentLoose(mesh));
  }
  const table = edgeCornerTable(mesh);
  const cornerToFace = new Uint32Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    cornerToFace.fill(face, mesh.faceOffsets[face], mesh.faceOffsets[face + 1]);
  }
  if (mode === 'material') {
    return sortPartFaceLists(segmentMaterial(mesh, table, cornerToFace));
  }
  return sortPartFaceLists(segmentSemantic(mesh, table, cornerToFace, { creaseAngle, minFaces }));
}

function faceAlreadyExistsInPart(mesh, partFaces, vertexSet) {
  for (let index = 0; index < partFaces.length; index++) {
    const face = partFaces[index];
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    if (end - start !== vertexSet.size) continue;
    let matches = true;
    for (let corner = start; corner < end; corner++) {
      if (!vertexSet.has(mesh.cornerVertices[corner])) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

/**
 * Compute post-delete vertex mapping, newly cut boundary loops (excluding pre-existing open boundaries),
 * and local pivot point (`keep`, `centroid`, `bottom_center`) for one separated face group.
 */
export function computePartCutInfo(sourceMesh, partFaces, pivotMode) {
  const sourceEdgeCounts = new Uint32Array(sourceMesh.edgeCount);
  for (let corner = 0; corner < sourceMesh.cornerCount; corner++) {
    sourceEdgeCounts[sourceMesh.cornerEdges[corner]]++;
  }

  const partEdgeCounts = new Uint32Array(sourceMesh.edgeCount);
  const usedVertices = new Uint8Array(sourceMesh.vertexCount);
  for (let index = 0; index < partFaces.length; index++) {
    const face = partFaces[index];
    const start = sourceMesh.faceOffsets[face];
    const end = sourceMesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      partEdgeCounts[sourceMesh.cornerEdges[corner]]++;
      usedVertices[sourceMesh.cornerVertices[corner]] = 1;
    }
  }

  const oldToNew = new Int32Array(sourceMesh.vertexCount).fill(-1);
  let newVertexCount = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const sum = [0, 0, 0];

  for (let vertex = 0; vertex < sourceMesh.vertexCount; vertex++) {
    if (!usedVertices[vertex]) continue;
    oldToNew[vertex] = newVertexCount++;
    const x = sourceMesh.positions[vertex * 3];
    const y = sourceMesh.positions[vertex * 3 + 1];
    const z = sourceMesh.positions[vertex * 3 + 2];
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
    sum[0] += x;
    sum[1] += y;
    sum[2] += z;
  }

  let pivotLocal = [0, 0, 0];
  if (pivotMode === 'centroid' && newVertexCount > 0) {
    pivotLocal = [sum[0] / newVertexCount, sum[1] / newVertexCount, sum[2] / newVertexCount];
  } else if (pivotMode === 'bottom_center' && newVertexCount > 0) {
    pivotLocal = [(min[0] + max[0]) * 0.5, min[1], (min[2] + max[2]) * 0.5];
  }

  const outgoing = new Map();
  for (let index = 0; index < partFaces.length; index++) {
    const face = partFaces[index];
    const start = sourceMesh.faceOffsets[face];
    const end = sourceMesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const edge = sourceMesh.cornerEdges[corner];
      if (partEdgeCounts[edge] !== 1) continue;
      const from = sourceMesh.cornerVertices[corner];
      const to = sourceMesh.cornerVertices[corner + 1 === end ? start : corner + 1];
      const isCut = sourceEdgeCounts[edge] >= 2;
      let list = outgoing.get(from);
      if (!list) {
        list = [];
        outgoing.set(from, list);
      }
      list.push({ from, to, isCut, taken: false });
    }
  }

  const capLoops = [];
  for (const entries of outgoing.values()) {
    for (const firstHalfEdge of entries) {
      if (firstHalfEdge.taken) continue;
      const oldVertices = [];
      let hasCutEdge = false;
      let closed = false;
      let current = firstHalfEdge;
      while (current && !current.taken) {
        current.taken = true;
        oldVertices.push(current.from);
        if (current.isCut) hasCutEdge = true;
        if (current.to === oldVertices[0]) {
          closed = true;
          break;
        }
        current = (outgoing.get(current.to) ?? []).find(candidate => !candidate.taken);
      }
      if (!closed || !hasCutEdge || oldVertices.length < 3 || oldVertices.length > MAX_SELECTED_ELEMENTS) {
        continue;
      }
      const uniqueOld = new Set(oldVertices);
      if (uniqueOld.size !== oldVertices.length) continue;
      if (faceAlreadyExistsInPart(sourceMesh, partFaces, uniqueOld)) continue;
      // Reverse boundary cycle so make_face winds opposite to the adjacent kept face.
      const postDeleteVertices = oldVertices.map(vertex => oldToNew[vertex]).reverse();
      capLoops.push(postDeleteVertices);
    }
  }

  return { capLoops, pivotLocal };
}
