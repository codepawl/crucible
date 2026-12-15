import { mat4, vec3 } from 'gl-matrix';
import { applyProjection, cameraFieldOfView } from './camera.js';
import { closedRoomShare, partMatrixLookup } from './closed-room.js';
import { invalidField } from './field-error.js';
import { boundsForGeometry, buildChildrenMap, mergeBounds, subtreeMeshNodes } from './node-bounds.js';
import { createSceneBvhCache } from './scene-bvh-cache.js';
import { rayBoxDistance } from './triangle-bvh.js';

// Pure-CPU Next-Best-View (NBV) camera framing and focus selection.
// Zero DOM, WebGL, or renderer imports so Node tests and scene runtimes share one kernel.

const AUTOMATIC_FLOOR_NAME = 'Automatic floor';
const SOLID_CLEARANCE_METERS = 0.12;
const MINIMUM_EYE_DISTANCE = 0.25;
const MINIMUM_FRAMING_DISTANCE = 0.5;
const MAXIMUM_FRAMING_DISTANCE = 250;
const FRAMING_MARGIN = 1.35;
const DEFAULT_WIDTH = 640;
const DEFAULT_HEIGHT = 480;
const DEFAULT_ROOM_MARGIN = 0.25;
const DEFAULT_CANDIDATE_COUNT = 24;
const AZIMUTHS_DEGREES = Object.freeze([22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5]);
const ELEVATIONS_DEGREES = Object.freeze([16, 34, 58]);
const SAMPLE_FRACTIONS = Object.freeze([0.1, 0.5, 0.9]);
const FLOOR_SPAN_SHARE = 0.85;
const FLOOR_THINNESS = 0.25;
const FLOOR_LOWEST_TOLERANCE = 0.05;
const SINGULAR_DETERMINANT_EPSILON = 1e-12;
const ROOM_SHELL_SHARE_THRESHOLD = 0.4;
const ROOM_SHELL_MARGIN = 0.05;
const COVERAGE_WEIGHT = 0.45;
const ORTHOGONALITY_WEIGHT = 0.3;
const FRAMING_WEIGHT = 0.25;
const PROXIMITY_TIE_WEIGHT = 0.015;
const TARGET_AREA_SHARE = 0.45;
const SAMPLE_NDC_LIMIT = 0.92;
const CORNER_NDC_LIMIT = 0.95;

function isDrawablePart(part) {
  return Boolean(
    part
    && part.name !== AUTOMATIC_FLOOR_NAME
    && part.visibility?.visible !== false
    && part.geometry?.positions?.length > 0
    && part.geometry?.indices?.length > 0
    && part.matrix,
  );
}

function isSolidPart(part) {
  return isDrawablePart(part) && part.material?.alphaMode !== 'blend' && part.material?.alphaMode !== 'add';
}

function ownerIdOfPart(part) {
  return part.group ?? part.name ?? null;
}

function partBoundsEntry(part) {
  const bounds = boundsForGeometry(part.geometry, part.matrix);
  const center = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  return { part, ownerId: ownerIdOfPart(part), bounds: { ...bounds, center } };
}

function collectNodeIndexes(nodes = [], parts = []) {
  const nodesById = new Map();
  for (const node of nodes ?? []) {
    if (node && typeof node.id === 'string') {
      nodesById.set(node.id, node);
    }
  }
  const childrenByParent = buildChildrenMap(nodes ?? []);
  const drawableParts = (parts ?? []).filter(isDrawablePart);
  const partsByOwner = new Map();
  for (const part of drawableParts) {
    const keys = new Set();
    if (typeof part.name === 'string' && part.name !== AUTOMATIC_FLOOR_NAME) keys.add(part.name);
    if (typeof part.group === 'string' && part.group !== AUTOMATIC_FLOOR_NAME) keys.add(part.group);
    if (typeof part.sourceId === 'string' && part.sourceId !== AUTOMATIC_FLOOR_NAME) keys.add(part.sourceId);
    for (const key of keys) {
      let list = partsByOwner.get(key);
      if (!list) {
        list = [];
        partsByOwner.set(key, list);
      }
      list.push(part);
    }
  }
  return { nodesById, childrenByParent, drawableParts, partsByOwner };
}

function resolvePartsForNodeId(nodeId, indexes) {
  const matched = new Set(indexes.partsByOwner.get(nodeId) ?? []);
  for (const meshNode of subtreeMeshNodes(nodeId, indexes.nodesById, indexes.childrenByParent)) {
    for (const part of indexes.partsByOwner.get(meshNode.id) ?? []) {
      matched.add(part);
    }
  }
  return [...matched];
}

function nodeHasGeometry(nodeId, indexes) {
  if ((indexes.partsByOwner.get(nodeId)?.length ?? 0) > 0) return true;
  const node = indexes.nodesById.get(nodeId);
  if (!node) return false;
  if (node.geometry !== undefined && node.geometry !== null) return true;
  const subtree = subtreeMeshNodes(nodeId, indexes.nodesById, indexes.childrenByParent);
  if (subtree.some(entry => entry.geometry !== null && entry.geometry !== undefined)) return true;
  return subtree.some(entry => (indexes.partsByOwner.get(entry.id)?.length ?? 0) > 0);
}

function isKnownSceneNode(nodeId, indexes) {
  return indexes.nodesById.has(nodeId) || indexes.partsByOwner.has(nodeId);
}

function detectOversizedFloorIds(drawableEntries, nodesById) {
  const floorIds = new Set();
  const ownerIds = new Set(drawableEntries.map(entry => entry.ownerId).filter(Boolean));
  if (ownerIds.size < 2 || drawableEntries.length < 2) {
    return floorIds;
  }
  let sceneBounds = null;
  for (const entry of drawableEntries) {
    sceneBounds = mergeBounds(sceneBounds, entry.bounds);
  }
  if (!sceneBounds) return floorIds;
  const sceneSpanX = sceneBounds.max[0] - sceneBounds.min[0];
  const sceneSpanZ = sceneBounds.max[2] - sceneBounds.min[2];
  const boundsByOwner = new Map();
  for (const entry of drawableEntries) {
    if (!entry.ownerId) continue;
    boundsByOwner.set(entry.ownerId, mergeBounds(boundsByOwner.get(entry.ownerId), entry.bounds));
  }
  for (const [ownerId, bounds] of boundsByOwner) {
    const node = nodesById.get(ownerId);
    if (node?.geometryType === 'floorPlan' || node?.geo?.type === 'floorPlan') continue;
    const spanX = bounds.max[0] - bounds.min[0];
    const spanZ = bounds.max[2] - bounds.min[2];
    const spanY = bounds.max[1] - bounds.min[1];
    const isWide = spanX >= FLOOR_SPAN_SHARE * sceneSpanX && spanZ >= FLOOR_SPAN_SHARE * sceneSpanZ;
    const isThin = spanY <= FLOOR_THINNESS * Math.max(spanX, spanZ);
    const isLowest = bounds.min[1] <= sceneBounds.min[1] + FLOOR_LOWEST_TOLERANCE;
    if (isWide && isThin && isLowest) {
      floorIds.add(ownerId);
    }
  }
  return floorIds;
}

/**
 * Resolve which node IDs NBV should frame: explicit focus IDs (validated), else union of `applyDiff`
 * (added/changed) and linter `findings`, else visible scene meshes (excluding Automatic floor and
 * oversized ground/floor planes when subject meshes exist).
 */
export function resolveFocusNodeIds({ focus, focusIds, applyDiff, findings, nodes, parts } = {}) {
  const indexes = collectNodeIndexes(nodes, parts);
  const explicit = focusIds !== undefined ? focusIds : focus;
  if (explicit !== undefined && explicit !== null) {
    if (!Array.isArray(explicit)) {
      throw invalidField('focus', explicit, 'an array of existing node IDs');
    }
    if (explicit.length > 0) {
      const knownExample = [...new Set([...indexes.nodesById.keys(), ...indexes.partsByOwner.keys()])].slice(0, 6);
      const unique = [];
      const seen = new Set();
      for (const nodeId of explicit) {
        if (typeof nodeId !== 'string' || !isKnownSceneNode(nodeId, indexes)) {
          throw invalidField('focus', nodeId, knownExample.length > 0 ? `an existing node ID such as "${knownExample[0]}"` : 'an existing node ID');
        }
        if (!seen.has(nodeId)) {
          seen.add(nodeId);
          unique.push(nodeId);
        }
      }
      return unique;
    }
  }

  const drawableEntries = indexes.drawableParts.map(partBoundsEntry);
  const floorIds = detectOversizedFloorIds(drawableEntries, indexes.nodesById);
  const removed = new Set(applyDiff?.removedNodes ?? []);
  const diffCandidates = [];
  for (const id of [...(applyDiff?.addedNodes ?? []), ...(applyDiff?.changedNodes ?? [])]) {
    if (typeof id === 'string' && id !== AUTOMATIC_FLOOR_NAME && !removed.has(id)) {
      diffCandidates.push(id);
    }
  }
  const findingCandidates = [];
  for (const finding of findings ?? []) {
    if (typeof finding?.node_id === 'string' && finding.node_id !== 'scene' && finding.node_id !== AUTOMATIC_FLOOR_NAME) {
      findingCandidates.push(finding.node_id);
    }
    if (typeof finding?.peer_node_id === 'string' && finding.peer_node_id !== 'scene' && finding.peer_node_id !== AUTOMATIC_FLOOR_NAME) {
      findingCandidates.push(finding.peer_node_id);
    }
  }

  const orderedUnique = [];
  const seenCandidates = new Set();
  for (const id of [...diffCandidates, ...findingCandidates]) {
    if (!seenCandidates.has(id) && isKnownSceneNode(id, indexes) && nodeHasGeometry(id, indexes)) {
      seenCandidates.add(id);
      orderedUnique.push(id);
    }
  }

  if (orderedUnique.length > 0) {
    const subjectOnly = orderedUnique.filter(id => !floorIds.has(id));
    if (subjectOnly.length > 0) {
      return subjectOnly;
    }
    return orderedUnique;
  }

  const allMeshIds = [];
  const seenFallback = new Set();
  for (const node of nodes ?? []) {
    if (typeof node?.id === 'string' && node.id !== AUTOMATIC_FLOOR_NAME && !seenFallback.has(node.id)) {
      if (node.geometry !== null && node.geometry !== undefined && nodeHasGeometry(node.id, indexes)) {
        seenFallback.add(node.id);
        allMeshIds.push(node.id);
      } else if ((indexes.partsByOwner.get(node.id)?.length ?? 0) > 0) {
        seenFallback.add(node.id);
        allMeshIds.push(node.id);
      }
    }
  }
  for (const entry of drawableEntries) {
    if (entry.ownerId && !seenFallback.has(entry.ownerId)) {
      seenFallback.add(entry.ownerId);
      allMeshIds.push(entry.ownerId);
    }
  }
  const subjectFallback = allMeshIds.filter(id => !floorIds.has(id));
  return subjectFallback.length > 0 ? subjectFallback : allMeshIds;
}

function cloneCamera(camera = {}) {
  const cloned = {
    eye: Array.from(camera.eye ?? [4, 3, 4]),
    target: Array.from(camera.target ?? [0, 0, 0]),
    up: Array.from(camera.up ?? [0, 1, 0]),
    near: camera.near ?? 0.1,
    far: camera.far ?? 600,
  };
  if (camera.focalLength !== undefined) {
    cloned.focalLength = camera.focalLength;
    if (camera.sensorWidth !== undefined) cloned.sensorWidth = camera.sensorWidth;
  } else {
    cloned.fov = camera.fov ?? 45;
  }
  if (camera.projection !== undefined) cloned.projection = camera.projection;
  if (camera.orthoScale !== undefined) cloned.orthoScale = camera.orthoScale;
  if (camera.shift !== undefined) cloned.shift = Array.from(camera.shift);
  if (camera.fStop !== undefined) cloned.fStop = camera.fStop;
  if (camera.focusDistance !== undefined) cloned.focusDistance = camera.focusDistance;
  return cloned;
}

function boundsStrictlyEnclosePoint(bounds, point, margin) {
  return [0, 1, 2].every(axis => bounds.min[axis] < point[axis] - margin && bounds.max[axis] > point[axis] + margin);
}

function boundsStrictlyEncloseBounds(outer, inner, margin) {
  return [0, 1, 2].every(axis => outer.min[axis] < inner.min[axis] - margin && outer.max[axis] > inner.max[axis] + margin);
}

function isEnclosingRoomShell(part, partBounds, target, focusEntries, nodesById) {
  if (!boundsStrictlyEnclosePoint(partBounds, target, ROOM_SHELL_MARGIN)) {
    return false;
  }
  const ownerId = ownerIdOfPart(part);
  const node = ownerId ? nodesById.get(ownerId) : null;
  if (node?.geometryType === 'floorPlan' || node?.geo?.type === 'floorPlan') {
    return true;
  }
  let otherBounds = null;
  for (const entry of focusEntries) {
    if (entry.part !== part) {
      otherBounds = mergeBounds(otherBounds, entry.bounds);
    }
  }
  if (otherBounds && boundsStrictlyEncloseBounds(partBounds, otherBounds, ROOM_SHELL_MARGIN)) {
    return true;
  }
  const share = closedRoomShare([part], partMatrixLookup([part]));
  return share !== null && share >= ROOM_SHELL_SHARE_THRESHOLD;
}

function candidateDirections(candidateCount) {
  if (candidateCount === DEFAULT_CANDIDATE_COUNT) {
    const directions = [];
    for (const elevationDeg of ELEVATIONS_DEGREES) {
      const elevation = (elevationDeg * Math.PI) / 180;
      const cosEl = Math.cos(elevation);
      const sinEl = Math.sin(elevation);
      for (const azimuthDeg of AZIMUTHS_DEGREES) {
        const azimuth = (azimuthDeg * Math.PI) / 180;
        directions.push([cosEl * Math.sin(azimuth), sinEl, cosEl * Math.cos(azimuth)]);
      }
    }
    return directions;
  }
  const directions = [];
  const elevationCount = ELEVATIONS_DEGREES.length;
  const azimuthCount = Math.max(1, Math.ceil(candidateCount / elevationCount));
  for (let elevationIndex = 0; elevationIndex < elevationCount; elevationIndex++) {
    const elevation = (ELEVATIONS_DEGREES[elevationIndex] * Math.PI) / 180;
    const cosEl = Math.cos(elevation);
    const sinEl = Math.sin(elevation);
    for (let azimuthIndex = 0; azimuthIndex < azimuthCount && directions.length < candidateCount; azimuthIndex++) {
      const azimuth = (((azimuthIndex + 0.5) * 360) / azimuthCount) * (Math.PI / 180);
      directions.push([cosEl * Math.sin(azimuth), sinEl, cosEl * Math.cos(azimuth)]);
    }
  }
  return directions;
}

function boundsContainExpandedPoint(bounds, point, padding) {
  return [0, 1, 2].every(axis => point[axis] >= bounds.min[axis] - padding && point[axis] <= bounds.max[axis] + padding);
}

function pointClearanceCheck(eye, solidEntries, bvhCache) {
  const localEye = vec3.create();
  const worldSurface = vec3.create();
  const inverseMatrix = mat4.create();
  let minimumClearance = Infinity;
  let blocked = false;

  for (const entry of solidEntries) {
    if (!boundsContainExpandedPoint(entry.bounds, eye, SOLID_CLEARANCE_METERS)) {
      continue;
    }
    const matrix = entry.part.matrix;
    const determinant = mat4.determinant(matrix);
    if (!Number.isFinite(determinant) || Math.abs(determinant) < SINGULAR_DETERMINANT_EPSILON) {
      continue;
    }
    if (!mat4.invert(inverseMatrix, matrix)) {
      continue;
    }
    const localIndex = bvhCache.getLocalMeshIndex(entry.part.geometry);
    if (!localIndex) {
      continue;
    }
    vec3.transformMat4(localEye, eye, inverseMatrix);
    try {
      const nearest = localIndex.nearest(localEye);
      if (!nearest?.hit) {
        continue;
      }
      vec3.transformMat4(worldSurface, nearest.hit.point, matrix);
      const clearance = vec3.distance(eye, worldSurface);
      if (clearance < minimumClearance) {
        minimumClearance = clearance;
      }
      if (clearance < SOLID_CLEARANCE_METERS) {
        blocked = true;
        break;
      }
      const deltaX = localEye[0] - nearest.hit.point[0];
      const deltaY = localEye[1] - nearest.hit.point[1];
      const deltaZ = localEye[2] - nearest.hit.point[2];
      const normal = nearest.hit.normal;
      const sideDot = deltaX * normal[0] + deltaY * normal[1] + deltaZ * normal[2];
      if (sideDot < -1e-6) {
        const upHit = localIndex.firstHit(localEye, [0, 1, 0], Infinity);
        const downHit = localIndex.firstHit(localEye, [0, -1, 0], Infinity);
        if (upHit !== null && downHit !== null) {
          blocked = true;
          minimumClearance = 0;
          break;
        }
      }
    } catch {
      // Skip parts whose coordinates fall outside MeshQueryIndex precision bounds.
    }
  }
  return { blocked, minimumClearance };
}

function buildFocusSamplePoints(focusEntries) {
  const fractions = focusEntries.length > 4 ? [0.15, 0.85] : SAMPLE_FRACTIONS;
  const samples = [];
  for (const entry of focusEntries) {
    const { min, max, center } = entry.bounds;
    if (focusEntries.length > 4) {
      samples.push(center);
      for (const fx of fractions) {
        for (const fy of fractions) {
          for (const fz of fractions) {
            if (samples.length < 27 * focusEntries.length) {
              samples.push([
                min[0] + (max[0] - min[0]) * fx,
                min[1] + (max[1] - min[1]) * fy,
                min[2] + (max[2] - min[2]) * fz,
              ]);
            }
          }
        }
      }
      continue;
    }
    for (const fx of fractions) {
      for (const fy of fractions) {
        for (const fz of fractions) {
          samples.push([
            min[0] + (max[0] - min[0]) * fx,
            min[1] + (max[1] - min[1]) * fy,
            min[2] + (max[2] - min[2]) * fz,
          ]);
        }
      }
    }
  }
  return samples.slice(0, 81);
}

function projectClip(viewProjection, point) {
  const [x, y, z] = point;
  const clipX = viewProjection[0] * x + viewProjection[4] * y + viewProjection[8] * z + viewProjection[12];
  const clipY = viewProjection[1] * x + viewProjection[5] * y + viewProjection[9] * z + viewProjection[13];
  const clipW = viewProjection[3] * x + viewProjection[7] * y + viewProjection[11] * z + viewProjection[15];
  if (!(clipW > 1e-4)) return null;
  return { ndcX: clipX / clipW, ndcY: clipY / clipW };
}

function isSampleOccluded(eye, samplePoint, occluderEntries, bvhCache) {
  const deltaX = samplePoint[0] - eye[0];
  const deltaY = samplePoint[1] - eye[1];
  const deltaZ = samplePoint[2] - eye[2];
  const distance = Math.hypot(deltaX, deltaY, deltaZ);
  if (!(distance > 1e-4)) return false;
  const direction = [deltaX / distance, deltaY / distance, deltaZ / distance];
  const maxDistance = distance - 1e-3;
  const boxArray = [0, 0, 0, 0, 0, 0];

  for (const entry of occluderEntries) {
    boxArray[0] = entry.bounds.min[0];
    boxArray[1] = entry.bounds.min[1];
    boxArray[2] = entry.bounds.min[2];
    boxArray[3] = entry.bounds.max[0];
    boxArray[4] = entry.bounds.max[1];
    boxArray[5] = entry.bounds.max[2];
    const boxHit = rayBoxDistance(eye, direction, boxArray, 0);
    if (!(boxHit < maxDistance)) continue;
    const localIndex = bvhCache.getLocalMeshIndex(entry.part.geometry);
    if (!localIndex) continue;
    try {
      const hit = localIndex.raycast(entry.part.matrix, {
        origin: eye,
        direction,
        maxDistance,
      });
      if (hit && hit.distance < maxDistance) {
        return true;
      }
    } catch {
      // Skip occluder if out of local query precision domain.
    }
  }
  return false;
}

function extractFaultAxisVectors(findings, focusIds) {
  const focusSet = new Set(focusIds);
  const vectors = [];
  for (const finding of findings ?? []) {
    if (!finding || typeof finding.code !== 'string') continue;
    const touchesFocus = focusSet.size === 0
      || focusSet.has(finding.node_id)
      || focusSet.has(finding.peer_node_id);
    if (!touchesFocus) continue;
    if (finding.code === 'PENETRATION' && Array.isArray(finding.measured?.axis) && finding.measured.axis.length === 3) {
      const axis = finding.measured.axis;
      const length = Math.hypot(axis[0], axis[1], axis[2]);
      if (Number.isFinite(length) && length > 1e-6) {
        vectors.push([axis[0] / length, axis[1] / length, axis[2] / length]);
      }
    } else if (finding.code === 'FLOATING') {
      vectors.push([0, 1, 0]);
    }
  }
  return vectors;
}

function computeCandidateScore({
  eye,
  direction,
  target,
  cameraTemplate,
  width,
  height,
  focusBounds,
  samplePoints,
  occluderEntries,
  axisVectors,
  currentDirection,
  bvhCache,
}) {
  const up = Math.abs(direction[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0];
  const view = mat4.lookAt(mat4.create(), eye, target, up);
  const projection = applyProjection(mat4.create(), cameraTemplate, width / height);
  const viewProjection = mat4.multiply(mat4.create(), projection, view);

  let visibleSamples = 0;
  for (const point of samplePoints) {
    const projected = projectClip(viewProjection, point);
    if (!projected) continue;
    if (Math.abs(projected.ndcX) > SAMPLE_NDC_LIMIT || Math.abs(projected.ndcY) > SAMPLE_NDC_LIMIT) continue;
    if (!isSampleOccluded(eye, point, occluderEntries, bvhCache)) {
      visibleSamples++;
    }
  }
  const unoccludedFraction = samplePoints.length > 0 ? visibleSamples / samplePoints.length : 0;

  let minScreenX = Infinity;
  let maxScreenX = -Infinity;
  let minScreenY = Infinity;
  let maxScreenY = -Infinity;
  let cornersInside = 0;
  let cornersInFront = 0;
  for (let corner = 0; corner < 8; corner++) {
    const point = [
      corner & 1 ? focusBounds.max[0] : focusBounds.min[0],
      corner & 2 ? focusBounds.max[1] : focusBounds.min[1],
      corner & 4 ? focusBounds.max[2] : focusBounds.min[2],
    ];
    const projected = projectClip(viewProjection, point);
    if (!projected) continue;
    cornersInFront++;
    if (Math.abs(projected.ndcX) <= CORNER_NDC_LIMIT && Math.abs(projected.ndcY) <= CORNER_NDC_LIMIT) {
      cornersInside++;
    }
    const screenX = Math.max(0, Math.min(width, (projected.ndcX * 0.5 + 0.5) * width));
    const screenY = Math.max(0, Math.min(height, (0.5 - projected.ndcY * 0.5) * height));
    minScreenX = Math.min(minScreenX, screenX);
    maxScreenX = Math.max(maxScreenX, screenX);
    minScreenY = Math.min(minScreenY, screenY);
    maxScreenY = Math.max(maxScreenY, screenY);
  }
  const projectedArea = cornersInFront > 0 && maxScreenX > minScreenX && maxScreenY > minScreenY
    ? (maxScreenX - minScreenX) * (maxScreenY - minScreenY)
    : 0;
  const areaRatio = Math.min(1, projectedArea / Math.max(1, width * height * TARGET_AREA_SHARE));
  const coverageScore = unoccludedFraction * areaRatio;

  let orthogonalityScore = 1;
  if (axisVectors.length > 0) {
    let sum = 0;
    for (const axis of axisVectors) {
      const alignment = Math.abs(direction[0] * axis[0] + direction[1] * axis[1] + direction[2] * axis[2]);
      sum += 1 - Math.min(1, alignment);
    }
    orthogonalityScore = sum / axisVectors.length;
  }

  const containedFraction = cornersInside / 8;
  const polePenalty = Math.abs(direction[1]) > 0.92 ? Math.max(0, 1 - (Math.abs(direction[1]) - 0.92) / 0.08) : 1;
  const framingScore = containedFraction * polePenalty;

  let proximity = 0;
  if (currentDirection) {
    const dot = direction[0] * currentDirection[0] + direction[1] * currentDirection[1] + direction[2] * currentDirection[2];
    proximity = 0.5 + 0.5 * Math.max(-1, Math.min(1, dot));
  }

  return Math.min(
    1,
    COVERAGE_WEIGHT * coverageScore
      + ORTHOGONALITY_WEIGHT * orthogonalityScore
      + FRAMING_WEIGHT * framingScore
      + PROXIMITY_TIE_WEIGHT * proximity,
  );
}

/**
 * Solve a deterministic Next-Best-View camera framing the active focus nodes, clamping inside
 * enclosing walls, avoiding solid geometry within 0.12 m, and preferring broadside defect views.
 */
export function solveNextBestView({
  parts = [],
  nodes = [],
  camera,
  width = DEFAULT_WIDTH,
  height = DEFAULT_HEIGHT,
  focusIds,
  focus,
  findings = [],
  applyDiff = null,
  bvhCache = null,
  revision = 0,
  roomMargin = DEFAULT_ROOM_MARGIN,
  candidateCount = DEFAULT_CANDIDATE_COUNT,
} = {}) {
  if (!Number.isFinite(width) || width <= 0) {
    throw invalidField('width', width, 'a positive finite pixel width');
  }
  if (!Number.isFinite(height) || height <= 0) {
    throw invalidField('height', height, 'a positive finite pixel height');
  }
  if (!Number.isFinite(roomMargin) || roomMargin < 0) {
    throw invalidField('roomMargin', roomMargin, 'a non-negative finite distance in metres');
  }
  if (!Number.isInteger(candidateCount) || candidateCount < 1) {
    throw invalidField('candidateCount', candidateCount, 'a positive integer');
  }

  const baseCamera = cloneCamera(camera);
  const resolvedFocusIds = resolveFocusNodeIds({ focus, focusIds, applyDiff, findings, nodes, parts });
  const indexes = collectNodeIndexes(nodes, parts);
  const cache = bvhCache ?? createSceneBvhCache();

  const focusPartSet = new Set();
  for (const id of resolvedFocusIds) {
    for (const part of resolvePartsForNodeId(id, indexes)) {
      focusPartSet.add(part);
    }
  }
  const focusEntries = [...focusPartSet].map(partBoundsEntry);

  let focusBounds = null;
  for (const entry of focusEntries) {
    focusBounds = mergeBounds(focusBounds, entry.bounds);
  }
  if (!focusBounds) {
    for (const id of resolvedFocusIds) {
      const node = indexes.nodesById.get(id);
      if (node?.bounds?.min && node?.bounds?.max) {
        focusBounds = mergeBounds(focusBounds, node.bounds);
      }
    }
  }
  if (!focusBounds) {
    return {
      camera: baseCamera,
      focusIds: resolvedFocusIds,
      axisVectors: [],
      candidatesEvaluated: 0,
      validCandidates: 0,
      score: 0,
      reason: 'fallback-empty-focus',
    };
  }

  const target = [
    (focusBounds.min[0] + focusBounds.max[0]) / 2,
    (focusBounds.min[1] + focusBounds.max[1]) / 2,
    (focusBounds.min[2] + focusBounds.max[2]) / 2,
  ];
  const diagonal = Math.hypot(
    focusBounds.max[0] - focusBounds.min[0],
    focusBounds.max[1] - focusBounds.min[1],
    focusBounds.max[2] - focusBounds.min[2],
  );
  const radius = Math.max(MINIMUM_EYE_DISTANCE, 0.5 * diagonal);
  const aspect = width / height;
  const fovDegrees = cameraFieldOfView(baseCamera, aspect);
  const halfFovRadians = (fovDegrees * Math.PI) / 360;
  const rawDistance = (radius / Math.max(1e-4, Math.sin(halfFovRadians))) * FRAMING_MARGIN;
  const nominalDistance = Math.max(MINIMUM_FRAMING_DISTANCE, Math.min(MAXIMUM_FRAMING_DISTANCE, rawDistance));

  const solidParts = (parts ?? []).filter(isSolidPart);
  const solidEntries = solidParts.map(partBoundsEntry);
  const ignorePartNames = new Set();
  const enclosingShellParts = new Set();
  for (const entry of focusEntries) {
    if (isEnclosingRoomShell(entry.part, entry.bounds, target, focusEntries, indexes.nodesById)) {
      enclosingShellParts.add(entry.part);
    } else if (typeof entry.part.name === 'string') {
      ignorePartNames.add(entry.part.name);
    }
  }

  const occluderEntries = solidEntries.filter(
    entry => !focusPartSet.has(entry.part) && !enclosingShellParts.has(entry.part),
  );
  const samplePoints = buildFocusSamplePoints(focusEntries);
  const axisVectors = extractFaultAxisVectors(findings, resolvedFocusIds);

  const curDeltaX = baseCamera.eye[0] - target[0];
  const curDeltaY = baseCamera.eye[1] - target[1];
  const curDeltaZ = baseCamera.eye[2] - target[2];
  const curLength = Math.hypot(curDeltaX, curDeltaY, curDeltaZ);
  const currentDirection = curLength > 1e-6 ? [curDeltaX / curLength, curDeltaY / curLength, curDeltaZ / curLength] : null;

  const cameraTemplate = {
    ...baseCamera,
    target,
    far: Math.max(baseCamera.far ?? 600, nominalDistance * 4),
  };

  const directions = candidateDirections(candidateCount);
  let bestScore = -1;
  let bestEye = null;
  let bestClamped = false;
  let validCandidates = 0;

  for (const direction of directions) {
    let eyeDistance = nominalDistance;
    let clamped = false;
    const hit = cache.raycast(revision, solidParts, target, direction, {
      maxDistance: nominalDistance + roomMargin,
      ignorePartNames,
    });
    if (hit.hit && hit.distance < nominalDistance + roomMargin) {
      eyeDistance = Math.min(nominalDistance, hit.distance - roomMargin);
      clamped = true;
    }
    if (eyeDistance < MINIMUM_EYE_DISTANCE) {
      continue;
    }

    let candidateEye = [
      target[0] + direction[0] * eyeDistance,
      target[1] + direction[1] * eyeDistance,
      target[2] + direction[2] * eyeDistance,
    ];
    let clearance = pointClearanceCheck(candidateEye, solidEntries, cache);
    let nudges = 0;
    while (clearance.blocked && nudges < 3) {
      const step = Number.isFinite(clearance.minimumClearance)
        ? Math.max(0.15, SOLID_CLEARANCE_METERS - clearance.minimumClearance + 0.04)
        : 0.25;
      eyeDistance -= step;
      if (eyeDistance < MINIMUM_EYE_DISTANCE) {
        break;
      }
      clamped = true;
      candidateEye = [
        target[0] + direction[0] * eyeDistance,
        target[1] + direction[1] * eyeDistance,
        target[2] + direction[2] * eyeDistance,
      ];
      clearance = pointClearanceCheck(candidateEye, solidEntries, cache);
      nudges++;
    }
    if (eyeDistance < MINIMUM_EYE_DISTANCE || clearance.blocked) {
      continue;
    }

    validCandidates++;
    const score = computeCandidateScore({
      eye: candidateEye,
      direction,
      target,
      cameraTemplate,
      width,
      height,
      focusBounds,
      samplePoints,
      occluderEntries,
      axisVectors,
      currentDirection,
      bvhCache: cache,
    });
    if (score > bestScore) {
      bestScore = score;
      bestEye = candidateEye;
      bestClamped = clamped;
    }
  }

  if (!bestEye) {
    return {
      camera: baseCamera,
      focusIds: resolvedFocusIds,
      axisVectors,
      candidatesEvaluated: directions.length,
      validCandidates: 0,
      score: 0,
      reason: 'fallback-no-valid-candidate',
    };
  }

  const solvedCamera = {
    ...cameraTemplate,
    eye: bestEye,
    target: [...target],
    up: [0, 1, 0],
  };

  return {
    camera: solvedCamera,
    focusIds: resolvedFocusIds,
    axisVectors,
    candidatesEvaluated: directions.length,
    validCandidates,
    score: Math.round(bestScore * 10_000) / 10_000,
    reason: bestClamped ? 'nbv-clamped' : 'nbv-solved',
  };
}
