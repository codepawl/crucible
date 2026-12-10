// An editor-only picture of the sculpt mask: the masked faces are drawn as dark polygons in the viewport's SVG layer above the
// canvas. Nothing here touches the scene's materials, shaders or the rendered output, so a render or an export is the same
// with and without a mask. The faces come from the stored `mask` point attribute, so the picture follows undo, redo and reload.

export const MASK_OVERLAY_THRESHOLD = 0.5;
export const MAX_OVERLAY_FACES = 30000;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** The faces whose every corner carries a mask of `threshold` or more, as a Uint32Array of face indices. Empty when the mesh has no mask. */
export function maskedFacesOf(mesh, threshold = MASK_OVERLAY_THRESHOLD) {
  const mask = mesh.attributes?.point?.mask?.data;
  if (!mask) return new Uint32Array(0);
  const chosen = new Uint32Array(mesh.faceCount);
  let length = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let lowest = Infinity;
    for (let corner = start; corner < end; corner++) lowest = Math.min(lowest, mask[mesh.cornerVertices[corner]]);
    if (lowest >= threshold) chosen[length++] = face;
  }
  return chosen.slice(0, length);
}

function worldOf(matrix, positions, vertex) {
  const x = positions[vertex * 3];
  const y = positions[vertex * 3 + 1];
  const z = positions[vertex * 3 + 2];
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

/** The SVG path data of the faces, front faces only (by screen winding), at most MAX_OVERLAY_FACES of them. */
export function maskOverlayPath(mesh, faces, matrix, project) {
  const projected = new Map();
  const screenOf = vertex => {
    let point = projected.get(vertex);
    if (point === undefined) {
      const result = project(worldOf(matrix, mesh.positions, vertex));
      point = result.visible ? [result.x, result.y] : null;
      projected.set(vertex, point);
    }
    return point;
  };
  const parts = [];
  const limit = Math.min(faces.length, MAX_OVERLAY_FACES);
  for (let index = 0; index < limit; index++) {
    const face = faces[index];
    const corners = [];
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) corners.push(screenOf(mesh.cornerVertices[corner]));
    if (corners.some(point => point === null)) continue;
    let doubledArea = 0;
    for (let at = 0; at < corners.length; at++) {
      const next = corners[(at + 1) % corners.length];
      doubledArea += corners[at][0] * next[1] - next[0] * corners[at][1];
    }
    if (doubledArea >= 0) continue;
    parts.push(`M${corners.map(point => `${point[0].toFixed(1)} ${point[1].toFixed(1)}`).join('L')}Z`);
  }
  return parts.join('');
}

function cameraSignature(project) {
  return [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]].map(point => {
    const result = project(point);
    return `${result.x.toFixed(2)},${result.y.toFixed(2)}`;
  }).join(';');
}

/** Draws the mask picture. The path is rebuilt only when the mesh object or the camera changes. */
export function createMaskOverlay() {
  let cachedMesh = null;
  let cachedSignature = '';
  let cachedPath = '';
  return Object.freeze({
    draw(documentReference, svg, { mesh, worldMatrix, project }) {
      if (!mesh || !project) return;
      const signature = cameraSignature(project);
      if (mesh !== cachedMesh || signature !== cachedSignature) {
        cachedMesh = mesh;
        cachedSignature = signature;
        cachedPath = maskOverlayPath(mesh, maskedFacesOf(mesh), worldMatrix, project);
      }
      if (cachedPath === '') return;
      const path = documentReference.createElementNS(SVG_NAMESPACE, 'path');
      path.setAttribute('class', 'crucible-studio-sculpt-mask');
      path.setAttribute('d', cachedPath);
      svg.append(path);
    },
  });
}

export const MASK_OVERLAY_CSS = `
.crucible-studio-sculpt-mask {
  fill: color-mix(in srgb, var(--studio-trace-edge) 62%, transparent);
  stroke: color-mix(in srgb, var(--studio-trace-edge) 62%, transparent);
  stroke-width: 0.6;
  pointer-events: none;
}
`;
