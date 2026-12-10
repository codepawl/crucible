// An editor-only picture of the sculpt mask: the masked faces are drawn as one dark region in the viewport's SVG layer above the
// canvas. Nothing here touches the scene's materials, shaders or the rendered output, so a render or an export is the same
// with and without a mask. The faces come from the stored `mask` point attribute, so the picture follows undo, redo and reload.
// While the camera moves the picture is hidden, and it is built again once the camera has been still for CAMERA_STILL_MS,
// because a 30,000 face path takes tens of milliseconds to build.
export const MASK_OVERLAY_THRESHOLD = 0.5;
export const MAX_OVERLAY_FACES = 30000;
export const CAMERA_STILL_MS = 120;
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

/** The SVG path data of the faces, front faces only (by screen winding), at most MAX_OVERLAY_FACES of them. */
export function maskOverlayPath(mesh, faces, matrix, project) {
  const screen = new Float64Array(mesh.vertexCount * 2);
  const state = new Uint8Array(mesh.vertexCount);
  const place = vertex => {
    state[vertex] = 2;
    const x = mesh.positions[vertex * 3];
    const y = mesh.positions[vertex * 3 + 1];
    const z = mesh.positions[vertex * 3 + 2];
    const result = project([
      matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
      matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
      matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
    ]);
    if (!result.visible) return;
    state[vertex] = 1;
    screen[vertex * 2] = result.x;
    screen[vertex * 2 + 1] = result.y;
  };
  const parts = [];
  const limit = Math.min(faces.length, MAX_OVERLAY_FACES);
  for (let index = 0; index < limit; index++) {
    const face = faces[index];
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let seen = true;
    let doubledArea = 0;
    let previous = mesh.cornerVertices[end - 1];
    for (let corner = start; corner < end && seen; corner++) {
      const vertex = mesh.cornerVertices[corner];
      if (state[vertex] === 0) place(vertex);
      if (state[vertex] !== 1) seen = false;
      else {
        if (state[previous] === 0) place(previous);
        if (state[previous] !== 1) seen = false;
        else doubledArea += screen[previous * 2] * screen[vertex * 2 + 1] - screen[vertex * 2] * screen[previous * 2 + 1];
      }
      previous = vertex;
    }
    if (!seen || doubledArea >= 0) continue;
    let path = 'M';
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner];
      path += `${corner > start ? 'L' : ''}${Math.round(screen[vertex * 2] * 10) / 10} ${Math.round(screen[vertex * 2 + 1] * 10) / 10}`;
    }
    parts.push(`${path}Z`);
  }
  return parts.join('');
}

function cameraSignature(project) {
  return [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]].map(point => {
    const result = project(point);
    return `${result.x.toFixed(2)},${result.y.toFixed(2)}`;
  }).join(';');
}

/**
 * Draws the mask picture. A new mesh object (a gesture, a brush stroke, undo, redo) rebuilds it at once; a camera move hides it
 * and asks `wake()` for one more frame after CAMERA_STILL_MS so it comes back when the camera rests. `announce` says once when
 * the face cap makes the picture partial.
 */
export function createMaskOverlay({ announce = () => {}, now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let cachedMesh = null;
  let cachedSignature = '';
  let cachedPath = '';
  let lastMoveAt = -Infinity;
  let stale = false;
  let timer = null;
  let wake = () => {};
  let announcedPartial = false;

  function rebuild(mesh, worldMatrix, project) {
    const faces = maskedFacesOf(mesh);
    cachedPath = maskOverlayPath(mesh, faces, worldMatrix, project);
    stale = false;
    if (faces.length > MAX_OVERLAY_FACES && !announcedPartial) {
      announcedPartial = true;
      announce(`The mask picture shows the first ${MAX_OVERLAY_FACES} of ${faces.length} masked faces.`);
    } else if (faces.length <= MAX_OVERLAY_FACES) {
      announcedPartial = false;
    }
  }

  function scheduleWake() {
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      wake();
    }, CAMERA_STILL_MS + 10);
  }

  return Object.freeze({
    setWake(callback) {
      wake = callback;
    },
    dispose() {
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    draw(documentReference, svg, { mesh, worldMatrix, project }) {
      if (!mesh || !project) return;
      const signature = cameraSignature(project);
      const meshChanged = mesh !== cachedMesh;
      const cameraMoved = signature !== cachedSignature;
      cachedSignature = signature;
      if (meshChanged) {
        cachedMesh = mesh;
        rebuild(mesh, worldMatrix, project);
      } else if (cameraMoved) {
        lastMoveAt = now();
        stale = true;
        scheduleWake();
      } else if (stale && now() - lastMoveAt >= CAMERA_STILL_MS) {
        rebuild(mesh, worldMatrix, project);
      } else if (stale) {
        scheduleWake();
      }
      if (stale || cachedPath === '') return;
      const path = documentReference.createElementNS(SVG_NAMESPACE, 'path');
      path.setAttribute('class', 'crucible-studio-sculpt-mask');
      path.setAttribute('d', cachedPath);
      svg.append(path);
    },
  });
}

export const MASK_OVERLAY_CSS = `
.crucible-studio-sculpt-mask {
  fill: color-mix(in srgb, var(--studio-trace-edge) 35%, transparent);
  stroke: none;
  pointer-events: none;
}
`;
