import { createMeshData } from './mesh-data.js';
import { faceParts } from './mesh-topology.js';
import { requireFiniteInRange } from './modeling-limits.js';

// `removeDisconnected` of the remesh edit (#3752): after the grid surface is built, loose pieces with fewer faces than `threshold`
// times the face count of the largest piece are dropped, so specks the grid picked up from thin or tiny parts do not stay.

export const DEFAULT_DISCONNECTED_THRESHOLD = 0.1;
export const REMOVE_DISCONNECTED_FIELDS = Object.freeze(['removeDisconnected', 'threshold']);

/** Library check of the two options; throws a message that names the value and what to pass. */
export function checkRemoveDisconnected({ removeDisconnected, threshold }) {
  if (removeDisconnected !== undefined && typeof removeDisconnected !== 'boolean') {
    throw new TypeError(`remesh: removeDisconnected must be true or false, got ${JSON.stringify(removeDisconnected)}.`);
  }
  if (threshold === undefined) return;
  if (removeDisconnected !== true) throw new RangeError('remesh: threshold only applies with removeDisconnected: true; set removeDisconnected or remove threshold.');
  requireFiniteInRange('remesh', 'threshold', threshold, 0, 1);
}

/** Validate the two fields of one edit and copy them onto `normalized`. */
export function normalizeRemoveDisconnected(edit, normalized, index, editField, finiteNumber) {
  if (edit.removeDisconnected !== undefined) {
    if (typeof edit.removeDisconnected !== 'boolean') throw editField(index, 'removeDisconnected', edit.removeDisconnected, 'true or false');
    normalized.removeDisconnected = edit.removeDisconnected;
  }
  if (edit.threshold === undefined) return;
  if (edit.removeDisconnected !== true) throw editField(index, 'threshold', edit.threshold, 'left out unless removeDisconnected is true');
  normalized.threshold = finiteNumber(edit.threshold, index, 'threshold', { minimum: 0, maximum: 1 });
}

/** The mesh without the loose pieces smaller than `threshold` of the largest one. Returns the same mesh when none are dropped. */
export function removeDisconnectedPieces(mesh, threshold = DEFAULT_DISCONNECTED_THRESHOLD) {
  const { facePart, partCount } = faceParts(mesh);
  if (partCount < 2) return mesh;
  const faceCounts = new Uint32Array(partCount);
  for (const part of facePart) faceCounts[part]++;
  const largest = Math.max(...faceCounts);
  const keptFaces = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    if (faceCounts[facePart[face]] >= threshold * largest) keptFaces.push(face);
  }
  if (keptFaces.length === mesh.faceCount) return mesh;
  const vertexMap = new Int32Array(mesh.vertexCount).fill(-1);
  const positions = [];
  const faceOffsets = [0];
  const cornerVertices = [];
  for (const face of keptFaces) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner];
      if (vertexMap[vertex] === -1) {
        vertexMap[vertex] = positions.length / 3;
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      cornerVertices.push(vertexMap[vertex]);
    }
    faceOffsets.push(cornerVertices.length);
  }
  return createMeshData({ positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) });
}
