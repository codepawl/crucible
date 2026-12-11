import { weldMesh } from './mesh-ops.js';
import { UnionFind } from './mesh-topology.js';

/**
 * Weld only vertices that share an edge and sit within `distance` of each other. Two close vertices with no edge
 * between them stay apart, which keeps separate shells and thin gaps intact. Chains of short edges merge into one
 * vertex; the lowest vertex index of each chain keeps its position and point data.
 */
export function mergeConnectedByDistance(mesh, distance) {
  const squaredDistance = distance * distance;
  const joined = new UnionFind(mesh.vertexCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const nextCorner = corner + 1 < end ? corner + 1 : start;
      const first = mesh.cornerVertices[corner];
      const second = mesh.cornerVertices[nextCorner];
      if (first === second) continue;
      const deltaX = mesh.positions[first * 3] - mesh.positions[second * 3];
      const deltaY = mesh.positions[first * 3 + 1] - mesh.positions[second * 3 + 1];
      const deltaZ = mesh.positions[first * 3 + 2] - mesh.positions[second * 3 + 2];
      if (deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ <= squaredDistance) joined.union(first, second);
    }
  }
  const weldMap = new Uint32Array(mesh.vertexCount);
  const weldedOfRoot = new Map();
  const representatives = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const root = joined.find(vertex);
    if (!weldedOfRoot.has(root)) {
      weldedOfRoot.set(root, representatives.length);
      representatives.push(vertex);
    }
    weldMap[vertex] = weldedOfRoot.get(root);
  }
  return weldMesh(mesh, weldMap, representatives, { emptyMessage: 'weld connected removed every face. Use a smaller distance.' });
}
