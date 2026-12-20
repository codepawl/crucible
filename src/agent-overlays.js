import { mat4 } from 'gl-matrix';
import { printableLabel } from './agent-branches.js';
import { applyProjection } from './camera.js';
import { invalidField } from './field-error.js';
import { boundsForGeometry, mergeBounds } from './node-bounds.js';

// Pure-CPU occlusion-tested Set-of-Mark label extraction and Canvas 2D AI overlay painters.
// Keeps label projection, pixel-ID decoding, and overlay normalization free of DOM/WebGL imports.

export const OVERLAY_KINDS = Object.freeze(['grid', 'axes', 'penetration', 'floating']);
const AUTOMATIC_FLOOR_NAME = 'Automatic floor';
const NEAR_CLIP_W = 1e-4;
const MAXIMUM_OCCLUDERS = 4;
const DEFAULT_MAX_LABELS = 24;
const GRID_STEP_CHOICES = Object.freeze([1, 2, 5, 10, 20, 50]);

/** Normalize `overlays` into a deduplicated array of overlay names, or `[]` when disabled. */
export function normalizeOverlays(overlays) {
  if (overlays === undefined || overlays === null || overlays === false) {
    return [];
  }
  if (overlays === true) {
    return [...OVERLAY_KINDS];
  }
  if (!Array.isArray(overlays)) {
    throw invalidField('overlays', overlays, `a boolean or an array of ${OVERLAY_KINDS.join(', ')}`);
  }
  const unique = [];
  const seen = new Set();
  for (const kind of overlays) {
    if (typeof kind !== 'string' || !OVERLAY_KINDS.includes(kind)) {
      throw invalidField('overlays', kind, `one of ${OVERLAY_KINDS.join(', ')}`);
    }
    if (!seen.has(kind)) {
      seen.add(kind);
      unique.push(kind);
    }
  }
  return unique;
}

function resolveAssetNodeId(part, assetNodes, nonGroundIndex) {
  if (!Array.isArray(assetNodes) || assetNodes.length === 0) {
    return null;
  }
  const assetIds = new Set(assetNodes.map(node => node.id));
  if (typeof part.name === 'string' && assetIds.has(part.name)) {
    return part.name;
  }
  if (typeof part.sourceId === 'string') {
    const bySourceId = assetNodes.find(node => node.id === part.sourceId || node.sourceId === part.sourceId);
    if (bySourceId) return bySourceId.id;
  }
  if (typeof part.name === 'string') {
    const byName = assetNodes.find(node => node.name === part.name || node.label === part.name);
    if (byName) return byName.id;
  }
  return assetNodes[nonGroundIndex]?.id ?? null;
}

/**
 * Map 1-based objectId pass values (`idx + 1`) to scene node IDs, excluding `'Automatic floor'`
 * and mapping `createAsset` parts back to `mesh-${index}` inspectable node IDs.
 */
export function buildObjectIdLookup(objectParts = [], { groundPart = null, assetNodes = null } = {}) {
  const lookup = [null];
  let assetSlot = 0;
  for (const part of objectParts ?? []) {
    if (!part || part === groundPart || part.name === AUTOMATIC_FLOOR_NAME) {
      lookup.push(null);
      continue;
    }
    const assetId = resolveAssetNodeId(part, assetNodes, assetSlot);
    assetSlot++;
    if (assetId) {
      lookup.push(assetId);
    } else {
      lookup.push(part.group ?? part.name ?? null);
    }
  }
  return Object.freeze(lookup);
}

/** Resolve a 24-bit objectId pass integer back to its node ID, or `null` for background/floor. */
export function idToNodeId(objectId, lookup) {
  if (!Number.isInteger(objectId) || objectId <= 0 || !lookup) {
    return null;
  }
  if (Array.isArray(lookup)) {
    return lookup[objectId] ?? null;
  }
  if (lookup instanceof Map) {
    return lookup.get(objectId) ?? null;
  }
  return lookup[objectId] ?? null;
}

function readLookupValue(collection, key) {
  if (!collection || key === null || key === undefined) return undefined;
  if (collection instanceof Map) return collection.get(key);
  return collection[key];
}

function viewProjectionFrom(camera, width, height, viewProjection) {
  if (viewProjection) return viewProjection;
  if (!camera) return null;
  const view = mat4.lookAt(mat4.create(), camera.eye, camera.target, camera.up ?? [0, 1, 0]);
  const projection = applyProjection(mat4.create(), camera, width / height);
  return mat4.multiply(mat4.create(), projection, view);
}

function projectPoint(viewProjection, point, width, height) {
  const [x, y, z] = point;
  const clipX = viewProjection[0] * x + viewProjection[4] * y + viewProjection[8] * z + viewProjection[12];
  const clipY = viewProjection[1] * x + viewProjection[5] * y + viewProjection[9] * z + viewProjection[13];
  const clipW = viewProjection[3] * x + viewProjection[7] * y + viewProjection[11] * z + viewProjection[15];
  if (!(clipW > NEAR_CLIP_W)) return null;
  const ndcX = clipX / clipW;
  const ndcY = clipY / clipW;
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    ndcX,
    ndcY,
    clipW,
  };
}

function decodeObjectIdAtScreen(objectIdPixels, width, height, screenX, screenY, lookup) {
  if (screenX < 0 || screenX >= width || screenY < 0 || screenY >= height) {
    return null;
  }
  const glRow = height - 1 - screenY;
  const offset = (glRow * width + screenX) * 4;
  const objectId = objectIdPixels[offset]
    + objectIdPixels[offset + 1] * 256
    + objectIdPixels[offset + 2] * 65536;
  return idToNodeId(objectId, lookup);
}

// Only look left and down. Those pixels have already been counted in the bottom-up buffer.
function recordSharedEdge(statsByNode, nodeId, adjacent) {
  if (!adjacent || adjacent === nodeId) return;
  const other = statsByNode.get(adjacent);
  if (!other?.touching) return;
  statsByNode.get(nodeId).touching.add(adjacent);
  other.touching.add(nodeId);
}

// An edge shared in this view need not be a collision in world space.
function scanObjectIdBuffer(objectIdPixels, width, height, lookup, watched) {
  const statsByNode = new Map();
  for (let glRow = 0; glRow < height; glRow++) {
    const screenY = height - 1 - glRow;
    const rowOffset = glRow * width * 4;
    for (let screenX = 0; screenX < width; screenX++) {
      const offset = rowOffset + screenX * 4;
      const objectId = objectIdPixels[offset]
        + objectIdPixels[offset + 1] * 256
        + objectIdPixels[offset + 2] * 65536;
      if (objectId === 0) continue;
      const nodeId = idToNodeId(objectId, lookup);
      if (!nodeId) continue;
      let stats = statsByNode.get(nodeId);
      if (!stats) {
        stats = {
          count: 0,
          sumX: 0,
          sumY: 0,
          minX: screenX,
          maxX: screenX,
          minY: screenY,
          maxY: screenY,
          firstX: screenX,
          firstY: screenY,
        };
        statsByNode.set(nodeId, stats);
      }
      if (watched?.has(nodeId)) {
        stats.touching ??= new Set();
        if (watched.size > 1) {
          recordSharedEdge(statsByNode, nodeId, decodeObjectIdAtScreen(objectIdPixels, width, height, screenX - 1, screenY, lookup));
          recordSharedEdge(statsByNode, nodeId, decodeObjectIdAtScreen(objectIdPixels, width, height, screenX, screenY + 1, lookup));
        }
      }
      stats.count++;
      stats.sumX += screenX;
      stats.sumY += screenY;
      if (screenX < stats.minX) stats.minX = screenX;
      if (screenX > stats.maxX) stats.maxX = screenX;
      if (screenY < stats.minY) stats.minY = screenY;
      if (screenY > stats.maxY) stats.maxY = screenY;
    }
  }
  return statsByNode;
}

function pickVisiblePixel(nodeId, stats, objectIdPixels, width, height, lookup) {
  const centroidX = Math.max(0, Math.min(width - 1, Math.round(stats.sumX / stats.count)));
  const centroidY = Math.max(0, Math.min(height - 1, Math.round(stats.sumY / stats.count)));
  if (decodeObjectIdAtScreen(objectIdPixels, width, height, centroidX, centroidY, lookup) === nodeId) {
    return { x: centroidX, y: centroidY };
  }
  let bestX = stats.firstX;
  let bestY = stats.firstY;
  let bestDistanceSquared = (bestX - centroidX) ** 2 + (bestY - centroidY) ** 2;
  const spanX = stats.maxX - stats.minX + 1;
  const spanY = stats.maxY - stats.minY + 1;
  const step = Math.max(1, Math.floor(Math.sqrt((spanX * spanY) / 4096)));
  for (let sy = stats.minY; sy <= stats.maxY; sy += step) {
    for (let sx = stats.minX; sx <= stats.maxX; sx += step) {
      if (decodeObjectIdAtScreen(objectIdPixels, width, height, sx, sy, lookup) !== nodeId) {
        continue;
      }
      const distanceSquared = (sx - centroidX) ** 2 + (sy - centroidY) ** 2;
      if (distanceSquared < bestDistanceSquared) {
        bestDistanceSquared = distanceSquared;
        bestX = sx;
        bestY = sy;
      }
    }
  }
  return { x: bestX, y: bestY };
}

function projectedBoundsRect(bounds, viewProjection, width, height) {
  if (!bounds?.min || !bounds?.max || !viewProjection) {
    return null;
  }
  const center = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const samplePoints = [center];
  for (let corner = 0; corner < 8; corner++) {
    samplePoints.push([
      corner & 1 ? bounds.max[0] : bounds.min[0],
      corner & 2 ? bounds.max[1] : bounds.min[1],
      corner & 4 ? bounds.max[2] : bounds.min[2],
    ]);
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let inFrontCount = 0;
  for (const point of samplePoints) {
    const projected = projectPoint(viewProjection, point, width, height);
    if (!projected) continue;
    inFrontCount++;
    minX = Math.min(minX, projected.x);
    maxX = Math.max(maxX, projected.x);
    minY = Math.min(minY, projected.y);
    maxY = Math.max(maxY, projected.y);
  }
  if (inFrontCount === 0 || maxX < 0 || minX >= width || maxY < 0 || minY >= height) {
    return null;
  }
  return {
    minX: Math.max(0, Math.floor(minX)),
    maxX: Math.min(width - 1, Math.ceil(maxX)),
    minY: Math.max(0, Math.floor(minY)),
    maxY: Math.min(height - 1, Math.ceil(maxY)),
  };
}

function sampleOccluders(nodeId, rect, objectIdPixels, width, height, lookup) {
  const counts = new Map();
  const spanX = rect.maxX - rect.minX + 1;
  const spanY = rect.maxY - rect.minY + 1;
  const step = Math.max(1, Math.floor(Math.sqrt((spanX * spanY) / 1600)));
  for (let sy = rect.minY; sy <= rect.maxY; sy += step) {
    for (let sx = rect.minX; sx <= rect.maxX; sx += step) {
      const hitNodeId = decodeObjectIdAtScreen(objectIdPixels, width, height, sx, sy, lookup);
      if (!hitNodeId || hitNodeId === nodeId) continue;
      counts.set(hitNodeId, (counts.get(hitNodeId) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((first, second) => second[1] - first[1] || first[0].localeCompare(second[0]))
    .slice(0, MAXIMUM_OCCLUDERS)
    .map(([occluderId]) => occluderId);
}

/**
 * Extract Set-of-Mark labels using the rendered `objectId` buffer for occlusion testing.
 * Visible nodes receive a badge coordinate guaranteed to lie on an actual pixel of that node;
 * hidden onscreen nodes report `occluded_by` sorted by covering pixels, and offscreen nodes report `offscreen: true`.
 */
export function collectVisibleLabels({
  nodes = [],
  objectIdPixels = null,
  idToNodeId: lookup = null,
  viewProjection = null,
  camera = null,
  width,
  height,
  materialTags = new Map(),
  meshInfo = new Map(),
  maxLabels = DEFAULT_MAX_LABELS,
  watched,
} = {}) {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    return [];
  }
  const matrix = viewProjectionFrom(camera, width, height, viewProjection);
  const pixelWidth = Math.floor(width);
  const pixelHeight = Math.floor(height);
  const hasPixelBuffer = Boolean(
    objectIdPixels
    && lookup
    && objectIdPixels.length >= pixelWidth * pixelHeight * 4,
  );
  const statsByNode = hasPixelBuffer ? scanObjectIdBuffer(objectIdPixels, pixelWidth, pixelHeight, lookup, watched) : null;

  const collected = [];
  for (const node of nodes ?? []) {
    if (!node || !node.id || node.id === AUTOMATIC_FLOOR_NAME) continue;
    const tag = readLookupValue(materialTags, node.material) ?? null;
    const mesh = readLookupValue(meshInfo, node.id) ?? readLookupValue(meshInfo, node.geometry);
    const baseEntry = {
      id: node.id,
      name: printableLabel(node.label ?? node.id),
      tag,
      faceTags: mesh?.faceTags ?? [],
      problems: mesh?.problems ?? [],
    };

    if (!hasPixelBuffer) {
      if (!node.bounds || !matrix) continue;
      const center = [
        (node.bounds.min[0] + node.bounds.max[0]) / 2,
        (node.bounds.min[1] + node.bounds.max[1]) / 2,
        (node.bounds.min[2] + node.bounds.max[2]) / 2,
      ];
      const projected = projectPoint(matrix, center, width, height);
      if (!projected || Math.abs(projected.ndcX) > 1 || Math.abs(projected.ndcY) > 1) {
        collected.push({ ...baseEntry, x: null, y: null, visible: false, offscreen: true, visiblePixels: 0, occluded_by: [] });
        continue;
      }
      collected.push({
        ...baseEntry,
        x: Math.round(projected.x),
        y: Math.round(projected.y),
        visible: true,
        offscreen: false,
        visiblePixels: 0,
        occluded_by: [],
      });
      continue;
    }

    const stats = statsByNode.get(node.id);
    if (stats && stats.count > 0) {
      const point = pickVisiblePixel(node.id, stats, objectIdPixels, pixelWidth, pixelHeight, lookup);
      collected.push({
        ...baseEntry,
        x: point.x,
        y: point.y,
        visible: true,
        offscreen: false,
        visiblePixels: stats.count,
        ...(stats.touching ? {
          touching: [...stats.touching],
          touchesFrame: stats.minX === 0 || stats.minY === 0 || stats.maxX === pixelWidth - 1 || stats.maxY === pixelHeight - 1,
        } : {}),
        occluded_by: [],
      });
      continue;
    }

    const rect = projectedBoundsRect(node.bounds, matrix, pixelWidth, pixelHeight);
    if (!rect) {
      collected.push({ ...baseEntry, x: null, y: null, visible: false, offscreen: true, visiblePixels: 0, occluded_by: [] });
      continue;
    }
    const occludedBy = sampleOccluders(node.id, rect, objectIdPixels, pixelWidth, pixelHeight, lookup);
    collected.push({
      ...baseEntry,
      x: null,
      y: null,
      visible: false,
      offscreen: false,
      visiblePixels: 0,
      occluded_by: occludedBy,
    });
  }

  if (collected.length <= maxLabels) {
    return collected;
  }
  const prioritized = [
    ...collected.filter(entry => entry.visible),
    ...collected.filter(entry => !entry.visible && !entry.offscreen),
    ...collected.filter(entry => entry.offscreen),
  ];
  return prioritized.slice(0, maxLabels);
}

/** Paint visible Set-of-Mark badges onto a 2D canvas context. Hidden/offscreen nodes are omitted. */
export function paintLabels(context2d, labels = [], offsetX = 0, offsetY = 0) {
  if (!context2d || !Array.isArray(labels) || labels.length === 0) return;
  context2d.save?.();
  context2d.font = '11px sans-serif';
  context2d.textBaseline = 'middle';
  for (const label of labels) {
    if (label.visible === false || !Number.isFinite(label.x) || !Number.isFinite(label.y)) {
      continue;
    }
    const text = [
      label.name ?? label.id,
      label.tag === 'surface' ? null : label.tag,
      ...(label.problems?.length ? [`! ${label.problems.join(',')}`] : []),
    ].filter(Boolean).join(' ');
    const x = offsetX + label.x;
    const y = offsetY + label.y;
    context2d.fillStyle = label.problems?.length ? '#ff8a65' : '#ffe082';
    context2d.fillRect(x - 2, y - 2, 4, 4);
    context2d.lineWidth = 3;
    context2d.strokeStyle = 'rgba(16,20,22,0.85)';
    context2d.strokeText(text, x + 5, y);
    context2d.fillText(text, x + 5, y);
  }
  context2d.restore?.();
}

function projectClipSegment(viewProjection, pointA, pointB, width, height, offsetX, offsetY) {
  const clipA = [
    viewProjection[0] * pointA[0] + viewProjection[4] * pointA[1] + viewProjection[8] * pointA[2] + viewProjection[12],
    viewProjection[1] * pointA[0] + viewProjection[5] * pointA[1] + viewProjection[9] * pointA[2] + viewProjection[13],
    viewProjection[2] * pointA[0] + viewProjection[6] * pointA[1] + viewProjection[10] * pointA[2] + viewProjection[14],
    viewProjection[3] * pointA[0] + viewProjection[7] * pointA[1] + viewProjection[11] * pointA[2] + viewProjection[15],
  ];
  const clipB = [
    viewProjection[0] * pointB[0] + viewProjection[4] * pointB[1] + viewProjection[8] * pointB[2] + viewProjection[12],
    viewProjection[1] * pointB[0] + viewProjection[5] * pointB[1] + viewProjection[9] * pointB[2] + viewProjection[13],
    viewProjection[2] * pointB[0] + viewProjection[6] * pointB[1] + viewProjection[10] * pointB[2] + viewProjection[14],
    viewProjection[3] * pointB[0] + viewProjection[7] * pointB[1] + viewProjection[11] * pointB[2] + viewProjection[15],
  ];
  if (clipA[3] < NEAR_CLIP_W && clipB[3] < NEAR_CLIP_W) {
    return null;
  }
  if (clipA[3] < NEAR_CLIP_W) {
    const blend = (NEAR_CLIP_W - clipA[3]) / (clipB[3] - clipA[3]);
    for (let axis = 0; axis < 4; axis++) {
      clipA[axis] += (clipB[axis] - clipA[axis]) * blend;
    }
  } else if (clipB[3] < NEAR_CLIP_W) {
    const blend = (NEAR_CLIP_W - clipB[3]) / (clipA[3] - clipB[3]);
    for (let axis = 0; axis < 4; axis++) {
      clipB[axis] += (clipA[axis] - clipB[axis]) * blend;
    }
  }
  const ax = offsetX + ((clipA[0] / clipA[3]) * 0.5 + 0.5) * width;
  const ay = offsetY + (0.5 - (clipA[1] / clipA[3]) * 0.5) * height;
  const bx = offsetX + ((clipB[0] / clipB[3]) * 0.5 + 0.5) * width;
  const by = offsetY + (0.5 - (clipB[1] / clipB[3]) * 0.5) * height;
  if (![ax, ay, bx, by].every(Number.isFinite)) return null;
  return { ax, ay, bx, by };
}

function buildNodeBoundsMap(nodes, parts) {
  const boundsByNode = new Map();
  for (const node of nodes ?? []) {
    if (node?.id && node.bounds?.min && node.bounds?.max) {
      boundsByNode.set(node.id, node.bounds);
    }
  }
  for (const part of parts ?? []) {
    if (!part || part.name === AUTOMATIC_FLOOR_NAME || !part.geometry?.positions?.length || !part.matrix) {
      continue;
    }
    const owner = part.group ?? part.name;
    if (!owner) continue;
    const partBounds = boundsForGeometry(part.geometry, part.matrix);
    boundsByNode.set(owner, mergeBounds(boundsByNode.get(owner), partBounds));
    if (part.name && part.name !== owner) {
      boundsByNode.set(part.name, mergeBounds(boundsByNode.get(part.name), partBounds));
    }
  }
  return boundsByNode;
}

function inferGroundY(boundsByNode, nodes, parts) {
  let sceneBounds = null;
  for (const bounds of boundsByNode.values()) {
    sceneBounds = mergeBounds(sceneBounds, bounds);
  }
  if (!sceneBounds) return 0;
  const sceneSpanX = sceneBounds.max[0] - sceneBounds.min[0];
  const sceneSpanZ = sceneBounds.max[2] - sceneBounds.min[2];
  for (const bounds of boundsByNode.values()) {
    const spanX = bounds.max[0] - bounds.min[0];
    const spanZ = bounds.max[2] - bounds.min[2];
    const spanY = bounds.max[1] - bounds.min[1];
    if (
      boundsByNode.size > 1
      && spanX >= 0.85 * sceneSpanX
      && spanZ >= 0.85 * sceneSpanZ
      && spanY <= 0.25 * Math.max(spanX, spanZ)
      && bounds.min[1] <= sceneBounds.min[1] + 0.05
    ) {
      return bounds.max[1];
    }
  }
  if ((nodes?.length ?? 0) === 0 && (parts?.length ?? 0) === 0) {
    return 0;
  }
  return sceneBounds.min[1];
}

function clipSegmentToViewport(segment, width, height) {
  const minX = 12;
  const maxX = width - 22;
  const minY = 10;
  const maxY = height - 10;
  if (maxX <= minX || maxY <= minY) return null;
  let t0 = 0;
  let t1 = 1;
  const deltaX = segment.bx - segment.ax;
  const deltaY = segment.by - segment.ay;
  const checks = [
    [-deltaX, segment.ax - minX],
    [deltaX, maxX - segment.ax],
    [-deltaY, segment.ay - minY],
    [deltaY, maxY - segment.ay],
  ];
  for (const [divisor, numerator] of checks) {
    if (Math.abs(divisor) < 1e-9) {
      if (numerator < 0) return null;
    } else {
      const ratio = numerator / divisor;
      if (divisor < 0) {
        if (ratio > t1) return null;
        if (ratio > t0) t0 = ratio;
      } else {
        if (ratio < t0) return null;
        if (ratio < t1) t1 = ratio;
      }
    }
  }
  return {
    ax: segment.ax + deltaX * t0,
    ay: segment.ay + deltaY * t0,
    bx: segment.ax + deltaX * t1,
    by: segment.ay + deltaY * t1,
  };
}

function drawGridOverlay(context2d, { viewProjection, camera, width, height, offsetX, offsetY, boundsByNode, nodes, parts }) {
  if (!viewProjection) return;
  const groundY = inferGroundY(boundsByNode, nodes, parts);
  let sceneBounds = null;
  for (const bounds of boundsByNode.values()) {
    sceneBounds = mergeBounds(sceneBounds, bounds);
  }
  const target = camera?.target ?? [0, groundY, 0];
  const eye = camera?.eye ?? [4, 3, 4];
  const cameraDistance = Math.hypot(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]);
  const sceneExtent = sceneBounds
    ? Math.max(sceneBounds.max[0] - sceneBounds.min[0], sceneBounds.max[2] - sceneBounds.min[2])
    : 8;
  const halfSpan = Math.min(200, Math.max(4, Math.ceil(Math.max(cameraDistance * 0.85, sceneExtent * 0.6))));
  const majorStep = halfSpan <= 16
    ? 1
    : GRID_STEP_CHOICES.find(step => (halfSpan * 2) / step <= 24) ?? 50;
  const minorStep = halfSpan <= 16 ? 0.5 : null;

  const centerX = Math.round(target[0] / majorStep) * majorStep;
  const centerZ = Math.round(target[2] / majorStep) * majorStep;
  const minX = centerX - halfSpan;
  const maxX = centerX + halfSpan;
  const minZ = centerZ - halfSpan;
  const maxZ = centerZ + halfSpan;

  const strokeLine = (pointA, pointB) => {
    const segment = projectClipSegment(viewProjection, pointA, pointB, width, height, offsetX, offsetY);
    if (!segment) return null;
    context2d.beginPath();
    context2d.moveTo(segment.ax, segment.ay);
    context2d.lineTo(segment.bx, segment.by);
    context2d.stroke();
    return segment;
  };

  if (minorStep !== null) {
    context2d.strokeStyle = 'rgba(255,255,255,0.10)';
    context2d.lineWidth = 1;
    for (let x = minX; x <= maxX + 1e-6; x += minorStep) {
      if (Math.abs(x / majorStep - Math.round(x / majorStep)) < 1e-4) continue;
      strokeLine([x, groundY, minZ], [x, groundY, maxZ]);
    }
    for (let z = minZ; z <= maxZ + 1e-6; z += minorStep) {
      if (Math.abs(z / majorStep - Math.round(z / majorStep)) < 1e-4) continue;
      strokeLine([minX, groundY, z], [maxX, groundY, z]);
    }
  }

  context2d.font = '10px sans-serif';
  context2d.textBaseline = 'middle';
  let lastLabelX = -Infinity;
  for (let x = minX; x <= maxX + 1e-6; x += majorStep) {
    const isOrigin = Math.abs(x) < 1e-6;
    context2d.strokeStyle = isOrigin ? 'rgba(255,255,255,0.38)' : 'rgba(255,255,255,0.24)';
    context2d.lineWidth = isOrigin ? 1.5 : 1;
    const rawSegment = strokeLine([x, groundY, minZ], [x, groundY, maxZ]);
    if (!rawSegment) continue;
    const clipped = clipSegmentToViewport(
      { ax: rawSegment.ax - offsetX, ay: rawSegment.ay - offsetY, bx: rawSegment.bx - offsetX, by: rawSegment.by - offsetY },
      width,
      height,
    );
    if (!clipped) continue;
    const anchorX = clipped.ay >= clipped.by ? clipped.ax : clipped.bx;
    const anchorY = clipped.ay >= clipped.by ? clipped.ay : clipped.by;
    if (Math.abs(anchorX - lastLabelX) >= 28) {
      lastLabelX = anchorX;
      const label = `${Math.round(x)}m`;
      context2d.lineWidth = 2.5;
      context2d.strokeStyle = 'rgba(16,20,22,0.85)';
      context2d.strokeText(label, offsetX + anchorX, offsetY + anchorY);
      context2d.fillStyle = 'rgba(235,240,245,0.85)';
      context2d.fillText(label, offsetX + anchorX, offsetY + anchorY);
    }
  }

  let lastLabelY = -Infinity;
  for (let z = minZ; z <= maxZ + 1e-6; z += majorStep) {
    const isOrigin = Math.abs(z) < 1e-6;
    context2d.strokeStyle = isOrigin ? 'rgba(255,255,255,0.38)' : 'rgba(255,255,255,0.24)';
    context2d.lineWidth = isOrigin ? 1.5 : 1;
    const rawSegment = strokeLine([minX, groundY, z], [maxX, groundY, z]);
    if (!rawSegment) continue;
    const clipped = clipSegmentToViewport(
      { ax: rawSegment.ax - offsetX, ay: rawSegment.ay - offsetY, bx: rawSegment.bx - offsetX, by: rawSegment.by - offsetY },
      width,
      height,
    );
    if (!clipped) continue;
    const anchorX = clipped.ax <= clipped.bx ? clipped.ax : clipped.bx;
    const anchorY = clipped.ax <= clipped.bx ? clipped.ay : clipped.by;
    if (Math.abs(anchorY - lastLabelY) >= 18) {
      lastLabelY = anchorY;
      const label = `${Math.round(z)}m`;
      context2d.lineWidth = 2.5;
      context2d.strokeStyle = 'rgba(16,20,22,0.85)';
      context2d.strokeText(label, offsetX + anchorX, offsetY + anchorY);
      context2d.fillStyle = 'rgba(235,240,245,0.85)';
      context2d.fillText(label, offsetX + anchorX, offsetY + anchorY);
    }
  }
}

function drawArrowHead(context2d, tipX, tipY, fromX, fromY, color) {
  const deltaX = tipX - fromX;
  const deltaY = tipY - fromY;
  const length = Math.hypot(deltaX, deltaY);
  if (!(length > 2)) return;
  const ux = deltaX / length;
  const uy = deltaY / length;
  const headLength = 7;
  const halfWidth = 3.5;
  context2d.fillStyle = color;
  context2d.beginPath();
  context2d.moveTo(tipX, tipY);
  context2d.lineTo(tipX - ux * headLength - uy * halfWidth, tipY - uy * headLength + ux * halfWidth);
  context2d.lineTo(tipX - ux * headLength + uy * halfWidth, tipY - uy * headLength - ux * halfWidth);
  context2d.closePath();
  context2d.fill();
}

function drawAxesOverlay(context2d, { viewProjection, camera, width, height, offsetX, offsetY }) {
  if (!viewProjection) return;
  const triad = [
    { axis: [1, 0, 0], color: '#ef5350', text: 'X 1m' },
    { axis: [0, 1, 0], color: '#66bb6a', text: 'Y 1m' },
    { axis: [0, 0, 1], color: '#42a5f5', text: 'Z 1m' },
  ];
  const originScreen = projectPoint(viewProjection, [0, 0, 0], width, height);
  const originVisible = Boolean(
    originScreen
    && originScreen.x >= width * 0.05 && originScreen.x <= width * 0.95
    && originScreen.y >= height * 0.05 && originScreen.y <= height * 0.95,
  );

  context2d.font = '11px sans-serif';
  context2d.textBaseline = 'middle';

  if (originVisible) {
    for (const entry of triad) {
      const segment = projectClipSegment(viewProjection, [0, 0, 0], entry.axis, width, height, offsetX, offsetY);
      if (!segment) continue;
      context2d.strokeStyle = entry.color;
      context2d.lineWidth = 2;
      context2d.beginPath();
      context2d.moveTo(segment.ax, segment.ay);
      context2d.lineTo(segment.bx, segment.by);
      context2d.stroke();
      drawArrowHead(context2d, segment.bx, segment.by, segment.ax, segment.ay, entry.color);
      context2d.lineWidth = 3;
      context2d.strokeStyle = 'rgba(16,20,22,0.85)';
      context2d.strokeText(entry.text, segment.bx + 4, segment.by);
      context2d.fillStyle = entry.color;
      context2d.fillText(entry.text, segment.bx + 4, segment.by);
    }
    return;
  }

  const eye = camera?.eye ?? [4, 3, 4];
  const target = camera?.target ?? [0, 0, 0];
  const view = mat4.lookAt(mat4.create(), eye, target, camera?.up ?? [0, 1, 0]);
  const anchorX = offsetX + 44;
  const anchorY = offsetY + height - 44;
  const radius = 28;
  for (const entry of triad) {
    const viewX = view[0] * entry.axis[0] + view[4] * entry.axis[1] + view[8] * entry.axis[2];
    const viewY = view[1] * entry.axis[0] + view[5] * entry.axis[1] + view[9] * entry.axis[2];
    const tipX = anchorX + viewX * radius;
    const tipY = anchorY - viewY * radius;
    context2d.strokeStyle = entry.color;
    context2d.lineWidth = 2;
    context2d.beginPath();
    context2d.moveTo(anchorX, anchorY);
    context2d.lineTo(tipX, tipY);
    context2d.stroke();
    drawArrowHead(context2d, tipX, tipY, anchorX, anchorY, entry.color);
    context2d.lineWidth = 3;
    context2d.strokeStyle = 'rgba(16,20,22,0.85)';
    context2d.strokeText(entry.text, tipX + 4, tipY);
    context2d.fillStyle = entry.color;
    context2d.fillText(entry.text, tipX + 4, tipY);
  }
}

function drawPenetrationOverlay(context2d, { viewProjection, width, height, offsetX, offsetY, boundsByNode, findings, objectIdPixels, lookup }) {
  if (!viewProjection || !Array.isArray(findings)) return 0;
  let count = 0;
  const pixelWidth = Math.floor(width);
  const pixelHeight = Math.floor(height);
  const hasPixelBuffer = Boolean(objectIdPixels && lookup && objectIdPixels.length >= pixelWidth * pixelHeight * 4);

  for (const finding of findings) {
    if (finding?.code !== 'PENETRATION') continue;
    const boundsA = boundsByNode.get(finding.node_id);
    const boundsB = boundsByNode.get(finding.peer_node_id);
    if (!boundsA || !boundsB) continue;
    const overlapMin = [
      Math.max(boundsA.min[0], boundsB.min[0]),
      Math.max(boundsA.min[1], boundsB.min[1]),
      Math.max(boundsA.min[2], boundsB.min[2]),
    ];
    const overlapMax = [
      Math.min(boundsA.max[0], boundsB.max[0]),
      Math.min(boundsA.max[1], boundsB.max[1]),
      Math.min(boundsA.max[2], boundsB.max[2]),
    ];
    if ([0, 1, 2].some(axis => overlapMin[axis] > overlapMax[axis])) {
      continue;
    }
    const rect = projectedBoundsRect({ min: overlapMin, max: overlapMax }, viewProjection, pixelWidth, pixelHeight);
    if (!rect) continue;

    if (hasPixelBuffer) {
      context2d.fillStyle = 'rgba(255, 23, 68, 0.35)';
      for (let sy = rect.minY; sy <= rect.maxY; sy++) {
        let spanStart = -1;
        for (let sx = rect.minX; sx <= rect.maxX; sx++) {
          const hitId = decodeObjectIdAtScreen(objectIdPixels, pixelWidth, pixelHeight, sx, sy, lookup);
          const matches = hitId === finding.node_id || hitId === finding.peer_node_id;
          if (matches && spanStart < 0) {
            spanStart = sx;
          } else if (!matches && spanStart >= 0) {
            context2d.fillRect(offsetX + spanStart, offsetY + sy, sx - spanStart, 1);
            spanStart = -1;
          }
        }
        if (spanStart >= 0) {
          context2d.fillRect(offsetX + spanStart, offsetY + sy, rect.maxX - spanStart + 1, 1);
        }
      }
    }

    const boxWidth = Math.max(4, rect.maxX - rect.minX);
    const boxHeight = Math.max(4, rect.maxY - rect.minY);
    context2d.setLineDash?.([5, 4]);
    context2d.strokeStyle = '#ff1744';
    context2d.lineWidth = 2;
    context2d.strokeRect(offsetX + rect.minX, offsetY + rect.minY, boxWidth, boxHeight);
    context2d.setLineDash?.([]);

    const depth = finding.measured?.depth_m ?? '?';
    const tagText = `PENETRATION ${depth}m (${finding.node_id} / ${finding.peer_node_id})`;
    context2d.font = '11px sans-serif';
    context2d.textBaseline = 'middle';
    const tagX = offsetX + rect.minX;
    const tagY = offsetY + Math.max(10, rect.minY - 10);
    context2d.lineWidth = 3;
    context2d.strokeStyle = 'rgba(16,20,22,0.9)';
    context2d.strokeText(tagText, tagX, tagY);
    context2d.fillStyle = '#ff1744';
    context2d.fillText(tagText, tagX, tagY);
    count++;
  }
  return count;
}

function drawFloatingOverlay(context2d, { viewProjection, width, height, offsetX, offsetY, boundsByNode, findings }) {
  if (!viewProjection || !Array.isArray(findings)) return 0;
  let count = 0;

  for (const finding of findings) {
    if (finding?.code !== 'FLOATING') continue;
    const bounds = boundsByNode.get(finding.node_id);
    if (!bounds) continue;
    const centerX = (bounds.min[0] + bounds.max[0]) / 2;
    const centerZ = (bounds.min[2] + bounds.max[2]) / 2;
    const topY = bounds.min[1];
    const gapMeters = finding.measured?.gap_m;
    const groundY = finding.measured?.ground_y;
    const bottomY = Number.isFinite(gapMeters) ? topY - gapMeters : groundY;
    if (!Number.isFinite(bottomY)) continue;

    const segment = projectClipSegment(
      viewProjection,
      [centerX, topY, centerZ],
      [centerX, bottomY, centerZ],
      width,
      height,
      offsetX,
      offsetY,
    );
    if (!segment) continue;

    context2d.setLineDash?.([5, 4]);
    context2d.strokeStyle = '#ffb300';
    context2d.lineWidth = 2;
    context2d.beginPath();
    context2d.moveTo(segment.ax, segment.ay);
    context2d.lineTo(segment.bx, segment.by);
    context2d.stroke();
    context2d.setLineDash?.([]);

    for (const [tickX, tickY] of [[segment.ax, segment.ay], [segment.bx, segment.by]]) {
      context2d.beginPath();
      context2d.moveTo(tickX - 6, tickY);
      context2d.lineTo(tickX + 6, tickY);
      context2d.stroke();
    }

    const displayGap = Number.isFinite(gapMeters) ? gapMeters : Math.round((topY - bottomY) * 10_000) / 10_000;
    const pillText = `${displayGap}m gap`;
    const midX = (segment.ax + segment.bx) / 2 + 8;
    const midY = (segment.ay + segment.by) / 2;
    context2d.font = '11px sans-serif';
    context2d.textBaseline = 'middle';
    const textWidth = context2d.measureText ? context2d.measureText(pillText).width : pillText.length * 6.5;
    context2d.fillStyle = 'rgba(16,20,22,0.85)';
    context2d.fillRect(midX - 4, midY - 9, textWidth + 8, 18);
    context2d.fillStyle = '#ffb300';
    context2d.fillText(pillText, midX, midY);
    count++;
  }
  return count;
}

/**
 * Paint requested diagnostic/spatial AI overlays onto a 2D canvas context.
 * Supports `grid`, `axes`, `penetration`, and `floating`.
 */
export function paintOverlays(context2d, {
  overlays,
  width,
  height,
  offsetX = 0,
  offsetY = 0,
  camera = null,
  viewProjection = null,
  nodes = [],
  parts = [],
  findings = [],
  objectIdPixels = null,
  idToNodeId: lookup = null,
} = {}) {
  const active = normalizeOverlays(overlays);
  if (!context2d || active.length === 0 || !Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    return { drawn: [], counts: { penetration: 0, floating: 0 } };
  }
  const matrix = viewProjectionFrom(camera, width, height, viewProjection);
  const boundsByNode = buildNodeBoundsMap(nodes, parts);

  context2d.save?.();
  if (typeof context2d.clip === 'function' && typeof context2d.rect === 'function') {
    context2d.beginPath();
    context2d.rect(offsetX, offsetY, width, height);
    context2d.clip();
  }

  let penetrationCount = 0;
  let floatingCount = 0;
  try {
    if (active.includes('grid')) {
      drawGridOverlay(context2d, { viewProjection: matrix, camera, width, height, offsetX, offsetY, boundsByNode, nodes, parts });
    }
    if (active.includes('axes')) {
      drawAxesOverlay(context2d, { viewProjection: matrix, camera, width, height, offsetX, offsetY });
    }
    if (active.includes('penetration')) {
      penetrationCount = drawPenetrationOverlay(context2d, { viewProjection: matrix, width, height, offsetX, offsetY, boundsByNode, findings, objectIdPixels, lookup });
    }
    if (active.includes('floating')) {
      floatingCount = drawFloatingOverlay(context2d, { viewProjection: matrix, width, height, offsetX, offsetY, boundsByNode, findings });
    }
  } finally {
    context2d.restore?.();
  }

  return { drawn: active, counts: { penetration: penetrationCount, floating: floatingCount } };
}
