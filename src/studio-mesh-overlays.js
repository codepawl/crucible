// Viewport overlays for checking a mesh before export: which faces point inward, where the normals go, how big the
// selection is, and which edges carry a seam or a sharp mark. Four independent toggles in the View menu, off by default,
// kept in the browser. The pure parts come first; the drawing and the menu entries follow.
import { mat4, vec3 } from 'gl-matrix';
import { faceNormals } from './mesh-normals.js';
import { cornerFaces, edgeCornerTable, faceParts } from './mesh-topology.js';
import { createSvgElement } from './studio-svg.js';
import { studioIconPath } from './studio-icons.js';
import { registerStudioMenuEntry, registerStudioStyle } from './studio-registry.js';

export const OVERLAY_NAMES = Object.freeze(['faceOrientation', 'normals', 'statistics', 'marks']);
export const NORMAL_LENGTH_SHARES = Object.freeze({ short: 0.04, medium: 0.08, long: 0.16 });
// A normal line never draws shorter than this on screen, so a small or distant mesh still shows its directions.
export const NORMAL_MINIMUM_PIXELS = 10;
// Past these counts the overlay draws a sample, and the readout says how many of how many.
export const FACE_TINT_LIMIT = 2500;
export const NORMAL_LINE_LIMIT = 2500;
export const MARKED_EDGE_LIMIT = 6000;
const SETTINGS_KEY = 'crucible-studio-mesh-overlays';
const SETTLE_MILLISECONDS = 150;
const SELECTION_READ_MILLISECONDS = 150;
const DEFAULT_SETTINGS = Object.freeze({ faceOrientation: false, normals: false, statistics: false, marks: false, normalLength: 'medium' });

/** Faces whose normal points into their part: a part with negative volume, or a face whose winding disagrees with its neighbours. 1 marks an inward face. */
export function inwardFaces(mesh) {
  const table = edgeCornerTable(mesh);
  const faceOfCorner = cornerFaces(mesh);
  const { facePart, partCount } = faceParts(mesh, table, faceOfCorner);
  const flip = orientationAgainstNeighbours(mesh, table, faceOfCorner);
  const score = new Float64Array(partCount);
  const closed = new Uint8Array(partCount).fill(1);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] === 1) closed[facePart[faceOfCorner[table.edgeCorners[table.edgeOffsets[edge]]]]] = 0;
  }
  for (let face = 0; face < mesh.faceCount; face++) {
    const part = facePart[face];
    score[part] += flip[face] * (closed[part] ? faceVolume(mesh, face) : 1);
  }
  const inward = new Uint8Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    const outward = score[facePart[face]] >= 0 ? 1 : -1;
    inward[face] = flip[face] * outward < 0 ? 1 : 0;
  }
  return inward;
}

function orientationAgainstNeighbours(mesh, table, faceOfCorner) {
  const sign = new Int8Array(mesh.faceCount);
  const queue = new Uint32Array(mesh.faceCount);
  for (let seed = 0; seed < mesh.faceCount; seed++) {
    if (sign[seed] !== 0) continue;
    sign[seed] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = seed;
    while (head < tail) {
      const face = queue[head++];
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        const edge = mesh.cornerEdges[corner];
        for (let row = table.edgeOffsets[edge]; row < table.edgeOffsets[edge + 1]; row++) {
          const other = table.edgeCorners[row];
          const neighbour = faceOfCorner[other];
          if (neighbour === face || sign[neighbour] !== 0) continue;
          sign[neighbour] = startsAtSameVertex(mesh, corner, other) ? -sign[face] : sign[face];
          queue[tail++] = neighbour;
        }
      }
    }
  }
  return sign;
}

function startsAtSameVertex(mesh, firstCorner, secondCorner) {
  return mesh.cornerVertices[firstCorner] === mesh.cornerVertices[secondCorner];
}

function faceVolume(mesh, face) {
  const positions = mesh.positions;
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  const anchor = mesh.cornerVertices[start] * 3;
  let volume = 0;
  for (let corner = start + 1; corner + 1 < end; corner++) {
    const second = mesh.cornerVertices[corner] * 3;
    const third = mesh.cornerVertices[corner + 1] * 3;
    volume += (
      positions[anchor] * (positions[second + 1] * positions[third + 2] - positions[second + 2] * positions[third + 1])
      + positions[anchor + 1] * (positions[second + 2] * positions[third] - positions[second] * positions[third + 2])
      + positions[anchor + 2] * (positions[second] * positions[third + 1] - positions[second + 1] * positions[third])
    ) / 6;
  }
  return volume;
}

/** Evenly spaced picks of `count` items, `limit` at most, as a list of indices. */
export function sampledIndices(count, limit) {
  if (count <= limit) return Array.from({ length: count }, (_, index) => index);
  return Array.from({ length: limit }, (_, index) => Math.floor((index * count) / limit));
}

/** The faces to draw: every inward face first (up to the limit), the rest sampled to fill it. `sampled` says whether anything was left out. */
export function facesToTint(inward, limit = FACE_TINT_LIMIT) {
  const flagged = [];
  const others = [];
  inward.forEach((flag, face) => (flag ? flagged : others).push(face));
  const keptFlagged = sampledIndices(flagged.length, limit).map(index => flagged[index]);
  const keptOthers = sampledIndices(others.length, Math.max(0, limit - keptFlagged.length)).map(index => others[index]);
  const faces = [...keptFlagged, ...keptOthers].sort((first, second) => first - second);
  return { faces, total: inward.length, sampled: faces.length < inward.length };
}

function faceCentre(mesh, face) {
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  const centre = [0, 0, 0];
  for (let corner = start; corner < end; corner++) {
    const vertex = mesh.cornerVertices[corner] * 3;
    centre[0] += mesh.positions[vertex];
    centre[1] += mesh.positions[vertex + 1];
    centre[2] += mesh.positions[vertex + 2];
  }
  return centre.map(sum => sum / (end - start));
}

/**
 * Whether the true outward side of a face looks at the viewer. A face flagged inward has its stored normal reversed first, so a flipped
 * face seen from outside counts as seen. `viewer` is { eye } for a perspective view or { direction } (towards the viewer) for an orthographic one, in the mesh's space.
 */
export function faceSeenFromOutside(mesh, normals, inward, face, viewer) {
  const sign = inward[face] ? -1 : 1;
  const centre = viewer.direction ? null : faceCentre(mesh, face);
  let alongNormal = 0;
  for (let axis = 0; axis < 3; axis++) {
    const toward = viewer.direction ? viewer.direction[axis] : viewer.eye[axis] - centre[axis];
    alongNormal += normals[face * 3 + axis] * sign * toward;
  }
  return alongNormal > 0;
}

/** The faces to tint, split by colour: seen faces whose front is outside (front) and seen faces whose front is inside (back). */
export function visibleTints(mesh, normals, inward, faces, viewer) {
  const tints = { front: [], back: [] };
  for (const face of faces) {
    if (faceSeenFromOutside(mesh, normals, inward, face, viewer)) tints[inward[face] ? 'back' : 'front'].push(face);
  }
  return tints;
}

/** The camera in the mesh's own space, or null when the node's matrix cannot be inverted. */
export function viewerInMeshSpace(camera, matrix) {
  const inverse = matrix ? mat4.invert(mat4.create(), matrix) : mat4.create();
  if (!inverse) return null;
  const eye = vec3.transformMat4(vec3.create(), camera.eye, inverse);
  if (camera.projection !== 'orthographic') return { eye };
  const target = vec3.transformMat4(vec3.create(), camera.target, inverse);
  return { direction: vec3.subtract(vec3.create(), eye, target) };
}

/** The diagonal of the mesh's bounds, which the normal length is a share of. */
export function meshDiagonal(mesh) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = mesh.positions[vertex * 3 + axis];
      if (value < low[axis]) low[axis] = value;
      if (value > high[axis]) high[axis] = value;
    }
  }
  return mesh.vertexCount === 0 ? 0 : Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
}

/** One line per sampled face from its centre along its normal: `{ face, from, to }` in the mesh's own space. The length is `lengthShare` of the mesh's diagonal. */
export function normalLines(mesh, { lengthShare = NORMAL_LENGTH_SHARES.medium, limit = NORMAL_LINE_LIMIT } = {}) {
  const length = meshDiagonal(mesh) * lengthShare;
  const { normals } = faceNormals(mesh);
  const picked = sampledIndices(mesh.faceCount, limit);
  const lines = picked.map(face => {
    const from = faceCentre(mesh, face);
    const to = from.map((value, axis) => value + normals[face * 3 + axis] * length);
    return { face, from, to };
  });
  return { lines, length, total: mesh.faceCount, sampled: picked.length < mesh.faceCount };
}

function edgeFlag(mesh, name) {
  return mesh.attributes?.edge?.[name]?.data ?? null;
}

/** The edges carrying a seam or a sharp mark (see markEdges), as edge indices. */
export function markedEdges(mesh) {
  const seamColumn = edgeFlag(mesh, 'seam');
  const sharpColumn = edgeFlag(mesh, 'sharp');
  const seams = [];
  const sharps = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (seamColumn?.[edge]) seams.push(edge);
    if (sharpColumn?.[edge]) sharps.push(edge);
  }
  // A flat shaded mesh has the column set on every edge where render normals split, so all edges sharp is shading and not a person's mark.
  return { seams, sharps, allSharp: mesh.edgeCount > 0 && sharps.length === mesh.edgeCount };
}

/** The readout words for the sharp count. */
export function sharpLegend(marks) {
  return marks.allSharp ? 'Sharp: all edges (flat shaded)' : `Sharp ${marks.sharps.length}`;
}

function faceKind(mesh, face) {
  const corners = mesh.faceOffsets[face + 1] - mesh.faceOffsets[face];
  if (corners === 3) return 'triangles';
  return corners === 4 ? 'quads' : 'others';
}

function addFaceCounts(mesh, faces) {
  const counts = { faces: 0, triangles: 0, quads: 0, others: 0 };
  for (const face of faces) {
    counts.faces++;
    counts[faceKind(mesh, face)]++;
  }
  return counts;
}

/** Counts of vertices, edges and faces (triangles, quads, others) for the whole mesh. */
export function meshStatistics(mesh) {
  const faces = Array.from({ length: mesh.faceCount }, (_, face) => face);
  return { vertices: mesh.vertexCount, edges: mesh.edgeCount, ...addFaceCounts(mesh, faces) };
}

/** The same counts for an edit-mode selection, `{ mode: 'vertex' | 'edge' | 'face', indices }`: the elements picked, plus the whole edges and faces they cover. */
export function selectionStatistics(mesh, selection) {
  const vertices = new Set();
  const edges = new Set();
  const faces = [];
  const picked = new Set(selection.indices);
  if (selection.mode === 'vertex') {
    picked.forEach(vertex => vertices.add(vertex));
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (vertices.has(mesh.edgeVertices[edge * 2]) && vertices.has(mesh.edgeVertices[edge * 2 + 1])) edges.add(edge);
    }
  }
  if (selection.mode === 'edge') {
    for (const edge of picked) {
      edges.add(edge);
      vertices.add(mesh.edgeVertices[edge * 2]);
      vertices.add(mesh.edgeVertices[edge * 2 + 1]);
    }
  }
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let covered = true;
    for (let corner = start; corner < end && covered; corner++) {
      covered = selection.mode === 'edge' ? edges.has(mesh.cornerEdges[corner]) : vertices.has(mesh.cornerVertices[corner]);
    }
    if (selection.mode === 'face' ? picked.has(face) : covered) faces.push(face);
  }
  if (selection.mode === 'face') {
    for (const face of faces) {
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        vertices.add(mesh.cornerVertices[corner]);
        edges.add(mesh.cornerEdges[corner]);
      }
    }
  }
  return { vertices: vertices.size, edges: edges.size, ...addFaceCounts(mesh, faces) };
}

const PROBLEM_LABELS = Object.freeze([
  ['looseVertices', 'loose vertex', 'loose vertices'],
  ['boundaryEdges', 'open edge', 'open edges'],
  ['nonManifoldEdges', 'non-manifold edge', 'non-manifold edges'],
  ['degenerateFaces', 'degenerate face', 'degenerate faces'],
  ['duplicateVertices', 'duplicate vertex', 'duplicate vertices'],
  ['inconsistentEdges', 'edge with mixed winding', 'edges with mixed winding'],
  ['invertedParts', 'inverted part', 'inverted parts'],
]);

/** The problem counts of a values table that are not zero, as `{ total, parts: ['4 open edges', ...] }`. */
export function problemSummary(values) {
  const parts = [];
  let total = 0;
  for (const [field, singular, plural] of PROBLEM_LABELS) {
    if (!values[field]) continue;
    total += values[field];
    parts.push(`${values[field]} ${values[field] === 1 ? singular : plural}`);
  }
  return { total, parts };
}

/** The four toggles and the normal length, kept in `storage` (a Storage, or null for none). */
export function createOverlaySettings(storage) {
  const listeners = new Set();
  let state = { ...DEFAULT_SETTINGS };
  try {
    const saved = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? 'null');
    for (const name of OVERLAY_NAMES) if (typeof saved?.[name] === 'boolean') state[name] = saved[name];
    if (saved?.normalLength in NORMAL_LENGTH_SHARES) state.normalLength = saved.normalLength;
  } catch {
    state = { ...DEFAULT_SETTINGS };
  }
  return {
    get: name => state[name],
    snapshot: () => ({ ...state }),
    set(name, value) {
      if (!(name in DEFAULT_SETTINGS)) throw new RangeError(`Unknown mesh overlay "${String(name)}". Use one of ${Object.keys(DEFAULT_SETTINGS).join(', ')}.`);
      if (name === 'normalLength' ? !(value in NORMAL_LENGTH_SHARES) : typeof value !== 'boolean') {
        throw new TypeError(`Mesh overlay "${name}" takes ${name === 'normalLength' ? Object.keys(NORMAL_LENGTH_SHARES).join(', ') : 'true or false'}.`);
      }
      state = { ...state, [name]: value };
      try {
        storage?.setItem(SETTINGS_KEY, JSON.stringify(state));
      } catch {
        // A browser that refuses storage still shows the overlay for this visit.
      }
      listeners.forEach(listener => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function browserStorageOrNull() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

let sharedSettings = null;
/** The settings every Studio window of this page shares. */
export function meshOverlaySettings() {
  sharedSettings ??= createOverlaySettings(browserStorageOrNull());
  return sharedSettings;
}

const arrayIds = new WeakMap();
let arrayCounter = 0;
function idOf(object) {
  if (!arrayIds.has(object)) arrayIds.set(object, ++arrayCounter);
  return arrayIds.get(object);
}

function transformPoint(matrix, point) {
  if (!matrix) return point;
  return [
    matrix[0] * point[0] + matrix[4] * point[1] + matrix[8] * point[2] + matrix[12],
    matrix[1] * point[0] + matrix[5] * point[1] + matrix[9] * point[2] + matrix[13],
    matrix[2] * point[0] + matrix[6] * point[1] + matrix[10] * point[2] + matrix[14],
  ];
}

function partsOfNode(scene, nodeId) {
  return scene.parts.filter(part => part.name.split('/')[0] === nodeId && part.geometry?.indices?.length > 0);
}

// A cheap fingerprint of a selection, so the counts are redone only when the picked elements change.
function selectionSignature(selection) {
  if (!selection) return 'none';
  let hash = 2166136261;
  for (const index of selection.indices) hash = Math.imul(hash ^ index, 16777619) >>> 0;
  return `${selection.mode}|${selection.indices.length}|${hash}`;
}

const formatCount = value => value.toLocaleString('en-US');
const ICON_SIZE = 14;

/**
 * The overlays of one Studio window. `draw(gizmoSvg, meshEditor)` runs inside each viewport frame and costs nothing while every toggle is off.
 * The heavy steps (the polygon mesh, face orientation, the problem check) wait for the mesh to rest for a moment and never run inside a frame.
 */
export function createMeshOverlays({ documentReference, controller, viewportElement, requestFrame, settings = meshOverlaySettings() }) {
  const readout = documentReference.createElement('div');
  readout.className = 'crucible-studio-mesh-stats';
  readout.hidden = true;
  readout.setAttribute('role', 'group');
  readout.setAttribute('aria-label', 'Mesh statistics');
  viewportElement.append(readout);
  let record = null;
  let pendingKey = null;
  let timer = null;
  let lintTimer = null;
  let shownText = '';
  let selectionRead = { at: -Infinity, key: '', stats: null };
  let disposed = false;
  const unsubscribe = settings.subscribe(() => requestFrame());

  function sourceOf(meshEditor) {
    if (meshEditor?.active && meshEditor.cage && !meshEditor.cage.tooLarge) {
      const parts = partsOfNode(controller.scene, meshEditor.nodeId);
      return { key: `edit|${meshEditor.nodeId}|${idOf(meshEditor.cage.mesh)}`, mesh: meshEditor.cage.mesh, matrix: parts[0]?.matrix ?? null, meshEditor };
    }
    const nodeId = controller.selectedNodeId;
    if (!nodeId) return null;
    const parts = partsOfNode(controller.scene, nodeId);
    if (parts.length === 0 || !parts.every(part => part.geometry.positions === parts[0].geometry.positions)) return null;
    const geometry = parts[0].geometry;
    return { key: `object|${nodeId}|${idOf(geometry.positions)}|${idOf(geometry.indices)}`, geometry, matrix: parts[0].matrix ?? null, meshEditor: null };
  }

  async function build(source) {
    const mesh = source.mesh ?? (await import('./agent-mesh.js')).polygonMeshOf(source.geometry);
    if (disposed || pendingKey !== source.key) return;
    const inward = inwardFaces(mesh);
    const table = edgeCornerTable(mesh);
    record = { key: source.key, mesh, inward, table, faceOfCorner: cornerFaces(mesh), tint: facesToTint(inward), marks: markedEdges(mesh), counts: meshStatistics(mesh), diagonal: meshDiagonal(mesh), lint: null, normalsFor: null, selectionKey: '', selectionStats: null };
    requestFrame();
  }

  function ensure(source) {
    if (record?.key === source.key) return record;
    if (pendingKey !== source.key) {
      pendingKey = source.key;
      clearTimeout(timer);
      clearTimeout(lintTimer);
      timer = setTimeout(() => { void build(source); }, SETTLE_MILLISECONDS);
    }
    return null;
  }

  function ensureLint(shown) {
    if (shown.lint || lintTimer) return;
    lintTimer = setTimeout(async () => {
      const { lintMeshWithValues } = await import('./mesh-lint-values.js');
      lintTimer = null;
      if (disposed || record !== shown) return;
      shown.lint = problemSummary(lintMeshWithValues(shown.mesh, { geometry: false, topology: false }).values);
      requestFrame();
    }, 0);
  }

  function selectionStatsOf(shown, meshEditor) {
    if (!meshEditor) return null;
    const now = performance.now();
    if (now - selectionRead.at < SELECTION_READ_MILLISECONDS) {
      setTimeout(requestFrame, SELECTION_READ_MILLISECONDS);
      return selectionRead.stats;
    }
    const selection = meshEditor.selection;
    const signature = selectionSignature(selection);
    if (shown.selectionKey !== signature) {
      shown.selectionKey = signature;
      shown.selectionStats = selection ? { mode: selection.mode, ...selectionStatistics(shown.mesh, selection) } : null;
    }
    selectionRead = { at: now, stats: shown.selectionStats };
    return selectionRead.stats;
  }

  function appendPath(group, className, data) {
    if (data) group.append(createSvgElement(documentReference, 'path', { class: className, d: data }));
  }

  function drawGeometry(gizmoSvg, shown, source, options) {
    const project = controller.worldPointProjector();
    const viewer = viewerInMeshSpace(controller.viewCamera, source.matrix);
    if (!viewer) return [];
    const group = createSvgElement(documentReference, 'g', { class: 'crucible-studio-mesh-overlay', 'aria-hidden': 'true' });
    const toScreen = point => project(transformPoint(source.matrix, point));
    shown.faceNormals ??= faceNormals(shown.mesh);
    const seen = new Int8Array(shown.mesh.faceCount);
    const isSeen = face => {
      if (seen[face] === 0) seen[face] = faceSeenFromOutside(shown.mesh, shown.faceNormals.normals, shown.inward, face, viewer) ? 1 : -1;
      return seen[face] === 1;
    };
    const notes = [];
    if (options.faceOrientation) notes.push(...drawFaceOrientation(group, shown, toScreen, isSeen));
    if (options.marks) notes.push(...drawMarks(group, shown, toScreen, isSeen));
    if (options.normals) notes.push(...drawNormals(group, shown, toScreen, isSeen, options.normalLength));
    gizmoSvg.append(group);
    return notes;
  }

  function drawFaceOrientation(group, shown, toScreen, isSeen) {
    const { mesh } = shown;
    const paths = { front: '', back: '' };
    for (const face of shown.tint.faces) {
      if (!isSeen(face)) continue;
      const points = [];
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        const vertex = mesh.cornerVertices[corner] * 3;
        points.push(toScreen([mesh.positions[vertex], mesh.positions[vertex + 1], mesh.positions[vertex + 2]]));
      }
      if (points.some(point => !point.visible)) continue;
      paths[shown.inward[face] ? 'back' : 'front'] += `M${points.map(point => `${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join('L')}Z`;
    }
    appendPath(group, 'crucible-studio-mesh-overlay-front', paths.front);
    appendPath(group, 'crucible-studio-mesh-overlay-back', paths.back);
    return shown.tint.sampled ? [`Face orientation: ${formatCount(shown.tint.faces.length)} of ${formatCount(shown.tint.total)} faces drawn, every inward one first.`] : [];
  }

  function drawNormals(group, shown, toScreen, isSeen, lengthName) {
    if (shown.normalsFor?.name !== lengthName) shown.normalsFor = { name: lengthName, ...normalLines(shown.mesh, { lengthShare: NORMAL_LENGTH_SHARES[lengthName] }) };
    let data = '';
    for (const line of shown.normalsFor.lines) {
      if (!isSeen(line.face)) continue;
      const start = toScreen(line.from);
      const end = toScreen(line.to);
      if (!start.visible || !end.visible) continue;
      const reach = Math.hypot(end.x - start.x, end.y - start.y);
      const stretch = reach > 0 && reach < NORMAL_MINIMUM_PIXELS ? NORMAL_MINIMUM_PIXELS / reach : 1;
      data += `M${start.x.toFixed(1)} ${start.y.toFixed(1)}L${(start.x + (end.x - start.x) * stretch).toFixed(1)} ${(start.y + (end.y - start.y) * stretch).toFixed(1)}`;
    }
    appendPath(group, 'crucible-studio-mesh-overlay-normals-edge', data);
    appendPath(group, 'crucible-studio-mesh-overlay-normals', data);
    return shown.normalsFor.sampled ? [`Normals: ${formatCount(shown.normalsFor.lines.length)} of ${formatCount(shown.normalsFor.total)} faces drawn.`] : [];
  }

  // A marked edge draws when one of its faces is seen from outside; an edge on the border of the mesh always draws.
  function edgeIsSeen(shown, edge, isSeen) {
    const { table, faceOfCorner } = shown;
    const first = table.edgeOffsets[edge];
    const last = table.edgeOffsets[edge + 1];
    if (last - first <= 1) return true;
    for (let row = first; row < last; row++) {
      if (isSeen(faceOfCorner[table.edgeCorners[row]])) return true;
    }
    return false;
  }

  function drawMarks(group, shown, toScreen, isSeen) {
    const notes = [];
    for (const [kind, edges] of [['seam', shown.marks.seams], ['sharp', shown.marks.allSharp ? [] : shown.marks.sharps]]) {
      const picked = sampledIndices(edges.length, MARKED_EDGE_LIMIT).map(index => edges[index]);
      let data = '';
      for (const edge of picked) {
        if (!edgeIsSeen(shown, edge, isSeen)) continue;
        const start = toScreen(vertexOf(shown.mesh, shown.mesh.edgeVertices[edge * 2]));
        const end = toScreen(vertexOf(shown.mesh, shown.mesh.edgeVertices[edge * 2 + 1]));
        if (start.visible && end.visible) data += `M${start.x.toFixed(1)} ${start.y.toFixed(1)}L${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
      }
      appendPath(group, `crucible-studio-mesh-overlay-${kind}`, data);
      if (picked.length < edges.length) notes.push(`${kind === 'seam' ? 'Seams' : 'Sharp edges'}: ${formatCount(picked.length)} of ${formatCount(edges.length)} drawn.`);
    }
    return notes;
  }

  function vertexOf(mesh, vertex) {
    return [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
  }

  function icon(name) {
    const svg = createSvgElement(documentReference, 'svg', { viewBox: '0 0 24 24', width: ICON_SIZE, height: ICON_SIZE, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'crucible-studio-icon' });
    svg.append(createSvgElement(documentReference, 'path', { d: studioIconPath(name) }));
    return svg;
  }

  function line(...children) {
    const element = documentReference.createElement('div');
    element.className = 'crucible-studio-mesh-stats-line';
    element.append(...children.map(child => (typeof child === 'string' ? documentReference.createTextNode(child) : child)));
    return element;
  }

  function swatch(kind) {
    const element = documentReference.createElement('span');
    element.className = `crucible-studio-mesh-stats-swatch crucible-studio-mesh-stats-${kind}`;
    return element;
  }

  function countsLines(label, counts) {
    const kinds = [[counts.triangles, 'triangle', 'triangles'], [counts.quads, 'quad', 'quads'], [counts.others, 'other face', 'other faces']]
      .filter(([count]) => count > 0)
      .map(([count, singular, plural]) => `${formatCount(count)} ${count === 1 ? singular : plural}`);
    return [
      line(`${label} ${formatCount(counts.vertices)} vertices, ${formatCount(counts.edges)} edges, ${formatCount(counts.faces)} faces`),
      ...(kinds.length ? [line(kinds.join(', '))] : []),
    ];
  }

  function showReadout(shown, selectionStats, notes, options) {
    const lines = countsLines('Object', shown.counts);
    if (selectionStats) lines.push(...countsLines('Selected', selectionStats));
    if (shown.lint) {
      lines.push(shown.lint.total === 0
        ? line(icon('check'), 'No problems found')
        : line(icon('warning'), `${formatCount(shown.lint.total)} ${shown.lint.total === 1 ? 'problem' : 'problems'}: ${shown.lint.parts.join(', ')}`));
    } else {
      lines.push(line('Checking the mesh'));
    }
    if (options.marks) lines.push(line(swatch('seam'), `Seams ${formatCount(shown.marks.seams.length)}`, swatch('sharp'), sharpLegend(shown.marks)));
    for (const note of notes) lines.push(line(note));
    const text = lines.map(entry => entry.textContent).join('\n') + (options.marks ? '|marks' : '');
    if (text === shownText) return;
    shownText = text;
    readout.replaceChildren(...lines);
    readout.hidden = false;
  }

  function hideReadout() {
    if (readout.hidden) return;
    shownText = '';
    readout.hidden = true;
  }

  function draw(gizmoSvg, meshEditor) {
    const options = settings.snapshot();
    const wantsGeometry = options.faceOrientation || options.normals || options.marks || options.statistics;
    const source = wantsGeometry ? sourceOf(meshEditor) : null;
    const shown = source ? ensure(source) : null;
    if (!shown) {
      hideReadout();
      return;
    }
    const notes = drawGeometry(gizmoSvg, shown, source, options);
    if (!options.statistics) {
      hideReadout();
      return;
    }
    ensureLint(shown);
    showReadout(shown, selectionStatsOf(shown, source.meshEditor), notes, options);
  }

  return {
    element: readout,
    draw,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(lintTimer);
      unsubscribe();
      readout.remove();
    },
  };
}

registerStudioStyle(`
.crucible-studio {
  --studio-overlay-front: var(--studio-ok);
  --studio-overlay-back: var(--studio-warning);
  /* The hue of the front tint turned a third of the way round, so a seam is neither the selection orange nor a face tint. */
  --studio-overlay-seam: oklch(from var(--studio-ok) l c calc(h + 100));
  --studio-overlay-sharp: var(--studio-trace);
  --studio-overlay-normals: var(--studio-trace);
}
.crucible-studio-mesh-overlay path { fill: none; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
.crucible-studio-mesh-overlay-front { fill: var(--studio-overlay-front) !important; fill-opacity: 0.32; }
.crucible-studio-mesh-overlay-back { fill: var(--studio-overlay-back) !important; fill-opacity: 0.55; }
.crucible-studio-mesh-overlay-normals-edge { stroke: var(--studio-trace-edge); stroke-width: 3.5; }
.crucible-studio-mesh-overlay-normals { stroke: var(--studio-overlay-normals); stroke-width: 1.75; }
.crucible-studio-mesh-overlay-seam { stroke: var(--studio-overlay-seam); stroke-width: 2.5; }
.crucible-studio-mesh-overlay-sharp { stroke: var(--studio-overlay-sharp); stroke-width: 2.5; }
.crucible-studio-mesh-stats {
  position: absolute;
  inset-inline-end: var(--studio-edge);
  inset-block-end: var(--studio-edge);
  max-width: min(420px, calc(100% - 2 * var(--studio-edge)));
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--studio-space-4);
  color: var(--studio-trace);
  font: 500 11.5px/1.4 var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
  text-align: end;
  text-shadow: 0 0 1px var(--studio-trace-edge), 0 0 3px var(--studio-trace-edge);
  pointer-events: none;
  user-select: none;
}
.crucible-studio-mesh-stats[hidden] { display: none; }
.crucible-studio-mesh-stats-line { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: var(--studio-space-4) var(--studio-space-8); }
.crucible-studio-mesh-stats-line .crucible-studio-icon { flex: none; }
.crucible-studio-mesh-stats-swatch { display: inline-block; width: 16px; height: 3px; border-radius: 2px; }
.crucible-studio-mesh-stats-seam { background: var(--studio-overlay-seam); }
.crucible-studio-mesh-stats-sharp { background: var(--studio-overlay-sharp); }
.crucible-studio[data-compact="true"] .crucible-studio-mesh-stats { display: none; }
`);

const LENGTH_ORDER = Object.keys(NORMAL_LENGTH_SHARES);
const TOGGLES = Object.freeze([
  { name: 'faceOrientation', label: 'Face orientation', icon: 'eye', order: 200 },
  { name: 'normals', label: 'Normals', icon: 'meshFace', order: 210 },
  { name: 'statistics', label: 'Mesh statistics', icon: 'info', order: 220 },
  { name: 'marks', label: 'Seams and sharp edges', icon: 'meshEdge', order: 230 },
]);

for (const toggle of TOGGLES) {
  registerStudioMenuEntry({
    menu: 'view',
    kind: 'toggle',
    label: toggle.label,
    icon: toggle.icon,
    order: toggle.order,
    lockInShot: true,
    isOn: () => meshOverlaySettings().get(toggle.name),
    onChoose: context => {
      const next = !meshOverlaySettings().get(toggle.name);
      meshOverlaySettings().set(toggle.name, next);
      context.announce(`${toggle.label} ${next ? 'shown' : 'hidden'}`, undefined, 'info', { quiet: true });
    },
  });
}

registerStudioMenuEntry({
  menu: 'view',
  label: 'Normal length',
  icon: 'measure',
  order: 215,
  lockInShot: true,
  onChoose: context => {
    const current = meshOverlaySettings().get('normalLength');
    const next = LENGTH_ORDER[(LENGTH_ORDER.indexOf(current) + 1) % LENGTH_ORDER.length];
    meshOverlaySettings().set('normalLength', next);
    context.announce(`Normal length ${next}`, undefined, 'info', { quiet: true });
  },
});
