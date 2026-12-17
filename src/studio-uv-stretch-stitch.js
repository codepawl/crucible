// Pure UV stretch summarization, heatmap styling, and pinned-aware UV seam stitch planning helpers
// used by the Studio UV Editor (`src/studio-uv-editor.js`).
import { MAX_SELECTED_ELEMENTS } from './mesh-operations.js';
import { edgeCornerTable, UnionFind } from './mesh-topology.js';

const SAME_STITCH_UV_EPSILON = 1e-6;
const MIN_UV_EDGE_LENGTH_SQUARED = 1e-24;
const STRETCH_LOW_RGB = [56, 189, 120];
const STRETCH_MID_RGB = [240, 192, 48];
const STRETCH_HIGH_RGB = [224, 68, 68];
const STRETCH_FLIPPED_RGB = [224, 48, 64];

/** Builds per-corner `nextCorner` and `faceOfCorner` lookup tables for polygon faces. */
export function buildCornerTopology(mesh) {
  const nextCorner = new Int32Array(mesh.cornerCount);
  const faceOfCorner = new Uint32Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner += 1) {
      faceOfCorner[corner] = face;
      nextCorner[corner] = corner + 1 < end ? corner + 1 : start;
    }
  }
  return { nextCorner, faceOfCorner };
}

/** Returns true when two mesh corners lie at the same UV point within `epsilon`. */
export function sameUvCoordinate(uvData, cornerA, cornerB, epsilon = 1e-5) {
  return Math.abs(uvData[cornerA * 2] - uvData[cornerB * 2]) <= epsilon
    && Math.abs(uvData[cornerA * 2 + 1] - uvData[cornerB * 2 + 1]) <= epsilon;
}

function interpolateRgb(first, second, factor) {
  return [
    Math.round(first[0] + (second[0] - first[0]) * factor),
    Math.round(first[1] + (second[1] - first[1]) * factor),
    Math.round(first[2] + (second[2] - first[2]) * factor),
  ];
}

/** Summarizes per-face UV stretch metrics (`uvStretch`) for display and heatmap coloring. */
export function summarizeUvStretch(mesh, computeStretch) {
  if (!mesh?.attributes?.corner?.uv?.data || mesh.faceCount === 0 || typeof computeStretch !== 'function') {
    return null;
  }
  const { areaStretch, angleStretch, flipped, energy } = computeStretch(mesh);
  let flippedCount = 0;
  let collapsedCount = 0;
  let maxAreaStretch = 1;
  let maxAngleStretch = 1;
  for (let face = 0; face < mesh.faceCount; face += 1) {
    if (flipped[face]) flippedCount += 1;
    const area = areaStretch[face];
    const angle = angleStretch[face];
    if (!Number.isFinite(area) || area <= 0 || !Number.isFinite(angle)) {
      collapsedCount += 1;
      continue;
    }
    const areaRatio = Math.max(area, 1 / area);
    if (areaRatio > maxAreaStretch) maxAreaStretch = areaRatio;
    if (angle > maxAngleStretch) maxAngleStretch = angle;
  }
  return {
    areaStretch,
    angleStretch,
    flipped,
    energy,
    flippedCount,
    collapsedCount,
    maxAreaStretch,
    maxAngleStretch,
  };
}

/** Returns normalized stretch distortion in [0, 1] for `face` (0 = undistorted, 1 = high stretch, zero area, or flipped). */
export function stretchSeverityForFace(stretchReport, face) {
  if (!stretchReport || face < 0 || face >= stretchReport.areaStretch.length) return 0;
  if (stretchReport.flipped[face]) return 1;
  const area = stretchReport.areaStretch[face];
  const angle = stretchReport.angleStretch[face];
  if (!Number.isFinite(area) || area <= 0 || !Number.isFinite(angle)) return 1;
  const areaRatio = Math.max(area, 1 / area);
  const angleRatio = Math.max(1, angle);
  const distortion = Math.max(areaRatio, angleRatio);
  return Math.min(1, Math.max(0, Math.log2(distortion) / 2));
}

/** Computes canvas fill and stroke colors for one face in the UV stretch heatmap. */
export function stretchColorForFace(stretchReport, face, selected = false) {
  if (!stretchReport || face < 0 || face >= stretchReport.areaStretch.length) return null;
  const isFlipped = Boolean(stretchReport.flipped[face]);
  const severity = stretchSeverityForFace(stretchReport, face);
  if (isFlipped) {
    const alpha = selected ? 0.78 : 0.62;
    return {
      fillStyle: `rgba(${STRETCH_FLIPPED_RGB[0]}, ${STRETCH_FLIPPED_RGB[1]}, ${STRETCH_FLIPPED_RGB[2]}, ${alpha})`,
      strokeStyle: `rgba(${STRETCH_FLIPPED_RGB[0]}, ${STRETCH_FLIPPED_RGB[1]}, ${STRETCH_FLIPPED_RGB[2]}, 0.95)`,
      severity: 1,
      flipped: true,
    };
  }
  const rgb = severity <= 0.5
    ? interpolateRgb(STRETCH_LOW_RGB, STRETCH_MID_RGB, severity * 2)
    : interpolateRgb(STRETCH_MID_RGB, STRETCH_HIGH_RGB, (severity - 0.5) * 2);
  const alpha = selected ? 0.72 : 0.52;
  return {
    fillStyle: `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`,
    strokeStyle: `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.9)`,
    severity,
    flipped: false,
  };
}

/**
 * Finds stitchable UV seam edges between separate islands for the selected islands (or all islands when none
 * are selected), blocking any edge that would move or merge a pinned island.
 */
export function findStitchableSeamEdges(mesh, analysis, selectedIslands = new Set(), pinnedIslands = new Set()) {
  const uvData = mesh?.attributes?.corner?.uv?.data;
  if (!mesh || !uvData || uvData.length < mesh.cornerCount * 2 || mesh.faceCount === 0 || !analysis?.hasUvs) {
    return { edges: [], blockedByPin: [], reason: 'Mesh has no UVs yet. Run Smart Box or Angle Unwrap first.' };
  }
  const ripData = mesh.attributes.corner.uv_rip?.data ?? null;
  const ripAt = corner => (ripData ? ripData[corner] : 0);
  const { nextCorner, faceOfCorner } = buildCornerTopology(mesh);
  const analysisIslandOfFace = new Int32Array(mesh.faceCount).fill(-1);
  for (const island of analysis.islands) {
    for (const face of island.faces) analysisIslandOfFace[face] = island.id;
  }

  const table = edgeCornerTable(mesh);
  const uvGroups = new UnionFind(mesh.faceCount);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    const offsetStart = table.edgeOffsets[edge];
    if (table.edgeOffsets[edge + 1] - offsetStart !== 2) continue;
    const first = table.edgeCorners[offsetStart];
    const second = table.edgeCorners[offsetStart + 1];
    if (
      sameUvCoordinate(uvData, first, nextCorner[second], SAME_STITCH_UV_EPSILON)
      && sameUvCoordinate(uvData, nextCorner[first], second, SAME_STITCH_UV_EPSILON)
      && ripAt(first) === ripAt(nextCorner[second])
      && ripAt(nextCorner[first]) === ripAt(second)
    ) {
      uvGroups.union(faceOfCorner[first], faceOfCorner[second]);
    }
  }

  const uvIslandSizes = new Map();
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const root = uvGroups.find(face);
    uvIslandSizes.set(root, (uvIslandSizes.get(root) ?? 0) + 1);
  }
  const pinnedRoots = new Set();
  for (const islandIndex of pinnedIslands) {
    for (const face of analysis.islands[islandIndex]?.faces ?? []) {
      pinnedRoots.add(uvGroups.find(face));
    }
  }

  const uvEdgeLengthSquared = corner => {
    const next = nextCorner[corner];
    const deltaU = uvData[next * 2] - uvData[corner * 2];
    const deltaV = uvData[next * 2 + 1] - uvData[corner * 2 + 1];
    return deltaU * deltaU + deltaV * deltaV;
  };

  const candidateEdges = [];
  const unpinnedEdges = [];
  const blockedByPin = [];
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    const offsetStart = table.edgeOffsets[edge];
    if (table.edgeOffsets[edge + 1] - offsetStart !== 2) continue;
    const first = table.edgeCorners[offsetStart];
    const second = table.edgeCorners[offsetStart + 1];
    if (mesh.cornerVertices[first] === mesh.cornerVertices[second]) continue;
    const rootA = uvGroups.find(faceOfCorner[first]);
    const rootB = uvGroups.find(faceOfCorner[second]);
    if (rootA === rootB) continue;
    const moveFirst = (uvIslandSizes.get(rootA) ?? 0) < (uvIslandSizes.get(rootB) ?? 0);
    const moving = moveFirst ? first : second;
    if (uvEdgeLengthSquared(moving) < MIN_UV_EDGE_LENGTH_SQUARED) continue;

    const analysisA = analysisIslandOfFace[faceOfCorner[first]];
    const analysisB = analysisIslandOfFace[faceOfCorner[second]];
    if (selectedIslands.size === 1) {
      if (!selectedIslands.has(analysisA) && !selectedIslands.has(analysisB)) continue;
    } else if (selectedIslands.size >= 2) {
      if (!selectedIslands.has(analysisA) || !selectedIslands.has(analysisB)) continue;
    }

    candidateEdges.push(edge);
    const touchesPinned = pinnedIslands.has(analysisA)
      || pinnedIslands.has(analysisB)
      || pinnedRoots.has(rootA)
      || pinnedRoots.has(rootB);
    if (touchesPinned) blockedByPin.push(edge);
    else unpinnedEdges.push(edge);
  }

  if (candidateEdges.length === 0) {
    const reason = selectedIslands.size >= 2
      ? 'Selected islands share no stitchable seam edge.'
      : 'No stitchable seam edges found between separate islands.';
    return { edges: [], blockedByPin: [], reason };
  }
  if (unpinnedEdges.length === 0) {
    return { edges: [], blockedByPin, reason: 'Pinned islands stay put. Unpin them before stitching.' };
  }
  return { edges: unpinnedEdges, blockedByPin, reason: null };
}

/** Builds the `uv_stitch` mesh edit array for the selected or all unpinned UV islands. */
export function buildUvStitchEdits(mesh, analysis, selectedIslands = new Set(), pinnedIslands = new Set()) {
  const plan = findStitchableSeamEdges(mesh, analysis, selectedIslands, pinnedIslands);
  if (plan.edges.length === 0) {
    throw new RangeError(plan.reason);
  }
  if (plan.edges.length <= MAX_SELECTED_ELEMENTS) {
    const pairs = plan.edges.map(edge => [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]]);
    return [{ op: 'uv_stitch', edges: { edges: pairs } }];
  }
  return [{ op: 'uv_stitch', edges: plan.edges }];
}
