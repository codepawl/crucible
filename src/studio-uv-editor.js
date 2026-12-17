// Interactive 2D UV Editor tab panel, lazy-loaded via studio-uv-editor-tab.js.
// Renders real selected-node UV triangles/islands/seams/overlaps on Canvas 2D, applies undoable
// UV unwrap/pack/warp operations via controller.applyImportOperations, and connects AI UV Assist
// to globalThis.crucibleShell?.agentContext?.ask with an announce fallback.
import { polygonMeshOf } from './agent-mesh.js';
import { faceNormals } from './mesh-normals.js';
import { resolveAgentAsk } from './studio-agent-context.js';
import { edgeCornerTable, UnionFind } from './mesh-topology.js';
import { planOwnMesh } from './studio-own-mesh.js';
import { registerStudioStyle } from './studio-registry.js';
import { DEFAULT_TEXTURE_SIZE, texelDensityOfFaces } from './mesh-uv-density.js';
import { parsePinnedFaces, pinnedIslandIndices, propertiesWithPins } from './studio-uv-pins.js';
import {
  buildCornerTopology,
  buildUvStitchEdits,
  findStitchableSeamEdges,
  sameUvCoordinate,
  stretchColorForFace,
  stretchSeverityForFace,
  summarizeUvStretch,
} from './studio-uv-stretch-stitch.js';

export {
  buildUvStitchEdits,
  findStitchableSeamEdges,
  stretchColorForFace,
  stretchSeverityForFace,
  summarizeUvStretch,
};

const UV_STYLE_ID = 'crucible-studio-uv-styles';
const SAME_UV_EPSILON = 1e-5;
const OCCUPANCY_GRID_SIZE = 48;
const MAX_OVERLAP_TEST_TRIANGLES = 900;
const MAX_ISLAND_FACE_GROUP = 2048;

export const UV_UNWRAP_ACTIONS = Object.freeze([
  Object.freeze({ id: 'smart_box', label: 'Smart Box', title: 'Smart planar island projection (66 deg angle limit)' }),
  Object.freeze({ id: 'angle_unwrap', label: 'Angle Unwrap', title: 'Angle-based UV unwrap with automatic seam cutting' }),
  Object.freeze({ id: 'planar', label: 'Planar', title: 'Planar projection along dominant surface normal' }),
  Object.freeze({ id: 'cylindrical', label: 'Cylindrical', title: 'Cylindrical projection around Y axis' }),
  Object.freeze({ id: 'spherical', label: 'Spherical', title: 'Spherical projection around Y axis' }),
]);

export const UV_ISLAND_ACTIONS = Object.freeze([
  Object.freeze({ id: 'pack', label: 'Pack Islands', title: 'Pack UV islands into unit square' }),
  Object.freeze({ id: 'normalize_density', label: 'Normalize Density', title: 'Equalize texel density across islands' }),
  Object.freeze({ id: 'flip_u', label: 'Flip U', title: 'Mirror UVs horizontally' }),
  Object.freeze({ id: 'flip_v', label: 'Flip V', title: 'Mirror UVs vertically' }),
  Object.freeze({ id: 'rotate_90', label: 'Rotate 90', title: 'Rotate UVs 90 degrees counter-clockwise' }),
]);

export const UV_PIN_ACTIONS = Object.freeze([
  Object.freeze({ id: 'pin', label: 'Pin', title: 'Pin selected islands: flip, rotate and pack leave them alone' }),
  Object.freeze({ id: 'unpin', label: 'Unpin', title: 'Let selected islands move again' }),
]);

export const UV_EDIT_ACTIONS = Object.freeze([
  Object.freeze({ id: 'stitch', label: 'Stitch', title: 'Stitch seam edges between unpinned islands' }),
]);

export const UV_AI_PRESETS = Object.freeze([
  'Auto-unwrap & minimize distortion',
  'Pack islands for maximum texel density',
  'Align hero surface UVs',
]);

export const UV_EDITOR_CSS = `
.crucible-studio .crucible-studio-uv-body {
  min-inline-size: 0;
  max-inline-size: 100%;
  box-sizing: border-box;
  padding: var(--studio-space-8);
}
.crucible-studio-uv,
.crucible-studio-uv-sections {
  display: grid;
  min-inline-size: 0;
  gap: var(--studio-space-8);
}
.crucible-studio-uv [hidden] {
  display: none;
}
.crucible-studio-uv-card {
  display: grid;
  min-inline-size: 0;
  box-sizing: border-box;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio-uv-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8);
}
.crucible-studio-uv-title {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
  color: var(--studio-text);
}
.crucible-studio-uv-title .crucible-studio-icon {
  inline-size: 14px;
  block-size: 14px;
  color: var(--studio-muted);
}
.crucible-studio-uv-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio button.crucible-studio-uv-chip {
  min-inline-size: 0;
  min-block-size: 24px;
  padding: 2px var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  font-size: 11px;
  color: var(--studio-muted);
  background: transparent;
}
.crucible-studio button.crucible-studio-uv-chip[aria-pressed="true"] {
  color: var(--studio-text);
  background: color-mix(in srgb, var(--studio-accent) 18%, transparent);
  border-color: color-mix(in srgb, var(--studio-accent) 55%, var(--studio-border));
}
.crucible-studio-uv-canvas-wrap {
  position: relative;
  display: grid;
  place-items: center;
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-bg);
  overflow: hidden;
}
.crucible-studio-uv-canvas {
  display: block;
  inline-size: 100%;
  block-size: 236px;
  cursor: crosshair;
  touch-action: none;
}
.crucible-studio-uv-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--studio-space-4);
}
.crucible-studio-uv-stat {
  display: grid;
  gap: 2px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--studio-text) 2%, transparent);
}
.crucible-studio-uv-stat-label {
  font-size: 10.5px;
  color: var(--studio-muted);
}
.crucible-studio-uv-stat-value {
  font-family: var(--studio-font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--studio-text);
}
.crucible-studio-uv-badges {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio-uv-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  padding: 2px var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 999px;
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-uv-badge[data-alert="true"] {
  color: var(--studio-warning);
  border-color: color-mix(in srgb, var(--studio-warning) 55%, var(--studio-border));
  background: color-mix(in srgb, var(--studio-warning) 10%, transparent);
}
.crucible-studio-uv-legend {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  font-size: 10.5px;
  color: var(--studio-muted);
}
.crucible-studio-uv-legend-bar {
  flex: 1 1 auto;
  min-inline-size: 24px;
  block-size: 6px;
  border-radius: 999px;
  border: 1px solid var(--studio-border);
  background: linear-gradient(
    to right,
    var(--studio-ok),
    color-mix(in srgb, var(--studio-ok) 35%, var(--studio-accent)),
    var(--studio-accent),
    var(--studio-warning)
  );
}
.crucible-studio-uv-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio button.crucible-studio-uv-action {
  flex: 1 1 auto;
  min-inline-size: 0;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  font-size: 11.5px;
  background: color-mix(in srgb, var(--studio-text) 5%, transparent);
  color: var(--studio-text);
}
.crucible-studio button.crucible-studio-uv-action:hover,
.crucible-studio button.crucible-studio-uv-action:focus-visible {
  background: color-mix(in srgb, var(--studio-text) 12%, transparent);
}
.crucible-studio-uv-ai-presets {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio button.crucible-studio-uv-preset {
  justify-content: flex-start;
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  font-size: 11.5px;
  text-align: start;
  white-space: normal;
  color: var(--studio-text);
  background: color-mix(in srgb, var(--studio-accent) 8%, transparent);
}
.crucible-studio button.crucible-studio-uv-preset:hover {
  background: color-mix(in srgb, var(--studio-accent) 16%, transparent);
}
.crucible-studio-uv-ai-form {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-uv-ai-input {
  flex: 1 1 auto;
  min-inline-size: 0;
  block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 12px;
}
`;

registerStudioStyle(UV_EDITOR_CSS);

function ensureUvStyles(documentReference) {
  if (!documentReference?.head) return;
  if (documentReference.getElementById?.(UV_STYLE_ID)) return;
  const style = documentReference.createElement('style');
  style.id = UV_STYLE_ID;
  style.textContent = UV_EDITOR_CSS;
  documentReference.head.append(style);
}

function sameUvPoint(uvData, cornerA, cornerB) {
  return sameUvCoordinate(uvData, cornerA, cornerB, SAME_UV_EPSILON);
}

function triangleArea3d(mesh, vA, vB, vC) {
  const ax = mesh.positions[vB * 3] - mesh.positions[vA * 3];
  const ay = mesh.positions[vB * 3 + 1] - mesh.positions[vA * 3 + 1];
  const az = mesh.positions[vB * 3 + 2] - mesh.positions[vA * 3 + 2];
  const bx = mesh.positions[vC * 3] - mesh.positions[vA * 3];
  const by = mesh.positions[vC * 3 + 1] - mesh.positions[vA * 3 + 1];
  const bz = mesh.positions[vC * 3 + 2] - mesh.positions[vA * 3 + 2];
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  return 0.5 * Math.hypot(cx, cy, cz);
}

function pointInTriangle2d(pointU, pointV, cornerA, cornerB, cornerC) {
  const d1 = (pointU - cornerB[0]) * (cornerA[1] - cornerB[1]) - (cornerA[0] - cornerB[0]) * (pointV - cornerB[1]);
  const d2 = (pointU - cornerC[0]) * (cornerB[1] - cornerC[1]) - (cornerB[0] - cornerC[0]) * (pointV - cornerC[1]);
  const d3 = (pointU - cornerA[0]) * (cornerC[1] - cornerA[1]) - (cornerC[0] - cornerA[0]) * (pointV - cornerA[1]);
  const hasNeg = d1 < -1e-7 || d2 < -1e-7 || d3 < -1e-7;
  const hasPos = d1 > 1e-7 || d2 > 1e-7 || d3 > 1e-7;
  return !(hasNeg && hasPos);
}

function segmentsCross2d(startA, endA, startB, endB) {
  const cross = (origin, first, second) => (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (second[0] - origin[0]);
  const c1 = cross(startA, endA, startB);
  const c2 = cross(startA, endA, endB);
  const c3 = cross(startB, endB, startA);
  const c4 = cross(startB, endB, endA);
  return ((c1 > 1e-7 && c2 < -1e-7) || (c1 < -1e-7 && c2 > 1e-7))
    && ((c3 > 1e-7 && c4 < -1e-7) || (c3 < -1e-7 && c4 > 1e-7));
}

function trianglesOverlap2d(triA, triB) {
  if (triA.maxU <= triB.minU + 1e-6 || triB.maxU <= triA.minU + 1e-6) return false;
  if (triA.maxV <= triB.minV + 1e-6 || triB.maxV <= triA.minV + 1e-6) return false;
  const ptsA = triA.points;
  const ptsB = triB.points;
  for (let i = 0; i < 3; i += 1) {
    const a0 = ptsA[i];
    const a1 = ptsA[(i + 1) % 3];
    for (let j = 0; j < 3; j += 1) {
      if (segmentsCross2d(a0, a1, ptsB[j], ptsB[(j + 1) % 3])) return true;
    }
  }
  const centerA = [(ptsA[0][0] + ptsA[1][0] + ptsA[2][0]) / 3, (ptsA[0][1] + ptsA[1][1] + ptsA[2][1]) / 3];
  const centerB = [(ptsB[0][0] + ptsB[1][0] + ptsB[2][0]) / 3, (ptsB[0][1] + ptsB[1][1] + ptsB[2][1]) / 3];
  return pointInTriangle2d(centerA[0], centerA[1], ptsB[0], ptsB[1], ptsB[2])
    || pointInTriangle2d(centerB[0], centerB[1], ptsA[0], ptsA[1], ptsA[2]);
}

function computeCoveragePercent(triangles) {
  if (triangles.length === 0) return 0;
  const occupied = new Uint8Array(OCCUPANCY_GRID_SIZE * OCCUPANCY_GRID_SIZE);
  for (const triangle of triangles) {
    const [cornerA, cornerB, cornerC] = triangle.points;
    const x0 = Math.max(0, Math.floor(triangle.minU * OCCUPANCY_GRID_SIZE));
    const x1 = Math.min(OCCUPANCY_GRID_SIZE - 1, Math.floor(triangle.maxU * OCCUPANCY_GRID_SIZE));
    const y0 = Math.max(0, Math.floor(triangle.minV * OCCUPANCY_GRID_SIZE));
    const y1 = Math.min(OCCUPANCY_GRID_SIZE - 1, Math.floor(triangle.maxV * OCCUPANCY_GRID_SIZE));
    for (let gy = y0; gy <= y1; gy += 1) {
      const py = (gy + 0.5) / OCCUPANCY_GRID_SIZE;
      for (let gx = x0; gx <= x1; gx += 1) {
        const px = (gx + 0.5) / OCCUPANCY_GRID_SIZE;
        if (pointInTriangle2d(px, py, cornerA, cornerB, cornerC)) {
          occupied[gy * OCCUPANCY_GRID_SIZE + gx] = 1;
        }
      }
    }
  }
  let count = 0;
  for (let index = 0; index < occupied.length; index += 1) count += occupied[index];
  const gridPct = (count / occupied.length) * 100;
  if (gridPct > 0) return Math.round(gridPct * 10) / 10;
  let uvArea = 0;
  for (const triangle of triangles) uvArea += Math.abs(triangle.signedArea2d);
  return Math.min(100, Math.round(uvArea * 1000) / 10);
}

/** Computes UV islands, triangles, seams, overlap count, coverage percentage, and distortion metrics for a MeshData. */
export function analyzeUvLayout(mesh) {
  const empty = {
    hasUvs: false,
    islandCount: 0,
    coveragePercent: 0,
    stretchScore: 0,
    overlapCount: 0,
    seamCount: 0,
    flippedCount: 0,
    islands: [],
    triangles: [],
    seams: [],
  };
  const uvData = mesh?.attributes?.corner?.uv?.data;
  if (!mesh || !uvData || uvData.length < mesh.cornerCount * 2 || mesh.faceCount === 0) {
    return empty;
  }

  const { nextCorner, faceOfCorner } = buildCornerTopology(mesh);

  const seamData = mesh.attributes.edge?.seam?.data ?? null;
  const table = edgeCornerTable(mesh);
  const faceGroups = new UnionFind(mesh.faceCount);
  const seamSegments = [];
  let seamEdgeCount = 0;

  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    const offsetStart = table.edgeOffsets[edge];
    const offsetEnd = table.edgeOffsets[edge + 1];
    const markedSeam = Boolean(seamData?.[edge]);
    let joined = false;
    if (!markedSeam && offsetEnd - offsetStart === 2) {
      const first = table.edgeCorners[offsetStart];
      const second = table.edgeCorners[offsetStart + 1];
      if (sameUvPoint(uvData, first, nextCorner[second]) && sameUvPoint(uvData, nextCorner[first], second)) {
        faceGroups.union(faceOfCorner[first], faceOfCorner[second]);
        joined = true;
      }
    }
    if (markedSeam || !joined) {
      if (markedSeam || offsetEnd - offsetStart === 2) seamEdgeCount += 1;
      for (let index = offsetStart; index < offsetEnd; index += 1) {
        const corner = table.edgeCorners[index];
        const next = nextCorner[corner];
        seamSegments.push([
          uvData[corner * 2],
          uvData[corner * 2 + 1],
          uvData[next * 2],
          uvData[next * 2 + 1],
        ]);
      }
    }
  }

  const islandByRoot = new Map();
  const islands = [];
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const root = faceGroups.find(face);
    let islandIndex = islandByRoot.get(root);
    if (islandIndex === undefined) {
      islandIndex = islands.length;
      islandByRoot.set(root, islandIndex);
      islands.push({
        id: islandIndex,
        faces: [],
        minU: Infinity,
        minV: Infinity,
        maxU: -Infinity,
        maxV: -Infinity,
        center: [0.5, 0.5],
      });
    }
    islands[islandIndex].faces.push(face);
  }

  const { normals: faceNormal } = faceNormals(mesh);
  const triangles = [];
  let flippedCount = 0;
  let uvAreaTotal = 0;
  let meshAreaTotal = 0;

  for (let islandIndex = 0; islandIndex < islands.length; islandIndex += 1) {
    const island = islands[islandIndex];
    for (const face of island.faces) {
      const start = mesh.faceOffsets[face];
      const end = mesh.faceOffsets[face + 1];
      for (let corner = start; corner < end; corner += 1) {
        const u = uvData[corner * 2];
        const v = uvData[corner * 2 + 1];
        if (u < island.minU) island.minU = u;
        if (v < island.minV) island.minV = v;
        if (u > island.maxU) island.maxU = u;
        if (v > island.maxV) island.maxV = v;
      }
      for (let corner = start + 1; corner < end - 1; corner += 1) {
        const corners = [start, corner, corner + 1];
        const points = corners.map(item => [uvData[item * 2], uvData[item * 2 + 1]]);
        const signedArea2d = 0.5 * (
          (points[1][0] - points[0][0]) * (points[2][1] - points[0][1])
          - (points[2][0] - points[0][0]) * (points[1][1] - points[0][1])
        );
        const area3d = triangleArea3d(
          mesh,
          mesh.cornerVertices[corners[0]],
          mesh.cornerVertices[corners[1]],
          mesh.cornerVertices[corners[2]],
        );
        if (signedArea2d < -1e-9) flippedCount += 1;
        uvAreaTotal += Math.abs(signedArea2d);
        meshAreaTotal += area3d;
        triangles.push({
          island: islandIndex,
          face,
          points,
          signedArea2d,
          area3d,
          minU: Math.min(points[0][0], points[1][0], points[2][0]),
          minV: Math.min(points[0][1], points[1][1], points[2][1]),
          maxU: Math.max(points[0][0], points[1][0], points[2][0]),
          maxV: Math.max(points[0][1], points[1][1], points[2][1]),
          overlapping: false,
          normal: [faceNormal[face * 3], faceNormal[face * 3 + 1], faceNormal[face * 3 + 2]],
        });
      }
    }
    if (Number.isFinite(island.minU)) {
      island.center = [(island.minU + island.maxU) / 2, (island.minV + island.maxV) / 2];
    }
  }

  const globalRatio = meshAreaTotal > 0 ? uvAreaTotal / meshAreaTotal : 1;
  let distortion = 0;
  for (const triangle of triangles) {
    if (triangle.area3d > 0 && globalRatio > 0) {
      distortion += Math.abs(Math.abs(triangle.signedArea2d) / (triangle.area3d * globalRatio) - 1) * triangle.area3d;
    }
  }

  let overlapCount = 0;
  const checkCount = Math.min(triangles.length, MAX_OVERLAP_TEST_TRIANGLES);
  for (let i = 0; i < checkCount; i += 1) {
    for (let j = i + 1; j < checkCount; j += 1) {
      if (triangles[i].island === triangles[j].island && triangles[i].face === triangles[j].face) continue;
      if (trianglesOverlap2d(triangles[i], triangles[j])) {
        if (!triangles[i].overlapping) {
          triangles[i].overlapping = true;
          overlapCount += 1;
        }
        if (!triangles[j].overlapping) {
          triangles[j].overlapping = true;
          overlapCount += 1;
        }
      }
    }
  }

  return {
    hasUvs: true,
    islandCount: islands.length,
    coveragePercent: computeCoveragePercent(triangles),
    stretchScore: meshAreaTotal > 0 ? Math.round((distortion / meshAreaTotal) * 1000) / 1000 : 0,
    overlapCount,
    seamCount: seamEdgeCount,
    flippedCount,
    islands,
    triangles,
    seams: seamSegments,
  };
}

/** Maps a UV coordinate (0..1) to 2D canvas pixel coordinates. */
export function uvToCanvas(u, v, width, height, view = { zoom: 1, panU: 0, panV: 0 }) {
  const margin = 16;
  const scale = Math.max(24, Math.min(width, height) - margin * 2) * view.zoom;
  return [
    width * 0.5 + (u - 0.5 - view.panU) * scale,
    height * 0.5 - (v - 0.5 - view.panV) * scale,
  ];
}

/** Maps 2D canvas pixel coordinates back to UV space. */
export function canvasToUv(x, y, width, height, view = { zoom: 1, panU: 0, panV: 0 }) {
  const margin = 16;
  const scale = Math.max(24, Math.min(width, height) - margin * 2) * view.zoom;
  return [
    (x - width * 0.5) / scale + 0.5 + view.panU,
    0.5 + view.panV - (y - height * 0.5) / scale,
  ];
}

/** Returns the UV island index containing `(u, v)`, or `-1` when outside all islands. */
export function pickUvIslandAtPoint(analysis, u, v) {
  for (let index = analysis.triangles.length - 1; index >= 0; index -= 1) {
    const triangle = analysis.triangles[index];
    if (u < triangle.minU || u > triangle.maxU || v < triangle.minV || v > triangle.maxV) continue;
    if (pointInTriangle2d(u, v, triangle.points[0], triangle.points[1], triangle.points[2])) {
      return triangle.island;
    }
  }
  return -1;
}

function isLightCanvasBackground(canvas) {
  const computed = canvas.ownerDocument?.defaultView?.getComputedStyle?.(canvas);
  const match = computed?.backgroundColor?.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) return false;
  const luminance = (0.2126 * Number(match[1]) + 0.7152 * Number(match[2]) + 0.0722 * Number(match[3])) / 255;
  return luminance > 0.5;
}

function renderUvCanvas(canvas, analysis, view, selectedIslands, toggles, pinnedIslands = new Set(), stretchReport = null) {
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);

  const lightBg = isLightCanvasBackground(canvas);
  const ink = lightBg ? '23, 22, 26' : '255, 255, 255';
  const defaultEdgeStroke = lightBg ? 'rgba(23, 22, 26, 0.45)' : 'rgba(241, 240, 236, 0.55)';

  const [left, top] = uvToCanvas(0, 1, width, height, view);
  const [right, bottom] = uvToCanvas(1, 0, width, height, view);
  const squareWidth = right - left;
  const squareHeight = bottom - top;

  if (toggles.checker) {
    const cells = 8;
    const cellW = squareWidth / cells;
    const cellH = squareHeight / cells;
    for (let row = 0; row < cells; row += 1) {
      for (let col = 0; col < cells; col += 1) {
        ctx.fillStyle = (row + col) % 2 === 0 ? `rgba(${ink}, 0.08)` : `rgba(${ink}, 0.02)`;
        ctx.fillRect(left + col * cellW, top + row * cellH, cellW, cellH);
      }
    }
  } else {
    ctx.fillStyle = `rgba(${ink}, 0.03)`;
    ctx.fillRect(left, top, squareWidth, squareHeight);
  }

  ctx.strokeStyle = `rgba(${ink}, 0.14)`;
  ctx.lineWidth = 1;
  for (let step = 1; step < 4; step += 1) {
    const t = step / 4;
    const [gx] = uvToCanvas(t, 0, width, height, view);
    const [, gy] = uvToCanvas(0, t, width, height, view);
    ctx.beginPath();
    ctx.moveTo(gx, top);
    ctx.lineTo(gx, bottom);
    ctx.moveTo(left, gy);
    ctx.lineTo(right, gy);
    ctx.stroke();
  }
  ctx.strokeStyle = `rgba(${ink}, 0.36)`;
  ctx.strokeRect(left, top, squareWidth, squareHeight);

  if (!analysis.hasUvs) return;

  for (const triangle of analysis.triangles) {
    const selected = selectedIslands.has(triangle.island);
    const hue = Math.round((triangle.island * 137.5) % 360);
    const pts = triangle.points.map(([u, v]) => uvToCanvas(u, v, width, height, view));
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.closePath();

    const stretchStyle = toggles.stretch && stretchReport
      ? stretchColorForFace(stretchReport, triangle.face, selected)
      : null;
    if (stretchStyle) {
      ctx.fillStyle = stretchStyle.fillStyle;
    } else if (toggles.overlaps && triangle.overlapping) {
      ctx.fillStyle = 'rgba(220, 68, 68, 0.42)';
    } else {
      ctx.fillStyle = `hsla(${hue}, 72%, 58%, ${selected ? 0.46 : 0.2})`;
    }
    ctx.fill();

    if (selected) {
      ctx.strokeStyle = `hsla(${hue}, 85%, 72%, 0.95)`;
    } else if (stretchStyle?.flipped) {
      ctx.strokeStyle = stretchStyle.strokeStyle;
    } else {
      ctx.strokeStyle = defaultEdgeStroke;
    }
    ctx.lineWidth = selected ? 1.4 : 0.85;
    ctx.setLineDash?.(pinnedIslands.has(triangle.island) ? [3, 2] : []);
    ctx.stroke();
    ctx.setLineDash?.([]);
  }

  if (toggles.seams && analysis.seams.length > 0) {
    ctx.strokeStyle = 'rgba(252, 145, 50, 0.92)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (const [u0, v0, u1, v1] of analysis.seams) {
      const [x0, y0] = uvToCanvas(u0, v0, width, height, view);
      const [x1, y1] = uvToCanvas(u1, v1, width, height, view);
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
    }
    ctx.stroke();
  }
}

/** Builds the mesh edits array for a UV action (`smart_box`, `angle_unwrap`, `planar`, `cylindrical`, `spherical`, `pack`, `normalize_density`, `flip_u`, `flip_v`, `rotate_90`, `stitch`). */
export function buildUvActionEdits(actionId, analysis, selectedIslands = new Set(), pinnedIslands = new Set(), options = {}) {
  if (actionId === 'stitch') {
    return buildUvStitchEdits(options.mesh, analysis, selectedIslands, pinnedIslands);
  }
  if (actionId === 'smart_box') {
    return [{ op: 'uv_project', mode: 'smart', angleLimit: 66, pack: true, margin: 0.02 }];
  }
  if (actionId === 'angle_unwrap') {
    return [{ op: 'uv_unwrap', method: 'angle_based', seams: { angle: 60 }, margin: 0.02 }];
  }
  if (actionId === 'planar') {
    return [{ op: 'uv_project', mode: 'smart', angleLimit: 89, pack: true, margin: 0.02 }];
  }
  if (actionId === 'cylindrical') {
    return [{ op: 'uv_project', mode: 'cylinder', axis: 'y', pack: true, margin: 0.02 }];
  }
  if (actionId === 'spherical') {
    return [{ op: 'uv_project', mode: 'sphere', axis: 'y', pack: true, margin: 0.02 }];
  }
  if (actionId === 'pack') {
    return [{ op: 'uv_pack', margin: 0.02, rotate: true }];
  }
  if (actionId === 'normalize_density') {
    return [{ op: 'uv_pack', margin: 0.02, rotate: false, shape: 'convex' }];
  }

  const warpParams = {
    flip_u: { scale: [-1, 1] },
    flip_v: { scale: [1, -1] },
    rotate_90: { rotation: 90 },
  }[actionId];
  if (!warpParams) {
    throw new RangeError(`Unknown UV action "${String(actionId)}".`);
  }

  const subset = selectedIslands.size > 0 && selectedIslands.size < analysis.islandCount
    ? [...selectedIslands].flatMap(index => analysis.islands[index]?.faces ?? [])
    : [];
  if (subset.length > 0 && subset.length <= MAX_ISLAND_FACE_GROUP) {
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const index of selectedIslands) {
      const island = analysis.islands[index];
      if (!island) continue;
      minU = Math.min(minU, island.minU);
      minV = Math.min(minV, island.minV);
      maxU = Math.max(maxU, island.maxU);
      maxV = Math.max(maxV, island.maxV);
    }
    const center = Number.isFinite(minU) ? [(minU + maxU) / 2, (minV + maxV) / 2] : [0.5, 0.5];
    return [
      { op: 'vertex_group', select: { all: true }, name: 'uv_island_sel', weight: 0 },
      { op: 'vertex_group', select: { faces: subset }, name: 'uv_island_sel', weight: 1 },
      { op: 'uv_warp', ...warpParams, center, group: 'uv_island_sel' },
    ];
  }
  if (pinnedIslands.size > 0) {
    throw new RangeError(`Pinned islands stay put, and a selection of more than ${MAX_ISLAND_FACE_GROUP} faces warps the whole mesh. Unpin them or select fewer islands.`);
  }
  return [{ op: 'uv_warp', ...warpParams, center: [0.5, 0.5] }];
}

/** Creates the 2D UV Editor inspector panel. */
export function createUvEditorPanel({ documentReference, controller, announce = () => {}, builders }) {
  ensureUvStyles(documentReference);
  const { createElement, createIcon } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-uv' });
  const emptyMessage = createElement(documentReference, 'p', {
    className: 'crucible-studio-panel-empty',
    textContent: 'Select a mesh or shape to inspect and edit its UVs.',
  });
  const body = createElement(documentReference, 'div', { className: 'crucible-studio-uv-card', hidden: true });

  const viewState = { zoom: 1, panU: 0, panV: 0 };
  const toggles = { checker: true, seams: true, overlaps: true, stretch: false };
  const selectedIslands = new Set();
  let activeIsland = -1;
  let pinnedIslands = new Set();
  let currentMesh = null;
  let currentNodeProperties = null;
  let currentAnalysis = analyzeUvLayout(null);
  let currentStretchReport = null;
  let cachedUvStretch = null;
  let stretchLoadPromise = null;
  let stretchRequestId = 0;
  let disposed = false;
  let currentTarget = null;
  let dragState = null;

  const makeChip = (label, pressed, onToggle, { title, toggleId } = {}) => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-uv-chip',
      textContent: label,
      ...(title ? { title } : {}),
      ...(toggleId ? { dataset: { uvToggle: toggleId } } : {}),
      attributes: { 'aria-pressed': pressed ? 'true' : 'false' },
    });
    button.addEventListener('click', () => {
      const next = onToggle();
      button.setAttribute('aria-pressed', next ? 'true' : 'false');
    });
    return button;
  };

  function loadUvStretchFunction() {
    if (cachedUvStretch) return Promise.resolve(cachedUvStretch);
    stretchLoadPromise ??= import('./mesh-uv-edit.js').then(module => {
      cachedUvStretch = module.uvStretch;
      return cachedUvStretch;
    }).catch(error => {
      stretchLoadPromise = null;
      throw error;
    });
    return stretchLoadPromise;
  }

  function refreshStretchReport() {
    if (!toggles.stretch || !currentMesh || !currentAnalysis.hasUvs) {
      currentStretchReport = null;
      return;
    }
    if (cachedUvStretch) {
      currentStretchReport = summarizeUvStretch(currentMesh, cachedUvStretch);
      return;
    }
    currentStretchReport = null;
    const requestId = ++stretchRequestId;
    const targetMesh = currentMesh;
    loadUvStretchFunction().then(uvStretchFn => {
      if (disposed || !toggles.stretch || requestId !== stretchRequestId || currentMesh !== targetMesh) return;
      currentStretchReport = summarizeUvStretch(targetMesh, uvStretchFn);
      updateBadges();
      redraw();
    }).catch(error => {
      if (disposed) return;
      toggles.stretch = false;
      stretchBtn.setAttribute('aria-pressed', 'false');
      currentStretchReport = null;
      updateBadges();
      redraw();
      announce(error.message);
    });
  }

  const checkerBtn = makeChip('Checker', toggles.checker, () => {
    toggles.checker = !toggles.checker;
    redraw();
    return toggles.checker;
  });
  const seamsBtn = makeChip('Seams', toggles.seams, () => {
    toggles.seams = !toggles.seams;
    redraw();
    return toggles.seams;
  });
  const overlapsBtn = makeChip('Overlaps', toggles.overlaps, () => {
    toggles.overlaps = !toggles.overlaps;
    redraw();
    return toggles.overlaps;
  });
  const stretchBtn = makeChip('Stretch', toggles.stretch, () => {
    toggles.stretch = !toggles.stretch;
    refreshStretchReport();
    updateBadges();
    redraw();
    return toggles.stretch;
  }, { title: 'Color UV faces by area and angle stretch', toggleId: 'stretch' });
  const resetViewBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-uv-chip',
    textContent: 'Reset',
    title: 'Reset UV canvas pan and zoom',
  });
  resetViewBtn.addEventListener('click', () => {
    viewState.zoom = 1;
    viewState.panU = 0;
    viewState.panV = 0;
    redraw();
  });

  const canvasHead = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-uv-head' },
    createElement(documentReference, 'span', { className: 'crucible-studio-uv-title' }, createIcon(documentReference, 'modifierUvUnwrap'), createElement(documentReference, 'span', { textContent: '2D UV Map' })),
    createElement(documentReference, 'div', { className: 'crucible-studio-uv-toggles' }, checkerBtn, seamsBtn, overlapsBtn, stretchBtn, resetViewBtn),
  );

  const canvas = createElement(documentReference, 'canvas', {
    className: 'crucible-studio-uv-canvas',
    width: 280,
    height: 236,
    attributes: { 'aria-label': '2D UV map' },
  });
  const canvasWrap = createElement(documentReference, 'div', { className: 'crucible-studio-uv-canvas-wrap' }, canvas);

  const statValue = (label, initial) => {
    const valueEl = createElement(documentReference, 'span', { className: 'crucible-studio-uv-stat-value', textContent: initial });
    const box = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-uv-stat' },
      createElement(documentReference, 'span', { className: 'crucible-studio-uv-stat-label', textContent: label }),
      valueEl,
    );
    return { box, valueEl };
  };
  const islandsStat = statValue('Islands', '0');
  const coverageStat = statValue('Coverage', '0%');
  const stretchStat = statValue('Stretch', '0');
  const densityStat = statValue(`px/unit @${DEFAULT_TEXTURE_SIZE}`, '0');
  const statsRow = createElement(documentReference, 'div', { className: 'crucible-studio-uv-stats' }, islandsStat.box, coverageStat.box, stretchStat.box, densityStat.box);

  const seamBadge = createElement(documentReference, 'span', { className: 'crucible-studio-uv-badge', textContent: 'Seams: 0' });
  const overlapBadge = createElement(documentReference, 'span', { className: 'crucible-studio-uv-badge', textContent: 'Overlaps: 0' });
  const flippedBadge = createElement(documentReference, 'span', { className: 'crucible-studio-uv-badge', textContent: 'Flipped: 0' });
  const selectionBadge = createElement(documentReference, 'span', { className: 'crucible-studio-uv-badge', textContent: 'All islands' });
  const badgesRow = createElement(documentReference, 'div', { className: 'crucible-studio-uv-badges' }, seamBadge, overlapBadge, flippedBadge, selectionBadge);

  const legendLowLabel = createElement(documentReference, 'span', { textContent: 'Low 1.0' });
  const legendBar = createElement(documentReference, 'span', { className: 'crucible-studio-uv-legend-bar' });
  const legendHighLabel = createElement(documentReference, 'span', { textContent: 'High / Flipped' });
  const stretchLegend = createElement(documentReference, 'div', { className: 'crucible-studio-uv-legend', hidden: true }, legendLowLabel, legendBar, legendHighLabel);

  function syncCanvasSize() {
    const rect = canvas.getBoundingClientRect?.();
    if (!rect || rect.width < 32 || rect.height < 32) return;
    const targetWidth = Math.round(rect.width);
    const targetHeight = Math.round(rect.height);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
  }

  function redraw() {
    syncCanvasSize();
    renderUvCanvas(canvas, currentAnalysis, viewState, selectedIslands, toggles, pinnedIslands, currentStretchReport);
  }

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => redraw()) : null;
  resizeObserver?.observe(canvas);

  function selectionDensity() {
    if (!currentMesh || !currentAnalysis.hasUvs) return 0;
    const indices = selectedIslands.size > 0 ? [...selectedIslands] : currentAnalysis.islands.map(island => island.id);
    const faces = indices.flatMap(index => currentAnalysis.islands[index]?.faces ?? []);
    return texelDensityOfFaces(currentMesh, faces, DEFAULT_TEXTURE_SIZE);
  }

  function updateBadges() {
    islandsStat.valueEl.textContent = String(currentAnalysis.islandCount);
    coverageStat.valueEl.textContent = `${currentAnalysis.coveragePercent}%`;
    densityStat.valueEl.textContent = String(Math.round(selectionDensity()));
    seamBadge.textContent = `Seams: ${currentAnalysis.seamCount}`;
    overlapBadge.textContent = `Overlaps: ${currentAnalysis.overlapCount}`;
    overlapBadge.dataset.alert = currentAnalysis.overlapCount > 0 ? 'true' : 'false';
    const showStretch = toggles.stretch && currentAnalysis.hasUvs;
    if (showStretch && currentStretchReport) {
      const energyText = Number.isFinite(currentStretchReport.energy) ? currentStretchReport.energy.toFixed(2) : 'Inf';
      const maxDistortion = Math.max(currentStretchReport.maxAreaStretch, currentStretchReport.maxAngleStretch);
      stretchStat.valueEl.textContent = energyText;
      stretchStat.box.title = `Stretch energy ${energyText} (1.00 ideal); max ${maxDistortion.toFixed(2)}x`;
      flippedBadge.textContent = `Flipped: ${currentStretchReport.flippedCount}`;
      flippedBadge.dataset.alert = currentStretchReport.flippedCount > 0 ? 'true' : 'false';
      legendLowLabel.textContent = 'Low 1.0';
      legendHighLabel.textContent = currentStretchReport.collapsedCount > 0
        ? `Collapsed: ${currentStretchReport.collapsedCount}`
        : `Peak ${maxDistortion.toFixed(1)}x`;
      stretchLegend.hidden = false;
    } else if (showStretch) {
      stretchStat.valueEl.textContent = '...';
      stretchStat.box.title = 'Loading UV stretch analyzer';
      flippedBadge.textContent = `Flipped: ${currentAnalysis.flippedCount}`;
      flippedBadge.dataset.alert = currentAnalysis.flippedCount > 0 ? 'true' : 'false';
      legendLowLabel.textContent = 'Loading stretch...';
      legendHighLabel.textContent = '';
      stretchLegend.hidden = false;
    } else {
      stretchStat.valueEl.textContent = String(currentAnalysis.stretchScore);
      stretchStat.box.title = '';
      flippedBadge.textContent = `Flipped: ${currentAnalysis.flippedCount}`;
      flippedBadge.dataset.alert = currentAnalysis.flippedCount > 0 ? 'true' : 'false';
      stretchLegend.hidden = true;
    }
    selectionBadge.textContent = selectedIslands.size > 0
      ? `${selectedIslands.size} of ${currentAnalysis.islandCount} selected`
      : currentAnalysis.hasUvs ? 'All islands' : 'No UVs';
  }

  function canvasCoords(event) {
    const rect = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0, width: canvas.width, height: canvas.height };
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return [((event.clientX ?? 0) - rect.left) * scaleX, ((event.clientY ?? 0) - rect.top) * scaleY];
  }

  canvas.addEventListener('wheel', event => {
    event.preventDefault?.();
    const dx = event.deltaX ?? 0;
    const dy = event.deltaY ?? 0;
    const wheelDeltaY = event.wheelDeltaY;
    const trackpadPan = !event.ctrlKey && !event.metaKey && ((dx !== 0 && dy !== 0) || dx !== 0 || (Math.abs(dy) > 0 && Math.abs(dy) < 40) || !Number.isInteger(dy) || (typeof wheelDeltaY === 'number' && wheelDeltaY !== 0 && Math.abs(wheelDeltaY) % 120 !== 0));
    if (trackpadPan) {
      const span = Math.max(1, Math.min(canvas.width, canvas.height) - 24) * viewState.zoom;
      viewState.panU += dx / span;
      viewState.panV -= dy / span;
      redraw();
      return;
    }
    const [cx, cy] = canvasCoords(event);
    const [beforeU, beforeV] = canvasToUv(cx, cy, canvas.width, canvas.height, viewState);
    const step = event.ctrlKey && Math.abs(dy) < 40 ? Math.exp(-dy * 0.015) : (dy > 0 ? 0.88 : 1.14);
    viewState.zoom = Math.min(16, Math.max(0.25, viewState.zoom * step));
    const [afterU, afterV] = canvasToUv(cx, cy, canvas.width, canvas.height, viewState);
    viewState.panU += beforeU - afterU;
    viewState.panV += beforeV - afterV;
    redraw();
  });

  canvas.addEventListener('pointerdown', event => {
    const [cx, cy] = canvasCoords(event);
    const isPan = event.button === 1 || event.button === 2 || Boolean(event.altKey);
    if (isPan) {
      dragState = { startX: cx, startY: cy, panU: viewState.panU, panV: viewState.panV };
      return;
    }
    const [u, v] = canvasToUv(cx, cy, canvas.width, canvas.height, viewState);
    const hit = pickUvIslandAtPoint(currentAnalysis, u, v);
    if (event.shiftKey) {
      if (hit >= 0) {
        if (selectedIslands.has(hit)) selectedIslands.delete(hit);
        else selectedIslands.add(hit);
      }
    } else {
      selectedIslands.clear();
      if (hit >= 0) selectedIslands.add(hit);
    }
    if (hit >= 0 && selectedIslands.has(hit)) activeIsland = hit;
    else if (!selectedIslands.has(activeIsland)) activeIsland = [...selectedIslands].pop() ?? -1;
    updateBadges();
    redraw();
  });

  canvas.addEventListener('pointermove', event => {
    if (!dragState) return;
    const [cx, cy] = canvasCoords(event);
    const margin = 16;
    const scale = Math.max(24, Math.min(canvas.width, canvas.height) - margin * 2) * viewState.zoom;
    viewState.panU = dragState.panU - (cx - dragState.startX) / scale;
    viewState.panV = dragState.panV + (cy - dragState.startY) / scale;
    redraw();
  });

  canvas.addEventListener('pointerup', () => { dragState = null; });
  canvas.addEventListener('pointerleave', () => { dragState = null; });

  function movableSelection() {
    const source = selectedIslands.size > 0 ? [...selectedIslands] : currentAnalysis.islands.map(island => island.id);
    return new Set(source.filter(index => !pinnedIslands.has(index)));
  }

  function runPinAction(actionId, label) {
    if (!currentTarget || !currentAnalysis.hasUvs) {
      announce('Select a mesh with UVs first.');
      return;
    }
    if (selectedIslands.size === 0) {
      announce('Select one or more islands first.');
      return;
    }
    try {
      const properties = propertiesWithPins(currentNodeProperties, currentAnalysis.islands, selectedIslands, actionId === 'pin');
      controller.applyImportOperations(
        [{ type: 'set-node', id: currentTarget.nodeId, properties }],
        { detail: { kind: 'look' } },
      );
      announce(`Applied ${label}`);
      sync();
    } catch (error) {
      announce(error.message);
    }
  }

  function runUvAction(actionId, label) {
    if (!currentTarget) {
      announce('Select a mesh or shape first.');
      return;
    }
    const needsExistingUvs = ['pack', 'normalize_density', 'flip_u', 'flip_v', 'rotate_90', 'stitch'].includes(actionId);
    if (needsExistingUvs && !currentAnalysis.hasUvs) {
      announce('Mesh has no UVs yet. Run Smart Box or Angle Unwrap first.');
      return;
    }
    if (actionId === 'stitch') {
      const plan = findStitchableSeamEdges(currentMesh, currentAnalysis, selectedIslands, pinnedIslands);
      if (plan.edges.length === 0) {
        announce(plan.reason);
        return;
      }
      try {
        const recipe = controller.exportRecipe();
        const own = planOwnMesh(recipe, currentTarget.nodeId);
        const edits = buildUvStitchEdits(currentMesh, currentAnalysis, selectedIslands, pinnedIslands);
        controller.applyImportOperations(
          [...own.operations, { type: 'edit-mesh', geometry: own.geometryId, edits }],
          { detail: { kind: 'topology', nodeId: currentTarget.nodeId } },
        );
        announce(plan.blockedByPin.length > 0 ? `Applied ${label} (kept pinned islands untouched)` : `Applied ${label}`);
        sync();
      } catch (error) {
        announce(error.message);
      }
      return;
    }
    const movesWholeMesh = ['pack', 'normalize_density'].includes(actionId) || UV_UNWRAP_ACTIONS.some(action => action.id === actionId);
    if (pinnedIslands.size > 0 && movesWholeMesh) {
      announce('Pinned islands stay put, and this action lays out every island again. Unpin them first.');
      return;
    }
    const movable = movableSelection();
    if (UV_ISLAND_ACTIONS.some(action => action.id === actionId) && pinnedIslands.size > 0 && movable.size === 0) {
      announce('Every island in the selection is pinned. Unpin one first.');
      return;
    }
    try {
      const recipe = controller.exportRecipe();
      const own = planOwnMesh(recipe, currentTarget.nodeId);
      const edits = buildUvActionEdits(actionId, currentAnalysis, movable, pinnedIslands);
      controller.applyImportOperations(
        [...own.operations, { type: 'edit-mesh', geometry: own.geometryId, edits }],
        { detail: { kind: 'topology', nodeId: currentTarget.nodeId } },
      );
      announce(`Applied ${label}`);
      sync();
    } catch (error) {
      announce(error.message);
    }
  }

  const unwrapSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-uv-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-uv-title' }, createIcon(documentReference, 'modifierUvProject'), createElement(documentReference, 'span', { textContent: 'Unwrap & Projection' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-uv-actions' },
      ...UV_UNWRAP_ACTIONS.map(action => {
        const button = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-uv-action',
          textContent: action.label,
          title: action.title,
          dataset: { uvAction: action.id },
        });
        button.addEventListener('click', () => runUvAction(action.id, action.label));
        return button;
      }),
    ),
  );

  const islandSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-uv-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-uv-title' }, createIcon(documentReference, 'grid'), createElement(documentReference, 'span', { textContent: 'Island Tools' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-uv-actions' },
      ...UV_ISLAND_ACTIONS.map(action => {
        const button = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-uv-action',
          textContent: action.label,
          title: action.title,
          dataset: { uvAction: action.id },
        });
        button.addEventListener('click', () => runUvAction(action.id, action.label));
        return button;
      }),
    ),
  );

  const editSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-uv-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-uv-title' }, createIcon(documentReference, 'link'), createElement(documentReference, 'span', { textContent: 'UV Edit' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-uv-actions' },
      ...UV_EDIT_ACTIONS.map(action => {
        const button = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-uv-action',
          textContent: action.label,
          title: action.title,
          dataset: { uvAction: action.id },
        });
        button.addEventListener('click', () => runUvAction(action.id, action.label));
        return button;
      }),
    ),
  );

  const pinSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-uv-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-uv-title' }, createIcon(documentReference, 'grid'), createElement(documentReference, 'span', { textContent: 'Pins' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-uv-actions' },
      ...UV_PIN_ACTIONS.map(action => {
        const button = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-uv-action',
          textContent: action.label,
          title: action.title,
          dataset: { uvAction: action.id },
        });
        button.addEventListener('click', () => runPinAction(action.id, action.label));
        return button;
      }),
    ),
  );

  function askUvAi(rawPrompt) {
    const prompt = String(rawPrompt ?? '').trim();
    if (!prompt) return;
    const nodeLabel = currentTarget?.label ?? 'Scene';
    const selectedText = selectedIslands.size > 0 ? [...selectedIslands].join(', ') : 'all';
    const contextSummary = `Node: ${nodeLabel} (${currentTarget?.nodeId ?? 'none'}), Islands: ${currentAnalysis.islandCount}, Coverage: ${currentAnalysis.coveragePercent}%, Stretch: ${currentAnalysis.stretchScore}, Overlaps: ${currentAnalysis.overlapCount}, Seams: ${currentAnalysis.seamCount}, Selected islands: ${selectedText}`;
    const ask = resolveAgentAsk();
    if (typeof ask === 'function') {
      const items = currentTarget ? [{ kind: 'node', id: currentTarget.nodeId, label: nodeLabel }] : [];
      ask({ prompt: `${prompt}\n\n[UV Context] ${contextSummary}`, items });
      announce(`Sent UV request to agent: ${prompt}`);
      return;
    }
    announce(`AI UV Assist: ${prompt} (${contextSummary})`);
  }

  const aiInput = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-uv-ai-input',
    placeholder: 'Ask AI to fix seams, pack, or align UVs...',
    attributes: { 'aria-label': 'AI UV Assist prompt' },
  });
  const aiSendButton = createElement(
    documentReference,
    'button',
    { type: 'submit', className: 'crucible-studio-uv-action', attributes: { 'aria-label': 'Send UV prompt' } },
    createIcon(documentReference, 'send'),
  );
  const aiForm = createElement(documentReference, 'form', { className: 'crucible-studio-uv-ai-form' }, aiInput, aiSendButton);
  aiForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!aiInput.value.trim()) return;
    askUvAi(aiInput.value);
    aiInput.value = '';
  });

  const aiSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-uv-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-uv-title' }, createIcon(documentReference, 'agent'), createElement(documentReference, 'span', { textContent: 'AI UV Assist' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-uv-ai-presets' },
      ...UV_AI_PRESETS.map(preset => {
        const button = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-uv-preset',
          textContent: preset,
          dataset: { uvPreset: preset },
        });
        button.addEventListener('click', () => askUvAi(preset));
        return button;
      }),
    ),
    aiForm,
  );

  body.append(canvasHead, canvasWrap, statsRow, badgesRow, stretchLegend);
  const container = createElement(documentReference, 'div', { className: 'crucible-studio-uv-sections' }, body, unwrapSection, islandSection, editSection, pinSection, aiSection);
  element.append(emptyMessage, container);

  function sync() {
    const nodeId = controller.selectedNodeId;
    const recipe = controller.exportRecipe();
    const node = nodeId ? recipe.nodes.find(candidate => candidate.id === nodeId) : null;
    const spec = node?.geometry ? recipe.geometries?.find(candidate => candidate.id === node.geometry) : null;
    if (!node || !spec) {
      currentTarget = null;
      currentAnalysis = analyzeUvLayout(null);
      currentStretchReport = null;
      selectedIslands.clear();
      activeIsland = -1;
      pinnedIslands = new Set();
      currentMesh = null;
      currentNodeProperties = null;
      emptyMessage.hidden = false;
      container.hidden = true;
      return;
    }
    const previousNode = currentTarget?.nodeId;
    currentTarget = { nodeId: node.id, label: node.label || node.id, geometryId: spec.id };
    if (previousNode !== currentTarget.nodeId) {
      selectedIslands.clear();
      activeIsland = -1;
    }
    currentNodeProperties = node.properties ?? null;

    const part = controller.scene?.parts?.find(candidate => candidate.name === nodeId) ?? null;
    const mesh = part?.geometry ? polygonMeshOf(part.geometry) : null;
    currentMesh = mesh;
    currentAnalysis = analyzeUvLayout(mesh);
    pinnedIslands = pinnedIslandIndices(currentAnalysis.islands, parsePinnedFaces(currentNodeProperties));
    if (activeIsland >= currentAnalysis.islandCount) activeIsland = -1;
    for (const islandIndex of [...selectedIslands]) {
      if (islandIndex >= currentAnalysis.islandCount) selectedIslands.delete(islandIndex);
    }

    refreshStretchReport();
    emptyMessage.hidden = true;
    container.hidden = false;
    body.hidden = false;
    updateBadges();
    redraw();
  }

  return {
    element,
    sync,
    getAnalysis: () => currentAnalysis,
    getSelectedIslands: () => new Set(selectedIslands),
    getPinnedIslands: () => new Set(pinnedIslands),
    getStretchReport: () => currentStretchReport,
    getToggles: () => ({ ...toggles }),
    dispose: () => {
      disposed = true;
      resizeObserver?.disconnect();
    },
  };
}
